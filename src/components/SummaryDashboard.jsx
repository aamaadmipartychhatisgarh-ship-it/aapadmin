"use client";

import { useEffect, useState, useMemo } from "react";
import dynamic from "next/dynamic";
import { Tooltip, ResponsiveContainer, PieChart, Pie, Cell, Legend } from "recharts";
import { PhoneCall, PhoneForwarded, PhoneOff, PowerOff, Clock, AlertTriangle, ThumbsDown, CalendarClock, Download, Award, Calendar, Newspaper, Share2, Loader2 } from "lucide-react";
import Avatar from "@/components/Avatar";
import PersonDetailModal from "@/components/PersonDetailModal";
import { formatDate, formatDateTimeDot } from "@/lib/dateFormat";

// The Organization Map is embedded here (it used to be a standalone /dashboard/map
// page). Lazy-loaded client-side so its markup/data never blocks the dashboard's
// first paint, and it fetches /api/map once on mount (no duplicate requests).
const TerritoryMap = dynamic(() => import("@/components/TerritoryMap"), {
  ssr: false,
  loading: () => (
    <div className="bg-white rounded-2xl p-6 shadow-sm border border-gray-100 flex h-48 items-center justify-center">
      <Loader2 className="animate-spin text-[#164FA3]" />
    </div>
  ),
});

// Shared overview dashboard used by BOTH the Supervisor Overview and the State
// Overview. The layout, cards, charts, date filter and live refresh are
// identical; only the data source differs, passed in via props:
//   summaryUrl  API that returns the overview shape (buildOverviewSummary)
//   exportUrl   PDF export endpoint (receives ?date_from&date_to)
//   title       heading text ("Supervisor Overview" / "State Overview")
//   statusGroups  State Overview only: the Call Status card shows Active (Busy + Active) and Not Active (Rudely Behaved + Not Active),
//               and Follow-up / Wrong Number include the Unfiltered calls; the Supervisor Overview keeps its original labels

const BUCKET_LABELS = {
  connected: "Connected",
  no_answer: "Not Picked",
  wrong_number: "Wrong Number",
  rejected: "Rude/Rejected",
  busy: "Busy",
  switched_off: "Switched Off",
  active: "Active",
  not_active: "Not Active",
  other: "Other",
};
const BUCKET_COLORS = {
  connected: "#10B981",
  no_answer: "#F59E0B",
  wrong_number: "#6B7280",
  rejected: "#EF4444",
  busy: "#8B5CF6",
  switched_off: "#0EA5E9",
  active: "#8B5CF6",
  not_active: "#EF4444",
  other: "#A1A1AA",
};

// Date helpers in the application timezone (Asia/Kolkata) so presets match the
// server's notion of "today" regardless of the browser's timezone.
const istFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
const istDateStr = (d) => istFmt.format(d);
const DAY = 86400000;
function istToday() { return istDateStr(new Date()); }
function shiftDays(days) { return istDateStr(new Date(Date.now() + days * DAY)); }
function monthStart() { return istToday().slice(0, 8) + "01"; }

const PRESETS = [
  { key: "today", label: "Today", range: () => ({ from: istToday(), to: istToday() }) },
  { key: "yesterday", label: "Yesterday", range: () => ({ from: shiftDays(-1), to: shiftDays(-1) }) },
  { key: "7d", label: "Last 7 Days", range: () => ({ from: shiftDays(-6), to: istToday() }) },
  { key: "30d", label: "Last 30 Days", range: () => ({ from: shiftDays(-29), to: istToday() }) },
  { key: "month", label: "This Month", range: () => ({ from: monthStart(), to: istToday() }) },
  { key: "custom", label: "Custom Range", range: null },
];

// Small stat tile used in the Media / Social team snapshots.
function MiniStat({ label, value }) {
  return (
    <div className="bg-gray-50 rounded-xl p-3 text-center">
      <div className="text-2xl font-bold text-gray-900">{(value ?? 0).toLocaleString()}</div>
      <div className="text-[11px] font-medium text-gray-500 mt-0.5">{label}</div>
    </div>
  );
}

