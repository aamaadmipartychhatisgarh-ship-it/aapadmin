import { NextResponse } from "next/server";
import { mediaFilterSql } from "@/lib/contactMediaFilter";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isSupervisorRole, normalizeRole, ROLES } from "@/lib/permissions";
import { query, getPool } from "@/lib/db";
import { contactsHaveAssignedAt, contactsHaveAssignedBy } from "@/lib/assignmentRules";
import { buildContactPersonFilter } from "@/lib/contactFilter";
import { statusWhere } from "@/lib/contactStatus";
import { notWrongNumberClause, notNotInterestedClause, notPendingClause } from "@/lib/contactExtras";
import { repeatOffExclusion } from "@/lib/repeatOff";
import { ensureContactAssignmentsSchema, recordAssignments, completedAmong } from "@/lib/contactAssignments";
import { logAudit } from "@/lib/audit";
import { emitLiveEvent, LIVE_EVENTS } from "@/lib/liveEvents";
import { supervisorScopeFilter, supervisorCallerScopeFilter } from "@/lib/supervisorScope";
import { ensureCallerTypeColumn, normalizeCallerType, tempEligibleSql } from "@/lib/callerType";

// Supervisor-scoped mirror of POST /api/contacts/bulk-distribute. Two layers
// of enforcement, both server-side (never trust the client's caller_ids or
// filters): the contact selection is scoped via supervisorScopeFilter, and
// every target caller_id is independently verified to be a caller WITHIN
// this supervisor's territory via supervisorCallerScopeFilter — so a
// tampered request naming an out-of-territory caller id is rejected outright
// rather than silently handing them contacts.
const UPDATE_CHUNK_SIZE = 1000;

