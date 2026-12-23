import { query } from "@/lib/db";
import { canReviewRfa, normalizeRole, ROLES } from "@/lib/permissions";
import { callerZoneAccess } from "@/lib/callerZoneScope";
import { effectiveZoneSql } from "@/lib/assignmentRules";

// Review for Announce (RfA): a Supervisor-2 submits a Contact; the Super Admin
// reviews it. One table, one row per submission:
//   contact_id             → the Contact (never copied)
//   submitted_by_user_id   → the submitting Supervisor-2 (+ a name snapshot)
//   status                 → Pending → Correct | Incorrect (the Super Admin's verdict on the
//                            submitted contact information; Incorrect needs a reason)
//   active_contact_id      → equals contact_id while the review is Pending or Correct,
//                            NULL once Incorrect. UNIQUE, so the database itself
//                            refuses a second active review for a Contact (repeated
//                            clicks / concurrent requests); an Incorrect Contact frees
//                            the slot and may be resubmitted.
export const RFA_STATUSES = ["Pending", "Correct", "Incorrect"];
let ensured = false;
export async function ensureRfaSchema() {
  if (ensured) return;
  await query(
    `CREATE TABLE IF NOT EXISTS contact_rfa_reviews (
       id INT AUTO_INCREMENT PRIMARY KEY,
       contact_id INT NOT NULL,
       submitted_by_user_id INT NULL,
       submitted_by_name VARCHAR(150) NULL,
       status VARCHAR(20) NOT NULL DEFAULT 'Pending',
       active_contact_id INT NULL,
       submitted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
       reviewed_by_user_id INT NULL,
       reviewed_by_name VARCHAR(150) NULL,
       reviewed_at TIMESTAMP NULL DEFAULT NULL,
       review_remark TEXT NULL,
       UNIQUE KEY uq_rfa_active_contact (active_contact_id),
       KEY idx_rfa_contact (contact_id),
       KEY idx_rfa_status (status),
       KEY idx_rfa_submitter (submitted_by_user_id)
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
  );
  // One-time rename of the earlier verdict labels (Approved → Correct, Rejected →
  // Incorrect). Same rows, same ids, same active_contact_id; a no-op once migrated.
  await query("UPDATE contact_rfa_reviews SET status = 'Correct' WHERE status = 'Approved'");
  await query("UPDATE contact_rfa_reviews SET status = 'Incorrect' WHERE status = 'Rejected'");
  // Additive columns:
  //   caller_remark      — the contact's Permanent Caller Remark as it was when submitted (the live one is shown too)
  //   submitted_by_role  — supervisor (Supervisor-2) | caller (Zone Contact)
  //   removed_*          — "Already Entered" entry removed from the RfA list (the contact itself is never touched)
  const have = new Set((await query(`SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'contact_rfa_reviews'`)).map((r) => r.c));
  for (const [n, ddl] of [["caller_remark", "TEXT NULL"], ["submitted_by_role", "VARCHAR(20) NULL"], ["removed_at", "DATETIME NULL"],
    ["removed_by_user_id", "INT NULL"], ["removed_by_name", "VARCHAR(150) NULL"], ["removed_match_contact_id", "INT NULL"]]) {
    if (have.has(n)) continue;
    try { await query(`ALTER TABLE contact_rfa_reviews ADD COLUMN ${n} ${ddl}`); }
    catch (e) { if (!/duplicate column/i.test(e?.message || "")) throw e; }
  }
  ensured = true;
}

// SQL expression: the Contact's CURRENT review status (its latest review), or NULL.
export const RFA_STATUS_SQL = `(SELECT r.status FROM contact_rfa_reviews r WHERE r.contact_id = c.id AND r.removed_at IS NULL ORDER BY r.id DESC LIMIT 1)`;
// A review that was removed from the RfA list (Already Entered) no longer counts anywhere.
export const RFA_LIVE = "r.removed_at IS NULL";

// The Contact List's RfA Status filter: ?rfa_status=pending|correct|incorrect -> the contact's CURRENT (latest) review has that status.
// A contact that was never submitted has no review, so it matches none of the three. Returns { where, params } for " AND ...", or
// { error } for any other value (nothing is guessed).
export const RFA_FILTER_VALUES = { pending: "Pending", correct: "Correct", incorrect: "Incorrect" };
export async function rfaStatusFilterClause(value, alias = "c") {
  const v = String(value ?? "").trim().toLowerCase();
  if (!v) return { where: "", params: [] };
  const status = RFA_FILTER_VALUES[v];
  if (!status) return { error: "Unknown RfA status." };
  await ensureRfaSchema();
  return { where: ` AND (SELECT r.status FROM contact_rfa_reviews r WHERE r.contact_id = ${alias}.id AND r.removed_at IS NULL ORDER BY r.id DESC LIMIT 1) = ?`, params: [status] };
}

// WHO may use the RfA Review List, and on which contacts:
//   { all: true }            Super Admin / Supervisor-2 — every review
//   { zoneId }               a Permanent Caller with Zone Contacts — only reviews of contacts in their CURRENT Zone
//   null                     nobody else
export async function rfaAccess(session) {
  if (!session?.user) return null;
  if (canReviewRfa(session)) return { all: true };
  if (normalizeRole(session.user.role) !== ROLES.CALLER) return null;
  const z = await callerZoneAccess(session);
  return z?.zoneId ? { zoneId: Number(z.zoneId), userId: z.userId } : null;
}
// " AND …" limiting a query over contacts `c` to what `access` may see.
export function rfaScope(access, alias = "c") {
  if (!access) return { where: " AND 1=0", params: [] };
  if (access.all) return { where: "", params: [] };
  return { where: ` AND ${effectiveZoneSql(alias)} = ?`, params: [access.zoneId] };
}

// ALREADY ENTERED: the reviewed contact matches ANOTHER Contact List record on all seven fields — Name, Phone Number
// (last 10 digits), Zone, Assembly, District, Lok Sabha and Designation. Returns Map(contactId → matching contact id).
const PHONE10 = (col) => `RIGHT(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(${col},' ',''),'-',''),'+',''),'(',''),')',''),'.',''), 10)`;
export async function alreadyEnteredMap(contactIds) {
  const ids = [...new Set((contactIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const out = new Map();
  if (!ids.length) return out;
  const keySql = (where, params) => query(
    `SELECT c.id, LOWER(TRIM(c.person_name)) AS nm, ${PHONE10("c.phone_number")} AS p10,
            ${effectiveZoneSql("c")} AS zone_id, c.assembly_id, c.district_id,
            COALESCE(c.lok_sabha_id, (SELECT ld.parent_id FROM locations ld JOIN locations lp ON lp.id = ld.parent_id AND lp.type = 'lok_sabha' WHERE ld.id = c.district_id)) AS ls_id,
            COALESCE((SELECT GROUP_CONCAT(DISTINCT cd.designation_id ORDER BY cd.designation_id) FROM contact_designations cd WHERE cd.contact_id = c.id), CAST(c.designation_id AS CHAR)) AS des
       FROM contacts c WHERE ${where}`, params);
  const src = await keySql(`c.id IN (${ids.map(() => "?").join(",")})`, ids);
  const phones = [...new Set(src.map((r) => r.p10).filter((p) => p && p.length >= 10))];
  if (!phones.length) return out;
  const cands = await keySql(`${PHONE10("c.phone_number")} IN (${phones.map(() => "?").join(",")})`, phones);
  const key = (r) => [r.nm, r.p10, r.zone_id, r.assembly_id, r.district_id, r.ls_id, r.des].map((v) => (v == null ? "" : String(v))).join("|");
  const byKey = new Map();
  for (const c of cands) { const k = key(c); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(Number(c.id)); }
  for (const r of src) {
    if (!r.nm || !r.p10) continue;
    const other = (byKey.get(key(r)) || []).find((id) => id !== Number(r.id));
    if (other) out.set(Number(r.id), other);
  }
  return out;
}
