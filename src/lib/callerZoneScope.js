import { query } from "@/lib/db";
import { normalizeRole, ROLES } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { zoneMatch, effectiveZoneSql } from "@/lib/assignmentRules";
import { callerOwnsContact } from "@/lib/callerContactAccess";
import { isTemporaryCaller } from "@/lib/callerType";
import { userZoneIds } from "@/lib/userTerritory";

// CALLER ZONE CONTACTS — a caller may VIEW every contact of the Zone(s) they are
// currently assigned (users.scope_zone_ids / scope_zone_id, set by an Admin), read-only.
// A caller with SEVERAL Zones sees the UNION of them — never any other Zone. This is
// the one rule every caller-facing Contact read uses (list, record, call
// history), so it can't drift between endpoints. Editing stays exactly as before
// (only a contact the caller holds / is assigned / has called — callerContactAccess).
//
// The Zone is read FRESH from the users table on every request (not from the
// login token), so when an Admin moves a caller to another Zone the new Zone's
// contacts appear and the old Zone's disappear on the very next request — no
// re-login, no stale permission.

// Page-access key for the caller's Contacts page (lib/pages.js).
export const CALLER_ZONE_CONTACTS_PAGE = "zone_contacts";

// Contacts that belong to a Zone — exactly the Zone the Contact Page shows for the
// contact (its own Zone, else its district's Zone; see assignmentRules.zoneMatch),
// so the caller's list can never drift from the Contact Page.
// With `userId` (the caller themself) it ALSO includes the contacts assigned to that caller whose Zone cannot be resolved
// at all (no Zone and no location that leads to one). Those are never taken back from the caller (lib/contactManagedBy:
// "nothing to compare — leave it"), so the caller keeps working and calling them (My Workspace, My Calls) — they must not
// be invisible in the caller's own Contacts list. No other Zone's contacts are ever added.
// `zoneId` = one Zone id, or a list of Zone ids (every assigned Zone of the caller).
export function zoneContactClause(zoneId, alias = "c", userId = null) {
  const own = userId ? `(${effectiveZoneSql(alias)} IS NULL AND ${alias || "contacts"}.assigned_to_user_id = ?)` : null;
  const zones = zoneList(zoneId);
  if (!zones.length) return own ? { where: `AND ${own}`, params: [userId] } : { where: "AND 1 = 0", params: [] };
  const z = zoneMatch(zones, alias);
  if (!own) return z;
  return { where: ` AND (${z.where.replace(/^\s*AND\s+/, "")} OR ${own})`, params: [...z.params, userId] };
}

// One id / a list / null → a clean list of Zone ids.
function zoneList(v) {
  const arr = Array.isArray(v) ? v : v == null || v === "" ? [] : [v];
  return [...new Set(arr.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
}

// For a CALLER with access to the Zone Contacts page: { zoneId, zoneIds, userId } — zoneIds = EVERY assigned Zone
// (primary first), zoneId = the primary one (kept for older code; null when no Zone is assigned). Use zoneIds for any
// access decision. null for every other role — they keep their existing Contact access untouched.
export async function callerZoneAccess(session) {
  if (!session?.user || normalizeRole(session.user.role) !== ROLES.CALLER) return null;
  if (!(await pageAllowed(session, CALLER_ZONE_CONTACTS_PAGE, true))) return null;
  // A Temporary Caller never sees the Zone's calling data — only the contacts assigned to them (My Workspace).
  if (await isTemporaryCaller(session.user.id)) return null;
  const zoneIds = await userZoneIds(session.user.id);
  return { zoneId: zoneIds[0] ?? null, zoneIds, userId: session.user.id };
}

// Is the contact in this Zone (one id) / in ANY of these Zones (a list)?
export async function contactInZone(contactId, zoneId) {
  if (!zoneList(zoneId).length) return false;
  const z = zoneContactClause(zoneId, "c");
  const rows = await query(`SELECT 1 FROM contacts c WHERE c.id = ? ${z.where} LIMIT 1`, [contactId, ...z.params]);
  return rows.length > 0;
}

// May this caller READ the contact (record / call history)? Their own working
// contact, or any contact of any of their current Zones.
export async function callerCanReadContact(session, contactId, userId) {
  if (await callerOwnsContact(contactId, userId)) return true;
  const zone = await callerZoneAccess(session);
  return !!zone && (await contactInZone(contactId, zone.zoneIds));
}
