import { query, getPool } from "@/lib/db";
import { ensureBlockColumns } from "@/lib/politicalLocation";
import { ensureLocationSortOrder } from "@/lib/locationOrder";
import BUNDLED from "@/data/chhattisgarh-political-hierarchy.json";

// POLITICAL AREA HIERARCHY — State → Zone → District → Assembly → Block → Member (all but Member are rows of `locations`):
//   zone.parent_id = state.id · district.parent_id = zone.id · assembly.parent_id = district.id
//   · block (type 'ward').parent_id = assembly.id · a Member is a contact whose ward_id is that Block (not a location row).
// There is exactly one live State (CHHATTISGARH): every Zone sits under it (see ensureStateLevel).
// Older data had a Lok Sabha level between Zone and District. Those rows are never deleted: once the new
// hierarchy is imported they are marked status = 'legacy' (hidden from every dropdown) and records that still
// point at them keep their references until they are edited.

export const LEGACY = "legacy";
export const HIERARCHY_TYPES = ["state", "zone", "district", "assembly", "ward"];
export const PARENT_OF = { zone: "state", district: "zone", assembly: "district", ward: "assembly" };
export const TYPE_LABEL = { state: "State", zone: "Zone", district: "District", assembly: "Assembly", ward: "Block" };
// The one State all of this app's data belongs to (every Zone / District / Assembly / Block is Chhattisgarh's).
export const STATE_NAME = "CHHATTISGARH";
export const STATE_NAME_HI = "छत्तीसगढ़";
export const STATE_MIGRATION = "cg-state-level-2026-12";

