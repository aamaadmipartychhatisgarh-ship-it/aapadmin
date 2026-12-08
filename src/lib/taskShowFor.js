import { query } from "@/lib/db";
import { normalizeRole, ROLES } from "@/lib/permissions";

// SHOW FOR — every Task and every Subtask can be limited to chosen USERS and/or DESIGNATIONS, each on its own:
//   show_for_users         "3,8"     user ids
//   show_for_designations  "12,40"   designation ids (a user matches through the designations of their linked Contact)
// Both empty (NULL) = no limit: the task / subtask is seen exactly as before (assignees, teams, oversight).
// When set, ONLY the chosen users / users holding a chosen designation see it (a chosen user also gets it in "My Tasks"),
// plus whoever created the task and Super Admin / State Admin (they manage tasks). A subtask's setting never changes its task's
// setting or any other subtask's — each is checked separately.

let colsPromise;
export function ensureShowForColumns() {
  if (!colsPromise) {
    colsPromise = (async () => {
      for (const table of ["tasks", "task_subtasks"]) {
        const exists = await query(`SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`, [table]);
        if (!Number(exists[0]?.n)) continue;
        const have = new Set((await query(
          `SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME IN ('show_for_users','show_for_designations','visible_until')`, [table])).map((r) => r.c));
        const add = [];
        // A subtask's own SHOW FOR duration (the task's is tasks.visible_until): after it, the subtask leaves users' dashboards.
        if (table === "task_subtasks" && !have.has("visible_until")) add.push("ADD COLUMN visible_until DATETIME NULL");
        if (!have.has("show_for_users")) add.push("ADD COLUMN show_for_users VARCHAR(2000) NULL");
        if (!have.has("show_for_designations")) add.push("ADD COLUMN show_for_designations VARCHAR(2000) NULL");
        if (add.length) await query(`ALTER TABLE ${table} ${add.join(", ")}`);
      }
      return true;
    })().catch((e) => { console.error("[tasks] show-for columns:", e?.message || e); colsPromise = undefined; return false; });
  }
  return colsPromise;
}

export function parseIdList(v) {
  const arr = Array.isArray(v) ? v : String(v ?? "").split(",");
  return [...new Set(arr.map((x) => Number(String(x).trim())).filter((n) => Number.isInteger(n) && n > 0))];
}
// Client value { users: [], designations: [] } → the two stored columns (null when empty).
export function showForColumns(sf) {
  const u = parseIdList(sf?.users), d = parseIdList(sf?.designations);
  return { show_for_users: u.length ? u.join(",") : null, show_for_designations: d.length ? d.join(",") : null };
}
export const showForOf = (row) => ({ users: parseIdList(row?.show_for_users), designations: parseIdList(row?.show_for_designations) });

// Who is looking: { id, exempt, designations: [ids] }. userId = the acting user (a previewing Super Admin sees as that caller).
export async function taskViewer(session, userId = null) {
  const id = Number(userId || session?.user?.id) || 0;
  const previewing = userId && String(userId) !== String(session?.user?.id);
  const role = normalizeRole(session?.user?.role);
  const exempt = !previewing && (role === ROLES.SUPER_ADMIN || role === ROLES.STATE_ADMIN);
  let designations = [];
  try {
    const rows = await query(
      `SELECT cd.designation_id AS d FROM users u JOIN contact_designations cd ON cd.contact_id = u.contact_id WHERE u.id = ?
       UNION SELECT c.designation_id AS d FROM users u JOIN contacts c ON c.id = u.contact_id WHERE u.id = ? AND c.designation_id IS NOT NULL`,
      [id, id]);
    designations = parseIdList(rows.map((r) => r.d));
  } catch { /* no linked contact / tables → no designation */ }
  return { id, exempt, designations };
}

// SQL (no leading AND) — "this viewer is chosen in the row's Show For".
export function chosenSql(viewer, a = "t") {
  const parts = [`FIND_IN_SET(?, ${a}.show_for_users)`];
  const params = [String(viewer.id)];
  for (const d of viewer.designations) { parts.push(`FIND_IN_SET(?, ${a}.show_for_designations)`); params.push(String(d)); }
  return { sql: `(${parts.join(" OR ")})`, params };
}
// SQL (no leading AND) — "this viewer may see the task" (no Show For, or chosen, or its creator). Exempt viewers: no condition.
export function taskVisibleSql(viewer, a = "t") {
  if (viewer.exempt) return null;
  const c = chosenSql(viewer, a);
  return {
    sql: `((${a}.show_for_users IS NULL AND ${a}.show_for_designations IS NULL) OR ${a}.created_by_user_id = ? OR ${c.sql})`,
    params: [viewer.id, ...c.params],
  };
}
// JS check for one subtask (row has show_for_users / show_for_designations). taskCreatorId: the parent task's creator.
export function subtaskVisible(sub, viewer, taskCreatorId) {
  if (viewer.exempt) return true;
  const u = parseIdList(sub.show_for_users), d = parseIdList(sub.show_for_designations);
  if (!u.length && !d.length) return true;
  if (String(taskCreatorId) === String(viewer.id)) return true;
  return u.includes(viewer.id) || d.some((x) => viewer.designations.includes(x));
}
