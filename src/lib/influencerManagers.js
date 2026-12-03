import { query } from "@/lib/db";

// INFLUENCER MANAGERS — an existing PERSON made responsible for the Influencers of whole Vidhan Sabhas (assemblies). The person
// is picked from the app's people: a login USER, or any CONTACT already in the system (a contact whose login user exists is
// stored as that user).
//
//   • influencer_managers            one row per manager: id, user_id (login user) and/or contact_id (contact), so a manager
//                                    can exist before any assembly is allocated.
//   • influencer_manager_assemblies  assembly → manager (manager_id). The assembly is the PRIMARY KEY, so an assembly has at most
//                                    ONE manager; allocating it to another manager moves it. Every influencer in an allocated
//                                    assembly — now and added later — belongs to that manager automatically.
//
// Access (lib/pageAccess + the /api/influencers routes):
//   • A user who already holds the Influencers page (role baseline / Page Access) keeps EXACTLY what they had — all influencers.
//   • A manager who can log in (their user, or a user linked to their contact) but does not hold the page gets the Influencers
//     page for their allocated assemblies ONLY — list, counts, export, view, add, edit and delete are limited on the server.
//   • A contact-only manager (no login) is recorded and shown as the assembly's manager; there is no login to scope.
// Additive only: the v1 tables (keyed by user_id) are upgraded in place and every existing manager / allocation is kept.

let ensured = false;
async function columnsOf(table) {
  return new Set((await query(
    "SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", [table]
  )).map((r) => r.c));
}
export async function ensureInfluencerManagers() {
  if (ensured) return;
  await query(`CREATE TABLE IF NOT EXISTS influencer_managers (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id INT NULL,
    contact_id INT NULL,
    influencer_id INT NULL,
    created_by INT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_im_user (user_id),
    UNIQUE KEY uq_im_contact (contact_id),
    UNIQUE KEY uq_im_influencer (influencer_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await query(`CREATE TABLE IF NOT EXISTS influencer_manager_assemblies (
    assembly_id INT NOT NULL PRIMARY KEY,
    manager_id INT NULL,
    user_id INT NULL,
    assigned_by INT NULL,
    assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_ima_manager (manager_id),
    KEY idx_ima_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // v1 → v2 upgrade (v1: influencer_managers keyed by user_id; allocations by user_id). Rows are kept and linked.
  const mc = await columnsOf("influencer_managers");
  if (!mc.has("id")) {
    await query(`ALTER TABLE influencer_managers DROP PRIMARY KEY,
      ADD COLUMN id INT NOT NULL AUTO_INCREMENT PRIMARY KEY FIRST,
      MODIFY user_id INT NULL,
      ADD COLUMN contact_id INT NULL AFTER user_id,
      ADD UNIQUE KEY uq_im_user (user_id),
      ADD UNIQUE KEY uq_im_contact (contact_id)`);
  }
  // v3: an INFLUENCER can be made a manager (Influencers list → "Create Manager" on the row).
  if (!(await columnsOf("influencer_managers")).has("influencer_id")) {
    await query("ALTER TABLE influencer_managers ADD COLUMN influencer_id INT NULL AFTER contact_id, ADD UNIQUE KEY uq_im_influencer (influencer_id)");
  }
  const ac = await columnsOf("influencer_manager_assemblies");
  if (!ac.has("manager_id")) {
    await query("ALTER TABLE influencer_manager_assemblies ADD COLUMN manager_id INT NULL AFTER assembly_id, MODIFY user_id INT NULL, ADD KEY idx_ima_manager (manager_id)");
    await query("UPDATE influencer_manager_assemblies ima JOIN influencer_managers m ON m.user_id = ima.user_id SET ima.manager_id = m.id WHERE ima.manager_id IS NULL");
  }
  ensured = true;
}

// The manager rows that belong to a logged-in user: their own user row, or the contact their login is linked to.
async function managerIdsForUser(uid) {
  return (await query(
    `SELECT m.id FROM influencer_managers m
      WHERE m.user_id = ?
         OR (m.contact_id IS NOT NULL AND m.contact_id = (SELECT u.contact_id FROM users u WHERE u.id = ?))`,
    [uid, uid]
  )).map((r) => Number(r.id));
}

// Assembly ids allocated to this logged-in user, or null when they are not an Influencer Manager.
export async function managerAssemblyIds(userId) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) return null;
  try {
    await ensureInfluencerManagers();
    const ids = await managerIdsForUser(uid);
    if (!ids.length) return null;
    return (await query(`SELECT assembly_id FROM influencer_manager_assemblies WHERE manager_id IN (${ids.map(() => "?").join(",")})`, ids))
      .map((r) => Number(r.assembly_id));
  } catch (e) {
    console.error("[influencer managers] lookup:", e?.message || e);
    return null;
  }
}

