import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions, isSupervisor } from "@/lib/auth";
import { scopeFilterSync } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { query } from "@/lib/db";
import { districtWorkerStats, callDistrictSql, UNMAPPED_DISTRICT_LABEL } from "@/lib/districtStats";
import { districtZoneSql, liveSql } from "@/lib/politicalHierarchy";
import { locationOrderSql } from "@/lib/locationOrder";
import { contactsByAssembly } from "@/lib/workerCounts";
import { callsUnion, CALL_TYPE_SPLIT } from "@/lib/allCalls";

// Powers /dashboard/analytics. Returns datasets for all charts in one round-trip.
export async function GET(req) {
  try {
    const session = await getServerSession(authOptions);
    // Normal users: oversight only. Page-restricted users: only if "analytics"
    // is one of their assigned pages (role ignored). Same source as the UI.
    if (!(await pageAllowed(session, "analytics", session && isSupervisor(session)))) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    // `from`/`to` are accepted alongside the legacy `date_from`/`date_to` so the
    // Top Agents card can drive its own independent date filter.
    const dateFrom = searchParams.get("from") || searchParams.get("date_from");
    const dateTo = searchParams.get("to") || searchParams.get("date_to");
    const zoneId = searchParams.get("zone_id");
    const districtId = searchParams.get("district_id");
    // When set (e.g. "top_agents") the route returns ONLY that section's data —
    // used by the Top Agents card so its date filter never disturbs the other
    // charts (which keep using the shared filter bar).
    const section = searchParams.get("section");

    const callParams = [];
    let callWhere = "";
    if (dateFrom)   { callWhere += " AND DATE(c.called_at) >= ?"; callParams.push(dateFrom); }
    if (dateTo)     { callWhere += " AND DATE(c.called_at) <= ?"; callParams.push(dateTo); }
    // Zone = the call's District's Zone (AND-ed with the role scope below, so it only narrows).
    if (zoneId)     { callWhere += ` AND ${districtZoneSql("c.district_id")} = ?`; callParams.push(zoneId); }
    if (districtId) { callWhere += " AND c.district_id = ?";       callParams.push(districtId); }

    // Geographic scope: zone/district/assembly admins are restricted to their territory.
    const scope = scopeFilterSync(session.user, "c");
    callWhere += " " + scope.where;
    callParams.push(...scope.params);
    // Every calling chart counts Regular + Unfiltered Calls (lib/allCalls), each
    // call record once. The filters above are applied inside that source.
    const { sql: calls, params } = await callsUnion({ where: callWhere, params: callParams });
    const where = "WHERE 1=1";

    // 1. Line: calls per day
    const line = await query(
      `SELECT DATE(c.called_at) AS day, COUNT(*) AS calls, ${CALL_TYPE_SPLIT}
         FROM ${calls} c
         ${where}
         GROUP BY DATE(c.called_at)
         ORDER BY day ASC`,
      params
    );

    // 2. Bar: top agents for the selected period — total calls + connected
    // ("Phone Picked"), only actual callers (not oversight roles). Ranked by
    // connected calls (then total), matching the caller-ranking preference.
    const topAgents = await query(
      `SELECT u.username AS agent, COUNT(c.id) AS calls, ${CALL_TYPE_SPLIT},
              SUM(CASE WHEN cs.name = 'Phone Picked' THEN 1 ELSE 0 END) AS connected
         FROM ${calls} c
         JOIN users u ON u.id = c.user_id
         LEFT JOIN call_statuses cs ON cs.id = c.status_id
         ${where}
           AND u.role IN ('caller','user','agent')
         GROUP BY u.id, u.username
         ORDER BY connected DESC, calls DESC
         LIMIT 10`,
      params
    );

    // Independent Top Agents fetch (its own date range) — return ONLY this
    // section so the other charts are never affected.
    if (section === "top_agents") {
      return NextResponse.json({ topAgents });
    }

    // 3. Pie: status breakdown
    const statusPie = await query(
      `SELECT cs.name AS status, COUNT(c.id) AS n
         FROM ${calls} c
         LEFT JOIN call_statuses cs ON cs.id = c.status_id
         ${where}
         GROUP BY cs.name`,
      params
    );

    // 4. Stacked bar: District × Status Mix. Rows = EVERY live District of the Master Data (liveSql), in the Master Data
    // (Excel) sequence — Zone order (districtZoneSql: the District's parent Zone), then District order — so a district with
    // no calls still appears with zeros. Calls are counted by DISTRICT ID (callDistrictSql: the District of the Contact the
    // call was logged against, else the District stored on the call / its Unfiltered Contact) — never by name. Hidden
    // older (legacy / removed) Districts are NOT rows: calls on them (or on an id that is not a District) are totalled in
    // ONE `stackedDistrictUnmapped` row, and calls with no District at all in `stackedDistrictNoDistrict`, so
    //   sum(rows) + unmapped + no_district = grand total (stackedDistrictTotals).
    // The date + role-scope conditions filter the calls; the single-district global filter is intentionally NOT applied
    // here — this chart's whole point is the all-districts breakdown.
    const sdCallParams = [];
    let sdCallWhere = "";
    if (dateFrom) { sdCallWhere += " AND DATE(c.called_at) >= ?"; sdCallParams.push(dateFrom); }
    if (dateTo)   { sdCallWhere += " AND DATE(c.called_at) <= ?"; sdCallParams.push(dateTo); }
    // Scope the CALLS to the viewer's territory (empty for super_admin/state_admin/supervisor → all calls). Out-of-scope
    // districts still show, just with zero counts.
    const sdScope = scopeFilterSync(session.user, "c");
    sdCallWhere += " " + sdScope.where;
    sdCallParams.push(...sdScope.params);
    const sdSrc = await callsUnion({ where: sdCallWhere, params: sdCallParams });
    const [sdDistricts, sdCounts] = await Promise.all([
      query(
        `SELECT ld.id, ld.name, lz.id AS zone_id, lz.name AS zone
           FROM locations ld
           LEFT JOIN locations lz ON lz.id = ${districtZoneSql("ld.id")} AND lz.type = 'zone' AND ${liveSql("lz")}
          WHERE ld.type = 'district' AND ${liveSql("ld")}
          ORDER BY (lz.sort_order IS NULL), lz.sort_order, lz.name, ${locationOrderSql("ld")}`
      ),
      query(
        `SELECT x.district_id, x.status, COUNT(*) AS n
           FROM (SELECT ${callDistrictSql("c")} AS district_id, cs.name AS status
                   FROM ${sdSrc.sql} c LEFT JOIN call_statuses cs ON cs.id = c.status_id) x
          GROUP BY x.district_id, x.status`,
        sdSrc.params
      ),
    ]);
    const SD_KEYS = { "Phone Picked": "connected", "Not Picked": "no_answer", "Wrong Number": "wrong_number",
      "Rudely Behaved": "rejected", "Busy": "busy", "Switched Off": "switched_off" };
    const sdRow = (extra) => ({ ...extra, connected: 0, no_answer: 0, wrong_number: 0, rejected: 0, busy: 0, switched_off: 0, other: 0, total: 0 });
    const sdById = new Map();
    const stackedDistrict = sdDistricts.map((d) => {
      const r = sdRow({ district_id: d.id, district: d.name, zone_id: d.zone_id, zone: d.zone });
      sdById.set(Number(d.id), r);
      return r;
    });
    const stackedDistrictUnmapped = sdRow({ district_id: null, district: UNMAPPED_DISTRICT_LABEL });
    const stackedDistrictNoDistrict = sdRow({ district_id: null, district: "No District recorded" });
    for (const r of sdCounts) {
      const target = r.district_id == null ? stackedDistrictNoDistrict : (sdById.get(Number(r.district_id)) || stackedDistrictUnmapped);
      const n = Number(r.n) || 0;
      target[SD_KEYS[r.status] || "other"] += n;
      target.total += n;
    }
    const sdSum = stackedDistrict.reduce((a, r) => a + r.total, 0);
    const stackedDistrictTotals = {
      sum_of_districts: sdSum,
      unmapped: stackedDistrictUnmapped.total,
      no_district: stackedDistrictNoDistrict.total,
      grand_total: sdSum + stackedDistrictUnmapped.total + stackedDistrictNoDistrict.total,
    };

    // 5. Area: cumulative completed contacts over time (uses calls timeline as proxy)
    const cumulativeRaw = await query(
      `SELECT DATE(c.called_at) AS day,
              SUM(CASE WHEN cs.name = 'Phone Picked' THEN 1 ELSE 0 END) AS connected
         FROM ${calls} c
         LEFT JOIN call_statuses cs ON cs.id = c.status_id
         ${where}
         GROUP BY DATE(c.called_at)
         ORDER BY day ASC`,
      params
    );
    let running = 0;
    const cumulative = cumulativeRaw.map((r) => {
      running += Number(r.connected) || 0;
      return { day: r.day, cumulative_connected: running };
    });

    // 6. Activity heat map — one row per ACTUAL calendar DATE (not day-of-week),
    // hour-by-hour, so a specific day with zero calls shows as a completely
    // blank/inactive row instead of borrowing activity from other same-weekday
    // dates (the old day-of-week aggregate did the latter, which read as false
    // activity on quiet days).
    //
    // • Single source of truth: a plain COUNT over all calls (Regular + Unfiltered), grouped by the IST
    //   calendar day AND hour of `called_at` — each call counted once (no joins
    //   → no duplicates), non-cumulative (each cell = ONLY that hour's calls).
    // • Timezone: `called_at` is UTC; the day/hour buckets and the window bounds
    //   are all derived in IST (+05:30), matching the rest of the dashboard.
    // • Window: the selected date range, else the last 14 IST days; capped at 31
    //   rows so the grid stays readable/performant. EVERY date in the window is
    //   returned (including zero-call days → blank), so "no calls that day" is
    //   visibly inactive rather than missing.
    const IST = "+05:30";
    const istTs = `CONVERT_TZ(c.called_at, '+00:00', '${IST}')`;
    const IST_MS = 5.5 * 3600 * 1000;
    const istToday = () => new Date(Date.now() + IST_MS).toISOString().slice(0, 10);
    const addDaysStr = (ymd, n) => {
      const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    const daySpan = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);

    const HEAT_DEFAULT_DAYS = 14, HEAT_MAX_DAYS = 31;
    let winTo = dateTo || istToday();
    let winFrom = dateFrom || addDaysStr(winTo, -(HEAT_DEFAULT_DAYS - 1));
    if (daySpan(winFrom, winTo) < 0) winFrom = winTo;               // guard inverted range
    if (daySpan(winFrom, winTo) > HEAT_MAX_DAYS - 1) winFrom = addDaysStr(winTo, -(HEAT_MAX_DAYS - 1));

    // Heat-map-specific WHERE: keep the territory/district scope but bound dates
    // by the IST window (NOT the UTC-DATE range the other charts use), so a call
    // near midnight lands on its correct IST day.
    let heatCallWhere = "";
    const heatCallParams = [];
    if (zoneId) { heatCallWhere += ` AND ${districtZoneSql("c.district_id")} = ?`; heatCallParams.push(zoneId); }
    if (districtId) { heatCallWhere += " AND c.district_id = ?"; heatCallParams.push(districtId); }
    heatCallWhere += " " + scope.where; heatCallParams.push(...scope.params);
    heatCallWhere += ` AND c.called_at >= CONVERT_TZ(CONCAT(?,' 00:00:00'),'${IST}','+00:00')`
              +  ` AND c.called_at <  CONVERT_TZ(CONCAT(?,' 00:00:00'),'${IST}','+00:00') + INTERVAL 1 DAY`;
    heatCallParams.push(winFrom, winTo);
    const heatSrc = await callsUnion({ where: heatCallWhere, params: heatCallParams });
    const heatWhere = "";
    const heatParams = heatSrc.params;

    const heatRows = await query(
      `SELECT DATE(${istTs}) AS day, HOUR(${istTs}) AS hour, COUNT(*) AS n
         FROM ${heatSrc.sql} c
         ${heatWhere}
         GROUP BY DATE(${istTs}), HOUR(${istTs})`,
      heatParams
    );
    // Index the counts, then emit EVERY date in the window (zero-call days
    // included) so the front end can render them blank.
    const byDayHour = new Map();
    for (const r of heatRows) {
      const day = String(r.day).slice(0, 10);
      if (!byDayHour.has(day)) byDayHour.set(day, {});
      byDayHour.get(day)[Number(r.hour)] = Number(r.n) || 0;
    }
    const heatmap = [];
    for (let d = winTo; ; d = addDaysStr(d, -1)) {            // newest day first
      const hours = byDayHour.get(d) || {};
      const total = Object.values(hours).reduce((s, v) => s + v, 0);
      heatmap.push({ day: d, hours, total });
      if (d === winFrom) break;
    }

    // 7. Treemap: workers per district. Built FROM the authoritative district
    // master (locations of type 'district') so every in-scope district is
    // considered, then the worker value comes from the SAME contacts-based count
    // (contactsByDistrict) the Strength page, Area Ranking and Organization Map
    // use — so all four agree and the block totals reconcile with the underlying
    // dataset. Role-scoped with the same rules as those views. A treemap can't
    // render a zero-area block, so districts with no workers are dropped from the
    // drawing (their value is 0 and adds nothing to the total). The date filter
    // doesn't apply (workforce isn't date-based).
    let treemap = [];
    try {
      // From the ONE shared district-stats service (same numbers as Strength /
      // Area Ranking / Organization Map). EVERY in-scope district is included —
      // including zero-worker districts (they are NOT dropped) — each with its
      // actual workers, required target and strength %.
      treemap = (await districtWorkerStats(session, { districtId: districtId || undefined }))
        .map((d) => ({
          id: d.id,
          district: d.district,
          zone: d.zone,
          count: d.actualWorkers,
          requiredWorkers: d.requiredWorkers,
          strengthPercentage: d.strengthPercentage,
        }))
        .sort((a, b) => b.count - a.count || a.district.localeCompare(b.district));
    } catch (e) {
      console.error("analytics treemap (workers by district) failed:", e?.code || e?.message);
      treemap = [];
    }

    // 8. Workers by Assembly — EVERY master assembly (locations of type
    // 'assembly') is listed, including ones with zero workers, so all 90 appear.
    // The worker value is the SAME contacts-based, person-aware count as the
    // district numbers (contactsByAssembly), keyed by assembly_id — no text
    // matching, nothing hardcoded — and it reconciles with the underlying data.
    let assemblyWorkers = [];
    try {
      const [asmRows, counts] = await Promise.all([
        query(
          `SELECT a.id, a.name,
                  COALESCE(d.name, '') AS district
             FROM locations a
             LEFT JOIN locations d ON d.id = a.parent_id AND d.type = 'district'
            WHERE a.type = 'assembly'
            ORDER BY a.name ASC`
        ),
        contactsByAssembly(),
      ]);
      assemblyWorkers = asmRows
        .map((a) => ({ id: a.id, assembly: a.name, district: a.district || null, workers: Number(counts.get(a.id) || 0) }))
        .sort((x, y) => y.workers - x.workers || String(x.assembly).localeCompare(String(y.assembly)));
    } catch (e) {
      console.error("analytics assemblyWorkers failed:", e?.code || e?.message);
      assemblyWorkers = [];
    }

    return NextResponse.json({
      line,
      topAgents,
      statusPie,
      stackedDistrict,
      stackedDistrictUnmapped,
      stackedDistrictNoDistrict,
      stackedDistrictTotals,
      cumulative,
      heatmap,
      treemap,
      assemblyWorkers,
    });
  } catch (err) {
    console.error("analytics error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
