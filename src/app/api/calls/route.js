import { isMemberContact, MEMBER_PICKED_VALUES, MEMBER_ONLY_SENTIMENTS, MEMBER_FOLLOWUP_STATUSES, MEMBER_ONLY_STATUSES, isMemberName } from "@/lib/memberWorkflow";
import { MEMBER_WRONG_REASON_VALUES, MEMBER_HIDDEN_STATUSES } from "@/lib/memberWorkflowShared";
import { NextResponse as Response } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions, isSupervisor } from "@/lib/auth";
import { isOversight, isCaller, scopeFilterSync } from "@/lib/permissions";
import { isPageRestricted, userCanAccessPageKey } from "@/lib/pageAccess";
import { resolveActingUserId } from "@/lib/actAs";
import { query } from "@/lib/db";
import { districtZoneSql, validateLocationChain } from "@/lib/politicalHierarchy";
import { isDesignatedContact } from "@/lib/designatedContacts";
import { hasWrongNumberColumn, hasWrongNumberDetailColumns, hasFollowUpTimeColumn, ensureNotInterestedColumns } from "@/lib/contactExtras";
import { emitLiveEvent, LIVE_EVENTS } from "@/lib/liveEvents";
import { normalizeDurationSeconds } from "@/lib/callDuration";
import { callTextLimits, fitToColumn } from "@/lib/callColumns";
import { ensureCallerTypeColumn, normalizeCallerType, isTemporaryCaller } from "@/lib/callerType";
import { syncCallContacts, syncCallContactsThrottled } from "@/lib/callContactSync";

// One-time, idempotent cleanup of historical INVALID durations: any row whose
// stored duration_seconds is negative (a legacy start/end pair that resolved
// wrong, from before the insert-time normalization existed) is set to 0. This
// permanently stops those rows from skewing per-day/grand totals — a data fix,
// not a display trick. A negative is reset to 0 (unknown/zero), never Math.abs'd
// into a fabricated positive. Runs at most once per server process.
let negativeDurationsCleaned = false;
async function cleanupNegativeDurations() {
  if (negativeDurationsCleaned) return;
  negativeDurationsCleaned = true;
  try {
    await query("UPDATE calls SET duration_seconds = 0 WHERE duration_seconds < 0");
  } catch (e) {
    negativeDurationsCleaned = false; // let a later request retry if it failed
    console.error("cleanupNegativeDurations failed:", e);
  }
}

