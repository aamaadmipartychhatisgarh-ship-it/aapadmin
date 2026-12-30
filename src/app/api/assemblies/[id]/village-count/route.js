import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAssembly } from "@/lib/politicalLocation";
import { canManageBlocks } from "@/lib/blockAccess";
import { getAssemblyVillageCount, parseVillageCount, setAssemblyVillageCount } from "@/lib/blockVillages";
import { logAudit } from "@/lib/audit";

// Total Village Count of ONE Assembly (Master Data → Assembly-wise Blocks). Only the total is stored.
//   GET  → { assembly_id, total_villages }      (any signed-in user)
//   PUT  { total_villages } → saves it ("" clears) — those who manage this Assembly's Blocks in Master Data.
export const dynamic = "force-dynamic";

export async function GET(req, { params }) {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  try {
    return NextResponse.json({ assembly_id: Number(id), total_villages: await getAssemblyVillageCount(id) });
  } catch (e) {
    console.error("village-count GET error:", e);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}

export async function PUT(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    const { id } = await params;
    if (!(await canManageBlocks(session, "remove", id))) return NextResponse.json({ message: "You do not have permission to change the Total Village Count." }, { status: 403 });
    if (!(await isAssembly(Number(id)))) return NextResponse.json({ message: "Select a valid Assembly first." }, { status: 400 });
    const d = await req.json().catch(() => ({}));
    const v = parseVillageCount(d?.total_villages);
    if (v.error) return NextResponse.json({ message: v.error }, { status: 400 });
    const before = await getAssemblyVillageCount(id);
    await setAssemblyVillageCount(id, v.value, session.user.id);
    logAudit(session, { action: "assembly.village_count", entityType: "location", entityId: String(id), details: { from: before, to: v.value } });
    return NextResponse.json({ ok: true, assembly_id: Number(id), total_villages: v.value });
  } catch (e) {
    console.error("village-count PUT error:", e);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
