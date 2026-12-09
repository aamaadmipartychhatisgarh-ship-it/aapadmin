// Shared people-filter for the calling pipeline (Contacts list + Distribution),
// so the SAME zone/designation selection returns the SAME people as the Workers
// page. A person's truth lives on their WORKER row (full geography + all roles as
// free text in `position`); a contact carries only a single primary
// designation_id and sometimes drifted geography. So we filter each contact by
// its LINKED worker's attributes (person-aware), falling back to the contact's
// own columns only when it has no worker link.
//
// Geography roll-up and designation matching here are identical to the Workers
// route (zone/Lok Sabha roll up through the location tree; a designation matches
// if it appears anywhere in the multi-value position text). Requires the query to
// LEFT JOIN workers w ON w.id = c.worker_id (see `needsWorkerJoin`).

import { effectiveWingSql } from "@/lib/contactDesignations";
import { effectiveZoneSql } from "@/lib/assignmentRules";

const ids = (v) => {
  const arr = Array.isArray(v) ? v : String(v ?? "").split(",");
  return [...new Set(arr.map((x) => parseInt(String(x).trim(), 10)).filter((n) => Number.isInteger(n) && n > 0))];
};

// Geography predicate on the CONTACT's own location — what the Contact List shows in its Zone / Lok Sabha / District /
// Assembly columns and what Edit changes, and the SAME rules Zone Contacts uses, so Admin and Zone Contacts always return
// the same contacts for the same filters:
//   Zone      → the contact's Zone (lib/assignmentRules effectiveZoneSql: own Zone, else its District's / Assembly's /
//               Lok Sabha's Zone);
//   Lok Sabha → own Lok Sabha, or a District / Assembly inside it;   District → own District;   Assembly → own Assembly.
// Lok Sabha, District and Assembly accept one id or a list (any of them).
function geoParts(alias, { zone_id, lok_sabha_id, district_id, assembly_ids }) {
  const a = alias ? `${alias}.` : "";
  const parts = [];
  const params = [];
  if (zone_id) {
    parts.push(`${effectiveZoneSql(alias || "c")} = ?`);
    params.push(zone_id);
  }
  const ls = ids(lok_sabha_id);
  if (ls.length) {
    const ph = ls.map(() => "?").join(",");
    parts.push(`(
      ${a}lok_sabha_id IN (${ph})
      OR ${a}district_id IN (SELECT id FROM locations WHERE type='district' AND parent_id IN (${ph}))
      OR ${a}assembly_id IN (
        SELECT x.id FROM locations x
        JOIN locations d ON d.id = x.parent_id AND d.type='district'
        WHERE d.parent_id IN (${ph}))
    )`);
    params.push(...ls, ...ls, ...ls);
  }
  const ds = ids(district_id);
  if (ds.length) { parts.push(`${a}district_id IN (${ds.map(() => "?").join(",")})`); params.push(...ds); }
  if (assembly_ids?.length) {
    parts.push(`${a}assembly_id IN (${assembly_ids.map(() => "?").join(",")})`);
    params.push(...assembly_ids);
  }
  return { parts, params };
}

// Designation predicate against a worker's free-text `position` (multi-role): a
// contact matches if ANY selected designation's name appears in the position.
function workerDesignationPart(designation_ids) {
  if (!designation_ids?.length) return null;
  const each = designation_ids.map(
    () => `FIND_IN_SET((SELECT name FROM designations WHERE id = ?), REPLACE(w.position, ', ', ','))`
  );
  return { clause: `(${each.join(" OR ")})`, params: [...designation_ids] };
}