// Comparison key: case / spaces / punctuation ignored ("BALODA BAZAR" = "Baloda-Bazar"). Never stored.
export const nameKey = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9\u0900-\u097f]/g, "");
// Display name for a NEW record from the sheet: tidy spaces, Title Case, "{NORTH}" → "(North)".
export function displayName(s) {
  const t = String(s || "").replace(/\s+/g, " ").replace(/(\S)\{/g, "$1 {").trim()
    .replace(/\{\s*([^}]*)\s*\}/g, (_, x) => `(${x.trim()})`);
  return t.toLowerCase().replace(/(^|[\s(\-/])([a-z])/g, (m, p, c) => p + c.toUpperCase());
}

// Sheet spelling → the spelling(s) already used in Master Data (first existing match wins).
const ASSEMBLY_ALIASES = {
  bharatpursonhat: ["Bharatpur-Sonhat", "Bharatpur"], jaspur: ["Jashpur"], patthalgaon: ["Pathalgaon"], lelunga: ["Lailunga"],
  bhilaigarh: ["Bilaigarh"], nawagarh: ["Navagarh"], pandriya: ["Pandariya"], kabirdham: ["Kawardha"], kheragarh: ["Khairagarh"],
  aarang: ["Arang"], ahirwara: ["Ahiwara"], raipurnorth: ["Raipur City North"], raipursouth: ["Raipur City South"],
  raipurwest: ["Raipur City West"], raipurrural: ["Raipur City Rural", "Raipur Rural"], mohlamaanpur: ["Mohla-Manpur", "Mohla Manpur"],
  dondilohara: ["Dondi Lohara", "Dondilohara"], sanjaribalod: ["Sanjari Balod", "Sanjari-Balod"], dhamatri: ["Dhamtari"],
  bindranavagarh: ["Bindrawagarh", "Bindranawagarh"], konta: ["Sukma"], chitrakut: ["Chitrakot"], premnagar: ["Premnagar", "Premnagar (Surajpur)"],
  baikunthpur: ["Baikunthpur"], manendragarh: ["Manendragarh"],
};
const DISTRICT_ALIASES = {
  koriya: ["Korea", "Koriya"], sarguja: ["Surguja"], sarangarhbilhaigarh: ["Sarangarh-Bilaigarh"], kabirdham: ["Kabeerdham", "Kabirdham"],
  balodabazar: ["Balodabazar-Bhatapara", "Baloda Bazar"], mohlamanpur: ["Mohla-Manpur-Ambagarh Chouki"], kanker: ["Uttar Bastar Kanker", "Kanker"],
  dantewada: ["Dakshin Bastar Dantewada", "Dantewada"],
};

let schemaReady = false;
export async function ensureHierarchySchema() {
  if (schemaReady) return;
  await hierarchyColumns();
  // Backup of a contact's location before the explicit "re-map contacts" action (so it can be reviewed / undone).
  await query(`CREATE TABLE IF NOT EXISTS contact_location_backup (
      id INT AUTO_INCREMENT PRIMARY KEY, contact_id INT NOT NULL, zone_id INT NULL, lok_sabha_id INT NULL, district_id INT NULL,
      assembly_id INT NULL, ward_id INT NULL, remapped_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, remapped_by INT NULL,
      KEY (contact_id))`);
  schemaReady = true;
}

// SQL: the location is offered in dropdowns (not removed, not legacy).
export const liveSql = (alias = "") => `COALESCE(${alias ? `${alias}.` : ""}status,'active') NOT IN ('removed','${LEGACY}')`;

// SQL expression: the Zone id of the District whose id is `distExpr` — its parent when that is a Zone (the
// hierarchy), else the parent's parent (older data: District under a Lok Sabha). Never assumes a Lok Sabha level.
export const districtZoneSql = (distExpr) =>
  `(SELECT CASE WHEN zp.type = 'zone' THEN zp.id WHEN zp.type = 'lok_sabha' THEN zp.parent_id END FROM locations zd JOIN locations zp ON zp.id = zd.parent_id WHERE zd.id = ${distExpr})`;
// SQL expression: the Lok Sabha a District belonged to (party Lok Sabha level only — not a political location).
export const districtLokSabhaSql = (distExpr) =>
  `(SELECT COALESCE(ld.lok_sabha_parent_id, CASE WHEN lp.type = 'lok_sabha' THEN lp.id END) FROM locations ld LEFT JOIN locations lp ON lp.id = ld.parent_id WHERE ld.id = ${distExpr})`;

// Districts of a Zone: directly under it (new hierarchy), or under one of its Lok Sabhas (older data).
export async function districtsOfZone(zoneId, { includeLegacy = false } = {}) {
  return query(
    `SELECT d.id, d.type, d.name, d.parent_id, COALESCE(d.status,'active') AS status FROM locations d
      LEFT JOIN locations p ON p.id = d.parent_id
     WHERE d.type = 'district' AND (d.parent_id = ? OR (p.type = 'lok_sabha' AND p.parent_id = ?))${includeLegacy ? "" : ` AND ${liveSql("d")}`}
     ORDER BY (d.sort_order IS NULL), d.sort_order, d.name`, [zoneId, zoneId]);
}

// The Zone a district belongs to (direct parent, or via a Lok Sabha).
async function zoneOfDistrict(districtId) {
  const [r] = await query(
    `SELECT CASE WHEN p.type = 'zone' THEN p.id WHEN g.type = 'zone' THEN g.id END AS zone_id
       FROM locations d LEFT JOIN locations p ON p.id = d.parent_id LEFT JOIN locations g ON g.id = p.parent_id
      WHERE d.id = ? AND d.type = 'district'`, [districtId]);
  return r ? r.zone_id : undefined; // undefined = not a district
}

// VALIDATE a Zone / District / Assembly / Block combination (ids or null). Each level that is set must exist with
// the right type and sit under the level above it (when that is set). Returns an error message or null.
// state_id is optional (records store no State column): when given, the Zone must be one of that State's Zones.
export async function validateLocationChain({ state_id, zone_id, district_id, assembly_id, ward_id } = {}) {
  const id = (v) => (v === "" || v == null ? null : Number(v));
  const s = id(state_id), z = id(zone_id), d = id(district_id), a = id(assembly_id), w = id(ward_id);
  const ids = [s, z, d, a, w].filter((x) => x != null);
  if (ids.some((x) => !Number.isInteger(x) || x <= 0)) return "Invalid location.";
  if (!ids.length) return null;
  const rows = await query(`SELECT id, type, parent_id FROM locations WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  const by = new Map(rows.map((r) => [Number(r.id), r]));
  const need = [[s, "state", "State"], [z, "zone", "Zone"], [d, "district", "District"], [a, "assembly", "Assembly"], [w, "ward", "Block"]];
  for (const [v, t, l] of need) if (v != null && by.get(v)?.type !== t) return `The selected ${l} was not found.`;
  if (s != null && z != null && Number(by.get(z).parent_id) !== s) return "The selected Zone does not belong to the selected State.";
  if (d != null && z != null) {
    const zd = await zoneOfDistrict(d);
    if (Number(zd) !== z) return "The selected District does not belong to the selected Zone.";
  }
  if (a != null && d != null && Number(by.get(a).parent_id) !== d) return "The selected Assembly does not belong to the selected District.";
  if (w != null && a != null && Number(by.get(w).parent_id) !== a) return "The selected Block does not belong to the selected Assembly.";
  return null;
}

// Did any location field change? (Validation runs only then: an untouched older combination stays as it is.)
export function locationChanged(next, prev) {
  return ["zone_id", "district_id", "assembly_id", "ward_id"].some((k) => k in (next || {}) && String(next[k] ?? "") !== String(prev?.[k] ?? ""));
}

// Duplicate guard for Master Data: same type + same name (ignoring case/spaces) under the same parent.
// Assemblies are unique state-wide.
export async function duplicateLocation(type, name, parentId, exceptId = null) {
  const key = nameKey(name);
  const rows = await query(
    `SELECT id, name, parent_id FROM locations WHERE type = ? AND ${liveSql()}${["assembly", "zone", "state"].includes(type) ? "" : " AND parent_id <=> ?"}`,
    ["assembly", "zone", "state"].includes(type) ? [type] : [type, parentId || null]);
  return rows.find((r) => nameKey(r.name) === key && Number(r.id) !== Number(exceptId)) || null;
}

// ---- The Excel directory is the single source of truth for the political hierarchy ----
// Tree shape (src/data/chhattisgarh-political-hierarchy.json and any uploaded sheet):
//   { zones: [{ no, name, region, districts: [{ no, name, assemblies: [{ no, name, blocks: [name…] }] }] }] }
// Names are stored EXACTLY as in the Excel (only surrounding / doubled spaces tidied); sort_order = the Excel sequence
// (Zone no., District no., Assembly no., Block position); a Zone's "{NORTH}" becomes its region (category).
export const BUNDLED_TREE = BUNDLED;
export const HIERARCHY_MIGRATION = "cg-political-hierarchy-2026-12";
const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const titleWord = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : "");

// Uploaded rows ({ zone, district, assembly, block }) → tree. Returns { tree } or { error }.
export function treeFromRows(rows) {
  const zones = []; const zBy = new Map(), dBy = new Map(), aBy = new Map(); const errors = [];
  let dn = 0, an = 0;
  for (const r of rows) {
    const zraw = clean(r.zone), dName = clean(r.district), aName = clean(r.assembly), bName = clean(r.block);
    if (!zraw || !dName || !aName) continue;
    const m = zraw.match(/^(.*?)\s*\{\s*([^}]*?)\s*\}\s*$/);
    const zName = clean(m ? m[1] : zraw), region = titleWord(m ? m[2] : "");
    let Z = zBy.get(nameKey(zName));
    if (!Z) { Z = { no: zones.length + 1, name: zName, region, districts: [] }; zones.push(Z); zBy.set(nameKey(zName), Z); }
    let D = dBy.get(nameKey(dName));
    if (D && D._zone !== Z) errors.push(`District ${dName} appears under two Zones.`);
    if (!D) { D = { no: ++dn, name: dName, assemblies: [], _zone: Z }; Z.districts.push(D); dBy.set(nameKey(dName), D); }
    let A = aBy.get(nameKey(aName));
    if (A && A._district !== D) errors.push(`Assembly ${aName} appears under two Districts.`);
    if (!A) { A = { no: ++an, name: aName, blocks: [], _district: D }; D.assemblies.push(A); aBy.set(nameKey(aName), A); }
    if (bName && !A.blocks.some((b) => nameKey(b) === nameKey(bName))) A.blocks.push(bName);
  }
  if (errors.length) return { error: [...new Set(errors)].slice(0, 10).join(" ") };
  if (!zones.length) return { error: "No rows with Zone, District and Vidhansabha were found." };
  for (const z of zones) for (const d of z.districts) { delete d._zone; for (const a of d.assemblies) delete a._district; }
  return { tree: { zones } };
}

// Plan: match every Excel location to an existing record (same name / known spelling) so ids — and every record that
// points at them — are kept; the rest are new. Everything not in the Excel is hidden (status 'legacy'), never deleted.
function planTree(tree, all) {
  const used = new Set();
  const pick = (cands) => cands.sort((x, y) => (x.status === "active" ? 0 : 1) - (y.status === "active" ? 0 : 1) || x.id - y.id)[0] || null;
  const find = (type, keys, extra = () => true) => {
    for (const k of keys) {
      const hit = pick(all.filter((l) => l.type === type && !used.has(l.id) && nameKey(l.name) === k && extra(l)));
      if (hit) { used.add(hit.id); return hit; }
    }
    return null;
  };
  const plan = { zones: [], districts: [], assemblies: [], blocks: [] };
  for (const z of tree.zones) {
    const zh = find("zone", [nameKey(z.name), nameKey(`${z.name} ${z.region}`)]);
    const ze = { ...z, id: zh?.id || null, old_name: zh?.name || null };
    plan.zones.push(ze);
    for (const d of z.districts) {
      const dk = nameKey(d.name);
      const dh = find("district", [dk, ...(DISTRICT_ALIASES[dk] || []).map(nameKey)]);
      const de = { no: d.no, name: d.name, zone: ze, id: dh?.id || null, old_name: dh?.name || null };
      plan.districts.push(de);
      for (const a of d.assemblies) {
        const ak = nameKey(a.name);
        const ah = find("assembly", [ak, ...(ASSEMBLY_ALIASES[ak] || []).map(nameKey)]);
        const ae = { no: a.no, name: a.name, district: de, id: ah?.id || null, old_name: ah?.name || null, old_parent: ah?.parent_id ?? null, blocks: [] };
        plan.assemblies.push(ae);
        a.blocks.forEach((bName, i) => {
          const bh = ae.id ? find("ward", [nameKey(bName)], (w) => Number(w.parent_id) === Number(ae.id)) : null;
          const be = { no: i + 1, name: bName, assembly: ae, id: bh?.id || null, old_name: bh?.name || null };
          ae.blocks.push(be); plan.blocks.push(be);
        });
      }
    }
  }
  const legacy = all.filter((l) => ["zone", "lok_sabha", "district", "assembly", "ward"].includes(l.type) && !used.has(l.id) && l.status !== LEGACY && l.status !== "removed");
  return { plan, legacy };
}

// 'state' joins the locations.type enum (every existing value kept, in order; appended so no row changes). Guarded.
let stateEnumReady = false;
async function ensureStateType() {
  if (stateEnumReady) return;
  const [col] = await query("SHOW COLUMNS FROM locations LIKE 'type'");
  const m = /^enum\((.*)\)$/i.exec(String(col?.Type || ""));
  if (m) {
    const values = m[1].match(/'(?:[^']|'')*'/g) || [];
    if (!values.includes("'state'")) {
      const notNull = String(col.Null).toUpperCase() === "NO";
      const def = col.Default != null ? ` DEFAULT '${String(col.Default).replace(/'/g, "''")}'` : "";
      await query(`ALTER TABLE locations MODIFY COLUMN type ENUM(${[...values, "'state'"].join(",")})${notNull ? " NOT NULL" : " NULL"}${def}`);
    }
    stateEnumReady = true;
  } else if (col) {
    stateEnumReady = true; // not an ENUM (e.g. VARCHAR): 'state' is already storable
  }
}

