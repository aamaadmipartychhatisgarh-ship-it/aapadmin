import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { normalizeRole, ROLES, roleLabel } from "@/lib/permissions";
import { query } from "@/lib/db";
import { ensureTerritoryColumns, parseIds, namesFor } from "@/lib/userTerritory";

// Returns the current user's scope as a human label, e.g.
//   { level: "zone", name: "Raipur", role: "zone_admin", roleLabel: "Zone Admin" }
// State/Super → { level: "state", name: "Chhattisgarh" }
export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    const u = session.user;
    const role = normalizeRole(u.role);
    let level = "state", name = "Chhattisgarh", id = null;

    if (role === ROLES.ZONE_ADMIN && u.scope_zone_id) {
      level = "zone"; id = u.scope_zone_id;
      const [r] = await query("SELECT name FROM locations WHERE id = ?", [id]);
      name = r?.name || "(unset zone)";
    } else if ((role === ROLES.DISTRICT_ADMIN || role === ROLES.SUPERVISOR || role === ROLES.CALLER || role === ROLES.WORKER) && u.home_district_id) {
      level = "district"; id = u.home_district_id;
      const [r] = await query("SELECT name FROM locations WHERE id = ?", [id]);
      name = r?.name || "(unset district)";
    } else if (role === ROLES.ASSEMBLY_ADMIN && u.scope_assembly_id) {
      level = "assembly"; id = u.scope_assembly_id;
      const [r] = await query("SELECT name FROM locations WHERE id = ?", [id]);
      name = r?.name || "(unset assembly)";
    }

    // Everything assigned in User Management (for the profile's "Assigned area").
    let assigned = null;
    try {
      await ensureTerritoryColumns();
      const [r] = await query("SELECT scope_zone_id, scope_lok_sabha_id, home_district_id, scope_lok_sabha_ids, scope_district_ids FROM users WHERE id = ?", [u.id]);
      if (r) {
        const ls = parseIds(r.scope_lok_sabha_ids).length ? parseIds(r.scope_lok_sabha_ids) : parseIds(r.scope_lok_sabha_id);
        const d = parseIds(r.scope_district_ids).length ? parseIds(r.scope_district_ids) : parseIds(r.home_district_id);
        const z = parseIds(r.scope_zone_id);
        const names = await namesFor([...ls, ...d, ...z]);
        const nm = (ids) => ids.map((x) => names.get(x)).filter(Boolean);
        // Lok Sabha is no longer an assigned area; an older stored Lok Sabha territory is only reported read-only
        // (legacy_lok_sabhas) so the profile can say an Admin should assign Districts instead.
        assigned = { whole_state: role === ROLES.SUPER_ADMIN || role === ROLES.STATE_ADMIN, zones: nm(z), districts: nm(d), legacy_lok_sabhas: nm(ls) };
      }
    } catch (e) { console.error("me/scope assigned:", e?.message || e); }

    return NextResponse.json({ level, name, id, role, roleLabel: roleLabel(role), assigned });
  } catch (err) {
    console.error("me/scope error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
