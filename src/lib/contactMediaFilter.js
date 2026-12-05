import { query } from "@/lib/db";

// CONTACT LIST — Photo & Address checkbox filters (Search & Filters). Each is a two-way filter:
//   has_address=1 → only contacts WITH an address      has_address=0 → only contacts WITHOUT one
//   has_photo=1   → only contacts WITH an uploaded photo has_photo=0   → only contacts WITHOUT one
//   (parameter absent → not applied — the count cards, Wrong # / Duplicates views and older callers)
// Both together AND, so the list, its count, "select all matching", exports and bulk distribution all hold the same records.
// "Has a photo" is the SAME test the Photo Update Count card uses; the alias `w` (workers) must be joined for the photo test.

let verifiedColPromise;
async function hasPhotoVerifiedCol() {
  if (!verifiedColPromise) {
    verifiedColPromise = query("SHOW COLUMNS FROM contacts LIKE 'photo_verified'").then((r) => r.length > 0).catch(() => false);
  }
  return verifiedColPromise;
}

const ADDRESS_SQL = (a) => `(${a}.address IS NOT NULL AND TRIM(${a}.address) <> '')`;

// SQL (boolean) for "this contact has a photo". `verified`: use the recovery-verified flag where the column exists (the admin
// list's rule); otherwise the plain reference test (the supervisor list's rule).
export async function photoSql(alias = "c", { verified = true } = {}) {
  const ref = `COALESCE(NULLIF(TRIM(${alias}.photo_url), ''), NULLIF(TRIM(w.photo_url), '')) IS NOT NULL`;
  if (verified && (await hasPhotoVerifiedCol())) return `(${alias}.photo_verified = 1 OR (${alias}.photo_verified IS NULL AND ${ref}))`;
  return `(${ref})`;
}

// " AND …" for the given has_address / has_photo values ("1" | "0" | anything else = not applied).
export async function mediaFilterSql({ hasAddress, hasPhoto }, alias = "c", opts = {}) {
  let sql = "";
  const a = String(hasAddress ?? ""), p = String(hasPhoto ?? "");
  if (a === "1") sql += ` AND ${ADDRESS_SQL(alias)}`;
  else if (a === "0") sql += ` AND NOT ${ADDRESS_SQL(alias)}`;
  if (p === "1" || p === "0") {
    const ps = await photoSql(alias, opts);
    sql += p === "1" ? ` AND ${ps}` : ` AND NOT IFNULL(${ps}, 0)`;
  }
  return sql;
}
