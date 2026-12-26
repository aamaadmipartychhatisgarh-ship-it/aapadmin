import { NextResponse as Response } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions, isSupervisor } from "@/lib/auth";
import { query } from "@/lib/db";
import { callsUnion, CALL_TYPE_SPLIT } from "@/lib/allCalls";
import { liveSql, districtZoneSql } from "@/lib/politicalHierarchy";

// Political levels: Zone → District → Assembly → Block (Lok Sabha is no longer a political location).
const LEVEL_COLUMN = {
  zone: "zone_id",
  district: "district_id",
  assembly: "assembly_id",
  ward: "ward_id",
  booth: "booth_id",
};

export async function GET(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isSupervisor(session)) {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const level = searchParams.get("level") || "district";
    const col = LEVEL_COLUMN[level];
    if (!col) {
      return Response.json({ message: "Invalid level" }, { status: 400 });
    }

    const src = await callsUnion(); // Regular + Unfiltered Calls
    const rows = await query(
      `SELECT
         l.id AS area_id,
         l.name AS area_name,
         ${level === "district" ? `(SELECT z.name FROM locations z WHERE z.id = ${districtZoneSql("l.id")})` : "NULL"} AS zone_name,
         COUNT(c.id) AS total_calls,
         ${CALL_TYPE_SPLIT},
         SUM(CASE WHEN cs.name = 'Phone Picked' THEN 1 ELSE 0 END) AS connected,
         SUM(CASE WHEN c.sentiment IN ('positive','supporter') THEN 1 ELSE 0 END) AS positive,
         SUM(CASE WHEN c.sentiment IN ('negative','opponent') THEN 1 ELSE 0 END) AS negative,
         SUM(CASE WHEN c.sentiment = 'neutral' THEN 1 ELSE 0 END) AS neutral,
         MAX(CASE WHEN ${liveSql("l")} THEN 1 ELSE 0 END) AS is_live
       FROM locations l
       LEFT JOIN ${src.sql} c ON c.${col} = l.id
       LEFT JOIN call_statuses cs ON cs.id = c.status_id
       WHERE l.type = ?
       GROUP BY l.id, l.name
       HAVING is_live = 1 OR total_calls > 0
       ORDER BY total_calls DESC`,
      [...src.params, level]
    );

    return Response.json({ level, areas: rows });
  } catch (err) {
    console.error("supervisor/areas error:", err);
    return Response.json({ message: "Internal server error" }, { status: 500 });
  }
}
