// Shared helpers for standing assignment rules ("daily beats").
//
// A rule matches a slice of contacts by designation(s) + geography, mirroring
// the Contacts page filters. buildRuleMatch() turns a rule row into the SQL
// predicate (AND …) that selects the contacts it targets, so the top-up and
// the preview count stay in lockstep.

import { query } from "@/lib/db";

// Whether contacts.assigned_at exists yet (added by add-assignment-rules-schema).
// Cached so we don't hit information_schema on every assignment.
let assignedAtPromise;
export async function contactsHaveAssignedAt() {
  if (!assignedAtPromise) {
    assignedAtPromise = query(
      `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'contacts' AND COLUMN_NAME = 'assigned_at'`
    ).then((r) => Number(r[0]?.n || 0) > 0).catch(() => { assignedAtPromise = undefined; return false; });
  }
  return assignedAtPromise;
}

// Whether contacts.assigned_by_user_id exists yet (added by add-assigned-by).
// Cached like contactsHaveAssignedAt so we don't re-query information_schema.
let assignedByPromise;
export async function contactsHaveAssignedBy() {
  if (!assignedByPromise) {
    assignedByPromise = query(
      `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'contacts' AND COLUMN_NAME = 'assigned_by_user_id'`
    ).then((r) => Number(r[0]?.n || 0) > 0).catch(() => { assignedByPromise = undefined; return false; });
  }
  return assignedByPromise;
}

export function parseIds(csv) {
  if (!csv) return [];
  return [...new Set(String(csv).split(",").map((s) => parseInt(s, 10)).filter((n) => Number.isInteger(n) && n > 0))];
}

// A CONTACT'S ZONE — ONE rule for the whole system (Admin Contact List Zone filter + Zone column, Zone Contacts, the
// Workspace pool, self-assign, designation-wise routing): the contact's OWN Zone; else the Zone of its District; else of
// its Assembly; else (older rows only) of its stored Lok Sabha; else of its Block (location tree: block → assembly → district
// → Zone; older districts still under a Lok Sabha are walked through it). Read from the contact row at
// query time, so an edit moves the contact to the new Zone at once. `alias` "" = the bare `contacts` table.
export function effectiveZoneSql(alias = "c") {
  const a = alias || "contacts";
  return `COALESCE(${a}.zone_id, ${zoneAncestorSql(`${a}.district_id`, "district", "zd")}, ${zoneAncestorSql(`${a}.assembly_id`, "assembly", "zx")},
    ${zoneAncestorSql(`${a}.lok_sabha_id`, "lok_sabha", "zl")}, ${zoneAncestorSql(`${a}.ward_id`, "ward", "zw")})`;
}

// The Zone a location sits in, found by walking UP its real parent chain (up to 4 levels: ward → assembly → district →
// Zone, or one more for an older district still under a Lok Sabha). The tree is not always complete: a district can hang DIRECTLY under its Zone (seeded "orphan"
// districts, or a Lok Sabha that was never created), and an assembly / ward then also skips a level. The old fixed-shape
// rule (district → Lok Sabha → Zone only) returned NO Zone for those, so their contacts vanished from Zone Contacts and the
// Contact List's Zone filter while the caller still held and called them (My Calls). `p` = unique alias prefix.
function zoneAncestorSql(col, type, p) {
  return `(SELECT CASE WHEN ${p}1.type = 'zone' THEN ${p}1.id WHEN ${p}2.type = 'zone' THEN ${p}2.id
                       WHEN ${p}3.type = 'zone' THEN ${p}3.id WHEN ${p}4.type = 'zone' THEN ${p}4.id END
             FROM locations ${p}0
             LEFT JOIN locations ${p}1 ON ${p}1.id = ${p}0.parent_id
             LEFT JOIN locations ${p}2 ON ${p}2.id = ${p}1.parent_id
             LEFT JOIN locations ${p}3 ON ${p}3.id = ${p}2.parent_id
             LEFT JOIN locations ${p}4 ON ${p}4.id = ${p}3.parent_id
            WHERE ${p}0.id = ${col} AND ${p}0.type = '${type}')`;
}

