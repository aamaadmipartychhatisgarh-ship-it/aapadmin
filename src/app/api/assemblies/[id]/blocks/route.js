import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { query } from "@/lib/db";
import { blocksForAssembly, isAssembly, normalizeBlockName } from "@/lib/politicalLocation";
import { blockStats, parsePopulation, setBlockPopulation, getAssemblyVillageCount } from "@/lib/blockVillages";
import { canManageBlocks, blockPermissions } from "@/lib/blockAccess";
import { logAudit } from "@/lib/audit";

// GET /api/assemblies/{id}/blocks — the Assembly → Block dependent dropdown (§11).
// Returns ONLY the Blocks mapped to this assembly (by the stored parent_id), so
// callers never fetch all blocks and filter on the client. Any signed-in user may
// read (dropdowns are used across forms/filters).
export const dynamic = "force-dynamic";

export async function GET(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    const { id } = await params;
    const blocks = await blocksForAssembly(id);
    // Each Block's Population and its villages (count + total village population) — Master Data → Assembly-wise Blocks.
    const stats = await blockStats(blocks.map((b) => b.id)).catch(() => new Map());
    // What this user may do with this assembly's Blocks (drives the Add / Edit / Remove options in every Block dropdown).
    const permissions = await blockPermissions(session, id).catch(() => ({ add: false, edit: false, remove: false }));
    const totalVillages = await getAssemblyVillageCount(id).catch(() => null);
    return NextResponse.json({ assembly_id: Number(id), total_villages: totalVillages, blocks: blocks.map((b) => ({ ...b, ...(stats.get(Number(b.id)) || {}) })), permissions });
  } catch (e) {
    console.error("assembly blocks GET error:", e);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}

// POST /api/assemblies/{id}/blocks — add a Block to THIS assembly (admin). Assembly
// is mandatory and validated (§6/§12); a duplicate block name within the same
// assembly is rejected (normalised compare, §14), while the same name under a
// DIFFERENT assembly is allowed (§15). Returns the created block.
export async function POST(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    const { id } = await params;
    const assemblyId = Number(id);
    if (!(await canManageBlocks(session, "add", assemblyId))) return NextResponse.json({ message: "You do not have permission to add Blocks." }, { status: 403 });
    if (!(await isAssembly(assemblyId))) {
      return NextResponse.json({ message: "Select a valid Assembly first." }, { status: 400 });
    }
    const d = await req.json().catch(() => ({}));
    const name = String(d?.name || "").replace(/\s+/g, " ").trim();
    const nameHi = String(d?.name_hi || "").replace(/\s+/g, " ").trim() || null;
    if (!name) return NextResponse.json({ message: "Block name is required." }, { status: 400 });
    const pop = parsePopulation(d?.population);
    if (pop.error) return NextResponse.json({ message: pop.error }, { status: 400 });

    const existing = await query(`SELECT id, name, COALESCE(status,'active') AS status FROM locations WHERE type = 'ward' AND parent_id = ?`, [assemblyId]);
    const same = existing.find((r) => normalizeBlockName(r.name) === normalizeBlockName(name));
    if (same && same.status === "removed") {
      // Adding back a Block that was removed restores the SAME Block (its contacts are reconnected automatically).
      await query("UPDATE locations SET status = 'active' WHERE id = ?", [same.id]);
      logAudit(session, { action: "block.restore", entityType: "location", entityId: String(same.id), details: { assembly_id: assemblyId, name } });
      return NextResponse.json({ id: same.id, name_en: same.name, status: "active", restored: true }, { status: 201 });
    }
    if (same) {
      return NextResponse.json({ message: `"${name}" already exists as a Block in this Assembly.`, id: same.id }, { status: 409 });
    }
    const res = await query(
      `INSERT INTO locations (type, name, name_hi, parent_id, status) VALUES ('ward', ?, ?, ?, 'active')`,
      [name.slice(0, 190), nameHi ? nameHi.slice(0, 190) : null, assemblyId]
    );
    if (pop.value != null) await setBlockPopulation(res.insertId, pop.value, session.user.id);
    logAudit(session, { action: "block.add", entityType: "location", entityId: String(res.insertId), details: { assembly_id: assemblyId, name } });
    return NextResponse.json({ id: res.insertId, name_en: name, name_hi: nameHi, status: "active", population: pop.value }, { status: 201 });
  } catch (e) {
    console.error("assembly blocks POST error:", e);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
