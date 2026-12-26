import { query } from "@/lib/db";
import { getInfluencerColumns } from "@/lib/influencerSchema";
import { scopeSql, ensureInfluencerManagers } from "@/lib/influencerManagers";
import { districtZoneSql, liveSql } from "@/lib/politicalHierarchy";

// Live Influencer dashboard counts (overall + every master assembly), shared by the Influencer page (/api/influencers?stats=1)
// and its "Influencer-wise Count" PDF, so both always show the same numbers. scope = getInfluencerScope(session).
export async function influencerStats(scope) {
  const sc = scopeSql(scope, "assembly_id");

  await ensureInfluencerManagers();   // the Assembly Manager status below reads its allocation table
  // Party buckets for the dashboard cards + assembly table — BJP / INC / Others,
  // classified from the influencer's saved Party (current_party). NULL/blank/any
  // other party falls into Others, so every influencer is counted exactly once
  // and Total = BJP + INC + Others. `current_party` is feature-detected: on a
  // deployment where the column's ALTER never ran it simply resolves to 0 BJP /
  // 0 INC / all Others instead of failing the whole stats query (which would
  // blank the cards and the assembly list). `alias` prefixes the column for the
  // assembly LEFT JOIN, where a no-influencer row (i.id IS NULL) counts as none.
  const cols = await getInfluencerColumns();
  const hasParty = cols.has("current_party");
  const bjpExpr = (alias) => hasParty ? `(LOWER(${alias}current_party) = 'bjp' OR LOWER(${alias}current_party) LIKE '%bharatiya janata%')` : "(1=0)";
  const incExpr = (alias) => hasParty ? `(LOWER(${alias}current_party) IN ('inc','congress','indian national congress') OR LOWER(${alias}current_party) LIKE '%congress%')` : "(1=0)";
  const BJP = bjpExpr("");
  const INC = incExpr("");
  const [totals] = await query(
  `SELECT COUNT(*) AS total,
          COALESCE(SUM(status = 'Joined'), 0) AS joined,
          COALESCE(SUM(status = 'Pending'), 0) AS pending,
          COALESCE(SUM(status = 'Cancelled'), 0) AS cancelled,
          COALESCE(SUM(CASE WHEN ${BJP} THEN 1 ELSE 0 END), 0) AS bjp,
          COALESCE(SUM(CASE WHEN ${INC} THEN 1 ELSE 0 END), 0) AS inc,
          COALESCE(SUM(CASE WHEN ${BJP} THEN 0 WHEN ${INC} THEN 0 ELSE 1 END), 0) AS others
     FROM influencers WHERE 1 = 1 ${sc.sql}`,
  sc.params
  );
  const iBJP = bjpExpr("i.");
  const iINC = incExpr("i.");
  // Highest influencer count first; equal counts fall back to A–Z by name.
  const assemblies = await query(
  `SELECT a.id AS assembly_id, a.name AS assembly_name,
          d.id AS district_id, d.name AS district_name, d.sort_order AS district_sort, z.id AS zone_id, z.name AS zone_name, z.sort_order AS zone_sort,
          MAX(ima.manager_id) AS manager_id,
          COUNT(i.id) AS total,
          COALESCE(SUM(i.status = 'Joined'), 0) AS joined,
          COALESCE(SUM(i.status = 'Pending'), 0) AS pending,
          COALESCE(SUM(i.status = 'Cancelled'), 0) AS cancelled,
          COALESCE(SUM(CASE WHEN i.id IS NULL THEN 0 WHEN ${iBJP} THEN 1 ELSE 0 END), 0) AS bjp,
          COALESCE(SUM(CASE WHEN i.id IS NULL THEN 0 WHEN ${iINC} THEN 1 ELSE 0 END), 0) AS inc,
          COALESCE(SUM(CASE WHEN i.id IS NULL THEN 0 WHEN ${iBJP} THEN 0 WHEN ${iINC} THEN 0 ELSE 1 END), 0) AS others
     FROM locations a
     LEFT JOIN locations d ON d.id = a.parent_id AND d.type = 'district'
     LEFT JOIN locations z ON z.id = ${districtZoneSql("d.id")} AND z.type = 'zone'
     LEFT JOIN influencer_manager_assemblies ima ON ima.assembly_id = a.id
     LEFT JOIN influencers i ON i.assembly_id = a.id
    WHERE a.type = 'assembly' AND (${liveSql("a")} OR i.id IS NOT NULL) ${scopeSql(scope, "a.id").sql}
    GROUP BY a.id, a.name, d.id, d.name, d.sort_order, z.id, z.name, z.sort_order
    ORDER BY total DESC, a.name ASC, a.id ASC`,
  scopeSql(scope, "a.id").params
  );
  // Assembly Manager status: assemblies with an Influencer Manager assigned vs still pending (live from the allocations).
  const managers = { assigned: assemblies.filter((a) => a.manager_id != null).length, pending: assemblies.filter((a) => a.manager_id == null).length };
  const num = (r) => ({ ...r, manager_assigned: r.manager_id != null, total: Number(r.total) || 0, joined: Number(r.joined) || 0, pending: Number(r.pending) || 0, cancelled: Number(r.cancelled) || 0, bjp: Number(r.bjp) || 0, inc: Number(r.inc) || 0, others: Number(r.others) || 0 });
  return { totals: num(totals || {}), assemblies: assemblies.map(num), managers, scope: scope.all ? { all: true } : { all: false, assemblies: assemblies.map((a) => a.assembly_name) } };
}
