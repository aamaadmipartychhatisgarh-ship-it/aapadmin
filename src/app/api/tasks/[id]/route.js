import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isOversight, isCaller } from "@/lib/permissions";
import { query } from "@/lib/db";
import { notifyTaskCreated } from "@/lib/notify";
import { recomputeTaskStatus, hasSubtasksTable, hasTaskAssignedAt, hasTaskDurationColumns, ensureTaskVisibilityColumns, toDateTime } from "@/lib/tasks";
import { addDays } from "@/lib/taskDuration";
import { emitLiveEvent, LIVE_EVENTS } from "@/lib/liveEvents";
import { ensureShowForColumns, showForColumns, taskViewer, subtaskVisible } from "@/lib/taskShowFor";

export async function PUT(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    const { id } = await params;
    const d = await req.json();

    // Assignees can update status of their own tasks (directly assigned or via
    // a team they belong to); oversight can edit anything.
    if (!isOversight(session)) {
      const [row] = await query("SELECT assigned_to_user_id, assigned_to_team_id, contact_id FROM tasks WHERE id = ?", [id])
        .catch(() => query("SELECT assigned_to_user_id, assigned_to_team_id, NULL AS contact_id FROM tasks WHERE id = ?", [id]));
      let mine = row && String(row.assigned_to_user_id) === String(session.user.id);
      if (!mine && row?.assigned_to_team_id) {
        const member = await query(
          "SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ? LIMIT 1",
          [row.assigned_to_team_id, session.user.id]
        ).catch(() => []);
        mine = member.length > 0;
      }
      // Contact-linked tasks are workable by any caller — they update the status
      // right from the workspace while calling that contact.
      if (!mine && row?.contact_id && isCaller(session)) mine = true;
      if (!mine) {
        return NextResponse.json({ message: "Forbidden" }, { status: 403 });
      }
    }

    const hasDuration = await hasTaskDurationColumns();
    // Description has been retired from the Tasks module — it's no longer an
    // editable field (the column stays for existing rows but is never updated).
    const fields = isOversight(session)
      ? ["title", "priority", "status", "deadline", "assigned_to_user_id", "assigned_to_team_id", "district_id",
         ...(hasDuration ? ["start_date", "duration_preset", "duration_days"] : [])]
      : ["status"];
    // The duration picker drives the deadline: if both start_date and
    // duration_days are being set, recompute deadline from them instead of
    // trusting a stale/absent value from the client.
    if (hasDuration && isOversight(session) && "start_date" in d && "duration_days" in d && d.start_date && d.duration_days) {
      d.deadline = addDays(d.start_date, d.duration_days);
    }
    const sets = [], vals = [];
    for (const f of fields) if (f in d) { sets.push(`${f} = ?`); vals.push(d[f] === "" ? null : d[f]); }
    // Show-in-portal window (oversight only). Extending visible_until brings an expired task back.
    if (isOversight(session) && ("visible_from" in d || "visible_until" in d) && (await ensureTaskVisibilityColumns())) {
      const vf = toDateTime(d.visible_from), vu = toDateTime(d.visible_until);
      if (vf === undefined || vu === undefined) return NextResponse.json({ message: "Invalid show-in-portal date/time." }, { status: 400 });
      if (vf && vu && vu <= vf) return NextResponse.json({ message: "The task must be shown until a time after it starts showing." }, { status: 400 });
      if ("visible_from" in d) { sets.push("visible_from = ?"); vals.push(vf); }
      if ("visible_until" in d) {
        // SHOW FOR is mandatory: a duration or an explicit "Always".
        if (!vu && d.show_always !== true) return NextResponse.json({ message: "Select Show For — how long this task stays on the users' dashboards." }, { status: 400 });
        sets.push("visible_until = ?"); vals.push(vu);
      }
    }
    // Show For of THIS task (oversight only) — its subtasks keep their own.
    const hasShowFor = await ensureShowForColumns();
    if (isOversight(session) && hasShowFor && "show_for" in d) {
      const sf = showForColumns(d.show_for);
      sets.push("show_for_users = ?", "show_for_designations = ?"); vals.push(sf.show_for_users, sf.show_for_designations);
    }
    if ("status" in d && d.status === "completed") sets.push("completed_at = NOW()");
    // Reassigning (changing the assignee/team) refreshes assigned_at to now, so
    // the list re-sorts the task to the top by latest assignment.
    if (isOversight(session) && (("assigned_to_user_id" in d && d.assigned_to_user_id) || ("assigned_to_team_id" in d && d.assigned_to_team_id)) && (await hasTaskAssignedAt())) {
      sets.push("assigned_at = NOW()");
    }
    if (!sets.length) return NextResponse.json({ message: "No fields" }, { status: 400 });
    const isCompleting = "status" in d && d.status === "completed";
    vals.push(id);
    await query(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`, vals);
    if (isCompleting) emitLiveEvent(LIVE_EVENTS.TASK_COMPLETED, { task_id: id });

    // Reconcile the checklist (oversight edits only): keep items by id (update
    // title/order, preserving completion), insert new ones, delete removed ones,
    // then recompute the master status from the resulting checklist.
    if (isOversight(session) && Array.isArray(d.subtasks) && (await hasSubtasksTable())) {
      const incoming = d.subtasks
        .map((s, i) => ({ id: s?.id ? Number(s.id) : null, title: String(s?.title || "").trim(), sort: i, sfGiven: !!(s && typeof s === "object" && "show_for" in s), sf: showForColumns(s?.show_for),
          vuGiven: !!(s && typeof s === "object" && "visible_until" in s), vu: toDateTime(s?.visible_until), always: s?.show_always === true }))
        .filter((s) => s.title);
      // Each subtask's Show For duration: mandatory for a new subtask, and whenever it is sent.
      for (const s of incoming) {
        if (s.vu === undefined) return NextResponse.json({ message: `Invalid Show For time for subtask "${s.title}".` }, { status: 400 });
        if ((!s.id || s.vuGiven) && !s.vu && !s.always) return NextResponse.json({ message: `Select Show For for subtask "${s.title}".` }, { status: 400 });
      }
      const existing = await query(`SELECT id${hasShowFor ? ", show_for_users, show_for_designations" : ""} FROM task_subtasks WHERE task_id = ?`, [id]);
      const keep = new Set(incoming.filter((s) => s.id).map((s) => s.id));
      // A subtask hidden from this editor by its Show For never reached their form — it is not "removed", so it is kept.
      const [own] = await query("SELECT created_by_user_id FROM tasks WHERE id = ?", [id]);
      const editor = hasShowFor ? await taskViewer(session) : null;
      const toDelete = existing.filter((r) => !editor || subtaskVisible(r, editor, own?.created_by_user_id)).map((r) => r.id).filter((eid) => !keep.has(eid));
      if (toDelete.length) await query(`DELETE FROM task_subtasks WHERE id IN (${toDelete.map(() => "?").join(",")})`, toDelete);
      for (const s of incoming) {
        // Each subtask's own Show For (only when sent — an edit that does not send it leaves it as it was).
        if (s.id) {
          if (hasShowFor && s.sfGiven) await query("UPDATE task_subtasks SET title = ?, sort_order = ?, show_for_users = ?, show_for_designations = ? WHERE id = ? AND task_id = ?", [s.title, s.sort, s.sf.show_for_users, s.sf.show_for_designations, s.id, id]);
          else await query("UPDATE task_subtasks SET title = ?, sort_order = ? WHERE id = ? AND task_id = ?", [s.title, s.sort, s.id, id]);
          if (hasShowFor && s.vuGiven) await query("UPDATE task_subtasks SET visible_until = ? WHERE id = ? AND task_id = ?", [s.vu || null, s.id, id]);
        } else if (hasShowFor) await query("INSERT INTO task_subtasks (task_id, title, sort_order, show_for_users, show_for_designations, visible_until) VALUES (?, ?, ?, ?, ?, ?)", [id, s.title, s.sort, s.sf.show_for_users, s.sf.show_for_designations, s.vu || null]);
        else await query("INSERT INTO task_subtasks (task_id, title, sort_order) VALUES (?, ?, ?)", [id, s.title, s.sort]);
      }
      const recomputed = await recomputeTaskStatus(id);
      if (recomputed?.status === "completed") emitLiveEvent(LIVE_EVENTS.TASK_COMPLETED, { task_id: id });
    }

    // If an oversight edit (re)assigned the task, alert the new assignee(s).
    if (isOversight(session) && (("assigned_to_user_id" in d && d.assigned_to_user_id) || ("assigned_to_team_id" in d && d.assigned_to_team_id))) {
      let title = d.title;
      if (title === undefined) {
        const [t] = await query("SELECT title FROM tasks WHERE id = ?", [id]);
        title = title ?? t?.title;
      }
      await notifyTaskCreated({
        taskId: id,
        title,
        assignedToUserId: d.assigned_to_user_id || null,
        assignedToTeamId: d.assigned_to_team_id || null,
        districtId: d.district_id || null,
        contactId: d.contact_id || null,
        createdByUserId: session.user.id,
        createdByName: session.user.name || session.user.username || null,
      });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("task PUT error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    // Oversight only (never a plain caller) — server-side, so hiding the button
    // is not the only protection.
    if (!session || !isOversight(session)) return NextResponse.json({ message: "Unauthorized" }, { status: 403 });
    const { id } = await params;
    const taskId = Number(id);
    if (!Number.isInteger(taskId) || taskId <= 0) return NextResponse.json({ message: "Invalid task id." }, { status: 400 });
    // Confirm the task exists first, so a delete of a missing id is a clear 404.
    const [existing] = await query("SELECT id FROM tasks WHERE id = ?", [taskId]);
    if (!existing) return NextResponse.json({ message: "Task not found." }, { status: 404 });
    // Remove the task's checklist rows first (avoid orphans), then the task.
    await query("DELETE FROM task_subtasks WHERE task_id = ?", [taskId]).catch(() => {});
    await query("DELETE FROM tasks WHERE id = ?", [taskId]);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("task DELETE error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
