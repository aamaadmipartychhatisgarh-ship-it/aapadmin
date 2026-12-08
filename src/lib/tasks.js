import { query } from "@/lib/db";
import { ensureShowForColumns } from "@/lib/taskShowFor";

// Whether the checklist table exists yet (added by add-task-subtasks). Cached so
// task reads don't hit information_schema every request; degrades gracefully to
// "no subtasks" pre-migration.
let hasSubtasksPromise;
export async function hasSubtasksTable() {
  if (!hasSubtasksPromise) {
    hasSubtasksPromise = query(
      `SELECT COUNT(*) AS n FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'task_subtasks'`
    ).then((r) => Number(r[0]?.n || 0) > 0).catch(() => { hasSubtasksPromise = undefined; return false; });
  }
  return hasSubtasksPromise;
}

// Whether tasks.contact_id exists yet. Cached, READ-ONLY (never runs DDL) so it
// is safe to call on the write path — unlike ensureTaskContactColumn(), which
// issues an ALTER TABLE + FK that can block on a metadata lock under concurrent
// load and hang the request. Task creation includes contact_id only when this
// says the column is present; otherwise the column is simply omitted.
let hasContactColPromise;
export async function hasTaskContactColumn() {
  if (!hasContactColPromise) {
    hasContactColPromise = query(
      `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'contact_id'`
    ).then((r) => Number(r[0]?.n || 0) > 0).catch(() => { hasContactColPromise = undefined; return false; });
  }
  return hasContactColPromise;
}

// Whether tasks.assigned_at exists yet (added by add-task-assigned-at). Cached.
let hasAssignedAtPromise;
export async function hasTaskAssignedAt() {
  if (!hasAssignedAtPromise) {
    hasAssignedAtPromise = query(
      `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'assigned_at'`
    ).then((r) => Number(r[0]?.n || 0) > 0).catch(() => { hasAssignedAtPromise = undefined; return false; });
  }
  return hasAssignedAtPromise;
}

// Whether tasks.start_date/duration_preset/duration_days exist yet (added by
// add-task-duration). Cached.
let hasDurationPromise;
export async function hasTaskDurationColumns() {
  if (!hasDurationPromise) {
    hasDurationPromise = query(
      `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'start_date'`
    ).then((r) => Number(r[0]?.n || 0) > 0).catch(() => { hasDurationPromise = undefined; return false; });
  }
  return hasDurationPromise;
}

// Fetch checklist items for a set of task ids in ONE query (no N+1), grouped by
// task_id and ordered by sort_order.
export async function subtasksByTask(taskIds) {
  if (!taskIds.length || !(await hasSubtasksTable())) return {};
  const sf = await ensureShowForColumns();   // each subtask's own Show For
  const ph = taskIds.map(() => "?").join(",");
  const rows = await query(
    `SELECT s.id, s.task_id, s.title, s.is_completed, s.sort_order, s.completed_at,
            ${sf ? "s.show_for_users, s.show_for_designations, s.visible_until," : "NULL AS show_for_users, NULL AS show_for_designations, NULL AS visible_until,"}
            u.username AS completed_by_name
       FROM task_subtasks s
       LEFT JOIN users u ON u.id = s.completed_by_user_id
      WHERE s.task_id IN (${ph})
      ORDER BY s.sort_order ASC, s.id ASC`,
    taskIds
  );
  const map = {};
  for (const r of rows) {
    (map[r.task_id] ||= []).push({
      id: r.id, title: r.title, is_completed: !!r.is_completed,
      completed_at: r.completed_at, completed_by_name: r.completed_by_name,
      show_for_users: r.show_for_users || null, show_for_designations: r.show_for_designations || null,
      visible_until: r.visible_until || null,
    });
  }
  return map;
}

// Recompute a master task's status from its checklist: all items done →
// completed, some → in_progress, none → pending. A task with NO checklist keeps
// whatever status was set manually (returns null).
export async function recomputeTaskStatus(taskId) {
  if (!(await hasSubtasksTable())) return null;
  const rows = await query("SELECT COUNT(*) AS total, SUM(is_completed) AS done FROM task_subtasks WHERE task_id = ?", [taskId]);
  const total = Number(rows[0]?.total || 0);
  if (total === 0) return null;
  const done = Number(rows[0]?.done || 0);
  const status = done === total ? "completed" : done > 0 ? "in_progress" : "pending";
  await query(
    `UPDATE tasks SET status = ?, completed_at = ${status === "completed" ? "NOW()" : "NULL"} WHERE id = ?`,
    [status, taskId]
  );
  return { status, total, done };
}

// ---------------------------------------------------------------------------
// TASK VISIBILITY WINDOW — a task can be given a period during which it shows in
// the portal (visible_from … visible_until). Before the window it is hidden from
// the assignee (admins see it as "Scheduled"); once the window ends it disappears
// from every task list, count and reminder automatically. Nothing is deleted —
// the row stays in the DB, and admins can still open it under "Expired".
// Both columns are optional: NULL = no limit on that side (old tasks unaffected).
// Times are stored as IST wall-clock DATETIMEs and compared with the IST "now"
// computed here, so the DB server's timezone never matters.
// ---------------------------------------------------------------------------
let visibilityPromise;
export function ensureTaskVisibilityColumns() {
  if (!visibilityPromise) {
    visibilityPromise = (async () => {
      const cols = await query(
        `SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tasks' AND COLUMN_NAME IN ('visible_from','visible_until')`
      );
      const have = new Set(cols.map((r) => r.c));
      const add = [];
      if (!have.has("visible_from")) add.push("ADD COLUMN visible_from DATETIME NULL");
      if (!have.has("visible_until")) add.push("ADD COLUMN visible_until DATETIME NULL, ADD INDEX idx_tasks_visible_until (visible_until)");
      if (add.length) await query(`ALTER TABLE tasks ${add.join(", ")}`);
      return true;
    })().catch((e) => { console.error("[tasks] visibility columns:", e?.message || e); visibilityPromise = undefined; return false; });
  }
  return visibilityPromise;
}

// Current IST wall-clock time as "YYYY-MM-DD HH:MM:SS".
export function nowIst() {
  return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 19).replace("T", " ");
}

// Normalise a client value ("2026-12-05T18:30", "2026-12-05 18:30:00") to a DATETIME string, or null.
export function toDateTime(v) {
  if (v == null || v === "") return null;
  const m = String(v).trim().match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return undefined; // invalid
  return `${m[1]} ${m[2]}:${m[3]}:${m[4] || "00"}`;
}

// SQL fragments (no leading AND) for the window, bound to `now`.
export const notExpiredSql = (a = "t") => `(${a}.visible_until IS NULL OR ${a}.visible_until > ?)`;
export const startedSql = (a = "t") => `(${a}.visible_from IS NULL OR ${a}.visible_from <= ?)`;
export const expiredSql = (a = "t") => `(${a}.visible_until IS NOT NULL AND ${a}.visible_until <= ?)`;
