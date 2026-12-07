import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { query } from "@/lib/db";
import { getInfluencerScope } from "@/lib/influencerAccess";
import { scopeSql, MANAGER_DISPLAY_COLS, MANAGER_DISPLAY_JOINS } from "@/lib/influencerManagers";
import { ensureInfluencerSchema } from "@/lib/influencerSchema";
import { ensureContactDesignationsSchema } from "@/lib/contactDesignations";
import { influencerListWhere, enrichJoinedBy, INFLUENCER_SORTS, createdBySelect } from "@/lib/influencerIO";
import { influencerStats } from "@/lib/influencerStats";
import { buildInfluencerCountsPdf, buildInfluencerListPdf } from "@/lib/influencerPdf";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" };
const MAX_ROWS = 20000;

// GET /api/influencers/pdf?type=counts                       → "Influencer-wise Count" PDF (cards + Assembly-wise table)
// GET /api/influencers/pdf?type=list&search=&status=&…       → the Influencer List (same filters as the page), Joined By-wise
// Same access as the page: an Influencer Manager only gets their allocated Vidhan Sabhas. ?inline=1 opens it for printing.
export async function GET(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    const scope = await getInfluencerScope(session);
    if (!scope) return NextResponse.json({ message: "Forbidden" }, { status: 403, headers: NO_STORE });
    await ensureInfluencerSchema();
    const sp = new URL(req.url).searchParams;
    const type = sp.get("type") === "list" ? "list" : "counts";
    const stamp = new Date().toISOString().slice(0, 10);
    let buf, name;
    if (type === "counts") {
      const stats = await influencerStats(scope);
      let managers = null;
      if (scope.all) try {
        const rows = await query(
          `SELECT a.id, ${MANAGER_DISPLAY_COLS}
             FROM locations a
             JOIN influencer_manager_assemblies ima ON ima.assembly_id = a.id
             JOIN influencer_managers m ON m.id = ima.manager_id
             ${MANAGER_DISPLAY_JOINS}
            WHERE a.type = 'assembly'`);
        managers = new Map(rows.map((r) => [Number(r.id), r.manager_name || "Manager"]));
      } catch (e) { console.error("[influencer pdf] managers:", e?.message || e); }
      buf = await buildInfluencerCountsPdf(stats, { managers, scopeNote: scope.all ? "" : "your allocated Vidhan Sabhas" });
      name = `AAP_Influencer_Count_${stamp}.pdf`;
    } else {
      await ensureContactDesignationsSchema().catch(() => {});
      const lw = influencerListWhere(sp);
      const sc = scopeSql(scope, "assembly_id");
      const whereSql = lw.whereSql ? `${lw.whereSql}${sc.sql}` : (sc.sql ? `WHERE 1 = 1${sc.sql}` : "");
      const orderBy = INFLUENCER_SORTS[sp.get("sort")] || INFLUENCER_SORTS.newest;
      const rows = await query(`SELECT influencers.*, ${await createdBySelect()} FROM influencers ${whereSql} ORDER BY ${orderBy}, id DESC LIMIT ${MAX_ROWS}`, [...lw.params, ...sc.params]);
      await enrichJoinedBy(rows);
      // Filter chips: what the list was narrowed to.
      const criteria = [];
      if (sp.get("search")) criteria.push(`Search: ${sp.get("search")}`);
      if (sp.get("status")) criteria.push(`Status: ${sp.get("status")}`);
      if (sp.get("assembly_id")) {
        const [a] = await query("SELECT name FROM locations WHERE id = ?", [sp.get("assembly_id")]);
        criteria.push(`Assembly: ${a?.name || sp.get("assembly_id")}`);
      }
      if (sp.get("potential_rating")) criteria.push(`Influence level: ${sp.get("potential_rating").replace(/_/g, " ")}`);
      if (sp.get("follow_up") === "none") criteria.push("Follow-up: not set");
      else if (sp.get("follow_up_date")) criteria.push(`Follow-up: ${sp.get("follow_up_date")}`);
      else if (sp.get("follow_up_from") || sp.get("follow_up_to")) criteria.push(`Follow-up: ${sp.get("follow_up_from") || "…"} to ${sp.get("follow_up_to") || "…"}`);
      if (!scope.all) criteria.push("Your allocated Vidhan Sabhas");
      buf = await buildInfluencerListPdf(rows, { criteria });
      name = `AAP_Influencer_List_JoinedBy_${stamp}.pdf`;
    }
    return new NextResponse(new Uint8Array(buf), {
      headers: { ...NO_STORE, "Content-Type": "application/pdf", "Content-Disposition": `${sp.get("inline") === "1" ? "inline" : "attachment"}; filename="${name}"`, "Content-Length": String(buf.length) },
    });
  } catch (err) {
    console.error("[influencer] pdf error:", err?.sqlMessage || err?.message || err);
    return NextResponse.json({ message: "Could not generate the PDF." }, { status: 500, headers: NO_STORE });
  }
}
