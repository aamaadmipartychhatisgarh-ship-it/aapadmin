import { query } from "@/lib/db";

// USER TERRITORY — besides the existing Zone (scope_zone_id) and District (home_district_id) a user can be assigned ONE OR
// MORE Lok Sabhas and ONE OR MORE Districts (User Management). Stored as id lists on `users` (columns added once, never
// dropped):
//   scope_lok_sabha_ids  "12,15"      every assigned Lok Sabha
//   scope_district_ids   "3,7,9"      every assigned District (home_district_id is always the first of them)
// The territory the access rules use = the assigned Districts + every District of the assigned Lok Sabhas.
// territory = { ls: [ids], d: [ids], all: [district ids] } — or null when the user has no Lok Sabha / District list (then
// the old single Zone / District rules apply unchanged).

let colsReady;
export function ensureTerritoryColumns() {
  if (!colsReady) {
    colsReady = (async () => {
      const cols = new Set((await query("SHOW COLUMNS FROM users")).map((c) => c.Field));
      if (!cols.has("scope_lok_sabha_ids")) await query("ALTER TABLE users ADD COLUMN scope_lok_sabha_ids VARCHAR(2000) NULL");
      if (!cols.has("scope_district_ids")) await query("ALTER TABLE users ADD COLUMN scope_district_ids VARCHAR(2000) NULL");
      return true;
    })().catch((e) => { colsReady = undefined; throw e; });
  }
  return colsReady;
}

export function parseIds(v) {
  const arr = Array.isArray(v) ? v : String(v ?? "").split(",");
  return [...new Set(arr.map((x) => Number(String(x).trim())).filter((n) => Number.isInteger(n) && n > 0))];
}

// The territory of one user row (needs scope_lok_sabha_ids / scope_district_ids / home_district_id).
export async function territoryOf(row) {
  const ls = parseIds(row?.scope_lok_sabha_ids);
  const d = parseIds(row?.scope_district_ids);
  if (!ls.length && !d.length) return null;
  let lsDistricts = [];
  if (ls.length) {
    lsDistricts = (await query(`SELECT id FROM locations WHERE type = 'district' AND parent_id IN (${ls.map(() => "?").join(",")})`, ls)).map((r) => Number(r.id));
  }
  const home = Number(row?.home_district_id) || null;
  const all = [...new Set([...d, ...lsDistricts, ...(home && d.length ? [home] : [])])];
  return { ls, d, all };
}

// Fresh scope values of a user (for the session): the single Zone / District / Assembly columns and the territory.
export async function loadScopeRow(userId) {
  await ensureTerritoryColumns();
  const [row] = await query(
    `SELECT home_district_id, scope_zone_id, scope_lok_sabha_id, scope_assembly_id, scope_lok_sabha_ids, scope_district_ids
       FROM users WHERE id = ?`, [userId]);
  if (!row) return null;
  return {
    home_district_id: row.home_district_id ?? null,
    scope_zone_id: row.scope_zone_id ?? null,
    scope_lok_sabha_id: row.scope_lok_sabha_id ?? null,
    scope_assembly_id: row.scope_assembly_id ?? null,
    territory: await territoryOf(row),
  };
}

// Save a user's Lok Sabha / District lists (either may be omitted = unchanged). home_district_id / scope_lok_sabha_id keep
// pointing at one of the assigned ones (the current one if it is still assigned, else the first), so every older page that
// reads the single columns keeps working.
export async function saveTerritory(userId, { lok_sabha_ids, district_ids }) {
  await ensureTerritoryColumns();
  const [cur] = await query("SELECT home_district_id, scope_lok_sabha_id FROM users WHERE id = ?", [userId]);
  if (!cur) return;
  const sets = [], vals = [];
  if (lok_sabha_ids !== undefined) {
    const ls = parseIds(lok_sabha_ids);
    sets.push("scope_lok_sabha_ids = ?"); vals.push(ls.length ? ls.join(",") : null);
    sets.push("scope_lok_sabha_id = ?"); vals.push(ls.includes(Number(cur.scope_lok_sabha_id)) ? cur.scope_lok_sabha_id : (ls[0] || null));
  }
  if (district_ids !== undefined) {
    const d = parseIds(district_ids);
    const home = d.includes(Number(cur.home_district_id)) ? Number(cur.home_district_id) : (d[0] || null);
    // home first, then the rest in the chosen order
    const ordered = home ? [home, ...d.filter((x) => x !== home)] : d;
    sets.push("scope_district_ids = ?"); vals.push(ordered.length ? ordered.join(",") : null);
    sets.push("home_district_id = ?"); vals.push(home);
  }
  if (!sets.length) return;
  vals.push(userId);
  await query(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`, vals);
}

// id lists → names, for display ({ lok_sabhas: [{id,name}], districts: [{id,name}] }).
export async function namesFor(ids) {
  const all = parseIds(ids);
  if (!all.length) return new Map();
  const rows = await query(`SELECT id, name FROM locations WHERE id IN (${all.map(() => "?").join(",")})`, all);
  return new Map(rows.map((r) => [Number(r.id), r.name]));
}
