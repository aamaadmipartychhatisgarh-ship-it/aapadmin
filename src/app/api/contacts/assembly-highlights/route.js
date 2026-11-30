import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isOversight } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { query } from "@/lib/db";
import { ensurePollingVillages } from "@/lib/pollingVillages";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

// GET /api/contacts/assembly-highlights — the Contacts dashboard's three Vidhan Sabha cards, calculated LIVE from the
// Polling Station Master on every request (so an edit there shows here at once):
//   • Highest Total Voters  — top 3 Vidhan Sabhas by Total Voters;
//   • Highest Total Booths  — top 3 by Total Booths (the Vidhan Sabha's booth count, never individual booths);
//   • Highest Villages      — top 3 by the number of villages listed for them.
// Each entry: { assembly_id, name, value }. A Vidhan Sabha with no figure is left out (never shown as 0).
export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!(await pageAllowed(session, "contacts", session && isOversight(session)))) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }
    const hasTable = (await query("SHOW TABLES LIKE 'la_polling_data'")).length > 0;
    if (!hasTable) return NextResponse.json({ voters: [], booths: [], villages: [] }, { headers: NO_STORE });
    await ensurePollingVillages();
    const base = `FROM la_assemblies a JOIN locations ml ON ml.id = a.location_id AND ml.type = 'assembly'`;
    const top = (sql) => query(sql).then((rows) => rows.map((r) => ({ assembly_id: r.id, name: r.name, value: Number(r.v) })));
    const [voters, booths, villages] = await Promise.all([
      top(`SELECT a.id, ml.name, p.total_voters AS v ${base} JOIN la_polling_data p ON p.assembly_id = a.id
            WHERE p.total_voters IS NOT NULL AND p.total_voters > 0 ORDER BY p.total_voters DESC, ml.name ASC LIMIT 3`),
      top(`SELECT a.id, ml.name, p.total_booths AS v ${base} JOIN la_polling_data p ON p.assembly_id = a.id
            WHERE p.total_booths IS NOT NULL AND p.total_booths > 0 ORDER BY p.total_booths DESC, ml.name ASC LIMIT 3`),
      top(`SELECT a.id, ml.name, COUNT(v.id) AS v ${base} JOIN la_polling_villages v ON v.assembly_id = a.id
            GROUP BY a.id, ml.name ORDER BY v DESC, ml.name ASC LIMIT 3`),
    ]);
    return NextResponse.json({ voters, booths, villages }, { headers: NO_STORE });
  } catch (e) {
    console.error("[contacts] assembly-highlights:", e?.message || e);
    return NextResponse.json({ voters: [], booths: [], villages: [], error: true }, { headers: NO_STORE });
  }
}
