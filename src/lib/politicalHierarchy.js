import { query, getPool } from "@/lib/db";
import { ensureBlockColumns } from "@/lib/politicalLocation";

// POLITICAL AREA HIERARCHY — Zone → District → Assembly → Block (all rows of `locations`):
//   district.parent_id = zone.id · assembly.parent_id = district.id · block (type 'ward').parent_id = assembly.id
// Older data had a Lok Sabha level between Zone and District. Those rows are never deleted: once the new
// hierarchy is imported they are marked status = 'legacy' (hidden from every dropdown) and records that still
// point at them keep their references until they are edited.

export const LEGACY = "legacy";
export const HIERARCHY_TYPES = ["zone", "district", "assembly", "ward"];
export const PARENT_OF = { district: "zone", assembly: "district", ward: "assembly" };
export const TYPE_LABEL = { zone: "Zone", district: "District", assembly: "Assembly", ward: "Block", lok_sabha: "Lok Sabha" };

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
  bindranavagarh: ["Bindrawagarh", "Bindranawagarh"], sukma: ["Konta"], chitrakut: ["Chitrakot"], premnagar: ["Premnagar", "Premnagar (Surajpur)"],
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
  await ensureBlockColumns();
  // Backup of a contact's location before the explicit "re-map contacts" action (so it can be reviewed / undone).
  await query(`CREATE TABLE IF NOT EXISTS contact_location_backup (
      id INT AUTO_INCREMENT PRIMARY KEY, contact_id INT NOT NULL, zone_id INT NULL, lok_sabha_id INT NULL, district_id INT NULL,
      assembly_id INT NULL, ward_id INT NULL, remapped_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, remapped_by INT NULL,
      KEY (contact_id))`);
  schemaReady = true;
}

// SQL: the location is offered in dropdowns (not removed, not legacy).
export const liveSql = (alias = "") => `COALESCE(${alias ? `${alias}.` : ""}status,'active') NOT IN ('removed','${LEGACY}')`;

