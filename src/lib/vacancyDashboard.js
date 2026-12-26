import { fetchIncompleteDesignation } from "@/lib/incompleteDesignations";
import { fixedDesignationOrder } from "@/lib/vacancyDesignationList";
import { activeDesignationSql } from "@/lib/designationRetired";
import {
  TEAM_LEVELS, loadLocationIndex, loadResponsibleHolders,
  ancestryOf, resolveResponsible,
} from "@/lib/vacancyResponsibility";
import { getReminderStates } from "@/lib/vacancyReminders";
import { query } from "@/lib/db";
import { wingPositionDesignationIds, buildWingVacancyDataset } from "@/lib/wingVacancies";
import { listWings } from "@/lib/wingDesignations";
import { contactPhotoMap } from "@/lib/contactPhotos";

const LEVEL_LABEL = { state: "State", zone: "Zone", lok_sabha: "Lok Sabha", district: "District", assembly: "Assembly (Vidhan Sabha)", block: "Block" };
// The Designation Vacancy page covers four organisational levels: State, Zone, District and Assembly (Vidhan Sabha). Every
// designation is placed by its own Master Data level (designations.level), never by its name, and every position is one
// (level x organisational unit x designation): a member counts only against the designation they hold AT THAT LEVEL, in the unit they
// belong to, so a holder at one level never fills (or empties) a post at another. Block-level designations are not part of this page.
// Lok Sabha-level designations are RETIRED (lib/designationRetired): the Lok Sabha level is no longer part of this page — no
// level tab / filter, no posts, options or counts; totals come from the remaining levels only.
const VACANCY_LEVELS = ["state", "zone", "district", "assembly"];
// Every organisational level the Master Data can carry (State, Lok Sabha, District, Assembly, Block): used only to tell a
// designation that simply belongs to another level from one with no usable level at all.
const ORG_LEVELS = ["state", ...TEAM_LEVELS, "member"];
const MAX_ROWS = 5000;

const asId = (v) => { const n = parseInt(v, 10); return Number.isInteger(n) && n > 0 ? n : null; };
const normW = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
// The Wing filter value meaning "Main Organisation" (designations of no other Wing).
export const MAIN_WING_FILTER = "__main__";

// A Wing President / Prabhari / General Secretary position from the Wing engine
// (lib/wingVacancies) in this dashboard's row shape — with the Wing responsibility
// hierarchy's responsible person, so the post reads the same as on the Wings tab.
function fromWingPosition(p) {
  const resp = p.responsible || null;
  return {
    level: p.level,
    level_label: p.level_label,
    location_id: p.location_id,
    location_name: p.location_name,
    designation_id: p.designations[0]?.id ?? null,
    designation_name: p.designation_name,
    designation_wing: p.wing,
    designation_wings: [p.wing],
    filled: p.status === "filled",
    status: p.status,
    review_people: p.review_people || [],
    person_names: (p.holders || []).map((h) => h.name).join(", "),
    // The post's holder(s) with their Contact id (the Tree Map shows each one with their photo).
    holders: (p.holders || []).map((h) => ({ contact_id: h.contact_id, name: h.name, mobile: h.mobile || null })),
    hierarchy_incomplete: false,
    lok_sabha_id: p.lok_sabha_id ?? null, lok_sabha_name: p.lok_sabha_name ?? null,
    zone_id: p.zone_id ?? null, zone_name: p.zone_name ?? null,
    district_id: p.district_id ?? null, district_name: p.district_name ?? null,
    assembly_id: p.assembly_id ?? null, assembly_name: p.assembly_name ?? null,
    block_id: p.block_id ?? null, block_name: p.block_name ?? null,
    wing_responsible: resp,
  };
}

// The reminder group for a responsible person: all their vacancies share it, so
// one WhatsApp message covers them all.
export function groupKeyFor(contactId) {
  return `resp:${contactId}`;
}

