import { zoneNameSql } from "@/lib/assignmentRules";
// Server-side sorting for the Contacts list + exports. The whitelist maps a small
// set of client sort keys to safe SQL ORDER expressions — so the sort is applied
// in the database over the COMPLETE filtered dataset (never a client-side sort of
// one page), and the SAME order is reused by the Excel / PDF / Print exports.
//
// Every alias used here (c, w, dsg, ld, la) exists in BOTH the
// list query and the export query (contactExport.fetchContactExportRows), and the
// designation subquery is alias-independent (keyed on c.id), so ONE expression
// sorts screen and export identically. Only columns guaranteed to exist in every
// deployment are listed, so ORDER BY can never reference a missing column.
const SORT_COLUMNS = {
  name: "c.person_name",
  phone: "c.phone_number",
  // Sorting by "Designation" follows the Designation Master order (the numeric
  // sort_order), NEVER the designation name — a contact's best (lowest) mastered
  // sort_order, else its legacy designation's, else a sentinel so un-ordered
  // designations sort last. (§4/§5: Master order, never alphabetical.)
  designation: `COALESCE(
    (SELECT MIN(dd.sort_order)
       FROM contact_designations cd JOIN designations dd ON dd.id = cd.designation_id
      WHERE cd.contact_id = c.id AND dd.sort_order IS NOT NULL),
    (SELECT dgl.sort_order FROM designations dgl WHERE dgl.id = c.designation_id),
    1000000)`,
  zone: zoneNameSql("c"),
  // (No Lok Sabha key: Lok Sabha is no longer a political location — a stale ?sort=lok_sabha falls back to default.)
  district: "ld.name",
  assembly: "la.name",
  address: "c.address",
};

// All whitelisted columns are text; blanks are pushed to the end (both
// directions) and the case-insensitive column collation gives natural A–Z / Z–A.
// A stable id tiebreaker keeps paging deterministic. Numeric/int columns, were
// any added here, would sort by their native type automatically (so "2,10,100"
// orders numerically, not lexically).
export function buildContactOrderBy(sort, dir) {
  const key = String(sort || "").trim();
  const expr = SORT_COLUMNS[key];
  if (!expr) return null; // unknown/blank → caller keeps its default order
  const direction = String(dir || "").toLowerCase() === "desc" ? "DESC" : "ASC";
  return `(${expr} IS NULL OR ${expr} = '') ASC, ${expr} ${direction}, c.id DESC`;
}

// The sort keys the UI may offer (kept in one place so the client and server
// agree on what is sortable).
export const SORTABLE_KEYS = Object.keys(SORT_COLUMNS);

// --- Default Contact List order: photo first, then designation priority -------
// Priority 1: contacts WITH a photo come first.
// Priority 2: within each group, designation (party organisation) level State → Lok Sabha → District
//             → Assembly → Block → Member (unknown last).
// Priority 3: a stable, deterministic tiebreak (existing default) so equal-rank
//             rows never shuffle between page loads.
// Every expression uses only aliases present in BOTH the list and export queries
// (c, w, dsg) plus the alias-independent contact_designations subquery (keyed on
// c.id), so screen and exports order identically — at the DB level, BEFORE
// pagination — and no rows are ever loaded into Node just to sort.

// A contact HAS a photo when its resolved photo (own, else the linked worker's)
// is a non-empty stored reference — the SAME definition the has_photo count and
// the displayed photo use, so the group a contact lands in matches what is shown.
export const CONTACT_PHOTO_AVAILABLE_SQL =
  `(COALESCE(NULLIF(TRIM(c.photo_url), ''), NULLIF(TRIM(w.photo_url), '')) IS NOT NULL)`;

// Map a designation TEXT value to its level number (1..6); 7 = unknown/other.
// Keyword + case-insensitive, so spelling/casing variants map correctly (§12);
// a higher level wins when several keywords appear. Never alphabetical (§14).
function levelCase(col) {
  return `CASE
    WHEN LOWER(${col}) LIKE '%state%' THEN 1
    WHEN LOWER(${col}) LIKE '%lok%sabha%' THEN 2
    WHEN LOWER(${col}) LIKE '%district%' THEN 3
    WHEN LOWER(${col}) LIKE '%assembly%' OR LOWER(${col}) LIKE '%vidhan%' THEN 4
    WHEN LOWER(${col}) LIKE '%block%' THEN 5
    WHEN LOWER(${col}) LIKE '%member%' THEN 6
    ELSE 7 END`;
}

// The contact's DESIGNATION MASTER order: the BEST (lowest) sort_order among its
// MANY designations (indexed subquery on contact_designations.contact_id — no
// N+1); else its legacy single designation's sort_order; else a sentinel so a
// contact with no mastered/ordered designation sorts last. This is the authoritative
// Master sequence (§4/§5), never a name or keyword.
export const CONTACT_MASTER_ORDER_SQL = `COALESCE(
  (SELECT MIN(dd.sort_order)
     FROM contact_designations cd JOIN designations dd ON dd.id = cd.designation_id
    WHERE cd.contact_id = c.id AND dd.sort_order IS NOT NULL),
  (SELECT dgl.sort_order FROM designations dgl WHERE dgl.id = c.designation_id),
  1000000)`;