// Districts of a Zone: directly under it (new hierarchy), or under one of its Lok Sabhas (older data).
export async function districtsOfZone(zoneId, { includeLegacy = false } = {}) {
  return query(
    `SELECT d.id, d.type, d.name, d.parent_id, COALESCE(d.status,'active') AS status FROM locations d
      LEFT JOIN locations p ON p.id = d.parent_id
     WHERE d.type = 'district' AND (d.parent_id = ? OR (p.type = 'lok_sabha' AND p.parent_id = ?))${includeLegacy ? "" : ` AND ${liveSql("d")}`}
     ORDER BY d.name`, [zoneId, zoneId]);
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
export async function validateLocationChain({ zone_id, district_id, assembly_id, ward_id } = {}) {
  const id = (v) => (v === "" || v == null ? null : Number(v));
  const z = id(zone_id), d = id(district_id), a = id(assembly_id), w = id(ward_id);
  const ids = [z, d, a, w].filter((x) => x != null);
  if (ids.some((x) => !Number.isInteger(x) || x <= 0)) return "Invalid location.";
  if (!ids.length) return null;
  const rows = await query(`SELECT id, type, parent_id FROM locations WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  const by = new Map(rows.map((r) => [Number(r.id), r]));
  const need = [[z, "zone", "Zone"], [d, "district", "District"], [a, "assembly", "Assembly"], [w, "ward", "Block"]];
  for (const [v, t, l] of need) if (v != null && by.get(v)?.type !== t) return `The selected ${l} was not found.`;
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
    `SELECT id, name, parent_id FROM locations WHERE type = ? AND ${liveSql()}${type === "assembly" || type === "zone" ? "" : " AND parent_id <=> ?"}`,
    type === "assembly" || type === "zone" ? [type] : [type, parentId || null]);
  return rows.find((r) => nameKey(r.name) === key && Number(r.id) !== Number(exceptId)) || null;
}

// ---- Import from the Zone / District / Vidhansabha / Block sheet ----
// rows: [{ zone, district, assembly, block }]. Returns the plan; with apply = true it is written in one transaction.
//   matched records keep their id and name (only their parent is set); new ones are created; nothing is deleted.
//   Zones / Lok Sabhas / Districts that are not in the sheet are marked 'legacy' (hidden from dropdowns).
export async function importHierarchy(rawRows, { apply = false, userId = null } = {}) {
  await ensureHierarchySchema();
  const rows = rawRows.map((r) => ({ zone: String(r.zone || "").trim(), district: String(r.district || "").trim(), assembly: String(r.assembly || "").trim(), block: String(r.block || "").trim() }))
    .filter((r) => r.zone && r.district && r.assembly);
  if (!rows.length) return { error: "No rows with Zone, District and Vidhansabha were found." };
  // A district / assembly must sit under ONE parent in the sheet.
  const parentOf = new Map(); const conflicts = [];
  for (const r of rows) {
    for (const [k, p, label] of [[`d:${nameKey(r.district)}`, nameKey(r.zone), `District ${r.district}`], [`a:${nameKey(r.assembly)}`, nameKey(r.district), `Assembly ${r.assembly}`]]) {
      if (parentOf.has(k) && parentOf.get(k) !== p) conflicts.push(`${label} appears under two different parents.`);
      else parentOf.set(k, p);
    }
  }
  if (conflicts.length) return { error: [...new Set(conflicts)].slice(0, 10).join(" ") };

  const all = await query("SELECT id, type, name, parent_id, COALESCE(status,'active') AS status FROM locations WHERE type IN ('zone','lok_sabha','district','assembly','ward')");
  const ofType = (t) => all.filter((l) => l.type === t);
  const find = (t, name, aliases, extra = () => true) => {
    const keys = [nameKey(name), ...(aliases?.[nameKey(name)] || []).map(nameKey)];
    for (const k of keys) {
      const hit = ofType(t).filter((l) => nameKey(l.name) === k && extra(l))
        .sort((x, y) => (x.status === "active" ? -1 : 1) - (y.status === "active" ? -1 : 1))[0];
      if (hit) return hit;
    }
    return null;
  };

  const plan = { zones: [], districts: [], assemblies: [], blocks: [] };
  const zoneMap = new Map(), distMap = new Map(), asmMap = new Map();
  for (const r of rows) {
    const zk = nameKey(r.zone);
    if (!zoneMap.has(zk)) { const hit = find("zone", r.zone); const e = { name: hit ? hit.name : displayName(r.zone), sheet: r.zone, id: hit?.id || null }; zoneMap.set(zk, e); plan.zones.push(e); }
    const dk = nameKey(r.district);
    if (!distMap.has(dk)) { const hit = find("district", r.district, DISTRICT_ALIASES); const e = { name: hit ? hit.name : displayName(r.district), sheet: r.district, id: hit?.id || null, zone: zk, from_parent: hit?.parent_id || null }; distMap.set(dk, e); plan.districts.push(e); }
    const ak = nameKey(r.assembly);
    if (!asmMap.has(ak)) { const hit = find("assembly", r.assembly, ASSEMBLY_ALIASES); const e = { name: hit ? hit.name : displayName(r.assembly), sheet: r.assembly, id: hit?.id || null, district: dk, from_parent: hit?.parent_id || null, blocks: new Map() }; asmMap.set(ak, e); plan.assemblies.push(e); }
    if (r.block) {
      const a = asmMap.get(ak); const bk = nameKey(r.block);
      if (!a.blocks.has(bk)) {
        const hit = a.id ? ofType("ward").find((w) => Number(w.parent_id) === Number(a.id) && nameKey(w.name) === bk) : null;
        const e = { name: hit ? hit.name : displayName(r.block), sheet: r.block, id: hit?.id || null, assembly: ak, reactivate: !!(hit && hit.status !== "active") };
        a.blocks.set(bk, e); plan.blocks.push(e);
      }
    }
  }
  const keepZone = new Set(plan.zones.filter((z) => z.id).map((z) => Number(z.id)));
  const keepDist = new Set(plan.districts.filter((d) => d.id).map((d) => Number(d.id)));
  const legacy = all.filter((l) => l.status === "active" && ((l.type === "zone" && !keepZone.has(Number(l.id))) || l.type === "lok_sabha" || (l.type === "district" && !keepDist.has(Number(l.id)))));
  const otherAssemblies = ofType("assembly").filter((l) => l.status === "active" && !plan.assemblies.some((a) => Number(a.id) === Number(l.id)));
  const summary = {
    zones: { total: plan.zones.length, new: plan.zones.filter((x) => !x.id).length },
    districts: { total: plan.districts.length, new: plan.districts.filter((x) => !x.id).length, moved: plan.districts.filter((x) => x.id).length },
    assemblies: { total: plan.assemblies.length, new: plan.assemblies.filter((x) => !x.id).length, matched: plan.assemblies.filter((x) => x.id).length },
    blocks: { total: plan.blocks.length, new: plan.blocks.filter((x) => !x.id).length, matched: plan.blocks.filter((x) => x.id).length },
    legacy: { zones: legacy.filter((l) => l.type === "zone").length, lok_sabhas: legacy.filter((l) => l.type === "lok_sabha").length, districts: legacy.filter((l) => l.type === "district").length },
    assemblies_not_in_sheet: otherAssemblies.map((l) => l.name),
  };
  const preview = {
    summary,
    zones: plan.zones.map((z) => ({ sheet: z.sheet, name: z.name, status: z.id ? "existing" : "new" })),
    districts: plan.districts.map((d) => ({ sheet: d.sheet, name: d.name, zone: zoneMap.get(d.zone).name, status: d.id ? "existing" : "new" })),
    assemblies: plan.assemblies.map((a) => ({ sheet: a.sheet, name: a.name, district: distMap.get(a.district).name, status: a.id ? "existing" : "new", blocks: a.blocks.size })),
  };
  if (!apply) return { preview };

  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const ins = async (type, name, parent) => (await conn.execute("INSERT INTO locations (type, name, parent_id, status) VALUES (?, ?, ?, 'active')", [type, name, parent]))[0].insertId;
    for (const z of plan.zones) {
      if (!z.id) z.id = await ins("zone", z.name, null);
      else await conn.execute("UPDATE locations SET status = 'active', parent_id = NULL WHERE id = ?", [z.id]);
    }
    for (const d of plan.districts) {
      const zid = zoneMap.get(d.zone).id;
      if (!d.id) d.id = await ins("district", d.name, zid);
      else await conn.execute("UPDATE locations SET parent_id = ?, status = 'active' WHERE id = ?", [zid, d.id]);
    }
    for (const a of plan.assemblies) {
      const did = distMap.get(a.district).id;
      if (!a.id) a.id = await ins("assembly", a.name, did);
      else await conn.execute("UPDATE locations SET parent_id = ?, status = 'active' WHERE id = ?", [did, a.id]);
      for (const b of a.blocks.values()) {
        if (!b.id) b.id = await ins("ward", b.name, a.id);
        else if (b.reactivate) await conn.execute("UPDATE locations SET status = 'active' WHERE id = ?", [b.id]);
      }
    }
    // Older Zones / Lok Sabhas / Districts and Assemblies that are not in the sheet: hidden from the dropdowns, never
    // deleted — contacts that still point at them keep (and show) them until their location is edited.
    const hide = [...legacy, ...otherAssemblies];
    if (hide.length) await conn.query(`UPDATE locations SET status = '${LEGACY}' WHERE id IN (${hide.map((l) => Number(l.id)).join(",")})`);
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  return { applied: true, preview, userId };
}

// RE-MAP CONTACTS (explicit Admin action, never automatic): a contact whose Assembly is in the new hierarchy gets that
// Assembly's District and Zone (and its old Lok Sabha cleared). The previous values are kept in contact_location_backup.
export async function remapContacts({ apply = false, userId = null } = {}) {
  await ensureHierarchySchema();
  const base = `FROM contacts c
      JOIN locations a ON a.id = c.assembly_id AND a.type = 'assembly'
      JOIN locations d ON d.id = a.parent_id AND d.type = 'district' AND ${liveSql("d")}
      JOIN locations z ON z.id = d.parent_id AND z.type = 'zone' AND ${liveSql("z")}
     WHERE (c.zone_id <=> z.id) = 0 OR (c.district_id <=> d.id) = 0 OR c.lok_sabha_id IS NOT NULL`;
  const [{ n }] = await query(`SELECT COUNT(*) AS n ${base}`);
  if (!apply) return { contacts: Number(n) };
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(`INSERT INTO contact_location_backup (contact_id, zone_id, lok_sabha_id, district_id, assembly_id, ward_id, remapped_by)
                        SELECT c.id, c.zone_id, c.lok_sabha_id, c.district_id, c.assembly_id, c.ward_id, ? ${base}`, [userId]);
    const [res] = await conn.execute(`UPDATE contacts c
        JOIN locations a ON a.id = c.assembly_id AND a.type = 'assembly'
        JOIN locations d ON d.id = a.parent_id AND d.type = 'district' AND ${liveSql("d")}
        JOIN locations z ON z.id = d.parent_id AND z.type = 'zone' AND ${liveSql("z")}
         SET c.zone_id = z.id, c.district_id = d.id, c.lok_sabha_id = NULL
       WHERE (c.zone_id <=> z.id) = 0 OR (c.district_id <=> d.id) = 0 OR c.lok_sabha_id IS NOT NULL`);
    await conn.commit();
    return { applied: true, contacts: res.affectedRows };
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}

// Save-time check for a contact / worker form. `data` = the fields being saved; `current` = the stored row (null when
// creating). Only when a location field really changes is the resulting Zone / District / Assembly / Block validated,
// so an untouched older record can still be saved for other edits.
export async function checkLocationSave(data, current = null) {
  if (!data || typeof data !== "object") return null;
  const keys = ["zone_id", "district_id", "assembly_id", "ward_id"];
  if (!keys.some((k) => k in data)) return null;
  if (current && !locationChanged(data, current)) return null;
  const next = {};
  for (const k of keys) next[k] = k in data ? data[k] : current?.[k] ?? null;
  return validateLocationChain(next);
}