async function hierarchyColumns() {
  await ensureStateType();
  await ensureBlockColumns();
  await ensureLocationSortOrder();
  const cols = await query("SHOW COLUMNS FROM locations LIKE 'region'");
  if (!cols.length) await query("ALTER TABLE locations ADD COLUMN region VARCHAR(32) NULL");
  const lsCol = await query("SHOW COLUMNS FROM locations LIKE 'lok_sabha_parent_id'");
  if (!lsCol.length) await query("ALTER TABLE locations ADD COLUMN lok_sabha_parent_id INT NULL");
}
export { hierarchyColumns as ensureRegionColumn };

// Records that carry a political location (each column set present on this deployment).
const LOCATION_TABLES = ["contacts", "unfiltered_contacts", "workers", "influencers"];
async function tableLocationColumns(table) {
  const rows = await query(`SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
     AND COLUMN_NAME IN ('zone_id','lok_sabha_id','district_id','assembly_id','ward_id')`, [table]);
  return new Set(rows.map((r) => r.c));
}

// Districts whose earlier Assemblies all stayed with them: a record that has only such a District (no Assembly) is
// safely given that District's new Zone. A District that lost Assemblies to another District is "changed": its
// Assembly-less records cannot be placed without guessing and are listed for review instead.
function changedDistricts(plan, beforeParents) {
  const changed = new Set();
  const newParent = new Map(plan.assemblies.filter((a) => a.id).map((a) => [Number(a.id), Number(a.district.id)]));
  for (const [asmId, oldDist] of beforeParents) {
    if (oldDist == null) continue;
    if (newParent.get(asmId) !== oldDist) changed.add(oldDist);
  }
  return changed;
}

