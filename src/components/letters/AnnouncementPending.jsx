"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Loader2, Copy, RefreshCw, FileSpreadsheet, X, ClipboardList, ArrowUpDown, ArrowUp, ArrowDown, Plus, Trash2, BadgeCheck, Clock } from "lucide-react";
import { ANN_COLUMNS, writePendingClip } from "@/lib/announcementClip";

// ANNOUNCEMENT PENDING — RfA "Correct" people and their announcement state, Zone-wise.
//   • View Pending / Announced / All.
//   • Custom Sort (like Excel): several sort levels, each Ascending / Descending, in any priority order (applied inside each Zone).
//   • Pick any rows and any columns, in any order (the click order is the copy order), then Copy and paste into an
//     Announcement Letter table: the letter table becomes exactly those rows × columns (converted to Hindi there).
//   • Announced / Pending set the selected rows' state (and the contact's Announcement Status); Delete removes them from
//     this page after a confirmation.
const VIEWS = [
  { key: "pending", label: "Pending" },
  { key: "announced", label: "Announced" },
  { key: "all", label: "All" },
];
const SORT_KEY = "aap_ann_sort";
const fmtDate = (v) => {
  if (!v) return "";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v).slice(0, 10) : d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
};
const cmpText = (a, b) => String(a ?? "").localeCompare(String(b ?? ""), undefined, { numeric: true, sensitivity: "base" });

// Sort rows by the levels in priority order. Blank values always go last (in either direction), like Excel.
export function sortRows(rows, levels) {
  const lv = (levels || []).filter((l) => l && l.key);
  if (!lv.length) return rows;
  return [...rows].sort((a, b) => {
    for (const { key, dir } of lv) {
      const x = a[key], y = b[key];
      const ex = x == null || String(x).trim() === "", ey = y == null || String(y).trim() === "";
      if (ex !== ey) return ex ? 1 : -1;
      if (ex && ey) continue;
      const c = key === "announced_on" ? (new Date(x) - new Date(y)) : cmpText(x, y);
      if (c) return dir === "desc" ? -c : c;
    }
    return 0;
  });
}

function SortDialog({ fields, levels, onApply, onClose }) {
  const [rows, setRows] = useState(levels.length ? levels.map((l) => ({ ...l })) : [{ key: fields[0].key, dir: "asc" }]);
  const used = new Set(rows.map((r) => r.key));
  const set = (i, patch) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i, d) => setRows((r) => { const n = [...r]; const j = i + d; if (j < 0 || j >= n.length) return r; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const add = () => { const f = fields.find((x) => !used.has(x.key)); if (f) setRows((r) => [...r, { key: f.key, dir: "asc" }]); };
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-5 space-y-3" onClick={(e) => e.stopPropagation()} data-testid="ann-sort-dialog">
        <div className="flex items-center gap-2">
          <ArrowUpDown size={18} className="text-[#164FA3]" />
          <h3 className="text-base font-bold text-gray-900">Custom Sort</h3>
          <button type="button" onClick={onClose} className="ml-auto text-gray-400 hover:text-gray-700" aria-label="Close"><X size={18} /></button>
        </div>
        <p className="text-xs text-gray-500">Rows are sorted by the first level, then the next level breaks ties, and so on (inside each Zone). Use the arrows to change the priority.</p>
        <div className="space-y-2">
          {rows.map((r, i) => (
            <div key={i} className="flex items-center gap-2" data-testid="ann-sort-level">
              <span className="w-16 text-xs font-semibold text-gray-500">{i === 0 ? "Sort by" : "Then by"}</span>
              <select value={r.key} onChange={(e) => set(i, { key: e.target.value })} className="flex-1 h-9 rounded-lg border border-gray-200 px-2 text-sm" data-testid={`ann-sort-key-${i}`}>
                {fields.map((f) => <option key={f.key} value={f.key} disabled={f.key !== r.key && used.has(f.key)}>{f.label}</option>)}
              </select>
              <select value={r.dir} onChange={(e) => set(i, { dir: e.target.value })} className="w-32 h-9 rounded-lg border border-gray-200 px-2 text-sm" data-testid={`ann-sort-dir-${i}`}>
                <option value="asc">A → Z (Ascending)</option>
                <option value="desc">Z → A (Descending)</option>
              </select>
              <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="h-9 w-8 rounded-lg border border-gray-200 inline-flex items-center justify-center disabled:opacity-30" aria-label="Move up" data-testid={`ann-sort-up-${i}`}><ArrowUp size={14} /></button>
              <button type="button" onClick={() => move(i, 1)} disabled={i === rows.length - 1} className="h-9 w-8 rounded-lg border border-gray-200 inline-flex items-center justify-center disabled:opacity-30" aria-label="Move down" data-testid={`ann-sort-down-${i}`}><ArrowDown size={14} /></button>
              <button type="button" onClick={() => setRows((x) => x.filter((_, j) => j !== i))} className="h-9 w-8 rounded-lg border border-red-200 text-red-600 inline-flex items-center justify-center" aria-label="Delete level" data-testid={`ann-sort-del-${i}`}><X size={14} /></button>
            </div>
          ))}
          {!rows.length && <p className="text-sm text-gray-500">No sort levels — the default order (Name) is used.</p>}
        </div>
        <div className="flex items-center gap-2 pt-1">
          <button type="button" onClick={add} disabled={used.size >= fields.length} className="h-9 px-3 rounded-lg border border-gray-200 text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-40" data-testid="ann-sort-add"><Plus size={14} /> Add level</button>
          <button type="button" onClick={() => setRows([])} className="h-9 px-3 rounded-lg text-sm text-gray-500 hover:text-gray-800">Clear all</button>
          <button type="button" onClick={onClose} className="ml-auto h-9 px-3 rounded-lg border border-gray-200 text-sm">Cancel</button>
          <button type="button" onClick={() => onApply(rows)} className="h-9 px-4 rounded-lg bg-[#164FA3] text-white text-sm font-semibold" data-testid="ann-sort-apply">OK</button>
        </div>
      </div>
    </div>
  );
}