// A keyword→level fallback (State→…→Member) used ONLY as a secondary tiebreak so
// contacts whose designations have no configured sort_order still group sensibly
// by level instead of collapsing to id order. It never overrides a real sort_order.
export const CONTACT_DESIGNATION_PRIORITY_SQL = `COALESCE(
  (SELECT MIN(${levelCase("dd.name")})
     FROM contact_designations cd JOIN designations dd ON dd.id = cd.designation_id
    WHERE cd.contact_id = c.id),
  NULLIF(${levelCase("w.position")}, 7),
  NULLIF(${levelCase("dsg.name")}, 7),
  7)`;

// LOCATION HIERARCHY order (v0.1.738): State → Zone → District → Vidhan Sabha → Block → Member, each level in its
// Master Data sequence (locations.sort_order, then name). Within a parent, the contacts placed AT that level (no child
// location saved) come first, then each child group — so every contact sits under its own State / Zone / District /
// Vidhan Sabha / Block. Contacts with no location at all come last. The contact's Zone = its own Zone, else its
// District's Zone. Uses only aliases present in the list, export and Active Workers queries (c, ld, la, lw).
const CONTACT_ZONE_ID_SQL = "COALESCE(c.zone_id, ld.parent_id)";   // ld = the contact's District (its parent is the Zone)
const seq = (alias) => `COALESCE(${alias}.sort_order, 999999) ASC, ${alias}.name ASC, ${alias}.id ASC`;
export const CONTACT_HIERARCHY_ORDER_SQL = [
  `(${CONTACT_ZONE_ID_SQL} IS NULL AND c.district_id IS NULL AND c.assembly_id IS NULL AND c.ward_id IS NULL) ASC`,
  // State (the Zone's parent), then Zone
  // (one lookup gives the Zone's own sequence and its State's: state_seq * 1e6 + zone_seq)
  `(${CONTACT_ZONE_ID_SQL} IS NULL) ASC`,
  `COALESCE((SELECT COALESCE(hst.sort_order, 999) * 1000000 + COALESCE(hz.sort_order, 999999) FROM locations hz LEFT JOIN locations hst ON hst.id = hz.parent_id WHERE hz.id = ${CONTACT_ZONE_ID_SQL}), 999999999999) ASC`,
  `${CONTACT_ZONE_ID_SQL} ASC`,
  // District → Vidhan Sabha → Block (a contact at the parent level first)
  `(c.district_id IS NOT NULL) ASC`, seq("ld"),
  `(c.assembly_id IS NOT NULL) ASC`, seq("la"),
  `(c.ward_id IS NOT NULL) ASC`, seq("lw"),
].join(", ");

// DESIGNATION LEVEL + RANK (v0.1.740) — the primary default order of the Contact List:
//   1 State → 2 Zone → 3 District → 4 Assembly → 5 Block level designations, 6 Member, then 7 a designation with no / a
//   retired level, and 8 NO designation at the very bottom. Within a level: the configured Designation Rank
//   (designations.rank, mirrored into sort_order by /api/designations/rank). Levels never mix.
// A contact with several designations is placed by its HIGHEST one (lowest level number, then best rank); a contact whose
// designations are not in contact_designations falls back to its legacy single designation_id.
const levelNum = (col) => `(CASE ${col} WHEN 'state' THEN 1 WHEN 'zone' THEN 2 WHEN 'district' THEN 3 WHEN 'assembly' THEN 4 WHEN 'block' THEN 5 WHEN 'member' THEN 6 ELSE 7 END)`;
// sort_order = the Designation Rank (the rank editor mirrors `rank` into it; sort_order exists on every database).
const levelRank = (a) => `(${levelNum(`${a}.level`)} * 100000000 + COALESCE(${a}.sort_order, 99999999))`;
export const CONTACT_LEVEL_RANK_SQL = `COALESCE(
  (SELECT MIN(${levelRank("dlr")}) FROM contact_designations cdl JOIN designations dlr ON dlr.id = cdl.designation_id WHERE cdl.contact_id = c.id),
  (SELECT ${levelRank("dlg")} FROM designations dlg WHERE dlg.id = c.designation_id),
  900000000)`;

// The full default ORDER BY (used by the list, search results AND the exports when no explicit column sort is chosen, so
// they always agree): designation level → Designation Rank (blank designation last); then, among contacts holding the same
// designation, the location hierarchy State → Zone → District → Vidhan Sabha → Block; then photo first; then a stable tiebreak.
export const CONTACT_DEFAULT_ORDER_BY =
  `${CONTACT_LEVEL_RANK_SQL} ASC, ${CONTACT_HIERARCHY_ORDER_SQL}, ${CONTACT_PHOTO_AVAILABLE_SQL} DESC, c.is_completed ASC, c.id DESC`;
