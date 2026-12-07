import { query } from "@/lib/db";
import { normalizeRole, ROLES } from "@/lib/permissions";
import { MEMBER_DESIGNATION } from "@/lib/memberWorkflowShared";

// PERMANENT vs TEMPORARY CALLER (User Management → Caller Type; users.caller_type, added once, never dropped).
//   permanent (default — every existing caller): works the complete calling data of their Zone, as before.
//   temporary: works ONLY the contacts an Admin assigned to them — no Zone pool, no Zone Contacts page, no Zone needed — and
//              may only be given contacts whose designation is Member or blank.
// A contact has ONE assignee column, so a contact held by a Temporary Caller can never also be with a Permanent Caller. In the
// Permanent Caller's Zone list it stays visible but Disabled (greyed out, cannot be called) until the Temporary assignment is removed
// (by an Admin or by a Permanent Caller of that Zone) — then it is simply back in the Zone, available again.

export const CALLER_TYPES = [
  { key: "permanent", label: "Permanent Caller" },
  { key: "temporary", label: "Temporary Caller" },
];
export const normalizeCallerType = (v) => (String(v || "").toLowerCase() === "temporary" ? "temporary" : "permanent");

let colPromise;
export function ensureCallerTypeColumn() {
  if (!colPromise) {
    colPromise = query("SHOW COLUMNS FROM users LIKE 'caller_type'")
      .then(async (r) => { if (!r.length) await query("ALTER TABLE users ADD COLUMN caller_type VARCHAR(16) NULL"); return true; })
      .catch((e) => { console.error("[caller type] column:", e?.message || e); colPromise = undefined; return false; });
  }
  return colPromise;
}

// "temporary" | "permanent" for a CALLER user id; null for any other role / unknown user.
export async function callerTypeOf(userId) {
  if (!userId) return null;
  const has = await ensureCallerTypeColumn();
  const [u] = await query(`SELECT role${has ? ", caller_type" : ""} FROM users WHERE id = ?`, [userId]);
  if (!u || normalizeRole(u.role) !== ROLES.CALLER) return null;
  return normalizeCallerType(u.caller_type);
}
export async function isTemporaryCaller(userId) {
  return (await callerTypeOf(userId)) === "temporary";
}

// SQL (no leading AND): "contact `a` may go to a Temporary Caller" — its designations are all Member, or it has none.
// The designation SET (contact_designations) is the authority; only a contact without a set falls back to contacts.designation_id.
export function tempEligibleSql(a = "c") {
  return `(NOT EXISTS (SELECT 1 FROM contact_designations tcd JOIN designations td ON td.id = tcd.designation_id
                        WHERE tcd.contact_id = ${a}.id AND LOWER(TRIM(td.name)) <> '${MEMBER_DESIGNATION}')
           AND (EXISTS (SELECT 1 FROM contact_designations tcx WHERE tcx.contact_id = ${a}.id)
                OR ${a}.designation_id IS NULL
                OR ${a}.designation_id IN (SELECT tm.id FROM designations tm WHERE LOWER(TRIM(tm.name)) = '${MEMBER_DESIGNATION}')))`;
}
// SQL (no leading AND): "contact `a` is currently with a Temporary Caller".
export function heldByTemporarySql(a = "c") {
  return `EXISTS (SELECT 1 FROM users tu WHERE tu.id = ${a}.assigned_to_user_id AND tu.caller_type = 'temporary')`;
}
// Of these contact ids, the ones NOT eligible for a Temporary Caller (executor: query or a connection's query).
export async function ineligibleForTemporary(ids, exec = query) {
  const list = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!list.length) return [];
  const res = await exec(`SELECT c.id FROM contacts c WHERE c.id IN (${list.map(() => "?").join(",")}) AND NOT ${tempEligibleSql("c")}`, list);
  const rows = Array.isArray(res?.[0]) ? res[0] : res;   // conn.query returns [rows, fields]
  return rows.map((r) => Number(r.id));
}
export const TEMP_ONLY_MESSAGE = "A Temporary Caller can only be given contacts with the Member designation or no designation.";
