"use client";

import { useEffect, useState } from "react";
import { Loader2, Upload, CheckCircle2, AlertCircle, RefreshCw, Download } from "lucide-react";

// Master Data → Political Area Hierarchy (State → Zone → District → Assembly → Block → Member).
// The Excel directory is the single source of truth: it was applied automatically once on deploy; an Admin can
// re-import an updated sheet here (Preview → Apply). Below: the Location review — records whose saved location could
// not be placed in the hierarchy without guessing (listed for review, never changed automatically).
export default function HierarchyImport({ onApplied, canRemap = false }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [preview, setPreview] = useState(null);
  const [applied, setApplied] = useState(false);
  const [review, setReview] = useState(null);
  const [remapBusy, setRemapBusy] = useState(false);
  const [remapMsg, setRemapMsg] = useState("");

  async function send(apply) {
    if (!file || busy) return;
    setBusy(true); setErr("");
    try {
      const fd = new FormData(); fd.append("file", file); if (apply) fd.append("apply", "1");
      const r = await fetch("/api/locations/import-hierarchy", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.message || "Import failed."); return; }
      setPreview(d); setApplied(!!d.applied);
      if (d.applied) { onApplied?.(); loadReview(); }
    } catch { setErr("Import failed."); }
    finally { setBusy(false); }
  }
  async function loadReview() {
    const r = await fetch("/api/locations/review", { cache: "no-store" });
    if (r.ok) setReview(await r.json());
  }
  useEffect(() => { loadReview(); }, []);
  async function doRemap() {
    if (!window.confirm("Place every record whose Assembly (or unchanged District) is in the hierarchy under that Assembly's District and Zone? Only certain matches are changed; previous values are backed up.")) return;
    setRemapBusy(true); setRemapMsg("");
    try {
      const r = await fetch("/api/locations/remap-contacts", { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setRemapMsg(`${d.contacts || 0} record(s) placed in the hierarchy (previous values backed up).`); loadReview(); } else setErr(d.message || "Mapping failed.");
    } finally { setRemapBusy(false); }
  }

  const s = preview?.summary;
  const last = review?.last_migration;
  const reasons = review?.reason_label || {};
  const tables = review?.table_label || {};
  const integ = review?.integrity;
  const stateMig = review?.state_migration;
  const LEVEL = { state: "State", zone: "Zone", district: "District", assembly: "Assembly", ward: "Block" };
  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 space-y-4" data-testid="hierarchy-import">
      <div>
        <h3 className="font-bold text-gray-900">Political Area Hierarchy (Excel)</h3>
        <p className="text-xs text-gray-500 mt-0.5">State → Zone → District → Assembly → Block → Member (the contacts of a Block). Every Zone sits under the State; names and sequence exactly as in the Excel directory. To update it, import the revised Excel (columns ZONE, DISTRICT, VIDHANSABHA, Block): matching records are reused and renamed, new ones added, anything no longer in the Excel is hidden (never deleted).</p>
        {last?.zones && (
          <p className="text-xs text-gray-600 mt-1" data-testid="hi-current">
            Current: {integ?.live?.state != null && <><b>{integ.live.state}</b> State · </>}<b>{last.zones.total}</b> Zones · <b>{last.districts?.total}</b> Districts · <b>{last.assemblies?.total}</b> Assemblies · <b>{last.blocks?.total}</b> Blocks.
          </p>
        )}
      </div>
      {integ && (
        <div className={`rounded-lg border px-3 py-2 text-xs ${integ.ok ? "bg-emerald-50 border-emerald-100 text-emerald-800" : "bg-amber-50 border-amber-200 text-amber-900"}`} data-testid="hi-integrity">
          <div className="flex flex-wrap items-center gap-2" data-testid="hi-integrity-status">
            {integ.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
            <b>Hierarchy check:</b>
            {integ.ok
              ? <span>every live Zone is under the State, every District under a Zone, every Assembly under a District and every Block under an Assembly — no duplicates.</span>
              : <span><b data-testid="hi-integrity-count">{integ.rows.length}</b> location(s) need an Admin: {Object.entries(integ.counts || {}).map(([k, n]) => `${n} × ${integ.labels?.[k] || k}`).join(" · ")}.</span>}
            {stateMig?.applied_at && <span className="text-gray-500" data-testid="hi-state-migration">State level applied {new Date(stateMig.applied_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}{stateMig.zones_linked != null ? ` (${stateMig.zones_linked} Zone(s) placed under the State)` : ""}.</span>}
            {!stateMig && <span className="text-gray-500" data-testid="hi-state-migration">State level not applied yet.</span>}
          </div>
          {!integ.ok && (
            <div className="max-h-48 overflow-auto mt-2 border border-amber-100 rounded-lg bg-white">
              <table className="w-full"><thead className="bg-gray-50 text-gray-500 sticky top-0"><tr>{["Level", "Name", "Issue", "Current parent"].map((h) => <th key={h} className="text-left px-2 py-1">{h}</th>)}</tr></thead>
                <tbody>{integ.rows.map((x) => (
                  <tr key={`${x.issue}-${x.id}`} className="border-t border-gray-50" data-testid="hi-integrity-row">
                    <td className="px-2 py-1">{LEVEL[x.type] || x.type}</td><td className="px-2 py-1">{x.name} <span className="text-gray-400">#{x.id}</span></td>
                    <td className="px-2 py-1">{integ.labels?.[x.issue] || x.issue}</td>
                    <td className="px-2 py-1">{x.parent_id ? `${LEVEL[x.parent_type] || x.parent_type || "?"} ${x.parent_name || ""}` : "—"}</td>
                  </tr>
                ))}</tbody></table>
            </div>
          )}
        </div>
      )}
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
          {s.state && <div className="text-xs text-gray-600" data-testid="hi-state">State: <b>{s.state.name}</b> ({s.state.status}) — every Zone of the sheet is placed under it.</div>}
          {applied && <div className="text-sm text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-lg px-3 py-2 flex items-center gap-2"><CheckCircle2 size={15} /> Imported. Records whose location is certain were placed in the hierarchy; the rest are listed in the Location review.</div>}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
            {[["Zones", s.zones], ["Districts", s.districts], ["Assemblies", s.assemblies], ["Blocks", s.blocks]].map(([l, v]) => (
              <div key={l} className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-2">
                <div className="text-xs font-semibold text-gray-500 uppercase">{l}</div>
                <div className="font-bold text-gray-900">{v.total}</div>
                <div className="text-[11px] text-gray-500">{v.new} new · {v.matched} existing{v.renamed ? ` (${v.renamed} renamed)` : ""}</div>
              </div>
            ))}
          </div>
          <div className="text-xs text-gray-600">Hidden (kept, not deleted): {s.hidden?.zone || 0} Zone(s), {s.hidden?.district || 0} District(s), {s.hidden?.assembly || 0} Assembly(ies), {s.hidden?.ward || 0} Block(s){s.hidden?.lok_sabha ? `, ${s.hidden.lok_sabha} older location(s)` : ""}.
            {s.assemblies_not_in_sheet?.length > 0 && <> Assemblies not in the Excel: {s.assemblies_not_in_sheet.join(", ")}.</>}</div>
          <details className="text-xs">
            <summary className="cursor-pointer text-[#164FA3] font-semibold">Assemblies ({preview.assemblies.length})</summary>
            <div className="max-h-64 overflow-auto mt-2 border border-gray-100 rounded-lg">
              <table className="w-full"><thead className="bg-gray-50 text-gray-500"><tr><th className="text-left px-2 py-1">AC#</th><th className="text-left px-2 py-1">Assembly</th><th className="text-left px-2 py-1">Zone</th><th className="text-left px-2 py-1">District</th><th className="text-left px-2 py-1">Blocks</th><th className="text-left px-2 py-1">Master Data</th></tr></thead>
                <tbody>{preview.assemblies.map((a) => (
                  <tr key={a.no} className="border-t border-gray-50"><td className="px-2 py-1">{a.no}</td><td className="px-2 py-1">{a.name}</td><td className="px-2 py-1">{a.zone}</td><td className="px-2 py-1">{a.district}</td><td className="px-2 py-1">{a.blocks}</td><td className={`px-2 py-1 ${a.status === "new" ? "text-amber-700 font-semibold" : "text-gray-500"}`}>{a.status}</td></tr>
                ))}</tbody></table>
            </div>
          </details>
        </div>
      )}

      {review?.data_check && (
        // State → Zone → District → Assembly → Block → Member: what still does not fit, to be corrected by hand.
        <div className="border-t border-gray-100 pt-4 text-sm text-gray-700" data-testid="hierarchy-data-check">
          <span className="font-semibold text-gray-900">Hierarchy data check — </span>
          {review.data_check.contacts} contact record(s) to correct, {review.data_check.designations} designation(s) without a level.
          {" "}<a href="/api/locations/review?format=xlsx" className="font-semibold text-[#164FA3] underline">Download the list (Excel)</a>
        </div>
      )}
      {review && (
        <div className="border-t border-gray-100 pt-4 space-y-2" data-testid="loc-review">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="font-semibold text-gray-900 text-sm flex-1 min-w-[220px]">Location review — <span data-testid="loc-review-total">{review.total}</span> record(s) need an Admin</h4>
            <a href="/api/locations/review?format=xlsx" className="h-8 px-3 rounded-lg border border-gray-200 text-xs font-semibold text-[#164FA3] inline-flex items-center gap-1"><Download size={13} /> Export Excel</a>
            {canRemap && (
              <button onClick={doRemap} disabled={remapBusy} data-testid="hi-remap-apply" className="h-8 px-3 rounded-lg border border-amber-300 text-amber-800 bg-amber-50 text-xs font-semibold disabled:opacity-50 inline-flex items-center gap-1">
                {remapBusy ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Place certain records again
              </button>
            )}
          </div>
          {remapMsg && <div className="text-xs text-emerald-700">{remapMsg}</div>}
          <p className="text-xs text-gray-500">These records keep their saved values (nothing was guessed). Open the record and pick its State → Zone → District → Assembly → Block.</p>
          {review.total > 0 && (
            <>
              <div className="flex flex-wrap gap-2 text-xs">
                {Object.entries(review.counts || {}).flatMap(([t, c]) => Object.entries(c).map(([k, n]) => (
                  <span key={`${t}-${k}`} className="px-2 py-1 rounded-lg bg-amber-50 border border-amber-100 text-amber-900"><b>{n}</b> {tables[t] || t}: {reasons[k] || k}</span>
                )))}
              </div>
              <div className="max-h-72 overflow-auto border border-gray-100 rounded-lg">
                <table className="w-full text-xs">
                  <thead className="bg-gray-50 text-gray-500 sticky top-0"><tr>{["Record", "Name", "Mobile", "Reason", "Saved Zone", "Saved District", "Saved Assembly", "Saved Block"].map((h) => <th key={h} className="text-left px-2 py-1">{h}</th>)}</tr></thead>
                  <tbody>{review.rows.map((x) => (
                    <tr key={`${x.tbl}-${x.id}`} className="border-t border-gray-50">
                      <td className="px-2 py-1 whitespace-nowrap">{tables[x.tbl] || x.tbl} #{x.id}</td><td className="px-2 py-1">{x.name}</td><td className="px-2 py-1">{x.phone || "—"}</td>
                      <td className="px-2 py-1">{reasons[x.reason] || x.reason}</td><td className="px-2 py-1">{x.zone_name || "—"}</td><td className="px-2 py-1">{x.district_name || "—"}</td>
                      <td className="px-2 py-1">{x.assembly_name || "—"}</td><td className="px-2 py-1">{x.block_name || "—"}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              {review.rows.length < review.total && <div className="text-[11px] text-gray-400">Showing the first {review.rows.length}; Export Excel lists all.</div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
