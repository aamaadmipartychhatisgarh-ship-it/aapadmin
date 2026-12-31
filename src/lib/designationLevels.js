// PROMPT 13 — a Designation is associated with a single hierarchy LEVEL, so the
// Designation Hierarchy page (State / Zone / Lok Sabha / District / Assembly /
// Block) can show each location's own level-appropriate designations.
//
// Canonical level keys match the geographic-level keys used by the hierarchy
// API (contacts/hierarchy) and the location master `type` values, except
// "block" maps to the location master's `ward` type. Keeping the SAME keys here
// means a designation's `level` lines up 1:1 with the hierarchy level selector.
//
// The hierarchy is State → Zone → District → Assembly → Block → Member (v0.1.724). "member" = the posts held by a party
// member / worker of a Block (Booth Worker, Karyakarta …): a Member's location is its Block (contacts.ward_id).
// Lok Sabha is RETIRED (lib/designationRetired): its key stays VALID so old rows keep working, but it is never offered.
export const DESIGNATION_LEVELS = [
  { key: "state", label: "State" },
  { key: "zone", label: "Zone" },
  { key: "district", label: "District" },
  { key: "assembly", label: "Assembly" },
  { key: "block", label: "Block" },
  { key: "member", label: "Member" },
];
export const RETIRED_DESIGNATION_LEVELS = [{ key: "lok_sabha", label: "Lok Sabha" }];

// Every key a stored row may carry (the six + the retired one). Pickers use DESIGNATION_LEVELS.
export const DESIGNATION_LEVEL_KEYS = [...DESIGNATION_LEVELS, ...RETIRED_DESIGNATION_LEVELS].map((l) => l.key);

const LABEL_BY_KEY = new Map([...DESIGNATION_LEVELS, ...RETIRED_DESIGNATION_LEVELS].map((l) => [l.key, l.label]));

export function isValidDesignationLevel(key) {
  return LABEL_BY_KEY.has(key);
}

// A level that may be newly chosen (never the retired Lok Sabha level).
export function isOfferedDesignationLevel(key) {
  return DESIGNATION_LEVELS.some((l) => l.key === key);
}

export function designationLevelLabel(key) {
  return LABEL_BY_KEY.get(key) || null;
}

// ---- Designation level → which Political Location fields a contact needs ----------------------------------------
// The contact location fields (Zone → District → Assembly → Block). State is the single State (no field); a Member's
// location is its Block. A contact with several designations uses the DEEPEST level; none → null (every field, as before).
export const LOCATION_FIELD_ORDER = ["zone", "district", "assembly", "block"];
// The DEEPEST location field a holder of each level must have (v0.1.741):
//   • every designation except Member → State, Zone, District, Assembly (Vidhan Sabha) AND Block are all mandatory;
//   • Member → exempt: Assembly and Block optional, Zone → District only.
const LEVEL_TO_FIELD = { state: "block", zone: "block", district: "block", assembly: "block", block: "block", member: "district" };
// v0.1.747 (by request): Zone, District, Assembly and Block are OPTIONAL for every designation — no red *, no save check, no
// server refusal. LEVEL_TO_FIELD above is kept for when the rule is wanted again: set this to true to re-enable it.
export const LOCATION_MANDATORY = false;
const FIELD_LABEL = { zone: "Zone", district: "District", assembly: "Assembly", block: "Block" };

// levels: designation level keys (unknown / retired / empty ignored). Returns the deepest required field — "district" |
// "assembly" | "block" — or null (no level decides it): the `maxLevel` prop of PoliticalLocationFields.
export function deepestLocationLevel(levels = []) {
  let best = null;   // the deepest REQUIRED field among the designations
  for (const raw of levels || []) {
    const f = LEVEL_TO_FIELD[String(raw || "").trim().toLowerCase()];
    if (!f) continue;
    if (best == null || LOCATION_FIELD_ORDER.indexOf(f) > LOCATION_FIELD_ORDER.indexOf(best)) best = f;
  }
  return best;
}

// The location fields a maxLevel asks for, in order: "district" → ["zone", "district"]; "state" → []; null → all four.
export function locationFieldsFor(maxLevel) {
  if (maxLevel == null) return [...LOCATION_FIELD_ORDER];
  if (maxLevel === "state") return [];
  const i = LOCATION_FIELD_ORDER.indexOf(maxLevel);
  return i < 0 ? [...LOCATION_FIELD_ORDER] : LOCATION_FIELD_ORDER.slice(0, i + 1);
}