function ConfirmDelete({ count, busy, onYes, onNo }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onNo}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-5 space-y-3" onClick={(e) => e.stopPropagation()} data-testid="ann-delete-confirm">
        <div className="flex items-center gap-2"><Trash2 size={18} className="text-red-600" /><h3 className="text-base font-bold text-gray-900">Delete announcements?</h3></div>
        <p className="text-sm text-gray-600">Delete {count} selected announcement{count === 1 ? "" : "s"} from Announcement Pending? They will no longer be listed here. The contacts themselves are not changed.</p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onNo} className="h-9 px-3 rounded-lg border border-gray-200 text-sm" data-testid="ann-delete-cancel">Cancel</button>
          <button type="button" onClick={onYes} disabled={busy} className="h-9 px-4 rounded-lg bg-red-600 text-white text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50" data-testid="ann-delete-yes">
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />} Delete</button>
        </div>
      </div>
    </div>
  );
}

export default function AnnouncementPending() {
  const [view, setView] = useState("pending");
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [cols, setCols] = useState(ANN_COLUMNS.map((c) => c.key));   // chosen columns, in copy order
  const [sel, setSel] = useState([]);                                  // chosen rfa ids, in copy order
  const [heads, setHeads] = useState(true);
  const [levels, setLevels] = useState([]);
  const [sortOpen, setSortOpen] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [busy, setBusy] = useState("");

  useEffect(() => { try { const l = JSON.parse(localStorage.getItem(SORT_KEY) || "[]"); if (Array.isArray(l)) setLevels(l.filter((x) => x && x.key)); } catch { /* none */ } }, []);
  const applySort = (l) => { setLevels(l); setSortOpen(false); try { localStorage.setItem(SORT_KEY, JSON.stringify(l)); } catch { /* storage off */ } };

  const load = useCallback(async (v = view) => {
    setErr("");
    try {
      const r = await fetch(`/api/announcement-pending?view=${v}`, { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not load Announcement Pending.");
      setRows(d.rows || []);
      setSel((s) => s.filter((id) => (d.rows || []).some((x) => x.rfa_id === id)));
    } catch (e) { setErr(e.message); setRows((x) => x || []); }
  }, [view]);
  useEffect(() => { load(view); }, [view, load]);

  const showState = view !== "pending";
  const sortFields = useMemo(() => [...ANN_COLUMNS, ...(showState ? [{ key: "announced_on", label: "Announced On" }, { key: "state", label: "Status" }] : [])], [showState]);
  const activeLevels = levels.filter((l) => sortFields.some((f) => f.key === l.key));

  const zones = useMemo(() => {
    const m = new Map();
    for (const r of rows || []) {
      const k = r.zone_id ?? "none";
      if (!m.has(k)) m.set(k, { key: k, name: r.zone_name || "No Zone", rows: [] });
      m.get(k).rows.push(r);
    }
    return [...m.values()].map((z) => ({ ...z, rows: sortRows(z.rows, activeLevels) }));
  }, [rows, activeLevels]);
  const byId = useMemo(() => new Map((rows || []).map((r) => [r.rfa_id, r])), [rows]);

  const toggleCol = (k) => setCols((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k]));
  const toggleRow = (id) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const setZone = (z, on) => setSel((s) => (on ? [...s, ...z.rows.map((r) => r.rfa_id).filter((id) => !s.includes(id))] : s.filter((id) => !z.rows.some((r) => r.rfa_id === id))));
  const chosen = sel.map((id) => byId.get(id)).filter(Boolean);
  const nPending = chosen.filter((r) => r.state !== "announced").length;
  const nAnnounced = chosen.filter((r) => r.state === "announced").length;

  async function copy() {
    setMsg(""); setErr("");
    if (!sel.length) { setErr("Select at least one row."); return; }
    if (!cols.length) { setErr("Select at least one column."); return; }
    // Copy in the order shown on screen (the sort), not the click order, when a sort is active.
    const ordered = activeLevels.length ? zones.flatMap((z) => z.rows).filter((r) => sel.includes(r.rfa_id)) : chosen;
    const labels = cols.map((k) => ANN_COLUMNS.find((c) => c.key === k).label);
    const data = ordered.map((r) => cols.map((k) => String(r[k] ?? "")));
    const ok = await writePendingClip({ columns: labels, rows: data, refs: ordered.map((r) => ({ id: r.rfa_id, name: r.name })), heads });
    setMsg(`${ok ? "Copied" : "Ready to paste"}: ${data.length} row${data.length === 1 ? "" : "s"} × ${labels.length} column${labels.length === 1 ? "" : "s"}. In Announcement Letters, click “Paste” (or click a table cell and press Ctrl+V) — it is converted to Hindi.`);
  }

  // Excel export: the selected rows (else every row of this view), in the order shown on screen, with the chosen columns.
  const [exporting, setExporting] = useState(false);
  async function exportXlsx() {
    setMsg(""); setErr(""); setExporting(true);
    try {
      const shown = zones.flatMap((z) => z.rows);
      const ids = (sel.length ? shown.filter((r) => sel.includes(r.rfa_id)) : shown).map((r) => r.rfa_id);
      if (!ids.length) throw new Error("Nothing to export.");
      const qs = new URLSearchParams({ view, format: "xlsx", ids: ids.join(","), cols: (cols.length ? cols : ANN_COLUMNS.map((c) => c.key)).join(",") });
      const r = await fetch(`/api/announcement-pending?${qs}`, { cache: "no-store" });
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.message || "Export failed."); }
      const blob = await r.blob();
      const m = (r.headers.get("content-disposition") || "").match(/filename="?([^"]+)"?/i);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = m ? m[1] : "Announcement_Pending.xlsx";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      setMsg(`Excel exported: ${ids.length} row${ids.length === 1 ? "" : "s"}${sel.length ? " (selected)" : ""}.`);
    } catch (e) { setErr(e.message); } finally { setExporting(false); }
  }

  async function act(action, ids) {
    setMsg(""); setErr(""); setBusy(action);
    try {
      const r = await fetch("/api/announcement-pending", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ids }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not update.");
      setMsg(d.message || "Updated.");
      setSel([]); setConfirmDel(false);
      await load(view);
    } catch (e) { setErr(e.message); } finally { setBusy(""); }
  }

  if (rows === null) return <div className="py-10 text-center text-gray-400"><Loader2 className="animate-spin inline" size={20} /></div>;
  const viewLabel = VIEWS.find((v) => v.key === view)?.label;
  return (
    <div className="space-y-3" data-testid="ann-pending">
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <ClipboardList size={18} className="text-[#164FA3]" />
          <h2 className="text-base font-bold text-gray-900">Announcement Pending</h2>
          <span className="text-xs font-semibold text-[#164FA3] bg-blue-50 rounded-full px-2 py-0.5" data-testid="ann-pending-count">{rows.length} {view === "all" ? "total" : viewLabel.toLowerCase()}</span>
          <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden ml-1" data-testid="ann-view">
            {VIEWS.map((v) => (
              <button key={v.key} type="button" onClick={() => { setSel([]); setView(v.key); }} data-testid={`ann-view-${v.key}`}
                className={`h-8 px-3 text-xs font-semibold ${view === v.key ? "bg-[#164FA3] text-white" : "bg-white text-gray-600 hover:bg-gray-50"}`}>{v.label}</button>
            ))}
          </div>
          <span className="text-xs text-gray-500 hidden md:inline">RfA status Correct · a letter marked Final announces its people</span>
          <button type="button" onClick={() => load(view)} className="ml-auto h-8 px-3 rounded-lg border border-gray-200 text-xs font-semibold text-gray-700 inline-flex items-center gap-1.5 hover:bg-gray-50"><RefreshCw size={13} /> Refresh</button>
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
          <button type="button" onClick={() => setSortOpen(true)} data-testid="ann-sort-open"
            className={`h-9 px-3 rounded-lg border text-sm font-semibold inline-flex items-center gap-1.5 ${activeLevels.length ? "border-[#164FA3] text-[#164FA3] bg-blue-50" : "border-gray-200 text-gray-700 hover:bg-gray-50"}`}>
            <ArrowUpDown size={15} /> Custom Sort{activeLevels.length ? ` (${activeLevels.length})` : ""}</button>
          {activeLevels.length > 0 && (
            <span className="text-xs text-gray-500" data-testid="ann-sort-summary">
              {activeLevels.map((l) => `${sortFields.find((f) => f.key === l.key)?.label} ${l.dir === "desc" ? "↓" : "↑"}`).join(" → ")}
              <button type="button" onClick={() => applySort([])} className="ml-2 text-gray-400 hover:text-gray-700 underline">reset</button>
            </span>
          )}
          <span className="w-px h-6 bg-gray-200 mx-1" />
          <button type="button" onClick={copy} disabled={!sel.length || !cols.length} data-testid="ann-copy"
            className="h-9 px-4 rounded-lg bg-[#164FA3] text-white text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"><Copy size={15} /> Copy {sel.length} row{sel.length === 1 ? "" : "s"} × {cols.length} col{cols.length === 1 ? "" : "s"}</button>
          <button type="button" onClick={exportXlsx} disabled={exporting || !rows.length} data-testid="ann-export-xlsx"
            title={sel.length ? "Export the selected rows to Excel" : "Export every row of this list to Excel"}
            className="h-9 px-4 rounded-lg border border-emerald-600 text-emerald-700 bg-white text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-emerald-50 disabled:opacity-50">
            {exporting ? <Loader2 size={15} className="animate-spin" /> : <FileSpreadsheet size={15} />} Export Excel{sel.length ? ` (${sel.length})` : ` (${rows.length})`}</button>
          <button type="button" onClick={() => act("announced", chosen.filter((r) => r.state !== "announced").map((r) => r.rfa_id))} disabled={!nPending || !!busy} data-testid="ann-mark-announced"
            title="Mark the selected rows as Announced"
            className="h-9 px-3 rounded-lg bg-emerald-600 text-white text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-40">
            {busy === "announced" ? <Loader2 size={14} className="animate-spin" /> : <BadgeCheck size={15} />} Announced{nPending ? ` (${nPending})` : ""}</button>
          <button type="button" onClick={() => act("pending", chosen.filter((r) => r.state === "announced").map((r) => r.rfa_id))} disabled={!nAnnounced || !!busy} data-testid="ann-mark-pending"
            title="Move the selected Announced rows back to Pending"
            className="h-9 px-3 rounded-lg bg-amber-500 text-white text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-40">
            {busy === "pending" ? <Loader2 size={14} className="animate-spin" /> : <Clock size={15} />} Pending{nAnnounced ? ` (${nAnnounced})` : ""}</button>
          <button type="button" onClick={() => setConfirmDel(true)} disabled={!sel.length || !!busy} data-testid="ann-delete"
            className="h-9 px-3 rounded-lg border border-red-200 text-red-600 text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-red-50 disabled:opacity-40"><Trash2 size={15} /> Delete</button>
          {sel.length > 0 && <button type="button" onClick={() => setSel([])} className="h-9 px-3 rounded-lg border border-gray-200 text-xs font-semibold text-gray-600 inline-flex items-center gap-1"><X size={13} /> Clear selection</button>}
          <label className="text-xs text-gray-600 inline-flex items-center gap-1.5"><input type="checkbox" checked={heads} onChange={(e) => setHeads(e.target.checked)} className="accent-[#164FA3]" /> Include column headings</label>
          <Link href="/dashboard/admin/announcement" className="ml-auto text-xs font-semibold text-[#164FA3] hover:underline">Open Announcement Letters →</Link>
        </div>
        {msg && <div className="text-sm text-green-800 bg-green-50 border border-green-200 rounded-lg px-3 py-2" data-testid="ann-copy-msg">{msg}</div>}
        {err && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2" data-testid="ann-err">{err}</div>}
      </div>

      {!rows.length && <div className="bg-white rounded-2xl border border-gray-100 p-8 text-center text-sm text-gray-500">{view === "announced" ? "Nothing announced yet." : "No pending announcements — every RfA “Correct” contact is already announced."}</div>}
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
                    {showState && <><th className="px-3 py-2 font-semibold whitespace-nowrap">Status</th><th className="px-3 py-2 font-semibold whitespace-nowrap">Announced On</th><th className="px-3 py-2 font-semibold whitespace-nowrap">Letter</th></>}
                  </tr>
                </thead>
                <tbody>
                  {z.rows.map((r) => {
                    const i = sel.indexOf(r.rfa_id);
                    return (
                      <tr key={r.rfa_id} onClick={() => toggleRow(r.rfa_id)} data-testid="ann-row" data-state={r.state}
                        className={`border-t border-gray-100 cursor-pointer ${i >= 0 ? "bg-blue-50/70" : "hover:bg-gray-50"}`}>
                        <td className="px-3 py-2">
                          <span className="inline-flex items-center gap-1.5">
                            <input type="checkbox" checked={i >= 0} readOnly className="accent-[#164FA3] pointer-events-none" />
                            {i >= 0 && <span className="text-[10px] font-bold text-[#164FA3]">{i + 1}</span>}
                          </span>
                        </td>
                        {ANN_COLUMNS.map((c) => <td key={c.key} className={`px-3 py-2 ${c.key === "name" ? "font-semibold text-gray-900" : "text-gray-700"}`} data-col={c.key}>{r[c.key] || "—"}</td>)}
                        {showState && <>
                          <td className="px-3 py-2"><span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${r.state === "announced" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>{r.state === "announced" ? "Announced" : "Pending"}</span></td>
                          <td className="px-3 py-2 text-gray-700 whitespace-nowrap">{fmtDate(r.announced_on) || "—"}</td>
                          <td className="px-3 py-2 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                            {r.doc_id ? <Link href={`/dashboard/admin/announcement?doc=${r.doc_id}`} className="text-[#164FA3] hover:underline">{r.ref_no || `Letter #${r.doc_id}`}</Link> : r.state === "announced" ? <span className="text-xs text-gray-400">Marked manually</span> : "—"}
                          </td>
                        </>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
      {sortOpen && <SortDialog fields={sortFields} levels={activeLevels} onApply={applySort} onClose={() => setSortOpen(false)} />}
      {confirmDel && <ConfirmDelete count={sel.length} busy={busy === "delete"} onYes={() => act("delete", sel)} onNo={() => setConfirmDel(false)} />}
    </div>
  );
}
