// Central role + permission model.
//
// Canonical roles (8), highest authority first:
//   super_admin > state_admin > zone_admin > district_admin > assembly_admin
//   supervisor (oversight, cross-cutting) , caller (logs calls) , worker (org member)
//
// Legacy roles still accepted from old sessions / data:
//   admin  -> super_admin
//   user   -> caller
//   agent  -> caller

export const ROLES = {
  SUPER_ADMIN: "super_admin",
  STATE_ADMIN: "state_admin",
  ZONE_ADMIN: "zone_admin",
  DISTRICT_ADMIN: "district_admin",
  ASSEMBLY_ADMIN: "assembly_admin",
  SUPERVISOR: "supervisor",
  CALLER: "caller",
  WORKER: "worker",
  PRESS_MEDIA: "press_media",
  SOCIAL_MEDIA: "social_media",
  // Dedicated Media-only user (§9.3): can access ONLY the Media Center. Belongs
  // to no admin/oversight/caller capability group, so every non-media API
  // rejects it by default — media access comes solely from canAccessMedia below.
  MEDIA_USER: "media_user",
};

// Normalize any incoming role string (legacy or canonical) to canonical.
export function normalizeRole(role) {
  switch (role) {
    case "admin": return ROLES.SUPER_ADMIN;
    case "user":
    case "agent": return ROLES.CALLER;
    default: return role;
  }
}

// Authority rank — higher number = more authority. Used for "can this role
// manage that role" and for hierarchy gating.
const RANK = {
  [ROLES.SUPER_ADMIN]: 100,
  [ROLES.STATE_ADMIN]: 90,
  [ROLES.ZONE_ADMIN]: 70,
  [ROLES.DISTRICT_ADMIN]: 60,
  [ROLES.ASSEMBLY_ADMIN]: 50,
  [ROLES.SUPERVISOR]: 40,
  [ROLES.PRESS_MEDIA]: 30,
  [ROLES.SOCIAL_MEDIA]: 30,
  [ROLES.MEDIA_USER]: 30,
  [ROLES.CALLER]: 20,
  [ROLES.WORKER]: 10,
};

export function roleRank(role) {
  return RANK[normalizeRole(role)] ?? 0;
}

export function roleOf(session) {
  return normalizeRole(session?.user?.role);
}

// --- Capability groups -----------------------------------------------------

// Admin-tier roles can manage org config, users, master data within their scope.
export const ADMIN_ROLES = [
  ROLES.SUPER_ADMIN, ROLES.STATE_ADMIN, ROLES.ZONE_ADMIN,
  ROLES.DISTRICT_ADMIN, ROLES.ASSEMBLY_ADMIN,
];

// Roles with read oversight over calling/operations (admins + supervisor).
export const OVERSIGHT_ROLES = [...ADMIN_ROLES, ROLES.SUPERVISOR];

// Roles that actually log calls / work a queue.
export const CALLER_ROLES = [ROLES.CALLER];

export function isAdmin(session) {
  return ADMIN_ROLES.includes(roleOf(session));
}
// Top-level admin only (full system control) — for user creation, master data.
export function isTopAdmin(session) {
  const r = roleOf(session);
  return r === ROLES.SUPER_ADMIN || r === ROLES.STATE_ADMIN;
}
// Strictly the Super Admin — e.g. Workers data export is limited to this role.
export function isSuperAdmin(session) {
  return roleOf(session) === ROLES.SUPER_ADMIN;
}
// RfA Review page (list + Correct / Incorrect verdicts): Super Admin and Supervisor-2, with identical access.
export function canReviewRfa(session) {
  return [ROLES.SUPER_ADMIN, ROLES.SUPERVISOR].includes(roleOf(session));
}
export function isOversight(session) {
  return OVERSIGHT_ROLES.includes(roleOf(session));
}
export function isCaller(session) {
  return roleOf(session) === ROLES.CALLER;
}
export function isSupervisorRole(session) {
  return roleOf(session) === ROLES.SUPERVISOR;
}
export function isPressMedia(session) {
  return roleOf(session) === ROLES.PRESS_MEDIA;
}
export function isSocialMedia(session) {
  return roleOf(session) === ROLES.SOCIAL_MEDIA;
}
// Callers (field staff) can view and edit worker records in their territory —
// they collect/update member details while calling. Deletion stays admin-only.
export function canManageWorkers(session) {
  return isOversight(session) || isCaller(session);
}
// Module access: press media staff manage the Media Center; social media staff
// manage Social Media + Social Command. Oversight roles keep access.
export function isMediaUser(session) {
  return roleOf(session) === ROLES.MEDIA_USER;
}
export function canAccessMedia(session) {
  return isOversight(session) || isPressMedia(session) || isMediaUser(session);
}
export function canAccessSocial(session) {
  return isOversight(session) || isSocialMedia(session);
}

