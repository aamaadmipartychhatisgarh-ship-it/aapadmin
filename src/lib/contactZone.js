import { query } from "@/lib/db";
import { effectiveZoneSql } from "@/lib/assignmentRules";
import { logAudit } from "@/lib/audit";
import { isTemporaryAssignment, endAssignments } from "@/lib/contactAssignments";
import { zoneIdsOf, ensureTerritoryColumns } from "@/lib/userTerritory";

// A contact's Zone exactly as the Contact Page shows it: its OWN Zone when set, else
// the Zone of its district. Null when it has neither.
export async function contactEffectiveZoneId(contactId) {
  const [r] = await query(`SELECT ${effectiveZoneSql("c")} AS zone_id FROM contacts c WHERE c.id = ?`, [contactId]);
  return r?.zone_id ?? null;
}

// After a contact's Zone changed on the Contact Page: if it is still assigned to a
// caller whose Zone(s) do NOT include the new one (a caller with several Zones keeps it when it moved to ANY of
// their Zones), return it to the pool, so it leaves the old
// Zone caller's work queue as well as their Zone list (callers with no Zone, and an
// assignment made in the same edit, are left alone). Only assignment fields change —
// the contact's data, call history and sentiment are untouched; no rows are created.
export async function releaseOutOfZoneAssignment(session, contactId, newZoneId) {
  await ensureTerritoryColumns();
  const [c] = await query(
    `SELECT c.assigned_to_user_id, u.scope_zone_id, u.scope_zone_ids, u.username FROM contacts c
       LEFT JOIN users u ON u.id = c.assigned_to_user_id WHERE c.id = ?`,
    [contactId]
  );
  const zones = zoneIdsOf(c);
  if (!c?.assigned_to_user_id || !zones.length) return null;
  if (zones.some((z) => String(z) === String(newZoneId ?? ""))) return null;
  // A deliberate temporary other-Zone assignment (made by an admin/supervisor) is never dropped by a Zone edit.
  if (await isTemporaryAssignment(contactId)) return null;
  const cols = new Set((await query("SHOW COLUMNS FROM contacts")).map((r) => r.Field));
  const sets = ["assigned_to_user_id = NULL"];
  for (const k of ["assigned_at", "assigned_by_user_id", "locked_by_user_id", "locked_at"]) if (cols.has(k)) sets.push(`${k} = NULL`);
  await query(`UPDATE contacts SET ${sets.join(", ")} WHERE id = ? AND assigned_to_user_id = ?`, [contactId, c.assigned_to_user_id]);
  await endAssignments(null, [contactId], "zone_changed").catch(() => {});
  logAudit(session, { action: "contact.zone_release", entityType: "contact", entityId: String(contactId), details: `Zone changed — released from caller ${c.username} (Zone #${zones.join(", #")}) back to the pool` });
  return { caller_id: c.assigned_to_user_id, caller_name: c.username };
}