async function ensureMigrationTables() {
  await query(`CREATE TABLE IF NOT EXISTS location_migrations (
      id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(64) NOT NULL, applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      applied_by INT NULL, summary LONGTEXT NULL, KEY (name))`);
  await query(`CREATE TABLE IF NOT EXISTS location_mapping_backup (
      id INT AUTO_INCREMENT PRIMARY KEY, migration_id INT NULL, tbl VARCHAR(32) NOT NULL, record_id INT NOT NULL,
      zone_id INT NULL, lok_sabha_id INT NULL, district_id INT NULL, assembly_id INT NULL, ward_id INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY (tbl, record_id))`);
}

// rawRows from an uploaded sheet, or { tree } (the bundled Excel). apply=false → preview only.
export async function importHierarchy(input, { apply = false, userId = null, migration = "manual-import" } = {}) {
  await ensureHierarchySchema();
  await hierarchyColumns();
  let tree = input?.zones ? input : null;
  if (!tree) { const t = treeFromRows(input || []); if (t.error) return { error: t.error }; tree = t.tree; }
  const all = await query("SELECT id, type, name, parent_id, COALESCE(status,'active') AS status FROM locations WHERE type IN ('zone','lok_sabha','district','assembly','ward')");
  const { plan, legacy } = planTree(tree, all);
  // Every Zone of the sheet goes under the State (created once if this database has none yet).
  const stateHit = pickState(await query("SELECT id, name, COALESCE(status,'active') AS status FROM locations WHERE type = 'state' ORDER BY id"));
  const cnt = (list) => ({ total: list.length, new: list.filter((x) => !x.id).length, matched: list.filter((x) => x.id).length, renamed: list.filter((x) => x.id && x.old_name !== x.name).length });
  const summary = {
    zones: cnt(plan.zones), districts: cnt(plan.districts), assemblies: cnt(plan.assemblies), blocks: cnt(plan.blocks),
    hidden: ["zone", "lok_sabha", "district", "assembly", "ward"].reduce((o, t) => ({ ...o, [t]: legacy.filter((l) => l.type === t).length }), {}),
    assemblies_not_in_sheet: legacy.filter((l) => l.type === "assembly").map((l) => l.name),
    state: { name: stateHit?.name || STATE_NAME, status: stateHit ? "existing" : "new" },
  };
  const preview = {
    summary,
    zones: plan.zones.map((z) => ({ no: z.no, name: z.name, region: z.region, status: z.id ? (z.old_name !== z.name ? `existing (was ${z.old_name})` : "existing") : "new" })),
    districts: plan.districts.map((d) => ({ no: d.no, name: d.name, zone: d.zone.name, status: d.id ? (d.old_name !== d.name ? `existing (was ${d.old_name})` : "existing") : "new" })),
    assemblies: plan.assemblies.map((a) => ({ no: a.no, name: a.name, zone: a.district.zone.name, district: a.district.name, status: a.id ? (a.old_name !== a.name ? `existing (was ${a.old_name})` : "existing") : "new", blocks: a.blocks.length })),
  };
  if (!apply) return { preview };

  await ensureMigrationTables();
  const beforeParents = new Map(all.filter((l) => l.type === "assembly").map((l) => [Number(l.id), l.parent_id == null ? null : Number(l.parent_id)]));
  const conn = await getPool().getConnection();
  let mapping;
  try {
    await conn.beginTransaction();
    // Remember each District's former Lok Sabha (Lok Sabha-level party posts — designations, vacancies, approvals —
    // still group Districts by it) before Districts move directly under their Zone.
    await conn.query(`UPDATE locations d JOIN locations p ON p.id = d.parent_id AND p.type = 'lok_sabha'
                         SET d.lok_sabha_parent_id = p.id WHERE d.type = 'district' AND d.lok_sabha_parent_id IS NULL`);
    const ins = async (type, name, parent, order, region = null) =>
      (await conn.execute("INSERT INTO locations (type, name, parent_id, status, sort_order, region) VALUES (?, ?, ?, 'active', ?, ?)", [type, name, parent, order, region]))[0].insertId;
    const upd = (id, name, parent, order, region = null) =>
      conn.execute("UPDATE locations SET name = ?, parent_id = ?, status = 'active', sort_order = ?, region = ? WHERE id = ?", [name, parent, order, region, id]);
    const stateId = await ensureStateRow(connExec(conn));
    for (const z of plan.zones) { if (z.id) await upd(z.id, z.name, stateId, z.no, z.region || null); else z.id = await ins("zone", z.name, stateId, z.no, z.region || null); }
    for (const d of plan.districts) { if (d.id) await upd(d.id, d.name, d.zone.id, d.no); else d.id = await ins("district", d.name, d.zone.id, d.no); }
    for (const a of plan.assemblies) {
      if (a.id) await upd(a.id, a.name, a.district.id, a.no); else a.id = await ins("assembly", a.name, a.district.id, a.no);
      for (const b of a.blocks) { if (b.id) await upd(b.id, b.name, a.id, b.no); else b.id = await ins("ward", b.name, a.id, b.no); }
    }
    if (legacy.length) await conn.query(`UPDATE locations SET status = '${LEGACY}' WHERE id IN (${legacy.map((l) => Number(l.id)).join(",")})`);
    const changed = [...changedDistricts(plan, beforeParents)].filter((id) => plan.districts.some((d) => Number(d.id) === id));
    const [mig] = await conn.execute("INSERT INTO location_migrations (name, applied_by, summary) VALUES (?, ?, ?)", [migration, userId, JSON.stringify({ ...summary, changed_districts: changed })]);
    mapping = await mapRecords(conn, { migrationId: mig.insertId, changedDistricts: changed });
    await conn.execute("UPDATE location_migrations SET summary = ? WHERE id = ?", [JSON.stringify({ ...summary, changed_districts: changed, mapped: mapping }), mig.insertId]);
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  return { applied: true, preview, mapping, userId };
}

// Map stored references onto the new hierarchy — only where it is certain:
//   • a record whose Assembly is in the Excel gets that Assembly's District and Zone;
//   • a record with no Assembly but a District that is in the Excel and kept all its Assemblies gets that District's Zone.
// The Lok Sabha reference is left as it is. Old values go to location_mapping_backup first. Anything
// else (an Assembly / Block not in the Excel, an older Zone or Lok Sabha only, a District that was split) is left as
// it is and listed in the review report (locationReview).
async function mapRecords(conn, { migrationId, changedDistricts: changed }) {
  const out = {};
  const changedList = changed.length ? changed.join(",") : "0";
  for (const t of LOCATION_TABLES) {
    const [[exists]] = await conn.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", [t]);
    if (!Number(exists.n)) continue;
    const cols = await tableLocationColumns(t);
    if (!cols.has("zone_id") || !cols.has("district_id")) continue;
    const ls = cols.has("lok_sabha_id"), asm = cols.has("assembly_id"), ward = cols.has("ward_id");
    const bcols = ["zone_id", "lok_sabha_id", "district_id", "assembly_id", "ward_id"];
    const sel = bcols.map((c) => (cols.has(c) ? `r.${c}` : "NULL")).join(", ");
    // lok_sabha_id is kept as it is (no longer a location, but Lok Sabha-level party posts still read it).
    const lsDiff = "", lsSet = "";
    void ls;
    let n1 = 0, n2 = 0;
    if (asm) {
      const from = `${t} r JOIN locations a ON a.id = r.assembly_id AND a.type = 'assembly' AND ${liveSql("a")}
          JOIN locations d ON d.id = a.parent_id AND d.type = 'district' AND ${liveSql("d")}
          JOIN locations z ON z.id = d.parent_id AND z.type = 'zone' AND ${liveSql("z")}`;
      const where = `((r.zone_id <=> z.id) = 0 OR (r.district_id <=> d.id) = 0${lsDiff})`;
      await conn.query(`INSERT INTO location_mapping_backup (migration_id, tbl, record_id, ${bcols.join(", ")}) SELECT ?, ?, r.id, ${sel} FROM ${from} WHERE ${where}`, [migrationId, t]);
      const [res] = await conn.query(`UPDATE ${from} SET r.zone_id = z.id, r.district_id = d.id${lsSet} WHERE ${where}`);
      n1 = res.affectedRows;
    }
    {
      const from = `${t} r JOIN locations d ON d.id = r.district_id AND d.type = 'district' AND ${liveSql("d")}
          JOIN locations z ON z.id = d.parent_id AND z.type = 'zone' AND ${liveSql("z")}`;
      const where = `${asm ? "r.assembly_id IS NULL AND " : ""}d.id NOT IN (${changedList}) AND ((r.zone_id <=> z.id) = 0${lsDiff})`;
      await conn.query(`INSERT INTO location_mapping_backup (migration_id, tbl, record_id, ${bcols.join(", ")}) SELECT ?, ?, r.id, ${sel} FROM ${from} WHERE ${where}`, [migrationId, t]);
      const [res] = await conn.query(`UPDATE ${from} SET r.zone_id = z.id${lsSet} WHERE ${where}`);
      n2 = res.affectedRows;
    }
    out[t] = { by_assembly: n1, by_district: n2 };
    void ward;
  }
  return out;
}

// One-time switch to the bundled Excel hierarchy (runs on the first request after deploy; idempotent, guarded by
// location_migrations and a DB lock so two servers never run it together). Failures are logged, never thrown.
let applyPromise = null;
export function ensureBundledHierarchy() {
  if (!applyPromise) applyPromise = (async () => {
    try {
      await ensureMigrationTables();
      const done = await query("SELECT id FROM location_migrations WHERE name = ? LIMIT 1", [HIERARCHY_MIGRATION]);
      if (!done.length) await applyBundled();
      // Then (same once-per-process path) the State level above the Zones.
      const st = await ensureStateLevel();
      if (st?.error) throw new Error(st.error);
      // Assembly name corrections (each once).
      await ensureAssemblyRenames();
    } catch (e) {
      console.error("[politicalHierarchy] bundled hierarchy not applied:", e?.sqlMessage || e?.message || e);
      applyPromise = null; // try again on a later request
    }
  })();
  return applyPromise;
}

// ---- Assembly name corrections ----
// Each runs ONCE (guarded by location_migrations): the live Assembly row with the old name is renamed in place (same id,
// so every contact / record pointing at it shows the new name at once), keeping the stored casing style (SUKMA → KONTA,
// Sukma → Konta). Name copies kept on records that point at that same Assembly id are updated too. Nothing is deleted.
const ASSEMBLY_RENAMES = [
  { migration: "rename-assembly-sukma-konta", from: "Sukma", to: "Konta", to_hi: "कोंटा" },
];
const SNAPSHOT_TABLES = ["reg_people", "unfiltered_contacts", "influencers", "designation_assignments"];
async function ensureAssemblyRenames() {
  for (const r of ASSEMBLY_RENAMES) {
    // eslint-disable-next-line no-await-in-loop
    const done = await query("SELECT id FROM location_migrations WHERE name = ? LIMIT 1", [r.migration]);
    if (done.length) continue;
    // eslint-disable-next-line no-await-in-loop
    const rows = await query(`SELECT id, name FROM locations WHERE type = 'assembly' AND LOWER(TRIM(name)) = LOWER(?) AND ${liveSql()}`, [r.from]);
    const renamed = [];
    for (const row of rows) {
      const name = row.name === row.name.toUpperCase() ? r.to.toUpperCase() : r.to;
      // eslint-disable-next-line no-await-in-loop
      await query("UPDATE locations SET name = ?, name_hi = ? WHERE id = ? AND type = 'assembly'", [name, r.to_hi, row.id]);
      for (const t of SNAPSHOT_TABLES) {
        // eslint-disable-next-line no-await-in-loop
        const cols = await query("SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME IN ('assembly_id','assembly_name')", [t]);
        if (cols.length < 2) continue;
        // eslint-disable-next-line no-await-in-loop
        await query(`UPDATE ${t} SET assembly_name = ? WHERE assembly_id = ? AND LOWER(TRIM(assembly_name)) = LOWER(?)`, [name, row.id, r.from]);
      }
      renamed.push({ id: row.id, from: row.name, to: name });
    }
    // eslint-disable-next-line no-await-in-loop
    await query("INSERT INTO location_migrations (name, applied_by, summary) VALUES (?, NULL, ?)", [r.migration, JSON.stringify({ renamed })]);
    if (renamed.length) console.log(`[politicalHierarchy] ${r.migration}:`, JSON.stringify(renamed));
  }
}

async function applyBundled() {
  const [lock] = await query("SELECT GET_LOCK('cg_political_hierarchy', 30) AS ok");
  if (!Number(lock?.ok)) throw new Error("hierarchy lock busy");
  try {
    const again = await query("SELECT id FROM location_migrations WHERE name = ? LIMIT 1", [HIERARCHY_MIGRATION]);
    if (!again.length) {
      // The apply is one transaction; a deadlock / lock wait (e.g. with start-up index building on the same tables)
      // rolls it back completely, so it is simply retried a few times.
      for (let attempt = 1; ; attempt += 1) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const r = await importHierarchy(BUNDLED_TREE, { apply: true, migration: HIERARCHY_MIGRATION });
          console.log("[politicalHierarchy] applied the Excel hierarchy:", JSON.stringify(r.preview?.summary), JSON.stringify(r.mapping));
          break;
        } catch (e) {
          const retryable = ["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes(e?.code) || /deadlock|lock wait/i.test(e?.message || "");
          if (!retryable || attempt >= 5) throw e;
          console.warn(`[politicalHierarchy] apply attempt ${attempt} hit a lock; retrying`);
          // eslint-disable-next-line no-await-in-loop
          await new Promise((res) => setTimeout(res, 1500 * attempt));
        }
      }
    }
  } finally { await query("SELECT RELEASE_LOCK('cg_political_hierarchy')"); }
}