// The same mapping as contacts columns, for the server check and the data check: the deepest column is the last one.
export const LOCATION_FIELDS = ["zone_id", "district_id", "assembly_id", "ward_id"];
export const LOCATION_FIELD_LABEL = { zone_id: "Zone", district_id: "District", assembly_id: "Assembly", ward_id: "Block" };
export const locationFieldsForLevel = (level) => (LOCATION_MANDATORY && LEVEL_TO_FIELD[level] ? LOCATION_FIELDS.slice(0, locationFieldsFor(LEVEL_TO_FIELD[level]).length) : []);

// "Location needed: Zone → District" / "Location needed: none (State level)" / null when no designation decides it.
export function locationNeededHint(maxLevel) {
  if (maxLevel == null) return null;
  const f = locationFieldsFor(maxLevel);
  return f.length ? `Location needed: ${f.map((x) => FIELD_LABEL[x]).join(" → ")}` : "Location needed: none (State level)";
}

// Client-side save check for the contact forms: the location fields the selected designations make mandatory that are
// still empty → a message (null when complete). `loc` = { zone_id, district_id, assembly_id, ward_id | ward_name }.
export function missingLocationMessage(maxLevel, loc = {}) {
  const has = (v) => v != null && String(v).trim() !== "" && String(v) !== "0";
  const missing = locationFieldsFor(maxLevel ?? "state").filter((f) => !(f === "block" ? has(loc.ward_id) || has(loc.ward_name) : has(loc[`${f}_id`])));
  if (!maxLevel || !missing.length) return null;
  const names = missing.map((f) => (f === "assembly" ? "Assembly (Vidhan Sabha)" : FIELD_LABEL[f]));
  return `Please select ${names.join(", ")} — mandatory for the selected designation.`;
}

// maxLevel from selected designation ids + the /api/designations list ({ id, level }).
export function maxLevelForDesignationIds(ids = [], designations = []) {
  if (!LOCATION_MANDATORY) return null;   // nothing mandatory: every location field shown, none required
  const byId = new Map((designations || []).map((d) => [String(d.id), d.level]));
  return deepestLocationLevel((ids || []).filter((x) => x != null && x !== "").map((x) => byId.get(String(x))));
}

// ---- One-time review + mapping of designations saved WITHOUT a (valid) level, by NAME -----------------------------
// Rules (the leading word of the name): State / Pradesh → state; Zone → zone; District / Zila / Jila → district; Assembly / Vidhansabha /
// Vidhan Sabha → assembly; Block → block; Booth / Member / Karyakarta / Worker / Volunteer → member. Anything else
// (e.g. "Coordinator") is NOT guessed: it stays NULL and is reported for review.
const NAME_LEVEL_RULES = [
  [/^(state|pradesh)\b/i, "state"],
  [/^(district|zila|jila)\b/i, "district"],
  [/^(assembly|vidhan\s*sabha|vidhansabha|vidhansbha)\b/i, "assembly"],
  [/^block\b/i, "block"],
  [/^(booth|member|karyakarta|worker|volunteer)\b/i, "member"],
];
// { level, reason } — level null when the name does not decide it.
export function levelFromDesignationName(name) {
  const base = String(name || "").replace(/,\s*[^,]*\bwing\s*$/i, "").replace(/\s+/g, " ").trim();
  if (!base) return { level: null, reason: "No name" };
  if (/^zone\b/i.test(base)) return { level: "zone", reason: "Zone post" };
  if (/^(lok\s*sabha|loksabha)\b/i.test(base)) return { level: null, reason: "Lok Sabha post (retired level) — not mapped" };
  const hit = NAME_LEVEL_RULES.find(([re]) => re.test(base));
  return hit ? { level: hit[1], reason: `Name starts with the ${LABEL_BY_KEY.get(hit[1])} level word` } : { level: null, reason: "Name does not say the level" };
}

export const DESIGNATION_LEVEL_MAP_LEDGER = "designation_level_map_v1";
const LOG_TABLE = "designation_level_migration_log";

