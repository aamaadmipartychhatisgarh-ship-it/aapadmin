import { query } from "@/lib/db";
import { districtZoneSql } from "@/lib/politicalHierarchy";
import { isOversight } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { callerZoneAccess } from "@/lib/callerZoneScope";

// WHO SEES THE ASSEMBLY-WISE BREAKDOWN (Worker by Assembly / Influencer by Assembly), and which assemblies:
//   • Admin / Supervisor / an "analytics" grant → every assembly (the State view), as before;
//   • a Permanent Caller with a Zone → ONLY the assemblies of their own Zone (assembly → district → Zone; older districts via their Lok Sabha),
//     re-read from the database on every request, so a Zone change shows at once;
//   • anyone else (Temporary Callers, a caller with no Zone) → no access.
// Returns { all: true } | { all: false, ids: Set<number>, zoneId, zoneName } | null (no access).
export async function breakdownScope(session) {
  if (!session?.user) return null;
  if (await pageAllowed(session, "analytics", isOversight(session))) return { all: true };
  const access = await callerZoneAccess(session);
  if (!access?.zoneId) return null;
  const zs = (access.zoneIds?.length ? access.zoneIds : [access.zoneId]).map(Number);
  const rows = await query(
    `SELECT a.id FROM locations a
       JOIN locations d ON d.id = a.parent_id AND d.type = 'district'
      WHERE a.type = 'assembly' AND ${districtZoneSql("d.id")} IN (${zs.map(() => "?").join(",")})`, zs);
  const [z] = await query("SELECT name FROM locations WHERE id = ?", [access.zoneId]);
  return { all: false, ids: new Set(rows.map((r) => Number(r.id))), zoneId: access.zoneId, zoneName: z?.name || null };
}
