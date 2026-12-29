"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Loader2, ClipboardCheck, AlertCircle, FileSpreadsheet, FileText, MoreVertical, History, X } from "lucide-react";
import { useSession } from "next-auth/react";
import PersonDetailModal from "@/components/PersonDetailModal";
import { normalizeRole, ROLES } from "@/lib/permissions";
import { qualificationLabel } from "@/lib/qualificationOptions";
import { vehicleLabel } from "@/lib/vehicleOptions";

// Review verdict tabs, then the announcement workflow sections (the same records as Announcement Pending).
const REVIEW_TABS = [["Pending", "Pending"], ["Correct", "Correct"], ["Incorrect", "Incorrect"]];
const WORKFLOW_TABS = [["Announced", "Announced"], ["AnnPending", "Pending"]];
const TAB_LABEL = { Pending: "pending", Correct: "correct", Incorrect: "incorrect", Announced: "announced", AnnPending: "announcement-pending" };
const CHIP = { Pending: "bg-amber-50 text-amber-700 border-amber-200", Correct: "bg-emerald-50 text-emerald-700 border-emerald-200", Incorrect: "bg-red-50 text-red-700 border-red-200" };
// Workflow actions offered per state (the server checks every transition again).
const WF_ACTIONS = {
  review: [["announced", "Announced", "rfa-act-announced"]],
  announced: [["convert_contact", "Convert to Contact", "rfa-act-convert"], ["pending", "Pending", "rfa-act-pending"]],
  pending: [["convert_announcement", "Convert to Announcement", "rfa-act-announcement"]],
};
const WF_STATE_LABEL = { incorrect: "Incorrect", correct: "Correct", review: "RfA Review List", announced: "Announced", pending: "Pending", deleted: "Deleted (Announcement Pending)" };
const HIST_ACTION = { recorrect: "Re-Corrected (Incorrect → Correct)", announced: "Announced", convert_contact: "Converted to Contact", pending: "Moved to Pending", convert_announcement: "Converted to Announcement",
  ann_page_announced: "Announced (Announcement Pending page)", ann_page_pending: "Pending (Announcement Pending page)", ann_page_delete: "Deleted (Announcement Pending page)", letter_final: "Announced by a Final letter" };
const EMPTY_FILTERS = { start_date: "", end_date: "", state_id: "", zone_id: "", district_id: "", assembly_id: "", block_id: "", designation_id: "", q: "" };
const jsonOr = (r, empty) => (r.ok ? r.json() : empty);
function fmt(v) {
  const d = v ? new Date(v) : null;
  return d && !isNaN(d) ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(d) : "—";
}