// ---- State level (State → Zone) ----
// The State row matching STATE_NAME (live first), else the first live State, else null.
function pickState(rows) {
  const live = (r) => !["removed", LEGACY].includes(r.status || "active");
  const key = nameKey(STATE_NAME);
  return rows.find((r) => nameKey(r.name) === key && live(r)) || rows.find((r) => live(r)) || rows.find((r) => nameKey(r.name) === key) || null;
}
// A query runner over a transaction connection (rows only), so helpers work inside / outside a transaction.
const connExec = (conn) => async (sql, params = []) => (await conn.query(sql, params))[0];

// The State's id — created ONCE when this database has none (idempotent by type 'state' + name; never a duplicate).
async function ensureStateRow(exec = query) {
  await ensureStateType();
  const rows = await exec("SELECT id, name, COALESCE(status,'active') AS status FROM locations WHERE type = 'state' ORDER BY id FOR UPDATE");
  const hit = pickState(rows);
  if (hit) return Number(hit.id);
  const res = await exec("INSERT INTO locations (type, name, name_hi, parent_id, status, sort_order) VALUES ('state', ?, ?, NULL, 'active', 1)", [STATE_NAME, STATE_NAME_HI]);
  return Number(res.insertId);
}

// ONE-TIME (ledgered in location_migrations as STATE_MIGRATION): add the State and put every Zone that has no parent
// (live and legacy — all of this data is Chhattisgarh's) under it. Validated before commit: no Zone may be left without
// a parent and the State must be the only live one; otherwise the change is rolled back and reported. A Zone that
// already has some other parent is NOT touched (it is listed by hierarchyIntegrity instead). Returns a summary.
export async function ensureStateLevel({ userId = null } = {}) {
  await hierarchyColumns();
  await ensureMigrationTables();
  const done = await query("SELECT id FROM location_migrations WHERE name = ? LIMIT 1", [STATE_MIGRATION]);
  if (done.length) return { already: true };
  const [lock] = await query("SELECT GET_LOCK('cg_state_level', 30) AS ok");
  if (!Number(lock?.ok)) return { error: "state-level lock busy" };
  try {
    const again = await query("SELECT id FROM location_migrations WHERE name = ? LIMIT 1", [STATE_MIGRATION]);
    if (again.length) return { already: true };
    const conn = await getPool().getConnection();
    try {
      await conn.beginTransaction();
      const exec = connExec(conn);
      const stateId = await ensureStateRow(exec);
      const [upd] = await conn.query("UPDATE locations SET parent_id = ? WHERE type = 'zone' AND parent_id IS NULL", [stateId]);
      const integrity = await hierarchyIntegrity(exec);
      const [[left]] = await conn.query("SELECT COUNT(*) AS n FROM locations WHERE type = 'zone' AND parent_id IS NULL");
      const problems = [];
      if (Number(left.n)) problems.push(`${left.n} Zone(s) still without a State`);
      if (integrity.states_live !== 1) problems.push(`${integrity.states_live} live States (expected 1)`);
      if (problems.length) {
        await conn.rollback();
        console.error("[politicalHierarchy] State level not applied:", problems.join("; "));
        return { error: `State level not applied: ${problems.join("; ")}` };
      }
      const summary = { state_id: stateId, zones_linked: upd.affectedRows, integrity: { ok: integrity.ok, counts: integrity.counts, rows: integrity.rows.slice(0, 50) } };
      await conn.execute("INSERT INTO location_migrations (name, applied_by, summary) VALUES (?, ?, ?)", [STATE_MIGRATION, userId, JSON.stringify(summary)]);
      await conn.commit();
      console.log("[politicalHierarchy] State level applied:", JSON.stringify({ state_id: stateId, zones_linked: upd.affectedRows, counts: integrity.counts }));
      return summary;
    } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  } finally { await query("SELECT RELEASE_LOCK('cg_state_level')"); }
}