// --- Assigned Zones -----------------------------------------------------------
// A user may hold ONE OR MORE Zones: users.scope_zone_ids ("4,9", primary first) next to users.scope_zone_id (always the
// primary). THE rule for reading them, everywhere (server and browser): the list when it contains the current
// scope_zone_id (primary moved to the front), else just [scope_zone_id] — so a writer that only sets the single column
// always wins — else []. Accepts a users row or session.user (scope_zone_ids as an array, CSV or JSON text).
function idList(v) {
  if (v == null || v === "") return [];
  let arr = v;
  if (!Array.isArray(arr)) {
    const t = String(v).trim();
    if (t.startsWith("[")) { try { arr = JSON.parse(t); } catch { arr = []; } } else arr = t.split(",");
  }
  return [...new Set((Array.isArray(arr) ? arr : []).map((x) => Number(String(x).trim())).filter((n) => Number.isInteger(n) && n > 0))];
}
export function zoneIdsOf(user) {
  const primary = Number(user?.scope_zone_id);
  if (!Number.isInteger(primary) || primary <= 0) return [];
  const list = idList(user?.scope_zone_ids);
  return list.includes(primary) ? [primary, ...list.filter((z) => z !== primary)] : [primary];
}

// --- Geographic scope ------------------------------------------------------
// Returns the scope a user is limited to. super_admin/state_admin = whole state.
export function userScope(user) {
  const role = normalizeRole(user?.role);
  if (role === ROLES.SUPER_ADMIN || role === ROLES.STATE_ADMIN) {
    return { level: "state", id: null };
  }
  if (role === ROLES.ZONE_ADMIN && user.scope_zone_id) {
    return { level: "zone", id: user.scope_zone_id, ids: zoneIdsOf(user) };
  }
  if (role === ROLES.DISTRICT_ADMIN && user.home_district_id) {
    return { level: "district", id: user.home_district_id };
  }
  if (role === ROLES.ASSEMBLY_ADMIN && user.scope_assembly_id) {
    return { level: "assembly", id: user.scope_assembly_id };
  }
  // supervisor/caller/worker: scope by home_district if present, else none.
  if (user.home_district_id) return { level: "district", id: user.home_district_id };
  return { level: "none", id: null };
}

// Human-readable label for a role.
export const ROLE_LABELS = {
  [ROLES.SUPER_ADMIN]: "Super Admin",
  [ROLES.STATE_ADMIN]: "State Admin",
  [ROLES.ZONE_ADMIN]: "Zone Admin",
  [ROLES.DISTRICT_ADMIN]: "District Admin",
  [ROLES.ASSEMBLY_ADMIN]: "Assembly Admin",
  [ROLES.SUPERVISOR]: "Supervisor",
  [ROLES.CALLER]: "Caller",
  [ROLES.WORKER]: "Worker",
  [ROLES.PRESS_MEDIA]: "Press Media",
  [ROLES.SOCIAL_MEDIA]: "Social Media",
  [ROLES.MEDIA_USER]: "Media User",
};

export function roleLabel(role) {
  return ROLE_LABELS[normalizeRole(role)] || role;
}

// All assignable roles for the user-creation dropdown.
export const ASSIGNABLE_ROLES = [
  ROLES.SUPER_ADMIN, ROLES.STATE_ADMIN, ROLES.ZONE_ADMIN,
  ROLES.DISTRICT_ADMIN, ROLES.ASSEMBLY_ADMIN,
  ROLES.SUPERVISOR, ROLES.CALLER, ROLES.WORKER,
  ROLES.PRESS_MEDIA, ROLES.SOCIAL_MEDIA, ROLES.MEDIA_USER,
];