export async function POST(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isSupervisorRole(session)) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const callerIds = Array.isArray(body.caller_ids) ? body.caller_ids.map(Number).filter(Boolean) : [];
    const mode = body.mode === "perCaller" ? "perCaller" : "even";
    const perCaller = Math.max(0, Number(body.per_caller) || 0);

    if (callerIds.length === 0) {
      return NextResponse.json({ message: "Select at least one caller." }, { status: 400 });
    }
    if (mode === "perCaller" && perCaller <= 0) {
      return NextResponse.json({ message: "Enter how many contacts per caller." }, { status: 400 });
    }

    // Every target must be an ACTIVE caller. A caller outside this supervisor's territory (a different permanent
    // Zone) may still receive an explicit, hand-picked selection of contacts from this territory as a TEMPORARY
    // other-Zone assignment - the caller's own Zone is never changed. Automatic/filtered distribution keeps the
    // territory rule.
    const placeholders = callerIds.map(() => "?").join(",");
    const hasExplicit = Array.isArray(body.contact_ids) && body.contact_ids.length > 0;
    const callerScope = hasExplicit ? { where: "AND u.is_active <> 0", params: [] } : supervisorCallerScopeFilter(session.user, "u");
    const validRows = await query(
      `SELECT id, role, username FROM users u WHERE u.id IN (${placeholders}) ${callerScope.where}`,
      [...callerIds, ...callerScope.params]
    );
    const callers = validRows.filter((u) => normalizeRole(u.role) === ROLES.CALLER);
    if (callers.length !== callerIds.length) {
      return NextResponse.json({ message: hasExplicit ? "One or more selected callers are not active callers." : "One or more selected callers are not in your territory." }, { status: 403 });
    }
    // Temporary Callers take only Member / no-designation contacts, so they are distributed on their own (never mixed with
    // Permanent Callers in one run), and only eligible contacts are handed out to them.
    await ensureCallerTypeColumn();
    const typeRows = await query(`SELECT id, caller_type FROM users WHERE id IN (${callerIds.map(() => "?").join(",")})`, callerIds);
    const tempCount = typeRows.filter((u) => normalizeCallerType(u.caller_type) === "temporary").length;
    if (tempCount && tempCount !== callerIds.length) {
      return NextResponse.json({ message: "Distribute to Temporary Callers separately from Permanent Callers — Temporary Callers only take Member / no-designation contacts." }, { status: 400 });
    }
    const tempOnly = tempCount > 0;

    // Default FALSE (§8): preserve existing assignments unless the request
    // EXPLICITLY opts in — pooling never silently steals another caller's
    // contacts. Only unassigned pool contacts are handed out by default.
    const reassign = body.reassign === true;

    // Explicit checkbox selection takes over targeting entirely — see the
    // admin route (src/app/api/contacts/bulk-distribute/route.js) for why
    // status/geo/search filters are skipped rather than ANDed in when present.
    const explicitIds = Array.isArray(body.contact_ids)
      ? [...new Set(body.contact_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
      : [];

    let where = " WHERE 1=1";
    const params = [];
    let workerJoin = "";
    const status = body.status;
    if (explicitIds.length > 0) {
      const ph = explicitIds.map(() => "?").join(",");
      where += ` AND c.id IN (${ph})`;
      params.push(...explicitIds);
    } else {
      const statusCond = statusWhere(status);
      if (statusCond) where += ` AND ${statusCond}`;
      const idListFn = (v) => [...new Set(String(v ?? "").split(",").map((s) => parseInt(s, 10)).filter((n) => Number.isInteger(n) && n > 0))];
      const person = buildContactPersonFilter({
        zone_id: body.zone_id,
        lok_sabha_id: body.lok_sabha_id,
        district_id: body.district_id,
        assembly_ids: idListFn(body.assembly_ids ?? body.assembly_id),
        designation_ids: idListFn(body.designation_ids ?? body.designation_id),
      });
      where += person.where;
      params.push(...person.params);
      if (body.search) {
        where += " AND (c.person_name LIKE ? OR c.phone_number LIKE ?)";
        params.push(`%${body.search}%`, `%${body.search}%`);
      }
      // Photo / Address checkboxes — same rule as the supervisor list.
      where += await mediaFilterSql({ hasAddress: body.has_address, hasPhoto: body.has_photo }, "c", { verified: false });
      workerJoin = "LEFT JOIN workers w ON w.id = c.worker_id";
    }
    where += await notWrongNumberClause("c");
    where += await notPendingClause("c"); // caller submissions awaiting approval are not live
    where += await notNotInterestedClause("c");
    where += await repeatOffExclusion("c");
    if (!reassign) where += " AND c.assigned_to_user_id IS NULL";
    // Strict territory scope — the contact set this supervisor may ever touch.
    // Always applied, explicit selection or not.
    const scope = supervisorScopeFilter(session.user, "c");
    where += " " + scope.where;
    params.push(...scope.params);

    if (tempOnly) where += ` AND ${tempEligibleSql("c")}`;   // only Member / no-designation contacts for Temporary Callers
    const capacity = mode === "perCaller" ? perCaller * callers.length : null;
    const limitSql = capacity ? " LIMIT " + capacity : "";
    const stampAssignedAt = await contactsHaveAssignedAt();
    const stampAssignedBy = await contactsHaveAssignedBy();

    let matchedTotal = 0;
    let assigned = 0;
    let completedCount = 0;
    let dbUpdatedTotal = 0;
    const perCounts = {};
    const mismatches = [];

    await ensureContactAssignmentsSchema();
    const conn = await getPool().getConnection();
    try {
      await conn.beginTransaction();

      const [countRows] = await conn.query(
        `SELECT COUNT(*) AS matchedTotal FROM contacts c ${workerJoin} ${where}`,
        params
      );
      matchedTotal = Number(countRows[0].matchedTotal);

      const [idRows] = await conn.query(
        `SELECT c.id FROM contacts c ${workerJoin} ${where}
          ORDER BY ${reassign ? "c.id ASC" : "(c.assigned_to_user_id IS NOT NULL), c.id ASC"} ${limitSql}
          FOR UPDATE`,
        params
      );

      if (idRows.length === 0) {
        await conn.commit();
        return NextResponse.json({ assigned: 0, matched_total: matchedTotal, per_caller_counts: {} });
      }

      const buckets = new Map(callers.map((c) => [c.id, []]));
      idRows.forEach((row, i) => {
        const callerId = callers[i % callers.length].id;
        buckets.get(callerId).push(row.id);
      });

      for (const c of callers) {
        const ids = buckets.get(c.id);
        perCounts[c.username] = ids.length;
        if (ids.length === 0) continue;
        for (let i = 0; i < ids.length; i += UPDATE_CHUNK_SIZE) {
          const chunk = ids.slice(i, i + UPDATE_CHUNK_SIZE);
          const ph = chunk.map(() => "?").join(",");
          const [result] = await conn.query(
            `UPDATE contacts SET assigned_to_user_id = ?${stampAssignedAt ? ", assigned_at = NOW()" : ""}${stampAssignedBy ? ", assigned_by_user_id = ?" : ""},
                    locked_by_user_id = NULL, locked_at = NULL WHERE id IN (${ph})`,
            stampAssignedBy ? [c.id, session.user.id, ...chunk] : [c.id, ...chunk]
          );
          if (result.affectedRows !== chunk.length) {
            // The database did not touch every row we meant to move: undo the whole batch and fail - never report
            // an assignment that did not fully persist.
            mismatches.push({ caller: c.username, intended: chunk.length, dbAffected: result.affectedRows, ids: chunk });
            throw new Error(`assignment not fully saved (${result.affectedRows}/${chunk.length})`);
          }
          dbUpdatedTotal += result.affectedRows;
          await recordAssignments(conn, chunk, c.id, session.user.id);
        }
        assigned += ids.length;
      }

      completedCount = await completedAmong(conn, idRows.map((r) => r.id));
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }

    if (mismatches.length) console.error("supervisor bulk-distribute: affectedRows mismatch", mismatches);

    await logAudit(session, {
      action: "contacts.distribute",
      entityType: "contacts",
      details: {
        matched_total: matchedTotal, assigned, db_updated: dbUpdatedTotal,
        per_caller_counts: perCounts, mode, per_caller: mode === "perCaller" ? perCaller : undefined,
        reassign, status: status || "all", supervisor: true,
        explicit_selection: explicitIds.length > 0 ? explicitIds.length : undefined,
        mismatches: mismatches.length ? mismatches : undefined,
      },
    });
    if (assigned > 0) emitLiveEvent(LIVE_EVENTS.CONTACT_ASSIGNED, { count: assigned });
    return NextResponse.json({
      assigned, matched_total: matchedTotal, db_updated: dbUpdatedTotal,
      per_caller_counts: perCounts, failed: assigned - dbUpdatedTotal, completed_not_in_workspace: completedCount,
    });
  } catch (err) {
    console.error("supervisor bulk-distribute error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
