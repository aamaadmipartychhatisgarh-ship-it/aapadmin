import { query, getPool } from "@/lib/db";
import { normalizeRole, ROLES } from "@/lib/permissions";
import { tempEligibleSql, ensureCallerTypeColumn, normalizeCallerType } from "@/lib/callerType";
import { contactsHaveAssignedAt, contactsHaveAssignedBy, effectiveZoneSql } from "@/lib/assignmentRules";
import { ensureContactAssignmentsSchema, endAssignments } from "@/lib/contactAssignments";
import { logAudit } from "@/lib/audit";
import { zoneIdsOf, ensureTerritoryColumns } from "@/lib/userTerritory";

// WHO MANAGES A CONTACT'S ASSIGNMENT — decided by its designation, two separate systems that never overlap:
//
//   MEMBER contacts (designation Member, or no designation at all) → ADMIN-managed.
//     Only an Admin / Supervisor assigns them (to any caller) and removes them (Contact List per-row control, Distribute,
//     Unassign). Permanent Callers never pull them from the Zone pool and cannot remove them.
//
//   POST contacts (any other designation / post) → ZONE-managed.
//     They belong to the Zone of the contact (its own Zone, else its district's Zone) and are worked ONLY by that Zone's
//     Permanent Caller(s): Zone Contacts → Assign to me / Remove Assignment, and the Workspace pool (Start Next Call, daily
//     top-up). Admins / Supervisors cannot assign, remove or transfer them; Temporary Callers and other Zones' callers never
//     get them. A post contact found with anyone else (an older manual assignment, a caller moved to another Zone, a Temporary
//     Caller) is returned to its Zone automatically (reconcilePostAssignments) — only the assignment fields change; the
//     contact, its calls and history stay as they are, and the assignment history records why.
//
// There is one assignee column on a contact, so a contact can never have two assignments.

export const ADMIN_POST_MESSAGE = "Contacts with a designation other than Member are assigned automatically to their Zone's Permanent Caller — only Member contacts can be assigned or removed here.";
export const CALLER_MEMBER_MESSAGE = "Member contacts are assigned and removed by an Admin only.";

// SQL (no leading AND) — "contact `a` is a Member contact (Admin-managed)": all its designations are Member, or it has none.
export const memberContactSql = (a = "c") => tempEligibleSql(a);
// SQL (no leading AND) — "contact `a` is a post contact (Zone-managed)".
export const postContactSql = (a = "c") => `NOT ${tempEligibleSql(a)}`;

// Of these contact ids, the POST (Zone-managed) ones. exec: query, or a connection's query.
export async function postContactsAmong(ids, exec = query) {
  const list = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!list.length) return [];
  const res = await exec(`SELECT c.id FROM contacts c WHERE c.id IN (${list.map(() => "?").join(",")}) AND ${postContactSql("c")}`, list);
  const rows = Array.isArray(res?.[0]) ? res[0] : res;   // conn.query returns [rows, fields]
  return rows.map((r) => Number(r.id));
}

// The contact's Zone, exactly as the Contact Page shows it (own Zone, else its district's Zone).

// Return every POST contact that is held by someone other than a Permanent Caller of its own Zone to that Zone's pool.
// Kept as they are: a Permanent Caller with no Zone set (nothing to compare), and contacts whose Zone is unknown.
// Throttled (runs at most once a minute per server process) and safe to call from any request.
let lastRun = 0, running = null;
export function reconcilePostAssignments({ force = false } = {}) {
  if (running) return running;
  if (!force && Date.now() - lastRun < 60000) return Promise.resolve(0);
  lastRun = Date.now();
  running = releaseMisrouted("", [])
    .catch((e) => { console.error("[contacts] reconcile post assignments:", e?.message || e); return 0; })
    .finally(() => { running = null; });
  return running;
}

// The same check for the contacts held by ONE user — immediate, run whenever that caller's Workspace loads or they start a
// call, so a post contact can never be worked by a caller who is not its Zone's Permanent Caller, even for a moment.
export function releaseMisroutedFor(userId) {
  if (!userId) return Promise.resolve(0);
  return releaseMisrouted(" AND c.assigned_to_user_id = ?", [userId]).catch((e) => { console.error("[contacts] release misrouted:", e?.message || e); return 0; });
}

