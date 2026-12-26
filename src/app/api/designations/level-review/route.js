import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { query } from "@/lib/db";
import { designationLevelReview, ensureDesignationLevelMap } from "@/lib/designationLevels";

export const dynamic = "force-dynamic";

// GET /api/designations/level-review — READ-ONLY review of the one-time designation → level mapping
// (app_migrations 'designation_level_map_v1', lib/designationLevels):
//   mapped   — every designation the mapping gave a level (by its name), with the old / new level and the reason;
//   unmapped — designations that still have no (valid) level because their name does not decide it (e.g. "Coordinator").
// Admins / Master Data users only. Nothing is changed by this call except running the (already scheduled) one-time
// mapping if it has not run yet in this process.
export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!(await pageAllowed(session, "master_data", session && isAdmin(session)))) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    await ensureDesignationLevelMap(query);
    const review = await designationLevelReview(query);
    return NextResponse.json(review, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("designation level review error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
