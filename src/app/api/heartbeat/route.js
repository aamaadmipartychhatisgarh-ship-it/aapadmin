import { NextResponse as Response } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { query } from "@/lib/db";
import { ensurePerformanceIndexes } from "@/lib/perfIndexes";

export async function POST() {
  try {
    const session = await getServerSession(authOptions);
    if (!session) {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }
    await query("UPDATE users SET last_seen_at = NOW() WHERE id = ?", [session.user.id]);
    // One-time (per server process), in the background: add the missing performance indexes (lib/perfIndexes). Not awaited.
    ensurePerformanceIndexes();
    return Response.json({ ok: true });
  } catch (err) {
    console.error("heartbeat error:", err);
    return Response.json({ message: "Internal server error" }, { status: 500 });
  }
}
