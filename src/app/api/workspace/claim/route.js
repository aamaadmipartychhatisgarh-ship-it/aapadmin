import { NextResponse } from "next/server";
import { postContactSql, releaseMisroutedFor } from "@/lib/contactManagedBy";   // the Zone pool = post contacts only (Members are Admin-assigned)
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isOversight } from "@/lib/permissions";
import { isPageRestricted, userCanAccessPageKey } from "@/lib/pageAccess";
import { resolveActingUserId } from "@/lib/actAs";
import { getPool } from "@/lib/db";
import { zoneMatch, effectiveZoneSql } from "@/lib/assignmentRules";
import { ensureProfileExtraColumns } from "@/lib/contactProfileExtras";
import { hasWrongNumberColumn, hasFollowUpTimeColumn, ensureNotInterestedColumns, hasApprovalStatusColumn } from "@/lib/contactExtras";
import { repeatOffExclusion } from "@/lib/repeatOff";
import { dueClause } from "@/lib/followup";
import { buildAssignedFilters } from "@/lib/workspaceFilters";
import { parseContactId } from "@/lib/contactId";
import { isMemberContact } from "@/lib/memberWorkflow";
import { isTemporaryCaller } from "@/lib/callerType";
import { userZoneIds } from "@/lib/userTerritory";