// Constrain contacts to a Zone (the rule above). Returns { where, params } (an AND-fragment), or no condition when no
// zone is given. `zoneId` may also be a LIST of Zone ids (a user with several Zones): the contact must be in ANY of them.
// A list that holds no valid id matches NOTHING (never "no condition"), so an empty Zone list can never widen access.
export function zoneMatch(zoneId, alias = "c") {
  if (Array.isArray(zoneId)) {
    const ids = [...new Set(zoneId.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) return { where: " AND 1 = 0", params: [] };
    if (ids.length === 1) return { where: ` AND ${effectiveZoneSql(alias)} = ?`, params: ids };
    return { where: ` AND ${effectiveZoneSql(alias)} IN (${ids.map(() => "?").join(",")})`, params: ids };
  }
  if (!zoneId) return { where: "", params: [] };
  return { where: ` AND ${effectiveZoneSql(alias)} = ?`, params: [zoneId] };
}

// Combine several rules into one boolean expression: a contact is "daily" if it
// matches ANY of them. Returns { sql, params } where sql is `(...) OR (...)`
// (or "0" when there are no rules). A rule with no filters matches everything.
export function buildRulesOrMatch(rules, alias = "c") {
  const groups = [];
  const params = [];
  for (const r of rules) {
    const m = buildRuleMatch(r, alias);
    const inner = m.where.trim().replace(/^AND\s+/, "");
    groups.push(inner ? `(${inner})` : "(1=1)");
    params.push(...m.params);
  }
  if (groups.length === 0) return { sql: "0", params: [] };
  return { sql: groups.join(" OR "), params };
}

// Returns { where, params } — a chunk of AND conditions against contacts alias `c`.
export function buildRuleMatch(rule, alias = "c") {
  const c = `${alias}.`;
  let where = "";
  const params = [];

  const desig = parseIds(rule.designation_ids);
  if (desig.length) {
    where += ` AND ${c}designation_id IN (${desig.map(() => "?").join(",")})`;
    params.push(...desig);
  }
  if (rule.zone_id) {
    // districts directly under the zone, or under a lok_sabha under the zone
    where += ` AND ${c}district_id IN (
      SELECT d.id FROM locations d WHERE d.type = 'district'
        AND (d.parent_id = ?
             OR d.parent_id IN (SELECT ls.id FROM locations ls WHERE ls.type = 'lok_sabha' AND ls.parent_id = ?)))`;
    params.push(rule.zone_id, rule.zone_id);
  }
  // Lok Sabha is no longer a political location: new / edited rules never carry it. A rule that ALREADY stores one keeps
  // its meaning (contacts of the districts that were under that Lok Sabha) instead of silently widening to the whole
  // state: those districts are now under their Zone, with the former Lok Sabha kept in lok_sabha_parent_id (or, before
  // the hierarchy import, still as their parent).
  if (rule.lok_sabha_id) {
    where += ` AND ${c}district_id IN (SELECT id FROM locations WHERE type = 'district' AND (parent_id = ? OR lok_sabha_parent_id = ?))`;
    params.push(rule.lok_sabha_id, rule.lok_sabha_id);
  }
  if (rule.district_id) { where += ` AND ${c}district_id = ?`; params.push(rule.district_id); }
  if (rule.assembly_id) { where += ` AND ${c}assembly_id = ?`; params.push(rule.assembly_id); }

  return { where, params };
}

// The NAME of a contact's Zone (the rule above) — the Zone column of the Contact List / exports / contact card, so the
// Zone shown is always the Zone the filters and Zone Contacts use.
export const zoneNameSql = (alias = "c") => `(SELECT zn.name FROM locations zn WHERE zn.id = ${effectiveZoneSql(alias)})`;
