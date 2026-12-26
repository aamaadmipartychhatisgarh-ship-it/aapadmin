import { activeDesignationSql } from "@/lib/designationRetired";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions, isSupervisor } from "@/lib/auth";
import { scopeFilterSync } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { query } from "@/lib/db";
import { notWrongNumberClause, notNotInterestedClause, notPendingClause } from "@/lib/contactExtras";
import { ensureContactDesignationsSchema, DESIGNATION_NAMES_SQL } from "@/lib/contactDesignations";
import { ensureDesignationLevelColumn, ensureDesignationLevelMap } from "@/lib/designationLevels";
import { zoneNameSql, effectiveZoneSql } from "@/lib/assignmentRules";
import { districtLokSabhaSql, liveSql } from "@/lib/politicalHierarchy";
import { ensureLocationSortOrder, locationOrderSql } from "@/lib/locationOrder";

export const dynamic = "force-dynamic";

// PROMPT 6 — designation-wise people grouped by a chosen geographic level, from
// the LIVE contacts + designation-master data (no hardcoding). Params:
//   level        = state | zone | district | assembly | block | member   (lok_sabha → 400, retired)
// member = designations of level 'member'; a Member's location is its Block, so the groups are Blocks.
// `level` is the DESIGNATION (party organisation) level of designations.level. Lok Sabha stays here as a party level
// (Lok Sabha President / Prabhari …) even though it is no longer a political location: its groups are the former Lok
// Sabha areas (legacy location rows), and a contact's Lok Sabha is its stored one, else its District's former one.
//   designation_id (optional) → only people who hold that designation
// Returns groups: [{ name, count, people:[{ id, person_name, phone_number,
// address, designations, photo_url }] }] plus totals.
const LEVEL_EXPR = {
  state: "'State'",
  zone: zoneNameSql("c"),
  lok_sabha: "lok_sabha", // party level only — grouped by LEVEL_ID_EXPR; names come from the location master
  district: "ld.name",
  assembly: "la.name",
  block: "lw.name",
  member: "lw.name",
};
// Each contact's location ID at a given level (contact's own column, or derived
// from its District for zone / the party Lok Sabha level).
const LEVEL_ID_EXPR = {
  zone: effectiveZoneSql("c"),
  lok_sabha: `COALESCE(c.lok_sabha_id, ${districtLokSabhaSql("c.district_id")})`,
  district: "c.district_id",
  assembly: "c.assembly_id",
  block: "c.ward_id",
  member: "c.ward_id",
};
// The location master `type` for each level (block = ward; a Member sits in its Block).
const LOC_TYPE = { zone: "zone", lok_sabha: "lok_sabha", district: "district", assembly: "assembly", block: "ward", member: "ward" };
const MAX_PEOPLE = 8000; // safety cap for one view
const SHOW_ALL_EMPTY_MAX = 60; // list every location (even empty) up to this many

