"use client";
import { useCallback, useEffect, useState } from "react";

const ADD = "__add_block__";
const EDIT = "__edit_block__";

// The Block dropdown of a contact form, with "+ Add New Block" and "Edit Block" right inside it.
// Blocks come from the Assembly-wise Block master (GET /api/assemblies/{id}/blocks), which also says
// what this user may do (permissions.add / permissions.edit). Adding creates the Block under the
// assembly and selects it; editing renames the ONE Block row every contact points to, so the new
// name shows everywhere at once and no contact's assignment changes.
//   valueKind "id"   → value / onChange use the Block id (ward_id)
//   valueKind "name" → value / onChange use the Block name (ward_name)
export default function BlockSelect({ assemblyId, value, onChange, currentName = "", valueKind = "id", className = "", testId = "block-select", disabled = false }) {
  const [blocks, setBlocks] = useState([]);
  const [perm, setPerm] = useState({ add: false, edit: false });
  const [mode, setMode] = useState(null); // null | "add" | "edit"
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    if (!assemblyId) { setBlocks([]); setPerm({ add: false, edit: false }); return []; }
    try {
      const r = await fetch(`/api/assemblies/${assemblyId}/blocks`, { cache: "no-store" });
      const d = r.ok ? await r.json() : {};
      const list = (d.blocks || []).map((b) => ({ id: b.id, name: b.name_en || b.name }));
      setBlocks(list);
      setPerm(d.permissions || { add: false, edit: false });
      return list;
    } catch { setBlocks([]); return []; }
  }, [assemblyId]);
  useEffect(() => { load(); setMode(null); setErr(""); }, [load]);

  const optVal = (b) => (valueKind === "name" ? b.name : String(b.id));
  const cur = value == null ? "" : String(value);
  const selected = blocks.find((b) => optVal(b) === cur);
  // Keep the contact's saved Block visible even when it is not in the list (e.g. removed in Master Data).
  const orphan = cur && !selected ? { id: valueKind === "name" ? null : cur, name: valueKind === "name" ? cur : (currentName || `Block #${cur}`) } : null;

  const pick = (v) => {
    setErr("");
    if (v === ADD) { setMode("add"); setText(""); return; }
    if (v === EDIT) { setMode("edit"); setText(selected?.name || ""); return; }
    onChange(v);
  };

  const save = async () => {
    const name = text.replace(/\s+/g, " ").trim();
    if (!name) { setErr("Enter a Block name."); return; }
    setBusy(true); setErr("");
    try {
      if (mode === "add") {
        const r = await fetch(`/api/assemblies/${assemblyId}/blocks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
        const d = await r.json().catch(() => ({}));
        // A duplicate just selects the existing Block.
        const id = r.ok ? d.id : (r.status === 409 ? d.id : null);
        if (!id) { setErr(d.message || "Could not add the Block."); return; }
        const list = await load();
        const b = list.find((x) => Number(x.id) === Number(id));
        onChange(valueKind === "name" ? (b?.name || name) : String(id));
      } else if (mode === "edit" && selected) {
        const r = await fetch(`/api/assemblies/${assemblyId}/blocks/${selected.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { setErr(d.message || "Could not rename the Block."); return; }
        await load();
        if (valueKind === "name") onChange(name);
      }
      setMode(null);
    } finally { setBusy(false); }
  };

  return (
    <div>
      <select className={className} value={cur} disabled={disabled || !assemblyId || busy} onChange={(e) => pick(e.target.value)} data-testid={testId}>
        <option value="">{assemblyId ? "No block" : "Pick assembly"}</option>
        {orphan && <option value={cur}>{orphan.name}</option>}
        {blocks.map((b) => <option key={b.id} value={optVal(b)}>{b.name}</option>)}
        {assemblyId && perm.add && <option value={ADD}>+ Add New Block</option>}
        {assemblyId && perm.edit && selected && <option value={EDIT}>✎ Edit Block “{selected.name}”</option>}
      </select>
      {mode && (
        <div className="mt-1.5 flex items-center gap-1.5" data-testid={`${testId}-editor`}>
          <input autoFocus value={text} onChange={(e) => setText(e.target.value)} maxLength={190}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); save(); } if (e.key === "Escape") setMode(null); }}
            placeholder={mode === "add" ? "New Block name" : "Block name"} data-testid={`${testId}-input`}
            className="flex-1 min-w-0 rounded-md border border-gray-300 px-2 py-1 text-sm" />
          <button type="button" onClick={save} disabled={busy} data-testid={`${testId}-save`}
            className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50">{mode === "add" ? "Add" : "Save"}</button>
          <button type="button" onClick={() => setMode(null)} className="rounded-md border border-gray-300 px-2 py-1 text-xs">Cancel</button>
        </div>
      )}
      {err && <div className="mt-1 text-xs text-red-600">{err}</div>}
    </div>
  );
}
