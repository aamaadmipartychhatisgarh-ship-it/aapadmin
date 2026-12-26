import { query } from "@/lib/db";
import { isAdmin, isOversight, normalizeRole, ROLES } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { callerZoneAccess } from "@/lib/callerZoneScope";

// Who may manage Blocks (Assembly-wise Block master, and the Add / Edit options inside the contact form's Block dropdown).
//   • Admins and anyone with Master Data page access: Add, Edit and Remove, in every assembly.
//   • Supervisors: Add and Edit (rename) in every assembly.
//   • Callers with Zone Contacts: Add and Edit (rename) for the assemblies of their own Zone.
// Remove stays with Admin / Master Data: removing hides the Block from every dropdown (contacts keep it).
// A rename changes the one Block row every contact points to, so it shows everywhere at once and no assignment changes.
export async function canManageBlocks(session, action, assemblyId) {
  if (!session?.user) return false;
  if (isAdmin(session) || (await pageAllowed(session, "master_data", false))) return true;
  if (action === "remove") return false;
  if (isOversight(session)) return true;
  if (normalizeRole(session.user.role) !== ROLES.CALLER) return false;
  const zone = await callerZoneAccess(session);
  if (!zone?.zoneId) return false;
  const zs = (zone.zoneIds?.length ? zone.zoneIds : [zone.zoneId]).map(Number);
  return zs.includes(Number(await zoneOfLocation(assemblyId)));
}

// The Zone above a location (walks up the tree), or null.
async function zoneOfLocation(id) {
  let cur = Number(id);
  for (let i = 0; i < 6 && cur; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const [r] = await query("SELECT id, type, parent_id FROM locations WHERE id = ?", [cur]);
    if (!r) return null;
    if (r.type === "zone") return Number(r.id);
    cur = r.parent_id ? Number(r.parent_id) : null;
  }
  return null;
}

// The three permissions for one assembly, for the UI.
export async function blockPermissions(session, assemblyId) {
  const [add, edit, remove] = await Promise.all(["add", "edit", "remove"].map((a) => canManageBlocks(session, a, assemblyId)));
  return { add, edit, remove };
}
