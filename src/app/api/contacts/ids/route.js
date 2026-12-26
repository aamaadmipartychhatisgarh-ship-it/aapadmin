import { parseIdList } from "@/lib/idList";
import { NextResponse } from "next/server";
import { callerZoneAccess, zoneContactClause } from "@/lib/callerZoneScope";
import { postContactSql } from "@/lib/contactManagedBy";
import { busFilterSql } from "@/lib/contactBus";
import { mediaFilterSql } from "@/lib/contactMediaFilter";
import { designationWingSearchOr } from "@/lib/contactDesignations";
import { rfaStatusFilterClause } from "@/lib/rfa";
import { sourceFilterClause, sourceSearchOr } from "@/lib/contactSource";
import { getServerSession } from "next-auth/next";
import { authOptions, isSupervisor } from "@/lib/auth";
import { scopeFilterSync, normalizeRole, ROLES } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { query } from "@/lib/db";
import { addedDateClause } from "@/lib/contactDateFilter";
import { buildContactPersonFilter } from "@/lib/contactFilter";
import { ensureContactWingsSchema } from "@/lib/contactWings";
import { statusWhere } from "@/lib/contactStatus";
import { notWrongNumberClause, notNotInterestedClause, notPendingClause } from "@/lib/contactExtras";
import { repeatOffExclusion } from "@/lib/repeatOff";

// GET /api/contacts/ids?<same filters as GET /api/contacts> — every matching
// contact id, uncapped (no pagination limit). Powers the Contacts page's
// "Select all N matching filters" bulk-selection action: fetching a full id
// list this way (a few bytes per row) is far cheaper than the alternative of
// raising the main list endpoint's page-size cap to return every full row.
// Same WHERE-building as GET /api/contacts — kept in lockstep intentionally
// so "N selected" always matches what the filtered list actually shows.
function idList(raw) {
  if (!raw) return [];
  return [...new Set(String(raw).split(",").map((s) => parseInt(s, 10)).filter((n) => Number.isInteger(n) && n > 0))];
}

