import { query } from "@/lib/db";
import { LOCATION_FIELD_LABEL, locationFieldsForLevel } from "@/lib/designationLevels";

// A holder of a designation must be linked to the Political Location its level requires (lib/designationLevels): every
// post except Member → an Assembly (Vidhan Sabha); a Block post → its Block; Member → Zone → District (Block optional). Checked only for what a save
// actually does — a designation being newly given, or the needed location being removed — so an older record that is
// already incomplete can still be edited for other things (it is listed on the data-check instead).
//
//   designationIds — the contact's designations after the save
//   location       — { zone_id, district_id, assembly_id, ward_id } after the save
//   current        — designation ids held before (empty for a new contact)
//   previous       — location before (null for a new contact)
// Returns a message for the user, or null.
export async function checkDesignationLocation(designationIds, location, { current = [], previous = null } = {}) {
  const ids = [...new Set((designationIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return null;
  const has = (v) => v != null && String(v).trim() !== "" && Number(v) !== 0;
  // The Zone is implied by the District above it, so a saved District also links a contact to a Zone.
  const linked = (loc, field) => has(loc?.[field]) || (field === "zone_id" && has(loc?.district_id));
  const held = new Set(current.map(Number));
  const rows = await query(`SELECT id, name, level FROM designations WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  for (const d of rows) {
    const need = locationFieldsForLevel(d.level).at(-1);
    if (!need || linked(location, need)) continue;
    if (!held.has(Number(d.id)) || linked(previous, need)) {
      const what = need === "assembly_id" ? "an Assembly (Vidhan Sabha)" : `a ${LOCATION_FIELD_LABEL[need]}`;
      return `Choose ${what} for the designation "${d.name}" — it is mandatory for this designation.`;
    }
  }
  return null;
}
