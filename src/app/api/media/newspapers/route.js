import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { canAccessMedia } from "@/lib/permissions";
import { query } from "@/lib/db";
import { ensurePressNotesSchema } from "@/lib/pressNotesSchema";

export async function POST(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !canAccessMedia(session)) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    await ensurePressNotesSchema();
    const d = await req.json();
    const name = String(d?.name ?? "").trim();
    if (!name) return NextResponse.json({ message: "Newspaper name is required." }, { status: 400 });

    // A newspaper is not tied to a political location any more (Lok Sabha was removed as a location): any lok_sabha_id /
    // lok_sabha_all in the body is ignored and never written. The stored lok_sabha_* values of older rows stay untouched.
    // Prevent a duplicate newspaper (same name).
    const [dup] = await query("SELECT id FROM newspapers WHERE name = ? LIMIT 1", [name]);
    if (dup) return NextResponse.json({ message: `“${name}” already exists in the newspaper master.` }, { status: 409 });

    let res;
    try {
      res = await query(
        `INSERT INTO newspapers (name, circulation, contact_email, contact_phone, sort_order)
         VALUES (?, ?, ?, ?, ?)`,
        [name, d.circulation || null, d.contact_email || null, d.contact_phone || null, Number(d.sort_order) || 0]
      );
    } catch (e) {
      if (e && (e.code === "ER_DUP_ENTRY" || e.errno === 1062)) {
        return NextResponse.json({ message: `“${name}” already exists in the newspaper master.` }, { status: 409 });
      }
      throw e;
    }
    return NextResponse.json({ id: res.insertId }, { status: 201 });
  } catch (err) {
    console.error("newspapers POST error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