// --- Assigned Districts (User Management) -----------------------------------
// user.territory = { ls: [older Lok Sabha ids], d: [district ids], all: [every district id of the territory] } or null.
// Lok Sabha is no longer assignable; a user who still carries an older Lok Sabha list keeps reaching the districts
// that were under it (locations.lok_sabha_parent_id, or a district still parented to it) until an Admin re-assigns.
// When set, a user only reaches data of that territory:
//   District Admin / Caller / Worker → their District (home) PLUS every assigned district (and older-Lok-Sabha district);
//   any other limited role (Zone Admin, Assembly Admin, Supervisor…) → their existing area AND the territory.
// Super Admin / State Admin are never limited. No territory → the old single Zone / District rules, unchanged.
const TERRITORY_EXEMPT = () => [ROLES.SUPER_ADMIN, ROLES.STATE_ADMIN];
export function territoryDistricts(user) {
  const t = user?.territory;
  if (!t || (!t.ls?.length && !t.d?.length)) return null;
  if (TERRITORY_EXEMPT().includes(normalizeRole(user?.role))) return null;
  return (t.all || []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
}
const inList = (ids) => ids.map(() => "?").join(",");
// SQL: the Zone id of the district whose id is `expr` — its parent when that is a Zone (current hierarchy), else the
// parent's parent (older data: district under a Lok Sabha). Same as districtZoneSql in lib/politicalHierarchy (inlined:
// this module is also bundled for the browser, so it must not import the DB layer).
const zoneOfDistrictSql = (expr) =>
  `(SELECT CASE WHEN zp.type = 'zone' THEN zp.id WHEN zp.type = 'lok_sabha' THEN zp.parent_id END FROM locations zd JOIN locations zp ON zp.id = zd.parent_id WHERE zd.id = ${expr})`;
// SQL: ids of the districts of a list of Zones (`n` ids, bound TWICE: [...zones, ...zones]) — directly under one of them,
// or under one of their older Lok Sabhas.
const zoneDistrictsSql = (n) => `SELECT zdd.id FROM locations zdd LEFT JOIN locations zpp ON zpp.id = zdd.parent_id
   WHERE zdd.type = 'district' AND (zdd.parent_id IN (${Array(n).fill("?").join(",")}) OR (zpp.type = 'lok_sabha' AND zpp.parent_id IN (${Array(n).fill("?").join(",")})))`;

// SQL limiting rows to a list of districts, through whichever geo column the table has.
function districtsClause(ids, tag, has) {
  if (!ids.length) return { where: "AND 1 = 0", params: [] };
  if (has("district_id")) return { where: `AND ${tag}district_id IN (${inList(ids)})`, params: ids };
  if (has("assembly_id")) {
    return { where: `AND ${tag}assembly_id IN (SELECT id FROM locations WHERE type = 'assembly' AND parent_id IN (${inList(ids)}))`, params: ids };
  }
  if (has("zone_id")) {
    return {
      where: `AND ${tag}zone_id IN (SELECT ${zoneOfDistrictSql("d.id")} FROM locations d WHERE d.id IN (${inList(ids)}))`,
      params: ids,
    };
  }
  return { where: "AND 1 = 0", params: [] };
}
const DISTRICT_ROLES = () => [ROLES.DISTRICT_ADMIN, ROLES.CALLER, ROLES.WORKER];
// Apply the territory on top of a role's base filter (see the rules above).
function withTerritory(base, user, tag, has) {
  const ids = territoryDistricts(user);
  if (!ids) return base;
  const role = normalizeRole(user?.role);
  if (DISTRICT_ROLES().includes(role)) {
    const all = [...new Set([...(user.home_district_id ? [Number(user.home_district_id)] : []), ...ids])];
    return districtsClause(all, tag, has);
  }
  const t = districtsClause(ids, tag, has);
  return { where: `${base.where} ${t.where}`.trim(), params: [...base.params, ...t.params] };
}

// --- Scope SQL helpers ----------------------------------------------------
//
// Given a session and a row alias (the table that has zone_id/district_id/
// assembly_id columns), return { sql, params } you can splice into a WHERE.
// super_admin / state_admin / supervisor → no filter (whole state).
// zone_admin     → zone_id = scope_zone_id
// district_admin → district_id = home_district_id
// assembly_admin → assembly_id = scope_assembly_id
// caller / worker → district_id = home_district_id (they only see their area)
//
// usage:
//   const f = await scopeFilter(session, "w", { kind: "worker" });
//   query(`SELECT * FROM workers w ${f.where} ORDER BY ...`, [...f.params, ...]);
export async function scopeFilter(session, alias = "", _opts = {}) {
  const u = session?.user || {};
  const tag = alias ? `${alias}.` : "";
  return withTerritory(baseScopeFilter(session, tag), { ...u, role: roleOf(session) }, tag, () => true);
}
function baseScopeFilter(session, tag) {
  const role = roleOf(session);
  const u = session?.user || {};

  // Top-level admins + supervisor see everything by default.
  if (role === ROLES.SUPER_ADMIN || role === ROLES.STATE_ADMIN || role === ROLES.SUPERVISOR) {
    return { where: "", params: [] };
  }

  // The columns we'll filter on — match the conventional names across tables.
  // Zone Admin: every assigned Zone (the union).
  const zones = zoneIdsOf(u);
  if (role === ROLES.ZONE_ADMIN && zones.length) {
    return { where: `AND ${tag}zone_id IN (${inList(zones)})`, params: zones };
  }
  if (role === ROLES.DISTRICT_ADMIN && u.home_district_id) {
    return { where: `AND ${tag}district_id = ?`, params: [u.home_district_id] };
  }
  if (role === ROLES.ASSEMBLY_ADMIN && u.scope_assembly_id) {
    return { where: `AND ${tag}assembly_id = ?`, params: [u.scope_assembly_id] };
  }
  if ((role === ROLES.CALLER || role === ROLES.WORKER) && u.home_district_id) {
    return { where: `AND ${tag}district_id = ?`, params: [u.home_district_id] };
  }

  // Scoped user with NO scope set → hide everything (strict mode).
  // This prevents a Zone Admin without scope_zone_id from seeing all-state data.
  return { where: "AND 1 = 0", params: [] };
}

// Synchronous scope filter.
//   user  – session.user with scope columns loaded (home_district_id, scope_zone_id, scope_assembly_id)
//   alias – table alias that owns the geo columns (e.g. "c", "w", "t")
//   opts.cols – which geo columns the table actually HAS. Defaults to all three.
//               Pass only what exists, e.g. { cols: ["district_id"] } for tasks.
//
// Because not every table has zone_id/assembly_id, this resolves the user's
// territory through the location hierarchy when the exact column is missing.
// Hierarchy: block → assembly → district → zone (older districts may still sit under a Lok Sabha under the zone).
export function scopeFilterSync(user, alias = "", opts = {}) {
  const tag = alias ? `${alias}.` : "";
  const cols = opts.cols || ["zone_id", "district_id", "assembly_id"];
  const has = (c) => cols.includes(c);
  return withTerritory(baseScopeFilterSync(user, tag, has), user, tag, has);
}
function baseScopeFilterSync(user, tag, has) {
  const role = normalizeRole(user?.role);

  // Top-level admins + supervisor see everything by default.
  if (role === ROLES.SUPER_ADMIN || role === ROLES.STATE_ADMIN || role === ROLES.SUPERVISOR) {
    return { where: "", params: [] };
  }

  // --- ZONE ADMIN ---------------------------------------------------------
  if (role === ROLES.ZONE_ADMIN) {
    // Every assigned Zone (the union of them).
    const zones = zoneIdsOf(user);
    if (!zones.length) return { where: "AND 1 = 0", params: [] };
    if (has("zone_id")) {
      return { where: `AND ${tag}zone_id IN (${inList(zones)})`, params: zones };
    }
    if (has("district_id")) {
      // districts of these zones (directly under one, or under one of their older Lok Sabhas)
      return {
        where: `AND ${tag}district_id IN (${zoneDistrictsSql(zones.length)})`,
        params: [...zones, ...zones],
      };
    }
    if (has("assembly_id")) {
      return {
        where: `AND ${tag}assembly_id IN (
          SELECT a.id FROM locations a WHERE a.type = 'assembly' AND a.parent_id IN (${zoneDistrictsSql(zones.length)})
        )`,
        params: [...zones, ...zones],
      };
    }
    return { where: "AND 1 = 0", params: [] };
  }

  // --- DISTRICT ADMIN (also caller/worker) --------------------------------
  if (role === ROLES.DISTRICT_ADMIN || role === ROLES.CALLER || role === ROLES.WORKER) {
    if (!user.home_district_id) return { where: "AND 1 = 0", params: [] };
    if (has("district_id")) {
      return { where: `AND ${tag}district_id = ?`, params: [user.home_district_id] };
    }
    if (has("assembly_id")) {
      // assemblies whose parent is this district
      return {
        where: `AND ${tag}assembly_id IN (SELECT id FROM locations WHERE parent_id = ? AND type = 'assembly')`,
        params: [user.home_district_id],
      };
    }
    if (has("zone_id")) {
      // zone that owns this district
      return {
        where: `AND ${tag}zone_id = ${zoneOfDistrictSql("?")}`,
        params: [user.home_district_id],
      };
    }
    return { where: "AND 1 = 0", params: [] };
  }

  // --- ASSEMBLY ADMIN -----------------------------------------------------
  if (role === ROLES.ASSEMBLY_ADMIN) {
    if (!user.scope_assembly_id) return { where: "AND 1 = 0", params: [] };
    if (has("assembly_id")) {
      return { where: `AND ${tag}assembly_id = ?`, params: [user.scope_assembly_id] };
    }
    if (has("district_id")) {
      // district that owns this assembly
      return {
        where: `AND ${tag}district_id = (SELECT parent_id FROM locations WHERE id = ?)`,
        params: [user.scope_assembly_id],
      };
    }
    if (has("zone_id")) {
      return {
        where: `AND ${tag}zone_id = ${zoneOfDistrictSql("(SELECT parent_id FROM locations WHERE id = ?)")}`,
        params: [user.scope_assembly_id],
      };
    }
    return { where: "AND 1 = 0", params: [] };
  }

  return { where: "AND 1 = 0", params: [] };
}

// The session.user object from NextAuth only carries id/name/role today (see
// session callback in lib/auth.js). For scoping we need the scope columns too.
// loadUserScope() fetches them once and caches on the session-shaped object.
export async function loadUserScope(session, query) {
  if (!session?.user?.id) return null;
  if (session.user.home_district_id !== undefined && session.user.territory !== undefined && session.user.scope_zone_ids !== undefined) return session.user; // already loaded
  const rows = await query(
    `SELECT home_district_id, scope_zone_id, scope_lok_sabha_id, scope_assembly_id FROM users WHERE id = ?`,
    [session.user.id]
  );
  if (rows[0]) Object.assign(session.user, rows[0]);
  // Every assigned Zone (primary first). The column may not exist yet on an old database → just the single Zone.
  try {
    const [zr] = await query("SELECT scope_zone_id, scope_zone_ids FROM users WHERE id = ?", [session.user.id]);
    session.user.scope_zone_ids = zoneIdsOf(zr || session.user);
  } catch { session.user.scope_zone_ids = zoneIdsOf(session.user); }
  if (session.user.territory === undefined) {
    // Assigned Districts / older Lok Sabha lists (columns may not exist yet on an old database → no territory).
    try {
      const [t] = await query("SELECT scope_lok_sabha_ids, scope_district_ids, home_district_id FROM users WHERE id = ?", [session.user.id]);
      const ls = String(t?.scope_lok_sabha_ids || "").split(",").map(Number).filter((n) => n > 0);
      const d = String(t?.scope_district_ids || "").split(",").map(Number).filter((n) => n > 0);
      if (ls.length || d.length) {
        let lsd = [];
        if (ls.length) {
          // Districts that were under these older Lok Sabhas: kept in lok_sabha_parent_id after the re-parenting
          // under Zones, or still parented to the Lok Sabha (before the import / column not there yet).
          const ph = ls.map(() => "?").join(",");
          const rows = await query(`SELECT id FROM locations WHERE type = 'district' AND (lok_sabha_parent_id IN (${ph}) OR parent_id IN (${ph}))`, [...ls, ...ls])
            .catch(() => query(`SELECT id FROM locations WHERE type = 'district' AND parent_id IN (${ph})`, ls));
          lsd = rows.map((r) => Number(r.id));
        }
        session.user.territory = { ls, d, all: [...new Set([...d, ...lsd])] };
      } else session.user.territory = null;
    } catch { session.user.territory = null; }
  }
  return session.user;
}


// Worker Registration: who may MANAGE the drive (create/edit a drive,
// switch the public link on/off) as opposed to registering and reviewing people.
// Central admins, or anyone who holds the page other than by the caller role.
// Pure (no DB) so the UI and the API guard apply the identical rule.
export function canManageRegistration(session) {
  if (!session) return false;
  if (isTopAdmin(session)) return true;
  return !isCaller(session);
}
