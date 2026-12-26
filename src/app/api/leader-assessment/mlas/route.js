import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { districtZoneSql } from "@/lib/politicalHierarchy";
import { laDeny, laInZone, laKeep, laSql } from "@/lib/laZone";
import { guard, noStore } from "@/lib/leaderAssessmentGuard";
import { ASSESSMENT_PARAMS, assessmentTotal, assessmentComplete, ageFromDob, syncAssemblies } from "@/lib/leaderAssessment";

export const dynamic = "force-dynamic";

// GET /api/leader-assessment/mlas
// The complete, database-driven MLA Data List — one row per MLA profile. Each
// carries its assembly + authoritative district (from the master-linked
// la_assemblies -> locations), party, its 10-parameter assessment score/status,
// and every editable profile field so the Open view is complete without a
// second fetch. INNER JOIN to the master assembly guarantees only MLAs of
// existing master assemblies appear; la_mla_profiles is unique per assembly, so
// there are never duplicate MLA rows.
export async function GET() {
  const { error, zone } = await guard();
  if (error) return error;
  try {
    await syncAssemblies();
    const rows = await query(
      `SELECT mp.*, a.id AS la_assembly_id,
              ml.name AS assembly_name, COALESCE(dl.name, a.district) AS district,
              zl.name AS zone, zl.id AS zone_id,
              ${ASSESSMENT_PARAMS.map((p) => `s.${p.key}`).join(", ")}
         FROM la_mla_profiles mp
         JOIN la_assemblies a ON a.id = mp.assembly_id
         JOIN locations ml ON ml.id = a.location_id AND ml.type = 'assembly'
         LEFT JOIN locations dl ON dl.id = ml.parent_id AND dl.type = 'district'
         LEFT JOIN locations zl ON zl.id = ${districtZoneSql("dl.id")} AND zl.type = 'zone'
         LEFT JOIN la_mla_assessments s ON s.mla_id = mp.id
        WHERE mp.name IS NOT NULL AND TRIM(mp.name) <> ''
        ORDER BY ml.name ASC`
    );
    const mlas = laKeep(zone, rows, "assembly_id").map((r) => {   // Zone callers: their Zone only
      const assessment = {};
      for (const p of ASSESSMENT_PARAMS) { assessment[p.key] = r[p.key]; }
      return {
        id: r.id,
        assembly_id: r.assembly_id,
        assembly_name: r.assembly_name || null,
        district: r.district || null,
        zone: r.zone || null,                    // the assembly's Zone (assembly → district → Zone) — MLA list filter
        zone_id: r.zone_id || null,
        photo_url: r.photo_url,
        name: r.name,
        phone: r.phone,
        address: r.address,
        date_of_birth: r.date_of_birth,
        age: ageFromDob(r.date_of_birth),
        caste: r.caste,
        party: r.party,
        net_worth: r.net_worth,
        criminal_cases: r.criminal_cases,
        times_won: r.times_won,
        times_contested: r.times_contested,
        largest_winning_margin: r.largest_winning_margin,
        previous_winning_margin: r.previous_winning_margin,
        party_won_from: r.party_won_from,
        party_defeated: r.party_defeated,
        competitor1_name: r.competitor1_name ?? null,
        competitor1_party: r.competitor1_party ?? null,
        competitor1_votes: r.competitor1_votes ?? null,
        competitor2_name: r.competitor2_name ?? null,
        competitor2_party: r.competitor2_party ?? null,
        competitor2_votes: r.competitor2_votes ?? null,
        // Competitor 3 was SELECTed (mp.*) but dropped here, so its party logo
        // and name/votes never rendered in the MLA view — restore them for parity
        // with Competitors 1 & 2.
        competitor3_name: r.competitor3_name ?? null,
        competitor3_party: r.competitor3_party ?? null,
        competitor3_votes: r.competitor3_votes ?? null,
        competitor_margin: r.competitor_margin ?? null,
        mla_votes: r.mla_votes ?? null,
        assessment,
        total: assessmentTotal(assessment),
        assessment_done: assessmentComplete(assessment),
      };
    });
    return NextResponse.json({ mlas }, { headers: noStore });
  } catch (e) {
    console.error("[LA] mlas list GET:", e);
    return NextResponse.json({ message: "Failed to load MLAs." }, { status: 500 });
  }
}
