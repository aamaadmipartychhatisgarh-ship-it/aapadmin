import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { districtZoneSql } from "@/lib/politicalHierarchy";
import { laDeny, laInZone, laKeep, laSql } from "@/lib/laZone";
import { guard, noStore } from "@/lib/leaderAssessmentGuard";
import { ASSESSMENT_PARAMS, assessmentTotal, assessmentComplete } from "@/lib/leaderAssessment";

export const dynamic = "force-dynamic";

// GET /api/leader-assessment/candidates?assembly_id=
// The COMPLETE, database-driven AAP candidate list across every assembly
// (optionally narrowed to one). Each row carries its assembly + the authoritative
// district (resolved from the master-linked la_assemblies -> locations) and its
// live assessment score/status — nothing here is computed from unrelated frontend
// data, and the assembly association comes straight from Master Data.
export async function GET(req) {
  const { error, zone } = await guard();
  if (error) return error;
  try {
    const { searchParams } = new URL(req.url);
    const assemblyId = searchParams.get("assembly_id");
    const where = [];
    const params = [];
    if (assemblyId) { where.push("c.assembly_id = ?"); params.push(assemblyId); }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const rows = await query(
      `SELECT c.id, c.assembly_id, c.name, c.photo_url, c.phone, c.address, c.date_of_birth,
              c.caste, c.party, c.net_worth, c.business, c.monthly_income, c.education,
              c.political_experience, c.organization_experience, c.previous_elections,
              c.current_position, c.created_at,
              a.name AS assembly_name,
              COALESCE(dl.name, a.district) AS district, zl.name AS zone,
              s.id AS assessment_id, ${ASSESSMENT_PARAMS.map((p) => `s.${p.key}`).join(", ")}
         FROM la_aap_candidates c
         JOIN la_assemblies a ON a.id = c.assembly_id
         LEFT JOIN locations dl ON dl.id = a.district_id AND dl.type = 'district'
         LEFT JOIN locations zl ON zl.id = ${districtZoneSql("dl.id")} AND zl.type = 'zone'
         LEFT JOIN la_candidate_assessments s ON s.candidate_id = c.id
         ${whereSql}
         ORDER BY a.name ASC, c.name ASC`,
      params
    );
    const candidates = laKeep(zone, rows, "assembly_id").map((r) => {   // Zone callers: their Zone only
      // Preserve every individual parameter score (Candidate -> Assessment
      // Records -> 10 Scores); the total is always recomputed from them, never
      // stored on its own.
      const assessment = {};
      for (const p of ASSESSMENT_PARAMS) { assessment[p.key] = r[p.key]; }
      return {
        id: r.id,
        assembly_id: r.assembly_id,
        assembly_name: r.assembly_name || null,
        zone: r.zone || null,
        district: r.district || null,
        name: r.name,
        photo_url: r.photo_url,
        phone: r.phone,
        address: r.address,
        date_of_birth: r.date_of_birth,
        caste: r.caste,
        // The candidate's Party (by Master name) — needed so the list/profile can
        // resolve and show the correct Party Logo live (BUG FIX 2). It was being
        // SELECTed but dropped here, so the logo never received a party name.
        party: r.party,
        net_worth: r.net_worth,
        business: r.business,
        monthly_income: r.monthly_income,
        education: r.education,
        political_experience: r.political_experience,
        organization_experience: r.organization_experience,
        previous_elections: r.previous_elections,
        current_position: r.current_position,
        assessment,
        total: assessmentTotal(assessment),
        // Completed ONLY when all 10 parameters are scored (auto — no manual
        // toggle); flips back if an edit clears one.
        assessment_done: assessmentComplete(assessment),
      };
    });
    return NextResponse.json({ candidates }, { headers: noStore });
  } catch (e) {
    console.error("[LA] candidates list GET:", e);
    return NextResponse.json({ message: "Failed to load candidates." }, { status: 500 });
  }
}
