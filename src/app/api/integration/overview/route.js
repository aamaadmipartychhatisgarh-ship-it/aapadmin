import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { checkIntegrationKey } from "@/lib/integrationKey";
import { buildOverviewSummary } from "@/lib/overviewSummary";
import { assignmentCountsByCaller, EMPTY_ASSIGNMENT } from "@/lib/allCalls";
import { RFA_STATUSES } from "@/lib/rfa";
import { contactsByAssembly, workerAssemblyReconciliation } from "@/lib/workerCounts";
import { influencerAssemblyCounts } from "@/lib/influencerCounts";
import { influencerStats } from "@/lib/influencerStats";
import { photoThumbs } from "@/lib/overviewThumbs";

// GET /api/integration/overview — READ-ONLY statistics for the Personal App's Overview page.
//
// Server to server, by the shared key (lib/integrationKey.js); no session, no cookie, nothing written.
// Every figure comes from the SAME functions and rules this app's own dashboard uses:
//   RfA Review          contact_rfa_reviews by status, as /api/rfa counts them (live rows only)
//   Today's Calling     buildOverviewSummary (State Overview), today in IST; pending = assigned − completed (assignmentCountsByCaller)
//   Top Callers         the State Overview's top_callers for today (ranked by total calls, then connected), with photos
//   Worker by Assembly  contactsByAssembly over the assembly master, as /api/dashboard/assembly-breakdown
//   Influencer by Asm.  influencerAssemblyCounts + influencerStats (joined / pending / cancelled per assembly)
//   Social Media Team   the State Overview's social snapshot + each social_media member's posts and tasks
//   Users & Tasks       every active user (not workers) with their tasks: assigned to them or to their team, IST today
// State-wide (no territory filter). Each section is built on its own: one failing returns null for that
// section and its name in `errors`, never a broken response. "today" is the IST date, as the dashboard's.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate, private, max-age=0" };
const IST = "+05:30";
const n = (v) => Number(v) || 0;
const TOP_CALLERS = 10;

async function section(name, errors, fn) {
  try {
    return await fn();
  } catch (e) {
    console.error(`[integration/overview] ${name} failed:`, e?.code || e?.message || e);
    errors.push(name);
    return null;
  }
}

