import { query } from "@/lib/db";
import { wingsMapFor } from "@/lib/designationWings";
import { ensureWingSchema } from "@/lib/wingDesignations";
import { isRetiredDesignation } from "@/lib/designationRetired";

// DESIGNATION VACANCIES — the FIXED designation list.
//
// Designation Vacancies (list, Tree Map, Wing views, responsible persons, WhatsApp messages) no longer reads the Designation
// Master live. It reads this frozen list instead: every designation that was part of Designation Vacancies when the list was
// first created, with the name, organisational Level, Wing(s), Wing base role and Rank it had then. Adding, editing, renaming,
// re-ranking, disabling or deleting a designation in Master Data changes NOTHING here — the Vacancies list stays exactly as it is.
//
// Holders are still matched LIVE by the designation's id (contact_designations), so assigning or removing a person updates the
// post's Filled / Vacant status at once; only WHICH posts exist, their names and their order are fixed.
//
// The list is captured ONCE (ledger `vacancy_designation_list_v1`), from the designations enabled in Master Data at that moment
// at the vacancy levels — i.e. exactly the posts Designation Vacancies showed until now. It is never rebuilt automatically.
//
// RETIRED designations (lib/designationRetired — every Lok Sabha-level post, "Block General Secretary") are left out when the
// list is READ: they are no Designation Vacancies post, option, count or level any more. Their captured rows stay in the
// table untouched (nothing deleted), and their holders keep the designation on their contact.

export const VACANCY_LIST_LEVELS = ["state", "zone", "lok_sabha", "district", "assembly"];
const LEDGER = "vacancy_designation_list_v1";

let ready = null;   // Promise of the loaded list (process cache — the list never changes after it is captured)

