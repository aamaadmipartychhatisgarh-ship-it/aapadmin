import { query } from "@/lib/db";

// CONTACT LIST — Photo & Address checkbox filters (Search & Filters). Each is a two-way filter:
//   has_address=1 → only contacts WITH an address      has_address=0 → only contacts WITHOUT one
//   has_photo=1   → only contacts WITH an uploaded photo has_photo=0   → only contacts WITHOUT one
//   (parameter absent → not applied — the count cards, Wrong # / Duplicates views and older callers)
// Both together AND, so the list, its count, "select all matching", exports and bulk distribution all hold the same records.
// "Has a photo" is the SAME test the Photo Update Count card uses; the alias `w` (workers) must be joined for the photo test.

// The photo_verified column is CREATED here if it is missing (added once, never dropped; NULL = not checked yet), so every server
// process — and every role — always applies the SAME photo rule. Previously each process remembered "column missing" forever
// when it started before the column existed, so two laptops served by different processes could get different Photo /
// No Photo results and counts. Only a confirmed column is cached; a failed check is retried on the next request.
let verifiedColReady = false;
async function hasPhotoVerifiedCol() {
  if (verifiedColReady) return true;
  try {
    const cols = await query("SHOW COLUMNS FROM contacts LIKE 'photo_verified'");
    if (!cols.length) await query("ALTER TABLE contacts ADD COLUMN photo_verified TINYINT NULL");
    verifiedColReady = true;
    return true;
  } catch (e) {
    // Another process may have added it at the same moment — check once more, else fall back for THIS request only.
    try { verifiedColReady = (await query("SHOW COLUMNS FROM contacts LIKE 'photo_verified'")).length > 0; } catch { /* ignore */ }
    return verifiedColReady;
  }
}

const ADDRESS_SQL = (a) => `(${a}.address IS NOT NULL AND TRIM(${a}.address) <> '')`;

// SQL (boolean) for "this contact has a photo" — ONE rule for every list, count, export and role (Admin, Supervisor, Zone
// Contacts): a photo the photo check has confirmed, or — not checked yet — a stored photo reference; a photo the check found
// missing / broken (photo_verified = 0) is "No Photo". (The old `verified: false` option is ignored, so roles can't differ.)
export async function photoSql(alias = "c") {
  const ref = `COALESCE(NULLIF(TRIM(${alias}.photo_url), ''), NULLIF(TRIM(w.photo_url), '')) IS NOT NULL`;
  if (await hasPhotoVerifiedCol()) return `(${alias}.photo_verified = 1 OR (${alias}.photo_verified IS NULL AND ${ref}))`;
  return `(${ref})`;
}

// " AND …" for the given has_address / has_photo values ("1" | "0" | anything else = not applied).
export async function mediaFilterSql({ hasAddress, hasPhoto }, alias = "c", opts = {}) {
  let sql = "";
  const a = String(hasAddress ?? ""), p = String(hasPhoto ?? "");
  if (a === "1") sql += ` AND ${ADDRESS_SQL(alias)}`;
  else if (a === "0") sql += ` AND NOT ${ADDRESS_SQL(alias)}`;
  if (p === "1" || p === "0") {
    const ps = await photoSql(alias);
    sql += p === "1" ? ` AND ${ps}` : ` AND NOT IFNULL(${ps}, 0)`;
  }
  return sql;
}
