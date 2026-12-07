import { NextResponse } from "next/server";
import { requireRegistrationAccess, NO_STORE, parseRegFilters } from "@/lib/registrationGuard";
import { getRegSummary, getWorkerRanking, getWorkerPerformanceTotals, workerIdsForLocation, getBlockRanking, getWardOptions, getAssemblyRegistrationCounts } from "@/lib/registrationStats";
import { peopleScopeCond, workerScopeCond } from "@/lib/registrationScope";
import { runAutoConvertBackfill } from "@/lib/registrationConvert";

// One payload for the whole dashboard — KPIs, the Top 10 worker ranking, the
// ward ranking and the ward filter options. Sending them together keeps every
// number on screen computed from the same filters at the same instant, instead of
// four requests that can disagree mid-refresh.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req) {
  try {
    const { session, error } = await requireRegistrationAccess();
    if (error) return error;
    // One-time backfill of automatic Contact conversion (Rank above 3) for workers registered before it existed — runs once,
    // resumable; waited for briefly so the list already shows the result, never longer than a few seconds.
    await Promise.race([runAutoConvertBackfill(), new Promise((r) => setTimeout(r, 8000))]);
    const { searchParams } = new URL(req.url);
    const f = parseRegFilters(searchParams);
    // Worker-wise Performance search box (name / mobile / Worker ID) — applies to that table and its totals only.
    if (searchParams.get("wsearch")) f.search = String(searchParams.get("wsearch")).trim().slice(0, 80) || null;
    if (f.dateError) return NextResponse.json({ message: f.dateError }, { status: 400, headers: NO_STORE });
    // Zone-wise access control — a caller's whole dashboard is scoped to their
    // territory (counts, rankings, assembly graph, ward filter), enforced in SQL.
    const scope = peopleScopeCond(session);
    const workerScope = workerScopeCond(session, "w");
    // Worker ranking shows the Top 200; Block (Area/Booth) ranking the Top 100 (§9).
    const workerLimit = Math.min(200, Math.max(1, parseInt(searchParams.get("worker_limit") || "200", 10) || 200));
    const blockLimit = Math.min(100, Math.max(1, parseInt(searchParams.get("block_limit") || "100", 10) || 100));

    // Worker-wise Performance Lok Sabha / Assembly filter: resolved to worker ids, then applied to the ranking AND its totals.
    const workerIds = await workerIdsForLocation({ campaignId: f.campaignId, lokSabhaId: f.lokSabhaId, districtId: f.districtId, assemblyId: f.assemblyId, workerScope });
    const [summary, workers, worker_totals, blocks, wardOptions, assemblies] = await Promise.all([
      getRegSummary({ ...f, scope }),
      getWorkerRanking({ ...f, limit: workerLimit, workerScope, workerIds }),
      getWorkerPerformanceTotals({ ...f, workerScope, workerIds }),
      getBlockRanking({ ...f, limit: blockLimit, scope }), // Top 100 blocks by area_booth (§9B)
      getWardOptions(f.campaignId, scope),
      getAssemblyRegistrationCounts({ ...f, scope }), // all 90 assemblies, voter/worker counts (§8)
    ]);

    return NextResponse.json({ summary, workers, worker_totals, blocks, wardOptions, assemblies }, { headers: NO_STORE });
  } catch (e) {
    console.error("[registration] dashboard GET error:", e);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
