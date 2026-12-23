import { query } from "@/lib/db";

// Worker profile extras on `contacts` (Add / Edit Worker): additive columns only.
//   age                      SMALLINT  (1–120)
//   occupation               'private' | 'business'
//   private_remark           TEXT  (shown when Occupation = Private)
//   business_remark          TEXT  (shown when Occupation = Business)
//   permanent_caller_remark  TEXT  (+ who / when last saved) — the caller's standing remark about the worker; it travels
//                                  with the contact into RfA Review.
// Remarks for the occupation NOT selected are kept in the database (never wiped), only hidden by the form.
import { OCCUPATIONS, occupationLabel } from "@/lib/occupationOptions";
export { OCCUPATIONS, occupationLabel };
export const PROFILE_EXTRA_FIELDS = ["age", "occupation", "private_remark", "business_remark", "permanent_caller_remark"];

const COLS = [
  ["age", "SMALLINT NULL"],
  ["occupation", "VARCHAR(20) NULL"],
  ["private_remark", "TEXT NULL"],
  ["business_remark", "TEXT NULL"],
  ["permanent_caller_remark", "TEXT NULL"],
  ["permanent_caller_remark_by", "INT NULL"],
  ["permanent_caller_remark_at", "DATETIME NULL"],
];
let ready;
export function ensureProfileExtraColumns() {
  if (!ready) {
    ready = (async () => {
      const have = new Set((await query(
        `SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'contacts'
            AND COLUMN_NAME IN (${COLS.map(() => "?").join(",")})`, COLS.map((c) => c[0]))).map((r) => r.c));
      for (const [n, ddl] of COLS) {
        if (have.has(n)) continue;
        try { await query(`ALTER TABLE contacts ADD COLUMN ${n} ${ddl}`); }
        catch (e) { if (!/duplicate column/i.test(e?.message || "")) throw e; }
      }
      return true;
    })().catch((e) => { ready = undefined; console.error("[contacts] ensureProfileExtraColumns:", e?.message || e); return false; });
  }
  return ready;
}

// Validate + normalise the extras in a request body. Only keys PRESENT in the body are returned (a form that does not send
// a field never clears it). → { values: { col: value }, error? }
export function normalizeProfileExtras(data) {
  const values = {};
  if (!data || typeof data !== "object") return { values };
  if ("age" in data) {
    const raw = String(data.age ?? "").trim();
    if (!raw) values.age = null;
    else if (!/^\d{1,3}$/.test(raw) || Number(raw) < 1 || Number(raw) > 120) return { values, error: "Age must be a whole number between 1 and 120." };
    else values.age = Number(raw);
  }
  if ("occupation" in data) {
    const v = String(data.occupation ?? "").trim().toLowerCase();
    if (v && !OCCUPATIONS.some((o) => o.value === v)) return { values, error: "Occupation must be Private or Business." };
    values.occupation = v || null;
  }
  for (const k of ["private_remark", "business_remark", "permanent_caller_remark"]) {
    if (k in data) {
      const t = String(data[k] ?? "").replace(/\r\n?/g, "\n").trim();
      if (t.length > 2000) return { values, error: "A remark can be at most 2000 characters." };
      values[k] = t || null;
    }
  }
  return { values };
}

// Apply normalised extras to a contact (UPDATE). The Permanent Caller Remark also records who saved it and when.
export async function saveProfileExtras(contactId, values, userId) {
  const keys = Object.keys(values || {});
  if (!keys.length) return 0;
  if (!(await ensureProfileExtraColumns())) return 0;
  const sets = keys.map((k) => `${k} = ?`);
  const vals = keys.map((k) => values[k]);
  if ("permanent_caller_remark" in values) { sets.push("permanent_caller_remark_by = ?", "permanent_caller_remark_at = NOW()"); vals.push(userId || null); }
  vals.push(Number(contactId));
  const r = await query(`UPDATE contacts SET ${sets.join(", ")} WHERE id = ?`, vals);
  return r.affectedRows || 0;
}

// "28 Years | 10th Pass | 2 Wheeler" style summary (parts that are empty are left out).
export function profileSummary({ age, qualification, vehicle }) {
  return [age ? `${age} Years` : "", qualification || "", vehicle || ""].filter(Boolean).join(" | ");
}
