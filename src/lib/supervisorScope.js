import { districtZoneSql } from "@/lib/politicalHierarchy";
import { zoneIdsOf } from "@/lib/permissions";

// Dedicated scoping for the Supervisor Contacts Distribution module ONLY.
// scopeFilterSync (permissions.js) intentionally treats `supervisor` as
// "sees everything" — every existing Supervisor page (Caller Performance,
// Area Reports, etc.) relies on that today. Rather than change shared
// behavior those pages depend on, this module gets its own strict scope,
// built from the scope_zone_id / home_district_id / scope_assembly_id
// columns already on `users` (populated onto session.user at login — see
// lib/auth.js's session callback).
//
// Precedence when a supervisor has more than one scope column set: the most
// specific wins (assembly > district > zone).

// Territory scope for the `contacts` table. Contacts in this deployment are
// keyed almost entirely by district_id — zone_id / assembly_id
// are largely unpopulated — so EVERY tier resolves to a district_id clause.
// Keying a zone-assigned supervisor on the (empty) zone_id was the bug behind
// "Supervisor sees 0 contacts": their zone is full of contacts, but every one
// carries only district_id, so `c.zone_id = <zone>` matched nothing. Resolving
// the zone down to its districts fixes it. Precedence: assembly > district >
// zone (most specific wins).
// Assigned Districts (User Management; older users may still carry a Lok Sabha list) widen a supervisor's area to EXACTLY those districts (plus their own
// District): district ids, or null when none are assigned.
function assignedDistricts(user) {
  const t = user?.territory;
  if (!t || (!t.ls?.length && !t.d?.length)) return null;
  return [...new Set([...(user.home_district_id ? [Number(user.home_district_id)] : []), ...(t.all || []).map(Number)])].filter((n) => n > 0);
}
const ph = (ids) => ids.map(() => "?").join(",");
// Districts of a list of Zones (`n` ids, bound twice: [...zones, ...zones]): directly under one of them, or under one of
// their older Lok Sabhas. A supervisor with several Zones reaches the UNION of them (zoneIdsOf, primary first).
const zoneDistrictsSql = (n) => `SELECT d.id FROM locations d LEFT JOIN locations p ON p.id = d.parent_id
   WHERE d.type = 'district' AND (d.parent_id IN (${Array(n).fill("?").join(",")}) OR (p.type = 'lok_sabha' AND p.parent_id IN (${Array(n).fill("?").join(",")})))`;

export function supervisorScopeFilter(user, alias = "") {
  const tag = alias ? `${alias}.` : "";
  const many = assignedDistricts(user);
  if (many) return many.length ? { where: `AND ${tag}district_id IN (${ph(many)})`, params: many } : { where: "AND 1 = 0", params: [] };
  if (user?.scope_assembly_id) {
    // Contacts have no reliable assembly_id, so an assembly supervisor is
    // scoped to that assembly's parent district (the finest grain the data
    // actually supports).
    return {
      where: `AND ${tag}district_id = (SELECT parent_id FROM locations WHERE id = ?)`,
      params: [user.scope_assembly_id],
    };
  }
  if (user?.home_district_id) {
    return { where: `AND ${tag}district_id = ?`, params: [user.home_district_id] };
  }
  const zones = zoneIdsOf(user);
  if (zones.length) {
    return {
      where: `AND ${tag}district_id IN (
        ${zoneDistrictsSql(zones.length)}
      )`,
      params: [...zones, ...zones],
    };
  }
  // No territory configured → full oversight, consistent with scopeFilterSync's
  // supervisor default and every other Supervisor page (Caller Performance,
  // Area Reports, ...). This previously returned "AND 1 = 0", which made the
  // Contacts page uniquely show an empty table for an unconfigured supervisor.
  return { where: "", params: [] };
}

