import { NextResponse } from "next/server";
import { letterSession } from "@/lib/letters";
import { pendingList } from "@/lib/announcementPending";

export const dynamic = "force-dynamic";

// GET /api/announcement-pending — RfA "Correct" people not yet announced in a Final letter, Zone-wise.
// Same access as the Announcement page (announcement_letters).
export async function GET() {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  try {
    const rows = await pendingList();
    return NextResponse.json({ rows }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[announcement-pending] list:", e?.sqlMessage || e?.message || e);
    return NextResponse.json({ message: "Could not load Announcement Pending." }, { status: 500 });
  }
}
