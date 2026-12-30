"use client";

import { AddressLines } from "@/components/AddressFields";
import { useEffect, useRef, useState } from "react";
import { Search, Loader2, HeartCrack, RotateCcw } from "lucide-react";
import Avatar from "@/components/Avatar";
import CollapsibleSection from "@/components/CollapsibleSection";
import { isCaller, isOversight } from "@/lib/permissions";

const PAGE_SIZE = 50;
const fmt = (d) => (d ? new Date(d).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");

// The selectable "Not Interested" reasons. Both the dropdown and the reason-badge
// text derive from this one list, so adding a future reason here surfaces it in
// the filter automatically (the API keys its HAVING on the same values).
const REASON_OPTIONS = [
  { value: "switched_off", label: "Switched Off (More than 5 Times)" },
  { value: "negative", label: "Negative Sentiment" },
  { value: "opponent", label: "Opponent" },
  { value: "not_supporter", label: "Not a Supporter" },
  { value: "rude", label: "Rudely Behaved" },
];

// The reason(s) a contact qualifies, built from the flags the API returns.
function reasonText(r) {
  const parts = [];
  if (Number(r.switched_off_count) > 5) parts.push(`Switched Off (${r.switched_off_count} Times)`);
  if (Number(r.has_negative)) parts.push("Negative Sentiment");
  if (Number(r.has_opponent)) parts.push("Opponent");
  if (Number(r.has_not_supporter)) parts.push("Not a Supporter");
  if (Number(r.has_rude)) parts.push("Rudely Behaved");
  return parts.join(", ") || "—";
}
function statusLabel(c) {
  if (c.is_completed) return "Done";
  return c.assigned_to_user_id ? "Assigned" : "Pool";
}

// The "Not Interested" tab body — same filters / table / pagination shape as the
// rest of the Contacts area, backed by /api/not-interested (which role-scopes
// the data). `onCount` bubbles the total up so the tab header can show it.
export default function NotInterestedView({ session, onCount }) {
  const canSeeCallers = !isCaller(session);
  // Restore is an authorized action (oversight roles) — matches the backend gate.
  const canRestore = isOversight(session);
  const [restoringId, setRestoringId] = useState(null);
  const [notice, setNotice] = useState(null); // { kind: "ok" | "warn", text }
  const inFlight = useRef(new Set()); // contact ids with a restore request in progress
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [zoneId, setZoneId] = useState("");
  const [districtId, setDistrictId] = useState("");
  const [assemblyId, setAssemblyId] = useState("");
  const [designationId, setDesignationId] = useState("");
  const [caller, setCaller] = useState("");
  const [reason, setReason] = useState("");
  const [statusF, setStatusF] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [zones, setZones] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [assemblies, setAssemblies] = useState([]);
  const [designations, setDesignations] = useState([]);
  const [callers, setCallers] = useState([]);

  useEffect(() => {
    fetch("/api/locations?type=zone").then((r) => r.json()).then((d) => setZones(d.locations || [])).catch(() => {});
    fetch("/api/designations").then((r) => r.json()).then((d) => setDesignations(d.designations || [])).catch(() => {});
    if (canSeeCallers) {
      fetch("/api/users").then((r) => (r.ok ? r.json() : { users: [] }))
        .then((d) => setCallers((d.users || []).filter((u) => ["caller", "user", "agent"].includes(u.role)))).catch(() => {});
    }
  }, [canSeeCallers]);
  // Zone → District → Assembly: each list shows only the locations under the one picked above it; a parent change
  // resets the levels below.
  useEffect(() => {
    let alive = true;
    const url = zoneId ? `/api/locations?type=district&zone_id=${zoneId}` : "/api/locations?type=district";
    fetch(url).then((r) => r.json()).then((d) => { if (alive) setDistricts((d.locations || []).filter((l) => l.type === "district")); }).catch(() => {});
    setDistrictId(""); setAssemblyId("");
    return () => { alive = false; };
  }, [zoneId]);
  useEffect(() => {
    let alive = true;
    const url = districtId ? `/api/locations?type=assembly&parent_id=${districtId}` : zoneId ? `/api/locations?assemblies_of_zone=${zoneId}` : "/api/locations?type=assembly";
    fetch(url).then((r) => r.json()).then((d) => { if (alive) setAssemblies((d.locations || []).filter((l) => l.type === "assembly")); }).catch(() => {});
    setAssemblyId("");
    return () => { alive = false; };
  }, [zoneId, districtId]);

  const qs = (pageNum) => {
    const p = new URLSearchParams();
    if (search) p.set("search", search);
    if (zoneId) p.set("zone_id", zoneId);
    if (districtId) p.set("district_id", districtId);
    if (assemblyId) p.set("assembly_id", assemblyId);
    if (designationId) p.set("designation_id", designationId);
    if (caller) p.set("caller", caller);
    if (reason) p.set("reason", reason);
    if (statusF) p.set("status", statusF);
    if (from) p.set("date_from", from);
    if (to) p.set("date_to", to);
    p.set("page", String(pageNum));
    p.set("page_size", String(PAGE_SIZE));
    return p;
  };

  async function load(pageNum) {
    setLoading(true);
    const r = await fetch(`/api/not-interested?${qs(pageNum)}`, { cache: "no-store" });
    if (r.ok) {
      const d = await r.json();
      setRows(d.rows || []);
      setTotal(d.total || 0);
      onCount?.(d.total || 0);
    }
    setLoading(false);
  }

  // Explicitly restore a contact out of Not Interested. Confirms first; the backend
  // performs a true MOVE of the same contact row (flag cleared, restore watermark
  // stamped so derived reasons stop matching) and reports where it now lives. The
  // row is removed immediately and the list re-fetched, so nothing stale remains.
  // Double clicks / repeated requests are swallowed client-side (one in-flight
  // request per contact) AND are harmless server-side (idempotent).
  async function restore(c) {
    if (inFlight.current.has(c.id)) return;
    if (!window.confirm(`Restore ${c.person_name || "this contact"} from Not Interested? They will become active and assignable again.`)) return;
    inFlight.current.add(c.id);
    setRestoringId(c.id);
    setNotice(null);
    try {
      const r = await fetch(`/api/not-interested/${c.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "restore" }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setNotice({ kind: "warn", text: d.message || "Could not restore this contact." }); return; }
      setRows((prev) => prev.filter((x) => x.id !== c.id));
      // Keep the tab badge in step with the optimistic removal. Computed here (not
      // inside a state updater) so the parent's setState never runs during render.
      const remaining = Math.max(0, total - 1);
      setTotal(remaining);
      onCount?.(remaining);
      const dest = d.destination?.label || "Main Contacts";
      setNotice({
        kind: "ok",
        text: d.moved
          ? `${c.person_name || "Contact"} moved to ${dest}.`
          : `${c.person_name || "Contact"} was already out of this list (now in ${dest}). List refreshed.`,
      });
      await load(page);
    } finally {
      inFlight.current.delete(c.id);
      setRestoringId(null);
    }
  }

  // Reload when filters change (debounced for typing); reset to page 1.
  useEffect(() => {
    const t = setTimeout(() => { setPage(1); load(1); }, search ? 300 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, zoneId, districtId, assemblyId, designationId, caller, reason, statusF, from, to]);
  useEffect(() => { load(page); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [page]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const sel = "h-9 px-3 rounded-lg border border-gray-200 text-sm bg-white";
  const HEADERS = ["Name", "Phone", "Designation", "Zone", "District", "Assembly", "Address", "Status", "Assigned Caller", "Last Call Date", "Total Calls", "Reason", ...(canRestore ? ["Actions"] : [])];

  return (
    <div className="space-y-4">
      <CollapsibleSection title="Search & Filters">
        <div className="flex items-center gap-3 flex-wrap">
          <Search size={18} className="text-gray-400 ml-2" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or mobile" className="flex-1 min-w-[160px] outline-none text-sm py-2" />
          <select value={zoneId} onChange={(e) => setZoneId(e.target.value)} className={sel}><option value="">All zones</option>{zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}</select>
          <select value={districtId} onChange={(e) => setDistrictId(e.target.value)} className={sel}><option value="">All districts</option>{districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
          <select value={assemblyId} onChange={(e) => setAssemblyId(e.target.value)} className={sel}><option value="">All assemblies</option>{assemblies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          <select value={designationId} onChange={(e) => setDesignationId(e.target.value)} className={sel}><option value="">All designations</option>{designations.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
          {canSeeCallers && (
            <select value={caller} onChange={(e) => setCaller(e.target.value)} className={sel}><option value="">All callers</option>{callers.map((u) => <option key={u.id} value={u.id}>{u.username}</option>)}</select>
          )}
          <select value={reason} onChange={(e) => setReason(e.target.value)} title="Reason" className={sel}>
            <option value="">All Reasons</option>
            {REASON_OPTIONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
          <select value={statusF} onChange={(e) => setStatusF(e.target.value)} className={sel}><option value="">Any status</option><option value="assigned">Assigned</option><option value="unassigned">Pool (unassigned)</option><option value="done">Done</option><option value="pending">Pending</option></select>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} title="Last call from" className={sel} />
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} title="Last call to" className={sel} />
        </div>
      </CollapsibleSection>

      {notice && (
        <div className={`rounded-xl px-4 py-3 text-sm border ${notice.kind === "ok" ? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-red-50 border-red-200 text-red-800"}`}>
          {notice.text}
        </div>
      )}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-gray-400"><Loader2 className="inline animate-spin" /></div>
        ) : rows.length === 0 ? (
          <div className="p-12 text-center text-gray-400"><HeartCrack size={36} className="mx-auto text-gray-300 mb-3" />No “Not Interested” contacts match.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm whitespace-nowrap">
              <thead className="bg-gray-50 text-left">
                <tr>{HEADERS.map((h) => <th key={h} className="px-3 py-3 font-semibold text-gray-600">{h}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id} className="border-t border-gray-100 hover:bg-rose-50/30 align-top">
                    <td className="px-3 py-3 font-medium text-gray-900">
                      <div className="flex items-center gap-2">
                        <Avatar name={c.person_name} src={c.photo_url} size={28} className="bg-rose-50 border border-rose-100" textClassName="text-rose-600 text-[10px]" />
                        {c.person_name}
                      </div>
                    </td>
                    <td className="px-3 py-3 font-mono text-xs text-gray-700">{c.phone_number}</td>
                    <td className="px-3 py-3 text-xs text-gray-600">{c.designation_name || "—"}</td>
                    <td className="px-3 py-3 text-xs text-gray-600">{c.zone_name || "—"}</td>
                    <td className="px-3 py-3 text-xs text-gray-600">{c.district_name || "—"}</td>
                    <td className="px-3 py-3 text-xs text-gray-600">{c.assembly_name || "—"}</td>
                    <td className="px-3 py-3 text-xs text-gray-600 max-w-[200px]"><AddressLines c={c} clamp /></td>
                    <td className="px-3 py-3 text-xs text-gray-700">{statusLabel(c)}</td>
                    <td className="px-3 py-3 text-xs text-gray-700">{c.assigned_caller_name || <span className="text-gray-300">Pool</span>}</td>
                    <td className="px-3 py-3 text-xs text-gray-600">{fmt(c.last_call_date)}</td>
                    <td className="px-3 py-3 text-center font-bold text-gray-700">{c.total_calls}</td>
                    <td className="px-3 py-3 text-xs">
                      <span className="inline-block text-[11px] font-semibold px-2 py-1 rounded-full bg-rose-50 text-rose-700 border border-rose-100">{reasonText(c)}</span>
                    </td>
                    {canRestore && (
                      <td className="px-3 py-3">
                        <button
                          onClick={() => restore(c)}
                          disabled={restoringId !== null}
                          title="Restore to Main Contacts"
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#164FA3] hover:bg-blue-50 px-2.5 py-1.5 rounded-lg disabled:opacity-50"
                        >
                          {restoringId === c.id ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />} Restore
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {total > PAGE_SIZE && (
        <div className="flex items-center justify-between text-sm text-gray-500">
          <span>Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total.toLocaleString()}</span>
          <div className="flex items-center gap-2">
            <button disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))} className="px-3 py-1.5 rounded-lg border border-gray-200 disabled:opacity-40 hover:bg-gray-50">Prev</button>
            <span className="tabular-nums">Page {page} / {totalPages}</span>
            <button disabled={page >= totalPages || loading} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} className="px-3 py-1.5 rounded-lg border border-gray-200 disabled:opacity-40 hover:bg-gray-50">Next</button>
          </div>
        </div>
      )}
    </div>
  );
}