export async function GET(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }
    // Page-restricted users reach the calls data only if they were assigned My
    // Calls ("calls") or the admin Call Records ("call_records") page. Assigning
    // some unrelated page must not unlock it. The data SCOPE below stays
    // role-based (a caller still sees only their own calls), so a grant opens the
    // page without widening whose calls are visible.
    if (await isPageRestricted(session)
        && !(await userCanAccessPageKey(session, "calls"))
        && !(await userCanAccessPageKey(session, "call_records"))) {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }

    // Repair any legacy negative durations before we aggregate, so totals and
    // per-day sums are computed over clean data (runs once per process).
    await cleanupNegativeDurations();

    // When a Super Admin is previewing a specific caller, show that caller's
    // own calls (My Calls) — resolved server-side, never spoofable.
    const { userId: actingUserId, impersonating } = await resolveActingUserId(session);

    const { searchParams } = new URL(req.url);
    const date_from = searchParams.get("date_from");
    const date_to = searchParams.get("date_to");
    const zone_id = searchParams.get("zone_id");
    const district_id = searchParams.get("district_id");
    const assembly_id = searchParams.get("assembly_id");
    const status_id = searchParams.get("status_id");
    const designation_id = searchParams.get("designation_id");
    // designation_ids (CSV): every designation id of the picked Designation filter entries (the Contact Page grouping —
    // lib/designationFilterGroups — merges a post's Wing copies into one entry). Matched on the call's designation snapshot.
    const designation_ids = [...new Set(String(searchParams.get("designation_ids") || "").split(",").map((v) => parseInt(v, 10)).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 500);
    const sentiment = searchParams.get("sentiment");
    const user_id = searchParams.get("user_id");
    const search = searchParams.get("search");

    // Build the WHERE once so the data query and the total count stay identical.
    // Every clause references only c.* columns, so the count needs no joins.
    // Every person in a call history must be a real contact (Zone Contacts / Contact List): link or create in the background.
    syncCallContactsThrottled();
    let where = " WHERE 1=1";
    const params = [];

    // A previewing Super Admin sees the impersonated caller's calls; otherwise
    // supervisors/admins see all calls, and everyone else only their own.
    if (impersonating) {
      where += " AND c.user_id = ?";
      params.push(actingUserId);
    } else if (!isSupervisor(session)) {
      where += " AND c.user_id = ?";
      params.push(session.user.id);
    } else if (user_id) {
      where += " AND c.user_id = ?";
      params.push(user_id);
    }

    if (date_from) { where += " AND DATE(c.called_at) >= ?"; params.push(date_from); }
    if (date_to) { where += " AND DATE(c.called_at) <= ?"; params.push(date_to); }
    // Zone: the call's own zone, else its district's Zone (Zone → District). Lok Sabha is no longer a political
    // location: a lok_sabha_id parameter is ignored.
    if (zone_id) { where += ` AND (c.zone_id = ? OR (c.zone_id IS NULL AND ${districtZoneSql("c.district_id")} = ?))`; params.push(zone_id, zone_id); }
    if (district_id) { where += " AND c.district_id = ?"; params.push(district_id); }
    if (assembly_id) { where += " AND c.assembly_id = ?"; params.push(assembly_id); }
    // NOTE: the status filter is deliberately NOT part of this base WHERE. It is
    // applied ONLY to the table/list query below, so the summary counts
    // (Total / Picked / Not Picked / Follow-ups / Avg Duration) are computed over
    // the dataset matching every OTHER filter and stay stable no matter which
    // status is selected — picking "Phone Picked" must not make Picked == Total.
    if (designation_id) { where += " AND c.designation_id = ?"; params.push(designation_id); }
    if (designation_ids.length) { where += ` AND c.designation_id IN (${designation_ids.map(() => "?").join(",")})`; params.push(...designation_ids); }
    if (sentiment) { where += " AND c.sentiment = ?"; params.push(sentiment); }
    if (search) {
      where += " AND (c.person_name LIKE ? OR c.phone_number LIKE ?)";
      params.push(`%${search}%`, `%${search}%`);
    }

    // Geographic scope from role (applies to oversight; callers already see only
    // their own). Skipped while impersonating — already filtered to the caller.
    if (isSupervisor(session) && !impersonating) {
      const scope = scopeFilterSync(session.user, "c");
      where += " " + scope.where;
      params.push(...scope.params);
    }

    // --- Summary: computed over the base (no-status) dataset with SQL
    // aggregates, so it is never skewed by the status filter and never capped by
    // the 1000-row display limit. Each call is classified by its ACTUAL stored
    // status (call_statuses.name), never inferred from the selected filter. ---
    // Every duration is clamped to a non-negative value at the row level
    // (GREATEST(…,0)) BEFORE it is summed/averaged, so a single invalid record
    // (a historical negative duration_seconds — a start/end pair that resolved
    // wrong) can never drag a day's total, the grand total, or the average
    // below zero. That is the root cause of both symptoms: a negative grand
    // total was rendering as "0 Sec" (the formatter clamps), and a negative
    // per-day sum showed as "-5 Minutes". This is per-row invalid-data
    // clamping (spec §12), NOT Math.abs on the aggregate. Valid durations are
    // summed exactly as stored.
    const DUR = "GREATEST(COALESCE(c.duration_seconds, 0), 0)";
    const [sum] = await query(
      `SELECT
         COUNT(*) AS total,
         COALESCE(SUM(cs.name = 'Phone Picked'), 0) AS picked,
         COALESCE(SUM(cs.name = 'Not Picked'), 0) AS not_picked,
         COALESCE(SUM(c.is_follow_up_required = 1), 0) AS follow_ups,
         AVG(NULLIF(${DUR}, 0)) AS avg_dur,
         COALESCE(SUM(${DUR}), 0) AS total_dur
       FROM calls c
       LEFT JOIN call_statuses cs ON c.status_id = cs.id
       ${where}`,
      params
    );
    const totalDurationSeconds = Number(sum?.total_dur) || 0;
    const summary = {
      total: Number(sum?.total) || 0,
      picked: Number(sum?.picked) || 0,
      notPicked: Number(sum?.not_picked) || 0,
      followUps: Number(sum?.follow_ups) || 0,
      avgDuration: sum?.avg_dur != null ? Math.round(Number(sum.avg_dur)) : null,
      // Total Call Minutes = SUM of the authoritative stored call durations
      // (seconds → minutes), over the WHOLE filtered dataset (uncapped by the
      // 1000-row list limit), NOT average × count.
      totalDurationSeconds,
      totalCallMinutes: Math.round(totalDurationSeconds / 60),
    };

    // Per-day Total Call Minutes over the SAME filtered dataset — the default
    // (no user selected) view. GROUP BY the call date; newest first. Respects
    // every base filter (date / user / geo / designation / sentiment / search /
    // role scope), so selecting a caller narrows this to that caller's days too.
    const perDayRows = await query(
      `SELECT DATE(c.called_at) AS day, COALESCE(SUM(${DUR}), 0) AS dur
         FROM calls c
         ${where}
        GROUP BY DATE(c.called_at)
        ORDER BY day DESC
        LIMIT 90`,
      params
    );
    const perDayMinutes = perDayRows
      .filter((r) => r.day)
      .map((r) => {
        const sec = Math.max(0, Math.round(Number(r.dur) || 0));
        return { day: String(r.day), seconds: sec, minutes: Math.round(sec / 60) };
      });

    // Sentiment + Call Status breakdowns — backend GROUP BY over the SAME base
    // filtered dataset (uncapped by the 1000-row list limit, and — like the other
    // summary cards — independent of the status PILL so it shows the full mix).
    // NULL/blank → a "Not Set" bucket, never silently reassigned. Each call is
    // counted once per category (no double counting).
    const sentimentRows = await query(
      `SELECT COALESCE(NULLIF(TRIM(c.sentiment), ''), '__none__') AS k, COUNT(*) AS n
         FROM calls c ${where}
        GROUP BY COALESCE(NULLIF(TRIM(c.sentiment), ''), '__none__')`,
      params
    );
    const statusRows = await query(
      `SELECT COALESCE(cs.name, '__none__') AS k, COUNT(*) AS n
         FROM calls c LEFT JOIN call_statuses cs ON c.status_id = cs.id ${where}
        GROUP BY COALESCE(cs.name, '__none__')`,
      params
    );
    const sentimentCounts = {};
    for (const r of sentimentRows) sentimentCounts[r.k] = Number(r.n) || 0;
    const statusCounts = {};
    for (const r of statusRows) statusCounts[r.k] = Number(r.n) || 0;

    // The table/list applies the status filter (on top of the base filters) so
    // selecting a status shows only calls whose ACTUAL status matches it.
    let listWhere = where;
    const listParams = [...params];
    if (status_id) { listWhere += " AND c.status_id = ?"; listParams.push(status_id); }

    const sql = `
      SELECT
        c.*,
        u.username as agent_name,
        cs.name as status_name,
        dsg.name as designation_name,
        lz.name as zone_name,
        ld.name as district_name,
        la.name as assembly_name,
        -- Show the contact's LATEST saved address (the Contact Page's), not the copy taken when the
        -- call was logged; the call-time copy is kept as address_at_call (and used if the contact
        -- no longer exists).
        c.address as address_at_call,
        CASE WHEN ctc.id IS NOT NULL THEN ctc.address ELSE c.address END as address
      FROM calls c
      LEFT JOIN contacts ctc ON ctc.id = c.contact_id
      LEFT JOIN users u ON c.user_id = u.id
      LEFT JOIN call_statuses cs ON c.status_id = cs.id
      LEFT JOIN designations dsg ON c.designation_id = dsg.id
      LEFT JOIN locations lz ON c.zone_id = lz.id
      LEFT JOIN locations ld ON c.district_id = ld.id
      LEFT JOIN locations la ON c.assembly_id = la.id
      ${listWhere}
      ORDER BY c.called_at DESC LIMIT 1000`;

    // Drop the legacy lok_sabha_id column (kept in the table, no longer a political location) from the response.
    const calls = (await query(sql, listParams)).map(({ lok_sabha_id: _ls, ...r }) => r);
    // Total rows matching the CURRENT view (all filters incl. status), uncapped
    // by the 1000-row display limit — kept for callers that show "N matching".
    const [{ total }] = await query(`SELECT COUNT(*) AS total FROM calls c ${listWhere}`, listParams);
    return Response.json({ calls, total: Number(total) || 0, summary, perDayMinutes, sentimentCounts, statusCounts }, { status: 200 });
  } catch (error) {
    console.error("Error fetching calls:", error);
    return Response.json({ message: "Internal server error" }, { status: 500 });
  }
}

