import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { blockBelongsToAssembly } from "@/lib/politicalLocation";
import { listVillages, addVillages } from "@/lib/blockVillages";
import { logAudit } from "@/lib/audit";

// Villages of one Block (Master Data → Assembly-wise Blocks → Villages & Population).
// GET  → { villages: [{ id, name, population }] }            (any signed-in user)
// POST { villages: [{ name, population }] } → add several     (Admin) — names already in the Block are skipped.
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(_req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    const { id, blockId } = await params;
    if (!(await blockBelongsToAssembly(blockId, id))) return NextResponse.json({ message: "That Block does not belong to this Assembly." }, { status: 404 });
    return NextResponse.json({ villages: await listVillages(blockId) }, { headers: NO_STORE });
  } catch (e) {
    console.error("block villages GET error:", e);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isAdmin(session)) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    const { id, blockId } = await params;
    if (!(await blockBelongsToAssembly(blockId, id))) return NextResponse.json({ message: "That Block does not belong to this Assembly." }, { status: 404 });
    const body = await req.json().catch(() => ({}));
    const rows = Array.isArray(body?.villages) ? body.villages.slice(0, 500) : [];
    if (!rows.some((r) => String(r?.name || "").trim())) return NextResponse.json({ message: "Enter at least one village name." }, { status: 400 });
    const r = await addVillages(blockId, rows);
    if (r.errors.length && !r.added.length) return NextResponse.json({ message: r.errors.join(" · "), ...r }, { status: 400 });
    await logAudit(session, { action: "block.villages_add", entityType: "locations", entityId: Number(blockId), details: { added: r.added, skipped: r.skipped } }).catch(() => {});
    const parts = [`${r.added.length} village${r.added.length === 1 ? "" : "s"} added`];
    if (r.skipped.length) parts.push(`${r.skipped.length} already listed (skipped)`);
    if (r.errors.length) parts.push(`not added: ${r.errors.join(", ")}`);
    return NextResponse.json({ message: `${parts.join(" · ")}.`, ...r, villages: await listVillages(blockId) }, { headers: NO_STORE });
  } catch (e) {
    console.error("block villages POST error:", e);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