// HIERARCHY CHECK of the location master (read-only): every live Zone under a live State, District under a live Zone,
// Assembly under a live District, Block under a live Assembly; nothing but a Zone under a State; no State with a parent;
// no duplicate live names at one level (same parent; Zones / Assemblies / States state-wide).
// issue: zone_no_state | district_no_zone | assembly_no_district | block_no_assembly | not_zone_under_state |
//        state_has_parent | duplicate
export const INTEGRITY_LABEL = {
  zone_no_state: "Zone is not under a live State",
  district_no_zone: "District is not under a live Zone",
  assembly_no_district: "Assembly is not under a live District",
  block_no_assembly: "Block is not under a live Assembly",
  not_zone_under_state: "Only a Zone may sit directly under a State",
  state_has_parent: "A State has no parent",
  duplicate: "Duplicate name at the same level",
};
export async function hierarchyIntegrity(exec = query) {
  const rows = await exec(
    `SELECT l.id, l.type, l.name, l.parent_id, p.type AS parent_type, p.name AS parent_name,
            COALESCE(p.status,'active') AS parent_status
       FROM locations l LEFT JOIN locations p ON p.id = l.parent_id
      WHERE l.type IN ('state','zone','district','assembly','ward') AND ${liveSql("l")}`);
  const liveParent = (r) => r.parent_id != null && !["removed", LEGACY].includes(r.parent_status);
  const need = { zone: ["state", "zone_no_state"], district: ["zone", "district_no_zone"], assembly: ["district", "assembly_no_district"], ward: ["assembly", "block_no_assembly"] };
  const bad = [];
  for (const r of rows) {
    if (r.type === "state") { if (r.parent_id != null) bad.push({ ...r, issue: "state_has_parent" }); continue; }
    const [pt, issue] = need[r.type];
    if (!(liveParent(r) && r.parent_type === pt)) bad.push({ ...r, issue: r.parent_type === "state" ? "not_zone_under_state" : issue });
  }
  const seen = new Map();
  for (const r of rows) {
    const k = `${r.type}|${["state", "zone", "assembly"].includes(r.type) ? "" : r.parent_id}|${nameKey(r.name)}`;
    if (seen.has(k)) bad.push({ ...r, issue: "duplicate", duplicate_of: seen.get(k) }); else seen.set(k, Number(r.id));
  }
  const counts = {};
  for (const b of bad) counts[b.issue] = (counts[b.issue] || 0) + 1;
  const live = (t) => rows.filter((r) => r.type === t).length;
  return {
    ok: bad.length === 0, states_live: live("state"),
    live: { state: live("state"), zone: live("zone"), district: live("district"), assembly: live("assembly"), ward: live("ward") },
    counts, rows: bad.map((b) => ({ id: b.id, type: b.type, name: b.name, parent_id: b.parent_id, parent_name: b.parent_name || null, parent_type: b.parent_type || null, issue: b.issue, duplicate_of: b.duplicate_of || null })),
    labels: INTEGRITY_LABEL,
  };
}

