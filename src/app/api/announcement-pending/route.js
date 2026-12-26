import { NextResponse } from "next/server";
import { letterSession } from "@/lib/letters";
import { pendingList, applyAction } from "@/lib/announcementPending";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

// GET /api/announcement-pending?view=pending|announced|all — RfA "Correct" people and their announcement state, Zone-wise.
// Same access as the Announcement page (announcement_letters).
export async function GET(req) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  try {
    const v = new URL(req.url).searchParams.get("view");
    const view = ["pending", "announced", "all"].includes(v) ? v : "pending";
    const rows = await pendingList(view);
    return NextResponse.json({ rows, view }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[announcement-pending] list:", e?.sqlMessage || e?.message || e);
    return NextResponse.json({ message: "Could not load Announcement Pending." }, { status: 500 });
  }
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