// For the `users` table itself, whose geo columns are named differently
// (home_district_id / scope_zone_id / scope_assembly_id, not district_id/
// zone_id/assembly_id) — used to scope "which callers belong to this
// supervisor's territory." A caller's real-world geography lives in
// home_district_id in practice (scope_* columns are admin-tier fields), so
// this resolves the supervisor's anchor down to the district level and
// matches on that, same hierarchy-descent approach scopeFilterSync uses.
export function supervisorCallerScopeFilter(user, alias = "") {
  const tag = alias ? `${alias}.` : "";
  const many = assignedDistricts(user);
  if (many) return many.length ? { where: `AND ${tag}home_district_id IN (${ph(many)})`, params: many } : { where: "AND 1 = 0", params: [] };
  if (user?.scope_assembly_id) {
    return {
      where: `AND ${tag}home_district_id = (SELECT parent_id FROM locations WHERE id = ?)`,
      params: [user.scope_assembly_id],
    };
  }
  if (user?.home_district_id) {
    return { where: `AND ${tag}home_district_id = ?`, params: [user.home_district_id] };
  }
  const zones = zoneIdsOf(user);
  if (zones.length) {
    return {
      where: `AND ${tag}home_district_id IN (
        ${zoneDistrictsSql(zones.length)}
      )`,
      params: [...zones, ...zones],
    };
  }
  // No territory configured → all callers (full oversight), mirroring
  // supervisorScopeFilter's unscoped fallback so the two stay consistent.
  return { where: "", params: [] };
}

// True if this supervisor account has ANY scope configured. Surfaced in the
// UI so an unconfigured supervisor gets a clear "ask your admin to set your
// territory" message instead of a silently-empty page.
export function supervisorHasScope(user) {
  return !!(user?.scope_assembly_id || user?.home_district_id || user?.scope_zone_id || user?.territory?.ls?.length || user?.territory?.d?.length);
}

// Resolve the supervisor's territory into human-readable names for the page
// banner + to pre-lock the filter dropdowns at/above the anchor level.
// Returns null if no scope is configured.
export async function supervisorTerritory(user, query) {
  if (!supervisorHasScope(user)) return null;

  // Several assigned districts → nothing is pre-locked (the supervisor picks among them); the server filter
  // above keeps them inside their districts.
  const many = assignedDistricts(user);
  if (many && many.length > 1) {
    const rows = await query(`SELECT id, name FROM locations WHERE id IN (${ph(many)}) ORDER BY name`, many);
    return { level: "multi", zone: null, district: null, assembly: null, districts: rows.map((r) => ({ id: r.id, name: r.name })) };
  }

  if (user.scope_assembly_id) {
    const rows = await query(
      `SELECT a.id AS assembly_id, a.name AS assembly_name,
              d.id AS district_id, d.name AS district_name,
              z.id AS zone_id, z.name AS zone_name
         FROM locations a
         LEFT JOIN locations d ON d.id = a.parent_id
         LEFT JOIN locations z ON z.id = ${districtZoneSql("d.id")}
        WHERE a.id = ?`,
      [user.scope_assembly_id]
    );
    const r = rows[0];
    if (!r) return null;
    return {
      level: "assembly",
      zone: r.zone_id ? { id: r.zone_id, name: r.zone_name } : null,
      district: r.district_id ? { id: r.district_id, name: r.district_name } : null,
      assembly: { id: r.assembly_id, name: r.assembly_name },
    };
  }

  if (user.home_district_id) {
    const rows = await query(
      `SELECT d.id AS district_id, d.name AS district_name,
              z.id AS zone_id, z.name AS zone_name
         FROM locations d
         LEFT JOIN locations z ON z.id = ${districtZoneSql("d.id")}
        WHERE d.id = ?`,
      [user.home_district_id]
    );
    const r = rows[0];
    if (!r) return null;
    return {
      level: "district",
      zone: r.zone_id ? { id: r.zone_id, name: r.zone_name } : null,
      district: { id: r.district_id, name: r.district_name },
      assembly: null,
    };
  }

  const zones = zoneIdsOf(user);
  if (zones.length > 1) {
    // Several Zones → nothing is pre-locked (the supervisor picks among them); the server filter keeps them inside.
    // Same "multi" shape as several assigned Districts (the Contacts module already offers exactly `districts`), plus
    // the Zones themselves for display.
    const rows = await query(`SELECT id, name FROM locations WHERE id IN (${ph(zones)})`, zones);
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    const list = zones.map((z) => byId.get(z)).filter(Boolean).map((r) => ({ id: r.id, name: r.name }));
    const ds = await query(`SELECT id, name FROM locations WHERE id IN (${zoneDistrictsSql(zones.length)}) ORDER BY name`, [...zones, ...zones]);
    return { level: "multi", zone: null, district: null, assembly: null, zones: list, districts: ds.map((r) => ({ id: r.id, name: r.name })) };
  }
  if (zones.length) {
    const rows = await query("SELECT id, name FROM locations WHERE id = ?", [zones[0]]);
    const r = rows[0];
    if (!r) return null;
    return { level: "zone", zone: { id: r.id, name: r.name }, district: null, assembly: null };
  }

  return null;
}
