import { query } from "@/lib/db";

// INFLUENCER MANAGERS — an EXISTING app user made responsible for the Influencers of whole Vidhan Sabhas (assemblies).
//
//   • influencer_managers            one row per manager (the user), so a manager can exist before any assembly is allocated.
//   • influencer_manager_assemblies  assembly → manager. The assembly is the PRIMARY KEY, so an assembly has at most ONE manager;
//                                    allocating it to another manager moves it. Every influencer in an allocated assembly — now
//                                    and added later — belongs to that manager automatically (influencers.assembly_id).
//
// Access (lib/pageAccess + the /api/influencers routes):
//   • A user who already holds the Influencers page (role baseline / Page Access) keeps EXACTLY what they had — all influencers.
//   • A manager who does not hold it gets the Influencers page for their allocated assemblies ONLY: list, counts, export, view,
//     add, edit and delete are all limited to those assemblies on the server.
// Nothing existing is changed: additive tables only.

let ensured = false;
export async function ensureInfluencerManagers() {
  if (ensured) return;
  await query(`CREATE TABLE IF NOT EXISTS influencer_managers (
    user_id INT NOT NULL PRIMARY KEY,
    created_by INT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await query(`CREATE TABLE IF NOT EXISTS influencer_manager_assemblies (
    assembly_id INT NOT NULL PRIMARY KEY,
    user_id INT NOT NULL,
    assigned_by INT NULL,
    assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_ima_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  ensured = true;
}

// Assembly ids allocated to this user, or null when the user is not an Influencer Manager.
export async function managerAssemblyIds(userId) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) return null;
  try {
    await ensureInfluencerManagers();
    const [m] = await query("SELECT user_id FROM influencer_managers WHERE user_id = ?", [uid]);
    if (!m) return null;
    return (await query("SELECT assembly_id FROM influencer_manager_assemblies WHERE user_id = ?", [uid])).map((r) => Number(r.assembly_id));
  } catch (e) {
    console.error("[influencer managers] lookup:", e?.message || e);
    return null;
  }
}

export async function isInfluencerManager(userId) {
  return (await managerAssemblyIds(userId)) !== null;
}

// Every manager with their user details and allocated assemblies (+ live influencer count per assembly).
export async function listInfluencerManagers() {
  await ensureInfluencerManagers();
  const managers = await query(
    `SELECT m.user_id, m.created_at, u.username, u.role, u.is_active
       FROM influencer_managers m JOIN users u ON u.id = m.user_id
      ORDER BY u.username`
  );
  const asm = await query(
    `SELECT ima.user_id, ima.assembly_id, l.name, ima.assigned_at,
            (SELECT COUNT(*) FROM influencers i WHERE i.assembly_id = ima.assembly_id) AS influencers
       FROM influencer_manager_assemblies ima
       LEFT JOIN locations l ON l.id = ima.assembly_id
      ORDER BY l.name`
  );
  const by = new Map();
  for (const a of asm) {
    if (!by.has(a.user_id)) by.set(a.user_id, []);
    by.get(a.user_id).push({ id: Number(a.assembly_id), name: a.name || `#${a.assembly_id}`, influencers: Number(a.influencers) || 0 });
  }
  return managers.map((m) => {
    const assemblies = by.get(m.user_id) || [];
    return {
      user_id: Number(m.user_id), username: m.username, role: m.role, is_active: m.is_active == null ? true : !!Number(m.is_active),
      assemblies, influencers: assemblies.reduce((s, a) => s + a.influencers, 0),
    };
  });
}

// Create / update a manager: the user and the EXACT set of assemblies they now manage. An assembly held by another manager is
// moved to this one (one manager per assembly). Returns { moved: [{ assembly_id, from_user_id }] } for the audit / message.
export async function saveInfluencerManager(userId, assemblyIds, by) {
  await ensureInfluencerManagers();
  const uid = Number(userId);
  const ids = [...new Set((assemblyIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const [u] = await query("SELECT id, username FROM users WHERE id = ?", [uid]);
  if (!u) return { error: "User not found.", status: 404 };
  if (ids.length) {
    const ok = await query(`SELECT id FROM locations WHERE type = 'assembly' AND id IN (${ids.map(() => "?").join(",")})`, ids);
    if (ok.length !== ids.length) return { error: "One or more selected Vidhan Sabhas no longer exist.", status: 400 };
  }
  const moved = ids.length
    ? (await query(`SELECT assembly_id, user_id FROM influencer_manager_assemblies WHERE user_id <> ? AND assembly_id IN (${ids.map(() => "?").join(",")})`, [uid, ...ids]))
        .map((r) => ({ assembly_id: Number(r.assembly_id), from_user_id: Number(r.user_id) }))
    : [];
  await query("INSERT INTO influencer_managers (user_id, created_by) VALUES (?, ?) ON DUPLICATE KEY UPDATE updated_at = CURRENT_TIMESTAMP", [uid, by ?? null]);
  if (ids.length) {
    await query(`DELETE FROM influencer_manager_assemblies WHERE user_id = ? AND assembly_id NOT IN (${ids.map(() => "?").join(",")})`, [uid, ...ids]);
    for (const a of ids) {
      // eslint-disable-next-line no-await-in-loop
      await query(
        `INSERT INTO influencer_manager_assemblies (assembly_id, user_id, assigned_by) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE assigned_at = IF(user_id = VALUES(user_id), assigned_at, CURRENT_TIMESTAMP),
                                 assigned_by = IF(user_id = VALUES(user_id), assigned_by, VALUES(assigned_by)),
                                 user_id = VALUES(user_id)`,
        [a, uid, by ?? null]
      );
    }
  } else {
    await query("DELETE FROM influencer_manager_assemblies WHERE user_id = ?", [uid]);
  }
  return { ok: true, username: u.username, assemblies: ids, moved };
}

// Remove a manager: their allocations are released (the influencers themselves are untouched).
export async function removeInfluencerManager(userId) {
  await ensureInfluencerManagers();
  const uid = Number(userId);
  const released = await query("SELECT assembly_id FROM influencer_manager_assemblies WHERE user_id = ?", [uid]);
  await query("DELETE FROM influencer_manager_assemblies WHERE user_id = ?", [uid]);
  const r = await query("DELETE FROM influencer_managers WHERE user_id = ?", [uid]);
  if (!r.affectedRows) return { error: "Influencer Manager not found.", status: 404 };
  return { ok: true, released: released.map((x) => Number(x.assembly_id)) };
}

// The influencer scope of a session for the /api/influencers routes:
//   { all: true }                      — holds the Influencers page itself (unchanged behaviour)
//   { all: false, assemblyIds: [...] } — an Influencer Manager without the page: only their allocated assemblies
//   null                               — no access at all
export async function influencerScope(session, hasPageItself) {
  if (!session?.user) return null;
  if (hasPageItself) return { all: true };
  const ids = await managerAssemblyIds(session.user.id);
  if (ids === null) return null;
  return { all: false, assemblyIds: ids };
}

// "AND assembly_id IN (…)" for a limited scope (no assemblies → nothing), "" for full access. `col` is the assembly column.
export function scopeSql(scope, col = "assembly_id") {
  if (!scope || scope.all) return { sql: "", params: [] };
  if (!scope.assemblyIds.length) return { sql: " AND 1 = 0", params: [] };
  return { sql: ` AND ${col} IN (${scope.assemblyIds.map(() => "?").join(",")})`, params: scope.assemblyIds };
}

export function scopeAllowsAssembly(scope, assemblyId) {
  if (!scope) return false;
  if (scope.all) return true;
  return scope.assemblyIds.includes(Number(assemblyId));
}