async function capture() {
  // The Wing structure rules (Other Wings: fixed 2 / 3 / 3 / 3 designations) are applied first, so the captured list is
  // exactly what Designation Vacancies was showing.
  await ensureWingSchema();
  await query(`CREATE TABLE IF NOT EXISTS vacancy_designation_list (
    designation_id INT NOT NULL PRIMARY KEY,
    level VARCHAR(20) NOT NULL,
    name VARCHAR(255) NOT NULL,
    wing VARCHAR(120) NULL,
    wings TEXT NULL,
    base_name VARCHAR(120) NULL,
    position INT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_vdl_level (level, position)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await query(`CREATE TABLE IF NOT EXISTS app_migrations (name VARCHAR(128) PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  if ((await query("SELECT 1 FROM app_migrations WHERE name = ? LIMIT 1", [LEDGER])).length) return;

  const col = async (c) => (await query(`SHOW COLUMNS FROM designations LIKE '${c}'`)).length > 0;
  const [hasEnabled, hasRank, hasSort, hasWing, hasBase] = await Promise.all([col("enabled"), col("rank"), col("sort_order"), col("wing"), col("wing_base_id")]);
  const wbTable = hasBase && (await query("SHOW TABLES LIKE 'wing_designations'")).length > 0;
  // A designation that only got its level from the one-time level mapping (lib/designationLevels, logged in
  // designation_level_migration_log) was never a Designation Vacancies post — leave it out so the captured list is exactly
  // what Designation Vacancies showed before (also on a brand-new database, where the mapping can run first).
  const mapLog = (await query("SHOW TABLES LIKE 'designation_level_migration_log'")).length > 0;
  const rows = await query(
    `SELECT d.id, d.name, d.level, ${hasWing ? "d.wing" : "NULL AS wing"}, ${wbTable ? "wd.base_name" : "NULL AS base_name"}
       FROM designations d ${wbTable ? "LEFT JOIN wing_designations wd ON wd.id = d.wing_base_id" : ""}
      WHERE d.level IN (${VACANCY_LIST_LEVELS.map(() => "?").join(",")}) ${mapLog ? "AND d.id NOT IN (SELECT designation_id FROM designation_level_migration_log)" : ""} ${hasEnabled ? "AND (d.enabled = 1 OR d.enabled IS NULL)" : ""}
      ORDER BY FIELD(d.level, ${VACANCY_LIST_LEVELS.map(() => "?").join(",")}),
               ${hasRank ? "(d.`rank` IS NULL), d.`rank`, " : ""}${hasSort ? "(d.sort_order IS NULL), d.sort_order, " : ""}d.name, d.id`,
    [...VACANCY_LIST_LEVELS, ...VACANCY_LIST_LEVELS]
  );
  const wmap = await wingsMapFor(rows);
  // Insert + ledger together; INSERT IGNORE keeps a concurrent first request from duplicating anything.
  let pos = 0;
  for (const r of rows) {
    pos += 1;
    // eslint-disable-next-line no-await-in-loop
    await query(
      "INSERT IGNORE INTO vacancy_designation_list (designation_id, level, name, wing, wings, base_name, position) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [r.id, r.level, r.name, r.wing || null, JSON.stringify(wmap.get(r.id) || []), r.base_name || null, pos]
    );
  }
  await query("INSERT IGNORE INTO app_migrations (name) VALUES (?)", [LEDGER]);
}

// Zone level (State → Zone → District → …), once: posts already on the list that are now Zone-level in Master Data move to
// the Zone level (same id, name and holders), and every other enabled Zone-level designation joins the list.
async function addZoneLevel() {
  const LEDGER2 = "vacancy_designation_list_zone_level_v1";
  if ((await query("SELECT 1 FROM app_migrations WHERE name = ? LIMIT 1", [LEDGER2])).length) return;
  await query("UPDATE vacancy_designation_list v JOIN designations d ON d.id = v.designation_id SET v.level = 'zone' WHERE d.level = 'zone' AND v.level <> 'zone'");
  const hasEnabled = (await query("SHOW COLUMNS FROM designations LIKE 'enabled'")).length > 0;
  const ds = await query(
    `SELECT id, name, wing FROM designations WHERE level = 'zone' ${hasEnabled ? "AND (enabled = 1 OR enabled IS NULL)" : ""}
        AND id NOT IN (SELECT designation_id FROM vacancy_designation_list) ORDER BY (\`rank\` IS NULL), \`rank\`, name, id`);
  const [{ mp } = {}] = await query("SELECT COALESCE(MAX(position), 0) AS mp FROM vacancy_designation_list");
  const wmap = await wingsMapFor(ds);
  let pos = Number(mp);
  for (const d of ds) {
    pos += 1;
    // eslint-disable-next-line no-await-in-loop
    await query(
      "INSERT IGNORE INTO vacancy_designation_list (designation_id, level, name, wing, wings, base_name, position) VALUES (?, 'zone', ?, ?, ?, NULL, ?)",
      [d.id, d.name, d.wing || null, JSON.stringify(wmap.get(d.id) || (d.wing ? [d.wing] : [])), pos]
    );
  }
  await query("INSERT IGNORE INTO app_migrations (name) VALUES (?)", [LEDGER2]);
}

async function load() {
  await capture();
  await addZoneLevel();
  const rows = await query("SELECT designation_id, level, name, wing, wings, base_name, position FROM vacancy_designation_list ORDER BY position, name");
  const list = rows.filter((r) => !isRetiredDesignation({ name: r.name, level: r.level })).map((r) => {
    let wings = [];
    try { wings = JSON.parse(r.wings || "[]"); } catch { wings = []; }
    return { id: Number(r.designation_id), level: r.level, name: r.name, wing: r.wing || null, wings: Array.isArray(wings) ? wings : [], base_name: r.base_name || null, position: Number(r.position) };
  });
  return { list, byId: new Map(list.map((d) => [d.id, d])) };
}

// The whole fixed list (cached for the life of the process; it never changes once captured).
export async function vacancyDesignationList() {
  if (!ready) ready = load().catch((e) => { ready = null; throw e; });
  return ready;
}

// The fixed designations of one level, in their fixed order: [{ id, name, wing, wings, base_name, position }].
export async function fixedLevelDesignations(level) {
  const { list } = await vacancyDesignationList();
  return list.filter((d) => d.level === level);
}

// id → fixed name / fixed order position (for messages, labels and sorting).
export async function fixedDesignationNames() {
  const { byId } = await vacancyDesignationList();
  return new Map([...byId.values()].map((d) => [d.id, d.name]));
}
export async function fixedDesignationOrder() {
  const { byId } = await vacancyDesignationList();
  return new Map([...byId.values()].map((d) => [d.id, d.position]));
}
