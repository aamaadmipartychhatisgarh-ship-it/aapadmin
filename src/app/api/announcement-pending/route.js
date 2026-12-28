import { NextResponse } from "next/server";
import { letterSession } from "@/lib/letters";
import { pendingList, applyAction } from "@/lib/announcementPending";
import { logAudit } from "@/lib/audit";
import ExcelJS from "exceljs";
import { ANN_COLUMNS } from "@/lib/announcementClip";

export const dynamic = "force-dynamic";

// GET /api/announcement-pending?view=pending|announced|all — RfA "Correct" people and their announcement state, Zone-wise.
// Same access as the Announcement page (announcement_letters).
export async function GET(req) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  try {
    const sp = new URL(req.url).searchParams;
    const v = sp.get("view");
    const view = ["pending", "announced", "all"].includes(v) ? v : "pending";
    const rows = await pendingList(view);
    if (sp.get("format") === "xlsx") return exportXlsx(session, rows, view, sp);
    return NextResponse.json({ rows, view }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[announcement-pending] list:", e?.sqlMessage || e?.message || e);
    return NextResponse.json({ message: "Could not load Announcement Pending." }, { status: 500 });
  }
}

// GET …?format=xlsx — Excel export of the same list (read-only; nothing changes).
//   ids  = RfA review ids to export, IN THE ORDER SHOWN on screen (the page sends the selected rows, else every row of the
//          view, in its Zone + Custom Sort order). Without ids: every row of the view, Zone-wise.
//   cols = column keys in the chosen order (name, designation, district, vidhan_sabha, block); default all.
// Columns: #, Zone, the chosen columns, and — on the Announced / All views — Announced On, Ref No., Status.
async function exportXlsx(session, rows, view, sp) {
  const byId = new Map(rows.map((r) => [Number(r.rfa_id), r]));
  const ids = String(sp.get("ids") || "").split(",").map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0);
  const list = ids.length ? [...new Set(ids)].map((id) => byId.get(id)).filter(Boolean)
    : [...rows].sort((a, b) => String(a.zone_name || "~").localeCompare(String(b.zone_name || "~")));
  const keys = String(sp.get("cols") || "").split(",").filter((k) => ANN_COLUMNS.some((c) => c.key === k));
  const cols = (keys.length ? [...new Set(keys)] : ANN_COLUMNS.map((c) => c.key)).map((k) => ANN_COLUMNS.find((c) => c.key === k));
  const withState = view !== "pending";
  const fmtDate = (d) => { if (!d) return ""; const t = new Date(d); return Number.isNaN(t.getTime()) ? String(d) : t.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric" }); };

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Announcement Pending");
  const head = ["#", "Zone", ...cols.map((c) => c.label), ...(withState ? ["Announced On", "Ref No.", "Status"] : [])];
  const title = ws.addRow([`Announcement ${view === "pending" ? "Pending" : view === "announced" ? "Announced" : "Pending + Announced"} — ${list.length} ${list.length === 1 ? "person" : "people"}`]);
  title.font = { bold: true, size: 13 };
  ws.addRow([`Exported ${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}${ids.length ? " · selected / sorted as on screen" : ""}`]).font = { italic: true, color: { argb: "FF6B7280" } };
  ws.addRow([]);
  const hr = ws.addRow(head);
  hr.eachCell((c) => { c.font = { bold: true, color: { argb: "FFFFFFFF" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF164FA3" } }; c.alignment = { vertical: "middle" }; });
  const data = list.map((r, i) => [i + 1, r.zone_name || "No Zone", ...cols.map((c) => r[c.key] || ""), ...(withState ? [fmtDate(r.announced_on), r.ref_no || "", r.state === "announced" ? "Announced" : "Pending"] : [])]);
  for (const row of data) ws.addRow(row);
  head.forEach((h, i) => {
    let w = String(h).length;
    for (const row of data) w = Math.max(w, String(row[i] ?? "").length);
    ws.getColumn(i + 1).width = Math.min(Math.max(w + 2, i === 0 ? 5 : 10), 45);
  });
  ws.views = [{ state: "frozen", ySplit: 4 }];
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: head.length } };
  const buf = await wb.xlsx.writeBuffer();
  logAudit(session, { action: "announcement.export", entityType: "rfa_review", details: `${view}: ${list.length} row(s)` });
  const day = new Date().toISOString().slice(0, 10);
  return new NextResponse(buf, { headers: { "Cache-Control": "no-store", "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="Announcement_${view === "pending" ? "Pending" : view === "announced" ? "Announced" : "All"}_${day}.xlsx"` } });
}

// POST /api/announcement-pending { action: "announced" | "pending" | "delete", ids: [RfA review ids] }
//   announced → marked Announced (today), the contact's Announcement Status becomes Announced;
//   pending   → back to Pending, the contact's Announcement Status becomes Pending;
//   delete    → removed from this page (the record is kept; nothing else changes).
export async function POST(req) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  let body;
  try { body = await req.json(); } catch { return NextResponse.json({ message: "The request was not valid." }, { status: 400 }); }
  const action = String(body?.action || "");
  if (!["announced", "pending", "delete"].includes(action)) return NextResponse.json({ message: "Unknown action." }, { status: 400 });
  const ids = Array.isArray(body?.ids) ? body.ids : [];
  if (!ids.length) return NextResponse.json({ message: "Select at least one row." }, { status: 400 });
  try {
    const n = await applyAction(action, ids, session.user?.id || null, session.user?.name || session.user?.username || null);
    logAudit(session, { action: `announcement.${action}`, entityType: "rfa_review", entityId: ids.slice(0, 50).join(","), details: `${n} row(s)` });
    const label = action === "announced" ? "marked Announced" : action === "pending" ? "moved back to Pending" : "deleted";
    return NextResponse.json({ updated: n, message: `${n} ${n === 1 ? "announcement" : "announcements"} ${label}.` });
  } catch (e) {
    console.error("[announcement-pending] action:", e?.sqlMessage || e?.message || e);
    return NextResponse.json({ message: "Could not update the announcements." }, { status: 500 });
  }
}