export default function SummaryDashboard({
  summaryUrl = "/api/supervisor/summary",
  exportUrl = "/api/supervisor/export/summary",
  title = "Supervisor Overview",
  subtitle = "Live calling performance",
  statusGroups = false,
}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [viewingCaller, setViewingCaller] = useState(null);
  const [preset, setPreset] = useState("today");
  const [custom, setCustom] = useState({ from: istToday(), to: istToday() });

  // Resolve the active range from the preset (or the custom inputs).
  const range = useMemo(() => {
    if (preset === "custom") return { from: custom.from, to: custom.to };
    return PRESETS.find((p) => p.key === preset).range();
  }, [preset, custom]);

  const isToday = range.from === istToday() && range.to === istToday();

  useEffect(() => {
    let alive = true;
    const qs = new URLSearchParams();
    if (range.from) qs.set("date_from", range.from);
    if (range.to) qs.set("date_to", range.to);
    const load = () => {
      fetch(`${summaryUrl}?${qs.toString()}`)
        .then((r) => r.json())
        .then((d) => { if (alive) setData(d); })
        .catch(() => {})
        .finally(() => { if (alive) setLoading(false); });
    };
    setLoading(true);
    load();
    // Live auto-refresh only while viewing today's data (every 45s), so numbers
    // stay current without a manual refresh. Historical views are static.
    const id = isToday ? setInterval(() => { if (document.visibilityState === "visible") load(); }, 45000) : null;
    return () => { alive = false; if (id) clearInterval(id); };
  }, [range.from, range.to, isToday, summaryUrl]);

  const tally = data?.tally;

  const cards = [
    // Total = Regular + Unfiltered Calls (each call record once).
    { label: "Total Calls", value: tally?.total, icon: PhoneCall, accent: "bg-[#164FA3]", primary: true,
      sub: tally ? `Regular ${(tally.regular_calls ?? 0).toLocaleString()} · Unfiltered ${(tally.unfiltered_calls ?? 0).toLocaleString()}` : null },
    { label: "Connected", value: tally?.connected, icon: PhoneForwarded, accent: "text-emerald-600 bg-emerald-50" },
    { label: "Not Picked", value: tally?.no_answer, icon: PhoneOff, accent: "text-amber-600 bg-amber-50" },
    { label: "Switched Off", value: tally?.switched_off, icon: PowerOff, accent: "text-sky-600 bg-sky-50" },
    statusGroups
      ? { label: "Active", value: tally?.active, icon: Clock, accent: "text-violet-600 bg-violet-50" }
      : { label: "Busy Calls", value: tally?.busy, icon: Clock, accent: "text-violet-600 bg-violet-50" },
    { label: "Wrong Number", value: statusGroups ? tally?.wrong_number_all : tally?.wrong_number, icon: AlertTriangle, accent: "text-gray-600 bg-gray-100" },
    statusGroups
      ? { label: "Not Active", value: tally?.not_active, icon: ThumbsDown, accent: "text-red-600 bg-red-50" }
      : { label: "Rude/Rejected", value: tally?.rejected, icon: ThumbsDown, accent: "text-red-600 bg-red-50" },
    { label: "Follow-up Scheduled", value: statusGroups ? tally?.follow_up_all : tally?.follow_up, icon: CalendarClock, accent: "text-[#FCB712] bg-[#FCB712]/10" },
  ];

  // State Overview charts the exclusive breakdown (each call in one slice); the Supervisor Overview its original tally buckets.
  const pieSource = statusGroups ? data?.breakdown : (tally && Object.fromEntries(Object.entries(tally).filter(([k]) => !["total", "follow_up", "regular_calls", "unfiltered_calls", "wrong_number_all", "active", "not_active", "follow_up_all"].includes(k))));
  const pieData = pieSource
    ? Object.entries(pieSource)
        .filter(([k, v]) => v > 0 && BUCKET_LABELS[k])
        .map(([k, v]) => ({ name: BUCKET_LABELS[k], value: v, color: BUCKET_COLORS[k] }))
    : [];

  const topCallers = data?.top_callers ?? [];
  const media = data?.media || null;
  const social = data?.social || null;

  const rangeLabel = isToday
    ? "Today"
    : range.from === range.to
    ? formatDate(range.from)
    : `${formatDate(range.from)} → ${formatDate(range.to)}`;

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <h1 className="text-xl font-bold text-gray-900 tracking-tight truncate">{title}</h1>
          <span className="hidden md:inline text-sm text-gray-400 font-medium truncate">
            — {subtitle} · <span className="font-semibold text-gray-600">{rangeLabel}</span>
          </span>
          {isToday && <span className="inline-flex items-center gap-1 text-emerald-600 text-xs font-semibold shrink-0"><span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" /> Live</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex items-center gap-2 bg-white border border-gray-200 rounded-lg px-3 h-9 shadow-sm">
            <Calendar size={14} className="text-[#164FA3]" />
            <select
              value={preset}
              onChange={(e) => setPreset(e.target.value)}
              className="text-sm text-gray-900 bg-transparent outline-none font-medium"
            >
              {PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select>
          </div>
          {preset === "custom" && (
            <div className="inline-flex items-center gap-2 bg-white border border-gray-200 rounded-lg px-3 h-9 shadow-sm">
              <input type="date" value={custom.from} max={custom.to || istToday()}
                onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
                className="text-sm text-gray-900 bg-transparent outline-none" />
              <span className="text-gray-400 text-sm">→</span>
              <input type="date" value={custom.to} min={custom.from} max={istToday()}
                onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
                className="text-sm text-gray-900 bg-transparent outline-none" />
            </div>
          )}
          <a
            href={`${exportUrl}?date_from=${range.from}&date_to=${range.to}`}
            className="inline-flex items-center gap-2 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 px-3 h-9 rounded-lg text-sm font-medium shadow-sm"
          >
            <Download size={14} /> Export PDF
          </a>
        </div>
      </div>

      {loading && !data ? (
        <div className="text-gray-400">Loading…</div>
      ) : !tally ? (
        <div className="text-gray-400">{data?.message ?? "No data"}</div>
      ) : (
        <>
          {/* 8 daily KPI cards */}
          <div>
            <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">
              {isToday ? "Today's Calling Summary" : "Calling Summary"}
            </h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {cards.map((c) => {
                const Icon = c.icon;
                if (c.primary) {
                  return (
                    <div key={c.label} className="bg-[#164FA3] rounded-2xl p-5 shadow-sm flex flex-col gap-3">
                      <div className="w-10 h-10 rounded-full bg-white/20 text-white flex items-center justify-center"><Icon size={20} /></div>
                      <div>
                        <h3 className="text-3xl font-bold tracking-tighter text-white">{(c.value ?? 0).toLocaleString()}</h3>
                        <p className="text-sm font-medium mt-1 text-blue-200">{c.label}</p>
                        {c.sub && <p className="text-[11px] mt-0.5 text-blue-100/80" data-testid="summary-total-split">{c.sub}</p>}
                      </div>
                    </div>
                  );
                }
                return (
                  <div key={c.label} className="bg-white rounded-2xl p-5 shadow-sm border border-gray-100 flex flex-col gap-3">
                    <div className={`w-10 h-10 rounded-full flex items-center justify-center ${c.accent}`}><Icon size={20} /></div>
                    <div>
                      <h3 className="text-3xl font-bold tracking-tighter text-gray-900">{(c.value ?? 0).toLocaleString()}</h3>
                      <p className="text-sm font-medium mt-1 text-gray-500">{c.label}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Status Breakdown */}
            <div className="bg-white rounded-2xl p-6 shadow-sm border border-gray-100">
              <h2 className="font-bold text-lg text-gray-900 mb-6">Status Breakdown</h2>
              <div className="h-[300px]">
                {pieData.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-gray-400">No data</div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={pieData} innerRadius={80} outerRadius={110} paddingAngle={4} dataKey="value">
                        {pieData.map((d, i) => <Cell key={i} fill={d.color} />)}
                      </Pie>
                      <Tooltip />
                      <Legend verticalAlign="bottom" height={36} iconType="circle" />
                    </PieChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            {/* Top Callers - every caller with calls in the range (no 5-caller cap), ranked by RC + UC */}
            <div className="bg-white rounded-2xl p-6 shadow-sm border border-gray-100">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-[#FCB712]/10 text-[#FCB712] flex items-center justify-center"><Award size={20} /></div>
                <span className="font-bold text-lg text-gray-900">Top Callers</span>
              </div>
              {topCallers.length === 0 ? (
                <p className="text-gray-400 text-sm">No calls in range</p>
              ) : (
                <ul className="space-y-2 max-h-[34rem] overflow-y-auto pr-1" data-testid="top-callers-list">
                  {topCallers.map((cc, i) => (
                    <li key={cc.id} className="flex items-center gap-3 py-1.5">
                      <span className="w-6 text-center text-sm font-bold shrink-0">{["🥇", "🥈", "🥉"][i] || (i + 1)}</span>
                      <button onClick={() => setViewingCaller(cc)} className="flex items-center gap-3 flex-1 min-w-0 text-left hover:bg-gray-50 rounded-lg -m-1 p-1">
                        <Avatar name={cc.name} src={cc.photo_url} size={40} className="bg-[#164FA3]/10" textClassName="text-[#164FA3]" />
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-gray-900 text-sm truncate">{cc.name}</div>
                          <div className="text-[11px] text-gray-400 truncate">{cc.designation || "Caller"} · {cc.connected.toLocaleString()} connected · <span data-testid="tc-fu">{cc.follow_ups} follow-ups</span> (RC {cc.rc_follow_ups ?? 0} · UC {cc.uc_follow_ups ?? 0})</div>
                          <div className="flex items-center gap-1.5 mt-0.5 flex-wrap" data-testid="top-caller-counts">
                            <span title="Regular Calls" className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-50 text-[#164FA3]" data-testid="tc-rc">RC {(cc.regular_calls || 0).toLocaleString()}</span>
                            <span title="Unfiltered Calls" className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-violet-50 text-violet-700" data-testid="tc-uc">UC {(cc.unfiltered_calls || 0).toLocaleString()}</span>
                            <span title="Regular + Unfiltered" className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-gray-100 text-gray-700" data-testid="tc-total">Total {cc.total.toLocaleString()}</span>
                          </div>
                        </div>
                      </button>
                      <div className="text-right shrink-0">
                        <div className="font-bold text-emerald-600 text-sm">{cc.connected_pct}%</div>
                        <div className="text-[10px] text-gray-400 font-medium uppercase tracking-wide">Connected</div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Organization Map — merged in from the former standalone Map page. */}
          <TerritoryMap />

          {/* Team snapshots — Super Admin dashboard only */}
          {(media || social) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {media && (
                <div className="bg-white rounded-2xl p-6 shadow-sm border border-gray-100">
                  <div className="flex items-center gap-3 mb-4">
                    <div className="w-10 h-10 rounded-full bg-[#164FA3]/10 text-[#164FA3] flex items-center justify-center"><Newspaper size={20} /></div>
                    <span className="font-bold text-lg text-gray-900">Media Team Updates</span>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <MiniStat label="Media Items" value={media.uploads} />
                    <MiniStat label="Press Notes" value={media.press_notes} />
                    <MiniStat label="Today" value={media.today} />
                  </div>
                  <p className="text-[11px] text-gray-400 mt-3">Last activity: {media.last_activity ? formatDateTimeDot(media.last_activity) : "—"}</p>
                </div>
              )}
              {social && (
                <div className="bg-white rounded-2xl p-6 shadow-sm border border-gray-100">
                  <div className="flex items-center gap-3 mb-4">
                    <div className="w-10 h-10 rounded-full bg-[#FCB712]/10 text-[#FCB712] flex items-center justify-center"><Share2 size={20} /></div>
                    <span className="font-bold text-lg text-gray-900">Social Media Team</span>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <MiniStat label="Total Posts" value={social.total} />
                    <MiniStat label="Today Posts" value={social.today} />
                    <MiniStat label="Instagram Followers" value={social.ig_followers} />
                    <MiniStat label="Facebook Followers" value={social.fb_followers} />
                  </div>
                  <p className="text-[11px] text-gray-400 mt-3">Last activity: {social.last_activity ? formatDateTimeDot(social.last_activity) : "—"}</p>
                </div>
              )}
            </div>
          )}
        </>
      )}
      {viewingCaller && (
        <PersonDetailModal
          type="user"
          data={{
            username: viewingCaller.name,
            photo_url: viewingCaller.photo_url,
            role: viewingCaller.designation || "Caller",
            calls: viewingCaller.total,
            connected: viewingCaller.connected,
            follow_ups: viewingCaller.follow_ups,
          }}
          onClose={() => setViewingCaller(null)}
        />
      )}
    </div>
  );
}