async function ensureLevelLog(query) {
  await query(`CREATE TABLE IF NOT EXISTS app_migrations (name VARCHAR(128) PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await query(
    `CREATE TABLE IF NOT EXISTS ${LOG_TABLE} (
       id INT AUTO_INCREMENT PRIMARY KEY,
       migration VARCHAR(128) NOT NULL,
       designation_id INT NOT NULL,
       designation_name VARCHAR(255) NULL,
       old_level VARCHAR(32) NULL,
       new_level VARCHAR(32) NOT NULL,
       reason VARCHAR(255) NULL,
       applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
       UNIQUE KEY uq_mig_des (migration, designation_id)
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
  );
}

// Rows the mapping looks at: level NULL / empty / not a known key. A row that already has a valid level is never changed.
async function unlevelledRows(query) {
  const keys = DESIGNATION_LEVEL_KEYS.map((k) => `'${k}'`).join(",");
  return query(`SELECT id, name, level FROM designations WHERE level IS NULL OR TRIM(level) = '' OR level NOT IN (${keys}) ORDER BY name, id`);
}

// Read-only preview: what the mapping WOULD do now.
export async function previewDesignationLevelMap(query) {
  const rows = await unlevelledRows(query);
  const mapped = [], unmapped = [];
  for (const r of rows) {
    const { level, reason } = levelFromDesignationName(r.name);
    (level ? mapped : unmapped).push({ id: r.id, name: r.name, old_level: r.level ?? null, new_level: level, reason });
  }
  return { mapped, unmapped };
}

// The one-time mapping (ledger designation_level_map_v1). Each change is logged (designation_level_migration_log) so it can
// be reviewed later; only the `level` of an unlevelled row changes — ids, names, assignments and history are untouched.
// Never throws (a failure is logged and retried on a later call because the ledger is only written on success).
let mapDone = false;
export async function ensureDesignationLevelMap(query) {
  if (mapDone) return;
  try {
    await ensureDesignationLevelColumn(query);
    await ensureLevelLog(query);
    if ((await query("SELECT 1 FROM app_migrations WHERE name = ? LIMIT 1", [DESIGNATION_LEVEL_MAP_LEDGER])).length) { mapDone = true; return; }
    const { mapped } = await previewDesignationLevelMap(query);
    for (const m of mapped) {
      // Guarded again in SQL: only a row that is still unlevelled is changed.
      let res;
      try {
        res = await query(
          `UPDATE designations SET level = ? WHERE id = ? AND (level IS NULL OR TRIM(level) = '' OR level NOT IN (${DESIGNATION_LEVEL_KEYS.map((k) => `'${k}'`).join(",")}))`,
          [m.new_level, m.id]
        );
      } catch (e) {
        if (e?.code !== "ER_DUP_ENTRY") throw e;
      }
      if (res?.affectedRows) {
        await query(
          `INSERT IGNORE INTO ${LOG_TABLE} (migration, designation_id, designation_name, old_level, new_level, reason) VALUES (?, ?, ?, ?, ?, ?)`,
          [DESIGNATION_LEVEL_MAP_LEDGER, m.id, m.name, m.old_level, m.new_level, m.reason]
        );
      }
    }
    await query("INSERT IGNORE INTO app_migrations (name) VALUES (?)", [DESIGNATION_LEVEL_MAP_LEDGER]);
    mapDone = true;
  } catch (e) {
    console.error("[designationLevels] ensureDesignationLevelMap:", e?.message || e);
  }
}

// The review report: { applied, applied_at, mapped: [this migration's changes], unmapped: [rows still without a level] }.
export async function designationLevelReview(query) {
  await ensureDesignationLevelColumn(query);
  await ensureLevelLog(query);
  const [led] = await query("SELECT applied_at FROM app_migrations WHERE name = ? LIMIT 1", [DESIGNATION_LEVEL_MAP_LEDGER]);
  const mapped = await query(
    `SELECT l.designation_id AS id, l.designation_name AS name, l.old_level, l.new_level, l.reason, l.applied_at,
            d.level AS current_level
       FROM ${LOG_TABLE} l LEFT JOIN designations d ON d.id = l.designation_id
      WHERE l.migration = ? ORDER BY l.new_level, l.designation_name`,
    [DESIGNATION_LEVEL_MAP_LEDGER]
  );
  const preview = await previewDesignationLevelMap(query);
  return {
    applied: !!led, applied_at: led?.applied_at || null,
    mapped: mapped.map((m) => ({ ...m, new_level_label: designationLevelLabel(m.new_level) })),
    // Before the migration has run, what it WOULD map; afterwards always empty (it never runs twice).
    pending: led ? [] : preview.mapped,
    // After the mapping has run, anything it could not level (including a duplicate name) is unmapped.
    unmapped: led ? [...preview.unmapped, ...preview.mapped.map((m) => ({ ...m, new_level: null, reason: "Another designation already has this name at that level" }))] : preview.unmapped,
    levels: DESIGNATION_LEVELS,
  };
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
