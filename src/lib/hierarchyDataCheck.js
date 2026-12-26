import { query } from "@/lib/db";
import { districtZoneSql, ensureHierarchySchema } from "@/lib/politicalHierarchy";
import { LOCATION_FIELD_LABEL, locationFieldsForLevel, designationLevelLabel } from "@/lib/designationLevels";

// State → Zone → District → Assembly → Block → Member: everything that does not fit, listed for an admin to correct.
// READ ONLY — nothing is guessed or changed here.
const LIMIT = 20000;
const NAMES = `z.name AS zone_name, d.name AS district_name, a.name AS assembly_name, w.name AS block_name
  FROM contacts c
  LEFT JOIN locations z ON z.id = c.zone_id LEFT JOIN locations d ON d.id = c.district_id
  LEFT JOIN locations a ON a.id = c.assembly_id LEFT JOIN locations w ON w.id = c.ward_id`;
const COLS = "c.id, c.person_name AS name, c.phone_number AS phone";

export async function hierarchyDataCheck() {
  await ensureHierarchySchema();
  const hasTable = async (t) => (await query(`SHOW TABLES LIKE '${t}'`)).length > 0;
  const problems = [];
  const add = (rows, problem, designation = "") => { for (const r of rows) problems.push({ ...r, problem, designation: r.designation || designation }); };

  // 1. A designation holder without the location their level needs.
  if (await hasTable("contact_designations")) {
    const levels = await query("SELECT DISTINCT level FROM designations WHERE level IS NOT NULL");
    for (const { level } of levels) {
      const need = locationFieldsForLevel(level).at(-1);
      if (!need) continue;
      // A saved District also places a contact in its Zone.
      const missing = need === "zone_id" ? "c.zone_id IS NULL AND c.district_id IS NULL" : `c.${need} IS NULL`;
      add(await query(
        `SELECT ${COLS}, ds.name AS designation, ${NAMES}
           JOIN contact_designations cd ON cd.contact_id = c.id JOIN designations ds ON ds.id = cd.designation_id AND ds.level = ?
          WHERE ${missing} ORDER BY ds.name, c.person_name LIMIT ${LIMIT}`, [level]),
      `${designationLevelLabel(level) || level} post, but no ${LOCATION_FIELD_LABEL[need]} is saved`);
    }
  }

  // 2. Saved locations that contradict each other.
  const chain = [
    [`c.zone_id IS NOT NULL AND c.district_id IS NOT NULL AND NOT (${districtZoneSql("c.district_id")} <=> c.zone_id)`, "The District is not in the saved Zone"],
    ["c.assembly_id IS NOT NULL AND c.district_id IS NOT NULL AND NOT (a.parent_id <=> c.district_id)", "The Assembly is not in the saved District"],
    ["c.ward_id IS NOT NULL AND c.assembly_id IS NOT NULL AND NOT (w.parent_id <=> c.assembly_id)", "The Block is not in the saved Assembly"],
  ];
  for (const [where, problem] of chain) {
    add(await query(`SELECT ${COLS}, ${NAMES} WHERE ${where} ORDER BY c.person_name LIMIT ${LIMIT}`), problem);
  }

  // 3. Designations with no level (so no location can be asked for).
  const hasEnabled = (await query("SHOW COLUMNS FROM designations LIKE 'enabled'")).length > 0;
  const holders = (await hasTable("contact_designations")) ? "(SELECT COUNT(*) FROM contact_designations cd WHERE cd.designation_id = d.id)" : "0";
  const unmappedDesignations = await query(
    `SELECT d.id, d.name, ${holders} AS holders FROM designations d
      WHERE (d.level IS NULL OR d.level = '') ${hasEnabled ? "AND (d.enabled = 1 OR d.enabled IS NULL)" : ""} ORDER BY d.name`);

  // 4. Master Data: live locations without the right parent.
  const live = (x) => `COALESCE(${x}.status,'active') NOT IN ('removed','legacy')`;
  const orphanLocations = await query(
    `SELECT l.id, l.type, l.name FROM locations l LEFT JOIN locations p ON p.id = l.parent_id
      WHERE ${live("l")} AND ((l.type = 'district' AND (${districtZoneSql("l.id")}) IS NULL)
         OR (l.type = 'assembly' AND COALESCE(p.type,'') <> 'district') OR (l.type = 'ward' AND COALESCE(p.type,'') <> 'assembly'))
      ORDER BY l.type, l.name LIMIT ${LIMIT}`);

  return { contacts: problems, designations: unmappedDesignations, locations: orphanLocations };
}
