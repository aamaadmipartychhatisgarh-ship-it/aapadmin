import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { populatedBlocks } from "@/lib/blockVillages";
import { districtZoneSql } from "@/lib/politicalHierarchy";
import { laDeny, laInZone, laKeep, laSql } from "@/lib/laZone";
import { guard, noStore } from "@/lib/leaderAssessmentGuard";
import { ASSESSMENT_PARAMS, assessmentTotal, assessmentComplete, assemblyComplete, ageFromDob, rankCandidates, parseList, assemblyElectorate, pollingForAssembly } from "@/lib/leaderAssessment";

export const dynamic = "force-dynamic";

// GET /api/leader-assessment/assemblies/[id] — the COMPLETE assembly bundle:
// assembly + MLA (with auto age) + elections + political analysis + social
// structure + AAP candidates (with assessments, auto totals, auto ranking) +
// strategy + a computed completion status. One call drives the whole page, so
// switching assembly swaps every section with zero data leakage.
export async function GET(req, { params }) {
  const { error, zone } = await guard();
  if (error) return error;
  try {
    const { id } = await params;
    { const deny = await laDeny(zone, "assembly", id); if (deny) return deny; }   // Zone callers: own Zone only
    // Pull the assembly and its authoritative district name straight from the
    // Master Data (`locations`) via district_id, so the district/assembly
    // relationship shown on every tab (incl. Election History) always reflects
    // Master Data — the stored text is only a fallback.
    const [assembly] = await query(
      `SELECT a.*, dl.name AS master_district_name,
              (SELECT zl.name FROM locations zl WHERE zl.id = ${districtZoneSql("dl.id")}) AS master_zone_name
         FROM la_assemblies a
         LEFT JOIN locations dl ON dl.id = a.district_id AND dl.type = 'district'
        WHERE a.id = ?`,
      [id]
    );
    if (!assembly) return NextResponse.json({ message: "Assembly not found." }, { status: 404 });
    // ?only=populated → just the live Populated Block list (the card re-reads it when the page regains focus).
    if (new URL(req.url).searchParams.get("only") === "populated") {
      const list = assembly.location_id ? await populatedBlocks(assembly.location_id).catch(() => null) : null;
      return NextResponse.json({ populated_block_list: list, populated_blocks: list ? list.length : null }, { headers: noStore });
    }
    if (assembly.master_district_name) assembly.district = assembly.master_district_name;
    delete assembly.master_district_name;
    assembly.zone = assembly.master_zone_name || null;
    delete assembly.master_zone_name;
    // Overwrite the electorate figures with authoritative, live-computed values
    // (voters / polling stations / booths) so the header never shows stale or
    // empty stored columns.
    Object.assign(assembly, await assemblyElectorate(assembly));
    // Merge the assembly-wise Polling Station Master record (keyed by assembly id).
    // Stored admin figures take precedence for the headline counts; Male/Female
    // voters come only from here. When nothing is stored, the fields stay null so
    // the UI shows "No polling data available" instead of a fabricated 0.
    const polling = await pollingForAssembly(assembly);
    assembly.polling = polling;
    if (polling.total_voters != null) assembly.total_voters = polling.total_voters;
    if (polling.total_booths != null) assembly.total_booths = polling.total_booths;
    assembly.male_voters = polling.male_voters;
    assembly.female_voters = polling.female_voters;
    // Populated Block — the Blocks of this Assembly marked ★ in Master Data → Assembly-wise Blocks (counted live on every load,
    // so marking / unmarking a Block there shows here at once).
    assembly.populated_block_list = assembly.location_id ? await populatedBlocks(assembly.location_id).catch(() => null) : null;
    assembly.populated_blocks = assembly.populated_block_list ? assembly.populated_block_list.length : null;

    const [mlaRow] = await query("SELECT * FROM la_mla_profiles WHERE assembly_id = ?", [id]);
    let mla = null;
    if (mlaRow) {
      const [asmt] = await query(
        `SELECT ${ASSESSMENT_PARAMS.map((p) => `s.${p.key}`).join(", ")} FROM la_mla_assessments s WHERE s.mla_id = ?`,
        [mlaRow.id]
      );
      const assessment = {};
      for (const p of ASSESSMENT_PARAMS) { assessment[p.key] = asmt?.[p.key] ?? null; }
      // Complete only when ALL 10 parameters are scored (not "any").
      mla = { ...mlaRow, age: ageFromDob(mlaRow.date_of_birth), assessment, total: assessmentTotal(assessment), assessment_done: assessmentComplete(assessment) };
    }

    const elections = await query(
      "SELECT * FROM la_mla_elections WHERE assembly_id = ? ORDER BY election_year DESC, id DESC", [id]
    );
    // Reasons / Strengths / Weaknesses come from the normalized la_political_points
    // table (one row per point, ordered). Fall back to the legacy JSON mirror when
    // there are no normalized rows yet (pre-migration data), so nothing is lost.
    const pointRows = await query(
      "SELECT kind, content FROM la_political_points WHERE assembly_id = ? ORDER BY kind ASC, sort_order ASC, id ASC", [id]
    );
    const [analysisRow] = await query("SELECT * FROM la_political_analysis WHERE assembly_id = ?", [id]);
    let analysis;
    if (pointRows.length) {
      analysis = { reasons_won: [], strengths: [], weaknesses: [], updated_at: analysisRow?.updated_at };
      for (const p of pointRows) {
        if (p.kind === "reason") analysis.reasons_won.push(p.content);
        else if (p.kind === "strength") analysis.strengths.push(p.content);
        else if (p.kind === "weakness") analysis.weaknesses.push(p.content);
      }
    } else {
      analysis = analysisRow
        ? { reasons_won: parseList(analysisRow.reasons_won), weaknesses: parseList(analysisRow.weaknesses), strengths: parseList(analysisRow.strengths), updated_at: analysisRow.updated_at }
        : { reasons_won: [], weaknesses: [], strengths: [] };
    }
    const social = await query(
      "SELECT * FROM la_social_structure WHERE assembly_id = ? ORDER BY rank_no ASC, id ASC", [id]
    );

    const candRows = await query(
      `SELECT c.*, s.id AS assessment_id,
              ${ASSESSMENT_PARAMS.map((p) => `s.${p.key}`).join(", ")}
         FROM la_aap_candidates c
         LEFT JOIN la_candidate_assessments s ON s.candidate_id = c.id
        WHERE c.assembly_id = ? ORDER BY c.id ASC`, [id]
    );
    const candidates = candRows.map((c) => {
      const assessment = {};
      for (const p of ASSESSMENT_PARAMS) { assessment[p.key] = c[p.key]; }
      const total = assessmentTotal(assessment);
      // "Completed" ONLY when all 10 parameters are scored — a partial or
      // merely-existing assessment stays incomplete.
      const done = assessmentComplete(assessment);
      return {
        id: c.id, assembly_id: c.assembly_id, photo_url: c.photo_url, name: c.name, phone: c.phone,
        address: c.address, date_of_birth: c.date_of_birth, age: ageFromDob(c.date_of_birth),
        // Party (by Master name) so the comparison view resolves the Party Logo.
        party: c.party,
        caste: c.caste, net_worth: c.net_worth, business: c.business, monthly_income: c.monthly_income,
        education: c.education, political_experience: c.political_experience,
        organization_experience: c.organization_experience, previous_elections: c.previous_elections,
        current_position: c.current_position,
        assessment, total, assessment_done: done, created_at: c.created_at, updated_at: c.updated_at,
      };
    });
    const ranked = rankCandidates(candidates);

    const [strategyRow] = await query("SELECT * FROM la_candidate_strategy WHERE assembly_id = ?", [id]);
    const strategy = strategyRow || { mla_biggest_weakness: "", aap_biggest_strength: "", target_community: "", target_booth: "", main_issue: "" };

    // Completion status (for badges / overview). `completed` is THE assembly
    // status used everywhere: all its candidates have a complete 10-parameter
    // assessment (via the shared assemblyComplete rule) — recomputed live from
    // the candidates on every read, so it can't drift.
    const candDone = candidates.filter((c) => c.assessment_done).length;
    const completed = assemblyComplete(candidates);
    const status = {
      mla: !!(mla && mla.name),
      elections: elections.length > 0,
      candidates_count: candidates.length,
      assessments_done: candDone,
      completed,
      assessment_complete: completed, // back-compat alias
      ready: completed,
    };

    return NextResponse.json({ assembly, mla, elections, analysis, social, candidates: ranked, strategy, status }, { headers: noStore });
  } catch (e) {
    console.error("[LA] assembly GET:", e);
    return NextResponse.json({ message: "Failed to load the assembly." }, { status: 500 });
  }
}

// This route is read-only: the in-module Assemblies CRUD section was removed, so
// assemblies are no longer edited/deleted here (they come from the Administration
// master + the module seed). The detail tabs still write through the /mla,
// /elections, /candidates, /analysis, /social and /strategy sub-routes.
