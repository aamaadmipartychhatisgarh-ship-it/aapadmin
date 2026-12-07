import { NextResponse } from "next/server";
import { letterSession } from "@/lib/letters";
import { registerList } from "@/lib/letterRegister";

export const dynamic = "force-dynamic";

// GET /api/letters/register — every Announcement Register line (oldest first; deleted letters included, marked).
export async function GET() {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ entries: await registerList() }, { headers: { "Cache-Control": "no-store" } });
}