export async function isInfluencerManager(userId) {
  return (await managerAssemblyIds(userId)) !== null;
}

// Display fields of a manager row (aliases m = influencer_managers, mu = users, mc = contact). Name: the contact's person name
// (the manager's own contact, else their login's linked contact), else the username.
export const MANAGER_DISPLAY_JOINS = `
  LEFT JOIN users mu ON mu.id = m.user_id
  LEFT JOIN contacts mc ON mc.id = COALESCE(m.contact_id, mu.contact_id)
  LEFT JOIN influencers mi ON mi.id = m.influencer_id`;
export const MANAGER_DISPLAY_COLS = `
  COALESCE(NULLIF(TRIM(mi.name), ''), NULLIF(TRIM(mc.person_name), ''), mu.username) AS manager_name,
  mu.username AS manager_username, mu.role AS manager_role,
  COALESCE(NULLIF(TRIM(mi.photo_url), ''), NULLIF(TRIM(mc.photo_url), ''), NULLIF(TRIM(mu.photo_url), '')) AS manager_photo,
  COALESCE(mi.phone, mc.phone_number) AS manager_phone`;

// Every manager with their person details and allocated assemblies (+ live influencer count per assembly).
export async function listInfluencerManagers() {
  await ensureInfluencerManagers();
  const managers = await query(
    `SELECT m.id, m.user_id, m.contact_id, m.influencer_id, mu.is_active, ${MANAGER_DISPLAY_COLS}
       FROM influencer_managers m ${MANAGER_DISPLAY_JOINS}
      ORDER BY manager_name`
  );
  const asm = await query(
    `SELECT ima.manager_id, ima.assembly_id, l.name,
            (SELECT COUNT(*) FROM influencers i WHERE i.assembly_id = ima.assembly_id) AS influencers
       FROM influencer_manager_assemblies ima
       LEFT JOIN locations l ON l.id = ima.assembly_id
      WHERE ima.manager_id IS NOT NULL
      ORDER BY l.name`
  );
  const by = new Map();
  for (const a of asm) {
    if (!by.has(a.manager_id)) by.set(a.manager_id, []);
    by.get(a.manager_id).push({ id: Number(a.assembly_id), name: a.name || `#${a.assembly_id}`, influencers: Number(a.influencers) || 0 });
  }
  return managers.map((m) => {
    const assemblies = by.get(m.id) || [];
    return {
      id: Number(m.id), user_id: m.user_id != null ? Number(m.user_id) : null, contact_id: m.contact_id != null ? Number(m.contact_id) : null,
      influencer_id: m.influencer_id != null ? Number(m.influencer_id) : null,
      name: m.manager_name || (m.influencer_id ? `Influencer #${m.influencer_id}` : m.contact_id ? `Contact #${m.contact_id}` : `User #${m.user_id}`), username: m.manager_username || null,
      role: m.manager_role || null, photo_url: m.manager_photo || null, phone: m.manager_phone || null,
      can_login: m.user_id != null, is_active: m.is_active == null ? true : !!Number(m.is_active),
      assemblies, influencers: assemblies.reduce((s, a) => s + a.influencers, 0),
    };
  });
}

