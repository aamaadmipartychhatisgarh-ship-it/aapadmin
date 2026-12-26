import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import ExcelJS from "exceljs";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { locationReview, INTEGRITY_LABEL, TYPE_LABEL } from "@/lib/politicalHierarchy";

const NO_STORE = { "Cache-Control": "no-store" };
export const REASON_LABEL = {
  assembly_hidden: "Assembly is not in the Excel hierarchy",
  block_hidden: "Block is not in the Excel hierarchy",
  district_hidden: "District is not in the Excel hierarchy (no Assembly saved)",
  district_split: "District was split by the Excel hierarchy (no Assembly saved — pick the Assembly)",
  zone_only: "Only an older Zone is saved (no District / Assembly)",
  lok_sabha_only: "Only a Lok Sabha is saved (no Zone / District / Assembly)",
};
const TABLE_LABEL = { contacts: "Contact", unfiltered_contacts: "Unfiltered contact", workers: "Worker", influencers: "Influencer" };

// GET /api/locations/review[?format=xlsx] — Master Data: records whose saved political location could not be placed
// in the Excel hierarchy, for Admin review, plus the hierarchy check of the location master itself (`integrity`: every
// live Zone → State, District → Zone, Assembly → District, Block → Assembly; duplicates) and the State-level migration
// result (`state_migration`). Read-only.
export async function GET(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!(await pageAllowed(session, "master_data", session && isAdmin(session)))) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    const fmt = new URL(req.url).searchParams.get("format");
    const r = await locationReview({ limit: fmt === "xlsx" ? 20000 : 300 });
    if (fmt !== "xlsx") return NextResponse.json({ ...r, reason_label: REASON_LABEL, table_label: TABLE_LABEL }, { headers: NO_STORE });
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Location review");
    ws.columns = [
      { header: "Record", key: "tbl", width: 18 }, { header: "ID", key: "id", width: 9 }, { header: "Name", key: "name", width: 28 },
      { header: "Mobile", key: "phone", width: 14 }, { header: "Reason", key: "reason", width: 60 }, { header: "Saved Zone", key: "zone_name", width: 24 },
      { header: "Saved District", key: "district_name", width: 22 }, { header: "Saved Assembly", key: "assembly_name", width: 22 }, { header: "Saved Block", key: "block_name", width: 22 },
    ];
    ws.getRow(1).font = { bold: true };
    for (const x of r.rows) ws.addRow({ ...x, tbl: TABLE_LABEL[x.tbl] || x.tbl, reason: REASON_LABEL[x.reason] || x.reason });
    const hs = wb.addWorksheet("Hierarchy check");
    hs.columns = [
      { header: "Level", key: "level", width: 12 }, { header: "ID", key: "id", width: 9 }, { header: "Name", key: "name", width: 30 },
      { header: "Issue", key: "issue", width: 44 }, { header: "Current parent", key: "parent", width: 30 },
    ];
    hs.getRow(1).font = { bold: true };
    for (const x of r.integrity?.rows || []) {
      hs.addRow({ level: TYPE_LABEL[x.type] || x.type, id: x.id, name: x.name, issue: INTEGRITY_LABEL[x.issue] || x.issue,
        parent: x.parent_id ? `${TYPE_LABEL[x.parent_type] || x.parent_type || "?"} ${x.parent_name || ""} (#${x.parent_id})` : "—" });
    }
    if (!(r.integrity?.rows || []).length) hs.addRow({ issue: "No problems: every location is under the right parent." });
    const buf = await wb.xlsx.writeBuffer();
    return new NextResponse(buf, { headers: { ...NO_STORE, "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": 'attachment; filename="location-review.xlsx"' } });
  } catch (err) {
    console.error("[locations/review]", err?.sqlMessage || err?.message || err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
