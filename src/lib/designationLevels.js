// PROMPT 13 — a Designation is associated with a single hierarchy LEVEL, so the
// Designation Hierarchy page (State / Zone / Lok Sabha / District / Assembly /
// Block) can show each location's own level-appropriate designations.
//
// Canonical level keys match the geographic-level keys used by the hierarchy
// API (contacts/hierarchy) and the location master `type` values, except
// "block" maps to the location master's `ward` type. Keeping the SAME keys here
// means a designation's `level` lines up 1:1 with the hierarchy level selector.
export const DESIGNATION_LEVELS = [
  { key: "state", label: "State" },
  { key: "zone", label: "Zone" },
  { key: "lok_sabha", label: "Lok Sabha" },
  { key: "district", label: "District" },
  { key: "assembly", label: "Assembly" },
  { key: "block", label: "Block" },
  { key: "member", label: "Member" },
];

// THE ONE MAPPING of designation level → Political Location (State → Zone → District → Assembly → Block → Member).
// `fields` are the location columns (contacts / forms) a holder of a designation of that level must have; the deepest
// one is last. State has none (there is one State). A Member is linked through their Block. Party Lok Sabha is retired.
export const LOCATION_FIELDS = ["zone_id", "district_id", "assembly_id", "ward_id"];
export const LOCATION_FIELD_LABEL = { zone_id: "Zone", district_id: "District", assembly_id: "Assembly", ward_id: "Block" };
const LEVEL_DEPTH = { state: 0, zone: 1, district: 2, assembly: 3, block: 4, member: 4 };
export const locationFieldsForLevel = (level) => LOCATION_FIELDS.slice(0, LEVEL_DEPTH[level] ?? 0);

// For the designation(s) picked on a form: which location fields to ask for. A contact with several designations needs
// the deepest of them. No designation, or one with no mapped level → every field (nothing can be assumed).
export function locationFieldsForLevels(levels = []) {
  const known = levels.filter((l) => l in LEVEL_DEPTH);
  if (!levels.length || known.length !== levels.length) return [...LOCATION_FIELDS];
  return LOCATION_FIELDS.slice(0, Math.max(...known.map((l) => LEVEL_DEPTH[l])));
}

// The same, for the designation ids picked on a form against the Designation Master list.
export function locationFieldsFor(designationIds = [], designations = []) {
  const picked = designationIds.filter(Boolean).map((id) => designations.find((d) => String(d.id) === String(id))?.level || "");
  return locationFieldsForLevels(picked);
}

export const DESIGNATION_LEVEL_KEYS = DESIGNATION_LEVELS.map((l) => l.key);

const LABEL_BY_KEY = new Map(DESIGNATION_LEVELS.map((l) => [l.key, l.label]));

export function isValidDesignationLevel(key) {
  return LABEL_BY_KEY.has(key);
}

export function designationLevelLabel(key) {
  return LABEL_BY_KEY.get(key) || null;
}

// Lazily add the nullable `level` column to the designations table (idempotent).
// Existing rows keep level = NULL until an admin assigns one; nothing breaks.
let ensured = false;
export async function ensureDesignationLevelColumn(query) {
  if (ensured) return;
  // Defensive: a failed SHOW/ALTER (locked table, permissions) must NOT bubble up
  // and turn a plain designations read/write into a 500 — the feature-detected
  // callers already cope with a missing column. Log and move on.
  try {
    const cols = await query("SHOW COLUMNS FROM designations LIKE 'level'");
    if (cols.length === 0) {
      await query("ALTER TABLE designations ADD COLUMN level VARCHAR(32) NULL AFTER name");
    }
    ensured = true;
  } catch (e) {
    console.error("[designationLevels] ensureDesignationLevelColumn:", e?.message || e);
  }
}