// Resolve the picked person to a manager row (created when new). { user_id } or { contact_id }; a contact with a login user is
// stored as that user, so the same person never becomes two managers.
async function resolveManager({ userId, contactId, influencerId }, by) {
  let uid = Number(userId) || null;
  let cid = Number(contactId) || null;
  const iid = Number(influencerId) || null;
  if (iid && !uid && !cid) {
    const [inf] = await query("SELECT id, phone FROM influencers WHERE id = ?", [iid]);
    if (!inf) return { error: "Influencer not found.", status: 404 };
    // The influencer's own row (kept even when a login is found, so the Influencers list shows them as a manager). When their
    // mobile belongs to a contact with a login user, that user is linked too, so they can open their Vidhan Sabhas in the app.
    const ten = String(inf.phone || "").replace(/\D/g, "").slice(-10);
    let loginId = null;
    if (ten.length === 10) {
      const [lu] = await query(
        `SELECT u.id FROM users u JOIN contacts c ON c.id = u.contact_id
          WHERE (u.is_active IS NULL OR u.is_active = 1) AND RIGHT(REGEXP_REPLACE(COALESCE(c.phone_number, ''), '[^0-9]', ''), 10) = ?
            AND NOT EXISTS (SELECT 1 FROM influencer_managers x WHERE x.user_id = u.id AND (x.influencer_id IS NULL OR x.influencer_id <> ?))
          ORDER BY u.id LIMIT 1`, [ten, iid]).catch(() => []);
      if (lu) loginId = Number(lu.id);
    }
    await query("INSERT INTO influencer_managers (influencer_id, user_id, created_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE updated_at = CURRENT_TIMESTAMP, user_id = COALESCE(user_id, VALUES(user_id))", [iid, loginId, by ?? null]);
    const [m] = await query("SELECT id, user_id FROM influencer_managers WHERE influencer_id = ?", [iid]);
    return { managerId: Number(m.id), userId: m.user_id != null ? Number(m.user_id) : null };
  }
  if (cid && !uid) {
    const [c] = await query("SELECT id, person_name FROM contacts WHERE id = ?", [cid]);
    if (!c) return { error: "Contact not found.", status: 404 };
    const [lu] = await query("SELECT id FROM users WHERE contact_id = ? AND (is_active IS NULL OR is_active = 1) ORDER BY id LIMIT 1", [cid]);
    if (lu) { uid = Number(lu.id); cid = null; }
  }
  if (uid) {
    const [u] = await query("SELECT id FROM users WHERE id = ?", [uid]);
    if (!u) return { error: "User not found.", status: 404 };
    await query("INSERT INTO influencer_managers (user_id, created_by) VALUES (?, ?) ON DUPLICATE KEY UPDATE updated_at = CURRENT_TIMESTAMP", [uid, by ?? null]);
    const [m] = await query("SELECT id FROM influencer_managers WHERE user_id = ?", [uid]);
    return { managerId: Number(m.id), userId: uid };
  }
  if (cid) {
    await query("INSERT INTO influencer_managers (contact_id, created_by) VALUES (?, ?) ON DUPLICATE KEY UPDATE updated_at = CURRENT_TIMESTAMP", [cid, by ?? null]);
    const [m] = await query("SELECT id FROM influencer_managers WHERE contact_id = ?", [cid]);
    return { managerId: Number(m.id), userId: null };
  }
  return { error: "Choose the person to make Influencer Manager.", status: 400 };
}

