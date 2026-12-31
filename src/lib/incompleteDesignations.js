import { query } from "@/lib/db";
import { effectiveZoneSql } from "@/lib/assignmentRules";
import { ensureHierarchySchema, liveSql } from "@/lib/politicalHierarchy";
import { scopeFilterSync, normalizeRole, ROLES } from "@/lib/permissions";
import { zoneContactClause } from "@/lib/callerZoneScope";
import { userZoneIds } from "@/lib/userTerritory";
import { notWrongNumberClause, notPendingClause } from "@/lib/contactExtras";
import { ensureContactDesignationsSchema, effectiveWingSql } from "@/lib/contactDesignations";
import { listWings } from "@/lib/wingDesignations";
import { ensureDesignationLevelColumn, ensureDesignationLevelMap } from "@/lib/designationLevels";
import { wingsMapFor } from "@/lib/designationWings";
import { ensureContactWingsSchema } from "@/lib/contactWings";
import { fixedLevelDesignations } from "@/lib/vacancyDesignationList";
import { loadLocationIndex, ancestryOf } from "@/lib/vacancyResponsibility";
import { ensureProfileExtraColumns } from "@/lib/contactProfileExtras";
import { ensureQualificationColumns } from "@/lib/contactQualification";
import { ensureVehicleColumn } from "@/lib/contactVehicle";
import { EDUCATION_LEVELS } from "@/lib/qualificationOptions";
import { activeDesignationSql } from "@/lib/designationRetired";

// "28 Years | 10th Pass | 2 Wheeler" for the person assigned to a post (parts not recorded are left out).
function workerProfileLine(r) {
  const age = r.p_age != null && r.p_age !== "" ? `${Number(r.p_age)} Years` : "";
  let edu = "";
  if (r.p_qualification === "illiterate") edu = "Illiterate";
  else if (r.p_qualification === "literate") {
    const e = EDUCATION_LEVELS.find((x) => x.value === r.p_education_level);
    edu = !e ? "Literate" : ["8th", "10th", "12th"].includes(e.value) ? `${e.label} Pass` : e.label;
  }
  const veh = r.p_vehicle === "two_wheeler" ? "2 Wheeler" : r.p_vehicle === "four_wheeler" ? "4 Wheeler" : "";
  return [age, edu, veh].filter(Boolean).join(" | ");
}
import { prabhariByAssembly } from "@/lib/assemblyPrabhari";

// CONTACTS → INCOMPLETE DESIGNATION — shared data layer.
//
// SINGLE SOURCE OF TRUTH: the Designation Master (`designations` table) and its
// `level` column decide which designation belongs to which level. Nothing here
// is hardcoded — designations, their level mapping, the location hierarchy and
// the assignments are all read live, so anything added in the masters shows up
// automatically.
//
// For a chosen LEVEL we build one row per (location × designation-of-that-level)
// and attach the person(s) assigned to that EXACT location + designation. A row
// is FILLED when at least one valid person is assigned, otherwise BLANK. A person
// is only ever matched to their own location + their own level-designation, so a
// District person can never appear at Lok Sabha, and a Lok-Sabha-B holder never
// shows against Lok Sabha A.
//
// Both the page API and the PDF/Excel export call THIS function with the same
// inputs, so the exported file always matches exactly what the page shows.

// Lok Sabha-level designations are RETIRED (lib/designationRetired): there is no Lok Sabha level tab, and no retired designation
// is a column, option, holder or count at any level (a contact that still holds one keeps it — it is just not listed here).
// Hierarchy order State → Zone → District → Assembly → Block → Member. MEMBER = designations of level 'member' (Booth
// Worker …); a Member's location is its Block (contacts.ward_id), so the Member level lists one row per Block × member post.
export const LEVELS = ["state", "zone", "district", "assembly", "block", "member"];
export const LEVEL_LABEL = {
  state: "State", zone: "Zone", lok_sabha: "Lok Sabha",
  district: "District", assembly: "Assembly", block: "Block", member: "Member",
};
// Levels whose locations are Blocks (grouped District → Assembly → Block, with the Assembly's Vidhan Sabha Prabhari).
const BLOCK_LIKE = new Set(["block", "member"]);

// The contact's location id at a given level: its own column, or derived up the
// district hierarchy for zone / lok_sabha.
const LEVEL_ID_EXPR = {
  zone: effectiveZoneSql("c"),
  lok_sabha: "COALESCE(c.lok_sabha_id, lls.id)",
  district: "c.district_id",
  assembly: "c.assembly_id",
  block: "c.ward_id",
  member: "c.ward_id",
};
// The location master `type` for each level (block = ward; a Member sits in its Block).
const LOC_TYPE = { zone: "zone", lok_sabha: "lok_sabha", district: "district", assembly: "assembly", block: "ward", member: "ward" };
const MAX_PEOPLE = 300000; // safety ceiling only; a truncated holder list would make filled posts look vacant, so callers fail closed above it
const MAX_LOCS = 5000;

