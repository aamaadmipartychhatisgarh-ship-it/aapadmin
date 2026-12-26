import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isOversight } from "@/lib/permissions";
import { workerDistrictReconciliation } from "@/lib/workerCounts";
import { pageAllowed } from "@/lib/pageAccess";
import { districtWorkerSummary, districtScope } from "@/lib/districtStats";

// District Strength Ranking. Every worker/percentage figure comes from the ONE
// shared district-stats service (districtWorkerStats) that Area Ranking, the
// Workers-by-District tree map and the Organization Map also use — so the same
// district always shows the same numbers everywhere. Nothing is hardcoded:
// Workers = live Contacts count per district, Strength % = actual/required×100.
// Rows = the LIVE District master only (Excel sequence, keyed by district ID). Workers still saved on a hidden older
// (legacy / removed) District are NOT listed as their own rows: they are returned once as `unmapped`
// ("Not mapped to a current District") so the totals stay exact:
//   totals.sum_of_districts + unmapped.workers (+ for state-wide roles totals.no_district) = totals.total.
export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!(await pageAllowed(session, "strength", session && isOversight(session)))) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const { districts: stats, unmapped } = await districtWorkerSummary(session);
    const scored = stats
      .map((d) => {
        const score = d.strengthPercentage; // = clamp(actual/required×100)
        const band = score >= 60 ? "strong" : score >= 35 ? "medium" : "weak";
        return {
          id: d.id,
          name: d.district,
          district: d.district,
          zone: d.zone,
          zone_id: d.zone_id,
          requiredWorkers: d.requiredWorkers,
          workers: d.actualWorkers,
          attemptCalls: d.attemptCalls,
          strength: score,
          score,
          band,
          // Back-compat aliases still read by any older UI build.
          worker_count: d.actualWorkers,
          call_count: d.attemptCalls,
        };
      })
      // Rank by strength % desc, then actual worker count, then name (stable).
      .sort((a, b) => b.score - a.score || b.workers - a.workers || a.name.localeCompare(b.name));

    const summary = {
      strong: scored.filter((s) => s.band === "strong").length,
      medium: scored.filter((s) => s.band === "medium").length,
      weak: scored.filter((s) => s.band === "weak").length,
    };

    const sum_of_districts = scored.reduce((a, d) => a + d.workers, 0);
    const totals = { sum_of_districts, unmapped: unmapped.actualWorkers, no_district: null, total: sum_of_districts + unmapped.actualWorkers };
    // State-wide viewers also see the workers with no / an invalid District, so the grand total equals the overall unique count.
    // A territory-scoped admin never receives state-wide numbers.
    if (!districtScope(session).where) {
      const rec = await workerDistrictReconciliation();
      totals.no_district = rec.unmapped; // no district/assembly at all + a value that is not a real District
      totals.total = rec.total;
      totals.duplicates_excluded = rec.duplicates_excluded;
    }

    return NextResponse.json({
      areas: scored,
      summary,
      unmapped: { label: unmapped.label, workers: unmapped.actualWorkers, attemptCalls: unmapped.attemptCalls, district_ids: unmapped.district_ids },
      totals,
    });
  } catch (err) {
    console.error("strength error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
