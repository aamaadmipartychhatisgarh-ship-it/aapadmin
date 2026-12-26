"use client";

import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import {
  BarChart, Bar, LineChart, Line, AreaChart, Area, PieChart, Pie, Cell,
  CartesianGrid, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer, LabelList,
} from "recharts";
import { Loader2, Filter, BarChart3, PieChart as PieIcon, TrendingUp, Layers, Activity, Grid3x3, Radio } from "lucide-react";
import { useLiveAnalytics } from "@/hooks/useLiveAnalytics";
import CommonPrintButton from "@/components/common/CommonPrintButton";
import CommonPDFExportButton from "@/components/common/CommonPDFExportButton";
import { captureCharts } from "@/lib/print/captureNode";

const STATUS_COLORS = {
  "Phone Picked":   "#10B981",
  "Not Picked":     "#F59E0B",
  "Wrong Number":   "#6B7280",
  "Rudely Behaved": "#EF4444",
  "Busy":           "#8B5CF6",
  "Switched Off":   "#0EA5E9",
};

// Full analytics charts suite — extracted from the old standalone /dashboard/analytics
// page so it can be embedded as a tab inside the Dashboard Overview (see
// dashboard/admin/page.js) without duplicating ~400 lines of chart code.
// /dashboard/analytics still renders this directly for roles that keep it in
// their own sidebar (e.g. supervisor).
export default function AnalyticsPanel() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [zones, setZones] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [zoneId, setZoneId] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [districtId, setDistrictId] = useState("");
  const [lastUpdated, setLastUpdated] = useState(null);
  // Top Agents card has its OWN date filter, independent of the shared filter
  // bar above — so changing it refreshes ONLY the Top Agents chart, never the
  // other charts. Empty from/to = the default (all-time) period, same as before.
  const [taFrom, setTaFrom] = useState("");
  const [taTo, setTaTo] = useState("");
  const [taData, setTaData] = useState(null);
  const [taLoading, setTaLoading] = useState(true);
  // Silent background refetches (live-event/poll-triggered) skip the
  // full-panel loading spinner — only the very first load and explicit
  // filter changes should blank the charts out.
  const firstLoad = useRef(true);

  useEffect(() => {
    fetch("/api/locations?type=zone").then((r) => r.json()).then((d) => setZones(d.locations || []));
  }, []);
  // District options follow the chosen Zone.
  useEffect(() => {
    let alive = true;
    fetch(zoneId ? `/api/locations?type=district&zone_id=${zoneId}` : "/api/locations?type=district").then((r) => r.json()).then((d) => { if (alive) setDistricts(d.locations || []); });
    return () => { alive = false; };
  }, [zoneId]);

  const load = useCallback(() => {
    if (firstLoad.current) setLoading(true);
    const params = new URLSearchParams();
    if (dateFrom)   params.set("date_from", dateFrom);
    if (dateTo)     params.set("date_to", dateTo);
    if (zoneId)     params.set("zone_id", zoneId);
    if (districtId) params.set("district_id", districtId);
    fetch(`/api/analytics?${params}`)
      .then((r) => r.json())
      .then((d) => { setData(d); setLastUpdated(new Date()); })
      .finally(() => { setLoading(false); firstLoad.current = false; });
  }, [dateFrom, dateTo, zoneId, districtId]);

  // Re-run whenever a filter changes (also covers the initial load).
  useEffect(() => { firstLoad.current = true; load(); }, [load]);

  // Top Agents: fetch ONLY this section for its own date range. Runs on mount
  // (default period) and whenever the card's date filter changes. `silent` skips
  // the loading spinner for background (live/poll) refreshes.
  const loadTopAgents = useCallback((silent = false) => {
    if (!silent) setTaLoading(true);
    const p = new URLSearchParams({ section: "top_agents" });
    if (taFrom) p.set("from", taFrom);
    if (taTo)   p.set("to", taTo);
    fetch(`/api/analytics?${p}`)
      .then((r) => (r.ok ? r.json() : { topAgents: [] }))
      .then((d) => setTaData(d))
      .catch(() => setTaData({ topAgents: [] }))
      .finally(() => setTaLoading(false));
  }, [taFrom, taTo]);
  useEffect(() => { loadTopAgents(); }, [loadTopAgents]);

  // Live refresh: SSE push (instant) + 60s safety-net poll + focus/visibility
  // refetch — see src/hooks/useLiveAnalytics.js for why all three are needed
  // on Hostinger's hosting. One handler refreshes the main charts and the Top
  // Agents card (the latter silently, keeping its own selected date range).
  const liveRefresh = useCallback(() => { load(); loadTopAgents(true); }, [load, loadTopAgents]);
  useLiveAnalytics(liveRefresh);

  const lineData = useMemo(() =>
    (data?.line || []).map((r) => ({ day: fmtDay(r.day), calls: Number(r.calls) })),
  [data]);

  const cumData = useMemo(() =>
    (data?.cumulative || []).map((r) => ({ day: fmtDay(r.day), cumulative: Number(r.cumulative_connected) })),
  [data]);

  const pieData = useMemo(() =>
    (data?.statusPie || []).filter((r) => r.status && r.n > 0).map((r) => ({
      name: r.status, value: Number(r.n), color: STATUS_COLORS[r.status] || "#9CA3AF",
    })),
  [data]);

  // One bar per live District (Master Data sequence) + ONE labelled "Not mapped to a current District" bar for calls on a
  // hidden older District (only when there are any). Calls with no District at all are only in the totals line.
  const stackedData = useMemo(() =>
    [...(data?.stackedDistrict || []), ...(Number(data?.stackedDistrictUnmapped?.total) > 0 ? [{ ...data.stackedDistrictUnmapped, unmapped: true }] : [])].map((r) => ({
      id: r.unmapped ? "unmapped" : r.district_id,
      total: Number(r.total) || 0,
      zone: r.zone || "",
      district: r.district,
      Connected: Number(r.connected),
      "Not Picked": Number(r.no_answer),
      "Wrong Number": Number(r.wrong_number),
      Rejected: Number(r.rejected),
      Busy: Number(r.busy),
      "Switched Off": Number(r.switched_off),
      Other: Number(r.other) || 0,
    })),
  [data]);
  const sdTotals = data?.stackedDistrictTotals || null;

  // Top Agents bar data comes from the card's OWN date-scoped fetch (taData),
  // not the shared analytics payload, so its date filter is fully independent.
  const barData = useMemo(() =>
    (taData?.topAgents || []).map((r) => ({ agent: r.agent, calls: Number(r.calls), connected: Number(r.connected) })),
  [taData]);

  // Date × hour heat map: an array of { day, hours: {10: n, …}, total } — one
  // row per actual calendar date in the window (zero-call days included).
  const heatmap = useMemo(() => data?.heatmap || [], [data]);
  // Scale colours to the busiest office-hour cell actually shown.
  const heatmapMax = useMemo(() => {
    let m = 0;
    heatmap.forEach((row) => OFFICE_HOURS.forEach((h) => { const v = (row.hours?.[h]) || 0; if (v > m) m = v; }));
    return m;
  }, [heatmap]);

  return (
    <div className="space-y-6">
      {/* Shared filters */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 flex flex-wrap items-end gap-3">
        <div className="flex items-center gap-2 text-gray-500 text-sm font-semibold mr-2">
          <Filter size={16} /> Filters:
        </div>
        <Field label="Date from">
          <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className={inputCls} />
        </Field>
        <Field label="Date to">
          <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className={inputCls} />
        </Field>
        <Field label="Zone">
          <select value={zoneId} onChange={(e) => { setZoneId(e.target.value); setDistrictId(""); }} className={inputCls} aria-label="Zone">
            <option value="">All zones</option>
            {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </select>
        </Field>
        <Field label="District">
          <select value={districtId} onChange={(e) => setDistrictId(e.target.value)} className={inputCls}>
            <option value="">All districts</option>
            {districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </Field>
        {(dateFrom || dateTo || zoneId || districtId) && (
          <button onClick={() => { setDateFrom(""); setDateTo(""); setZoneId(""); setDistrictId(""); }} className="h-10 px-4 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50">
            Clear
          </button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs text-gray-400 self-center" title="Updates automatically — no refresh needed">
            <Radio size={13} className="text-emerald-500 animate-pulse" />
            <span className="font-medium text-emerald-600">Live</span>
            {lastUpdated && <span>· updated {lastUpdated.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>}
          </div>
          <CommonPrintButton title="Analytics" />
          <CommonPDFExportButton
            filename="analytics.pdf"
            getPayload={async () => {
              const images = await captureCharts("#analytics-capture");
              const stamp = new Date().toLocaleString("en-GB");
              return {
                title: "Analytics",
                subtitle: `${dateFrom || dateTo ? `${dateFrom || "start"} – ${dateTo || "now"}` : "All time"}${zoneId ? ` · ${zones.find((z) => String(z.id) === String(zoneId))?.name || ""}` : ""}${districtId ? ` · ${districts.find((d) => String(d.id) === String(districtId))?.name || ""}` : ""} · ${stamp}`,
                orientation: "portrait",
                images,
                sections: [
                  {
                    title: "District × Status Mix",
                    columns: [
                      { header: "Zone", flex: 1.3 },
                      { header: "District", flex: 1.6 },
                      { header: "Connected", flex: 1, align: "right" },
                      { header: "Not Picked", flex: 1, align: "right" },
                      { header: "Wrong No.", flex: 1, align: "right" },
                      { header: "Rejected", flex: 1, align: "right" },
                      { header: "Busy", flex: 1, align: "right" },
                      { header: "Switched Off", flex: 1, align: "right" },
                    ],
                    rows: stackedData.map((r) => [r.zone || "—", r.district, r.Connected, r["Not Picked"], r["Wrong Number"], r.Rejected, r.Busy, r["Switched Off"]]),
                  },
                  {
                    title: "Activity Heat Map — daily totals",
                    columns: [{ header: "Date", flex: 2 }, { header: "Total Calls", flex: 1, align: "right" }],
                    rows: heatmap.map((row) => [row.day, row.total ?? 0]),
                  },
                ],
              };
            }}
          />
        </div>
      </div>

      {loading && !data ? (
        <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>
      ) : (
        <div id="analytics-capture" className="space-y-6">
          {/* Row 1: Line + Pie */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <Panel title="Calls Over Time" icon={TrendingUp} className="lg:col-span-2">
              {lineData.length === 0 ? <Empty /> : (
                <ResponsiveContainer width="100%" height={300}>
                  <LineChart data={lineData}>
                    <CartesianGrid stroke="#eee" strokeDasharray="5 5" vertical={false} />
                    <XAxis dataKey="day" tick={{ fill: "#6B7280", fontSize: 12 }} />
                    <YAxis tick={{ fill: "#6B7280", fontSize: 12 }} />
                    <Tooltip />
                    <Line type="monotone" dataKey="calls" stroke="#164FA3" strokeWidth={3} dot={{ r: 4 }} />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </Panel>
            <Panel title="Status Breakdown" icon={PieIcon}>
              {pieData.length === 0 ? <Empty /> : (
                <ResponsiveContainer width="100%" height={300}>
                  <PieChart>
                    <Pie data={pieData} innerRadius={60} outerRadius={100} paddingAngle={3} dataKey="value">
                      {pieData.map((d, i) => <Cell key={i} fill={d.color} />)}
                    </Pie>
                    <Tooltip />
                    <Legend verticalAlign="bottom" iconType="circle" />
                  </PieChart>
                </ResponsiveContainer>
              )}
            </Panel>
          </div>

          {/* Row 2: Bar + Area */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <Panel title="Top Agents" icon={BarChart3} className="lg:col-span-2">
              {/* Top Agents' OWN date filter (independent of the shared bar) */}
              <div className="flex flex-wrap items-end gap-2 mb-3">
                <button
                  type="button"
                  onClick={() => { const d = istDate(0); setTaFrom(d); setTaTo(d); }}
                  className={`h-8 px-3 rounded-lg text-xs font-semibold border ${taFrom === istDate(0) && taTo === istDate(0) ? "bg-[#164FA3] text-white border-[#164FA3]" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}
                >Today</button>
                <button
                  type="button"
                  onClick={() => { const d = istDate(-1); setTaFrom(d); setTaTo(d); }}
                  className={`h-8 px-3 rounded-lg text-xs font-semibold border ${taFrom === istDate(-1) && taTo === istDate(-1) ? "bg-[#164FA3] text-white border-[#164FA3]" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}
                >Yesterday</button>
                <label className="flex flex-col text-[10px] font-semibold uppercase tracking-wide text-gray-400">From
                  <input type="date" value={taFrom} max={taTo || undefined} onChange={(e) => setTaFrom(e.target.value)} className="h-8 px-2 rounded-lg border border-gray-200 text-xs bg-white mt-0.5" />
                </label>
                <label className="flex flex-col text-[10px] font-semibold uppercase tracking-wide text-gray-400">To
                  <input type="date" value={taTo} min={taFrom || undefined} onChange={(e) => setTaTo(e.target.value)} className="h-8 px-2 rounded-lg border border-gray-200 text-xs bg-white mt-0.5" />
                </label>
                {(taFrom || taTo) && (
                  <button type="button" onClick={() => { setTaFrom(""); setTaTo(""); }} className="h-8 px-3 rounded-lg text-xs font-medium border border-gray-200 text-gray-600 hover:bg-gray-50">Clear</button>
                )}
                <span className="ml-auto self-center text-[11px] font-medium text-gray-400">
                  {taFrom || taTo ? `${taFrom ? fmtDateLabel(taFrom) : "start"} – ${taTo ? fmtDateLabel(taTo) : "now"}` : "All time"}
                </span>
              </div>
              {taLoading ? (
                <div className="h-[300px] flex items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>
              ) : barData.length === 0 ? (
                <div className="h-[300px] flex items-center justify-center text-gray-400 text-sm">No calls for the selected period.</div>
              ) : (
                <ResponsiveContainer width="100%" height={300}>
                  <BarChart data={barData}>
                    <CartesianGrid stroke="#eee" strokeDasharray="5 5" vertical={false} />
                    <XAxis dataKey="agent" tick={{ fill: "#6B7280", fontSize: 12 }} />
                    <YAxis tick={{ fill: "#6B7280", fontSize: 12 }} />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="calls" name="Calls" fill="#164FA3" radius={[6, 6, 0, 0]} />
                    <Bar dataKey="connected" name="Connected" fill="#10B981" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </Panel>
            <Panel title="Cumulative Connected" icon={Activity}>
              {cumData.length === 0 ? <Empty /> : (
                <ResponsiveContainer width="100%" height={300}>
                  <AreaChart data={cumData}>
                    <defs>
                      <linearGradient id="connGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#10B981" stopOpacity={0.6} />
                        <stop offset="100%" stopColor="#10B981" stopOpacity={0.05} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke="#eee" strokeDasharray="5 5" vertical={false} />
                    <XAxis dataKey="day" tick={{ fill: "#6B7280", fontSize: 12 }} />
                    <YAxis tick={{ fill: "#6B7280", fontSize: 12 }} />
                    <Tooltip />
                    <Area type="monotone" dataKey="cumulative" stroke="#10B981" strokeWidth={2} fill="url(#connGrad)" />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </Panel>
          </div>

          {/* Row 3: Stacked bar — district status mix */}
          <Panel title="District × Status Mix" icon={Layers}>
            {stackedData.length === 0 ? <Empty /> : (
              // Every live District of the Master Data always shows — scroll horizontally so every bar +
              // its label stays legible instead of being squeezed to fit.
              <div className="overflow-x-auto">
                <div style={{ minWidth: Math.max(700, stackedData.length * 44), height: 350 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={stackedData}>
                      <CartesianGrid stroke="#eee" strokeDasharray="5 5" vertical={false} />
                      <XAxis dataKey="district" tick={{ fill: "#6B7280", fontSize: 11 }} angle={-35} textAnchor="end" height={90} interval={0} />
                      <YAxis tick={{ fill: "#6B7280", fontSize: 12 }} allowDecimals={false} />
                      <Tooltip />
                      <Legend />
                      <Bar dataKey="Connected" stackId="a" fill="#10B981" />
                      <Bar dataKey="Not Picked" stackId="a" fill="#F59E0B" />
                      <Bar dataKey="Wrong Number" stackId="a" fill="#6B7280" />
                      <Bar dataKey="Rejected" stackId="a" fill="#EF4444" />
                      <Bar dataKey="Busy" stackId="a" fill="#8B5CF6" />
                      <Bar dataKey="Switched Off" stackId="a" fill="#0EA5E9" />
                      <Bar dataKey="Other" stackId="a" fill="#A1A1AA" />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}
            {/* Totals reconcile: sum of the District rows + not mapped to a current District + no District = all calls. */}
            {sdTotals && (
              <p className="mt-3 text-xs text-gray-600" data-testid="statusmix-totals">
                Total calls <strong className="text-gray-900" data-testid="statusmix-total">{sdTotals.grand_total.toLocaleString("en-IN")}</strong> = Districts{" "}
                <strong className="text-gray-900" data-testid="statusmix-sum-districts">{sdTotals.sum_of_districts.toLocaleString("en-IN")}</strong>
                {" "}+ not mapped to a current District <strong className="text-gray-900" data-testid="statusmix-unmapped-total">{sdTotals.unmapped.toLocaleString("en-IN")}</strong>
                {" "}+ no District recorded <strong className="text-gray-900" data-testid="statusmix-no-district">{sdTotals.no_district.toLocaleString("en-IN")}</strong>.
              </p>
            )}
            {stackedData.length > 0 && (
              <details className="mt-2 text-xs">
                <summary className="cursor-pointer text-[#164FA3] font-medium">Show as table</summary>
                <div className="overflow-x-auto mt-2">
                  <table className="w-full text-xs" data-testid="statusmix-table">
                    <thead className="bg-gray-50 text-left text-gray-600">
                      <tr>
                        <th className="px-2 py-1.5">Zone</th>
                        <th className="px-2 py-1.5">District</th>
                        {["Connected", "Not Picked", "Wrong Number", "Rejected", "Busy", "Switched Off", "Other"].map((h) => <th key={h} className="px-2 py-1.5 text-right">{h}</th>)}
                        <th className="px-2 py-1.5 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stackedData.map((r) => (
                        <tr key={r.id} data-testid={r.id === "unmapped" ? "statusmix-unmapped" : `statusmix-district-${r.id}`} className="border-t border-gray-100">
                          <td className="px-2 py-1.5 text-gray-600">{r.zone || "—"}</td>
                          <td className="px-2 py-1.5 font-medium text-gray-800">{r.district}</td>
                          {["Connected", "Not Picked", "Wrong Number", "Rejected", "Busy", "Switched Off", "Other"].map((h) => <td key={h} className="px-2 py-1.5 text-right text-gray-600">{r[h]}</td>)}
                          <td className="px-2 py-1.5 text-right font-semibold text-gray-900" data-testid={r.id === "unmapped" ? "statusmix-unmapped-row-total" : `statusmix-district-${r.id}-total`}>{r.total}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </Panel>

          {/* Row 5: Activity heat map — actual dates × office hours */}
          <Panel title="Activity Heat Map (calls per hour, 10 AM–7 PM)" icon={Grid3x3}>
            {heatmap.length === 0 ? <Empty /> : (
              <Heatmap data={heatmap} max={heatmapMax} />
            )}
          </Panel>

          {/* Workers by Assembly moved to the Dashboard tab (bottom section),
              alongside Influencer by Assembly — see AssemblyBreakdown. */}
        </div>
      )}
    </div>
  );
}

// Office working hours only (10 AM–7 PM). The heatmap displays just these
// buckets; the underlying data (per-hour call counts keyed by HOUR(called_at)
// in the app timezone) is unchanged — hours outside this range are simply not
// shown. row[h] is the count for hour h, so slicing to these indexes preserves
// the exact bucketing.
const OFFICE_HOURS = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19];
function fmtHour12(h) {
  const ampm = h < 12 ? "AM" : "PM";
  const h12 = ((h + 11) % 12) + 1;
  return `${h12} ${ampm}`;
}

// Short IST date label for a heat-map row, e.g. "Mon 18 Aug".
function fmtHeatDay(ymd) {
  const d = new Date(`${ymd}T00:00:00+05:30`);
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short", timeZone: "Asia/Kolkata" });
}

function Heatmap({ data, max }) {
  // Click a cell to pin its exact count below the grid.
  const [sel, setSel] = useState(null); // { day, hour, v }
  const hourRange = (h) => `${fmtHour12(h)}–${fmtHour12((h + 1) % 24)}`;
  return (
    // overflow-x-auto is a safety net only: the grid fills the card width, and
    // min-w keeps cells readable — it scrolls just on very narrow phones.
    <div className="overflow-x-auto">
      <div className="min-w-[640px]">
        <div className="grid" style={{ gridTemplateColumns: `96px repeat(${OFFICE_HOURS.length}, minmax(0, 1fr))`, gap: 4 }}>
          <div />
          {OFFICE_HOURS.map((h) => (
            <div key={h} className="text-[10px] text-gray-400 text-center font-mono whitespace-nowrap">{fmtHour12(h)}</div>
          ))}
          {data.map((row) => (
            <DayRow key={row.day} row={row} max={max} sel={sel} onSelect={setSel} />
          ))}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 text-[11px] text-gray-500">
            <span>No activity</span>
            <div className="w-3.5 h-3.5 rounded-sm border border-gray-200 bg-white" />
            {[0.2, 0.4, 0.6, 0.8, 1].map((t) => (
              <div key={t} className="w-3.5 h-3.5 rounded-sm" style={{ background: heatColor(t * max, max) }} />
            ))}
            <span>More</span>
          </div>
          <div className="text-xs text-gray-600 min-h-[18px]">
            {sel
              ? <span><strong className="text-gray-900">{fmtHeatDay(sel.day)}</strong>, {hourRange(sel.hour)} → <strong className="text-[#164FA3]">{sel.v}</strong> call{sel.v === 1 ? "" : "s"}</span>
              : <span className="text-gray-400">Click any cell to see its exact call count.</span>}
          </div>
        </div>
      </div>
    </div>
  );
}

function DayRow({ row, max, sel, onSelect }) {
  const inactive = (row.total || 0) === 0;
  return (
    <>
      <div className="text-xs font-medium pr-2 self-center flex items-center justify-between gap-1">
        <span className="text-gray-600 whitespace-nowrap">{fmtHeatDay(row.day)}</span>
        {inactive && <span className="text-[9px] uppercase tracking-wide text-gray-300 whitespace-nowrap">No activity</span>}
      </div>
      {OFFICE_HOURS.map((h) => {
        const v = row.hours?.[h] || 0;
        const isSel = sel && sel.day === row.day && sel.hour === h;
        // Zero calls → a truly blank cell (white, faint border), never a colored
        // shade — so a quiet hour/day never reads as low activity.
        return (
          <button
            key={h}
            type="button"
            onClick={() => onSelect({ day: row.day, hour: h, v })}
            title={`${fmtHeatDay(row.day)} · ${fmtHour12(h)} — ${v} call${v === 1 ? "" : "s"}`}
            className={`h-8 rounded flex items-center justify-center text-[10px] font-semibold tabular-nums transition-shadow ${v === 0 ? "border border-gray-100 text-transparent" : ""} ${isSel ? "ring-2 ring-[#164FA3] ring-offset-1" : ""}`}
            style={{ background: v === 0 ? "#ffffff" : heatColor(v, max), color: v === 0 ? undefined : (v / max > 0.55 ? "#fff" : "#0B3A82") }}
          >
            {v === 0 ? "" : v}
          </button>
        );
      })}
    </>
  );
}
function heatColor(v, max) {
  // Zero is NEVER shaded — the caller renders 0-cells blank. This only colors
  // cells with >=1 call, scaled to the busiest cell.
  if (max === 0 || v <= 0) return "#ffffff";
  const t = Math.min(1, v / max);
  // Interpolate from light blue to dark blue
  const r = Math.round(219 - (219 - 22)  * t);
  const g = Math.round(234 - (234 - 79)  * t);
  const b = Math.round(254 - (254 - 163) * t);
  return `rgb(${r}, ${g}, ${b})`;
}

function Panel({ title, icon: Icon, className = "", children }) {
  return (
    <div className={`bg-white rounded-2xl shadow-sm border border-gray-100 p-6 ${className}`}>
      <div className="flex items-center gap-2 mb-4 text-[#164FA3]">
        <Icon size={18} />
        <h2 className="font-bold text-lg">{title}</h2>
      </div>
      {children}
    </div>
  );
}

function Empty() {
  return <div className="h-[300px] flex items-center justify-center text-gray-400 text-sm">No data in this range.</div>;
}

function Field({ label, children }) {
  return (
    <div>
      <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-1">{label}</label>
      {children}
    </div>
  );
}

const inputCls = "h-10 px-3 rounded-lg border border-gray-200 text-sm bg-white outline-none focus:ring-2 focus:ring-[#164FA3]";

function fmtDay(d) {
  return new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
}

// "YYYY-MM-DD" for today (offset 0), yesterday (-1)… in the app timezone
// (Asia/Kolkata) so the Top Agents quick filters match how calls are dated
// server-side, regardless of the viewer's local timezone.
function istDate(offsetDays = 0) {
  const now = new Date();
  const ist = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
  ist.setDate(ist.getDate() + offsetDays);
  const y = ist.getFullYear();
  const m = String(ist.getMonth() + 1).padStart(2, "0");
  const d = String(ist.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
// "01 Aug" style label for a YYYY-MM-DD string (no timezone shift).
function fmtDateLabel(s) {
  if (!s) return "";
  const [y, m, d] = s.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
}