// The live States (normally exactly one).
export async function liveStates() {
  await ensureStateType();
  return query(`SELECT id, type, name, name_hi, parent_id, sort_order, COALESCE(status,'active') AS status FROM locations WHERE type = 'state' AND ${liveSql()} ORDER BY (sort_order IS NULL), sort_order, name`);
}

// SQL condition (one ? = the State id): the Zone id `zoneExpr` is one of that State's Zones. For list filters that take
// a state_id, e.g. `${stateZoneMatchSql(effectiveZoneSql("c"))}` with params [stateId].
export const stateZoneMatchSql = (zoneExpr) => `${zoneExpr} IN (SELECT sz.id FROM locations sz WHERE sz.type = 'zone' AND sz.parent_id = ?)`;
// SQL expression: the NAME of the State of the Zone id `zoneExpr` (NULL when that Zone has no State).
export const zoneStateNameSql = (zoneExpr) =>
  `(SELECT st.name FROM locations zs JOIN locations st ON st.id = zs.parent_id AND st.type = 'state' WHERE zs.id = ${zoneExpr})`;

// REVIEW REPORT — stored references that could not be placed in the new hierarchy (nothing is changed by this).
// reason: assembly_hidden | block_hidden | district_split | district_hidden | zone_only | lok_sabha_only
export async function locationReview({ limit = 500 } = {}) {
  await ensureMigrationTables();
  // The last HIERARCHY import / re-map (the State-level step carries no District changes, so it is skipped here).
  const [last] = await query("SELECT summary FROM location_migrations WHERE name <> ? ORDER BY id DESC LIMIT 1", [STATE_MIGRATION]);
  let changed = [];
  try { changed = (JSON.parse(last?.summary || "{}").changed_districts || []).map(Number).filter(Boolean); } catch { /* none */ }
  const out = { counts: {}, rows: [] };
  for (const t of LOCATION_TABLES) {
    const [ex] = await query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", [t]);
    if (!Number(ex.n)) continue;
    const cols = await tableLocationColumns(t);
    if (!cols.has("zone_id") || !cols.has("district_id")) continue;
    // Name / mobile columns differ per table (contacts: person_name / phone_number, workers: name / mobile, …).
    const all = new Set((await query("SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", [t])).map((x) => x.c));
    const pick = (...c) => c.find((x) => all.has(x));
    const nameCol = pick("person_name", "name") ? `r.${pick("person_name", "name")}` : "NULL";
    const phoneCol = pick("phone_number", "mobile", "phone") ? `r.${pick("phone_number", "mobile", "phone")}` : "NULL";
    const j = (c, al) => (cols.has(c) ? `LEFT JOIN locations ${al} ON ${al}.id = r.${c}` : "");
    const st = (al, c) => (cols.has(c) ? `COALESCE(${al}.status,'active')` : "'none'");
    const reason = `CASE
        WHEN ${cols.has("assembly_id") ? "r.assembly_id IS NOT NULL AND " + st("a", "assembly_id") + " IN ('legacy','removed')" : "0"} THEN 'assembly_hidden'
        WHEN ${cols.has("ward_id") ? "r.ward_id IS NOT NULL AND " + st("w", "ward_id") + " IN ('legacy','removed')" : "0"} THEN 'block_hidden'
        WHEN ${cols.has("assembly_id") ? "r.assembly_id IS NULL AND " : ""}r.district_id IS NOT NULL AND ${st("d", "district_id")} = 'legacy' THEN 'district_hidden'
        WHEN ${cols.has("assembly_id") ? "r.assembly_id IS NULL AND " : ""}r.district_id IN (${changed.length ? changed.join(",") : 0}) THEN 'district_split'
        WHEN r.district_id IS NULL ${cols.has("assembly_id") ? "AND r.assembly_id IS NULL" : ""} AND r.zone_id IS NOT NULL AND ${st("z", "zone_id")} = 'legacy' THEN 'zone_only'
        WHEN r.district_id IS NULL ${cols.has("assembly_id") ? "AND r.assembly_id IS NULL" : ""} AND r.zone_id IS NULL ${cols.has("lok_sabha_id") ? "AND r.lok_sabha_id IS NOT NULL" : "AND 0"} THEN 'lok_sabha_only'
      END`;
    const base = `FROM ${t} r ${j("zone_id", "z")} ${j("district_id", "d")} ${j("assembly_id", "a")} ${j("ward_id", "w")} ${j("lok_sabha_id", "l")}`;
    const counts = await query(`SELECT reason, COUNT(*) AS n FROM (SELECT ${reason} AS reason ${base}) x WHERE reason IS NOT NULL GROUP BY reason`);
    out.counts[t] = Object.fromEntries(counts.map((c) => [c.reason, Number(c.n)]));
    const rows = await query(`SELECT * FROM (SELECT '${t}' AS tbl, r.id, ${nameCol} AS name, ${phoneCol} AS phone, ${reason} AS reason,
        z.name AS zone_name, d.name AS district_name, ${cols.has("assembly_id") ? "a.name" : "NULL"} AS assembly_name,
        ${cols.has("ward_id") ? "w.name" : "NULL"} AS block_name, ${cols.has("lok_sabha_id") ? "l.name" : "NULL"} AS lok_sabha_name ${base}) x
       WHERE reason IS NOT NULL ORDER BY id LIMIT ${Math.max(1, Math.min(Number(limit) || 500, 20000))}`);
    out.rows.push(...rows);
  }
  out.total = Object.values(out.counts).reduce((s, c) => s + Object.values(c).reduce((a, b) => a + b, 0), 0);
  out.last_migration = last ? JSON.parse(last.summary || "{}") : null;
  // The location master itself: every live level under a live parent of the level above (State → Zone → … → Block).
  out.integrity = await hierarchyIntegrity();
  const [stateMig] = await query("SELECT applied_at, summary FROM location_migrations WHERE name = ? ORDER BY id DESC LIMIT 1", [STATE_MIGRATION]);
  let stateSummary = null;
  try { stateSummary = stateMig ? JSON.parse(stateMig.summary || "{}") : null; } catch { /* none */ }
  out.state_migration = stateMig ? { applied_at: stateMig.applied_at, ...stateSummary } : null;
  return out;
}