// Build the person-aware WHERE fragment for contacts (alias c). Returns an
// " AND (…)" string + params, and whether a workers join is required.
export function buildContactPersonFilter({ zone_id, lok_sabha_id, district_id, assembly_ids, designation_ids, wings } = {}) {
  const geo = { zone_id, lok_sabha_id, district_id, assembly_ids };
  const wingList = Array.isArray(wings) ? wings.filter(Boolean) : [];

  // Designation / Wing search, matched against the contact's OWN assignment rows (contact_designations), each of
  // which is one Designation held under one Wing (effectiveWingSql — the same rule the list and exports display):
  //   • Designation only → a row holds one of the selected designations (any Wing).
  //   • Wing only        → a row is held under one of the selected Wings. A contact with NO designation rows
  //                        still matches by its saved Wing tag (contact_wings).
  //   • Both             → ONE row matches both: the selected designation held under the selected Wing — never
  //                        "designation in one row, wing in another".
  // EXISTS keeps one result per contact however many rows match (no duplicate rows from a JOIN).
  const hasDes = designation_ids?.length > 0;
  const hasWing = wingList.length > 0;
  const desExists = (hasDes || hasWing)
    ? (() => {
        const conds = [];
        const params = [];
        if (hasDes) {
          conds.push(`cd.designation_id IN (${designation_ids.map(() => "?").join(",")})`);
          params.push(...designation_ids);
        }
        if (hasWing) {
          conds.push(`${effectiveWingSql("cd", "dw")} IN (${wingList.map(() => "?").join(",")})`);
          params.push(...wingList);
        }
        const join = hasWing ? "JOIN designations dw ON dw.id = cd.designation_id" : "";
        const clauses = [`EXISTS (SELECT 1 FROM contact_designations cd ${join} WHERE cd.contact_id = c.id AND ${conds.join(" AND ")})`];
        if (hasWing && !hasDes) {
          clauses.push(`(NOT EXISTS (SELECT 1 FROM contact_designations cdn WHERE cdn.contact_id = c.id)
            AND EXISTS (SELECT 1 FROM contact_wings cwf WHERE cwf.contact_id = c.id AND cwf.wing IN (${wingList.map(() => "?").join(",")})))`);
          params.push(...wingList);
        }
        return { clause: clauses.length > 1 ? `(${clauses.join(" OR ")})` : clauses[0], params };
      })()
    : null;
  // Legacy fallbacks (worker position text / contacts.designation_id) carry NO saved Wing, so they apply only to
  // contacts with no designation rows of their own, and never when a Wing is selected: a Wing (Main included) is
  // only ever matched from a saved relationship, never assumed.
  const legacyWingOk = hasWing ? { sql: "1 = 0", params: [] } : null;

  // GEOGRAPHY — always the contact's OWN location (geoParts above), for linked and unlinked contacts alike. (It used to
  // read a linked worker's location instead, which could differ from the contact's — so the Admin list and Zone Contacts
  // returned different people for the same filters.)
  const cGeo = geoParts("c", geo);
  const conds = [...cGeo.parts];
  const params = [...cGeo.params];
  let needsWorkerJoin = false;

  // DESIGNATION / WING — the contact's OWN designation set (contact_designations) is authoritative. Only a contact with NO
  // designations of its own falls back to a legacy source: its linked worker's position text, else contacts.designation_id.
  if (desExists) {
    const parts = [desExists.clause];
    params.push(...desExists.params);
    const wDes = workerDesignationPart(designation_ids);
    if (hasDes) {
      const fb = [];
      if (wDes) { fb.push(`(c.worker_id IS NOT NULL AND ${wDes.clause})`); params.push(...wDes.params); needsWorkerJoin = true; }
      fb.push(`(c.worker_id IS NULL AND c.designation_id IN (${designation_ids.map(() => "?").join(",")}))`);
      params.push(...designation_ids);
      parts.push(`(NOT EXISTS (SELECT 1 FROM contact_designations cdx WHERE cdx.contact_id = c.id) AND (${fb.join(" OR ")})${legacyWingOk ? ` AND ${legacyWingOk.sql}` : ""})`);
      if (legacyWingOk) params.push(...legacyWingOk.params);
    }
    conds.push(`(${parts.join(" OR ")})`);
  }

  if (conds.length === 0) return { where: "", params: [], needsWorkerJoin: false };
  return { where: ` AND ${conds.join(" AND ")}`, params, needsWorkerJoin };
}