// The Wing filter of the Incomplete Designation PAGE (list + export routes), resolved against the Wing master by unique id:
//   ?wing_ids=3,7  → those Wings (every id must exist in the master — an unknown id is an error, never "all");
//   ?wing_ids=all  → every Wing (no Wing filter);
//   ?wings=<names> → legacy name list (old links), kept as before;
//   nothing        → the DEFAULT view: the Main Wing(s) of the master (wings.is_main = 1).
// Returns { wings: [names] (empty = all), wing_ids: [ids] | "all", defaulted, error }. fetchIncompleteDesignation itself is NOT
// defaulted (Designation Vacancies reads it for every Wing), only these page routes are.
export async function resolvePageWingFilter(searchParams) {
  const raw = (searchParams.get("wing_ids") || "").trim();
  if (raw.toLowerCase() === "all") return { wings: [], wing_ids: "all", defaulted: false };
  if (!raw && searchParams.get("wings")) {
    return { wings: searchParams.get("wings").split(",").map((w) => w.trim()).filter(Boolean), wing_ids: null, defaulted: false };
  }
  const master = await listWings();
  if (!raw) {
    const main = master.filter((w) => Number(w.is_main) === 1);
    return { wings: main.map((w) => w.name), wing_ids: main.map((w) => Number(w.id)), defaulted: true };
  }
  const ids = [...new Set(raw.split(",").map((x) => x.trim()).filter(Boolean))];
  if (ids.some((x) => !/^\d+$/.test(x))) return { error: "Invalid Wing." };
  const byId = new Map(master.map((w) => [Number(w.id), w]));
  const chosen = ids.map((x) => byId.get(Number(x)));
  if (chosen.some((w) => !w)) return { error: "Unknown Wing." };
  return { wings: chosen.map((w) => w.name), wing_ids: chosen.map((w) => Number(w.id)), defaulted: false };
}

// The Zones a logged-in CALLER is limited to on this page (read fresh from the users table: a Zone change applies on the
// next request); null for every other role (their existing scope is unchanged). A caller with no Zone gets [] → nothing.
export async function incompleteZoneRestriction(session) {
  if (!session?.user || normalizeRole(session.user.role) !== ROLES.CALLER) return null;
  return (await userZoneIds(session.user.id).catch(() => [])) || [];
}

export function normalizeLevel(v) {
  const level = String(v || "state").toLowerCase();
  return LEVELS.includes(level) ? level : null;
}

