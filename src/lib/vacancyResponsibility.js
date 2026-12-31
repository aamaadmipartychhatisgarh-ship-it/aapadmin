import { query } from "@/lib/db";
import { ensureContactDesignationsSchema, effectiveWingSql, WING_COLLATE } from "@/lib/contactDesignations";
import { ensureContactWingsSchema } from "@/lib/contactWings";
import { ensureDesignationLevelColumn } from "@/lib/designationLevels";
import { effectiveZoneSql } from "@/lib/assignmentRules";
import { ensureLocationSortOrder } from "@/lib/locationOrder";
import { notWrongNumberClause, notPendingClause } from "@/lib/contactExtras";
import { vacancyDesignationList } from "@/lib/vacancyDesignationList";
import { ensureHierarchySchema } from "@/lib/politicalHierarchy";

// VACANCY RESPONSIBILITY — who must fill a vacant organizational designation.
//
// Derived AUTOMATICALLY from the real State → Lok Sabha → District → Assembly →
// Block hierarchy (locations.parent_id) and the actual Designation Master
// assignments (contact_designations). The rule depends on the vacancy's LEVEL and
// on the ROLE of the vacant designation (Prabhari, President, or a Team post):
//
//   Vacancy                     →  Responsible                                  at
//   -------------------------      -------------------------------------------  -----------------
//   State (any post)            →  State Prabhari                               State
//   Lok Sabha Prabhari          →  State President                             State
//   Lok Sabha President         →  State President                             State
//   Lok Sabha Team              →  Lok Sabha Prabhari + Lok Sabha President     same Lok Sabha
//   District Prabhari           →  State President                             State   (Lok Sabha level retired)
//   District President          →  State President                             State   (Lok Sabha level retired)
//   District Team               →  District Prabhari + District President       same District
//   Assembly Prabhari           →  District Prabhari                            parent District
//   Assembly President          →  District President                           parent District
//   Assembly Team               →  Assembly Prabhari + Assembly President       same Assembly
//   Block (Prabhari)            →  Assembly Prabhari                            parent Assembly
//   Block (President)           →  Assembly President                           parent Assembly
//   Block Team                  →  Assembly Prabhari + Assembly President       parent Assembly
//   Lok Sabha Upadhyaksh        →  Lok Sabha Prabhari + Lok Sabha President     the post's Lok Sabha  (any level)
//   (District Upadhyaksh is an ordinary District team post: District Prabhari + District President — Main Wing mapping v0.1.606.)
//   Sangathan Mantri posts are team posts at their level (Lok Sabha / District / Assembly Prabhari + President of the same unit).
//
// MAIN WING: the responsible people are the holders of the MAIN Wing's leadership posts — an assignment counts only when its
// effective Wing (contactDesignations.effectiveWingSql: the Wing saved on the assignment, else the contact's matching Wing tag,
// else the master's unambiguous mapping) is the Main Wing (wings.is_main). Someone holding "District President" under the Youth
// Wing is never made responsible for a Main Wing vacancy; an assignment whose Wing is ambiguous is not guessed (the slot shows
// "Not assigned"). Other Wings' President / Prabhari / General Secretary posts keep the Wing engine's own hierarchy.
//
// President and Prabhari lines are never mixed. Every responsible person is read
// from Contacts (their real name + the designation they actually hold). A required
// role nobody holds is reported as missing — never filled in with someone else.

// The location-master `type` for each vacancy team level (block = ward).
const LEVEL_TYPE = { zone: "zone", lok_sabha: "lok_sabha", district: "district", assembly: "assembly", block: "ward" };
const LEVEL_LABEL = { state: "State", zone: "Zone", lok_sabha: "Lok Sabha", district: "District", assembly: "Assembly", block: "Block" };
const KIND_LABEL = { prabhari: "Prabhari", president: "President", working_president: "Working President" };

// ---- Role of a designation -------------------------------------------------------
// The designation's LEVEL comes from the Designation Master (`level` column); its
// name only says which leadership role it is. The level words and honorifics are
// stripped, and what remains must be EXACTLY the role — so "Vice President",
// "Sah Prabhari", "Mahila Wing President" or "Secretary" are Team posts.
const LEVEL_WORDS = /\b(state|pradesh|zone|lok ?sabha|district|zila|jila|assembly|vidhan ?sabha|vidhansbha|vidhansbaha|block|ji)\b|ज़ोन|जोन|प्रदेश|लोकसभा|लोक सभा|जिला|ज़िला|विधानसभा|विधान सभा|ब्लॉक|जी/g;
const ROLE_NAMES = {
  prabhari: ["prabhari", "प्रभारी"],
  president: ["president", "adhyaksh", "adhyaksha", "president adhyaksh", "अध्यक्ष"],
  working_president: ["working president", "karyakari adhyaksh", "karyakari adhyaksha", "karyakari president", "कार्यकारी अध्यक्ष"],
};