export async function GET(req) {
  try {
    const session = await getServerSession(authOptions);
    // Part of the Contacts page (Select-all for bulk Call Assignment) — oversight
    // OR a "contacts" Page-Access grant, consistent with /api/contacts.
    // …and a Permanent Caller on Zone Contacts ("select all matching" for Assign to me / Remove Assignment), confined to
    // their current Zone exactly like the Zone Contacts list.
    const canManage = await pageAllowed(session, "contacts", session && isSupervisor(session));
    const callerZone = canManage ? null : await callerZoneAccess(session);
    // Any Caller may select-all THEIR OWN assignments (Remove Assignment) — no Zone or Wing needed for that.
    const selfOnly = !canManage && !!session?.user?.id && normalizeRole(session.user.role) === ROLES.CALLER
      && String(new URL(req.url).searchParams.get("assigned_to") || "").trim() === String(session.user.id);
    if (!canManage && !callerZone && !selfOnly) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const status = searchParams.get("status");
    const duplicates = searchParams.get("duplicates");
    const wrong = searchParams.get("wrong");
    const zone_id = searchParams.get("zone_id");
    const state_id = Number(searchParams.get("state_id")) || null;
    const district_id = searchParams.get("district_id");
    const assembly_ids = idList(searchParams.get("assembly_ids") || searchParams.get("assembly_id"));
    const designation_ids = idList(searchParams.get("designation_ids") || searchParams.get("designation_id"));
    const wings = (searchParams.get("wings") || "").split(",").map((w) => w.trim()).filter(Boolean);
    const assigned_to = searchParams.get("assigned_to");
    const search = searchParams.get("search");

    if (wings.length) await ensureContactWingsSchema();
    let where = " WHERE 1=1";
    const params = [];
    const statusCond = statusWhere(status);
    if (statusCond) where += ` AND ${statusCond}`;
    if (wrong !== "1") where += await notWrongNumberClause("c");
    where += await notPendingClause("c"); // never select a not-yet-approved caller submission
    if (wrong !== "1") where += await notNotInterestedClause("c");
    if (wrong !== "1") where += await repeatOffExclusion("c");
    const person = buildContactPersonFilter({ state_id, zone_id, district_id, assembly_ids, designation_ids, wings });
    where += person.where;
    params.push(...person.params);
    // Caller filter: one id or a comma list = ANY of the selected callers (alternatives); ids are validated, and the
    // rows stay inside the user's own scope because every other condition / scope above still applies.
    { const ac = parseIdList(assigned_to); if (ac.invalid) return NextResponse.json({ message: "Invalid caller selection." }, { status: 400 }); if (ac.ids.length) { where += ` AND c.assigned_to_user_id IN (${ac.ids.map(() => "?").join(",")})`; params.push(...ac.ids); } }
    // Source filter (?source=unfiltered_calls): contacts that came from / were updated from Unfiltered Calls.
    { const sf = await sourceFilterClause(searchParams.get("source"), "c"); where += sf.where; params.push(...sf.params); }
    { const rf = await rfaStatusFilterClause(searchParams.get("rfa_status"), "c"); if (rf.error) return Response.json({ message: rf.error }, { status: 400 }); where += rf.where; params.push(...rf.params); }
    if (search) {
      // Name / phone / source, or a Designation the contact holds / the Wing it holds it under (Main, SC, Youth …).
      const dws = designationWingSearchOr(search, "c");
      where += ` AND (c.person_name LIKE ? OR c.phone_number LIKE ?${await sourceSearchOr(search, "c")}${dws.sql})`;
      params.push(`%${search}%`, `%${search}%`, ...dws.params);
    }
    // Added-date filter (contacts.created_at; single date or range, IST calendar days).
    const addedDate = await addedDateClause(searchParams, "c");
    if (addedDate.error) return NextResponse.json({ message: addedDate.error }, { status: 400 });
    where += addedDate.sql; params.push(...addedDate.params);
    // Photo / Address checkboxes — the SAME rule as the list (/api/contacts), so "select all matching" = the list.
    where += await mediaFilterSql({ hasAddress: searchParams.get("has_address"), hasPhoto: searchParams.get("has_photo") }, "c");
    where += await busFilterSql(searchParams.get("has_bus"), "c");
    if (duplicates === "1") {
      where += ` AND RIGHT(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(c.phone_number, ' ', ''), '-', ''), '+', ''), '(', ''), ')', ''), '.', ''), 10) IN (
        SELECT p FROM (
          SELECT RIGHT(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(phone_number, ' ', ''), '-', ''), '+', ''), '(', ''), ')', ''), '.', ''), 10) AS p
            FROM contacts GROUP BY p HAVING COUNT(*) > 1
        ) dup_phones
      )`;
    }
    if (wrong === "1") {
      where += ` AND (
        SELECT csx.name FROM calls cx
          JOIN call_statuses csx ON csx.id = cx.status_id
         WHERE cx.contact_id = c.id
         ORDER BY cx.called_at DESC, cx.id DESC LIMIT 1
      ) = 'Wrong Number'
      AND (
        SELECT cx.phone_number FROM calls cx
         WHERE cx.contact_id = c.id
         ORDER BY cx.called_at DESC, cx.id DESC LIMIT 1
      ) = c.phone_number`;
    }
    // A caller selecting THEIR OWN assignments ("Select all assigned to me") gets every contact assigned to them — also ones
    // outside their current Zone list — so all of them can be removed at once. Any other caller selection stays in the Zone.
    const ownOnly = selfOnly;
    const scope = ownOnly ? { where: "", params: [] } : callerZone ? zoneContactClause((callerZone.zoneIds?.length ? callerZone.zoneIds : callerZone.zoneId), "c", callerZone.userId) : scopeFilterSync(session.user, "c");
    where += " " + scope.where;
    params.push(...scope.params);
    // post_only=1: only contacts managed by the Zone's Permanent Caller (designation other than Member).
    if (searchParams.get("post_only") === "1") where += ` AND ${postContactSql("c")}`;
    // unassigned=1: only contacts nobody holds — independent of the Worker Status (Done / Pending / any), unlike status=pool.
    if (searchParams.get("unassigned") === "1") where += " AND c.assigned_to_user_id IS NULL";

    const workerJoin = "LEFT JOIN workers w ON w.id = c.worker_id";
    const rows = await query(`SELECT c.id FROM contacts c ${workerJoin} ${where}`, params);
    return NextResponse.json({ ids: rows.map((r) => r.id) });
  } catch (err) {
    console.error("contacts ids GET error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
