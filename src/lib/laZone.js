import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { districtZoneSql } from "@/lib/politicalHierarchy";
import { normalizeRole, ROLES } from "@/lib/permissions";
import { userZoneIds } from "@/lib/userTerritory";
import { isTemporaryCaller } from "@/lib/callerType";

// LEADER ASSESSMENT + POLLING STATION AREA — ZONE-WISE ACCESS FOR CALLERS.
// Every (Permanent) Caller with an assigned Zone (users.scope_zone_id, read fresh on every request) gets the full Leader
// Assessment page and the Polling Station Area, limited to the assemblies of THEIR Zone (assembly → district → Zone in
// Master Data; an older district is reached through its Lok Sabha). Each record belongs to one assembly:
//   assembly (la_assemblies.id) · MLA (la_mla_profiles.assembly_id) · AAP candidate (la_aap_candidates.assembly_id) ·
//   MLA election (la_mla_elections.assembly_id) · polling village (la_polling_villages.assembly_id) · polling data (assembly).
// Lists / counts / exports are filtered to the Zone's assemblies; a single record of another Zone is refused (403) for
// reading, adding, editing or deleting. Admin / Supervisor / granted users are unaffected (zone = null → no limit).

// { zoneId, zoneName, laIds:Set<number> } for a Zone-assigned Permanent Caller, else null.
export async function laCallerZone(session) {
  if (!session?.user || normalizeRole(session.user.role) !== ROLES.CALLER) return null;
  if (await isTemporaryCaller(session.user.id)) return null;
  const [u] = await query("SELECT u.scope_zone_id AS z, l.name FROM users u LEFT JOIN locations l ON l.id = u.scope_zone_id WHERE u.id = ?", [session.user.id]);
  if (!u?.z) return null;
  const zs = await userZoneIds(session.user.id);
  if (!zs.length) zs.push(Number(u.z));
  const rows = await query(
    `SELECT a.id FROM la_assemblies a
       JOIN locations ml ON ml.id = a.location_id AND ml.type = 'assembly'
       JOIN locations dl ON dl.id = ml.parent_id AND dl.type = 'district'
      WHERE ${districtZoneSql("dl.id")} IN (${zs.map(() => "?").join(",")})`, zs).catch(() => []);
  return { zoneId: u.z, zoneName: u.name || null, laIds: new Set(rows.map((r) => Number(r.id))) };
}

const OWNER_SQL = {
  assembly: "SELECT id AS a FROM la_assemblies WHERE id = ?",
  mla: "SELECT assembly_id AS a FROM la_mla_profiles WHERE id = ?",
  candidate: "SELECT assembly_id AS a FROM la_aap_candidates WHERE id = ?",
  election: "SELECT assembly_id AS a FROM la_mla_elections WHERE id = ?",
  village: "SELECT assembly_id AS a FROM la_polling_villages WHERE id = ?",
};
const DENY = () => NextResponse.json({ message: "This record belongs to another Zone — you can only work with your own Zone's assemblies." }, { status: 403 });

// null when allowed; a 403 response when a Zone caller targets a record outside their Zone (or one that does not exist).
export async function laDeny(zone, kind, id) {
  if (!zone) return null;
  const sql = OWNER_SQL[kind];
  if (!sql) return DENY();
  const [r] = await query(sql, [id]).catch(() => []);
  if (!r) return kind === "assembly" ? DENY() : null;   // a missing child record: let the route answer 404 itself
  return zone.laIds.has(Number(r.a)) ? null : DENY();
}
// Is this la_assemblies id inside the caller's Zone? (always true for non-Zone users)
export const laInZone = (zone, laAssemblyId) => !zone || zone.laIds.has(Number(laAssemblyId));
// Keep only rows of the Zone (rows carry an la_assemblies id under `key`).
export const laKeep = (zone, rows, key = "assembly_id") => (!zone ? rows : (rows || []).filter((r) => zone.laIds.has(Number(r?.[key]))));
// SQL fragment limiting an la_assemblies id column to the Zone ("" for non-Zone users). Inline ids (integers only).
export function laSql(zone, col) {
  if (!zone) return "";
  const ids = [...zone.laIds].filter(Number.isInteger);
  return ids.length ? ` AND ${col} IN (${ids.join(",")})` : " AND 1 = 0";
}