// Super Admin's RfA Review List — contacts submitted for Review for Announce by a
// Supervisor-2. `compact` (dashboard panel) shows only the Pending queue + a link to
// the full page; the full page has the review tabs (Pending / Correct / Incorrect), the announcement workflow sections
// (Announced / Pending), the filters (date range, Zone → District → Assembly → Block, Designation, search) and the
// per-record Action menu + History.
// `zoneMode` = a Permanent Caller in Zone Contact: the same list and actions, but the server returns only their Zone(s).
export default function RfaReviewList({ compact = false, zoneMode = false }) {
  const [tab, setTab] = useState("Pending");
  const [data, setData] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  // Contact Edit Form: clicking a contact's name opens the same View + Edit card as the Contact List (server-scoped edits:
  // Super Admin anything, Supervisor-2 their territory, a Zone Caller their Zone).
  const { data: session } = useSession();
  const role = normalizeRole(session?.user?.role);
  const isSupervisor = role === ROLES.SUPERVISOR;
  const [viewing, setViewing] = useState(null);
  const [designations, setDesignations] = useState([]);
  async function openContact(row) {
    if (!row.contact_id || !row.person_name) return;
    setErr("");
    try {
      const [r, d] = await Promise.all([
        fetch(`/api/contacts/${row.contact_id}`, { cache: "no-store" }),
        designations.length ? null : fetch("/api/designations").then((x) => (x.ok ? x.json() : { designations: [] })).catch(() => ({ designations: [] })),
      ]);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.contact) { setErr(j.message || "This contact could not be opened."); return; }
      if (d) setDesignations(d.designations || []);
      setViewing(j.contact);
    } catch { setErr("This contact could not be opened."); }
  }
  const [qInput, setQInput] = useState("");
  const setF = (patch) => setFilters((f) => ({ ...f, ...patch }));
  // Search is applied after a short pause in typing.
  useEffect(() => { const t = setTimeout(() => setFilters((f) => (f.q === qInput.trim() ? f : { ...f, q: qInput.trim() })), 300); return () => clearTimeout(t); }, [qInput]);

  // End Date must not be before Start Date (checked here and by the server: 400).
  const dateErr = filters.start_date && filters.end_date && filters.end_date < filters.start_date ? "End Date must be the same as or after Start Date." : "";
  const qs = useMemo(() => {
    if (compact) return "";
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
    return p.toString();
  }, [filters, compact]);
  const anyFilter = !compact && Object.values(filters).some(Boolean);

  // fetchList only reads; applyList stores the result (also used after every action, so both sections update at once).
  const fetchList = useCallback(async () => {
    try {
      const r = await fetch(`/api/rfa?status=${compact ? "Pending" : tab}${qs ? `&${qs}` : ""}`, { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      return r.ok ? { data: d } : { error: d.message || "Could not load the RfA Review List." };
    } catch { return { error: "Could not load the RfA Review List." }; }
  }, [tab, compact, qs]);
  const applyList = useCallback((res) => {
    if (res.data) { setData(res.data); setErr(""); }
    else { setErr(res.error); setData((x) => x || { reviews: [], counts: {} }); }
  }, []);
  const load = useCallback(async () => { if (!dateErr) applyList(await fetchList()); }, [fetchList, applyList, dateErr]);
  useEffect(() => {
    if (dateErr) return undefined;
    let alive = true;
    fetchList().then((res) => { if (alive) applyList(res); });
    return () => { alive = false; };
  }, [fetchList, applyList, dateErr]);

  // Filter options — Master Data (live locations only) and the Contact Page's designation master (retired ones excluded).
  // Each child list is kept with the parent it was loaded for, so a changed / cleared parent never shows stale options.
  const [opts, setOpts] = useState({ states: [], zones: [], designations: [] });
  const [kids, setKids] = useState({ districts: { of: "", list: [] }, assemblies: { of: "", list: [] }, blocks: { of: "", list: [] } });
  useEffect(() => {
    if (compact) return;
    fetch("/api/locations?type=state").then((r) => jsonOr(r, { locations: [] })).then((d) => setOpts((o) => ({ ...o, states: d.locations || [] }))).catch(() => {});
    fetch("/api/locations?type=zone").then((r) => jsonOr(r, { locations: [] })).then((d) => setOpts((o) => ({ ...o, zones: d.locations || [] }))).catch(() => {});
    fetch("/api/designations").then((r) => jsonOr(r, { designations: [] })).then((d) => setOpts((o) => ({ ...o, designations: d.designations || [] }))).catch(() => {});
  }, [compact]);
  useEffect(() => {
    const jobs = [
      ["districts", filters.zone_id, `/api/locations?type=district&zone_id=${filters.zone_id}`, () => true],
      ["assemblies", filters.district_id, `/api/locations?type=assembly&parent_id=${filters.district_id}`, () => true],
      ["blocks", filters.assembly_id, `/api/locations?parent_id=${filters.assembly_id}`, (b) => !b.type || b.type === "ward"],
    ];
    let alive = true;
    for (const [key, parent, url, keep] of jobs) {
      if (!parent || kids[key].of === parent) continue;
      fetch(url).then((r) => jsonOr(r, { locations: [] }))
        .then((d) => { if (alive) setKids((k) => ({ ...k, [key]: { of: parent, list: (d.locations || []).filter(keep) } })); }).catch(() => {});
    }
    return () => { alive = false; };
  }, [filters.zone_id, filters.district_id, filters.assembly_id]); // eslint-disable-line react-hooks/exhaustive-deps
  const kidList = (key, parent) => (parent && kids[key].of === parent ? kids[key].list : []);
  const districtOpts = kidList("districts", filters.zone_id);
  const assemblyOpts = kidList("assemblies", filters.district_id);
  const blockOpts = kidList("blocks", filters.assembly_id);
  // A Zone Caller sees only their own Zone(s) in the Zone filter.
  // State → Zone: a picked State offers only its Zones.
  const zoneOptions = (data?.scope_zone_ids ? opts.zones.filter((z) => data.scope_zone_ids.map(Number).includes(Number(z.id))) : opts.zones)
    .filter((z) => !filters.state_id || String(z.parent_id) === String(filters.state_id));

  // "Incorrect" opens a reason box first (mandatory); "Correct" saves straight away.
  const [incFor, setIncFor] = useState(null); // review row awaiting a reason
  const [reason, setReason] = useState("");
  const [reasonErr, setReasonErr] = useState("");

  async function decide(row, status, remark = "") {
    setBusyId(row.id); setErr(""); setMsg(""); setUndo(null);
    try {
      const r = await fetch(`/api/rfa/${row.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status, remark }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        if (status === "Incorrect" && r.status === 400) { setReasonErr(d.message || "A reason is required."); return false; }
        setErr(d.message || "Could not update the review.");
      }
      await load();
      return r.ok;
    } catch { setErr("Could not update the review."); }
    finally { setBusyId(null); }
    return false;
  }
  // "Already Entered" → Remove: takes the entry off the RfA list only. The Contact List record is never touched.
  async function removeEntry(row) {
    if (!window.confirm(`Remove ${row.person_name || "this entry"} from the RfA list? It is already in the Contact List; the contact itself is not changed.`)) return;
    setBusyId(row.id); setErr(""); setMsg(""); setUndo(null);
    try {
      const r = await fetch(`/api/rfa/${row.id}`, { method: "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setErr(d.message || "Could not remove the entry.");
      await load();
    } catch { setErr("Could not remove the entry."); }
    finally { setBusyId(null); }
  }
  async function submitIncorrect() {
    if (!reason.trim()) { setReasonErr("Please enter the reason this contact is Incorrect."); return; }
    setReasonErr("");
    if (await decide(incFor, "Incorrect", reason.trim())) { setIncFor(null); setReason(""); }
  }

  // Workflow: Announced / Convert to Contact / Pending / Convert to Announcement (POST /api/rfa/[id]/workflow).
  const [menuFor, setMenuFor] = useState(null);
  const [histFor, setHistFor] = useState(null);
  const [hist, setHist] = useState({});
  async function loadHistory(id) {
    try {
      const r = await fetch(`/api/rfa/${id}/workflow`, { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      setHist((h) => ({ ...h, [id]: r.ok ? d.history || [] : { error: d.message || "Could not load the history." } }));
    } catch { setHist((h) => ({ ...h, [id]: { error: "Could not load the history." } })); }
  }
  function toggleHistory(id) {
    if (histFor === id) { setHistFor(null); return; }
    setHistFor(id); loadHistory(id);
  }
  // Action → Remove: hides the record from the RfA list only (nothing is deleted; the contact, Announcement Pending /
  // Register and every other list are unchanged). Undo puts it straight back.
  const [undo, setUndo] = useState(null);
  async function listRemove(row, restore = false) {
    if (!restore && !window.confirm(`Remove ${row.person_name || "this record"} from the RfA list?\n\nOnly this list changes. The contact, its RfA and announcement status, Announcement Pending and every other list are not changed or deleted.`)) return;
    setMenuFor(null); setBusyId(row.id); setErr(""); setMsg(""); setUndo(null);
    try {
      const r = await fetch(`/api/rfa/${row.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: restore ? "restore_to_list" : "remove_from_list" }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setErr(d.message || "Could not remove the record from the RfA list.");
      else { setMsg(d.message || (restore ? "Back on the RfA list." : "Removed from the RfA list.")); if (!restore) setUndo(row); }
      if (histFor === row.id) setHistFor(null);
      await load();
    } catch { setErr("Could not remove the record from the RfA list."); }
    finally { setBusyId(null); }
  }
  // Re-Correct: an Incorrect record becomes Correct (same record). Its earlier reason stays in History.
  async function reCorrect(row) {
    if (!window.confirm(`Re-Correct ${row.person_name || "this record"}?\n\nIts status changes from Incorrect to Correct (it then appears under Correct and in Announcement Pending). The earlier reason is kept in History.`)) return;
    setMenuFor(null); setBusyId(row.id); setErr(""); setMsg(""); setUndo(null);
    try {
      const r = await fetch(`/api/rfa/${row.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "recorrect" }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setErr(d.message || "Could not Re-Correct the record.");
      else setMsg(`${row.person_name || `RfA #${row.id}`}: ${d.message || "Re-Corrected."}`);
      await load();
      if (histFor === row.id) loadHistory(row.id);
    } catch { setErr("Could not Re-Correct the record."); }
    finally { setBusyId(null); }
  }
  async function act(row, action) {
    setMenuFor(null); setBusyId(row.id); setErr(""); setMsg(""); setUndo(null);
    try {
      const r = await fetch(`/api/rfa/${row.id}/workflow`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setErr(d.message || "Could not update the record.");
      else setMsg(`${row.person_name || `RfA #${row.id}`}: ${d.message || "Updated."}`);
      await load();
      if (histFor === row.id) loadHistory(row.id);
    } catch { setErr("Could not update the record."); }
    finally { setBusyId(null); }
  }

  if (!data) return <div className="py-6 text-center text-gray-400">{err || <Loader2 className="animate-spin inline" size={18} />}</div>;
  const rows = data.reviews || [];
  const counts = data.counts || {};
  const tabBtn = ([t, l]) => (
    <button key={t} onClick={() => { setTab(t); setMenuFor(null); setHistFor(null); setMsg(""); }} data-testid={`rfa-tab-${t}`}
      className={`px-3 py-1 rounded-lg text-xs font-semibold border ${tab === t ? "bg-[#164FA3] text-white border-[#164FA3]" : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"}`}>
      {l} · <span data-testid={`rfa-count-${t}`}>{counts[t] ?? 0}</span>
    </button>
  );
  const sel = "h-8 rounded-lg border border-gray-200 bg-white px-2 text-xs text-gray-700 disabled:bg-gray-50 disabled:text-gray-400";
  return (
    <div className="bg-white border border-gray-200 rounded-xl overflow-hidden" data-testid="rfa-list">
      <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center gap-2">
        <ClipboardCheck size={17} className="text-violet-700" />
        <h2 className="text-sm font-bold text-gray-900">RfA Review List{zoneMode ? " · Your Zone" : ""}</h2>
        <span className="text-xs font-semibold text-violet-800 bg-violet-100 rounded-full px-2 py-0.5">{counts.Pending ?? 0} pending</span>
        {compact ? (
          <Link href="/dashboard/admin/rfa" className="ml-auto text-xs font-semibold text-[#164FA3] hover:underline">Open full list</Link>
        ) : (
          <div className="ml-auto flex flex-wrap items-center gap-1">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 mr-1">Review</span>
            {REVIEW_TABS.map(tabBtn)}
            <span className="w-px h-5 bg-gray-200 mx-1.5" />
            <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 mr-1">Announcement</span>
            {WORKFLOW_TABS.map(tabBtn)}
            {/* Download the rows of the current tab with the same filters - every field listed here, plus the full reason. */}
            {[["xlsx", "Export Excel", FileSpreadsheet], ["pdf", "Export PDF", FileText]].map(([f, l, Icon]) => (
              <a key={f} href={`/api/rfa?status=${tab}${qs ? `&${qs}` : ""}&format=${f}`} data-testid={`rfa-export-${f}`}
                onClick={(e) => { if (dateErr) e.preventDefault(); }} aria-disabled={!!dateErr}
                className={`ml-1 inline-flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-semibold border border-gray-200 text-[#164FA3] hover:bg-blue-50 ${dateErr ? "opacity-40 pointer-events-none" : ""}`}>
                <Icon size={13} /> {l}
              </a>
            ))}
          </div>
        )}
      </div>
      {!compact && (
        <div className="px-4 py-2.5 border-b border-gray-100 bg-gray-50/60 flex flex-wrap items-end gap-2" data-testid="rfa-filters">
          <label className="text-[11px] font-medium text-gray-500">Start Date
            <input type="date" value={filters.start_date} onChange={(e) => setF({ start_date: e.target.value })} max={filters.end_date || undefined} data-testid="rfa-start-date" className={`${sel} block mt-0.5`} />
          </label>
          <label className="text-[11px] font-medium text-gray-500">End Date
            <input type="date" value={filters.end_date} onChange={(e) => setF({ end_date: e.target.value })} min={filters.start_date || undefined} data-testid="rfa-end-date" className={`${sel} block mt-0.5 ${dateErr ? "border-red-300" : ""}`} />
          </label>
          <button type="button" onClick={() => setF({ start_date: "", end_date: "" })} disabled={!filters.start_date && !filters.end_date} data-testid="rfa-date-clear"
            className="h-8 px-2.5 rounded-lg border border-gray-200 bg-white text-xs font-semibold text-gray-600 hover:bg-gray-50 disabled:opacity-40">Clear</button>
          <span className="w-px h-8 bg-gray-200 mx-1" />
          <select value={filters.state_id} onChange={(e) => setF({ state_id: e.target.value, zone_id: "", district_id: "", assembly_id: "", block_id: "" })} data-testid="rfa-f-state" className={sel} aria-label="State">
            <option value="">All States</option>
            {opts.states.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
          </select>
          <select value={filters.zone_id} onChange={(e) => setF({ zone_id: e.target.value, district_id: "", assembly_id: "", block_id: "" })} data-testid="rfa-f-zone" className={sel} aria-label="Zone">
            <option value="">All Zones</option>
            {zoneOptions.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </select>
          <select value={filters.district_id} onChange={(e) => setF({ district_id: e.target.value, assembly_id: "", block_id: "" })} disabled={!filters.zone_id} data-testid="rfa-f-district" className={sel} aria-label="District">
            <option value="">{filters.zone_id ? "All Districts" : "District (select Zone)"}</option>
            {districtOpts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          <select value={filters.assembly_id} onChange={(e) => setF({ assembly_id: e.target.value, block_id: "" })} disabled={!filters.district_id} data-testid="rfa-f-assembly" className={sel} aria-label="Assembly">
            <option value="">{filters.district_id ? "All Assemblies" : "Assembly (select District)"}</option>
            {assemblyOpts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <select value={filters.block_id} onChange={(e) => setF({ block_id: e.target.value })} disabled={!filters.assembly_id} data-testid="rfa-f-block" className={sel} aria-label="Block">
            <option value="">{filters.assembly_id ? "All Blocks" : "Block (select Assembly)"}</option>
            {blockOpts.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <select value={filters.designation_id} onChange={(e) => setF({ designation_id: e.target.value })} data-testid="rfa-f-designation" className={`${sel} max-w-[220px]`} aria-label="Designation">
            <option value="">All Designations</option>
            {opts.designations.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          <input type="search" value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="Search name / phone" data-testid="rfa-search" className={`${sel} w-44`} />
          <button type="button" onClick={() => { setFilters(EMPTY_FILTERS); setQInput(""); }} disabled={!anyFilter && !qInput} data-testid="rfa-clear-filters"
            className="h-8 px-2.5 rounded-lg border border-gray-200 bg-white text-xs font-semibold text-gray-600 hover:bg-gray-50 disabled:opacity-40 inline-flex items-center gap-1"><X size={12} /> Clear Filters</button>
          <span className="ml-auto text-xs text-gray-500" data-testid="rfa-total">{rows.length}{rows.length >= 1000 ? "+" : ""} shown{anyFilter ? " (filtered)" : ""}</span>
          {dateErr && <p className="basis-full text-xs text-red-600" data-testid="rfa-date-error">{dateErr}</p>}
        </div>
      )}
      {err && <div className="px-4 py-2 text-sm text-red-700 bg-red-50" data-testid="rfa-err">{err}</div>}
      {msg && <div className="px-4 py-2 text-sm text-green-800 bg-green-50" data-testid="rfa-msg">{msg}
        {undo && <button type="button" onClick={() => listRemove(undo, true)} data-testid="rfa-list-undo" className="ml-2 font-semibold underline text-green-900 hover:text-green-700">Undo</button>}</div>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[1100px]">
          <thead className="bg-gray-50 text-left text-[11px] uppercase tracking-wide text-gray-500">
            <tr>
              <th className="px-4 py-2 font-semibold">Contact Name</th>
              <th className="px-4 py-2 font-semibold">Phone Number</th>
              <th className="px-4 py-2 font-semibold">Qualification</th>
              <th className="px-4 py-2 font-semibold">Assembly</th>
              <th className="px-4 py-2 font-semibold">District</th>
              <th className="px-4 py-2 font-semibold">Remark / Notes</th>
              <th className="px-4 py-2 font-semibold">Permanent Caller Remark</th>
              <th className="px-4 py-2 font-semibold">Vehicle</th>
              <th className="px-4 py-2 font-semibold">Submitted By</th>
              <th className="px-4 py-2 font-semibold">Status</th>
              <th className="px-4 py-2 font-semibold text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.length === 0 && <tr><td colSpan={11} className="px-4 py-8 text-center text-gray-400">{compact ? "No RfA reviews pending." : `No ${TAB_LABEL[tab] || ""} RfA records${anyFilter ? " match the filters" : ""}.`}</td></tr>}
            {rows.map((r) => {
              const wf = r.workflow_state;
              const items = !compact && wf ? (WF_ACTIONS[wf] || []).filter(([a]) => !(a === "announced" && r.already_entered)) : [];
              return (
                <Fragment key={r.id}>
                  <tr data-testid="rfa-row" data-wf-state={wf || ""}>
                    <td className="px-4 py-2.5 align-top">
                      {r.person_name
                        ? <button type="button" onClick={() => openContact(r)} data-testid="rfa-name" title="Open the Contact Edit Form"
                            className="font-medium text-[#164FA3] hover:underline text-left">{r.person_name}</button>
                        : <div className="font-medium text-gray-900" data-testid="rfa-name">{`Contact #${r.contact_id} (no longer exists)`}</div>}
                      {r.designation_name && <div className="text-xs text-gray-500">{r.designation_name}</div>}
                      {r.already_entered && <span data-testid="rfa-already-entered" title="This person is already in the Contact List with the same Name, Phone, Zone, District, Assembly and Designation"
                        className="inline-block mt-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-md border bg-sky-50 text-sky-700 border-sky-200">Already Entered</span>}
                    </td>
                    <td className="px-4 py-2.5 align-top text-gray-700 font-mono text-xs whitespace-nowrap" data-testid="rfa-phone">{r.phone_number || "—"}</td>
                    <td className="px-4 py-2.5 align-top text-gray-700" data-testid="rfa-qualification">{qualificationLabel(r.qualification, r.education_level) || "—"}</td>
                    <td className="px-4 py-2.5 align-top text-gray-700" data-testid="rfa-assembly">{r.assembly_name || "—"}</td>
                    <td className="px-4 py-2.5 align-top text-gray-700" data-testid="rfa-district">{r.district_name || "—"}</td>
                    <td className="px-4 py-2.5 align-top text-gray-700 max-w-[260px] whitespace-pre-wrap break-words" data-testid="rfa-contact-remarks">{r.contact_remarks || "—"}</td>
                    <td className="px-4 py-2.5 align-top text-gray-700 max-w-[260px] whitespace-pre-wrap break-words" data-testid="rfa-caller-remark">{r.permanent_caller_remark || r.caller_remark || "—"}</td>
                    <td className="px-4 py-2.5 align-top text-gray-700" data-testid="rfa-vehicle">{vehicleLabel(r.vehicle) || "—"}</td>
                    <td className="px-4 py-2.5 align-top"><div className="text-gray-900">{r.submitted_by_name || "—"}</div><div className="text-[11px] text-gray-400">{r.submitted_by_role === "caller" ? "Caller · " : r.submitted_by_role === "supervisor" ? "Supervisor-2 · " : ""}{fmt(r.submitted_at)}</div></td>
                    <td className="px-4 py-2.5 align-top">
                      <span className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full border ${CHIP[r.status] || ""}`}>{r.status}</span>
                      {wf && wf !== "review" && <span data-testid="rfa-wf-state" className={`ml-1 inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full border ${wf === "announced" ? "bg-blue-50 text-[#164FA3] border-blue-200" : wf === "pending" ? "bg-amber-50 text-amber-700 border-amber-200" : "bg-gray-50 text-gray-500 border-gray-200"}`}>{WF_STATE_LABEL[wf]}</span>}
                      {r.converted && <span data-testid="rfa-converted" className="ml-1 inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200">Converted to Contact</span>}
                      {r.status !== "Pending" && <div className="text-[11px] text-gray-400 mt-0.5">{r.reviewed_by_name} · {fmt(r.reviewed_at)}</div>}
                      {r.status !== "Pending" && r.review_remark && <div className={`text-xs mt-0.5 max-w-[240px] whitespace-pre-wrap break-words ${r.status === "Incorrect" ? "text-red-700" : "text-gray-600"}`} data-testid="rfa-remark">{r.status === "Incorrect" ? "Reason: " : "Remark: "}{r.review_remark}</div>}
                    </td>
                    <td className="px-4 py-2.5 align-top text-right whitespace-nowrap">
                      {r.already_entered && (
                        <button onClick={() => removeEntry(r)} disabled={busyId === r.id} data-testid="rfa-remove" title="Remove from the RfA list (the Contact List record is not changed)"
                          className="inline-flex items-center gap-1 text-xs text-gray-700 hover:bg-gray-100 border border-gray-200 px-2 py-1 rounded-lg font-medium disabled:opacity-50 mr-1">Remove</button>
                      )}
                      {r.status === "Pending" && (
                        <>
                          <button onClick={() => decide(r, "Correct")} disabled={busyId === r.id} data-testid="rfa-correct" title="Mark Correct" className="inline-flex items-center gap-1 text-xs text-emerald-700 hover:bg-emerald-50 px-2 py-1 rounded-lg font-medium disabled:opacity-50">✅ Correct</button>
                          <button onClick={() => { setIncFor(r); setReason(""); setReasonErr(""); }} disabled={busyId === r.id} data-testid="rfa-incorrect" title="Mark Incorrect (reason required)" className="inline-flex items-center gap-1 text-xs text-red-600 hover:bg-red-50 px-2 py-1 rounded-lg font-medium disabled:opacity-50">❌ Incorrect</button>
                        </>
                      )}
                      {!compact && (
                        <span className="relative inline-block ml-1">
                          <button onClick={() => setMenuFor(menuFor === r.id ? null : r.id)} disabled={busyId === r.id} data-testid={`rfa-action-${r.id}`} aria-haspopup="menu" aria-expanded={menuFor === r.id}
                            className="inline-flex items-center gap-1 text-xs text-[#164FA3] border border-blue-200 hover:bg-blue-50 px-2 py-1 rounded-lg font-semibold disabled:opacity-50">
                            {busyId === r.id ? <Loader2 size={12} className="animate-spin" /> : <MoreVertical size={12} />} Action</button>
                          {menuFor === r.id && (
                            <div role="menu" className="absolute right-0 z-20 mt-1 w-56 rounded-lg border border-gray-200 bg-white shadow-lg py-1 text-left" data-testid={`rfa-menu-${r.id}`}>
                              {items.map(([a, l, tid]) => (
                                <button key={a} role="menuitem" onClick={() => act(r, a)} data-testid={tid}
                                  className="block w-full px-3 py-1.5 text-left text-xs font-medium text-gray-800 hover:bg-blue-50">
                                  {l}{a === "convert_contact" && r.converted ? " (already converted)" : ""}</button>
                              ))}
                              {!items.length && <div className="px-3 py-1.5 text-xs text-gray-500" data-testid="rfa-act-none">
                                {r.status === "Incorrect" ? "Incorrect — use Re-Correct to make it Correct." : r.status !== "Correct" || !wf ? "Only a Correct, active RfA record can be announced." : wf === "deleted" ? "Deleted on Announcement Pending — no action." : r.already_entered ? "Already Entered — remove it instead." : "No action available."}</div>}
                              <div className="border-t border-gray-100 my-1" />
                              {r.status === "Incorrect" && (
                                <button role="menuitem" onClick={() => reCorrect(r)} data-testid="rfa-act-recorrect"
                                  title="Change this Incorrect record to Correct"
                                  className="block w-full px-3 py-1.5 text-left text-xs font-semibold text-emerald-700 hover:bg-emerald-50">Re-Correct</button>
                              )}
                              <button role="menuitem" onClick={() => listRemove(r)} data-testid="rfa-act-list-remove"
                                title="Remove from the RfA list only — nothing is deleted and no other list changes"
                                className="block w-full px-3 py-1.5 text-left text-xs font-semibold text-red-600 hover:bg-red-50">Remove from RfA list</button>
                              <button role="menuitem" onClick={() => { setMenuFor(null); toggleHistory(r.id); }} className="block w-full px-3 py-1.5 text-left text-xs text-gray-600 hover:bg-gray-50">
                                {histFor === r.id ? "Hide history" : "Show history"}</button>
                            </div>
                          )}
                          <button onClick={() => toggleHistory(r.id)} data-testid={`rfa-history-${r.id}`} title="Workflow history" aria-expanded={histFor === r.id}
                            className={`ml-1 inline-flex items-center gap-1 text-xs border px-2 py-1 rounded-lg font-medium ${histFor === r.id ? "bg-gray-100 border-gray-300 text-gray-800" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}>
                            <History size={12} /> History</button>
                        </span>
                      )}
                    </td>
                  </tr>
                  {histFor === r.id && (
                    <tr data-testid={`rfa-history-list-${r.id}`}>
                      <td colSpan={11} className="px-4 pb-3 pt-0 bg-gray-50/70">
                        {!hist[r.id] ? <Loader2 size={14} className="animate-spin text-gray-400 my-2" />
                          : hist[r.id].error ? <p className="text-xs text-red-600 py-2">{hist[r.id].error}</p>
                          : !hist[r.id].length ? <p className="text-xs text-gray-500 py-2">No workflow changes yet.</p>
                          : (
                            <ol className="py-2 space-y-1">
                              {hist[r.id].map((h) => (
                                <li key={h.id} className="text-xs text-gray-700" data-testid="rfa-history-item">
                                  <span className="font-semibold">{HIST_ACTION[h.action] || h.action}</span>
                                  <span className="text-gray-500"> · {WF_STATE_LABEL[h.from_state] || h.from_state || "—"} → {WF_STATE_LABEL[h.to_state] || h.to_state || "—"}</span>
                                  <span className="text-gray-500"> · {h.user_name || (h.user_id ? `User #${h.user_id}` : "System")} · {fmt(h.created_at)}</span>
                                  {h.note && <span className="text-gray-400"> · {h.note}</span>}
                                </li>
                              ))}
                            </ol>
                          )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {viewing && (
        <PersonDetailModal type="contact" data={viewing} onClose={() => setViewing(null)}
          canEdit canEditGeo canEditPhoto canRemovePhoto={!zoneMode} canAssign={!zoneMode} canEditStatus={role === ROLES.SUPER_ADMIN}
          contactUrl={(id) => (isSupervisor ? `/api/supervisor/contacts/${id}` : `/api/contacts/${id}`)}
          photoUrl={(id) => (isSupervisor ? `/api/supervisor/contacts/${id}/photo` : `/api/contacts/${id}/photo`)}
          designations={designations}
          onSaved={(u) => { setViewing((v) => (v ? { ...v, ...u } : v)); load(); }} />
      )}
      {incFor && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={() => setIncFor(null)}>
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-5" onClick={(e) => e.stopPropagation()} data-testid="rfa-incorrect-dialog">
            <h3 className="text-base font-bold text-gray-900 flex items-center gap-2"><AlertCircle size={18} className="text-red-600" /> Mark Incorrect</h3>
            <p className="text-sm text-gray-500 mt-1">{incFor.person_name || `Contact #${incFor.contact_id}`} — tell the supervisor what is wrong.</p>
            <label className="block text-xs font-medium text-gray-500 mt-3 mb-1">Remark / Reason <span className="text-red-500">*</span></label>
            <textarea value={reason} onChange={(e) => { setReason(e.target.value); if (reasonErr) setReasonErr(""); }} rows={3} autoFocus data-testid="rfa-reason"
              className="w-full rounded-lg border border-gray-200 text-sm px-3 py-2 focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-red-300" placeholder="e.g. Phone number is wrong" />
            {reasonErr && <p className="text-xs text-red-600 mt-1" data-testid="rfa-reason-error">{reasonErr}</p>}
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setIncFor(null)} className="h-9 px-4 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
              <button onClick={submitIncorrect} disabled={busyId === incFor.id} data-testid="rfa-incorrect-submit" className="h-9 px-4 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-700 disabled:opacity-60">Save as Incorrect</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