// "prabhari" | "president" | "working_president" | "team"
export function designationRole(name) {
  const rest = String(name || "").toLowerCase()
    .replace(/[\/,.\-()]+/g, " ")
    .replace(LEVEL_WORDS, " ")
    .replace(/\s+/g, " ").trim();
  for (const [kind, names] of Object.entries(ROLE_NAMES)) if (names.includes(rest)) return kind;
  return "team";
}

// ---- Rules ------------------------------------------------------------------------
// For a vacancy (level, role) → the responsible roles, each as [level, kind]. The
// responsible area is the vacancy location itself (same level) or its ancestor of
// that level; "state" is the single state-wide area.
const BOTH = (lvl) => [[lvl, "prabhari"], [lvl, "president"]];
// State Working President is retired (replaced by State Treasurer, v0.1.745), so the State President alone is responsible.
const STATE_PRESIDENTS = [["state", "president"]];
const RULES = {
  state: { prabhari: [["state", "prabhari"]], president: [["state", "prabhari"]], team: [["state", "prabhari"]] },
  zone: { prabhari: STATE_PRESIDENTS, president: STATE_PRESIDENTS, team: BOTH("zone") },
  lok_sabha: { prabhari: STATE_PRESIDENTS, president: STATE_PRESIDENTS, team: BOTH("lok_sabha") },
  // Lok Sabha-level designations are retired (lib/designationRetired): District leadership answers to the State Presidents.
  district: { prabhari: STATE_PRESIDENTS, president: STATE_PRESIDENTS, team: BOTH("district") },
  assembly: { prabhari: [["district", "prabhari"]], president: [["district", "president"]], team: BOTH("assembly") },
  block: { prabhari: [["assembly", "prabhari"]], president: [["assembly", "president"]], team: BOTH("assembly") },
};

const roleLabel = ([lvl, kind]) => `${LEVEL_LABEL[lvl]} ${KIND_LABEL[kind]}`;

// Named exceptions to the level rules above — ONLY these designations, wherever the Designation Master places
// them: Lok Sabha Upadhyaksh and District Upadhyaksh are appointed by the Lok Sabha Prabhari + Lok Sabha
// President of the post's own Lok Sabha (the vacancy unit's Lok Sabha ancestor), not by the Assembly / District
// leadership their level would otherwise give. Matched on the full designation name (English / Hindi spellings);
// every other designation keeps its level rule.
const UPADHYAKSH = "(upadhyaksh|upadhyaksha|upadyaksh|upadyaksha|उपाध्यक्ष)";
const LOK_SABHA_APPOINTED = [
  new RegExp(`^(lok ?sabha|लोकसभा|लोक सभा) ${UPADHYAKSH}$`),
];
function normName(name) {
  return String(name || "").toLowerCase().replace(/[\/,.\-()]+/g, " ").replace(/\s+/g, " ").trim();
}
export function lokSabhaAppointed(designationName) {
  const n = normName(designationName);
  return LOK_SABHA_APPOINTED.some((re) => re.test(n));
}

// The rule for one vacancy: { role, required: [[level, kind]...], label }.
export function responsibilityRule(level, designationName) {
  const levelRules = RULES[level];
  if (!levelRules) return { role: null, required: [], label: "—" };
  // Lok Sabha Upadhyaksh / District Upadhyaksh -> Lok Sabha Prabhari + Lok Sabha President (see above). A State-level
  // post has no Lok Sabha above it, so the exception applies from the Lok Sabha level down.
  if (level !== "state" && lokSabhaAppointed(designationName)) {
    const required = BOTH("lok_sabha");
    return { role: "team", required, label: required.map(roleLabel).join(" + ") };
  }
  let role = designationRole(designationName);
  // A Working President is only a leadership role at State; elsewhere it is a team post.
  if (role === "working_president") role = level === "state" ? "president" : "team";
  const required = levelRules[role];
  return { role, required, label: required.map(roleLabel).join(" + ") };
}

