// Designations removed from the software. They no longer appear in any designation list / dropdown (/api/designations),
// filter, vacancy or count, and cannot be newly assigned to a contact (syncContactDesignations drops them unless the
// contact already holds it). The Designation Master rows and every existing contact record are kept untouched —
// nothing is deleted or unassigned.
//   • "Block General Secretary" (by name)
//   • every Lok Sabha-level designation (designations.level = 'lok_sabha', or a name starting "Lok Sabha …")
//   • "Chunav Prabhari" and "Chunav Sah Prabhari" (any level / Wing; also written "Sah-Prabhari", "Sahprabhari", or in
//     Hindi चुनाव प्रभारी / चुनाव सह प्रभारी)
//   • "State Working President" (v0.1.745 — replaced by State Treasurer, which takes its rank in the Designation Master)
const RETIRED = [/^block general secretary(\s*,\s*.*wing)?$/i, /^lok\s*sabha\b/i,
  /^(chunav|चुनाव)\s*((sah|सह)[\s-]*)?(prabhari|प्रभारी)(\s*,\s*.*wing)?$/i,
  /^state working president(\s*,\s*.*wing)?$/i];
export const RETIRED_LEVELS = ["lok_sabha"];

export function isRetiredDesignationName(name) {
  const n = String(name || "").trim().replace(/\s+/g, " ");
  return RETIRED.some((re) => re.test(n));
}

// A designation row ({ name, level }) that is retired.
export function isRetiredDesignation(d) {
  if (!d) return false;
  return RETIRED_LEVELS.includes(String(d.level || "").trim().toLowerCase()) || isRetiredDesignationName(d.name);
}

// SQL predicate: the designation aliased `a` is ACTIVE (not retired). Use in every designation list / filter / count.
export function activeDesignationSql(a = "d") {
  const p = a ? `${a}.` : "";
  return `(COALESCE(${p}level,'') NOT IN (${RETIRED_LEVELS.map((l) => `'${l}'`).join(",")})
    AND TRIM(${p}name) NOT REGEXP '^[Ll][Oo][Kk][[:space:]]*[Ss][Aa][Bb][Hh][Aa]([^[:alnum:]]|$)'
    AND TRIM(${p}name) NOT REGEXP '^[Bb]lock [Gg]eneral [Ss]ecretary([[:space:]]*,.*[Ww]ing)?$'
    AND TRIM(${p}name) NOT REGEXP '^([Cc][Hh][Uu][Nn][Aa][Vv]|चुनाव)[[:space:]]*(([Ss][Aa][Hh]|सह)[[:space:]-]*)?([Pp][Rr][Aa][Bb][Hh][Aa][Rr][Ii]|प्रभारी)([[:space:]]*,.*[Ww][Ii][Nn][Gg])?$'
    AND TRIM(${p}name) NOT REGEXP '^[Ss][Tt][Aa][Tt][Ee][[:space:]]+[Ww][Oo][Rr][Kk][Ii][Nn][Gg][[:space:]]+[Pp][Rr][Ee][Ss][Ii][Dd][Ee][Nn][Tt]([[:space:]]*,.*[Ww][Ii][Nn][Gg])?$')`;
}

// REVIEW LIST (SELECT only — nothing is changed, unassigned or deleted): every contact that still holds a retired designation,
// either as an assignment (contact_designations) or as the legacy single designation_id on the contact row.
//   const { count, contacts } = await retiredDesignationHolders(query);   // query from "@/lib/db"
// `query` is passed in so this file keeps NO imports and stays safe in client bundles (lib/designationFilterGroups uses it).
// Returns { count: distinct contacts, contacts: first 200 [{ id, person_name, phone_number, designations: "A, B" }] }.
export async function retiredDesignationHolders(query, { limit = 200 } = {}) {
  if (typeof query !== "function") throw new Error("retiredDesignationHolders(query): pass query from @/lib/db");
  const lim = Math.max(1, Math.min(1000, Number(limit) || 200));
  const retired = `NOT ${activeDesignationSql("d")}`;
  const hasCd = (await query("SHOW TABLES LIKE 'contact_designations'")).length > 0;
  const holders = `
    ${hasCd ? `SELECT cd.contact_id, d.name AS dname FROM contact_designations cd JOIN designations d ON d.id = cd.designation_id WHERE ${retired}
    UNION ` : ""}SELECT c0.id AS contact_id, d.name AS dname FROM contacts c0 JOIN designations d ON d.id = c0.designation_id WHERE ${retired}`;
  const [{ n } = { n: 0 }] = await query(`SELECT COUNT(DISTINCT h.contact_id) AS n FROM (${holders}) h`);
  const contacts = await query(
    `SELECT c.id, c.person_name, c.phone_number, GROUP_CONCAT(DISTINCT h.dname ORDER BY h.dname SEPARATOR ', ') AS designations
       FROM (${holders}) h JOIN contacts c ON c.id = h.contact_id
      GROUP BY c.id, c.person_name, c.phone_number
      ORDER BY c.person_name, c.id
      LIMIT ${lim}`
  );
  return { count: Number(n) || 0, contacts };
}