// Create / update a manager and the EXACT set of assemblies they now manage. `who` is { managerId } (an existing manager) or
// { userId } / { contactId } (a person). An assembly held by another manager is moved to this one.
export async function saveInfluencerManager(who, assemblyIds, by) {
  await ensureInfluencerManagers();
  const ids = [...new Set((assemblyIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (ids.length) {
    const ok = await query(`SELECT id FROM locations WHERE type = 'assembly' AND id IN (${ids.map(() => "?").join(",")})`, ids);
    if (ok.length !== ids.length) return { error: "One or more selected Vidhan Sabhas no longer exist.", status: 400 };
  }
  let managerId, userId;
  if (who?.managerId) {
    const [m] = await query("SELECT id, user_id FROM influencer_managers WHERE id = ?", [Number(who.managerId)]);
    if (!m) return { error: "Influencer Manager not found.", status: 404 };
    managerId = Number(m.id); userId = m.user_id != null ? Number(m.user_id) : null;
  } else {
    const r = await resolveManager(who || {}, by);
    if (r.error) return r;
    managerId = r.managerId; userId = r.userId;
  }
  const moved = ids.length
    ? (await query(`SELECT assembly_id, manager_id FROM influencer_manager_assemblies WHERE (manager_id IS NULL OR manager_id <> ?) AND assembly_id IN (${ids.map(() => "?").join(",")})`, [managerId, ...ids]))
        .map((r) => ({ assembly_id: Number(r.assembly_id), from_manager_id: r.manager_id != null ? Number(r.manager_id) : null }))
    : [];
  if (ids.length) {
    await query(`DELETE FROM influencer_manager_assemblies WHERE manager_id = ? AND assembly_id NOT IN (${ids.map(() => "?").join(",")})`, [managerId, ...ids]);
    for (const a of ids) {
      // eslint-disable-next-line no-await-in-loop
      await query(
        `INSERT INTO influencer_manager_assemblies (assembly_id, manager_id, user_id, assigned_by) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE assigned_at = IF(manager_id <=> VALUES(manager_id), assigned_at, CURRENT_TIMESTAMP),
                                 assigned_by = IF(manager_id <=> VALUES(manager_id), assigned_by, VALUES(assigned_by)),
                                 user_id = VALUES(user_id),
                                 manager_id = VALUES(manager_id)`,
        [a, managerId, userId, by ?? null]
      );
    }
  } else {
    await query("DELETE FROM influencer_manager_assemblies WHERE manager_id = ?", [managerId]);
  }
  const [row] = (await listInfluencerManagers()).filter((m) => m.id === managerId);
  return { ok: true, manager_id: managerId, name: row?.name || "Manager", can_login: !!row?.can_login, assemblies: ids, moved };
}

// Remove a manager: their allocations are released (the influencers themselves are untouched).
export async function removeInfluencerManager(managerId) {
  await ensureInfluencerManagers();
  const id = Number(managerId);
  const released = await query("SELECT assembly_id FROM influencer_manager_assemblies WHERE manager_id = ?", [id]);
  await query("DELETE FROM influencer_manager_assemblies WHERE manager_id = ?", [id]);
  const r = await query("DELETE FROM influencer_managers WHERE id = ?", [id]);
  if (!r.affectedRows) return { error: "Influencer Manager not found.", status: 404 };
  return { ok: true, released: released.map((x) => Number(x.assembly_id)) };
}

// People to pick from, searched on the server: login users and contacts (name, mobile, username, role). A contact that is
// linked to a login user is shown once, as that user.
export async function searchManagerCandidates(q, limit = 30, { assemblyId = null } = {}) {
  await ensureInfluencerManagers();
  const words = String(q || "").trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
  const asm = Number(assemblyId) || null;
  // No text yet but a Vidhan Sabha is known (manager screen opened from that assembly): suggest its influencers.
  if (!words.length) {
    if (!asm) return [];
    const rows = await query(
      `SELECT i.id, i.name, i.phone, i.photo_url, COALESCE(l.name, i.assembly_name) AS assembly_name, m.id AS manager_id
         FROM influencers i LEFT JOIN influencer_managers m ON m.influencer_id = i.id
         LEFT JOIN locations l ON l.id = i.assembly_id
        WHERE i.assembly_id = ? AND i.name IS NOT NULL AND i.name <> ''
        ORDER BY i.name LIMIT ${Number(limit) | 0}`, [asm]);
    return rows.map((i) => ({ kind: "influencer", influencer_id: Number(i.id), user_id: null, contact_id: null, name: i.name, username: null,
      role: "influencer", assembly: i.assembly_name || null, phone: i.phone || null, photo_url: i.photo_url || null, can_login: null,
      manager_id: i.manager_id ? Number(i.manager_id) : null }));
  }
  const like = (w) => `%${w}%`;
  const uWhere = words.map(() => "(LOWER(u.username) LIKE ? OR LOWER(u.role) LIKE ? OR LOWER(COALESCE(c.person_name,'')) LIKE ? OR COALESCE(c.phone_number,'') LIKE ?)").join(" AND ");
  const users = await query(
    `SELECT u.id, u.username, u.role, u.photo_url, u.contact_id, c.person_name, c.phone_number, c.photo_url AS c_photo,
            m.id AS manager_id
       FROM users u
       LEFT JOIN contacts c ON c.id = u.contact_id
       LEFT JOIN influencer_managers m ON m.user_id = u.id
      WHERE (u.is_active IS NULL OR u.is_active = 1) AND ${uWhere}
      ORDER BY u.username LIMIT ${Number(limit) | 0}`,
    words.flatMap((w) => [like(w), like(w), like(w), like(w)])
  );
  const linked = new Set(users.map((u) => Number(u.contact_id)).filter(Boolean));
  const cWhere = words.map(() => "(LOWER(c.person_name) LIKE ? OR c.phone_number LIKE ?)").join(" AND ");
  const contacts = await query(
    `SELECT c.id, c.person_name, c.phone_number, c.photo_url, l.name AS assembly, lu.id AS login_user_id, lu.username AS login_username,
            m.id AS manager_id
       FROM contacts c
       LEFT JOIN locations l ON l.id = c.assembly_id
       LEFT JOIN users lu ON lu.contact_id = c.id AND (lu.is_active IS NULL OR lu.is_active = 1)
       LEFT JOIN influencer_managers m ON m.contact_id = c.id OR (lu.id IS NOT NULL AND m.user_id = lu.id)
      WHERE c.person_name IS NOT NULL AND c.person_name <> '' AND ${cWhere}
      ORDER BY c.person_name LIMIT ${Number(limit) | 0}`,
    words.flatMap((w) => [like(w), like(w)])
  );
  const out = users.map((u) => ({
    kind: "user", user_id: Number(u.id), contact_id: null,
    name: u.person_name || u.username, username: u.username, role: u.role,
    phone: u.phone_number || null, photo_url: u.c_photo || u.photo_url || null, can_login: true, manager_id: u.manager_id ? Number(u.manager_id) : null,
  }));
  const seen = new Set();
  for (const c of contacts) {
    if (linked.has(Number(c.id)) || seen.has(Number(c.id))) continue;
    seen.add(Number(c.id));
    out.push({
      kind: c.login_user_id ? "user" : "contact", user_id: c.login_user_id ? Number(c.login_user_id) : null, contact_id: c.login_user_id ? null : Number(c.id),
      name: c.person_name, username: c.login_username || null, role: c.login_user_id ? null : "contact", assembly: c.assembly || null,
      phone: c.phone_number || null, photo_url: c.photo_url || null, can_login: !!c.login_user_id, manager_id: c.manager_id ? Number(c.manager_id) : null,
    });
  }
  // Influencers (by name / mobile) — any district; those of the given Vidhan Sabha first.
  const iWhere = words.map(() => "(LOWER(i.name) LIKE ? OR i.phone LIKE ?)").join(" AND ");
  const infl = await query(
    `SELECT i.id, i.name, i.phone, i.photo_url, i.assembly_id, COALESCE(l.name, i.assembly_name) AS assembly_name, m.id AS manager_id
       FROM influencers i LEFT JOIN influencer_managers m ON m.influencer_id = i.id
       LEFT JOIN locations l ON l.id = i.assembly_id
      WHERE i.name IS NOT NULL AND i.name <> '' AND ${iWhere}
      ORDER BY (i.assembly_id <=> ?) DESC, i.name LIMIT ${Number(limit) | 0}`,
    [...words.flatMap((w) => [like(w), like(w)]), asm]
  ).catch(() => []);
  for (const i of infl) {
    out.push({ kind: "influencer", influencer_id: Number(i.id), user_id: null, contact_id: null, name: i.name, username: null,
      role: "influencer", assembly: i.assembly_name || null, phone: i.phone || null, photo_url: i.photo_url || null, can_login: null,
      manager_id: i.manager_id ? Number(i.manager_id) : null, _here: asm != null && Number(i.assembly_id) === asm });
  }
  const first = words[0];
  const rank = (p) => (p._here ? -1 : 0) + (String(p.name || "").toLowerCase().startsWith(first) || String(p.username || "").toLowerCase().startsWith(first) ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name))).slice(0, limit);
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
