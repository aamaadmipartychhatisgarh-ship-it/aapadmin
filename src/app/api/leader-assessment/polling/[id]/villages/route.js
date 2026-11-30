import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { guard, noStore } from "@/lib/leaderAssessmentGuard";
import { addVillages, villagesByAssembly } from "@/lib/pollingVillages";
import { logMasterDataChange } from "@/lib/audit";

export const dynamic = "force-dynamic";

// id = the Vidhan Sabha (la_assemblies.id) of the Polling Station Master row.
async function assemblyName(id) {
  const [a] = await query(
    "SELECT a.id, ml.name FROM la_assemblies a JOIN locations ml ON ml.id = a.location_id AND ml.type = 'assembly' WHERE a.id = ?", [id]);
  return a || null;
}

// GET — this Vidhan Sabha's villages.
export async function GET(_req, { params }) {
  const { error } = await guard({ allowPageKeys: ["polling_master"] });
  if (error) return error;
  const { id } = await params;
  if (!/^\d+$/.test(String(id))) return NextResponse.json({ message: "Invalid Vidhan Sabha." }, { status: 400 });
  if (!(await assemblyName(id))) return NextResponse.json({ message: "Vidhan Sabha not found." }, { status: 404 });
  const m = await villagesByAssembly([Number(id)]);
  return NextResponse.json({ villages: m.get(Number(id)) || [] }, { headers: noStore });
}

// POST { villages: "Village A, Village B\nVillage C" } — add one or MANY villages at once (one per line or comma-separated).
// A village already listed for this Vidhan Sabha is skipped, never duplicated.
export async function POST(req, { params }) {
  const { session, error } = await guard({ allowPageKeys: ["polling_master"] });
  if (error) return error;
  try {
    const { id } = await params;
    if (!/^\d+$/.test(String(id))) return NextResponse.json({ message: "Invalid Vidhan Sabha." }, { status: 400 });
    const asm = await assemblyName(id);
    if (!asm) return NextResponse.json({ message: "Vidhan Sabha not found." }, { status: 404 });
    const body = await req.json().catch(() => ({}));
    const text = Array.isArray(body.villages) ? body.villages.join("\n") : String(body.villages ?? "");
    if (!text.trim()) return NextResponse.json({ message: "Enter at least one village name." }, { status: 400 });
    const r = await addVillages(Number(id), text);
    if (r.added.length) {
      await logMasterDataChange(session, { req, master: "polling_master", action: "village_add", recordId: Number(id), recordName: asm.name, after: { villages: r.added } }).catch(() => {});
    }
    const m = await villagesByAssembly([Number(id)]);
    const msg = `${r.added.length} village${r.added.length === 1 ? "" : "s"} added${r.skipped.length ? ` · ${r.skipped.length} already listed (skipped)` : ""}.`;
    return NextResponse.json({ message: msg, added: r.added, skipped: r.skipped, villages: m.get(Number(id)) || [] }, { headers: noStore });
  } catch (e) {
    console.error("[LA] polling villages POST:", e);
    return NextResponse.json({ message: "Could not add the villages." }, { status: 500 });
  }
}