// A deadlock / lock wait / dropped connection is a momentary database condition, not a problem with the call: the save is
// repeated (after its half-written rows are removed) instead of failing a valid submission.
const TRANSIENT_CODES = ["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT", "ECONNRESET", "PROTOCOL_CONNECTION_LOST", "ETIMEDOUT", "EPIPE"];
const isTransient = (e) => TRANSIENT_CODES.includes(e?.code) || e?.errno === 1213 || e?.errno === 1205;
// What the caller is told, from the database's own error class (never the SQL or the call content).
function explainSaveError(e) {
  const m = String(e?.sqlMessage || e?.message || "");
  if (e?.code === "ER_DATA_TOO_LONG" || e?.errno === 1406) return "one of the entries is too long for the database";
  if (e?.code === "ER_NO_REFERENCED_ROW_2" || e?.errno === 1452) {
    // Name the record that is really missing (the constraint's own column) instead of always blaming the contact's location / designation.
    const col = (/FOREIGN KEY \(`([^`]+)`\)/.exec(m) || [])[1];
    if (col === "status_id") return "the selected status no longer exists";
    if (col === "user_id") return "your account could not be matched";
    if (col === "contact_id") return "this contact no longer exists";
    return "this contact refers to a record (designation, zone, district or similar) that no longer exists";
  }
  if (e?.code === "ER_TRUNCATED_WRONG_VALUE" || /Incorrect (date|time|datetime|integer)/i.test(m) || e?.errno === 1292) return "a date, time or number entry is not valid";
  if (/Data truncated/i.test(m) || e?.errno === 1265) return "one of the selected options is not accepted by the database";
  if (isTransient(e) || /timeout|timed out|too many connections/i.test(m)) return "the database is busy";
  return "";
}
const validDate = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v)); if (!m) return false; const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3]; };
const validTime = (v) => { const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(v)); return !!m && +m[1] < 24 && +m[2] < 60 && (m[3] == null || +m[3] < 60); };

// Keeps an id only if the row it refers to still exists (designations table for designation_id, locations for the rest).
async function existingSnapshotIds(ids) {
  const out = {}, locIds = new Set();
  for (const [k, v] of Object.entries(ids)) { out[k] = v ? Number(v) || null : null; if (k !== "designation_id" && out[k]) locIds.add(out[k]); }
  if (locIds.size) {
    const rows = await query(`SELECT id FROM locations WHERE id IN (${[...locIds].map(() => "?").join(",")})`, [...locIds]);
    const have = new Set(rows.map((r) => r.id));
    for (const k of Object.keys(out)) if (k !== "designation_id" && out[k] && !have.has(out[k])) { console.warn(`[calls] snapshot ${k}=${out[k]} no longer exists - stored empty on the call`); out[k] = null; }
  }
  if (out.designation_id) {
    const [d] = await query("SELECT id FROM designations WHERE id = ?", [out.designation_id]);
    if (!d) { console.warn(`[calls] snapshot designation_id=${out.designation_id} no longer exists - stored empty on the call`); out.designation_id = null; }
  }
  return out;
}

export async function POST(req) {
  let body;
  try { body = await req.text(); } catch { return Response.json({ message: "The request was not valid. Please try again." }, { status: 400 }); }
  for (let attempt = 0; ; attempt++) {
    const res = await postOnce(req, body, attempt < 2);
    if (res) return res;
    await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
  }
}

async function postOnce(req, body, canRetry) {
  let insertedCallId = null, ctx = {};
  try {
    const session = await getServerSession(authOptions);
    if (!session) {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }
    // Oversight roles don't log calls as themselves — EXCEPT a Super Admin
    // operating a specific caller's dashboard via the Quick Dashboard Switch,
    // whose calls are recorded under that caller.
    const { userId: actingUserId, impersonating } = await resolveActingUserId(session);
    if (isOversight(session) && !impersonating) {
      return Response.json({ message: "Admins and supervisors cannot log calls. Use a caller account." }, { status: 403 });
    }

    const data = JSON.parse(body);
    ctx = { user: actingUserId, contact: data?.contact_id ?? null, status: data?.status_id ?? null };
    // PERMANENT / TEMPORARY CALLER: a contact held by a Temporary Caller is Disabled for everyone else (no calling entry can be
    // created for it), and a Temporary Caller can only log calls for the contacts assigned to them.
    if (data?.contact_id) {
      await ensureCallerTypeColumn();
      const [held] = await query(
        `SELECT c.assigned_to_user_id, tu.caller_type FROM contacts c LEFT JOIN users tu ON tu.id = c.assigned_to_user_id WHERE c.id = ?`, [data.contact_id]);
      const holderTemp = held && held.assigned_to_user_id != null && normalizeCallerType(held.caller_type) === "temporary";
      if (holderTemp && String(held.assigned_to_user_id) !== String(actingUserId)) {
        return Response.json({ message: "This contact is assigned to a Temporary Caller, so it is disabled for you. It becomes available again when that assignment is removed." }, { status: 403 });
      }
      if (held && String(held.assigned_to_user_id ?? "") !== String(actingUserId) && (await isTemporaryCaller(actingUserId))) {
        return Response.json({ message: "As a Temporary Caller you can only call the contacts assigned to you." }, { status: 403 });
      }
    }
    const {
      destination,
      designation_id,
      person_name,
      address,
      phone_number,
      zone_id,
      district_id,
      assembly_id,
      ward_id,
      polling_station_id,
      booth_id,
      status_id,
      remarks,
      duration_seconds,
      sentiment,
      is_follow_up_required,
      follow_up_date,
      follow_up_time,
      is_vip,
      contact_id,
    } = data;

    if (!person_name || !phone_number || !status_id) {
      return Response.json({ message: "Name, phone number, and status are required" }, { status: 400 });
    }

    // Resolve the status name up front. Sentiment only applies to a connected
    // ("Phone Picked") call — for every other status we store NULL, never a
    // stale sentiment value.
    // The status must be a clean id of an EXISTING status. ("82abc" would be cast to 82 and an unknown id would be saved as-is - or, with a
    // database constraint, surface as an unrelated error.) Anything else is a clear 400 and nothing is written.
    const statusIdNum = typeof status_id === "number" || /^[1-9]\d{0,9}$/.test(String(status_id)) ? Number(status_id) : null;
    const [statusRow] = statusIdNum ? await query("SELECT name FROM call_statuses WHERE id = ?", [statusIdNum]) : [];
    if (!statusRow) return Response.json({ message: "That status is not valid. Please pick a status from the list and save again." }, { status: 400 });
    const statusName = statusRow?.name;
    const finalSentiment = statusName === "Phone Picked" ? (sentiment || null) : null;

    // MEMBER workflow (see lib/memberWorkflow): its statuses / Phone Picked options / follow-up rules apply ONLY to a contact whose
    // Designation is Member, and are enforced here - a contact of any other designation can never submit them.
    const member = contact_id ? await isMemberContact(contact_id) : false;
    const askedFollowUp = !!is_follow_up_required || !!follow_up_date || !!follow_up_time;
    // Rudely Behaved / Busy are not available for a Member contact (My Workspace, quick log).
    if (member && MEMBER_HIDDEN_STATUSES.includes(statusName)) return Response.json({ message: `"${statusName}" is not available for Member contacts.` }, { status: 400 });
    // A Member's Wrong Number reason is one of exactly two options (Invalid/Wrong Number, Belongs to Someone Else).
    if (member && statusName === "Wrong Number" && data.wrong_number_reason && !MEMBER_WRONG_REASON_VALUES.includes(String(data.wrong_number_reason))) {
      return Response.json({ message: "For a Member, the Wrong Number reason must be Invalid/Wrong Number or Belongs to Someone Else." }, { status: 400 });
    }
    // A call logged without a contact record (Log a Call) takes its designation from the chosen designation.
    const memberStatusOk = member || (!contact_id && designation_id ? isMemberName((await query("SELECT name FROM designations WHERE id = ?", [designation_id]))[0]?.name) : false);
    if (!member) {
      if (!memberStatusOk && MEMBER_ONLY_STATUSES.includes(statusName)) return Response.json({ message: `"${statusName}" is available only for Member contacts.` }, { status: 400 });
      if (MEMBER_ONLY_SENTIMENTS.includes(String(sentiment || "").toLowerCase()) && statusName === "Phone Picked") {
        return Response.json({ message: "This Phone Picked option is available only for Member contacts." }, { status: 400 });
      }
    } else {
      if (statusName === "Phone Picked" && !MEMBER_PICKED_VALUES.includes(String(sentiment || ""))) {
        return Response.json({ message: "Please choose Active, or Not Active with Wrong Number / Opponent / Not Interested." }, { status: 400 });
      }
      if (askedFollowUp && !MEMBER_FOLLOWUP_STATUSES.includes(statusName)) {
        return Response.json({ message: "A follow-up can only be scheduled for Not Picked, Not in Service, Switched Off or Incoming Off." }, { status: 400 });
      }
    }
    // NON-MEMBER Regular Calls workflow (every designation except Member): a Caller's Phone Picked carries only Positive / Neutral /
    // Negative (or none), and those outcomes stay inside Regular Calls - they never move the contact to another page / list.
    const regularCaller = !member && !!contact_id && isCaller(session);
    if (regularCaller && statusName === "Phone Picked" && sentiment && !["positive", "neutral", "negative"].includes(String(sentiment).toLowerCase())) {
      return Response.json({ message: "Phone Picked allows Positive, Neutral or Negative." }, { status: 400 });
    }
    // Follow-up date / time: a malformed value is a clear 400 (and the form keeps its entries), not a database error.
    if (follow_up_date && !validDate(follow_up_date)) return Response.json({ message: "The follow-up date is not valid. Please pick it again." }, { status: 400 });
    if (follow_up_time && !validTime(follow_up_time)) return Response.json({ message: "The follow-up time is not valid. Please pick it again." }, { status: 400 });
    // A call logged WITHOUT a contact (Log a Call form): its Zone → District → Assembly → Block must be a valid chain. (A call on an
    // existing contact snapshots the contact's stored locations as they are, so older combinations never block a call.)
    if (!contact_id) {
      const locErr = await validateLocationChain({ zone_id, district_id, assembly_id, ward_id });
      if (locErr) return Response.json({ message: locErr }, { status: 400 });
    }
    // Retry protection: the same caller re-submitting the identical call on the same contact within a few seconds (a double click, or a
    // retry after an uncertain response) returns the call that was already saved instead of adding a second one.
    if (contact_id) {
      const [dup] = await query(
        `SELECT id FROM calls WHERE contact_id = ? AND user_id = ? AND status_id = ? AND COALESCE(remarks,'') = ? AND COALESCE(duration_seconds,0) = ?
            AND called_at >= (NOW() - INTERVAL 10 SECOND) ORDER BY id DESC LIMIT 1`,
        [contact_id, actingUserId, status_id, remarks || "", normalizeDurationSeconds(duration_seconds) || 0]
      );
      if (dup) return Response.json({ message: "Call logged successfully", id: dup.id, duplicate: true }, { status: 200 });
    }
    // The call row keeps a SNAPSHOT of the contact's location / designation ids, and the database enforces them as foreign keys.
    // A contact whose saved zone / district / designation was since removed would make the INSERT fail
    // (ER_NO_REFERENCED_ROW_2) - for that contact alone. Ids that no longer exist are stored as empty on the call only; the
    // contact itself is not touched and the call stays linked to it by contact_id.
    const snap = await existingSnapshotIds({ designation_id, zone_id, district_id, assembly_id, ward_id, polling_station_id, booth_id });
    const lim = await callTextLimits();
    const memberOpponent = member && statusName === "Phone Picked" && finalSentiment === "member_opponent";
    const memberNotInterested = member && statusName === "Phone Picked" && finalSentiment === "not_interested";

    const res = await query(
      `INSERT INTO calls (
        destination, designation_id, person_name, address, phone_number,
        zone_id, district_id, assembly_id, ward_id, polling_station_id, booth_id,
        status_id, remarks, user_id,
        duration_seconds, sentiment, is_follow_up_required, follow_up_date, is_vip,
        contact_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        fitToColumn(destination, lim.destination) || null,
        snap.designation_id,
        fitToColumn(person_name, lim.person_name),
        fitToColumn(address, lim.address) || null,
        fitToColumn(phone_number, lim.phone_number),
        snap.zone_id,
        snap.district_id,
        snap.assembly_id,
        snap.ward_id,
        snap.polling_station_id,
        snap.booth_id,
        status_id,
        remarks || null,
        actingUserId,
        // Never persist a negative/invalid duration, whatever the client sends.
        normalizeDurationSeconds(duration_seconds),
        finalSentiment,
        is_follow_up_required ? 1 : 0,
        follow_up_date ? String(follow_up_date).slice(0, 10) : null,
        is_vip ? 1 : 0,
        contact_id || null,
      ]
    );

    insertedCallId = res.insertId;
    // Logged without a contact (Log a Call): link it to the contact with this number, or create that contact.
    if (!contact_id) {
      try { await syncCallContacts({ phone: phone_number }); } catch (e) { console.error("[call-contact-sync] new call:", e?.message || e); }
    }
    // Persist the optional exact follow-up time on the call (feature-detected).
    const hasFupTime = await hasFollowUpTimeColumn();
    if (hasFupTime) {
      await query("UPDATE calls SET follow_up_time = ? WHERE id = ?",
        [is_follow_up_required && follow_up_time ? follow_up_time : null, res.insertId]);
    }

    // If the call was tied to a contact: clear the lock, update completion / VIP /
    // follow-up state, and hand the contact back to the caller who scheduled the
    // follow-up so it lands in their queue on the right date.
    let isWrongNumber = false;
    if (contact_id) {
      const finalStatuses = ["Phone Picked", "Wrong Number", "Rudely Behaved"];
      const isFinal = !!statusName && finalStatuses.includes(statusName);
      // Wrong Number is triggered by the call STATUS "Wrong Number" OR the
      // "Wrong Number" SENTIMENT explicitly chosen on a CONNECTED ("Phone Picked")
      // call. Use `finalSentiment` — NOT the raw request `sentiment` — so a leftover
      // "wrong_number" sentiment posted alongside a non-connected status (e.g. "Not
      // Picked" from the manual log form, which doesn't reset sentiment on status
      // change) can NEVER accidentally flag the contact Wrong. Wrong is only set when
      // the user explicitly chose the Wrong-Number outcome (status or picked-call
      // sentiment); every other outcome clears it.
      // A DESIGNATED contact (State / Lok Sabha / District / Assembly / Block) is never
      // moved to Wrong Number by a SENTIMENT — the sentiment is still saved on the call,
      // the contact just stays in the main list. The explicit "Wrong Number" call
      // STATUS is unchanged. Enforced here, server-side.
      const sentimentWrong = String(finalSentiment || "").toLowerCase() === "wrong_number";
      // A Member's explicit Not Active -> Wrong Number choice is part of the Member workflow, so the designated-contact exemption does not apply to it.
      const protectedFromSentiment = sentimentWrong && statusName !== "Wrong Number" && !member ? await isDesignatedContact(contact_id) : false;
      isWrongNumber = statusName === "Wrong Number" || (sentimentWrong && !protectedFromSentiment) || memberOpponent;
      if (sentimentWrong && protectedFromSentiment) console.info(`[designated] wrong-number SENTIMENT ignored for designated contact=${contact_id} call=${res.insertId}`);
      // If a follow-up was scheduled, keep the contact open and pin it to this caller.
      const wantsFollowUp = !!is_follow_up_required;
      // Re-logging a call always consumes the previous reminder: set the new
      // follow-up date when one was given, otherwise clear it (so a call-back
      // that logs no new reminder doesn't leave the old future date stuck).
      await query(
        `UPDATE contacts
            SET locked_by_user_id = NULL,
                locked_at = NULL,
                is_completed = CASE WHEN ? AND NOT ? THEN 1 ELSE 0 END,
                follow_up_date = CASE WHEN ? THEN ? ELSE NULL END,
                assigned_to_user_id = CASE WHEN ? THEN ? ELSE assigned_to_user_id END,
                is_vip = CASE WHEN ? THEN 1 ELSE is_vip END
          WHERE id = ?`,
        [
          isFinal ? 1 : 0, wantsFollowUp ? 1 : 0,
          wantsFollowUp ? 1 : 0, follow_up_date ? String(follow_up_date).slice(0, 10) : null,
          wantsFollowUp ? 1 : 0, actingUserId,
          is_vip ? 1 : 0,
          contact_id,
        ]
      );

      // Mirror the exact follow-up time onto the contact (set with a new
      // follow-up, cleared otherwise) so the queue can surface it at the right
      // time. Feature-detected.
      if (hasFupTime) {
        await query(
          "UPDATE contacts SET follow_up_time = CASE WHEN ? THEN ? ELSE NULL END WHERE id = ?",
          [wantsFollowUp ? 1 : 0, follow_up_time || null, contact_id]
        );
      }

      // Wrong Number handling: flag the contact so it moves to the dedicated
      // Wrong Number list; any other outcome clears the flag. Only runs once the
      // optional column exists (added by the deploy migration).
      if (await hasWrongNumberColumn()) {
        // Traceability (§5): log every flag flip with the exact trigger, so a future
        // "why did this become Wrong?" report can be answered from the server logs
        // (no sensitive data — ids + status only).
        if (isWrongNumber) {
          const trigger = statusName === "Wrong Number" ? "status=Wrong Number" : "sentiment=wrong_number (Phone Picked)";
          console.info(`[wrong-number] flag SET contact=${contact_id} call=${res.insertId} by user=${actingUserId} via ${trigger}`);
        }
        await query(
          `UPDATE contacts SET is_wrong_number = ? WHERE id = ?`,
          [isWrongNumber ? 1 : 0, contact_id]
        );
        // Record who/when/why — only ON marking (not on clearing), so the
        // detail columns keep the last time this contact WAS flagged as
        // permanent history, even after a later call outcome un-flags it.
        if (isWrongNumber && (await hasWrongNumberDetailColumns())) {
          await query(
            `UPDATE contacts
                SET wrong_number_reason = ?, wrong_number_notes = ?, wrong_number_at = NOW(),
                    wrong_number_by = ?, wrong_number_call_id = ?
              WHERE id = ?`,
            [memberOpponent ? "other" : (data.wrong_number_reason || null), memberOpponent ? (`Opponent${remarks ? " - " + remarks : ""}`).slice(0, 500) : (remarks || null), session.user.id, res.insertId, contact_id]
          );
        }
      }
    }

    // Not Interested: a Negative / Opponent / Not-a-Supporter sentiment moves the
    // contact into the persistent Not Interested state — excluded from every active/
    // Main contacts list and from assignment until an authorized user EXPLICITLY
    // restores it. Set-only: a later non-negative call must never auto-restore it.
    if (contact_id && (memberNotInterested || (!memberOpponent && !(regularCaller && String(sentiment || "").toLowerCase() === "negative") && ["negative", "opponent", "not_supporter"].includes(String(sentiment || "").toLowerCase())))) {
      // Designated contacts (State / Lok Sabha / District / Assembly / Block) are exempt:
      // the sentiment is recorded on the call but the contact stays in the main list.
      if (!memberNotInterested && await isDesignatedContact(contact_id)) {
        console.info(`[designated] not-interested move skipped for designated contact=${contact_id} call=${res.insertId} sentiment=${sentiment}`);
      } else if (await ensureNotInterestedColumns()) {
        await query(
          `UPDATE contacts SET is_not_interested = 1, not_interested_reason = ?, not_interested_at = NOW() WHERE id = ?`,
          [String(sentiment).toLowerCase(), contact_id]
        );
      }
    }

    emitLiveEvent(LIVE_EVENTS.CALL_LOGGED, { call_id: res.insertId, contact_id: contact_id || null, status: statusName, user_id: session.user.id });
    if (isWrongNumber) emitLiveEvent(LIVE_EVENTS.WRONG_NUMBER_ADDED, { contact_id, call_id: res.insertId });

    return Response.json({ message: "Call logged successfully", id: res.insertId }, { status: 201 });
  } catch (error) {
    // Log WHAT failed (ids + the database's own code/message - never the call content), so a worker-specific failure can be traced.
    const ref = Date.now().toString(36);
    console.error(`[calls] save failed ref=${ref} user=${ctx.user} contact=${ctx.contact} status=${ctx.status} code=${error?.code || ""} sql="${error?.sqlMessage || error?.message || error}"`);
    // A failure after the call row went in must not leave a half-saved call behind (the retry would otherwise duplicate it).
    if (insertedCallId) { await query("DELETE FROM calls WHERE id = ?", [insertedCallId]).catch(() => {}); }
    if (error instanceof SyntaxError) return Response.json({ message: "The request was not valid. Please try again." }, { status: 400 });
    if (canRetry && isTransient(error)) return null;
    const why = explainSaveError(error);
    return Response.json({ message: `The call could not be saved${why ? ` because ${why}` : ""} - your entries are still on screen, please try again (ref ${ref}${error?.code ? `, ${error.code}` : ""}).` }, { status: 500 });
  }
}