// The levels scanned for vacancies that have a responsibility rule.
export const TEAM_LEVELS = ["zone", "lok_sabha", "district", "assembly", "block"];

// The person's location id AT a responsible level, derived up the district chain
// for lok_sabha (mirrors incompleteDesignations' LEVEL_ID_EXPR).
const RESP_LOC_EXPR = {
  zone: effectiveZoneSql("c"),
  lok_sabha: "COALESCE(c.lok_sabha_id, lls.id)",
  district: "c.district_id",
  assembly: "c.assembly_id",
};

// Load the full location index once: id → { id, name, type, parent_id }.
export async function loadLocationIndex() {
  await ensureLocationSortOrder();
  await ensureHierarchySchema();
  // Districts now sit directly under their Zone; the Lok Sabha a district belonged to (party Lok Sabha level only)
  // is kept in lok_sabha_parent_id.
  const rows = await query("SELECT id, name, type, parent_id, sort_order, lok_sabha_parent_id FROM locations");
  const map = new Map();
  for (const r of rows) map.set(r.id, { id: r.id, name: r.name, type: r.type, parent_id: r.parent_id, sort_order: r.sort_order, ls_parent: r.lok_sabha_parent_id ?? null });
  return map;
}

// Walk up parent_id and return the ancestor of a given master type (or null).
function ancestorOfType(index, locId, type) {
  let cur = index.get(locId);
  let guard = 0;
  while (cur && guard++ < 12) {
    if (cur.type === type) return cur;
    if (type === "lok_sabha" && cur.type === "district" && cur.ls_parent != null && index.get(cur.ls_parent)) return index.get(cur.ls_parent);
    cur = cur.parent_id != null ? index.get(cur.parent_id) : null;
  }
  return null;
}

// Full ancestry names for a location id (block=ward), used to render and filter
// the vacancy row across every hierarchy column.
export function ancestryOf(index, level, locId) {
  const selfType = LEVEL_TYPE[level];
  const out = {
    zone_id: null, zone_name: null,
    lok_sabha_id: null, lok_sabha_name: null,
    district_id: null, district_name: null,
    assembly_id: null, assembly_name: null,
    block_id: null, block_name: null,
  };
  if (level === "state") return out;
  const self = index.get(locId);
  if (!self) return out;
  const put = (t) => {
    const n = t === selfType ? self : ancestorOfType(index, locId, t);
    return n ? { id: n.id, name: n.name } : { id: null, name: null };
  };
  const zn = put("zone"); out.zone_id = zn.id; out.zone_name = zn.name;
  const ls = put("lok_sabha"); out.lok_sabha_id = ls.id; out.lok_sabha_name = ls.name;
  const di = put("district"); out.district_id = di.id; out.district_name = di.name;
  const as = put("assembly"); out.assembly_id = as.id; out.assembly_name = as.name;
  const bl = put("ward"); out.block_id = bl.id; out.block_name = bl.name;
  return out;
}

