import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { laDeny, laInZone, laKeep, laSql } from "@/lib/laZone";
import { guard, noStore } from "@/lib/leaderAssessmentGuard";
import { villagesByAssembly } from "@/lib/pollingVillages";

export const dynamic = "force-dynamic";

// id = the Vidhan Sabha (la_assemblies.id) of the Polling Station Master row.
async function assemblyName(id) {
  const [a] = await query(
    "SELECT a.id, ml.name FROM la_assemblies a JOIN locations ml ON ml.id = a.location_id AND ml.type = 'assembly' WHERE a.id = ?", [id]);
  return a || null;
}

// GET — this Vidhan Sabha's villages.
export async function GET(_req, { params }) {
  const { error, zone } = await guard({ allowPageKeys: ["polling_master"] });
  if (error) return error;
  const { id } = await params;
  { const deny = await laDeny(zone, "assembly", id); if (deny) return deny; }   // Zone callers: own Zone only
  if (!/^\d+$/.test(String(id))) return NextResponse.json({ message: "Invalid Vidhan Sabha." }, { status: 400 });
  if (!(await assemblyName(id))) return NextResponse.json({ message: "Vidhan Sabha not found." }, { status: 404 });
  const m = await villagesByAssembly([Number(id)]);
  return NextResponse.json({ villages: m.get(Number(id)) || [] }, { headers: noStore });
}

// POST — removed: villages can no longer be added from the Polling Station Master (410 Gone). Existing villages stay stored.
export async function POST() {
  // The "Add Villages" option was removed from the Polling Station Master (by request): adding villages is no longer possible.
  return NextResponse.json({ message: "Adding villages to the Polling Station Master has been removed." }, { status: 410 });
}
