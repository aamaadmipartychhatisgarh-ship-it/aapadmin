import { NextResponse } from "next/server";
import { requireRegistrationAccess, NO_STORE, parseRegFilters } from "@/lib/registrationGuard";
import { defaultPeopleSort, getPeoplePage } from "@/lib/registrationStats";
import { peopleScopeCond } from "@/lib/registrationScope";
import { runAutoConvertBackfill } from "@/lib/registrationConvert";

// The full registration list — "complete details of which worker added which
// person". Every row carries its collecting worker's name and User ID, so
// attribution reads straight off the table with no second look-up.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req) {
  try {
    const { session, error } = await requireRegistrationAccess();
    if (error) return error;
    // One-time backfill of automatic Contact conversion (Rank above 3) for workers registered before it existed — runs once,
    // resumable; waited for briefly so the list already shows the result, never longer than a few seconds.
    await Promise.race([runAutoConvertBackfill(), new Promise((r) => setTimeout(r, 8000))]);
    const { searchParams } = new URL(req.url);
    const filters = parseRegFilters(searchParams);
    if (filters.dateError) return NextResponse.json({ message: filters.dateError }, { status: 400, headers: NO_STORE });
    const data = await getPeoplePage({
      ...filters,
      // A Worker list defaults to marks (highest first); otherwise newest first.
      sort: searchParams.get("sort") || defaultPeopleSort(filters.personType),
      page: parseInt(searchParams.get("page") || "1", 10) || 1,
      pageSize: parseInt(searchParams.get("pageSize") || "25", 10) || 25,
      // Zone-wise access control: a caller only sees records in their territory.
      scope: peopleScopeCond(session),
    });
    return NextResponse.json(data, { headers: NO_STORE });
  } catch (e) {
    console.error("[registration] people GET error:", e);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
