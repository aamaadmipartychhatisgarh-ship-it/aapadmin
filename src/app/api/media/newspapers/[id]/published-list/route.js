import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { canAccessMedia } from "@/lib/permissions";
import { query } from "@/lib/db";
import { ensurePressNotesSchema } from "@/lib/pressNotesSchema";

export const dynamic = "force-dynamic";

// GET /api/media/newspapers/[id]/published-list — the complete published records
// for ONE newspaper, loaded by newspaper ID (never by name). Returns the
// newspaper (with its total published) and every press_note keyed to it. (Lok Sabha is no longer a
// political location: it is neither returned nor filterable here.)
export async function GET(_req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !canAccessMedia(session)) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    await ensurePressNotesSchema();
    const { id } = await params;
    if (!/^\d+$/.test(String(id))) return NextResponse.json({ message: "Invalid newspaper id." }, { status: 400 });

    const [np] = await query(
      `SELECT np.id, np.name FROM newspapers np WHERE np.id = ?`,
      [id]
    );
    if (!np) return NextResponse.json({ message: "Newspaper not found." }, { status: 404 });

    const records = await query(
      `SELECT pn.id, pn.title, pn.summary, pn.kind, pn.sentiment, pn.coverage_date, pn.file_url,
              pn.newspaper_id, np.name AS newspaper_name
         FROM press_notes pn
         JOIN newspapers np ON np.id = pn.newspaper_id
        WHERE pn.newspaper_id = ?
        ORDER BY pn.coverage_date DESC, pn.id DESC`,
      [id]
    );

    return NextResponse.json({
      newspaper: {
        id: np.id,
        name: np.name,
        total_published: records.length,
      },
      records,
    });
  } catch (err) {
    console.error("published-list GET error:", err);
    return NextResponse.json({ message: "Failed to load the published list." }, { status: 500 });
  }
}
