import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { blockBelongsToAssembly } from "@/lib/politicalLocation";
import { listVillages, updateVillage, deleteVillage } from "@/lib/blockVillages";
import { logAudit } from "@/lib/audit";

// One village of a Block (Admin): PUT { name?, population? } edits it, DELETE removes it. Both return the Block's villages.
export const dynamic = "force-dynamic";

async function guard(params) {
  const session = await getServerSession(authOptions);
  if (!session || !isAdmin(session)) return { error: NextResponse.json({ message: "Unauthorized" }, { status: 401 }) };
  const { id, blockId, villageId } = await params;
  if (!(await blockBelongsToAssembly(blockId, id))) return { error: NextResponse.json({ message: "That Block does not belong to this Assembly." }, { status: 404 }) };
  return { session, blockId, villageId };
}

export async function PUT(req, { params }) {
  try {
    const g = await guard(params);
    if (g.error) return g.error;
    const d = await req.json().catch(() => ({}));
    const r = await updateVillage(g.blockId, g.villageId, { name: d.name, population: d.population });
    if (r.error) return NextResponse.json({ message: r.error }, { status: r.status || 400 });
    await logAudit(g.session, { action: "block.village_edit", entityType: "block_villages", entityId: Number(g.villageId), details: { name: d.name, population: d.population } }).catch(() => {});
    return NextResponse.json({ ok: true, villages: await listVillages(g.blockId) });
  } catch (e) {
    console.error("block village PUT error:", e);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(_req, { params }) {
  try {
    const g = await guard(params);
    if (g.error) return g.error;
    const r = await deleteVillage(g.blockId, g.villageId);
    if (r.error) return NextResponse.json({ message: r.error }, { status: r.status || 400 });
    await logAudit(g.session, { action: "block.village_delete", entityType: "block_villages", entityId: Number(g.villageId) }).catch(() => {});
    return NextResponse.json({ ok: true, villages: await listVillages(g.blockId) });
  } catch (e) {
    console.error("block village DELETE error:", e);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
