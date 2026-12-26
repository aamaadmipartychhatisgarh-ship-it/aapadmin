import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isOversight } from "@/lib/permissions";
import { query } from "@/lib/db";
import { notWrongNumberClause, notPendingClause } from "@/lib/contactExtras";
import { districtWorkerSummary, districtScope } from "@/lib/districtStats";
import { workerDistrictReconciliation } from "@/lib/workerCounts";
import { liveSql } from "@/lib/politicalHierarchy";
import { locationOrderSql } from "@/lib/locationOrder";

// District-level map data, grouped by ZONE. Master Data is the source of truth and is read LIVE on every request:
//   zones     — the live Zones (Excel sequence) that hold in-scope districts (every live Zone for state-wide roles);
//   districts — exactly the live Districts, each under the Zone that is its parent (districtZoneSql), keyed by ID;
//   unmapped  — workers / calls still saved on a hidden older (legacy / removed) District, as one figure (never a tile per
//               hidden District), so the totals stay exact.
// No hard-coded district or zone lists, no name-based joins. Scoped per role (lib/districtStats districtScope):
// zone-admins see their zone, district-admins their district, assembly-admins the district of their assembly.
export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isOversight(session)) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

    // Worker count, required target and Strength % per district all come from the ONE shared district-stats service —
    // the SAME numbers the Workers-by-District tree map, Strength and Area Ranking use, so every module agrees.
    const scoped = !!districtScope(session).where;
    const { districts: stats, unmapped } = await districtWorkerSummary(session);
    const ids = stats.map((s) => s.id);

    // Per-district extras, all keyed by district ID. Completion % counts completed Regular contacts + completed
    // Unfiltered Contacts of the district.
    const notWrong = (await notWrongNumberClause("ct")) + (await notPendingClause("ct"));
    const extras = ids.length ? await query(
      `SELECT ld.id,
              (SELECT COUNT(*) FROM teams t WHERE t.location_id = ld.id) AS team_count,
              (SELECT COUNT(*) FROM users u WHERE u.role='caller' AND u.home_district_id = ld.id) AS caller_count,
              ROUND(COALESCE(
                ((SELECT COALESCE(SUM(ct.is_completed), 0) FROM contacts ct WHERE ct.district_id = ld.id${notWrong})
                 + (SELECT COUNT(*) FROM unfiltered_contacts uf WHERE uf.district_id = ld.id AND uf.completed_at IS NOT NULL))
                / NULLIF((SELECT COUNT(*) FROM contacts ct WHERE ct.district_id = ld.id${notWrong})
                 + (SELECT COUNT(*) FROM unfiltered_contacts uf WHERE uf.district_id = ld.id), 0) * 100, 0)) AS call_completion_pct
         FROM locations ld
        WHERE ld.id IN (${ids.map(() => "?").join(",")})`,
      ids
    ) : [];
    const extraById = new Map(extras.map((r) => [r.id, r]));

    const districts = stats.map((s) => {
      const x = extraById.get(s.id) || {};
      return {
        id: s.id,
        name: s.district,
        zone_id: s.zone_id,
        zone_name: s.zone || null,
        team_count: Number(x.team_count) || 0,
        caller_count: Number(x.caller_count) || 0,
        call_count: s.attemptCalls,
        call_completion_pct: Number(x.call_completion_pct) || 0,
        worker_count: s.actualWorkers,
        // Contacts ARE the workers in this app; surface the SAME single-source count so the map's "Workers" and
        // "Contacts" figures never disagree.
        contact_count: s.actualWorkers,
        required_workers: s.requiredWorkers,
        strength_pct: s.strengthPercentage,
      };
    });

    // Zones in the Master Data (Excel) sequence. State-wide roles get every live Zone (a Zone with no live District
    // still shows, empty); territory-scoped roles only the Zones of their districts.
    const zoneIds = [...new Set(districts.map((d) => d.zone_id).filter((z) => z != null))];
    const zones = scoped
      ? (zoneIds.length ? await query(
          `SELECT id, name FROM locations WHERE type = 'zone' AND ${liveSql()} AND id IN (${zoneIds.map(() => "?").join(",")})
            ORDER BY ${locationOrderSql()}`, zoneIds) : [])
      : await query(`SELECT id, name FROM locations WHERE type = 'zone' AND ${liveSql()} ORDER BY ${locationOrderSql()}`);

    // Overall unique worker count vs the district figures: total = live districts + hidden older districts + not mapped to
    // any District (none / invalid). Only for roles that see every district - a territory-scoped admin never receives
    // state-wide numbers.
    let workers_overall = null;
    if (!scoped) {
      const rec = await workerDistrictReconciliation();
      workers_overall = {
        ...rec,
        sum_of_districts: districts.reduce((a, d) => a + (Number(d.worker_count) || 0), 0),
        on_hidden_district: unmapped.actualWorkers,
      };
    }
    return NextResponse.json({
      zones: zones.map((z) => ({ id: z.id, name: z.name })),
      districts,
      unmapped: { label: unmapped.label, worker_count: unmapped.actualWorkers, call_count: unmapped.attemptCalls },
      workers_overall,
    });
  } catch (err) {
    console.error("map error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
