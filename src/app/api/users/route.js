import { NextResponse as Response } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isTopAdmin, isOversight, ASSIGNABLE_ROLES } from "@/lib/permissions";
import { pageAllowed, setUserPages } from "@/lib/pageAccess";
import { query } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import bcrypt from "bcryptjs";
import { ensureTerritoryColumns, saveTerritory, parseIds, namesFor, zoneIdsOf, validateZoneIds, saveZones } from "@/lib/userTerritory";
import { ensureCallerTypeColumn, normalizeCallerType } from "@/lib/callerType";

export async function POST(req) {
  try {
    const session = await getServerSession(authOptions);

    // Only top admins (super/state) can create users.
    if (!session || !isTopAdmin(session)) {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }

    const { username, password, role, home_district_id, scope_zone_id, zone_ids, scope_assembly_id, page_keys, district_ids, caller_type } = await req.json();

    if (!username || !password) {
      return Response.json({ message: "Username and password are required" }, { status: 400 });
    }
    // Pages the admin explicitly assigned at creation (optional). Anything else
    // means the user starts with ZERO pages.
    const initialPages = Array.isArray(page_keys) ? page_keys.map((k) => String(k)) : [];

    // Check if user already exists
    const existingUsers = await query("SELECT id FROM users WHERE username = ?", [username]);
    if (existingUsers.length > 0) {
      return Response.json({ message: "User already exists" }, { status: 400 });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    // Worker (Member) accounts are created ONLY from Member Accounts, which links
    // them to their contact/designation record and prevents duplicates.
    if (String(role || "").toLowerCase() === "worker") {
      return Response.json({ message: "Worker accounts are created from Member Accounts, not the User Page." }, { status: 400 });
    }
    const userRole = ASSIGNABLE_ROLES.includes(role) ? role : "caller";
    // One or more Zones: `zone_ids` (list, first = primary), or the older single `scope_zone_id`. Every id must be a live
    // Zone; duplicates are dropped.
    const zoneCheck = await validateZoneIds(zone_ids !== undefined ? zone_ids : (scope_zone_id ? [scope_zone_id] : []));
    if (zoneCheck.error) return Response.json({ message: zoneCheck.error }, { status: 400 });

    const ins = await query(
      `INSERT INTO users (username, password, role, home_district_id, scope_zone_id, scope_assembly_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [username, hashedPassword, userRole, home_district_id || null, zoneCheck.ids[0] || null, scope_assembly_id || null]
    );
    await ensureTerritoryColumns();
    if (zoneCheck.ids.length) await saveZones(ins.insertId, zoneCheck.ids);
    // CRITICAL (exact-assignment model): every new user is Page-Access MANAGED
    // from creation with EXACTLY the pages the admin selected (empty by default).
    // Being managed means their access is precisely their grants — they do NOT
    // fall back to role-baseline/default pages. So a new user with no selection
    // starts with ZERO pages until an admin assigns some via Page Access.
    // setUserPages marks the user managed and stores exactly this set.
    await setUserPages(ins.insertId, initialPages, session.user.id);
    // Caller Type (Permanent / Temporary) — callers only.
    if (userRole === "caller" && (await ensureCallerTypeColumn())) {
      await query("UPDATE users SET caller_type = ? WHERE id = ?", [normalizeCallerType(caller_type), ins.insertId]);
    }
    // One or more Districts (the first District becomes the user's District). Lok Sabha is no longer assignable:
    // a lok_sabha_ids value in the body is ignored.
    if (district_ids !== undefined) {
      await saveTerritory(ins.insertId, { district_ids });
    }

    await logAudit(session, { action: "user.create", entityType: "user", entityId: ins.insertId, details: { username, role: userRole, pages: initialPages, zone_ids: zoneCheck.ids } });

    return Response.json({ message: "User created successfully", id: ins.insertId }, { status: 201 });
  } catch (error) {
    console.error("Error creating user:", error);
    return Response.json({ message: "Internal server error" }, { status: 500 });
  }
}

export async function GET() {
  try {
    const session = await getServerSession(authOptions);

    // Oversight roles (supervisors + admins) can read the user list — supervisors
    // need it to assign tasks. Also admitted: a user granted the Contacts page via
    // Page Access, who needs the caller list for Call Assignment. User
    // creation/editing stays top-admin only.
    if (!(await pageAllowed(session, "contacts", session && isOversight(session)))) {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }

    await ensureTerritoryColumns();
    const hasCt = await ensureCallerTypeColumn();
    const users = await query(
      `SELECT u.id, u.username, u.role, u.created_at, u.last_seen_at, u.is_active,
              u.home_district_id, l.name AS home_district_name,
              u.scope_zone_id, z.name AS zone_name, u.scope_assembly_id, u.photo_url,
              u.scope_zone_ids, u.scope_lok_sabha_id, u.scope_lok_sabha_ids, u.scope_district_ids${hasCt ? ", u.caller_type" : ""}
         FROM users u
         LEFT JOIN locations l ON l.id = u.home_district_id
         LEFT JOIN locations z ON z.id = u.scope_zone_id
        WHERE u.role <> 'worker'`  // Worker accounts are listed in Member Accounts only
    );
    // Assigned Districts as id lists + names (an older user with only the single District shows that).
    // Lok Sabha is no longer a political location: an older user who still carries a stored Lok Sabha territory gets
    // only `legacy_lok_sabha_names` (read-only, so the Users page can ask an Admin to assign Districts instead). The
    // stored values are never changed here.
    const names = await namesFor(users.flatMap((u) => [...parseIds(u.scope_lok_sabha_ids), ...parseIds(u.scope_district_ids), u.scope_lok_sabha_id, u.home_district_id, ...zoneIdsOf(u)]));
    for (const u of users) {
      // Every assigned Zone (primary first = scope_zone_id; zone_name stays the primary's name for older readers).
      u.zone_ids = zoneIdsOf(u);
      u.zones = u.zone_ids.map((id) => ({ id, name: names.get(id) || `#${id}` }));
      u.zone_names = u.zones.map((z) => z.name);
      delete u.scope_zone_ids;
      const ls = parseIds(u.scope_lok_sabha_ids);
      const d = parseIds(u.scope_district_ids);
      const oldLs = ls.length ? ls : parseIds(u.scope_lok_sabha_id);
      u.district_ids = d.length ? d : parseIds(u.home_district_id);
      u.district_names = u.district_ids.map((id) => names.get(id)).filter(Boolean);
      u.legacy_lok_sabha_names = oldLs.map((id) => names.get(id) || `#${id}`);
      delete u.scope_lok_sabha_ids; delete u.scope_district_ids; delete u.scope_lok_sabha_id;
      u.caller_type = u.role === "caller" ? normalizeCallerType(u.caller_type) : null;
    }
    return Response.json({ users }, { status: 200 });
  } catch (error) {
    console.error("Error fetching users:", error);
    return Response.json({ message: "Internal server error" }, { status: 500 });
  }
}