// Body: { contact_id?: number }
// If contact_id given: claim that specific contact (must be assigned to user OR in pool with same district).
// If omitted: claim the next available contact from caller's home_district pool.
// Returns the claimed contact, or 409 if nothing available.
export async function POST(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    // Page-restricted users reach My Workspace only if "workspace" is assigned.
    if (await isPageRestricted(session) && !(await userCanAccessPageKey(session, "workspace"))) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    const { userId, impersonating } = await resolveActingUserId(session);
    if (isOversight(session) && !impersonating) {
      return NextResponse.json({ message: "Only callers can claim contacts." }, { status: 403 });
    }
    const body = await req.json().catch(() => ({}));
    // A specific contact was asked for (the key is present) -> it must be a clean positive id, and ONLY that contact may ever be opened.
    // An invalid / empty id is refused (400) - it must never fall through to "the next contact", and "12abc" must never be cast to 12.
    const asked = Object.prototype.hasOwnProperty.call(body, "contact_id") && body.contact_id !== undefined;
    const explicitId = asked ? parseContactId(body.contact_id) : null;
    if (asked && explicitId == null) {
      return NextResponse.json({ message: "That contact link is not valid, so no contact was opened." }, { status: 400 });
    }
    // The caller's active "Assigned to You" filters travel with Start Next Call
    // so it opens the NEXT contact from the SAME filtered dataset the caller sees
    // — never a random/unfiltered one. Same builder the queue list uses.
    const af = buildAssignedFilters(body.filters || {}, "contacts");

    // Wrong-number contacts must never be claimable from the queue — they live in
    // their own list until restored. Feature-detected so it's a no-op pre-migration.
    const notWrong = (await hasWrongNumberColumn())
      ? " AND (is_wrong_number = 0 OR is_wrong_number IS NULL)" : "";
    // Not-Interested contacts are never claimable from the pool (restore is explicit).
    const notInterested = (await ensureNotInterestedColumns())
      ? " AND (is_not_interested = 0 OR is_not_interested IS NULL)" : "";
    // 10+ Switch Off / Incoming Off contacts are never claimable (restore is explicit).
    const repeatOff = await repeatOffExclusion("contacts");
    // Caller-created contacts awaiting Supervisor approval are never claimable.
    // A contact with NO Zone (blank — none of Zone / Lok Sabha / District / Assembly / Block leads to a Zone) can never be
    // called: it waits in the Super Admin's "No Zone" list until a Zone is assigned.
    await ensureProfileExtraColumns();   // the opened contact carries Age / Occupation / Permanent Caller Remark
    const notPending = ((await hasApprovalStatusColumn())
      ? " AND (approval_status IS NULL OR approval_status = 'approved')" : "") + ` AND ${effectiveZoneSql("contacts")} IS NOT NULL`;
    // A reminder is due at its date + optional time (feature-detected).
    const dueSql = dueClause("", await hasFollowUpTimeColumn());

    // A Temporary Caller works ONLY the contacts assigned to them: no Zone pool, no Zone needed.
    const temporary = await isTemporaryCaller(userId);
    // A post contact this caller should not hold (another Zone's, or they are a Temporary Caller) is returned to its Zone
    // before anything is opened — it can never be called by the wrong caller.
    await releaseMisroutedFor(userId);

    const pool = getPool();
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      // Release any stale lock the caller might still hold
      await conn.execute(
        `UPDATE contacts SET locked_by_user_id = NULL, locked_at = NULL
          WHERE locked_by_user_id = ? AND locked_at < NOW() - INTERVAL 10 MINUTE`,
        [userId]
      );

      let row;
      if (explicitId) {
        // An UNASSIGNED contact may be opened directly only from this caller's own territory (their Zone, else their home
        // district) — the same pool Start Next Call uses. Their own assignments are always openable.
        const [[meT]] = await conn.execute(`SELECT home_district_id, scope_zone_id FROM users WHERE id = ?`, [userId]);
        const zonesT = await userZoneIds(userId);   // every Zone of the caller — any of them is their pool
        const poolTerr = zonesT.length ? zoneMatch(zonesT, "")
          : meT?.home_district_id ? { where: " AND district_id = ?", params: [meT.home_district_id] } : { where: " AND 1 = 0", params: [] };
        // A caller can re-open a contact assigned to them at any time — including
        // one with a future-dated follow-up reminder (so a same-day call-back
        // works). Pool contacts still respect the due-date and lock rules.
        const [rows] = await conn.execute(
          // A Done contact ASSIGNED to this caller (e.g. taken in Zone Contacts) can be opened again from My Workspace; an
          // unassigned Done contact stays out of the pool.
          `SELECT * FROM contacts WHERE id = ?
             AND (is_completed = 0 OR assigned_to_user_id = ?)${notWrong}${notInterested}${repeatOff}${notPending}
             AND (locked_by_user_id IS NULL OR locked_by_user_id = ? OR locked_at < NOW() - INTERVAL 10 MINUTE)
             AND (assigned_to_user_id = ?${temporary ? "" : `
                  OR (assigned_to_user_id IS NULL
                       AND ${dueSql} AND ${postContactSql("contacts")}${poolTerr.where})`})
           FOR UPDATE`,
          [explicitId, userId, userId, userId, ...(temporary ? [] : poolTerr.params)]
        );
        row = rows[0];
      } else {
        const [[me]] = await conn.execute(`SELECT home_district_id, scope_zone_id FROM users WHERE id = ?`, [userId]);
        const myZones = await userZoneIds(userId);   // every Zone of the caller (primary first)
        if (!temporary && !me?.home_district_id && !myZones.length) {
          await conn.rollback();
          return NextResponse.json({ message: "No territory set. Ask an admin to assign a zone." }, { status: 400 });
        }
        // Territory: the caller's zone(s) if set (the union), otherwise their home district.
        const terr = !myZones.length && !me?.home_district_id ? { where: " AND 1 = 0", params: [] } : myZones.length
          ? zoneMatch(myZones, "")
          : { where: " AND district_id = ?", params: [me.home_district_id] };
        // Explicit assignments are NOT zone-restricted: a contact assigned to
        // this caller is always claimable by them (mirrors the Assigned-to-You
        // list). The zone restriction applies only to the pool fallback (terr).
        const assignedTerr = { where: "", params: [] };
        // Auto-advance serves work in three tiers, and NEVER modifies any
        // contact's call history / sentiment / status / recall / follow-up — it
        // only chooses which existing row to open next.
        //
        //   TIER 1 — FRESH assignments: contacts assigned to this caller with
        //   zero call activity (no call record → therefore no sentiment,
        //   disposition, remark, callback or completed call). Ordered exactly
        //   like My Workspace (newest assigned_at first, no-timestamp last, VIP
        //   ahead, id tie-breaker) so "next" walks the visible fresh list in
        //   sequence, one contact per click.
        //
        //   TIER 2 — EXISTING WORKFLOW: only once the fresh queue is exhausted do
        //   we fall back to the caller's remaining DUE assigned contacts (recall
        //   schedules, scheduled call-backs, follow-ups) in the original priority
        //   order. Their history stays fully intact — they're simply reached
        //   after fresh work, not before it.
        //
        //   TIER 3 — POOL: finally, an unclaimed territory contact.
        // FRESH = no saved call status and no saved sentiment on any call. A
        // worked contact (any status/sentiment, incl. callback/follow-up) is
        // never auto-served here — it stays in the recall/follow-up workflow.
        const freshOnly = "AND NOT EXISTS (SELECT 1 FROM calls cx WHERE cx.contact_id = contacts.id AND (cx.status_id IS NOT NULL OR cx.sentiment IS NOT NULL))";
        const [freshRows] = await conn.execute(
          `SELECT * FROM contacts
            WHERE is_completed = 0${notWrong}${notInterested}${repeatOff}${notPending}
              AND assigned_to_user_id = ?
              AND ${dueSql}
              ${freshOnly}
              AND (locked_by_user_id IS NULL OR locked_at < NOW() - INTERVAL 10 MINUTE)
              ${assignedTerr.where}${af.where}
            ORDER BY assigned_at IS NULL ASC, assigned_at DESC, is_vip DESC, id DESC
            LIMIT 1 FOR UPDATE`,
          [userId, ...assignedTerr.params, ...af.params]
        );
        if (freshRows[0]) {
          row = freshRows[0];
        } else {
          // TIER 2: existing workflow for already-worked, still-due contacts —
          // ordered to match the My Workspace follow-up section (nearest first).
          const [assignedRows] = await conn.execute(
            `SELECT * FROM contacts
              WHERE is_completed = 0${notWrong}${notInterested}${repeatOff}${notPending}
                AND assigned_to_user_id = ?
                AND ${dueSql}
                AND (locked_by_user_id IS NULL OR locked_at < NOW() - INTERVAL 10 MINUTE)
                ${assignedTerr.where}${af.where}
              ORDER BY follow_up_date IS NULL ASC, follow_up_date ASC, is_vip DESC, id DESC
              LIMIT 1 FOR UPDATE`,
            [userId, ...assignedTerr.params, ...af.params]
          );
          if (assignedRows[0]) {
            row = assignedRows[0];
          } else if (!af.active && !temporary) {
            // TIER 3: territory pool fallback — ONLY when no filter is active.
            // With an active filter, Start Next Call must never leave the
            // caller's filtered "Assigned to You" dataset (no random/pool pick).
            const [poolRows] = await conn.execute(
              `SELECT * FROM contacts
                WHERE is_completed = 0${notWrong}${notInterested}${repeatOff}${notPending}
                  AND assigned_to_user_id IS NULL
                  AND ${dueSql}
                  AND ${postContactSql("contacts")}
                  AND (locked_by_user_id IS NULL OR locked_at < NOW() - INTERVAL 10 MINUTE)
                  ${terr.where}
                ORDER BY id ASC
                LIMIT 1 FOR UPDATE`,
              terr.params
            );
            row = poolRows[0];
          }
        }
      }

      if (!row) {
        await conn.rollback();
        // Nothing available. With an active filter this means the filtered list
        // is exhausted (never fall back to a random/unfiltered contact); with no
        // filter, the caller is fully caught up across all tiers.
        const message = explicitId
          ? "That contact is no longer available."
          : String(body.filters?.designation_id || "").trim()
          ? "No more calls are available for this designation."
          : af.active
          ? "No more contacts available for the selected filters."
          : "No calls are available right now — you're all caught up.";
        return NextResponse.json({ message }, { status: 409 });
      }

      // A caller works ONE contact at a time: claiming this one releases any other contact the caller still holds (an earlier claim, a
      // deep link opened over another contact, a second tab). Otherwise several locks pile up and a refresh resumes an arbitrary one -
      // a different contact than the one the caller last opened.
      await conn.execute(
        `UPDATE contacts SET locked_by_user_id = NULL, locked_at = NULL WHERE locked_by_user_id = ? AND id <> ?`,
        [userId, row.id]
      );
      await conn.execute(
        `UPDATE contacts SET locked_by_user_id = ?, locked_at = NOW() WHERE id = ?`,
        [userId, row.id]
      );
      // Resolve district + block/ward names and the linked worker's photo so the
      // active call card and edit form can show them.
      const [nameRows] = await conn.execute(
        `SELECT (SELECT name FROM locations WHERE id = ?) AS ward_name,
                (SELECT name FROM locations WHERE id = ?) AS district_name,
                (SELECT photo_url FROM workers WHERE id = ?) AS photo_url`,
        [row.ward_id ?? null, row.district_id ?? null, row.worker_id ?? null]
      );
      let dsgIds = null;
      try {
        const [dr] = await conn.execute("SELECT GROUP_CONCAT(designation_id ORDER BY id) AS ids FROM contact_designations WHERE contact_id = ?", [row.id]);
        dsgIds = dr[0]?.ids ?? null;
      } catch {}
      // The contact's Designation + Wing pairs and Wings, for the Edit Details form (same data the Add / Edit Contact forms use).
      let dsgPairs = null, wingsCsv = null;
      try {
        const [pr] = await conn.execute("SELECT GROUP_CONCAT(CONCAT(designation_id, ':', IFNULL(wing, '')) ORDER BY id SEPARATOR '|') AS p FROM contact_designations WHERE contact_id = ?", [row.id]);
        dsgPairs = pr[0]?.p ?? null;
        const [wr] = await conn.execute("SELECT GROUP_CONCAT(wing ORDER BY id SEPARATOR ', ') AS w FROM contact_wings WHERE contact_id = ?", [row.id]);
        wingsCsv = wr[0]?.w ?? null;
      } catch {}
      await conn.commit();
      // The server's own verdict on "is this a Member" - the SAME function POST /api/calls validates with - so the options the page shows
      // can never differ from the rules applied when the call is saved.
      const is_member = await isMemberContact(row.id).catch(() => null);
      return NextResponse.json({
        contact: {
          ...row,
          is_member,
          ward_name: nameRows[0]?.ward_name ?? null,
          district_name: nameRows[0]?.district_name ?? null,
          // Show the contact's OWN photo first, falling back to the linked worker's
          // photo so an existing image never disappears from the workspace unless
          // its data is actually deleted (same resolution the Contacts list uses:
          // an empty/blank stored value counts as "no photo", so it falls through
          // to the worker photo instead of showing a blank avatar).
          photo_url: String(row.photo_url ?? "").trim() || String(nameRows[0]?.photo_url ?? "").trim() || null,
          // The primary is the first of the contact's designation set (the join table is the authority).
          designation_id: dsgIds ? Number(String(dsgIds).split(",")[0]) : row.designation_id,
          designation_pairs: dsgPairs, wings: wingsCsv,
          designation_ids: dsgIds || (row.designation_id ? String(row.designation_id) : ""),
          locked_by_user_id: userId,
        },
      });
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  } catch (err) {
    console.error("workspace claim error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
