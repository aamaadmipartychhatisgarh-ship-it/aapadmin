import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isTopAdmin, isSuperAdmin, isCaller, canManageRegistration } from "@/lib/permissions";
export { canManageRegistration };
import { pageAllowed } from "@/lib/pageAccess";
import { query } from "@/lib/db";
import { ensureRegistrationSchema, resolveRegPeriod } from "@/lib/registrationSchema";

// Shared gate for every ADMIN-side Voter & Worker Registration route. The public
// form endpoints under /api/public/registration are deliberately NOT covered by
// this — they are the only unauthenticated surface of the module, and they can
// read/write nothing except through a valid worker link token.
//
// Baseline access is Super Admin + State Admin (the drive is run centrally); the
// page is registered in lib/pages.js, so a Super Admin can additionally GRANT it
// to any other user through Page Access and pageAllowed() admits them here.
export const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" };

// Options:
//   superAdminOnly — destructive actions (delete): Super Admin only.
//   manageOnly     — drive management (create/edit a drive, switch the public link
//                    on/off): central admins, or a non-caller user granted the page.
//                    Callers hold the module by role to REGISTER and review people
//                    and karyakartas, not to run the drive — enforced here, never
//                    only by hiding a button.
export async function requireRegistrationAccess({ superAdminOnly = false, manageOnly = false } = {}) {
  const session = await getServerSession(authOptions);
  if (!session) return { error: NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE }) };

  // Callers hold this module by role (they run the drive on the ground); central
  // admins hold it by role too, and any other user can be granted it via Page Access.
  const roleOk = isTopAdmin(session) || isCaller(session);
  let permitted = false;
  try {
    permitted = await pageAllowed(session, "voter_registration", roleOk);
  } catch (e) {
    // A Page-Access lookup failure must never deny a user who holds the page by role
    // — fall back to the baseline role check rather than locking everyone out.
    console.error("[registration] guard access check failed, falling back to role:", e?.message || e);
    permitted = roleOk;
  }
  if (!permitted) return { error: NextResponse.json({ message: "Forbidden" }, { status: 403, headers: NO_STORE }) };
  if (superAdminOnly && !isSuperAdmin(session)) {
    return { error: NextResponse.json({ message: "You do not have permission to do that." }, { status: 403, headers: NO_STORE }) };
  }
  if (manageOnly && !canManageRegistration(session)) {
    return { error: NextResponse.json({ message: "Only administrators can manage the registration drive." }, { status: 403, headers: NO_STORE }) };
  }

  // A CALLER's territory is their assigned Zone, read fresh from the users table (the login token can be
  // stale after an Admin assigns / moves / removes the Zone). Every route scopes through this session.
  if (isCaller(session)) {
    const [u] = await query("SELECT scope_zone_id, scope_assembly_id, home_district_id FROM users WHERE id = ?", [session.user.id]);
    session.user.scope_zone_id = u?.scope_zone_id ?? null;
    session.user.scope_assembly_id = u?.scope_assembly_id ?? null;
    session.user.home_district_id = u?.home_district_id ?? null;
  }

  await ensureRegistrationSchema();
  return { session };
}

// A Custom Date Range as inclusive IST calendar dates 'YYYY-MM-DD'. One date alone (From or To) means that single day
// (From = To). Each date must be a real calendar date; From after To is refused (error), never silently swapped.
export function regDateRange(fromRaw, toRaw) {
  const ok = (s) => {
    if (!s) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && s >= "2000-01-01" && s <= "2100-12-31" ? s : false;
  };
  let from = ok(fromRaw), to = ok(toRaw);
  if (from === false || to === false) return { from: null, to: null, error: "Enter a valid date (DD-MM-YYYY)." };
  if (from && !to) to = from;
  if (to && !from) from = to;
  if (from && to && from > to) return { from: null, to: null, error: "From Date cannot be later than To Date." };
  return { from, to, error: null };
}

// The filter set shared by the dashboard, ranking, list and export routes, so
// every view of the drive means the same thing by the same query string.
export function parseRegFilters(searchParams) {
  const num = (k) => { const v = searchParams.get(k); return v && /^\d+$/.test(v) ? Number(v) : null; };
  const str = (k) => (searchParams.get(k) || "").trim() || null;
  // Custom Date Range (period=custom&from&to) — the REGISTRATION submission date (reg_people.registered_at, IST).
  const custom = searchParams.get("period") === "custom" ? regDateRange(str("from"), str("to")) : { from: null, to: null };
  const { from, to } = searchParams.get("period") === "custom"
    ? custom
    : resolveRegPeriod(searchParams.get("period") || "", null, null);
  // Workers & Links Custom Date Range (created_from&created_to) — the date the WORKER (reg_workers row = their link /
  // login) was created. A separate pair, because on the Workers page the shared period above means "registrations counted".
  const created = regDateRange(str("created_from"), str("created_to"));
  return {
    from, to,
    createdFrom: created.from, createdTo: created.to,
    // Set when a supplied date is not a real calendar date or From is after To — routes answer 400 with it.
    dateError: custom.error || created.error || null,
    campaignId: num("campaign_id"),
    workerId: num("worker_id"),
    ward: str("ward"),
    personType: ["voter", "worker"].includes(searchParams.get("person_type")) ? searchParams.get("person_type") : null,
    // Which link a registration arrived through: a karyakarta's generated link,
    // or the general /join link with nobody credited.
    source: ["worker", "direct"].includes(searchParams.get("source")) ? searchParams.get("source") : null,
    status: ["active", "duplicate", "rejected"].includes(searchParams.get("status")) ? searchParams.get("status") : "active",
    search: str("search"),
    // Worker-wise Performance location filters (unique master-data ids).
    // (A lok_sabha_id parameter is ignored: Lok Sabha is no longer a political location.)
    zoneId: num("zone_id"),
    districtId: num("district_id"),
    assemblyId: num("assembly_id"),
    // Worker-wise Performance order by Worker Count: "desc" (default — most workers first) or "asc" (0 first, then 1, 2, 3…).
    workerSort: searchParams.get("wsort") === "asc" ? "asc" : "desc",
  };
}

