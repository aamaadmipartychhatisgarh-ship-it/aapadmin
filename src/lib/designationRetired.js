// Designations removed from the software. They no longer appear in any designation list / dropdown (/api/designations)
// and cannot be newly assigned to a contact (syncContactDesignations drops them unless the contact already holds it).
// The Designation Master rows and every existing contact record are kept untouched - nothing is deleted.
const RETIRED = [/^block general secretary(\s*,\s*.*wing)?$/i];

export function isRetiredDesignationName(name) {
  const n = String(name || "").trim().replace(/\s+/g, " ");
  return RETIRED.some((re) => re.test(n));
}
