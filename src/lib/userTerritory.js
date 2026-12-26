import { query } from "@/lib/db";
import { liveSql } from "@/lib/politicalHierarchy";
import { zoneIdsOf } from "@/lib/permissions";

export { zoneIdsOf };

// USER TERRITORY — besides the existing Zone (scope_zone_id) and District (home_district_id) a user can be assigned ONE OR
// MORE Districts (User Management). Stored as id lists on `users` (columns added once, never dropped):
//   scope_district_ids   "3,7,9"      every assigned District (home_district_id is always the first of them)
//   scope_lok_sabha_ids  "12,15"      OLDER data only: Lok Sabha is no longer a political location and can no longer be
//                                     assigned. A user who still carries a list keeps it (never rewritten here) and keeps
//                                     reaching the districts that were under those Lok Sabhas until an Admin assigns Districts.
// The territory the access rules use = the assigned Districts + every District of the older Lok Sabhas.
// territory = { ls: [ids], d: [ids], all: [district ids] } — or null when the user has no Lok Sabha / District list (then
// the old single Zone / District rules apply unchanged).
//
// ZONES — a user can also be assigned ONE OR MORE Zones:
//   scope_zone_ids  "4,9"   every assigned Zone, the PRIMARY first. users.scope_zone_id always holds that primary, so
//                           every older reader of the single column keeps working (it simply sees the first Zone).
// Reading is ONE rule (zoneIdsOf in lib/permissions — pure, also used by the browser): the list when it holds the
// current scope_zone_id, else just [scope_zone_id] (a writer that only knows the single column — portal accounts, older
// code — therefore always wins), else none. Users that only ever had scope_zone_id need no migration: nothing is
// rewritten on read or on startup; scope_zone_ids is written only when an Admin saves a user's Zones.

let colsReady;
export function ensureTerritoryColumns() {
  if (!colsReady) {
    colsReady = (async () => {
      const cols = new Set((await query("SHOW COLUMNS FROM users")).map((c) => c.Field));
      if (!cols.has("scope_lok_sabha_ids")) await query("ALTER TABLE users ADD COLUMN scope_lok_sabha_ids VARCHAR(2000) NULL");
      if (!cols.has("scope_district_ids")) await query("ALTER TABLE users ADD COLUMN scope_district_ids VARCHAR(2000) NULL");
      if (!cols.has("scope_zone_ids")) await query("ALTER TABLE users ADD COLUMN scope_zone_ids VARCHAR(2000) NULL");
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
    lsDistricts = (await districtsOfOldLokSabhas(ls)).map(Number);
  }
  const home = Number(row?.home_district_id) || null;
  const all = [...new Set([...d, ...lsDistricts, ...(home && d.length ? [home] : [])])];
  return { ls, d, all };
}

// Districts that were under older Lok Sabhas: the district's former Lok Sabha is kept in locations.lok_sabha_parent_id
// once districts are re-parented under Zones; before that (or on a database without the column) it is still the parent.
export async function districtsOfOldLokSabhas(lsIds) {
  const ls = parseIds(lsIds);
  if (!ls.length) return [];
  const ph = ls.map(() => "?").join(",");
  const rows = await query(`SELECT id FROM locations WHERE type = 'district' AND (lok_sabha_parent_id IN (${ph}) OR parent_id IN (${ph}))`, [...ls, ...ls])
    .catch(() => query(`SELECT id FROM locations WHERE type = 'district' AND parent_id IN (${ph})`, ls));
  return rows.map((r) => Number(r.id));
}

// Fresh scope values of a user (for the session): the single Zone / District / Assembly columns and the territory.
export async function loadScopeRow(userId) {
  await ensureTerritoryColumns();
  const [row] = await query(
    `SELECT home_district_id, scope_zone_id, scope_zone_ids, scope_lok_sabha_id, scope_assembly_id, scope_lok_sabha_ids, scope_district_ids
       FROM users WHERE id = ?`, [userId]);
  if (!row) return null;
  return {
    home_district_id: row.home_district_id ?? null,
    scope_zone_id: row.scope_zone_id ?? null,
    scope_zone_ids: zoneIdsOf(row),
    scope_lok_sabha_id: row.scope_lok_sabha_id ?? null,
    scope_assembly_id: row.scope_assembly_id ?? null,
    territory: await territoryOf(row),
  };
}

// Save a user's District list (omitted = unchanged). home_district_id keeps pointing at one of the assigned ones (the
// current one if it is still assigned, else the first), so every older page that reads the single column keeps working.
// Lok Sabha lists are never written any more (older stored values are left exactly as they are).
export async function saveTerritory(userId, { district_ids }) {
  await ensureTerritoryColumns();
  const [cur] = await query("SELECT home_district_id FROM users WHERE id = ?", [userId]);
  if (!cur) return;
  const sets = [], vals = [];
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

// Every Zone of a user, read FRESH from the users table (primary first). [] when none / no such user.
export async function userZoneIds(userId) {
  if (!userId) return [];
  await ensureTerritoryColumns();
  const [row] = await query("SELECT scope_zone_id, scope_zone_ids FROM users WHERE id = ?", [userId]);
  return zoneIdsOf(row);
}

// Check a requested Zone list before it is saved: de-duplicated, every id must be a LIVE Zone — except a Zone the user
// ALREADY holds (an older Zone replaced by the imported hierarchy stays on record, flagged "Old Zone" in User
// Management, until an Admin removes it). Returns { ids } or { error }.
export async function validateZoneIds(zoneIds, currentIds = []) {
  const raw = Array.isArray(zoneIds) ? zoneIds : zoneIds == null || zoneIds === "" ? [] : String(zoneIds).split(",");
  if (raw.some((x) => { const n = Number(String(x).trim()); return !(Number.isInteger(n) && n > 0); })) return { error: "Invalid Zone." };
  const ids = parseIds(raw);
  if (!ids.length) return { ids };
  const ph = ids.map(() => "?").join(",");
  const rows = await query(`SELECT id, ${liveSql()} AS live FROM locations WHERE type = 'zone' AND id IN (${ph})`, ids);
  const kept = new Set(parseIds(currentIds));
  const ok = new Set(rows.filter((r) => Number(r.live) === 1 || kept.has(Number(r.id))).map((r) => Number(r.id)));
  const bad = ids.filter((id) => !ok.has(id));
  if (bad.length) return { error: `Not an active Zone: #${bad.join(", #")}.` };
  return { ids };
}

// Save a user's Zone list (already validated). The current primary stays primary when it is still in the list, else the
// first one becomes primary; scope_zone_id = that primary (null when the list is empty).
export async function saveZones(userId, zoneIds) {
  await ensureTerritoryColumns();
  const [cur] = await query("SELECT scope_zone_id FROM users WHERE id = ?", [userId]);
  if (!cur) return [];
  const z = parseIds(zoneIds);
  const primary = z.includes(Number(cur.scope_zone_id)) ? Number(cur.scope_zone_id) : (z[0] || null);
  const ordered = primary ? [primary, ...z.filter((x) => x !== primary)] : [];
  await query("UPDATE users SET scope_zone_id = ?, scope_zone_ids = ? WHERE id = ?", [primary, ordered.length ? ordered.join(",") : null, userId]);
  return ordered;
}

// id lists → Map(id → name), for display.
export async function namesFor(ids) {
  const all = parseIds(ids);
  if (!all.length) return new Map();
  const rows = await query(`SELECT id, name FROM locations WHERE id IN (${all.map(() => "?").join(",")})`, all);
  return new Map(rows.map((r) => [Number(r.id), r.name]));
}
