import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { canAccessMedia } from "@/lib/permissions";
import { query } from "@/lib/db";
import { ensureNewsChannelsSeed } from "@/lib/newsChannelsSeed";

export async function POST(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !canAccessMedia(session)) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    await ensureNewsChannelsSeed();
    const d = await req.json();
    const name = String(d?.name ?? "").trim();
    if (!name) return NextResponse.json({ message: "Channel name is required." }, { status: 400 });

    // A channel is not tied to a political location any more (Lok Sabha was removed): any lok_sabha_id in the body is ignored.

    // Avoid accidental duplicate channels (same name).
    const [dup] = await query("SELECT id FROM news_channels WHERE name = ? LIMIT 1", [name]);
    if (dup) return NextResponse.json({ message: `“${name}” already exists in the channel list.` }, { status: 409 });

    let res;
    try {
      res = await query(
        `INSERT INTO news_channels (name, tone, sort_order) VALUES (?, ?, ?)`,
        [name, "unknown", Number(d.sort_order) || 0]
      );
    } catch (e) {
      if (e && (e.code === "ER_DUP_ENTRY" || e.errno === 1062)) {
        return NextResponse.json({ message: `“${name}” already exists in the channel list.` }, { status: 409 });
      }
      throw e;
    }
    return NextResponse.json({ id: res.insertId }, { status: 201 });
  } catch (err) {
    console.error("channels POST error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