// Build the complete vacancy dashboard dataset — computed LIVE from the
// organizational data every call (a filled designation simply stops appearing).
// Access control: fetchIncompleteDesignation already applies the caller's
// territory scope, so a non-super user only ever sees their own areas.
export async function buildVacancyDataset(session, filters = {}) {
  const f = {
    level: VACANCY_LEVELS.includes(filters.level) ? filters.level : null,
    zoneId: asId(filters.zoneId),
    lokSabhaId: asId(filters.lokSabhaId),
    districtId: asId(filters.districtId),
    assemblyId: asId(filters.assemblyId),
    blockId: asId(filters.blockId),
    designationId: asId(filters.designationId),
    // Wing filter (single): MAIN_WING_FILTER = Main Organisation, else a Wing name
    // from the Wing master; absent = every Wing.
    wing: String(filters.wing || "").trim() || null,
    // Legacy multi-wing filter: a set of stored wing names.
    wings: Array.isArray(filters.wings)
      ? filters.wings.map((w) => String(w || "").trim()).filter(Boolean)
      : String(filters.wings || "").split(",").map((w) => w.trim()).filter(Boolean),
    // "combined" = Filled + Vacant (+ needs-review) positions in ONE list; "all" (legacy) = the vacant list.
    status: ["filled", "vacant", "review", "combined"].includes(filters.status) ? filters.status : "all",
    reminderStatus: ["sent", "pending", "failed"].includes(filters.reminderStatus) ? filters.reminderStatus : "all",
    responsibleId: asId(filters.responsibleId),
  };

  const index = await loadLocationIndex();
  const holders = await loadResponsibleHolders();

  const levels = f.level ? [f.level] : VACANCY_LEVELS;
  // Wing President / Prabhari / General Secretary posts belong to the Wings view
  // (Wing responsibility hierarchy) — skipped here so no post appears twice.
  const wingPositions = await wingPositionDesignationIds();
  let wingPositionsSkipped = 0;

  // Wing filter. Main Organisation = a designation that belongs to no Wing other
  // than the main one (most main designations carry no Wing at all). A named Wing
  // = a designation of that Wing. The Wing master decides which names are "main".
  const wingMaster = await listWings();
  const mainNames = new Set(wingMaster.filter((w) => Number(w.is_main) === 1).map((w) => normW(w.name)));
  const isMain = f.wing === MAIN_WING_FILTER;
  const wingNorm = f.wing && !isMain ? normW(f.wing) : null;
  const wingMatch = (wings) => {
    const ws = (wings || []).map(normW).filter(Boolean);
    // Main = no Wing at all, or mapped to the Main Wing (also when shared with other Wings).
    if (isMain) return ws.length === 0 || ws.some((w) => mainNames.has(w));
    if (wingNorm) return ws.includes(wingNorm);
    return true;
  };
  // A named Wing's own President / Prabhari / General Secretary positions come from
  // the Wing engine (same status + Wing responsible person as the Wings tab).
  const wingRecord = wingNorm ? wingMaster.find((w) => normW(w.name) === wingNorm && Number(w.is_main) !== 1) : null;
  // The Wing engine's positions are merged for a named Wing AND, with no Wing filter ("All Wings"),
  // for every configured Wing - so the one list covers all Wings straight from Master Data.
  const includeWingEngine = !isMain && (!wingNorm || !!wingRecord);

  // 1) Pull every (location × designation) row for each scanned level, tagged with
  //    ancestry, and keep the level-designation lists for the filter dropdowns.
  const allRows = [];
  const designationOptions = [];
  const seenDes = new Set();
  const unmappedHolders = [];
  for (const level of levels) {
    // eslint-disable-next-line no-await-in-loop
    const data = await fetchIncompleteDesignation(session, { level, status: "all", fixedVacancyList: true });
    // A truncated holder list would turn filled positions into false vacancies —
    // fail closed instead of reporting them.
    if (data.capped) throw new Error(`Too many ${LEVEL_LABEL[level]} designation holders to compute vacancies safely`);
    for (const u of data.unmapped_holders || []) if (!wingPositions.has(u.designation_id)) unmappedHolders.push({ ...u, level, level_label: LEVEL_LABEL[level] });
    for (const r of data.rows) {
      // Wing President / Prabhari / General Secretary posts come from the Wing engine below (one
      // entry per Wing x level x location), so they are skipped here and never listed twice.
      // EXCEPT a designation that is ALSO mapped to the Main Wing: the Wing engine only produces its other-Wing posts, so its Main Wing
      // post must come from here - otherwise it vanished from the Main Wing view (and from All Wings). It is kept as the Main Wing's post
      // only (its Wing list narrowed to the Main Wing), so a named-Wing view still takes that Wing's post from the engine, never twice.
      let rowWings = r.designation_wings || [];
      if (wingPositions.has(r.designation_id)) {
        const mainOnes = rowWings.filter((w) => mainNames.has(normW(w)));
        if (!mainOnes.length) { if (isMain) wingPositionsSkipped++; continue; }
        rowWings = mainOnes;
      } else if (rowWings.length) {
        // Other Wings have a FIXED structure (lib/otherWingStructure), produced only by the Wing engine below. Any other
        // designation tagged / mapped to an Other Wing is not an Other-Wing post: a designation of no Main Wing is left out
        // altogether, and one shared with the Main Wing counts as a Main Wing post only — never in another Wing's list.
        const mainOnes = rowWings.filter((w) => mainNames.has(normW(w)));
        if (!mainOnes.length) continue;
        rowWings = mainOnes;
      }
      const anc = ancestryOf(index, level, r.location_id);
      // A real location whose parent chain is broken in the master (e.g. an
      // assembly with no district) — still a position, flagged for the data check.
      // (A District's parent is no longer a Lok Sabha — that level is retired — so a District is never flagged for it.)
      const hierarchyIncomplete = (level === "assembly" && !anc.district_id) || (level === "block" && !anc.assembly_id);
      allRows.push({
        level,
        level_label: LEVEL_LABEL[level],
        location_id: r.location_id,
        location_name: r.location_name,
        designation_id: r.designation_id,
        designation_name: r.designation_name,
        designation_wing: rowWings === (r.designation_wings || []) ? (r.designation_wing || null) : (rowWings[0] || null),
        designation_wings: rowWings,
        filled: r.filled,
        status: r.status || (r.filled ? "filled" : "vacant"),
        review_people: r.review_people || [],
        person_names: r.person_names,
        // The assigned person(s) of a FILED position (from the contact's own
        // designation assignment) — shown display-only on Designation Vacancies.
        holders: (r.people || []).map((p) => ({ contact_id: p.id, name: p.person_name, mobile: p.phone_number || null })),
        hierarchy_incomplete: hierarchyIncomplete,
        ...anc,
      });
    }
  }

  if (includeWingEngine) {
    const wd = await buildWingVacancyDataset(session, { wing: wingRecord?.name, level: f.level || undefined, status: "any" });
    for (const p of wd.vacancies) {
      if (!levels.includes(p.level)) continue;
      const row = fromWingPosition(p);
      // The Wing engine carries District / Assembly; the Zone above them comes from the location master.
      if (row.zone_id == null && row.district_id != null) {
        const a = ancestryOf(index, "district", row.district_id);
        row.zone_id = a.zone_id; row.zone_name = a.zone_name;
      }
      allRows.push(row);
    }
  }

  // 2) Structural scope — Wing, Level (already applied above) and area. The
  //    Designation options are exactly the designations present in this scope, so
  //    the dropdown and the list always follow the same rules.
  const inScope = (r) => {
    if (f.zoneId && r.zone_id !== f.zoneId) return false;
    if (f.lokSabhaId && r.lok_sabha_id !== f.lokSabhaId) return false;
    if (f.districtId && r.district_id !== f.districtId) return false;
    if (f.assemblyId && r.assembly_id !== f.assemblyId) return false;
    if (f.blockId && r.block_id !== f.blockId) return false;
    if (!wingMatch(r.designation_wings)) return false;
    if (f.wings.length && !(r.designation_wings || []).some((w) => f.wings.includes(w))) return false;
    return true;
  };
  const structural = allRows.filter(inScope);
  for (const r of structural) {
    const k = `${r.level}:${r.designation_id}`;
    if (seenDes.has(k)) continue;
    seenDes.add(k);
    designationOptions.push({ id: r.designation_id, name: r.designation_name, wing: r.designation_wing || null, wings: r.designation_wings || [], level: r.level, level_label: r.level_label });
  }
  // Options follow the FIXED vacancy list's order (Level, then the Rank frozen with the list — lib/vacancyDesignationList).
  const optRank = await fixedDesignationOrder();
  const optLevel = (l) => { const i = VACANCY_LEVELS.indexOf(l); return i < 0 ? 99 : i; };
  designationOptions.sort((a, b) => (optLevel(a.level) - optLevel(b.level)) || ((optRank.get(a.id) ?? 1e9) - (optRank.get(b.id) ?? 1e9)));
  // A Designation that is not valid for the current Wing / Level / area (e.g. left
  // over from before a parent filter changed) is ignored, never applied — so a stale
  // choice can't produce a wrong or empty list. The page clears it.
  let designationCleared = false;
  if (f.designationId && !designationOptions.some((d) => d.id === f.designationId)) { f.designationId = null; designationCleared = true; }
  const scoped = structural.filter((r) => !f.designationId || r.designation_id === f.designationId);

  const totalDesignations = scoped.length;
  const filledCount = scoped.filter((r) => r.status === "filled").length;
  const vacantCount = scoped.filter((r) => r.status === "vacant").length;
  const reviewCount = scoped.filter((r) => r.status === "review").length;

  // 3) ONE row per genuinely VACANT position (never duplicated per responsible
  //    person): the responsible people are listed on the row, each with their own
  //    reminder group. Who is responsible depends on the level AND on whether the
  //    vacant post is a Prabhari, a President or a Team post (vacancyResponsibility).
  const vacantRows = scoped.filter((r) => r.status === "vacant");
  const displayRows = [];
  const groupKeys = new Set();
  for (const r of vacantRows) {
    if (r.wing_responsible !== undefined) {
      // Other-Wing post — the responsible people of lib/otherWingStructure (one slot per required post, from the Wing engine).
      const wr = r.wing_responsible || { status: "not_assigned", slots: [], people: [] };
      const slots = wr.slots || [];
      const responsibles = (wr.people || []).map((h) => {
        const gk = groupKeyFor(h.contact_id);
        groupKeys.add(gk);
        const sl = slots.find((x) => (x.people || []).some((y) => y.contact_id === h.contact_id));
        return { contact_id: h.contact_id, name: h.name, role: h.designation, area: sl?.area || null, mobile: h.mobile || null, group_key: gk };
      });
      const missing = slots.filter((x) => x.status !== "assigned").map((x) => x.label);
      displayRows.push({
        ...r,
        responsibles,
        responsible_rule: wr.label || null,
        responsible_missing: missing,
        responsible_slots: slots.map((x) => ({
          label: x.label, area: x.area || null, note: x.status === "assigned" ? null : x.note,
          people: (x.people || []).map((h) => ({ contact_id: h.contact_id, name: h.name, designation: h.designation })),
        })),
        responsible_note: missing.length ? `Not assigned: ${missing.join(", ")}` : null,
        responsible_top_level: false,
      });
      continue;
    }
    const res = resolveResponsible(r.level, r.location_id, r.designation_name, index, holders);
    const responsibles = res.people.map((rp) => {
      const gk = groupKeyFor(rp.contact_id);
      groupKeys.add(gk);
      return { contact_id: rp.contact_id, name: rp.person_name, role: rp.role, area: rp.area, mobile: rp.mobile, group_key: gk };
    });
    displayRows.push({
      ...r,
      responsibles,
      responsible_rule: res.rule,
      // Required roles nobody holds — shown as "Not assigned", never replaced.
      responsible_missing: res.missing,
      // One entry per required role: "District President – <name(s)>" or not assigned.
      responsible_slots: res.slots.map((s) => ({
        label: s.label,
        area: s.area,
        people: s.people.map((h) => ({ contact_id: h.contact_id, name: h.person_name, designation: h.role })),
      })),
      responsible_note: res.missing.length ? `Not assigned: ${res.missing.join(", ")}` : null,
    });
  }

  // 3b) Profile photo of every responsible person (visual identification only), by their contact id.
  {
    const ids = [];
    for (const row of displayRows) {
      for (const rp of row.responsibles) ids.push(rp.contact_id);
      for (const sl of row.responsible_slots || []) for (const h of sl.people || []) ids.push(h.contact_id);
    }
    const photos = await contactPhotoMap(ids);
    for (const row of displayRows) {
      for (const rp of row.responsibles) rp.photo_url = photos.get(Number(rp.contact_id)) || null;
      for (const sl of row.responsible_slots || []) for (const h of sl.people || []) h.photo_url = photos.get(Number(h.contact_id)) || null;
    }
  }

  // 4) Attach reminder state per responsible (missing → pending default).
  const states = await getReminderStates([...groupKeys]);
  for (const row of displayRows) {
    for (const rp of row.responsibles) {
      const st = states.get(rp.group_key);
      rp.reminder_status = st?.status || "pending";
      rp.reminder_attempts = st?.attempts || 0;
      rp.last_reminder_at = st?.last_reminder_at || null;
    }
  }

  // 5) Reminder summary counts — over distinct responsible-person GROUPS.
  const groupStatus = new Map();
  for (const row of displayRows) {
    for (const rp of row.responsibles) {
      // A group's status is consistent (one record per group); take it once.
      if (!groupStatus.has(rp.group_key)) groupStatus.set(rp.group_key, rp.reminder_status);
    }
  }
  let remindersSent = 0, remindersPending = 0, remindersFailed = 0;
  for (const s of groupStatus.values()) {
    if (s === "sent") remindersSent++; else if (s === "failed") remindersFailed++; else remindersPending++;
  }

  // 6) Row-level filters (status + reminder + responsible) for the table only.
  let tableRows;
  if (f.status === "filled") {
    tableRows = scoped.filter((r) => r.status === "filled").map((r) => ({ ...r, responsibles: [], responsible_note: null }));
  } else if (f.status === "review") {
    tableRows = scoped.filter((r) => r.status === "review").map((r) => ({ ...r, responsibles: [], responsible_note: null }));
  } else if (f.status === "combined") {
    // ONE list of every position - Filled, Vacant (with responsible people / reminders) and
    // Needs-review - nothing hidden. The reminder / responsible filters, when set, narrow it to
    // the vacant posts they apply to.
    const vacantByKey = new Map(displayRows.map((r) => [`${r.level}:${r.location_id}:${r.designation_id}`, r]));
    tableRows = scoped.map((r) => {
      if (r.status === "vacant") return vacantByKey.get(`${r.level}:${r.location_id}:${r.designation_id}`) || r;
      return { ...r, responsibles: [], responsible_note: null };
    });
    if (f.reminderStatus !== "all") tableRows = tableRows.filter((r) => (r.responsibles || []).some((rp) => rp.reminder_status === f.reminderStatus));
    if (f.responsibleId) tableRows = tableRows.filter((r) => (r.responsibles || []).some((rp) => rp.contact_id === f.responsibleId));
  } else {
    // Default list = genuine vacancies; "all" also lists the needs-review positions.
    tableRows = f.status === "vacant" ? displayRows
      : [...displayRows, ...scoped.filter((r) => r.status === "review").map((r) => ({ ...r, responsibles: [], responsible_note: null }))];
    if (f.reminderStatus !== "all") tableRows = tableRows.filter((r) => (r.responsibles || []).some((rp) => rp.reminder_status === f.reminderStatus));
    if (f.responsibleId) tableRows = tableRows.filter((r) => (r.responsibles || []).some((rp) => rp.contact_id === f.responsibleId));
  }
  // One row per (level, location, designation) - never duplicated - in Designation Order/Rank:
  // level, then location, then the Designation Master rank (sort_order, then name) within a
  // location, whatever the status of each post.
  // The Designation Master's order: global Rank first (as the Designation Master lists them), then
  // sort_order, then name.
  // The fixed vacancy list's order (frozen with the list, independent of later Master Data changes).
  const rankOf = await fixedDesignationOrder();
  const levelIdx = (l) => { const i = VACANCY_LEVELS.indexOf(l); return i < 0 ? 99 : i; };
  const seenRow = new Set();
  tableRows = tableRows
    .filter((r) => { const k = `${r.level}:${r.location_id}:${r.designation_id}:${r.designation_wing || ""}`; if (seenRow.has(k)) return false; seenRow.add(k); return true; })
    .map((r, i) => ({ r, i }))
    .sort((a, b) =>
      levelIdx(a.r.level) - levelIdx(b.r.level)
      || String(a.r.location_name || "").localeCompare(String(b.r.location_name || ""))
      || (a.r.location_id - b.r.location_id)
      || ((rankOf.get(a.r.designation_id) ?? 1e9) - (rankOf.get(b.r.designation_id) ?? 1e9))
      || (a.i - b.i))
    .map((x) => x.r);
  // The Tree Map needs every post (it renders lazily per branch); the list keeps its display cap.
  const maxRows = Number.isInteger(filters.maxRows) && filters.maxRows > MAX_ROWS ? filters.maxRows : MAX_ROWS;
  const capped = tableRows.length > maxRows;
  tableRows = tableRows.slice(0, maxRows);

  // 7) Hierarchy drill-down: per (level × location) totals, for the current scope.
  const hierMap = new Map();
  for (const r of scoped) {
    const key = `${r.level}:${r.location_id}`;
    if (!hierMap.has(key)) {
      hierMap.set(key, {
        level: r.level, level_label: r.level_label, location_id: r.location_id, location_name: r.location_name,
        zone_name: r.zone_name, lok_sabha_name: r.lok_sabha_name, district_name: r.district_name, assembly_name: r.assembly_name, block_name: r.block_name,
        total: 0, filled: 0, vacant: 0, review: 0,
      });
    }
    const h = hierMap.get(key);
    h.total++; if (r.status === "filled") h.filled++; else if (r.status === "review") h.review = (h.review || 0) + 1; else h.vacant++;
  }
  const hierarchy = [...hierMap.values()].map((h) => ({ ...h, incomplete_pct: h.total ? Math.round((h.vacant / h.total) * 100) : 0 }))
    .sort((a, b) => b.vacant - a.vacant || a.location_name?.localeCompare(b.location_name || ""))
    .slice(0, 500);

  // 8) Responsible-person filter options (distinct, from the current vacancies).
  const respMap = new Map();
  for (const row of displayRows) {
    for (const rp of row.responsibles) {
      if (!respMap.has(rp.contact_id)) respMap.set(rp.contact_id, { contact_id: rp.contact_id, name: rp.name });
    }
  }

  // 9) Data quality — kept apart from vacancies so a mapping problem is never
  //    shown as a vacant position: holders with a missing/invalid location at
  //    their level, master designations with no valid level (no positions can be
  //    derived for them), and positions whose location chain is broken.
  const validLevels = ORG_LEVELS;
  const hasEnabled = (await query("SHOW COLUMNS FROM designations LIKE 'enabled'")).length > 0;
  const noLevel = await query(
    `SELECT id, name, level FROM designations
      WHERE (level IS NULL OR TRIM(level) = '' OR level NOT IN (${validLevels.map(() => "?").join(",")}))
        ${hasEnabled ? "AND (enabled = 1 OR enabled IS NULL)" : ""} AND ${activeDesignationSql("")}
      ORDER BY name`,
    validLevels
  );
  // Enabled Master Data designations with no usable organisational Level: they have no position to be filled or
  // vacant, so they are reported rather than silently missing. Designations of the District / Assembly / Block levels are simply
  // outside this State-level page and are not reported here.
  const notListed = await query(
    `SELECT id, name, level FROM designations
      WHERE (level IS NULL OR TRIM(level) = '' OR level NOT IN (${ORG_LEVELS.map(() => "?").join(",")}))
        ${hasEnabled ? "AND (enabled = 1 OR enabled IS NULL)" : ""} AND ${activeDesignationSql("")}
      ORDER BY name`,
    ORG_LEVELS
  );
  const scopedUnmapped = unmappedHolders.filter((u) => !f.designationId || u.designation_id === f.designationId);

  // Cascading location options (by type) for the filter dropdowns.
  const locByType = { zone: [], lok_sabha: [], district: [], assembly: [], block: [] };
  const TYPE_TO_KEY = { zone: "zone", lok_sabha: "lok_sabha", district: "district", assembly: "assembly", ward: "block" };
  for (const loc of index.values()) {
    const key = TYPE_TO_KEY[loc.type];
    if (key) locByType[key].push({ id: loc.id, name: loc.name, parent_id: loc.parent_id, sort_order: loc.sort_order });
  }
  // Lok Sabha follows its Master SEQUENCE (stored sort_order); the other types
  // keep alphabetical (their sort_order is always NULL, so name is the tiebreak).
  for (const k of Object.keys(locByType)) {
    locByType[k].sort((a, b) => {
      const ao = a.sort_order, bo = b.sort_order;
      if (ao != null && bo != null && ao !== bo) return ao - bo;
      if (ao != null && bo == null) return -1;
      if (ao == null && bo != null) return 1;
      return String(a.name).localeCompare(String(b.name));
    });
  }

  return {
    counts: {
      total: totalDesignations,
      filled: filledCount,
      vacant: vacantCount,
      review: reviewCount,
      incomplete_pct: totalDesignations ? Math.round((vacantCount / totalDesignations) * 100) : 0,
      reminders_sent: remindersSent,
      reminders_pending: remindersPending,
      reminders_failed: remindersFailed,
    },
    vacancies: tableRows,
    capped,
    wing_positions_skipped: wingPositionsSkipped,
    master_not_listed: notListed,
    designation_cleared: designationCleared,
    applied: { wing: f.wing, level: f.level, designation_id: f.designationId },
    hierarchy,
    data_quality: {
      unmapped_holders: scopedUnmapped,
      designations_without_level: noLevel,
      hierarchy_incomplete: scoped.filter((r) => r.hierarchy_incomplete).length,
    },
    filters: {
      // Keep the Designation Master order: options are already appended per level
      // (in level order) with designations in sort_order from incompleteDesignation
      // — re-sorting by name/level here would discard that authoritative order.
      designations: designationOptions,
      responsibles: [...respMap.values()].sort((a, b) => String(a.name).localeCompare(String(b.name))),
      locations: locByType,
      levels: VACANCY_LEVELS.map((l) => ({ key: l, label: LEVEL_LABEL[l] })),
      // Wing choices from the Wing master: Main Organisation first, then every
      // enabled Wing (one per name).
      wings: [{ key: "", label: "All Wings" }, { key: MAIN_WING_FILTER, label: wingMaster.find((w) => Number(w.is_main) === 1)?.name || "Main Organisation" },
        ...[...new Map(wingMaster.filter((w) => Number(w.is_main) !== 1 && (w.enabled == null || Number(w.enabled) === 1)).map((w) => [normW(w.name), w.name])).values()]
          .map((n) => ({ key: n, label: n }))],
    },
  };
}
