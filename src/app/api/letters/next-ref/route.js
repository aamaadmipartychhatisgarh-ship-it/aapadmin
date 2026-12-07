import { NextResponse } from "next/server";
import { letterSession } from "@/lib/letters";
import { suggestRef } from "@/lib/letterRegister";

export const dynamic = "force-dynamic";

// GET /api/letters/next-ref — the Reference No. a new announcement gets (AAP/DL/<serial>/<month>/<financial year>).
export async function GET() {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ ref_no: await suggestRef() }, { headers: { "Cache-Control": "no-store" } });
}
