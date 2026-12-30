import { setBlockPopulated, populatedBlockCount } from "@/lib/blockVillages";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { query } from "@/lib/db";
import { blockBelongsToAssembly, isAssembly, normalizeBlockName, ensureBlockColumns, locationUsage } from "@/lib/politicalLocation";
import { logAudit } from "@/lib/audit";
import { canManageBlocks } from "@/lib/blockAccess";
import { parsePopulation, setBlockPopulation } from "@/lib/blockVillages";

// PATCH /api/assemblies/{id}/blocks/{blockId} — edit a Block (rename, Hindi name,
// status) or MOVE it to another assembly. The block must currently belong to {id}
// (validated), and a move re-parents it to a real assembly (§7/§12). A duplicate
// name within the destination assembly is rejected (§14).
export const dynamic = "force-dynamic";

export async function PATCH(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    const { id, blockId } = await params;
    if (!(await canManageBlocks(session, "edit", id))) return NextResponse.json({ message: "You do not have permission to edit Blocks." }, { status: 403 });
    await ensureBlockColumns();
    if (!(await blockBelongsToAssembly(blockId, id))) {
      return NextResponse.json({ message: "That Block does not belong to this Assembly." }, { status: 404 });
    }
    const d = await req.json().catch(() => ({}));
    // Supervisors / callers may only RENAME (Edit Block in the contact form); moving a Block, its status
    // and population stay with Admin / Master Data.
    if (!(await canManageBlocks(session, "remove", id)) && Object.keys(d || {}).some((k) => !["name", "name_hi"].includes(k))) {
      return NextResponse.json({ message: "You may only rename this Block." }, { status: 403 });
    }
    const sets = [], vals = [];
    let destAssembly = Number(id);
    if (d.assembly_id !== undefined && Number(d.assembly_id) !== Number(id)) {
      const dest = Number(d.assembly_id);
      if (!(await isAssembly(dest))) return NextResponse.json({ message: "Invalid destination Assembly." }, { status: 400 });
      destAssembly = dest;
      sets.push("parent_id = ?"); vals.push(dest);
    }
    if (d.name !== undefined) {
      const name = String(d.name || "").replace(/\s+/g, " ").trim();
      if (!name) return NextResponse.json({ message: "Block name is required." }, { status: 400 });
      const siblings = await query(`SELECT id, name FROM locations WHERE type = 'ward' AND parent_id = ? AND id <> ?`, [destAssembly, Number(blockId)]);
      if (siblings.some((r) => normalizeBlockName(r.name) === normalizeBlockName(name))) {
        return NextResponse.json({ message: `"${name}" already exists as a Block in that Assembly.` }, { status: 409 });
      }
      sets.push("name = ?"); vals.push(name.slice(0, 190));
    }
    if (d.name_hi !== undefined) { sets.push("name_hi = ?"); vals.push(String(d.name_hi || "").replace(/\s+/g, " ").trim().slice(0, 190) || null); }
    if (d.status !== undefined) { sets.push("status = ?"); vals.push(d.status === "inactive" ? "inactive" : "active"); }
    // ★ Populated (stored in block_population): a starred Block is a Populated Block.
    if (d.populated !== undefined) {
      const on = await setBlockPopulated(blockId, d.populated === true || d.populated === 1 || d.populated === "1", session.user.id);
      logAudit(session, { action: on ? "block.populated_on" : "block.populated_off", entityType: "location", entityId: String(blockId), details: { assembly_id: Number(id) } });
      if (!sets.length && d.population === undefined) return NextResponse.json({ ok: true, populated: !!on, populated_blocks: await populatedBlockCount(id) });
    }
    // Population (stored in block_population, not in locations).
    if (d.population !== undefined) {
      const pop = parsePopulation(d.population);
      if (pop.error) return NextResponse.json({ message: pop.error }, { status: 400 });
      await setBlockPopulation(blockId, pop.value, session.user.id);
      if (!sets.length) return NextResponse.json({ ok: true, population: pop.value });
    }
    if (!sets.length) return NextResponse.json({ message: "Nothing to update." }, { status: 400 });
    vals.push(Number(blockId));
    const [before] = await query("SELECT name, name_hi, parent_id, status FROM locations WHERE id = ?", [Number(blockId)]);
    await query(`UPDATE locations SET ${sets.join(", ")} WHERE id = ? AND type = 'ward'`, vals);
    // Contacts reference the Block by id, so a rename shows everywhere at once and no assignment changes.
    logAudit(session, { action: "block.edit", entityType: "location", entityId: String(blockId), details: { before, changes: d } });
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("block PATCH error:", e);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}

// DELETE /api/assemblies/{id}/blocks/{blockId} — remove a Block (must belong to {id}).
export async function DELETE(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    const { id, blockId } = await params;
    if (!(await canManageBlocks(session, "remove", id))) return NextResponse.json({ message: "You do not have permission to remove Blocks." }, { status: 403 });
    if (!(await blockBelongsToAssembly(blockId, id))) {
      return NextResponse.json({ message: "That Block does not belong to this Assembly." }, { status: 404 });
    }
    // NEVER a hard delete: contacts.ward_id is ON DELETE SET NULL, so deleting the row erased the Block from every
    // contact saved with it. Removing = hidden from every Block dropdown; existing contacts keep their Block.
    await ensureBlockColumns();
    const [b] = await query("SELECT name, COALESCE(status,'active') AS status FROM locations WHERE id = ? AND type = 'ward'", [Number(blockId)]);
    await query(`UPDATE locations SET status = 'removed' WHERE id = ? AND type = 'ward'`, [Number(blockId)]);
    const used = await locationUsage(blockId);
    logAudit(session, { action: "block.remove", entityType: "location", entityId: String(blockId), details: { assembly_id: Number(id), name: b?.name || null, previous_status: b?.status || null, records_keep_block: used } });
    return NextResponse.json({ ok: true, removed: true, records_keep_block: used });
  } catch (e) {
    console.error("block DELETE error:", e);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
