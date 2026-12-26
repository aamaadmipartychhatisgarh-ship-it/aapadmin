import { query } from "@/lib/db";
import { callsUnion } from "@/lib/allCalls";
import { normalizeRole, ROLES, zoneIdsOf } from "@/lib/permissions";
import { contactsByDistrict } from "@/lib/workerCounts";
import { requiredWorkersFor } from "@/lib/chhattisgarhAssemblies";
import { districtZoneSql, liveSql } from "@/lib/politicalHierarchy";
import { locationOrderSql } from "@/lib/locationOrder";

// Role-based district scope, shared by every worker-stat view so they always
// apply IDENTICAL territory rules. Applied to a query that exposes `ld` (the
// district row) and `lz` (its Zone — the district's parent Zone, lib/politicalHierarchy districtZoneSql):
//   zone-admin     → districts in that zone
//   district-admin → only their district
//   assembly-admin → the district that owns their assembly
//   everyone else (super/state admin, supervisor) → all districts
export function districtScope(session) {
  const role = normalizeRole(session.user.role);
  const u = session.user;
  if (role === ROLES.ZONE_ADMIN && u.scope_zone_id) { const zs = zoneIdsOf(u); return { where: `AND lz.id IN (${zs.map(() => "?").join(",")})`, params: zs }; }
  if (role === ROLES.DISTRICT_ADMIN && u.home_district_id) return { where: "AND ld.id = ?", params: [u.home_district_id] };
  if (role === ROLES.ASSEMBLY_ADMIN && u.scope_assembly_id) return { where: "AND ld.id = (SELECT parent_id FROM locations WHERE id = ?)", params: [u.scope_assembly_id] };
  return { where: "", params: [] };
}

// The District a CALL belongs to: the District of the Contact it was logged against (contacts.district_id — the Contact's
// current Master Data District), falling back to the District stored on the call row (Unfiltered Calls carry their Unfiltered
// Contact's district; an older call whose contact has no District keeps the one it was logged with). Keyed by ID — never by name.
// `c` = an alias over the calls source (lib/allCalls callsUnion or `calls`).
export const callDistrictSql = (c = "c") =>
  `COALESCE((SELECT xcd.district_id FROM contacts xcd WHERE xcd.id = ${c}.contact_id), ${c}.district_id)`;

// Every District row in scope (live AND hidden — legacy / removed), with its Zone (lib/politicalHierarchy districtZoneSql: the
// District's parent Zone, or for older data the Zone above its hidden Lok Sabha), in the Master Data (Excel) sequence: Zone order,
// then District order (lib/locationOrder locationOrderSql). Hidden rows are only used to total what is still saved on them.
async function scopedDistrictRows(session, { districtId } = {}) {
  const scope = districtScope(session);
  const params = [...scope.params];
  let where = `WHERE ld.type = 'district' ${scope.where}`;
  if (districtId) { where += " AND ld.id = ?"; params.push(districtId); }
  return query(
    `SELECT ld.id, ld.name AS district, ${liveSql("ld")} AS is_live,
            lz.id AS zone_id, lz.name AS zone, ${liveSql("lz")} AS zone_live
       FROM locations ld
       LEFT JOIN locations lz ON lz.id = ${districtZoneSql("ld.id")} AND lz.type = 'zone'
       ${where}
      ORDER BY (lz.sort_order IS NULL), lz.sort_order, lz.name, ${locationOrderSql("ld")}`,
    params
  );
}

export const UNMAPPED_DISTRICT_LABEL = "Not mapped to a current District";

// THE single source of truth for district worker statistics — reused by
// Strength, Area Ranking, the Workers-by-District tree map and the Organization
// Map so all four ALWAYS show identical numbers for the same district.
//
// Returns { districts, unmapped }:
//   districts — one row per LIVE in-scope District of the Master Data (locations type='district', lib/politicalHierarchy
//               liveSql), INCLUDING districts with zero workers, in the Master Data (Excel) sequence:
//               { id, district, zone_id, zone, requiredWorkers, actualWorkers, attemptCalls, strengthPercentage }
//               zone_id / zone = the District's current live Zone (null when its Zone is not a current Zone).
//   unmapped  — what is still saved on HIDDEN (legacy / removed) in-scope districts, totalled into ONE row so nothing silently
//               vanishes from the totals: { label, actualWorkers, attemptCalls, district_ids }. Hidden districts are never
//               listed as rows of their own.
//
//  • actualWorkers  = live Contacts count keyed by district_id (lib/workerCounts contactsByDistrict: each person counted exactly
//                     once; wrong-number rows excluded; no duplicates, no hardcoding — tracks Contacts changes live).
//  • requiredWorkers = the fixed per-district target (resolved by NORMALIZED name + aliases — names drive ONLY the target lookup,
//                     IDs drive every count).
//  • attemptCalls   = live COUNT of calls (Regular + Unfiltered) whose District (callDistrictSql) is the district.
//  • strengthPercentage = clamp(actualWorkers / requiredWorkers * 100, 0..100), kept to 2 decimals; 0 when required is 0.
//
// Districts are joined to Contacts / Calls by district ID (Master Data relationship), never by comparing district names.
// Pass opts.districtId to narrow to one district.
export async function districtWorkerSummary(session, { districtId } = {}) {
  const [rows, contactCounts, callRows] = await Promise.all([
    scopedDistrictRows(session, { districtId }),
    contactsByDistrict(),
    // Call attempts per district — Regular + Unfiltered Calls (lib/allCalls), by the call's District.
    callsUnion().then((src) =>
      query(`SELECT d.district_id, COUNT(*) AS n FROM (SELECT ${callDistrictSql("c")} AS district_id FROM ${src.sql} c) d
              WHERE d.district_id IS NOT NULL GROUP BY d.district_id`, src.params)),
  ]);
  const attemptByDistrict = new Map(callRows.map((r) => [Number(r.district_id), Number(r.n) || 0]));

  const districts = [];
  const unmapped = { label: UNMAPPED_DISTRICT_LABEL, actualWorkers: 0, attemptCalls: 0, district_ids: [] };
  for (const d of rows) {
    const actualWorkers = contactCounts.get(d.id) || 0;
    const attemptCalls = attemptByDistrict.get(Number(d.id)) || 0;
    if (Number(d.is_live) !== 1) {
      if (actualWorkers || attemptCalls) {
        unmapped.actualWorkers += actualWorkers;
        unmapped.attemptCalls += attemptCalls;
        unmapped.district_ids.push(d.id);
      }
      continue;
    }
    const zoneLive = d.zone_id != null && Number(d.zone_live) === 1;
    const requiredWorkers = requiredWorkersFor(d.district);
    const strengthPercentage = requiredWorkers > 0
      ? Math.min(100, Math.max(0, Math.round((actualWorkers / requiredWorkers) * 10000) / 100))
      : 0;
    districts.push({
      id: d.id,
      district: d.district,
      zone_id: zoneLive ? d.zone_id : null,
      zone: zoneLive ? d.zone : null,
      requiredWorkers,
      actualWorkers,
      attemptCalls,
      strengthPercentage,
    });
  }
  return { districts, unmapped };
}

// The live District rows only (see districtWorkerSummary) — kept for callers that only need the per-district list.
export async function districtWorkerStats(session, opts = {}) {
  return (await districtWorkerSummary(session, opts)).districts;
}