async function hasColumn(table, column) {
  try {
    const rows = await query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ? LIMIT 1`,
      [table, column]
    );
    return rows.length > 0;
  } catch {
    return false;
  }
}

// Every (task, user) pair: a task given to the user, or to a team the user is in — as /api/tasks reads "mine".
async function taskUserPairsSql() {
  const teamUser = await hasColumn("team_members", "user_id");
  return teamUser
    ? `SELECT t.id AS task_id, t.assigned_to_user_id AS uid FROM tasks t WHERE t.assigned_to_user_id IS NOT NULL
       UNION
       SELECT t.id, tm.user_id FROM tasks t JOIN team_members tm ON tm.team_id = t.assigned_to_team_id WHERE tm.user_id IS NOT NULL`
    : `SELECT t.id AS task_id, t.assigned_to_user_id AS uid FROM tasks t WHERE t.assigned_to_user_id IS NOT NULL`;
}

async function taskCountsByUser(today) {
  const pairs = await taskUserPairsSql();
  const rows = await query(
    `SELECT p.uid,
            SUM(t.status <> 'cancelled') AS total,
            SUM(t.status IN ('pending','in_progress')) AS pending,
            SUM(t.status = 'completed') AS completed,
            SUM(t.deadline = ? AND t.status <> 'cancelled') AS today_total,
            SUM(t.status = 'completed' AND DATE(CONVERT_TZ(t.completed_at,'+00:00','${IST}')) = ?) AS today_completed
       FROM (${pairs}) p JOIN tasks t ON t.id = p.task_id
      GROUP BY p.uid`,
    [today, today]
  );
  const m = new Map();
  for (const r of rows) {
    m.set(Number(r.uid), { total: n(r.total), pending: n(r.pending), completed: n(r.completed), today_total: n(r.today_total), today_completed: n(r.today_completed) });
  }
  return m;
}
const NO_TASKS = { total: 0, pending: 0, completed: 0, today_total: 0, today_completed: 0 };

export async function GET(req) {
  const access = checkIntegrationKey(req);
  if (!access.ok) return NextResponse.json({ message: access.message }, { status: access.status, headers: NO_STORE });

  const errors = [];
  const [now] = await query(`SELECT DATE(CONVERT_TZ(UTC_TIMESTAMP(),'+00:00','${IST}')) AS today`).catch(() => [null]);
  const today = String(now?.today ?? "");
  const photoUrls = [];

  // ---- RfA Review ----
  const rfa = await section("rfa", errors, async () => {
    // A deployment where RfA was never opened has no reviews table yet: that is zero reviews, not a failure.
    const rows = await query(`SELECT r.status, COUNT(*) AS n FROM contact_rfa_reviews r WHERE r.removed_at IS NULL GROUP BY r.status`).catch((e) => {
      if (e?.code === "ER_NO_SUCH_TABLE") return [];
      throw e;
    });
    const by = Object.fromEntries(RFA_STATUSES.map((s) => [s, 0]));
    for (const r of rows) by[r.status] = (by[r.status] || 0) + n(r.n);
    const [sub] = await query(
      `SELECT COUNT(*) AS n FROM contact_rfa_reviews r WHERE r.removed_at IS NULL AND DATE(CONVERT_TZ(r.submitted_at,'+00:00','${IST}')) = ?`,
      [today]
    ).catch(() => [null]);
    const [rev] = await query(
      `SELECT COUNT(*) AS n FROM contact_rfa_reviews r WHERE r.removed_at IS NULL AND DATE(CONVERT_TZ(r.reviewed_at,'+00:00','${IST}')) = ?`,
      [today]
    ).catch(() => [null]);
    return {
      total: Object.values(by).reduce((a, b) => a + b, 0),
      pending: by.Pending || 0,
      correct: by.Correct || 0,
      incorrect: by.Incorrect || 0,
      submitted_today: n(sub?.n),
      reviewed_today: n(rev?.n),
    };
  });

  // ---- Today's calling, top callers, social snapshot (the State Overview's own builder) ----
  const summary = await section("calling", errors, () => buildOverviewSummary({ includeTeams: true }));
  const assignments = await section("assignments", errors, () => assignmentCountsByCaller());
  const calling = summary
    ? {
        ...summary.tally,
        successful: summary.tally.connected,
        pending: assignments ? [...assignments.values()].reduce((a, v) => a + n(v.pending), 0) : null,
        assigned: assignments ? [...assignments.values()].reduce((a, v) => a + n(v.assigned), 0) : null,
        hourly: summary.hourly ?? [],
      }
    : null;
  const topCallers = summary
    ? (summary.top_callers || []).slice(0, TOP_CALLERS).map((c) => {
        const a = assignments?.get(Number(c.id)) || EMPTY_ASSIGNMENT;
        if (c.photo_url) photoUrls.push(c.photo_url);
        return {
          id: c.id, name: c.name, designation: c.designation ?? null, photo_url: c.photo_url ?? null,
          total: n(c.total), regular_calls: n(c.regular_calls), unfiltered_calls: n(c.unfiltered_calls),
          connected: n(c.connected), follow_ups: n(c.follow_ups), connected_pct: Number(c.connected_pct) || 0,
          pending: n(a.pending), assigned: n(a.assigned), completed: n(a.completed),
        };
      })
    : null;

  // ---- Worker by Assembly / Influencer by Assembly ----
  const asmRows = await section("assemblies", errors, () => query(`SELECT id, name FROM locations WHERE type = 'assembly' ORDER BY name ASC`));
  const workers = asmRows
    ? await section("workers", errors, async () => {
        const counts = await contactsByAssembly();
        const rows = asmRows
          .map((a) => ({ id: a.id, assembly: a.name, workers: n(counts.get(a.id)) }))
          .sort((x, y) => y.workers - x.workers || String(x.assembly).localeCompare(String(y.assembly)));
        const overall = await workerAssemblyReconciliation().catch(() => null);
        return { assemblies: rows, total: overall?.total ?? rows.reduce((a, r) => a + r.workers, 0), overall };
      })
    : null;
  const influencers = asmRows
    ? await section("influencers", errors, async () => {
        const ic = await influencerAssemblyCounts();
        const stats = await influencerStats({ all: true }).catch((e) => {
          console.error("[integration/overview] influencer stats failed:", e?.code || e?.message || e);
          return null;
        });
        const byId = new Map((stats?.assemblies || []).map((s) => [Number(s.assembly_id), s]));
        const rows = asmRows
          .map((a) => {
            const s = byId.get(Number(a.id));
            return { id: a.id, assembly: a.name, influencers: n(ic.byAssembly.get(a.id)), joined: n(s?.joined), pending: n(s?.pending), cancelled: n(s?.cancelled) };
          })
          .sort((x, y) => y.influencers - x.influencers || String(x.assembly).localeCompare(String(y.assembly)));
        return { assemblies: rows, total: ic.total, mapped: ic.mapped, unmapped: ic.unmapped, totals: stats?.totals ?? null };
      })
    : null;

  // ---- Users & tasks (and the Social Media Team, who are users too) ----
  const tasksByUser = await section("tasks", errors, () => taskCountsByUser(today));
  const users = await section("users", errors, async () => {
    // Active users only (as sign-in reads is_active); not field workers, as /api/users lists them.
    const active = (await hasColumn("users", "is_active")) ? "is_active = 1 AND " : "";
    const rows = await query(
      `SELECT id, username, role, photo_url FROM users WHERE ${active}role <> 'worker' ORDER BY username ASC`
    );
    return rows.map((u) => {
      if (u.photo_url) photoUrls.push(u.photo_url);
      return { id: u.id, name: u.username, role: u.role, photo_url: u.photo_url ?? null, tasks: tasksByUser?.get(Number(u.id)) || NO_TASKS };
    });
  });
  const social = await section("social", errors, async () => {
    const hasPublish = await hasColumn("social_posts", "publish_status");
    const rows = await query(
      `SELECT p.created_by_user_id AS uid, COUNT(*) AS posts,
              ${hasPublish ? "SUM(p.publish_status = 'published')" : "SUM(p.posted_at IS NOT NULL)"} AS published,
              ${hasPublish ? "SUM(p.publish_status = 'scheduled')" : "SUM(p.posted_at IS NULL AND p.scheduled_at IS NOT NULL)"} AS scheduled,
              ${hasPublish ? "SUM(p.publish_status = 'failed')" : "0"} AS failed,
              SUM(DATE(CONVERT_TZ(p.created_at,'+00:00','${IST}')) = ?) AS today
         FROM social_posts p WHERE p.created_by_user_id IS NOT NULL GROUP BY p.created_by_user_id`,
      [today]
    ).catch(() => []);
    const posts = new Map(rows.map((r) => [Number(r.uid), r]));
    const team = (users || []).filter((u) => u.role === "social_media" || posts.has(Number(u.id)));
    return {
      snapshot: summary?.social ?? null,
      members: team.map((u) => {
        const p = posts.get(Number(u.id));
        return {
          id: u.id, name: u.name, role: u.role, photo_url: u.photo_url,
          posts: n(p?.posts), published: n(p?.published), scheduled: n(p?.scheduled), failed: n(p?.failed), posts_today: n(p?.today),
          tasks: u.tasks,
        };
      }),
    };
  });

  // ---- Photos, as small thumbnails (none of the stored image addresses is usable outside this app) ----
  const thumbs = await section("photos", errors, () => photoThumbs(photoUrls));
  const withPhoto = (o) => {
    const { photo_url, ...rest } = o;
    return { ...rest, photo: (photo_url && thumbs?.get(String(photo_url))) || null };
  };

  return NextResponse.json(
    {
      generated_at: new Date().toISOString(),
      today,
      rfa,
      calling,
      top_callers: topCallers ? topCallers.map(withPhoto) : null,
      workers_by_assembly: workers,
      influencers_by_assembly: influencers,
      social: social ? { snapshot: social.snapshot, members: social.members.map(withPhoto) } : null,
      users: users ? users.map(withPhoto) : null,
      errors,
    },
    { headers: NO_STORE }
  );
}