// Load every current holder of a leadership designation (Prabhari / President /
// Working President) at State, District and Assembly, bucketed by
// "level:kind" → locationId → [{ contact_id, person_name, mobile, role }]. `role`
// is the designation the person ACTUALLY holds (Designation Master name). Read
// live from the assignments, so filling/removing a leader updates it at once.
// Wrong-number / unapproved contacts are skipped, as they are for vacancies.
export async function loadResponsibleHolders() {
  // The assignment table + the designation `level` column must exist before we can
  // read holders (this runs before fetchIncompleteDesignation, which also ensures
  // them). Idempotent + cached, so it's a no-op once created.
  await ensureContactDesignationsSchema();
  await ensureContactWingsSchema();
  await ensureDesignationLevelColumn(query);
  const live = (await notWrongNumberClause("c")) + (await notPendingClause("c"));
  // The Main Wing's names (Wing master is_main), plus the plain "Main" / "Main Organisation" spellings.
  const mainNames = new Set((await query("SELECT name FROM wings WHERE is_main = 1").catch(() => [])).map((w) => normName(w.name)));
  const isMainWing = (w) => w != null && (mainNames.has(normName(w)) || /^main(\s+organi[sz]ations?)?$/i.test(String(w).trim()));
  // The leadership posts are recognised from the FIXED vacancy list (its frozen names / levels — lib/vacancyDesignationList), so a
  // designation renamed or moved in Master Data later keeps its responsibility exactly as the Vacancies list shows it.
  await vacancyDesignationList();
  await ensureHierarchySchema();
  const holders = new Map();
  // (No Lok Sabha level: Lok Sabha-level designations are retired — lib/designationRetired — and no rule refers to them.)
  for (const level of ["state", "zone", "district", "assembly"]) {
    // eslint-disable-next-line no-await-in-loop
    const rows = await query(
      `SELECT ${level === "state" ? "0" : RESP_LOC_EXPR[level]} AS loc_id, c.id AS contact_id, c.person_name, c.phone_number, vdl.name AS dname,
              ${effectiveWingSql("cd", "d")} AS eff_wing,
              (EXISTS (SELECT 1 FROM designation_wings mdw JOIN wings mw ON mw.is_main = 1 AND ${WING_COLLATE("mw.name")} = ${WING_COLLATE("mdw.wing")}
                        WHERE mdw.designation_id = cd.designation_id)
               OR EXISTS (SELECT 1 FROM wings mw2 WHERE mw2.is_main = 1 AND ${WING_COLLATE("mw2.name")} = ${WING_COLLATE("NULLIF(TRIM(d.wing), '')")})) AS main_mapped
         FROM contacts c
         JOIN contact_designations cd ON cd.contact_id = c.id
         JOIN vacancy_designation_list vdl ON vdl.designation_id = cd.designation_id AND vdl.level = ?
         LEFT JOIN designations d ON d.id = cd.designation_id
         LEFT JOIN locations ld ON ld.id = c.district_id
         LEFT JOIN locations lls ON lls.id = COALESCE(ld.lok_sabha_parent_id, ld.parent_id) AND lls.type = 'lok_sabha'
        WHERE 1=1 ${live}
        ORDER BY c.person_name`,
      [level]
    );
    for (const r of rows) {
      const kind = designationRole(r.dname);
      if (kind === "team" || r.loc_id == null) continue;
      // A Main Wing leader: the assignment's effective Wing is Main — or it is not determinable (a designation mapped to several
      // Wings, none saved for this person) and the designation's own mapping includes the Main Wing: the vacancy calculation
      // already counts such a holder as filling the Main post, so responsibility treats them the same. Held under another Wing → not.
      if (!(isMainWing(r.eff_wing) || (r.eff_wing == null && Number(r.main_mapped) === 1))) continue;
      const key = `${level}:${kind}`;
      if (!holders.has(key)) holders.set(key, new Map());
      const byLoc = holders.get(key);
      const loc = Number(r.loc_id);
      if (!byLoc.has(loc)) byLoc.set(loc, []);
      byLoc.get(loc).push({ contact_id: r.contact_id, person_name: r.person_name, mobile: r.phone_number || null, role: r.dname });
    }
  }
  return holders;
}

// Resolve the responsible person(s) for a vacancy of `designationName` at
// (level, locationId). Returns:
//   { people: [{ contact_id, person_name, mobile, role, area }], missing: [role labels],
//     slots: [{ label, area, people }], rule }
// `slots` has one entry per required role (in rule order) with the people found
// for it; `missing` lists each required role nobody holds in the responsible area
// (or whose area is missing from the hierarchy) — shown as "Not assigned", never guessed.
export function resolveResponsible(level, locationId, designationName, index, holders) {
  const rule = responsibilityRule(level, designationName);
  const people = [];
  const missing = [];
  const slots = [];
  const seen = new Set();
  for (const req of rule.required) {
    const [lvl, kind] = req;
    let area = null;
    if (lvl === "state") area = { id: 0, name: "State" };
    else {
      const a = ancestorOfType(index, locationId, LEVEL_TYPE[lvl]);
      if (a) area = { id: a.id, name: a.name };
    }
    const found = area ? (holders.get(`${lvl}:${kind}`)?.get(area.id) || []) : [];
    slots.push({ label: roleLabel(req), area: area?.name ?? null, people: found.map((h) => ({ ...h, area: area.name })) });
    if (!found.length) { missing.push(roleLabel(req)); continue; }
    for (const h of found) {
      if (seen.has(h.contact_id)) continue;
      seen.add(h.contact_id);
      people.push({ ...h, area: area.name });
    }
  }
  return { people, missing, slots, rule: rule.label };
}
