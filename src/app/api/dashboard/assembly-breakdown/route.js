import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isOversight } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { breakdownScope } from "@/lib/assemblyBreakdownScope";
import { query } from "@/lib/db";
import { contactsByAssembly, workerAssemblyReconciliation } from "@/lib/workerCounts";
import { influencerAssemblyCounts } from "@/lib/influencerCounts";
import { prabhariByAssembly } from "@/lib/assemblyPrabhari";
import { assessmentTotal } from "@/lib/leaderAssessment";
import { ensureInfluencerManagers, MANAGER_DISPLAY_JOINS, MANAGER_DISPLAY_COLS } from "@/lib/influencerManagers";

// GET /api/dashboard/assembly-breakdown
// Assembly-wise counts for the Dashboard's bottom section:
//   • workers     — the SAME live, person-aware Contacts-based worker count per
//     assembly the Analytics tab used (contactsByAssembly), keyed by assembly_id.
//   • influencers — the live Influencer count per assembly (influencers.assembly_id).
// BOTH iterate EVERY master assembly (locations type='assembly'), so assemblies
// with zero workers or zero influencers are returned as 0, never omitted, and both
// use the same Assembly master so the geography is consistent across the system.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" };

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    // Admin / Supervisor: every assembly. A Permanent Caller: only their Zone's assemblies (lib/assemblyBreakdownScope).
    const scope = await breakdownScope(session);
    if (!scope) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    const inScope = (id) => scope.all || scope.ids.has(Number(id));

    // Every assembly from the master (single source of truth), zero rows included — limited to the viewer's Zone for a caller.
    const asmRows = (await query(
      `SELECT id, name FROM locations WHERE type = 'assembly' ORDER BY name ASC`
    )).filter((a) => inScope(a.id));

    // Workers by Assembly — identical calculation to the Analytics tab.
    let workers = [];
    try {
      const counts = await contactsByAssembly();
      workers = asmRows
        .map((a) => ({ id: a.id, assembly: a.name, workers: Number(counts.get(a.id) || 0) }))
        .sort((x, y) => y.workers - x.workers || String(x.assembly).localeCompare(String(y.assembly)));
    } catch (e) {
      console.error("[assembly-breakdown] workers failed:", e?.code || e?.message || e);
      workers = asmRows.map((a) => ({ id: a.id, assembly: a.name, workers: 0 }));
    }

    // Influencers by Assembly + the overall total, from ONE shared dataset (lib/influencerCounts): every influencer record once, under its
    // own valid assembly_id; records with no / an invalid assembly are reported separately (influencers_overall), never under an assembly.
    // Caller Dashboard (a caller's own Zone): Influencer by Assembly is not part of it at all — not shown, not sent.
    let influencers = [], influencers_overall = null;
    if (scope.all) try {
      const ic = await influencerAssemblyCounts();
      influencers = asmRows
        .map((a) => ({ id: a.id, assembly: a.name, influencers: ic.byAssembly.get(a.id) || 0 }))
        .sort((x, y) => y.influencers - x.influencers || String(x.assembly).localeCompare(String(y.assembly)));
      influencers_overall = { total: ic.total, mapped: ic.mapped, unmapped: ic.unmapped, no_assembly: ic.no_assembly, invalid_assembly: ic.invalid_assembly,
        sum_of_assemblies: influencers.reduce((acc, r) => acc + r.influencers, 0) };
    } catch (e) {
      console.error("[assembly-breakdown] influencers failed:", e?.code || e?.message || e);
      influencers = asmRows.map((a) => ({ id: a.id, assembly: a.name, influencers: 0 }));
    }

    // Overall unique workers vs the assembly figures: total = in an assembly + not mapped (no / invalid assembly) - nothing is forced.
    let workers_overall = null;
    try {
      const rec = await workerAssemblyReconciliation();
      workers_overall = { ...rec, sum_of_assemblies: workers.reduce((a, w) => a + w.workers, 0) };
    } catch (e) { console.error("[assembly-breakdown] reconciliation failed:", e?.code || e?.message || e); }

    // Vidhan Sabha Prabhari (name + own profile photo) of every assembly, keyed by assembly id — the same resolver the Assembly
    // Ranking uses (lib/assemblyPrabhari), shown in front of each bar. An assembly with none is simply absent (UI: "Not assigned").
    let prabhari = {};
    try {
      for (const [id, m] of await prabhariByAssembly()) prabhari[id] = { name: m.name || null, photo_url: m.photo_url || null };
    } catch (e) { console.error("[assembly-breakdown] prabhari failed:", e?.code || e?.message || e); prabhari = {}; }

    // AAP candidates of every assembly (Leader Assessment), keyed by the master assembly id — name + own photo, highest assessment
    // score first. Shown in front of each bar of the Influencer by Assembly chart.
    let candidates = {};
    try {
      const rows = await query(
        `SELECT a.location_id, c.id, c.name, c.photo_url, s.*
           FROM la_aap_candidates c
           JOIN la_assemblies a ON a.id = c.assembly_id
           LEFT JOIN la_candidate_assessments s ON s.candidate_id = c.id
          WHERE a.location_id IS NOT NULL`
      );
      const by = {};
      for (const r of rows) (by[r.location_id] ||= []).push({ id: r.id, name: r.name, photo_url: r.photo_url || null, total: assessmentTotal(r) });
      for (const [k, list] of Object.entries(by)) {
        candidates[k] = list.sort((x, y) => (y.total - x.total) || String(x.name || "").localeCompare(String(y.name || "")))
          .map(({ id, name, photo_url }) => ({ id, name, photo_url }));
      }
    } catch (e) { console.error("[assembly-breakdown] candidates failed:", e?.code || e?.message || e); candidates = {}; }

    // Assembly (Influencer) Manager of every assembly — name + own photo — shown on the Influencer by Assembly chart.
    let managers = {};
    try {
      await ensureInfluencerManagers();
      const rows = await query(
        `SELECT ima.assembly_id, ima.manager_id, ${MANAGER_DISPLAY_COLS}
           FROM influencer_manager_assemblies ima
           JOIN influencer_managers m ON m.id = ima.manager_id
           ${MANAGER_DISPLAY_JOINS}`
      );
      for (const r of rows) managers[r.assembly_id] = { manager_id: r.manager_id, name: r.manager_name || "Manager", photo_url: r.manager_photo || null, phone: r.manager_phone || null };
    } catch (e) { console.error("[assembly-breakdown] managers failed:", e?.code || e?.message || e); managers = {}; }

    if (!scope.all) {
      // Zone view: the State-wide totals / reconciliation do not apply, and only this Zone's people are sent.
      const keep = (obj) => Object.fromEntries(Object.entries(obj).filter(([k]) => inScope(k)));
      return NextResponse.json({ workers, influencers, workers_overall: null, influencers_overall: null,
        prabhari: keep(prabhari), candidates: keep(candidates), managers: keep(managers),
        zone: { id: scope.zoneId, name: scope.zoneName } }, { headers: NO_STORE });
    }
    return NextResponse.json({ workers, influencers, workers_overall, influencers_overall, prabhari, candidates, managers }, { headers: NO_STORE });
  } catch (err) {
    console.error("[assembly-breakdown] GET error:", err?.message || err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