// Resolve the full Incomplete-Designation dataset for a level (+ optional
// designation / location / filled|blank filters). Returns the display rows AND
// the total/filled/blank counts over the current level+designation+location
// scope (the counts ignore the filled/blank filter, so they always show the full
// breakdown). Everything a caller needs to render the table OR export it.
export async function fetchIncompleteDesignation(session, opts = {}) {
  const level = normalizeLevel(opts.level);
  if (!level) throw new Error("Invalid level");

  const designationId = Number.isInteger(opts.designationId) && opts.designationId > 0 ? opts.designationId : null;
  const locationId = Number.isInteger(opts.locationId) && opts.locationId > 0 ? opts.locationId : null;
  const status = ["filled", "blank"].includes(opts.status) ? opts.status : "all";
  // "persons" view = the flattened Total-Assigned-Person list (one row per
  // assignment record), server-side paginated. Anything else = the location ×
  // designation matrix (the original behavior).
  const view = opts.view === "persons" ? "persons" : "matrix";
  const page = Number.isInteger(opts.page) && opts.page > 0 ? opts.page : 1;
  const pageSize = Number.isInteger(opts.pageSize) && opts.pageSize > 0 ? Math.min(opts.pageSize, 500) : 50;

  await ensureContactDesignationsSchema();
  await ensureDesignationLevelColumn(query);
  await ensureDesignationLevelMap(query); // one-time name → level mapping (never throws)

  // ZONE RESTRICTION (Permanent Callers): `opts.zoneIds` = the logged-in caller's assigned Zones, set by the API routes
  // from the users table. Holders are then only contacts of those Zones (the same Zone rule as Zone Contacts) and only the
  // locations inside those Zones are listed — the list, the persons view, the dropdowns and the exports alike.
  const zoneIds = Array.isArray(opts.zoneIds) ? [...new Set(opts.zoneIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : null;
  const scope = zoneIds ? zoneContactClause(zoneIds, "c") : scopeFilterSync(session.user, "c");
  const notWrong = (await notWrongNumberClause("c")) + (await notPendingClause("c"));

  // The designations mapped to EXACTLY this level in Designation Master (the full
  // list drives the dropdown; the current filter narrows the matrix). A disabled
  // designation (Designation Master enable/disable) is excluded — feature-detected
  // so this stays safe where the `enabled` column doesn't exist yet.
  const hasEnabled = (await query("SHOW COLUMNS FROM designations LIKE 'enabled'")).length > 0;
  const enabledClause = hasEnabled ? "AND (enabled = 1 OR enabled IS NULL)" : "";
  // Wing is an optional column (feature-detected) so every query here stays safe on
  // a DB where the Wings feature hasn't been provisioned yet.
  const hasWing = (await query("SHOW COLUMNS FROM designations LIKE 'wing'")).length > 0;
  const wingSelect = hasWing ? "wing" : "NULL AS wing";
  // Designation Vacancies passes fixedVacancyList: the level's designations then come from the FIXED vacancy list
  // (lib/vacancyDesignationList — names, Wings and order frozen, independent of later Master Data changes), and holders are
  // matched by those ids only. Everything else (this page, exports) keeps reading the live master.
  const fixed = opts.fixedVacancyList ? await fixedLevelDesignations(level) : null;
  const levelDesignations = fixed
    ? fixed.map((d) => ({ id: d.id, name: d.name, wing: d.wing, wings: d.wings }))
    : await query(
      `SELECT id, name, ${wingSelect} FROM designations WHERE level = ? ${enabledClause} AND ${activeDesignationSql("")} ORDER BY (sort_order IS NULL), sort_order, name`,
      [level]
    );
  // Every wing of each designation (one entry can carry many); `wing` stays the first.
  if (!fixed) {
    const wingsMap = await wingsMapFor(levelDesignations);
    for (const d of levelDesignations) d.wings = wingsMap.get(d.id) || [];
  }
  const fixedIds = fixed ? fixed.map((d) => Number(d.id)) : null;
  // Holder join: the live master level, or (fixed list) exactly the fixed ids — a designation since renamed, moved to another
  // level, disabled or deleted in the master still counts its holders for its fixed post.
  const desJoin = (lvlSql) => (fixedIds
    ? `LEFT JOIN designations d ON d.id = cd.designation_id`
    : `JOIN designations d ON d.id = cd.designation_id AND d.level = ${lvlSql} AND ${activeDesignationSql("d")}`);
  const fixedWhere = fixedIds ? (fixedIds.length ? ` AND cd.designation_id IN (${fixedIds.join(",")})` : " AND 1 = 0") : "";
  // Optional wing filter: a set of stored wing names. When present, only
  // designations belonging to one of those wings are kept (empty set of matches →
  // no rows, never "all"). The wing list itself always comes from Master Data.
  const wingFilter = Array.isArray(opts.wings)
    ? opts.wings.map((w) => String(w || "").trim()).filter(Boolean)
    : [];
  const wingSet = wingFilter.length ? new Set(wingFilter) : null;
  // With a Wing filter, every holder row carries the Wing its ASSIGNMENT is held under (the same rule the Contact
  // List uses: the Wing saved on the assignment, else the contact's matching Wing tag, else the master's unambiguous
  // mapping; NULL = not set). Without a filter nothing extra is read.
  const effWingCol = wingSet ? `, ${effectiveWingSql("cd", "d")} AS eff_wing` : "";
  // Collapse designations that render to the SAME name at this level into a single
  // vacancy column (case/whitespace-insensitive) so a location never shows the same
  // designation twice (e.g. a stray duplicate row in the master). The representative
  // keeps the lowest sort_order (the list is already in Designation Master order),
  // and EVERY underlying id maps to its name so a position counts as occupied no
  // matter which duplicate designation id a person was actually assigned to.
  const normName = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
  const repByNorm = new Map(); // normName -> representative { id, name, wing } (first wins = best order)
  const idToNorm = new Map();  // every level designation id -> its normalized name
  for (const d of levelDesignations) {
    const nm = normName(d.name);
    idToNorm.set(d.id, nm);
    if (!repByNorm.has(nm)) repByNorm.set(nm, { id: d.id, name: d.name, wing: d.wing || null, wings: d.wings || [] });
  }
  const uniqueLevelDesignations = [...repByNorm.values()];
  // Designations narrowed by the designation filter only; the Wing filter is applied
  // below, once we know which people are saved under which Wing (see "Wing mapping").
  const baseDesignations = uniqueLevelDesignations.filter((d) =>
    !designationId || idToNorm.get(designationId) === normName(d.name)
  );
  const wingsOfDesignationId = new Map(levelDesignations.map((d) => [d.id, d.wings || []]));

  // Every location of this level (State is a single pseudo-location). New master
  // locations appear here automatically.
  let allLocations;
  if (level === "state") {
    allLocations = [{ id: 0, name: "State" }];
  } else {
    // ADMINISTRATION MASTER DATA is the single source of truth (v0.1.744): every level (Zone, District, Assembly, Block) lists
    // exactly the locations that currently exist in Master Data (locations, not removed / not the hidden pre-Excel 'legacy'
    // records), read live on every request — no separate list is kept, so a District added, renamed, moved to another Zone or
    // removed in Master Data shows here at once. Anyone still saved on a removed / old location is reported as unmapped.
    await ensureHierarchySchema();
    const masterLocs = await query(
      `SELECT id, name FROM locations WHERE type = ? AND ${liveSql()} ORDER BY name LIMIT ${MAX_LOCS}`,
      [LOC_TYPE[level]]
    );
    allLocations = masterLocs.map((l) => ({ id: l.id, name: l.name }));
  }
  // HIERARCHY (Lok Sabha → District → Assembly → Block) of every location, from the location master: each row carries its
  // ancestors' ids + names, and locations are ordered by that chain (Lok Sabha by its master order, the rest A–Z) so the page
  // can show District-level posts Lok Sabha → District, Assembly-level posts Lok Sabha → District → Assembly, and Block-level
  // posts Lok Sabha → District → Assembly → Block.
  const locIndex = level === "state" ? null : await loadLocationIndex();
  const ancOf = new Map();
  const hiddenLocs = locIndex ? new Set((await query(`SELECT id FROM locations WHERE NOT (${liveSql()})`).catch(() => [])).map((x) => Number(x.id))) : new Set();
  if (locIndex) {
    for (const l of allLocations) {
      const a = ancestryOf(locIndex, BLOCK_LIKE.has(level) ? "block" : level, l.id);
      a.lok_sabha_sort = a.lok_sabha_id != null ? (locIndex.get(a.lok_sabha_id)?.sort_order ?? null) : null;
      // Excel sequence of the political hierarchy (District / Assembly / Block sort_order).
      a.district_sort = a.district_id != null ? (locIndex.get(a.district_id)?.sort_order ?? null) : null;
      // Zone (v0.1.743): its Master Data number (sort_order = Zone 1 … 15); a pre-Excel zone (hidden) has none and is listed last.
      a.zone_sort = a.zone_id != null && !hiddenLocs.has(Number(a.zone_id)) ? (locIndex.get(a.zone_id)?.sort_order ?? null) : null;
      a.zone_old = a.zone_id != null && hiddenLocs.has(Number(a.zone_id));
      a.assembly_sort = a.assembly_id != null ? (locIndex.get(a.assembly_id)?.sort_order ?? null) : null;
      a.block_sort = a.block_id != null ? (locIndex.get(a.block_id)?.sort_order ?? null) : null;
      ancOf.set(l.id, a);
      Object.assign(l, a);
    }
    // Party Lok Sabha level: its master order. Every other level: Zone → District → Assembly → Block in the Excel sequence.
    const key = level === "lok_sabha"
      ? (l) => [l.lok_sabha_id == null ? 1 : 0, l.lok_sabha_sort ?? 1e9, l.lok_sabha_name || "", l.name || ""]
      : (l) => [l.zone_id == null ? 2 : l.zone_old ? 1 : 0, l.zone_sort ?? 1e9, l.zone_name || "", l.district_sort ?? 1e9, l.district_name || "", l.assembly_sort ?? 1e9, l.assembly_name || "", l.block_sort ?? 1e9, l.block_name || "", l.name || ""];
    allLocations.sort((x, y) => {
      const a = key(x), b = key(y);
      for (let i = 0; i < a.length; i++) { if (a[i] < b[i]) return -1; if (a[i] > b[i]) return 1; }
      return 0;
    });
  }
  // Zone restriction: only this caller's Zones (Zone level) / the Districts of those Zones and everything under them.
  if (zoneIds) {
    if (level === "zone") allLocations = allLocations.filter((l) => zoneIds.includes(Number(l.id)));
    else if (level !== "state") {
      const ph = zoneIds.map(() => "?").join(",");
      const dRows = zoneIds.length ? await query(
        `SELECT id FROM locations WHERE type = 'district' AND (parent_id IN (${ph}) OR parent_id IN (SELECT id FROM locations WHERE type = 'lok_sabha' AND parent_id IN (${ph})))`,
        [...zoneIds, ...zoneIds]) : [];
      const okD = new Set(dRows.map((r) => Number(r.id)));
      allLocations = allLocations.filter((l) => okD.has(Number(level === "district" ? l.id : l.district_id)));
    }
  }
  // Block level: each Block's Assembly and that Assembly's Vidhan Sabha Prabhari, fetched automatically (no manual entry).
  const prabhariByAsm = BLOCK_LIKE.has(level) ? await prabhariByAssembly().catch(() => new Map()) : new Map();
  const locations = locationId != null ? allLocations.filter((l) => l.id === locationId) : allLocations;

  // District each location belongs to (display colour grouping only): a district is
  // its own; an assembly's parent is its district; a block (ward) sits under an
  // assembly. State / Zone / Lok Sabha rows span districts, so they have none.
  const districtOf = new Map(); // location id -> { id, name } | null
  if (level === "district" || level === "assembly" || BLOCK_LIKE.has(level)) {
    const hier = await query("SELECT id, name, type, parent_id FROM locations WHERE type IN ('district','assembly','ward')");
    const byId = new Map(hier.map((x) => [x.id, x]));
    const resolve = (x) => {
      let cur = x, guard = 0;
      while (cur && guard++ < 4) { if (cur.type === "district") return { id: cur.id, name: cur.name }; cur = byId.get(cur.parent_id); }
      return null;
    };
    for (const l of allLocations) districtOf.set(l.id, resolve(byId.get(l.id)));
  }

  // People holding a designation OF THIS LEVEL, tagged with their location id at
  // this level. Strict join designations.level = ? — a person only ever appears
  // for a designation actually mapped to this level.
  // The assigned worker's own profile (Age / Qualification / Vehicle) — read from THAT contact's row, never another's.
  await Promise.all([ensureProfileExtraColumns(), ensureQualificationColumns().catch(() => {}), ensureVehicleColumn().catch(() => {})]);
  const PROFILE_COLS = "c.age AS p_age, c.qualification AS p_qualification, c.education_level AS p_education_level, c.vehicle AS p_vehicle,";
  let peopleRows;
  if (level === "state") {
    peopleRows = await query(
      `SELECT 0 AS loc_id, cd.designation_id, c.id AS contact_id, c.person_name, c.phone_number, ${PROFILE_COLS}
              COALESCE(NULLIF(TRIM(c.photo_url), ''), NULLIF(TRIM(w.photo_url), '')) AS photo_url,
              lac.name AS assembly_name${effWingCol}
         FROM contacts c
         JOIN contact_designations cd ON cd.contact_id = c.id
         ${desJoin("'state'")}
         LEFT JOIN workers w ON w.id = c.worker_id
         LEFT JOIN locations lac ON lac.id = c.assembly_id
        WHERE 1=1${fixedWhere} ${notWrong} ${scope.where}
        ORDER BY c.person_name
        LIMIT ${MAX_PEOPLE}`,
      [...scope.params]
    );
  } else {
    await ensureHierarchySchema();
    const levelIdExpr = LEVEL_ID_EXPR[level];
    peopleRows = await query(
      `SELECT ${levelIdExpr} AS loc_id, cd.designation_id, c.id AS contact_id, c.person_name, c.phone_number, ${PROFILE_COLS}
              COALESCE(NULLIF(TRIM(c.photo_url), ''), NULLIF(TRIM(w.photo_url), '')) AS photo_url,
              lac.name AS assembly_name,
              c.lok_sabha_id AS raw_lok_sabha_id, c.district_id AS raw_district_id, c.assembly_id AS raw_assembly_id${effWingCol}
         FROM contacts c
         JOIN contact_designations cd ON cd.contact_id = c.id
         ${desJoin("?")}
         LEFT JOIN workers w ON w.id = c.worker_id
         LEFT JOIN locations ld ON ld.id = c.district_id
         LEFT JOIN locations lls ON lls.id = COALESCE(ld.lok_sabha_parent_id, ld.parent_id) AND lls.type = 'lok_sabha'
         LEFT JOIN locations lac ON lac.id = c.assembly_id
        WHERE 1=1${fixedWhere} ${notWrong} ${scope.where}
        ORDER BY c.person_name
        LIMIT ${MAX_PEOPLE}`,
      fixedIds ? [...scope.params] : [level, ...scope.params]
    );
  }

  // ---- Wing mapping ---------------------------------------------------------------
  // STRICT Wing-wise separation, by the real relationships — never by a person's other Wings or by name:
  //   • a designation column is listed under a Wing only when the Designation master maps the designation to that
  //     Wing (a designation mapped to NO Wing is a Main one — the same rule as Designation Vacancies);
  //   • a holder is counted under a Wing only when THEIR ASSIGNMENT of that designation is held under that Wing
  //     (eff_wing above). A person holding a Main post and a Youth post is therefore counted for each post under its
  //     own Wing only — their Youth State President never appears under Main.
  //   • an assignment whose Wing is not set (several possible Wings, none chosen) is not counted under any Wing; it
  //     marks the post "Needs review" instead of filling it or leaving it falsely vacant.
  // With no Wing filter nothing changes.
  let designations = baseDesignations;
  // The Designation choices of this view: the level's designations of the selected Wing(s) (all of them without a Wing filter).
  let wingLevelDesignations = uniqueLevelDesignations;
  let holderWing = () => "match";                     // "match" | "other" | "unset"
  if (wingSet) {
    await ensureContactWingsSchema();
    const master = await listWings();
    const mainLc = new Set(master.filter((w) => Number(w.is_main) === 1).map((w) => normName(w.name)));
    const MAIN_ALIAS = /^main(\s+organi[sz]ations?)?$/i;
    const isMain = (w) => mainLc.has(normName(w)) || MAIN_ALIAS.test(String(w || "").trim());
    const wanted = new Set([...wingSet].map(normName));
    const wantMain = [...wingSet].some(isMain);
    const wingWanted = (w) => (isMain(w) ? wantMain : wanted.has(normName(w)));
    const designationInWing = (d) => {
      const ws = (d.wings || []).map((w) => String(w || "").trim()).filter(Boolean);
      return ws.length === 0 ? wantMain : ws.some(wingWanted);
    };
    designations = baseDesignations.filter(designationInWing);
    wingLevelDesignations = uniqueLevelDesignations.filter(designationInWing);
    holderWing = (r) => (r.eff_wing == null || String(r.eff_wing).trim() === "" ? "unset" : wingWanted(r.eff_wing) ? "match" : "other");
  }
  const personMatchesWing = (r) => holderWing(r) === "match";
  const allowedNorms = new Set(designations.map((d) => normName(d.name)));

  // Bucket assigned people by EXACT (location id : designation id). A holder whose
  // location AT THIS LEVEL is missing, or is not a real location of this level in
  // the master, is NOT counted against any position: it is collected as an
  // UNMAPPED holder instead (a data problem, reported separately — see below).
  const validLocIds = level === "state" ? null : new Set(allLocations.map((l) => l.id));
  const unmapped = [];
  const bucket = new Map();
  for (const r of peopleRows) {
    const nm = idToNorm.get(r.designation_id) || normName(r.designation_name);
    if (!allowedNorms.has(nm)) continue;
    const hw = holderWing(r);
    if (hw === "other") continue;                      // held under another Wing: not part of this Wing at all
    if (hw === "unset" && !(validLocIds && (r.loc_id == null || !validLocIds.has(Number(r.loc_id))))) {
      // Wing not set on this assignment: the post it may fill is flagged for review (never counted as filled).
      unmapped.push({
        contact_id: r.contact_id, person_name: r.person_name, norm: nm,
        designation_id: r.designation_id,
        designation_name: (repByNorm.get(nm) || {}).name || null,
        reason: "Wing not set for this designation on the contact — set it in Contacts",
        raw: {}, exactLoc: Number(r.loc_id ?? 0),
      });
      continue;
    }
    if (validLocIds && (r.loc_id == null || !validLocIds.has(Number(r.loc_id)))) {
      unmapped.push({
        contact_id: r.contact_id, person_name: r.person_name, norm: nm,
        designation_id: r.designation_id,
        designation_name: (repByNorm.get(nm) || {}).name || null,
        reason: r.loc_id == null
          ? `No ${LEVEL_LABEL[level]} saved on the contact`
          : `Saved ${LEVEL_LABEL[level]} is not in Administration Master Data (removed or old location) — choose a current ${LEVEL_LABEL[level]} in Contacts`,
        old_location: r.loc_id != null,
        saved_location_id: r.loc_id ?? null,
        raw: { lok_sabha: r.raw_lok_sabha_id ?? null, district: r.raw_district_id ?? null, assembly: r.raw_assembly_id ?? null },
      });
      continue;
    }
    const loc = r.loc_id ?? 0;
    const key = `${loc}:${nm}`;
    if (!bucket.has(key)) bucket.set(key, []);
    // assembly_name = the worker's OWN saved Assembly (contacts.assembly_id), or null.
    bucket.get(key).push({ id: r.contact_id, person_name: r.person_name, phone_number: r.phone_number || null, photo_url: r.photo_url, assembly_name: r.assembly_name || null,
      profile: workerProfileLine(r) });
  }

  // Where could an unmapped holder belong? Narrowed by the most specific VALID
  // higher-level location saved on their contact (e.g. an Assembly-level holder
  // with a valid District can only be in that District's assemblies); with none,
  // any location of this level is possible.
  let couldBeAt = () => false;
  if (unmapped.some((u) => u.exactLoc == null)) {
    const all = await query("SELECT id, type, parent_id FROM locations");
    const byId = new Map(all.map((x) => [x.id, x]));
    const isType = (id, t) => id != null && byId.get(Number(id))?.type === t;
    const anchorTypes = { lok_sabha: [], district: ["lok_sabha"], assembly: ["district", "lok_sabha"], block: ["assembly", "district", "lok_sabha"], member: ["assembly", "district", "lok_sabha"], zone: [] }[level] || [];
    for (const u of unmapped) {
      u.anchor = null;
      for (const t of anchorTypes) {
        const id = t === "lok_sabha" ? u.raw.lok_sabha : t === "district" ? u.raw.district : u.raw.assembly;
        if (isType(id, t === "assembly" ? "assembly" : t)) { u.anchor = Number(id); break; }
      }
    }
    const under = (locId, anchor) => {
      let cur = byId.get(locId), guard = 0;
      while (cur && guard++ < 12) { if (cur.id === anchor) return true; cur = cur.parent_id != null ? byId.get(cur.parent_id) : null; }
      return false;
    };
    couldBeAt = (u, locId) => u.anchor == null || under(locId, u.anchor);
  }
  {
    // A holder whose only gap is the Wing (location valid) can be at exactly their own location.
    const base = couldBeAt;
    couldBeAt = (u, locId) => (u.exactLoc != null ? u.exactLoc === Number(locId) : base(u, locId));
  }

  // Hierarchy fields of a location (+ the Block's Assembly Prabhari at Block level).
  const hierFields = (locId) => {
    const a = ancOf.get(locId);
    if (!a) return {};
    const out = {
      lok_sabha_id: a.lok_sabha_id, lok_sabha_name: a.lok_sabha_name, lok_sabha_sort: a.lok_sabha_sort,
      district_sort: a.district_sort, assembly_sort: a.assembly_sort,
      zone_id: a.zone_id, zone_name: a.zone_name, zone_sort: a.zone_sort, zone_old: a.zone_old,
      assembly_id: a.assembly_id, assembly_name: a.assembly_name, block_id: a.block_id, block_name: a.block_name,
    };
    if (BLOCK_LIKE.has(level) && a.assembly_id != null) {
      const pr = prabhariByAsm.get(Number(a.assembly_id));
      out.assembly_prabhari = pr ? { name: pr.name, phone: pr.phone || null, photo_url: pr.photo_url || null } : null;
    }
    return out;
  };

  // Build one row per (location × level-designation). FILLED iff ≥1 person is
  // mapped to that exact location. An unfilled position is NEEDS REVIEW (not
  // vacant) when an unmapped holder of the same designation could belong to it.
  const allRows = [];
  for (const loc of locations) {
    for (const d of designations) {
      const people = bucket.get(`${loc.id}:${normName(d.name)}`) || [];
      const reviewBy = people.length ? [] : unmapped.filter((u) => u.norm === normName(d.name) && couldBeAt(u, loc.id));
      // A location hidden from the Master Data (pre-Excel zone / district / assembly / block) is no longer an organisational unit:
      // its EMPTY post (vacant, or only "needs review" by a holder with no location saved — who can no longer be placed there) is
      // not listed, so no extra Zones appear. A post someone actually holds there stays listed.
      if (!people.length && level !== "state" && hiddenLocs.size) {
        const a = ancOf.get(loc.id) || {};
        if ([loc.id, a.zone_id, a.district_id, a.assembly_id, a.block_id].some((x) => x != null && hiddenLocs.has(Number(x)))) continue;
      }
      allRows.push({
        location_id: loc.id,
        location_name: loc.name,
        district_id: districtOf.get(loc.id)?.id ?? null,
        district_name: districtOf.get(loc.id)?.name ?? null,
        ...hierFields(loc.id),
        designation_id: d.id,
        designation_name: d.name,
        designation_wing: d.wing || null,
        designation_wings: d.wings || [],
        people,
        person_names: people.map((p) => p.person_name).join(", "),
        filled: people.length > 0,
        // filled | vacant | review (an unmapped holder may fill it — check the data)
        status: people.length > 0 ? "filled" : reviewBy.length ? "review" : "vacant",
        review_people: reviewBy.map((u) => ({ contact_id: u.contact_id, person_name: u.person_name, reason: u.reason })),
      });
    }
  }

  // Flatten every assignment into ONE record per (person × filled slot) — the
  // authoritative "Total Assigned Person" dataset. A person assigned to several
  // assemblies / designations yields several records (each a valid assignment,
  // never removed), while `assigned_unique` counts distinct people. Built over
  // allRows, so it is independent of the filled/blank filter and reflects the
  // COMPLETE scoped database dataset — the source for both the count and the list.
  const assignedPersons = [];
  const uniquePersons = new Set();
  for (const row of allRows) {
    for (const p of row.people) {
      uniquePersons.add(p.id);
      assignedPersons.push({
        contact_id: p.id,
        person_name: p.person_name,
        photo_url: p.photo_url,
        profile: p.profile || "",
        assembly_name: p.assembly_name || null,
        designation_id: row.designation_id,
        designation_name: row.designation_name,
        designation_wing: row.designation_wing || null,
        location_id: row.location_id,
        location_name: row.location_name,
        district_id: row.district_id ?? null,
        district_name: row.district_name ?? null,
        lok_sabha_id: row.lok_sabha_id ?? null, lok_sabha_name: row.lok_sabha_name ?? null, lok_sabha_sort: row.lok_sabha_sort ?? null, district_sort: row.district_sort ?? null, assembly_sort: row.assembly_sort ?? null,
        zone_id: row.zone_id ?? null, zone_name: row.zone_name ?? null, zone_sort: row.zone_sort ?? null, zone_old: !!row.zone_old,
        assembly_id: row.assembly_id ?? null, assembly_name_h: row.assembly_name ?? null,
        block_id: row.block_id ?? null, block_name: row.block_name ?? null,
        level,
      });
    }
  }
  // Order: by the hierarchy (Lok Sabha → District → Assembly → Block), then person A→Z, then designation — so the list can be
  // shown Vidhan Sabha-wise and then Block-wise.
  sortPersonsByHierarchy(assignedPersons);

  // Counts over the current level + designation + location scope (independent of
  // the filled/blank filter, so the breakdown is always visible). assigned_persons
  // = total assignment records (the card's headline count); assigned_unique =
  // distinct people behind them.
  const counts = {
    total: allRows.length,
    filled: allRows.filter((r) => r.filled).length,
    blank: allRows.filter((r) => !r.filled).length,
    // Of the blank rows: genuinely vacant vs possibly filled by an unmapped holder.
    vacant: allRows.filter((r) => r.status === "vacant").length,
    review: allRows.filter((r) => r.status === "review").length,
    assigned_persons: assignedPersons.length,
    assigned_unique: uniquePersons.size,
  };

  // PERSONS VIEW — the Total-Assigned-Person drill-down, server-side paginated.
  // `persons_total` is the count over the complete dataset (matches the card), and
  // only the requested page slice is returned.
  if (view === "persons") {
    if (opts._allPersons) return { persons: assignedPersons, all_locations: allLocations };
    // MEMBERS — Vidhan Sabha-wise, then Block-wise: at Assembly or Block level the list holds BOTH the Assembly-level members
    // and the Block-level members, grouped under their Assembly (assembly members first, then each Block). Skipped when a
    // designation is chosen (a designation belongs to one level only).
    if ((level === "assembly" || level === "block") && !designationId && !opts._noMerge) {
      const otherLevel = level === "assembly" ? "block" : "assembly";
      let asmId = null;   // the Assembly in focus when a location is chosen
      if (locationId != null) asmId = level === "assembly" ? locationId : (ancOf.get(locationId)?.assembly_id ?? null);
      const other = await fetchIncompleteDesignation(session, { level: otherLevel, view: "persons", _allPersons: true, _noMerge: true, wings: opts.wings, zoneIds: opts.zoneIds });
      let extra = other.persons;
      const mine = [...assignedPersons];
      // A chosen Assembly → its Blocks' members too; a chosen Block → its Assembly's members too.
      if (asmId != null) extra = extra.filter((p) => Number(p.assembly_id) === Number(asmId));
      assignedPersons.length = 0;
      assignedPersons.push(...sortPersonsByHierarchy([...mine, ...extra]));
    }
    const total = assignedPersons.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * pageSize;
    return {
      level,
      level_label: LEVEL_LABEL[level],
      view: "persons",
      status,
      level_designations: wingLevelDesignations,
      all_locations: allLocations,
      persons: assignedPersons.slice(start, start + pageSize),
      persons_total: total,
      // Members under each hierarchy heading over ALL pages (keys match the view's headings: ls:/d:/a:/b:/b:asm:).
      head_counts: (() => {
        const m = {};
        const inc = (k) => { m[k] = (m[k] || 0) + 1; };
        for (const p of assignedPersons) {
          inc(`z:${p.zone_id ?? "x"}`); inc(`ls:${p.lok_sabha_id ?? "x"}`); inc(`d:${p.district_id ?? "x"}`); inc(`a:${p.assembly_id ?? "x"}`);
          inc(p.block_id != null ? `b:${p.block_id}` : `b:asm:${p.assembly_id ?? "x"}`);
        }
        return m;
      })(),
      pagination: { page: safePage, pageSize, total, totalPages },
      counts,
      capped: peopleRows.length >= MAX_PEOPLE,
    };
  }

  const rows = status === "filled" ? allRows.filter((r) => r.filled)
    : status === "blank" ? allRows.filter((r) => !r.filled)
    : allRows;

  return {
    level,
    level_label: LEVEL_LABEL[level],
    view: "matrix",
    status,
    level_designations: wingLevelDesignations,
    all_locations: allLocations,
    rows,
    counts,
    // Holders of this level's designations whose location mapping is missing or
    // invalid — reported, never counted as filling (or freeing) a position.
    unmapped_holders: unmapped.map(({ norm, raw, anchor, exactLoc, ...u }) => u),
    capped: peopleRows.length >= MAX_PEOPLE,
  };
}

// Members in hierarchy order: Lok Sabha (master order) → District → Assembly → (assembly members before block members) → Block →
// person → designation.
export function sortPersonsByHierarchy(list) {
  const S = (v) => String(v || "");
  const zr = (p) => (p.zone_id == null ? 2 : p.zone_old ? 1 : 0);
  return list.sort((a, b) =>
    (zr(a) - zr(b)) || ((a.zone_sort ?? 1e9) - (b.zone_sort ?? 1e9)) || S(a.zone_name).localeCompare(S(b.zone_name)) ||
    ((a.district_sort ?? 1e9) - (b.district_sort ?? 1e9)) ||
    S(a.district_name).localeCompare(S(b.district_name)) ||
    ((a.assembly_sort ?? 1e9) - (b.assembly_sort ?? 1e9)) ||
    S(a.assembly_name_h).localeCompare(S(b.assembly_name_h)) ||
    ((a.block_id != null) - (b.block_id != null)) ||
    S(a.block_name).localeCompare(S(b.block_name)) ||
    S(a.person_name).localeCompare(S(b.person_name)) ||
    S(a.designation_name).localeCompare(S(b.designation_name))
  );
}
