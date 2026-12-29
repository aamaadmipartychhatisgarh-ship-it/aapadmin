import { query } from "@/lib/db";
import { canReviewRfa, normalizeRole, ROLES } from "@/lib/permissions";
import { callerZoneAccess } from "@/lib/callerZoneScope";
import { effectiveZoneSql } from "@/lib/assignmentRules";
import { activeDesignationSql } from "@/lib/designationRetired";
import { ensureDesignationLevelColumn } from "@/lib/designationLevels";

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
    ["removed_by_user_id", "INT NULL"], ["removed_by_name", "VARCHAR(150) NULL"], ["removed_match_contact_id", "INT NULL"],
    // list_removed_* — "Remove" in the RfA Review list's Action column: hides the record from the RfA list ONLY. The review,
    // its status, the contact, Announcement Pending / Register and every other list are not changed.
    ["list_removed_at", "DATETIME NULL"], ["list_removed_by_user_id", "INT NULL"], ["list_removed_by_name", "VARCHAR(150) NULL"]]) {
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
//   { zoneId, zoneIds }      a Permanent Caller with Zone Contacts — only reviews of contacts in their assigned Zone(s)
//                            (every Zone assigned to them; zoneIds falls back to [zoneId] while only one is stored)
//   null                     nobody else
export async function rfaAccess(session) {
  if (!session?.user) return null;
  if (canReviewRfa(session)) return { all: true };
  if (normalizeRole(session.user.role) !== ROLES.CALLER) return null;
  const z = await callerZoneAccess(session);
  const zoneIds = [...new Set((Array.isArray(z?.zoneIds) && z.zoneIds.length ? z.zoneIds : [z?.zoneId]).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  return zoneIds.length ? { zoneId: zoneIds[0], zoneIds, userId: z.userId } : null;
}
// " AND …" limiting a query over contacts `c` to what `access` may see.
export function rfaScope(access, alias = "c") {
  if (!access) return { where: " AND 1=0", params: [] };
  if (access.all) return { where: "", params: [] };
  const ids = access.zoneIds?.length ? access.zoneIds : [access.zoneId];
  return ids.length === 1
    ? { where: ` AND ${effectiveZoneSql(alias)} = ?`, params: [ids[0]] }
    : { where: ` AND ${effectiveZoneSql(alias)} IN (${ids.map(() => "?").join(",")})`, params: ids };
}
// Is review `rid` inside what `access` may see? (A Zone Caller may act only on their own Zone's contacts — checked on the
// server, not just hidden in the UI.)
export async function rfaReviewVisible(rid, access) {
  if (!Number.isInteger(rid) || rid <= 0) return false;
  const sc = rfaScope(access, "c");
  const rows = await query(`SELECT r.id FROM contact_rfa_reviews r LEFT JOIN contacts c ON c.id = r.contact_id WHERE r.id = ?${sc.where}`, [rid, ...sc.params]);
  return rows.length > 0;
}

// LIST FILTERS of the RfA Review List (GET /api/rfa, the same for the list, its counts and the Excel / PDF exports).
// All read-only and combined with AND:
//   start_date, end_date  YYYY-MM-DD, by the RfA submission date (submitted_at), both days INCLUSIVE, India time.
//                         end_date before start_date → error (400).
//   zone_id               the linked contact's effective Zone
//   district_id, assembly_id, block_id (alias ward_id)   the linked contact's District / Assembly / Block
//   designation_id        the linked contact holds that designation (contact_designations, or its legacy designation_id)
//   q                     name or phone contains
// Returns { where: " AND …", params, applied: [[label, value]…] } or { error }. Nothing is guessed: a malformed value is an error.
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const IST_OFFSET_S = 5.5 * 3600;
function istDayStart(s) {
  const m = DATE_RE.exec(String(s || ""));
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(t);
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  return t / 1000 - IST_OFFSET_S; // unix seconds of 00:00 IST that day
}
export async function rfaListFilters(sp, alias = "c") {
  const get = (k) => String(sp.get(k) ?? "").trim();
  const where = [], params = [], applied = [];
  const sd = get("start_date"), ed = get("end_date");
  const s0 = sd ? istDayStart(sd) : null, e0 = ed ? istDayStart(ed) : null;
  if (sd && s0 == null) return { error: "Start Date is not a valid date (YYYY-MM-DD)." };
  if (ed && e0 == null) return { error: "End Date is not a valid date (YYYY-MM-DD)." };
  if (s0 != null && e0 != null && e0 < s0) return { error: "End Date must be the same as or after Start Date." };
  // submitted_at is a TIMESTAMP: FROM_UNIXTIME gives the same instant in the session time zone, so the comparison is exact.
  // Clamped to the TIMESTAMP range (FROM_UNIXTIME gives NULL past 2038-01-19, which would match nothing).
  const TS_MAX = 2147483647;
  if (s0 != null) { where.push("r.submitted_at >= FROM_UNIXTIME(?)"); params.push(Math.min(Math.max(s0, 0), TS_MAX)); applied.push(["Start Date", sd]); }
  if (e0 != null) { where.push("r.submitted_at < FROM_UNIXTIME(?)"); params.push(Math.min(Math.max(e0 + 86400, 1), TS_MAX)); applied.push(["End Date", ed]); }
  const ids = {};
  for (const [k, alt] of [["state_id"], ["zone_id"], ["district_id"], ["assembly_id"], ["block_id", "ward_id"], ["designation_id"]]) {
    const raw = get(k) || (alt ? get(alt) : "");
    if (!raw) continue;
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) return { error: `Invalid ${k.replace("_id", "")}.` };
    ids[k] = n;
  }
  const locName = async (id) => (await query("SELECT name FROM locations WHERE id = ?", [id]))[0]?.name || `#${id}`;
  if (ids.state_id && !ids.zone_id) { where.push(`${effectiveZoneSql(alias)} IN (SELECT sz.id FROM locations sz WHERE sz.type = 'zone' AND sz.parent_id = ?)`); params.push(ids.state_id); applied.push(["State", await locName(ids.state_id)]); }
  if (ids.zone_id) { where.push(`${effectiveZoneSql(alias)} = ?`); params.push(ids.zone_id); applied.push(["Zone", await locName(ids.zone_id)]); }
  if (ids.district_id) { where.push(`${alias}.district_id = ?`); params.push(ids.district_id); applied.push(["District", await locName(ids.district_id)]); }
  if (ids.assembly_id) { where.push(`${alias}.assembly_id = ?`); params.push(ids.assembly_id); applied.push(["Assembly", await locName(ids.assembly_id)]); }
  if (ids.block_id) { where.push(`${alias}.ward_id = ?`); params.push(ids.block_id); applied.push(["Block", await locName(ids.block_id)]); }
  if (ids.designation_id) {
    // Only an ACTIVE designation of the master may be filtered on (retired ones are not offered anywhere).
    await ensureDesignationLevelColumn(query);
    const [d] = await query(`SELECT d.id, d.name FROM designations d WHERE d.id = ? AND ${activeDesignationSql("d")}`, [ids.designation_id]);
    if (!d) return { error: "Unknown designation." };
    const hasCd = (await query("SHOW TABLES LIKE 'contact_designations'")).length > 0;
    where.push(hasCd
      ? `(EXISTS (SELECT 1 FROM contact_designations cdf WHERE cdf.contact_id = ${alias}.id AND cdf.designation_id = ?) OR ${alias}.designation_id = ?)`
      : `${alias}.designation_id = ?`);
    params.push(...(hasCd ? [d.id, d.id] : [d.id]));
    applied.push(["Designation", d.name]);
  }
  const q = get("q").slice(0, 100);
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    where.push(`(${alias}.person_name LIKE ? OR ${alias}.phone_number LIKE ?)`);
    params.push(like, like);
    applied.push(["Search", q]);
  }
  return { where: where.map((w) => ` AND ${w}`).join(""), params, applied };
}

// ALREADY ENTERED: the reviewed contact matches ANOTHER Contact List record on all seven fields — Name, Phone Number
// (last 10 digits), Zone, Assembly, District and Designation (Lok Sabha is no longer a political location, so it is not
// part of the key — the District already pins the place). Returns Map(contactId → matching contact id).
const PHONE10 = (col) => `RIGHT(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(${col},' ',''),'-',''),'+',''),'(',''),')',''),'.',''), 10)`;
export async function alreadyEnteredMap(contactIds) {
  const ids = [...new Set((contactIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const out = new Map();
  if (!ids.length) return out;
  const keySql = (where, params) => query(
    `SELECT c.id, LOWER(TRIM(c.person_name)) AS nm, ${PHONE10("c.phone_number")} AS p10,
            ${effectiveZoneSql("c")} AS zone_id, c.assembly_id, c.district_id,
            COALESCE((SELECT GROUP_CONCAT(DISTINCT cd.designation_id ORDER BY cd.designation_id) FROM contact_designations cd WHERE cd.contact_id = c.id), CAST(c.designation_id AS CHAR)) AS des
       FROM contacts c WHERE ${where}`, params);
  const src = await keySql(`c.id IN (${ids.map(() => "?").join(",")})`, ids);
  const phones = [...new Set(src.map((r) => r.p10).filter((p) => p && p.length >= 10))];
  if (!phones.length) return out;
  const cands = await keySql(`${PHONE10("c.phone_number")} IN (${phones.map(() => "?").join(",")})`, phones);
  const key = (r) => [r.nm, r.p10, r.zone_id, r.assembly_id, r.district_id, r.des].map((v) => (v == null ? "" : String(v))).join("|");
  const byKey = new Map();
  for (const c of cands) { const k = key(c); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(Number(c.id)); }
  for (const r of src) {
    if (!r.nm || !r.p10) continue;
    const other = (byKey.get(key(r)) || []).find((id) => id !== Number(r.id));
    if (other) out.set(Number(r.id), other);
  }
  return out;
}