export async function GET(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!(await pageAllowed(session, "contacts", session && isSupervisor(session)))) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    await ensureContactDesignationsSchema();
    await ensureDesignationLevelColumn(query); // PROMPT 14 — designations.level
    await ensureDesignationLevelMap(query);    // one-time name → level mapping of unlevelled designations (never throws)

    const { searchParams } = new URL(req.url);
    const level = String(searchParams.get("level") || "district").toLowerCase();
    const groupExpr = LEVEL_EXPR[level];
    // Lok Sabha-level designations are retired (lib/designationRetired) — the level is no longer offered.
    if (!groupExpr || level === "lok_sabha") return NextResponse.json({ message: "Invalid level." }, { status: 400 });
    const designationId = parseInt(searchParams.get("designation_id"), 10);
    const hasDesignation = Number.isInteger(designationId) && designationId > 0;

    // ---- STATE level: a designation-wise matrix (PROMPT 7) --------------------
    // Every designation from the master, each with the people who hold it
    // state-wide — Person Name + Photo ONLY (no phone/address/status/etc.). A
    // designation with nobody assigned still appears, with a blank person area.
    if (level === "state") {
      const scope = scopeFilterSync(session.user, "c");
      const notWrong = (await notWrongNumberClause("c")) + (await notNotInterestedClause("c")) + (await notPendingClause("c"));
      // Only State-level designations (PROMPT 14). Legacy rows with no level yet
      // (level IS NULL) still show so nothing disappears before migration.
      const desConds = ["(d.level = 'state' OR d.level IS NULL)", activeDesignationSql("d")];
      const desParams = [];
      if (hasDesignation) { desConds.push("d.id = ?"); desParams.push(designationId); }
      const desWhere = "WHERE " + desConds.join(" AND ");
      const rows = await query(
        `SELECT d.id AS designation_id, d.name AS designation_name, d.sort_order,
                c.id AS contact_id, c.person_name,
                COALESCE(NULLIF(TRIM(c.photo_url), ''), NULLIF(TRIM(w.photo_url), '')) AS photo_url
           FROM designations d
           LEFT JOIN contact_designations cd ON cd.designation_id = d.id
           LEFT JOIN contacts c ON c.id = cd.contact_id ${notWrong} ${scope.where}
           LEFT JOIN workers w ON w.id = c.worker_id
          ${desWhere}
          ORDER BY (d.sort_order IS NULL), d.sort_order, d.name, c.person_name`,
        [...scope.params, ...desParams]
      );
      const byDes = new Map();
      for (const r of rows) {
        if (!byDes.has(r.designation_id)) {
          byDes.set(r.designation_id, { id: r.designation_id, name: r.designation_name, people: [] });
        }
        // Person-name Only + Photo. Skip the LEFT-JOIN "no contact" placeholder row.
        if (r.contact_id) byDes.get(r.designation_id).people.push({ id: r.contact_id, person_name: r.person_name, photo_url: r.photo_url });
      }
      const designations = [...byDes.values()];
      const totalPeople = designations.reduce((s, d) => s + d.people.length, 0);
      return NextResponse.json({ level: "state", state_name: "State", designations, total: totalPeople });
    }

    // ---- ZONE / LOK SABHA (party level) / DISTRICT / ASSEMBLY / BLOCK -------
    // Per-location designation matrix (PROMPT 8+): list every location of the
    // level, and under each show every designation with the people (Name +
    // Photo ONLY) who hold it in that location — blank when unfilled.
    const scope = scopeFilterSync(session.user, "c");
    const notWrong = (await notWrongNumberClause("c")) + (await notNotInterestedClause("c")) + (await notPendingClause("c"));
    const levelIdExpr = LEVEL_ID_EXPR[level];

    // 1) Designation master for THIS level only (PROMPT 14) — a designation is
    //    associated with a hierarchy level, so e.g. the District view lists only
    //    District-level designations. Legacy rows with no level (NULL) still show
    //    at every level so nothing disappears before they are assigned one.
    //    Optionally narrowed further by the Designation dropdown.
    const desConds = ["(level = ? OR level IS NULL)", activeDesignationSql("")];
    const desParams = [level];
    if (hasDesignation) { desConds.push("id = ?"); desParams.push(designationId); }
    const designations = await query(
      `SELECT id, name, level FROM designations WHERE ${desConds.join(" AND ")}
        ORDER BY (sort_order IS NULL), sort_order, name`,
      desParams
    );
    const allowedDes = new Set(designations.map((d) => d.id));

    // 2) All locations of this level from the master.
    //    Political levels list only live Master Data rows (in the Master sequence); the party Lok Sabha level lists the
    //    former Lok Sabha rows (all legacy now). A legacy location that still holds people is added back below.
    await ensureLocationSortOrder();
    const masterLocs = await query(
      `SELECT id, name FROM locations WHERE type = ?${level === "lok_sabha" ? "" : ` AND ${liveSql()}`}
        ORDER BY ${locationOrderSql()} LIMIT ${SHOW_ALL_EMPTY_MAX * 20}`,
      [LOC_TYPE[level]]
    );

    // 3) Every (person × designation) with the person's location id at this level.
    const desFilter = hasDesignation ? " AND cd.designation_id = ?" : "";
    const peopleRows = await query(
      `SELECT ${levelIdExpr} AS loc_id, cd.designation_id,
              c.id AS contact_id, c.person_name,
              COALESCE(NULLIF(TRIM(c.photo_url), ''), NULLIF(TRIM(w.photo_url), '')) AS photo_url
         FROM contacts c
         JOIN contact_designations cd ON cd.contact_id = c.id
         LEFT JOIN workers w ON w.id = c.worker_id
        WHERE 1=1 ${notWrong}${desFilter} ${scope.where}
        ORDER BY c.person_name
        LIMIT ${MAX_PEOPLE}`,
      hasDesignation ? [designationId, ...scope.params] : [...scope.params]
    );

    // grouped: loc_id → (designation_id → people[]).
    const grouped = new Map();
    let totalPeople = 0;
    for (const r of peopleRows) {
      // Only count/group people whose designation belongs to THIS level, so the
      // totals match the level-filtered matrix (no over-count from other levels).
      if (!allowedDes.has(r.designation_id)) continue;
      const loc = r.loc_id ?? 0; // 0 = no location at this level
      if (!grouped.has(loc)) grouped.set(loc, new Map());
      const byDes = grouped.get(loc);
      if (!byDes.has(r.designation_id)) byDes.set(r.designation_id, []);
      byDes.get(r.designation_id).push({ id: r.contact_id, person_name: r.person_name, photo_url: r.photo_url });
      totalPeople++;
    }

    // Which locations to show: every master location when few enough (so empty
    // zones still appear, §"display all available Zones"); otherwise only those
    // that actually have people (keeps big levels usable).
    const showAllEmpty = masterLocs.length <= SHOW_ALL_EMPTY_MAX;
    let locs = showAllEmpty ? masterLocs : masterLocs.filter((l) => grouped.has(l.id));
    // People still pointing at a location that is not in the list (e.g. a legacy District) are never hidden.
    const listed = new Set(locs.map((l) => l.id));
    const extraIds = [...grouped.keys()].filter((id) => id && !listed.has(id));
    if (extraIds.length) {
      const extra = await query(`SELECT id, name FROM locations WHERE id IN (${extraIds.map(() => "?").join(",")}) ORDER BY name`, extraIds);
      locs = [...locs, ...extra];
    }
    // Contacts with no location at this level → an "Unassigned" group at the end.
    if (grouped.has(0)) locs = [...locs, { id: 0, name: "Unassigned" }];

    const buildDesignations = (locId) => {
      const byDes = grouped.get(locId);
      return designations.map((d) => ({ id: d.id, name: d.name, people: byDes?.get(d.id) || [] }));
    };
    const groups = locs.map((l) => ({ id: l.id, name: l.name, designations: buildDesignations(l.id) }));

    return NextResponse.json({
      level,
      total: totalPeople,
      groups,
      capped: peopleRows.length >= MAX_PEOPLE,
      matrix: true,
    });
  } catch (err) {
    console.error("contacts hierarchy error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
