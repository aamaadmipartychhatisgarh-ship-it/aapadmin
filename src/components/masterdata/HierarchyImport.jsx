"use client";

import { useEffect, useState } from "react";
import { Loader2, Upload, CheckCircle2, AlertCircle, RefreshCw } from "lucide-react";

// Master Data → Political Area Hierarchy import (Zone → District → Assembly → Block) from the Excel sheet.
// Step 1 Preview (nothing saved) → step 2 Apply. Then (optional, explicit) move existing contacts to their
// Assembly's new District / Zone.
export default function HierarchyImport({ onApplied, canRemap = false }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [preview, setPreview] = useState(null);
  const [applied, setApplied] = useState(false);
  const [remap, setRemap] = useState(null); // { contacts } | { applied, contacts }
  const [remapBusy, setRemapBusy] = useState(false);

  async function send(apply) {
    if (!file || busy) return;
    setBusy(true); setErr("");
    try {
      const fd = new FormData(); fd.append("file", file); if (apply) fd.append("apply", "1");
      const r = await fetch("/api/locations/import-hierarchy", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.message || "Import failed."); return; }
      setPreview(d); setApplied(!!d.applied);
      if (d.applied) { onApplied?.(); loadRemap(); }
    } catch { setErr("Import failed."); }
    finally { setBusy(false); }
  }
  async function loadRemap() {
    if (!canRemap) return;
    const r = await fetch("/api/locations/remap-contacts", { cache: "no-store" });
    if (r.ok) setRemap(await r.json());
  }
  useEffect(() => { loadRemap(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [canRemap]);
  async function doRemap() {
    if (!window.confirm(`Move ${remap?.contacts || 0} contact(s) to the District and Zone of their Assembly? Their previous values are backed up.`)) return;
    setRemapBusy(true);
    try {
      const r = await fetch("/api/locations/remap-contacts", { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (r.ok) setRemap({ ...d, done: true }); else setErr(d.message || "Re-map failed.");
    } finally { setRemapBusy(false); }
  }

  const s = preview?.summary;
  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 space-y-4" data-testid="hierarchy-import">
      <div>
        <h3 className="font-bold text-gray-900">Import Political Area Hierarchy</h3>
        <p className="text-xs text-gray-500 mt-0.5">Excel with columns ZONE, DISTRICT, VIDHANSABHA, Block. Existing records with the same name are reused (no duplicates); older Zones / Lok Sabhas / Districts not in the sheet are hidden from dropdowns, never deleted.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input type="file" accept=".xlsx,.xls" onChange={(e) => { setFile(e.target.files?.[0] || null); setPreview(null); setApplied(false); }} data-testid="hi-file"
          className="text-sm file:mr-3 file:px-3 file:py-1.5 file:rounded-lg file:border-0 file:bg-blue-50 file:text-[#164FA3] file:font-semibold" />
        <button onClick={() => send(false)} disabled={!file || busy} data-testid="hi-preview" className="h-9 px-4 rounded-lg border border-gray-200 text-sm font-semibold text-[#164FA3] disabled:opacity-50">
          {busy && !preview ? <Loader2 size={14} className="inline animate-spin" /> : <Upload size={14} className="inline" />} Preview
        </button>
        {preview && !applied && (
          <button onClick={() => send(true)} disabled={busy} data-testid="hi-apply" className="h-9 px-4 rounded-lg bg-[#164FA3] text-white text-sm font-semibold disabled:opacity-50">
            {busy ? <Loader2 size={14} className="inline animate-spin" /> : null} Apply import
          </button>
        )}
      </div>
      {err && <div className="text-sm text-red-700 bg-red-50 border border-red-100 rounded-lg px-3 py-2 flex items-center gap-2"><AlertCircle size={15} /> {err}</div>}
      {s && (
        <div className="space-y-3" data-testid="hi-summary">
          {applied && <div className="text-sm text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-lg px-3 py-2 flex items-center gap-2"><CheckCircle2 size={15} /> Imported. The dropdowns now follow Zone → District → Assembly → Block.</div>}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
            {[["Zones", s.zones], ["Districts", s.districts], ["Assemblies", s.assemblies], ["Blocks", s.blocks]].map(([l, v]) => (
              <div key={l} className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-2">
                <div className="text-xs font-semibold text-gray-500 uppercase">{l}</div>
                <div className="font-bold text-gray-900">{v.total}</div>
                <div className="text-[11px] text-gray-500">{v.new} new · {v.total - v.new} existing</div>
              </div>
            ))}
          </div>
          <div className="text-xs text-gray-600">To hide (kept, not deleted): {s.legacy.zones} old Zone(s), {s.legacy.lok_sabhas} Lok Sabha(s), {s.legacy.districts} District(s).
            {s.assemblies_not_in_sheet.length > 0 && <> Assemblies not in the sheet (hidden from dropdowns, kept for existing contacts): {s.assemblies_not_in_sheet.join(", ")}.</>}</div>
          <details className="text-xs">
            <summary className="cursor-pointer text-[#164FA3] font-semibold">Assembly matches ({preview.assemblies.length})</summary>
            <div className="max-h-64 overflow-auto mt-2 border border-gray-100 rounded-lg">
              <table className="w-full"><thead className="bg-gray-50 text-gray-500"><tr><th className="text-left px-2 py-1">Sheet</th><th className="text-left px-2 py-1">Master Data</th><th className="text-left px-2 py-1">District</th><th className="text-left px-2 py-1">Blocks</th></tr></thead>
                <tbody>{preview.assemblies.map((a) => (
                  <tr key={a.sheet} className="border-t border-gray-50"><td className="px-2 py-1">{a.sheet}</td><td className="px-2 py-1">{a.name} {a.status === "new" && <span className="text-amber-700 font-semibold">(new)</span>}</td><td className="px-2 py-1">{a.district}</td><td className="px-2 py-1">{a.blocks}</td></tr>
                ))}</tbody></table>
            </div>
          </details>
        </div>
      )}
      {canRemap && remap && (
        <div className="border-t border-gray-100 pt-4 flex flex-wrap items-center gap-3" data-testid="hi-remap">
          <div className="text-sm text-gray-700 flex-1 min-w-[260px]">
            {remap.done ? <span className="text-emerald-700 font-semibold">{remap.contacts} contact(s) moved to their Assembly&apos;s District and Zone (previous values backed up).</span>
              : <><span className="font-semibold">{remap.contacts}</span> existing contact(s) still carry an older Zone / Lok Sabha / District. They keep it until edited — or move them all now to their Assembly&apos;s District and Zone.</>}
          </div>
          {!remap.done && remap.contacts > 0 && (
            <button onClick={doRemap} disabled={remapBusy} data-testid="hi-remap-apply" className="h-9 px-4 rounded-lg border border-amber-300 text-amber-800 bg-amber-50 text-sm font-semibold disabled:opacity-50">
              {remapBusy ? <Loader2 size={14} className="inline animate-spin" /> : <RefreshCw size={14} className="inline" />} Re-map contacts
            </button>
          )}
        </div>
      )}
    </div>
  );
}