// Older explicit re-map action — now the same certain-only mapping as the import (kept for the Master Data button).
export async function remapContacts({ apply = false, userId = null } = {}) {
  await ensureHierarchySchema();
  await ensureMigrationTables();
  if (!apply) { const r = await locationReview({ limit: 1 }); return { contacts: r.total }; }
  const [last] = await query("SELECT summary FROM location_migrations WHERE name <> ? ORDER BY id DESC LIMIT 1", [STATE_MIGRATION]);
  let changed = [];
  try { changed = (JSON.parse(last?.summary || "{}").changed_districts || []).map(Number).filter(Boolean); } catch { /* none */ }
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const [mig] = await conn.execute("INSERT INTO location_migrations (name, applied_by, summary) VALUES ('manual-remap', ?, ?)", [userId, JSON.stringify({ changed_districts: changed })]);
    const mapping = await mapRecords(conn, { migrationId: mig.insertId, changedDistricts: changed });
    await conn.commit();
    return { applied: true, mapping, contacts: Object.values(mapping).reduce((s, m) => s + m.by_assembly + m.by_district, 0) };
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}

// Save-time check for a contact / worker form. `data` = the fields being saved; `current` = the stored row (null when
// creating). Only when a location field really changes is the resulting Zone / District / Assembly / Block validated,
// so an untouched older record can still be saved for other edits.
export async function checkLocationSave(data, current = null) {
  if (!data || typeof data !== "object") return null;
  const keys = ["zone_id", "district_id", "assembly_id", "ward_id"];
  // A State sent along (forms that show the State select) is checked too; it is never stored on the record.
  const hasState = data.state_id != null && data.state_id !== "";
  if (!keys.some((k) => k in data) && !hasState) return null;
  if (current && !locationChanged(data, current) && !hasState) return null;
  const next = {};
  for (const k of keys) next[k] = k in data ? data[k] : current?.[k] ?? null;
  if (hasState) next.state_id = data.state_id;
  return validateLocationChain(next);
}
