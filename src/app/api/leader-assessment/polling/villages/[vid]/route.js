import { NextResponse } from "next/server";
import { laDeny, laInZone, laKeep, laSql } from "@/lib/laZone";
import { guard, noStore } from "@/lib/leaderAssessmentGuard";
import { renameVillage, deleteVillage, villagesByAssembly } from "@/lib/pollingVillages";
import { logMasterDataChange } from "@/lib/audit";

export const dynamic = "force-dynamic";

// PUT { name } — rename one village (still unique within its Vidhan Sabha).
export async function PUT(req, { params }) {
  const { session, error, zone } = await guard({ allowPageKeys: ["polling_master"] });
  if (error) return error;
  const { vid } = await params;
  { const deny = await laDeny(zone, "village", vid); if (deny) return deny; }   // Zone callers: own Zone only
  if (!/^\d+$/.test(String(vid))) return NextResponse.json({ message: "Invalid village." }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  const r = await renameVillage(Number(vid), body.name);
  if (r.error) return NextResponse.json({ message: r.error }, { status: r.status || 400 });
  await logMasterDataChange(session, { req, master: "polling_master", action: "village_rename", recordId: r.assembly_id, after: { village_id: Number(vid), name: body.name } }).catch(() => {});
  const m = await villagesByAssembly([r.assembly_id]);
  return NextResponse.json({ ok: true, villages: m.get(r.assembly_id) || [] }, { headers: noStore });
}

// DELETE — remove one village.
export async function DELETE(req, { params }) {
  const { session, error, zone } = await guard({ allowPageKeys: ["polling_master"] });
  if (error) return error;
  const { vid } = await params;
  { const deny = await laDeny(zone, "village", vid); if (deny) return deny; }   // Zone callers: own Zone only
  if (!/^\d+$/.test(String(vid))) return NextResponse.json({ message: "Invalid village." }, { status: 400 });
  const r = await deleteVillage(Number(vid));
  if (r.error) return NextResponse.json({ message: r.error }, { status: r.status || 400 });
  await logMasterDataChange(session, { req, master: "polling_master", action: "village_delete", recordId: r.assembly_id, before: { village_id: Number(vid), name: r.name } }).catch(() => {});
  const m = await villagesByAssembly([r.assembly_id]);
  return NextResponse.json({ ok: true, villages: m.get(r.assembly_id) || [] }, { headers: noStore });
}