async function releaseMisrouted(extraWhere, extraParams) {
  {
    await ensureCallerTypeColumn();
    await ensureTerritoryColumns();
    const rows = await query(
      `SELECT c.id, c.assigned_to_user_id AS uid, u.role, u.caller_type, u.scope_zone_id, u.scope_zone_ids, u.username, ${effectiveZoneSql("c")} AS zone_id
         FROM contacts c LEFT JOIN users u ON u.id = c.assigned_to_user_id
        WHERE c.assigned_to_user_id IS NOT NULL AND ${postContactSql("c")}${extraWhere}`, extraParams);
    const wrong = rows.filter((r) => {
      if (!r.role) return true;                                              // the user no longer exists
      if (normalizeRole(r.role) !== ROLES.CALLER) return true;               // not a caller
      if (normalizeCallerType(r.caller_type) === "temporary") return true;   // Temporary Callers only work Member contacts
      const zones = zoneIdsOf(r);                                            // every Zone of the caller (primary first)
      if (!zones.length || r.zone_id == null) return false;                  // nothing to compare — leave it
      return !zones.some((z) => String(z) === String(r.zone_id));            // a Permanent Caller of NONE of its Zone
    });
    if (!wrong.length) return 0;
    await ensureContactAssignmentsSchema();
    const stampAt = await contactsHaveAssignedAt();
    const stampBy = await contactsHaveAssignedBy();
    let released = 0;
    for (let i = 0; i < wrong.length; i += 500) {
      const part = wrong.slice(i, i + 500);
      const conn = await getPool().getConnection();
      try {
        await conn.beginTransaction();
        const done = [];
        for (const r of part) {
          // Conditional on the same holder, so a change made meanwhile is never overwritten.
          const [res] = await conn.query(
            `UPDATE contacts SET assigned_to_user_id = NULL${stampAt ? ", assigned_at = NULL" : ""}${stampBy ? ", assigned_by_user_id = NULL" : ""},
                    locked_by_user_id = NULL, locked_at = NULL
              WHERE id = ? AND assigned_to_user_id = ?`, [r.id, r.uid]);
          if (res.affectedRows === 1) done.push(r.id);
        }
        if (done.length) await endAssignments(conn, done, "returned_to_zone");
        await conn.commit();
        released += done.length;
      } catch (e) {
        await conn.rollback().catch(() => {});
        console.error("[contacts] reconcile post assignments:", e?.message || e);
      } finally { conn.release(); }
    }
    if (released) {
      logAudit(null, { action: "contact.post_returned_to_zone", entityType: "contacts", entityId: null,
        details: { released, sample: wrong.slice(0, 50).map((r) => ({ id: r.id, from: r.username || r.uid, zone_id: r.zone_id })) } }).catch(() => {});
    }
    return released;
  }
}

// An Admin import / create that set an assignee on a POST contact: that assignment is not the Admin's to make — clear it
// (the contact goes to its Zone's pool, for its Permanent Caller). `where`/`params` pick the just-created rows.
// exec: query, or a connection's query. Returns how many were cleared.
export async function clearAdminAssignmentOnPost(where, params, exec = query) {
  const run = async (sql, p) => { const r = await exec(sql, p); return Array.isArray(r?.[0]) || r?.[0]?.affectedRows != null ? r[0] : r; };
  const rows = await run(`SELECT c.id FROM contacts c WHERE c.assigned_to_user_id IS NOT NULL AND ${postContactSql("c")} AND ${where}`, params);
  const ids = rows.map((r) => Number(r.id));
  if (!ids.length) return 0;
  const cols = new Set((await run("SHOW COLUMNS FROM contacts", [])).map((r) => r.Field));
  const sets = ["assigned_to_user_id = NULL", ...["assigned_at", "assigned_by_user_id"].filter((k) => cols.has(k)).map((k) => `${k} = NULL`)];
  await run(`UPDATE contacts SET ${sets.join(", ")} WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  return ids.length;
}
