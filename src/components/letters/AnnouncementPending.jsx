"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Loader2, Copy, RefreshCw, X, ClipboardList } from "lucide-react";
import { ANN_COLUMNS, writePendingClip } from "@/lib/announcementClip";

// ANNOUNCEMENT PENDING — RfA "Correct" people not yet announced in a Final letter, Zone-wise.
// Pick any rows and any columns, in any order (the click order is the copy order), then Copy and paste into a table of
// an Announcement Letter: the letter table becomes exactly those rows × columns.
export default function AnnouncementPending() {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [cols, setCols] = useState(ANN_COLUMNS.map((c) => c.key));   // chosen columns, in copy order
  const [sel, setSel] = useState([]);                                  // chosen rfa ids, in copy order
  const [heads, setHeads] = useState(true);

  const load = useCallback(async () => {
    setErr("");
    try {
      const r = await fetch("/api/announcement-pending", { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not load Announcement Pending.");
      setRows(d.rows || []);
      setSel((s) => s.filter((id) => (d.rows || []).some((x) => x.rfa_id === id)));
    } catch (e) { setErr(e.message); setRows((x) => x || []); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const zones = useMemo(() => {
    const m = new Map();
    for (const r of rows || []) {
      const k = r.zone_id ?? "none";
      if (!m.has(k)) m.set(k, { key: k, name: r.zone_name || "No Zone", rows: [] });
      m.get(k).rows.push(r);
    }
    return [...m.values()];
  }, [rows]);
  const byId = useMemo(() => new Map((rows || []).map((r) => [r.rfa_id, r])), [rows]);

  const toggleCol = (k) => setCols((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k]));
  const toggleRow = (id) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const setZone = (z, on) => setSel((s) => (on ? [...s, ...z.rows.map((r) => r.rfa_id).filter((id) => !s.includes(id))] : s.filter((id) => !z.rows.some((r) => r.rfa_id === id))));

  async function copy() {
    setMsg(""); setErr("");
    if (!sel.length) { setErr("Select at least one row."); return; }
    if (!cols.length) { setErr("Select at least one column."); return; }
    const chosen = sel.map((id) => byId.get(id)).filter(Boolean);
    const labels = cols.map((k) => ANN_COLUMNS.find((c) => c.key === k).label);
    const data = chosen.map((r) => cols.map((k) => String(r[k] ?? "")));
    const ok = await writePendingClip({ columns: labels, rows: data, refs: chosen.map((r) => ({ id: r.rfa_id, name: r.name })), heads });
    setMsg(`${ok ? "Copied" : "Ready to paste"}: ${data.length} row${data.length === 1 ? "" : "s"} × ${labels.length} column${labels.length === 1 ? "" : "s"}. In Announcement Letters, use “Paste copied rows” in the Tables section (or click a table cell and press Ctrl+V).`);
  }

  if (rows === null) return <div className="py-10 text-center text-gray-400"><Loader2 className="animate-spin inline" size={20} /></div>;
  return (
    <div className="space-y-3" data-testid="ann-pending">
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <ClipboardList size={18} className="text-[#164FA3]" />
          <h2 className="text-base font-bold text-gray-900">Announcement Pending</h2>
          <span className="text-xs font-semibold text-[#164FA3] bg-blue-50 rounded-full px-2 py-0.5" data-testid="ann-pending-count">{rows.length} pending</span>
          <span className="text-xs text-gray-500">RfA status Correct · removed only when a letter with them is marked Final</span>
          <button type="button" onClick={load} className="ml-auto h-8 px-3 rounded-lg border border-gray-200 text-xs font-semibold text-gray-700 inline-flex items-center gap-1.5 hover:bg-gray-50"><RefreshCw size={13} /> Refresh</button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5" data-testid="ann-pending-cols">
          <span className="text-xs font-semibold text-gray-600 mr-1">Columns to copy (click order = column order):</span>
          {ANN_COLUMNS.map((c) => {
            const i = cols.indexOf(c.key);
            return (
              <button key={c.key} type="button" onClick={() => toggleCol(c.key)} data-testid={`ann-col-${c.key}`}
                className={`h-8 px-2.5 rounded-lg text-xs font-semibold border inline-flex items-center gap-1.5 ${i >= 0 ? "bg-[#164FA3] border-[#164FA3] text-white" : "bg-white border-gray-200 text-gray-600 hover:bg-gray-50"}`}>
                {i >= 0 && <span className="w-4 h-4 rounded-full bg-white text-[#164FA3] text-[10px] leading-4 text-center">{i + 1}</span>}{c.label}
              </button>
            );
          })}
          <button type="button" onClick={() => setCols([])} className="text-xs text-gray-500 hover:text-gray-800 ml-1">None</button>
          <button type="button" onClick={() => setCols(ANN_COLUMNS.map((c) => c.key))} className="text-xs text-gray-500 hover:text-gray-800">All</button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={copy} disabled={!sel.length || !cols.length} data-testid="ann-copy"
            className="h-9 px-4 rounded-lg bg-[#164FA3] text-white text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"><Copy size={15} /> Copy {sel.length} row{sel.length === 1 ? "" : "s"} × {cols.length} col{cols.length === 1 ? "" : "s"}</button>
          {sel.length > 0 && <button type="button" onClick={() => setSel([])} className="h-9 px-3 rounded-lg border border-gray-200 text-xs font-semibold text-gray-600 inline-flex items-center gap-1"><X size={13} /> Clear selection</button>}
          <label className="text-xs text-gray-600 inline-flex items-center gap-1.5"><input type="checkbox" checked={heads} onChange={(e) => setHeads(e.target.checked)} className="accent-[#164FA3]" /> Include column headings</label>
          <Link href="/dashboard/admin/announcement" className="ml-auto text-xs font-semibold text-[#164FA3] hover:underline">Open Announcement Letters →</Link>
        </div>
        {msg && <div className="text-sm text-green-800 bg-green-50 border border-green-200 rounded-lg px-3 py-2" data-testid="ann-copy-msg">{msg}</div>}
        {err && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{err}</div>}
      </div>

      {!rows.length && <div className="bg-white rounded-2xl border border-gray-100 p-8 text-center text-sm text-gray-500">No pending announcements — every RfA “Correct” contact is already in a Final letter.</div>}
      {zones.map((z) => {
        const all = z.rows.every((r) => sel.includes(r.rfa_id));
        return (
          <div key={z.key} className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden" data-testid="ann-zone">
            <div className="px-4 py-2.5 border-b border-gray-100 flex items-center gap-2 bg-gray-50">
              <input type="checkbox" checked={all} onChange={(e) => setZone(z, e.target.checked)} className="accent-[#164FA3]" aria-label={`Select all in ${z.name}`} data-testid="ann-zone-all" />
              <span className="text-sm font-bold text-gray-900">Zone: {z.name}</span>
              <span className="text-xs text-gray-500">{z.rows.length}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="text-left text-xs text-gray-500">
                  <tr>
                    <th className="px-3 py-2 w-14">#</th>
                    {ANN_COLUMNS.map((c) => <th key={c.key} className="px-3 py-2 font-semibold whitespace-nowrap">{c.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {z.rows.map((r) => {
                    const i = sel.indexOf(r.rfa_id);
                    return (
                      <tr key={r.rfa_id} onClick={() => toggleRow(r.rfa_id)} data-testid="ann-row"
                        className={`border-t border-gray-100 cursor-pointer ${i >= 0 ? "bg-blue-50/70" : "hover:bg-gray-50"}`}>
                        <td className="px-3 py-2">
                          <span className="inline-flex items-center gap-1.5">
                            <input type="checkbox" checked={i >= 0} readOnly className="accent-[#164FA3] pointer-events-none" />
                            {i >= 0 && <span className="text-[10px] font-bold text-[#164FA3]">{i + 1}</span>}
                          </span>
                        </td>
                        {ANN_COLUMNS.map((c) => <td key={c.key} className={`px-3 py-2 ${c.key === "name" ? "font-semibold text-gray-900" : "text-gray-700"}`}>{r[c.key] || "—"}</td>)}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
    </div>
  );
}
