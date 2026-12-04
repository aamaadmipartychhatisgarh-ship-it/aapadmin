"use client";

import { useEffect, useState } from "react";
import { X, Plus, Trash2, Pencil, Check, Loader2, Home } from "lucide-react";

// Master Data → Assembly-wise Blocks → "Villages & Population" of ONE Block. Add many villages at once (one row each: name +
// population), edit or delete any village; the Block's village total is shown live. Data: /api/assemblies/{a}/blocks/{b}/villages.
const fmt = (n) => (n == null ? "—" : Number(n).toLocaleString("en-IN"));
const blankRows = () => [{ name: "", population: "" }, { name: "", population: "" }, { name: "", population: "" }];

export default function BlockVillagesModal({ assemblyId, block, onClose, onChanged }) {
  const base = `/api/assemblies/${assemblyId}/blocks/${block.id}/villages`;
  const [villages, setVillages] = useState(null);
  const [rows, setRows] = useState(blankRows);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [edit, setEdit] = useState(null); // { id, name, population }

  useEffect(() => {
    fetch(base, { cache: "no-store" }).then((r) => r.json()).then((d) => setVillages(d.villages || [])).catch(() => setErr("Could not load villages."));
  }, [base]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose?.(); };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [onClose]);

  const total = (villages || []).reduce((s, v) => s + (Number(v.population) || 0), 0);
  const setRow = (i, k, v) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

  async function addAll() {
    const list = rows.filter((r) => r.name.trim());
    if (!list.length) { setErr("Enter at least one village name."); return; }
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ villages: list }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not add villages.");
      setVillages(d.villages || []); setRows(blankRows()); setMsg(d.message); onChanged?.();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  async function saveEdit() {
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await fetch(`${base}/${edit.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: edit.name, population: edit.population }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not save.");
      setVillages(d.villages || []); setEdit(null); setMsg("Village updated."); onChanged?.();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  async function remove(v) {
    if (!window.confirm(`Delete village "${v.name}" from ${block.name_en}?`)) return;
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await fetch(`${base}/${v.id}`, { method: "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not delete.");
      setVillages(d.villages || []); setMsg("Village deleted."); onChanged?.();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }

  const inp = "w-full bg-white border border-gray-200 h-9 rounded-lg px-2.5 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]";
  return (
    <div className="fixed inset-0 z-[70] bg-black/40 flex items-center justify-center p-3" data-testid="bv-modal"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose?.(); }}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl flex flex-col max-h-[calc(100vh-24px)] overflow-hidden" style={{ maxHeight: "calc(100dvh - 24px)" }}>
        <div className="flex items-center gap-3 px-5 py-4 border-b border-gray-100 shrink-0">
          <span className="w-9 h-9 rounded-lg flex items-center justify-center bg-[#164FA3] text-white"><Home size={18} /></span>
          <div className="min-w-0">
            <h2 className="font-bold text-gray-900 truncate">Villages & Population · {block.name_en}</h2>
            <p className="text-xs text-gray-500" data-testid="bv-total">{(villages || []).length} village{(villages || []).length === 1 ? "" : "s"} · total population {fmt(total)}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="ml-auto -mr-2 p-2 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100"><X size={22} /></button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto overscroll-contain flex-1 min-h-0">
          {err && <p className="text-sm text-red-600" data-testid="bv-error">{err}</p>}
          {msg && <p className="text-sm text-emerald-700" data-testid="bv-msg">{msg}</p>}

          {/* Add many at once */}
          <div className="rounded-xl border border-gray-100 bg-gray-50 p-3 space-y-2">
            <div className="text-xs font-semibold text-gray-600">Add villages — one per row, with each village&apos;s population</div>
            {rows.map((r, i) => (
              <div key={i} className="grid grid-cols-[1fr_140px_32px] gap-2 items-center" data-testid="bv-add-row">
                <input value={r.name} onChange={(e) => setRow(i, "name", e.target.value)} placeholder="Village name" className={inp} />
                <input value={r.population} onChange={(e) => setRow(i, "population", e.target.value.replace(/[^\d]/g, ""))} inputMode="numeric" placeholder="Population" className={inp} />
                <button type="button" onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((_, j) => j !== i) : blankRows().slice(0, 1)))} aria-label="Remove row" className="w-8 h-8 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center"><X size={15} /></button>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button type="button" onClick={() => setRows((rs) => [...rs, { name: "", population: "" }])} className="text-xs font-semibold text-[#164FA3] hover:underline inline-flex items-center gap-1" data-testid="bv-more"><Plus size={13} /> Add another row</button>
              <button type="button" onClick={addAll} disabled={busy} data-testid="bv-save"
                className="ml-auto inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-[#164FA3] text-white text-sm font-semibold disabled:opacity-60">
                {busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Save villages
              </button>
            </div>
          </div>

          {/* List */}
          {villages === null ? (
            <div className="py-6 text-center text-gray-400"><Loader2 className="inline animate-spin" size={18} /></div>
          ) : villages.length === 0 ? (
            <p className="text-sm text-gray-400 text-center py-4">No villages in this Block yet.</p>
          ) : (
            <div className="border border-gray-100 rounded-xl overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-left text-xs text-gray-500">
                  <tr><th className="px-3 py-2 font-semibold">Village</th><th className="px-3 py-2 font-semibold text-right">Population</th><th className="px-3 py-2" /></tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {villages.map((v) => (
                    <tr key={v.id} data-testid="bv-row">
                      {edit?.id === v.id ? (
                        <>
                          <td className="px-3 py-1.5"><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} className={inp} /></td>
                          <td className="px-3 py-1.5"><input value={edit.population ?? ""} onChange={(e) => setEdit({ ...edit, population: e.target.value.replace(/[^\d]/g, "") })} inputMode="numeric" className={`${inp} text-right`} /></td>
                          <td className="px-3 py-1.5 text-right whitespace-nowrap">
                            <button type="button" onClick={saveEdit} disabled={busy} className="p-1.5 rounded-md text-emerald-600 hover:bg-emerald-50" aria-label="Save"><Check size={16} /></button>
                            <button type="button" onClick={() => setEdit(null)} className="p-1.5 rounded-md text-gray-400 hover:bg-gray-100" aria-label="Cancel"><X size={16} /></button>
                          </td>
                        </>
                      ) : (
                        <>
                          <td className="px-3 py-2 font-medium text-gray-900">{v.name}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-gray-700">{fmt(v.population)}</td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <button type="button" onClick={() => setEdit({ id: v.id, name: v.name, population: v.population ?? "" })} className="p-1.5 rounded-md text-gray-500 hover:text-[#164FA3] hover:bg-blue-50" aria-label="Edit" data-testid="bv-edit"><Pencil size={14} /></button>
                            <button type="button" onClick={() => remove(v)} disabled={busy} className="p-1.5 rounded-md text-gray-500 hover:text-red-600 hover:bg-red-50" aria-label="Delete" data-testid="bv-delete"><Trash2 size={14} /></button>
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                  <tr className="bg-blue-50/50 font-semibold"><td className="px-3 py-2">Total</td><td className="px-3 py-2 text-right tabular-nums">{fmt(total)}</td><td /></tr>
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
