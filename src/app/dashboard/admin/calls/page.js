"use client";

import { useState, useEffect, useMemo } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Search, Filter, RefreshCcw, Phone, MapPin, ChevronRight, Loader2, Download } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import ActionBar from "@/components/ActionBar";
import { isAdmin, normalizeRole, ROLES } from "@/lib/permissions";
import { usePageGuard } from "@/components/usePageGuard";
import { formatDate } from "@/lib/dateFormat";
import { formatDurationHrMinSec } from "@/lib/callDuration";
import FilterMultiSelect from "@/components/FilterMultiSelect";
import { groupDesignationsForFilter, expandDesignationFilterIds } from "@/lib/designationFilterGroups";

// Local YYYY-MM-DD (for <input type="date">) from a Date, in the browser's own
// timezone — the same wall-clock day the app shows everywhere else.
function ymdLocal(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
// The most recent 3 CALENDAR days (today + the two days before it), from the
// app's actual current date — never hardcoded. e.g. today 17-09 → 15-09…17-09.
function last3DaysRange() {
  const to = new Date();
  const from = new Date();
  from.setDate(from.getDate() - 2);
  return { from: ymdLocal(from), to: ymdLocal(to) };
}

const STATUS_PILL = {
  "Phone Picked":   { bg: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  "Not Picked":     { bg: "bg-amber-50 text-amber-700 border-amber-200" },
  "Wrong Number":   { bg: "bg-gray-100 text-gray-600 border-gray-200" },
  "Rudely Behaved": { bg: "bg-red-50 text-red-700 border-red-200" },
  "Busy":           { bg: "bg-purple-50 text-purple-700 border-purple-200" },
  "Switched Off":   { bg: "bg-sky-50 text-sky-700 border-sky-200" },
};
const SENTIMENT_PILL = {
  positive:  { bg: "bg-emerald-100 text-emerald-700", label: "Positive" },
  supporter: { bg: "bg-emerald-200 text-emerald-800", label: "Supporter" },
  neutral:   { bg: "bg-gray-100 text-gray-600", label: "Neutral" },
  negative:  { bg: "bg-orange-100 text-orange-700", label: "Negative" },
  not_supporter: { bg: "bg-red-100 text-red-700", label: "Not a Supporter" },
  opponent:  { bg: "bg-red-200 text-red-800", label: "Opponent" },
  wrong_number: { bg: "bg-gray-100 text-gray-600", label: "Wrong Number" },
};
// Fixed display order for the Sentiment Summary (each shown even at 0), plus a
// "Not Set" bucket for calls with no sentiment recorded.
const SENTIMENT_ORDER = ["positive", "supporter", "neutral", "negative", "not_supporter", "opponent"];


export default function AdminCallRecords() {
  const { data: session, status } = useSession();
  const router = useRouter();
  // Role OR a Page-Access grant for this page (managed override). All access
  // gating below keys off `allowed`, so a granted user can open it and its data
  // loads (Call Records).
  const { ready, allowed } = usePageGuard("call_records", isAdmin(session));

  const [calls, setCalls] = useState([]);
  // Summary totals come from the API (computed over the whole matching dataset,
  // independent of the status filter and uncapped by the row limit).
  const [summary, setSummary] = useState({ total: 0, picked: 0, notPicked: 0, followUps: 0, avgDuration: null, totalCallMinutes: 0, totalDurationSeconds: 0 });
  // Per-day Total Call Minutes for the default (no user selected) view.
  const [perDayMinutes, setPerDayMinutes] = useState([]);
  // Sentiment + Call Status breakdowns (backend counts over the filtered set).
  const [sentimentCounts, setSentimentCounts] = useState({});
  const [statusCounts, setStatusCounts] = useState({});
  const [loading, setLoading] = useState(true);

  // Filters
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [zoneFilter, setZoneFilter] = useState("");
  const [districtFilter, setDistrictFilter] = useState("");
  const [assemblyFilter, setAssemblyFilter] = useState("");
  const [agentFilter, setAgentFilter] = useState("");
  // Designation filter: picked entries of the Contact Page / Zone Contact grouping (lib/designationFilterGroups over
  // /api/designations — Level-wise then Rank-wise, each post once, no retired / Lok Sabha-level designation).
  const [designationFilter, setDesignationFilter] = useState([]);
  const [sentimentFilter, setSentimentFilter] = useState("");
  // Default the Call Records view to the most recent 3 days (spec §6) — computed
  // from today's real date, never hardcoded. Every summary/table/per-day query
  // then covers this range until the user widens or clears it.
  const [dateFrom, setDateFrom] = useState(() => last3DaysRange().from);
  const [dateTo, setDateTo] = useState(() => last3DaysRange().to);

  // Master data
  const [statuses, setStatuses] = useState([]);
  const [zones, setZones] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [assembliesList, setAssembliesList] = useState([]);
  const [designations, setDesignations] = useState([]);
  const designationGroups = useMemo(() => groupDesignationsForFilter(designations), [designations]);
  const designationQueryIds = useMemo(() => expandDesignationFilterIds(designationFilter, designationGroups), [designationFilter, designationGroups]);
  const [users, setUsers] = useState([]);

  useEffect(() => {
    if (status === "unauthenticated") router.push("/login");
    else if (ready && !allowed) router.push("/dashboard");
  }, [status, ready, allowed, router]);

  useEffect(() => {
    if (!allowed) return;
    (async () => {
      const [s, z, u, dg] = await Promise.all([
        fetch("/api/statuses").then((r) => r.json()).catch(() => ({})),
        fetch("/api/locations?type=zone").then((r) => r.json()).catch(() => ({})),
        fetch("/api/users").then((r) => r.json()).catch(() => ({})),
        fetch("/api/designations").then((r) => r.json()).catch(() => ({})),
      ]);
      setStatuses(s.statuses || []);
      setZones(z.locations || []);
      setUsers((u.users || []).filter((x) => normalizeRole(x.role) === ROLES.CALLER));
      setDesignations(dg.designations || []);
    })();
  }, [allowed]);

  // Zone → District → Assembly: District lists only the chosen Zone's Districts (all Districts when no Zone), Assembly only the
  // chosen District's Assemblies (all when no District).
  useEffect(() => {
    if (!allowed) return;
    let alive = true;
    fetch(zoneFilter ? `/api/locations?type=district&zone_id=${zoneFilter}` : "/api/locations?type=district")
      .then((r) => r.json()).catch(() => ({})).then((d) => { if (alive) setDistricts(d.locations || []); });
    return () => { alive = false; };
  }, [allowed, zoneFilter]);
  useEffect(() => {
    if (!allowed) return;
    let alive = true;
    fetch(districtFilter ? `/api/locations?type=assembly&parent_id=${districtFilter}` : "/api/locations?type=assembly")
      .then((r) => r.json()).catch(() => ({})).then((d) => { if (alive) setAssembliesList(d.locations || []); });
    return () => { alive = false; };
  }, [allowed, districtFilter]);

  const fetchCalls = async () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (statusFilter) params.set("status_id", statusFilter);
    if (zoneFilter) params.set("zone_id", zoneFilter);
    if (districtFilter) params.set("district_id", districtFilter);
    if (assemblyFilter) params.set("assembly_id", assemblyFilter);
    if (agentFilter) params.set("user_id", agentFilter);
    if (designationFilter.length) params.set("designation_ids", designationQueryIds.join(","));
    if (sentimentFilter) params.set("sentiment", sentimentFilter);
    if (dateFrom) params.set("date_from", dateFrom);
    if (dateTo) params.set("date_to", dateTo);
    try {
      const r = await fetch(`/api/calls?${params}`);
      if (r.ok) {
        const d = await r.json();
        setCalls(d.calls || []);
        if (d.summary) setSummary(d.summary);
        setPerDayMinutes(d.perDayMinutes || []);
        setSentimentCounts(d.sentimentCounts || {});
        setStatusCounts(d.statusCounts || {});
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (allowed) fetchCalls();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed]);

  // Re-fetch on filter changes (debounced for search)
  useEffect(() => {
    if (!allowed) return;
    const t = setTimeout(fetchCalls, search ? 300 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, statusFilter, zoneFilter, districtFilter, assemblyFilter, agentFilter, designationFilter, designationQueryIds, sentimentFilter, dateFrom, dateTo]);

  const resetFilters = () => {
    setSearch(""); setStatusFilter(""); setZoneFilter("");
    setDistrictFilter(""); setAssemblyFilter("");
    setAgentFilter(""); setDesignationFilter([]); setSentimentFilter("");
    // Reset returns to the page's DEFAULT view — the last 3 days (spec §6) — not
    // an all-time load; "All dates" beside the per-day table clears the range.
    const r = last3DaysRange();
    setDateFrom(r.from); setDateTo(r.to);
  };


  if (!ready || !allowed) {
    return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>;
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <PageHeader
        icon={Phone}
        title="Call Records"
        description="Detailed log of every call logged across the team."
        breadcrumb={[{ label: "Dashboard", href: "/dashboard/admin" }, { label: "People" }, { label: "Call Records" }]}
        actions={<ActionBar items={[{ key: "pdf", label: "Export PDF", icon: Download, href: "/api/supervisor/export/summary" }]} />}
      />

      {/* Summary strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <SumCard label="Total Calls" value={summary.total} accent />
        <SumCard label="Picked Calls" value={summary.picked} />
        <SumCard label="Not Picked Calls" value={summary.notPicked} />
        <SumCard label="Follow-ups" value={summary.followUps} />
        {/* Total Call Duration over the WHOLE filtered dataset (backend SUM of the
            stored seconds, uncapped by the row limit), shown in human-readable
            Hr/Min/Sec — never raw minutes/seconds, never negative (spec §5, §7). */}
        <SumCard label="Total Call Duration" value={formatDurationHrMinSec(summary.totalDurationSeconds || 0, "0 Sec")} small />
      </div>

      {/* Sentiment + Call Status summaries — counts over the SAME filtered
          dataset (from backend aggregates, uncapped by the row limit). */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
          <h3 className="text-sm font-bold text-gray-900 mb-3">Sentiment Summary</h3>
          <div className="flex flex-wrap gap-2">
            {SENTIMENT_ORDER.map((k) => (
              <CountChip key={k} label={SENTIMENT_PILL[k].label} count={sentimentCounts[k] || 0} className={SENTIMENT_PILL[k].bg} />
            ))}
            <CountChip label="Not Set" count={sentimentCounts.__none__ || 0} className="bg-gray-50 text-gray-500 border border-gray-200" />
          </div>
        </div>
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
          <h3 className="text-sm font-bold text-gray-900 mb-3">Call Status Summary</h3>
          <div className="flex flex-wrap gap-2">
            {statuses.map((s) => (
              <CountChip key={s.id} label={s.name} count={statusCounts[s.name] || 0} className={(STATUS_PILL[s.name]?.bg) || "bg-gray-100 text-gray-600 border-gray-200"} />
            ))}
            {statusCounts.__none__ ? <CountChip label="Not Set" count={statusCounts.__none__} className="bg-gray-50 text-gray-500 border border-gray-200" /> : null}
          </div>
        </div>
      </div>

      {/* Default view: Total Call Minutes per Day (over the current filters).
          Hidden once a specific agent is selected — the summary card above then
          shows that caller's own Total Call Minutes. */}
      {!agentFilter && (
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
          <div className="px-5 py-3 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-gray-900">Total Call Minutes per Day</h3>
              <span className="text-xs text-gray-400">Across all callers matching the current filters · defaults to the last 3 days</span>
            </div>
            {/* Compact date picker for the per-day view (spec §6). It drives the
                SAME date filter used across the page, so the summary, this table
                and the list all move together; "Last 3 days" restores the default,
                "All dates" clears it. */}
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <input type="date" value={dateFrom} max={dateTo || undefined} onChange={(e) => setDateFrom(e.target.value)} aria-label="From date"
                     className="h-9 px-2.5 rounded-lg border border-gray-200 text-xs outline-none focus:ring-2 focus:ring-[#164FA3]" />
              <span className="text-gray-400 text-xs">→</span>
              <input type="date" value={dateTo} min={dateFrom || undefined} onChange={(e) => setDateTo(e.target.value)} aria-label="To date"
                     className="h-9 px-2.5 rounded-lg border border-gray-200 text-xs outline-none focus:ring-2 focus:ring-[#164FA3]" />
              <button type="button" onClick={() => { const r = last3DaysRange(); setDateFrom(r.from); setDateTo(r.to); }}
                      className="h-9 px-2.5 rounded-lg border border-gray-200 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap">Last 3 days</button>
              <button type="button" onClick={() => { setDateFrom(""); setDateTo(""); }}
                      className="h-9 px-2.5 rounded-lg border border-gray-200 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap">All dates</button>
            </div>
          </div>
          <div className="overflow-x-auto max-h-80">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left sticky top-0">
                <tr>
                  <th className="px-5 py-2.5 font-semibold text-gray-600">Date</th>
                  <th className="px-5 py-2.5 font-semibold text-gray-600 text-right">Total Call Duration</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan="2" className="py-8 text-center text-gray-400"><Loader2 className="inline animate-spin text-[#164FA3]" /></td></tr>
                ) : perDayMinutes.length === 0 ? (
                  <tr><td colSpan="2" className="py-8 text-center text-gray-400">No calls match the current filters.</td></tr>
                ) : (
                  perDayMinutes.map((r) => (
                    <tr key={r.day} className="border-t border-gray-100 hover:bg-blue-50/30">
                      <td className="px-5 py-2.5 text-gray-700 whitespace-nowrap">{formatDate(r.day)}</td>
                      <td className="px-5 py-2.5 text-right font-semibold text-gray-900 whitespace-nowrap">{formatDurationHrMinSec(r.seconds ?? (r.minutes || 0) * 60, "0 Sec")}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <Label>Search (name / phone)</Label>
            <div className="relative">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Type to search…" className="w-full pl-9 h-10 rounded-lg border border-gray-200 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]" />
            </div>
          </div>
          <div>
            <Label>Date from</Label>
            <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="w-full h-10 px-3 rounded-lg border border-gray-200 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]" />
          </div>
          <div>
            <Label>Date to</Label>
            <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="w-full h-10 px-3 rounded-lg border border-gray-200 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]" />
          </div>
          <div>
            <Label>Status</Label>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="w-full h-10 px-3 rounded-lg border border-gray-200 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]">
              <option value="">All statuses</option>
              {statuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <Label>Zone</Label>
            <select value={zoneFilter} onChange={(e) => { setZoneFilter(e.target.value); setDistrictFilter(""); setAssemblyFilter(""); }} className="w-full h-10 px-3 rounded-lg border border-gray-200 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]">
              <option value="">All zones</option>
              {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </select>
          </div>
          <div>
            <Label>District</Label>
            <select value={districtFilter} onChange={(e) => { setDistrictFilter(e.target.value); setAssemblyFilter(""); }} className="w-full h-10 px-3 rounded-lg border border-gray-200 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]">
              <option value="">All districts</option>
              {districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          <div>
            <Label>Assembly</Label>
            <select value={assemblyFilter} onChange={(e) => setAssemblyFilter(e.target.value)} className="w-full h-10 px-3 rounded-lg border border-gray-200 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]">
              <option value="">All assemblies</option>
              {assembliesList.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </div>
          <div>
            <Label>Agent</Label>
            <select value={agentFilter} onChange={(e) => setAgentFilter(e.target.value)} className="w-full h-10 px-3 rounded-lg border border-gray-200 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]">
              <option value="">All agents</option>
              {users.map((u) => <option key={u.id} value={u.id}>{u.username}</option>)}
            </select>
          </div>
          <div>
            <Label>Designation</Label>
            <div data-testid="admin-calls-designation-filter">
              <FilterMultiSelect label="designations" items={designationGroups} selected={designationFilter} onChange={setDesignationFilter} searchable />
            </div>
          </div>
          <div>
            <Label>Sentiment</Label>
            <select value={sentimentFilter} onChange={(e) => setSentimentFilter(e.target.value)} className="w-full h-10 px-3 rounded-lg border border-gray-200 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]">
              <option value="">All sentiments</option>
              <option value="positive">Positive</option>
              <option value="supporter">Supporter</option>
              <option value="neutral">Neutral</option>
              <option value="negative">Negative</option>
              <option value="not_supporter">Not a Supporter</option>
              <option value="opponent">Opponent</option>
              <option value="wrong_number">Wrong Number</option>
            </select>
          </div>
          <div className="lg:col-span-2 flex items-end gap-2">
            <button onClick={resetFilters} className="h-10 px-4 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50 flex items-center gap-2">
              <RefreshCcw size={14} /> Reset
            </button>
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left">
              <tr>
                <th className="px-4 py-3 font-semibold text-gray-600 whitespace-nowrap">When</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Person</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Phone</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Agent</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Designation</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Location</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Status</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Sentiment</th>
                <th className="px-4 py-3 font-semibold text-gray-600 text-right">Duration</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Remarks</th>
                <th className="px-4 py-3"></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan="11" className="py-12 text-center text-gray-400"><Loader2 className="inline animate-spin text-[#164FA3]" /></td></tr>
              ) : calls.length === 0 ? (
                <tr><td colSpan="11" className="py-12 text-center text-gray-400">No calls match the current filters.</td></tr>
              ) : (
                calls.map((c) => {
                  const statusStyle = STATUS_PILL[c.status_name] || STATUS_PILL["Wrong Number"];
                  const sentStyle = c.sentiment ? SENTIMENT_PILL[c.sentiment] : null;
                  return (
                    <tr key={c.id} className="border-t border-gray-100 hover:bg-blue-50/30 align-top">
                      <td className="px-4 py-3 text-gray-600 whitespace-nowrap">
                        {new Date(c.called_at).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                      </td>
                      <td className="px-4 py-3 font-medium text-gray-900">
                        {c.person_name}
                        {c.is_vip ? <span className="ml-2 text-[10px] uppercase font-bold text-[#FCB712]">VIP</span> : null}
                      </td>
                      <td className="px-4 py-3 text-gray-700 font-mono text-xs">{c.phone_number}</td>
                      <td className="px-4 py-3 text-gray-600">{c.agent_name || "—"}</td>
                      <td className="px-4 py-3 text-gray-700">{c.designation_name || "—"}</td>
                      <td className="px-4 py-3 text-gray-600 text-xs">
                        {[c.zone_name, c.district_name, c.assembly_name].filter(Boolean).join(" / ") || "—"}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-block text-[11px] font-semibold px-2 py-1 rounded-full border ${statusStyle.bg}`}>
                          {c.status_name || "—"}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        {sentStyle ? (
                          <span className={`inline-block text-[11px] font-semibold px-2 py-1 rounded-full ${sentStyle.bg}`}>
                            {sentStyle.label}
                          </span>
                        ) : <span className="text-gray-300 text-xs">—</span>}
                      </td>
                      <td className="px-4 py-3 text-right text-gray-700 text-xs whitespace-nowrap">{formatDurationHrMinSec(c.duration_seconds)}</td>
                      <td className="px-4 py-3 text-gray-600 max-w-xs">
                        <div className="line-clamp-2">{c.remarks || <span className="text-gray-300">—</span>}</div>
                      </td>
                      <td className="px-4 py-3">
                        <Link href={`/dashboard/admin/calls/${c.id}`} className="text-[#164FA3] hover:underline text-xs font-semibold inline-flex items-center">
                          View <ChevronRight size={14} />
                        </Link>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {!loading && calls.length > 0 && (
          <div className="px-4 py-3 border-t border-gray-100 text-xs text-gray-500 bg-gray-50">
            Showing <strong>{calls.length}</strong> call{calls.length === 1 ? "" : "s"}.
            {calls.length >= 1000 && <span className="ml-2 text-amber-600 font-semibold">(Result capped at 1000 — narrow filters to see more.)</span>}
          </div>
        )}
      </div>
    </div>
  );
}

function Label({ children }) {
  return <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-1">{children}</label>;
}

function CountChip({ label, count, className = "" }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-lg ${className}`}>
      {label}
      <span className="tabular-nums font-bold">{Number(count || 0).toLocaleString("en-IN")}</span>
    </span>
  );
}

function SumCard({ label, value, accent, small }) {
  // `small` renders wordy values (e.g. "2 Hr 35 Min 42 Sec") a size down and lets
  // them wrap, so the readable Total Call Duration never overflows the card on
  // mobile (spec §10).
  return (
    <div className={`${accent ? "bg-[#164FA3] text-white" : "bg-white border border-gray-100"} rounded-xl p-4 shadow-sm`}>
      <div className={`${small ? "text-lg leading-tight break-words" : "text-2xl"} font-bold ${accent ? "" : "text-gray-900"}`}>{value}</div>
      <div className={`text-xs font-medium mt-1 ${accent ? "text-blue-200" : "text-gray-500"}`}>{label}</div>
    </div>
  );
}
