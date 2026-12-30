"use client";

import { AddressLines } from "@/components/AddressFields";
import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Loader2, Search, MapPin } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { isSuperAdmin } from "@/lib/permissions";

// Super Admin — contacts with a BLANK Zone. Callers can never call these (they are left out of every calling list);
// assigning a Zone here makes them available to that Zone's callers.
export default function NoZoneContactsPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const ok = status === "authenticated" && isSuperAdmin(session);
  useEffect(() => {
    if (status === "unauthenticated") router.push("/login");
    else if (status === "authenticated" && !isSuperAdmin(session)) router.push("/dashboard");
  }, [status, session, router]);

  const [rows, setRows] = useState(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [qInput, setQInput] = useState("");
  const [q, setQ] = useState("");
  const [zones, setZones] = useState([]);
  const [zoneId, setZoneId] = useState("");
  const [sel, setSel] = useState([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const pageSize = 50;

  useEffect(() => { const t = setTimeout(() => { setQ(qInput.trim()); setPage(1); }, 400); return () => clearTimeout(t); }, [qInput]);
  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/contacts/no-zone?page=${page}&page_size=${pageSize}&q=${encodeURIComponent(q)}`, { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.message);
      setRows(d.contacts); setTotal(d.total);
    } catch (e) { setRows([]); setNotice({ err: true, text: e.message || "Could not load the list." }); }
  }, [page, q]);
  useEffect(() => { if (ok) load(); }, [ok, load]);
  useEffect(() => {
    if (!ok) return;
    fetch("/api/locations?type=zone").then((r) => (r.ok ? r.json() : { locations: [] })).then((d) => setZones(d.locations || [])).catch(() => {});
  }, [ok]);

  async function assign() {
    if (!zoneId || !sel.length || busy) return;
    setBusy(true); setNotice(null);
    try {
      const r = await fetch("/api/contacts/no-zone", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contact_ids: sel, zone_id: Number(zoneId) }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setNotice({ err: true, text: d.message || "Could not assign the Zone." });
      else {
        setNotice({ err: false, text: `Zone ${d.zone?.name || ""} assigned to ${d.updated} contact${d.updated === 1 ? "" : "s"} — now available to that Zone's callers.${d.skipped ? ` ${d.skipped} already had a Zone (unchanged).` : ""}` });
        setSel([]);
        await load();
      }
    } catch { setNotice({ err: true, text: "Could not assign the Zone." }); }
    finally { setBusy(false); }
  }

  if (!ok) return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const allOnPage = rows?.length > 0 && rows.every((c) => sel.includes(c.id));
  return (
    <div className="space-y-4">
      <PageHeader icon={MapPin} title="No Zone Contacts" description="Contacts with a blank Zone cannot be called. Assign a Zone to make them available to that Zone's callers." />
      {notice && <div className={`rounded-xl px-4 py-2 text-sm border ${notice.err ? "bg-red-50 text-red-700 border-red-200" : "bg-emerald-50 text-emerald-700 border-emerald-200"}`} data-testid="nz-notice">{notice.text}</div>}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 flex flex-wrap items-center gap-3">
        <label className="relative w-64">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="Search name or mobile…" className="w-full h-10 pl-9 pr-3 rounded-lg border border-gray-200 text-sm" data-testid="nz-search" />
        </label>
        <span className="text-sm text-gray-600" data-testid="nz-total">{total.toLocaleString("en-IN")} contact{total === 1 ? "" : "s"} without a Zone</span>
        <div className="ml-auto flex items-center gap-2">
          <select value={zoneId} onChange={(e) => setZoneId(e.target.value)} className="h-10 rounded-lg border border-gray-200 text-sm px-2 bg-white" data-testid="nz-zone">
            <option value="">Select Zone…</option>
            {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </select>
          <button onClick={assign} disabled={!zoneId || !sel.length || busy} data-testid="nz-assign"
            className="h-10 px-4 rounded-lg bg-[#164FA3] text-white text-sm font-semibold disabled:opacity-50">
            {busy ? <Loader2 size={14} className="inline animate-spin" /> : null} Assign Zone{sel.length ? ` (${sel.length})` : ""}
          </button>
        </div>
      </div>
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
            <tr>
              <th className="px-3 py-2 w-8"><input type="checkbox" checked={allOnPage} onChange={(e) => setSel(e.target.checked ? [...new Set([...sel, ...rows.map((c) => c.id)])] : sel.filter((id) => !rows.some((c) => c.id === id)))} aria-label="Select page" /></th>
              <th className="px-3 py-2">Name</th><th className="px-3 py-2">Mobile</th><th className="px-3 py-2">Designation</th><th className="px-3 py-2">Address</th><th className="px-3 py-2">Assigned To</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows === null && <tr><td colSpan={6} className="py-10 text-center"><Loader2 className="inline animate-spin text-[#164FA3]" /></td></tr>}
            {rows?.length === 0 && <tr><td colSpan={6} className="py-10 text-center text-gray-400">Every contact has a Zone.</td></tr>}
            {rows?.map((c) => (
              <tr key={c.id} data-testid="nz-row" data-id={c.id}>
                <td className="px-3 py-2"><input type="checkbox" checked={sel.includes(c.id)} onChange={(e) => setSel(e.target.checked ? [...sel, c.id] : sel.filter((x) => x !== c.id))} aria-label={`Select ${c.person_name}`} /></td>
                <td className="px-3 py-2 font-medium text-gray-900">{c.person_name}</td>
                <td className="px-3 py-2 font-mono text-xs">{c.phone_number}</td>
                <td className="px-3 py-2 text-gray-600">{c.designation_name || "—"}</td>
                <td className="px-3 py-2 text-gray-600 text-xs max-w-[220px]"><AddressLines c={c} clamp /></td>
                <td className="px-3 py-2 text-gray-600">{c.assigned_to_username || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {pages > 1 && (
          <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-gray-100 text-sm">
            <button disabled={page <= 1} onClick={() => setPage(page - 1)} className="px-3 py-1 rounded border disabled:opacity-40">Prev</button>
            <span>Page {page} / {pages}</span>
            <button disabled={page >= pages} onClick={() => setPage(page + 1)} className="px-3 py-1 rounded border disabled:opacity-40">Next</button>
          </div>
        )}
      </div>
    </div>
  );
}
