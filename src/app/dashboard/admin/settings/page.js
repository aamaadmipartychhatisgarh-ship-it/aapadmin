"use client";

import HierarchyImport from "@/components/masterdata/HierarchyImport";
import { useSession } from "next-auth/react";
import { isSuperAdmin } from "@/lib/permissions";
import { useState, useEffect, useMemo } from "react";
import { ASSEMBLY_CATEGORIES, ASSEMBLY_CATEGORY_LABEL } from "@/lib/assemblyCategoryOptions";
import { Settings as SettingsIcon, Map, Plus, Users, ChevronRight, ChevronDown, Loader2, Pencil, Trash2, Check, X, Search, Star } from "lucide-react";

// `embedded` hides the standalone page header so this same component can render
// as the "Master Data" tab inside Administration (native tab look) while the
// direct /dashboard/admin/settings route keeps its own header.
export default function MasterDataSettings({ embedded = false }) {
  // REMOVED from Master Data (by request): the Designation, Designation Rank Order and Call Status management options. Their
  // records, tables and READ APIs stay untouched — Contacts, Calls, Workspace, Vacancies, reports … keep using them; only the
  // management screens are gone and their write APIs refuse requests (lib/masterDataRemoved).
  const [designations, setDesignations] = useState([]);

  useEffect(() => {
    fetchDesignations();
  }, []);

  const fetchDesignations = async () => {
    const res = await fetch("/api/designations");
    if (res.ok) setDesignations((await res.json()).designations || []);
  };

  return (
    <div className={`space-y-6 animate-in fade-in duration-500 ${embedded ? "" : "max-w-6xl mx-auto"}`}>
      {!embedded && (
        <div className="flex items-center gap-4 mb-8">
          <div className="w-12 h-12 rounded-full bg-[#164FA3] flex items-center justify-center text-white shadow-lg shadow-blue-900/20">
            <SettingsIcon size={24} />
          </div>
          <div>
            <h1 className="text-3xl font-bold text-gray-900 tracking-tight">Master Data Settings</h1>
            <p className="text-gray-500 font-medium mt-1">Configure political geography and blocks.</p>
          </div>
        </div>
      )}

      {/* Merge duplicate / synonymous designations — full width */}
      <MergeDesignations onChanged={fetchDesignations} />

      {/* Locations — full width */}
      <LocationsTree />

      {/* Assembly-wise Block management (Political Location master) — full width */}
      <AssemblyBlocksPanel />
    </div>
  );
}

// Assembly → Block management inside Political Location (Master Data). Pick an
// Assembly and manage ONLY its Blocks — the Assembly→Block map is the single
// source of truth, stored by ids (block.parent_id → assembly.id). Nothing is
// hardcoded; every Block is loaded from /api/assemblies/{id}/blocks.
function AssemblyBlocksPanel() {
  const [assemblies, setAssemblies] = useState([]);
  const [assemblyId, setAssemblyId] = useState("");
  const [blocks, setBlocks] = useState([]);
  const [loading, setLoading] = useState(false);
  const [name, setName] = useState("");
  // Villages / Population were removed from this section (their saved values are kept in the database, untouched).
  const [starBusy, setStarBusy] = useState(null);        // Block id whose ★ is being saved
  const [villageCount, setVillageCount] = useState("");  // this Assembly's Total Village Count (input)
  const [villageSaved, setVillageSaved] = useState(null); // …as saved (null = not entered)
  const [villageBusy, setVillageBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [seeding, setSeeding] = useState(false);
  const [perms, setPerms] = useState({ add: false, edit: false, remove: false }); // this user's Block permissions
  const [nameEdit, setNameEdit] = useState(null);        // { id, value } — inline rename of a Block

  useEffect(() => {
    fetch("/api/locations?type=assembly").then((r) => r.json())
      .then((d) => setAssemblies(d.locations || [])).catch(() => {});
  }, []);

  const loadBlocks = async (id) => {
    if (!id) { setBlocks([]); return; }
    setLoading(true); setErr("");
    try {
      const r = await fetch(`/api/assemblies/${id}/blocks`, { cache: "no-store" });
      const d = await r.json();
      setBlocks(d.blocks || []);
      setPerms(d.permissions || { add: false, edit: false, remove: false });
      setVillageSaved(d.total_villages ?? null);
      setVillageCount(d.total_villages != null ? String(d.total_villages) : "");
    } catch { setErr("Could not load blocks."); }
    finally { setLoading(false); }
  };
  useEffect(() => { loadBlocks(assemblyId); }, [assemblyId]);

  async function addBlock(e) {
    e.preventDefault();
    if (!assemblyId) { setErr("Select an Assembly first."); return; }
    if (!name.trim()) { setErr("Enter a block name."); return; }
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await fetch(`/api/assemblies/${assemblyId}/blocks`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d?.message || "Could not add the block."); return; }
      setName(""); setMsg("Block added."); loadBlocks(assemblyId);
    } catch { setErr("Could not add the block."); }
    finally { setBusy(false); }
  }

  // ★ — click to mark / unmark a Block as Populated; saved at once (the row updates in place, then reloads).
  async function toggleStar(b) {
    if (starBusy) return;
    const next = !b.populated;
    setStarBusy(b.id); setErr(""); setMsg("");
    setBlocks((list) => list.map((x) => (x.id === b.id ? { ...x, populated: next } : x)));
    try {
      const r = await fetch(`/api/assemblies/${assemblyId}/blocks/${b.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ populated: next }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d?.message || "Could not save the star."); setBlocks((list) => list.map((x) => (x.id === b.id ? { ...x, populated: !next } : x))); return; }
      setMsg(`${b.name_en} ${d.populated ? "marked as a Populated Block ★" : "is no longer a Populated Block"}. Populated Blocks in this Assembly: ${d.populated_blocks ?? "—"}.`);
    } catch {
      setErr("Could not save the star."); setBlocks((list) => list.map((x) => (x.id === b.id ? { ...x, populated: !next } : x)));
    } finally { setStarBusy(null); }
  }

  async function saveVillageCount(e) {
    e?.preventDefault?.();
    const v = villageCount.trim();
    if (v !== "" && !/^\d+$/.test(v)) { setErr("Total Village Count must be a whole number."); return; }
    setVillageBusy(true); setErr(""); setMsg("");
    try {
      const r = await fetch(`/api/assemblies/${assemblyId}/village-count`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ total_villages: v }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d?.message || "Could not save the Total Village Count."); return; }
      setVillageSaved(d.total_villages ?? null);
      setMsg(d.total_villages != null ? `Total Village Count saved: ${Number(d.total_villages).toLocaleString("en-IN")}.` : "Total Village Count cleared.");
    } catch { setErr("Could not save the Total Village Count."); }
    finally { setVillageBusy(false); }
  }

  async function saveName(b) {
    const v = String(nameEdit?.value || "").replace(/\s+/g, " ").trim();
    if (!v) { setErr("Enter a block name."); return; }
    setErr(""); setMsg("");
    try {
      const r = await fetch(`/api/assemblies/${assemblyId}/blocks/${b.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: v }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d?.message || "Could not rename the block."); return; }
      setNameEdit(null); setMsg(`Block renamed to ${v}. Every contact with this Block shows the new name.`); loadBlocks(assemblyId);
    } catch { setErr("Could not rename the block."); }
  }

  // Remove = hidden from every Block dropdown. Never a hard delete: contacts saved with it keep their Block.
  async function removeBlock(b) {
    if (!confirm(`Remove block "${b.name_en}" from this Assembly?\n\nIt will no longer appear in Block dropdowns. Contacts already saved with this Block keep it. Adding the same name again restores it.`)) return;
    setErr(""); setMsg("");
    try {
      const r = await fetch(`/api/assemblies/${assemblyId}/blocks/${b.id}`, { method: "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d?.message || "Could not remove the block."); return; }
      setMsg(`Block removed.${d.records_keep_block ? ` ${d.records_keep_block} record(s) keep it.` : ""}`); loadBlocks(assemblyId);
    } catch { setErr("Could not remove the block."); }
  }

  async function seed() {
    if (!confirm("Add/verify the standard Assembly → Block mapping? This only creates missing blocks and never duplicates.")) return;
    setSeeding(true); setErr(""); setMsg("");
    try {
      const r = await fetch("/api/master-data/seed-blocks", { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d?.message || "Could not seed the mapping."); return; }
      setMsg(`Standard mapping applied — ${d.created} block(s) created, ${d.skippedExisting} already present, ${d.assembliesMatched} assemblies matched${d.assembliesNotFound?.length ? `, not found: ${d.assembliesNotFound.join(", ")}` : ""}.`);
      if (assemblyId) loadBlocks(assemblyId);
    } catch { setErr("Could not seed the mapping."); }
    finally { setSeeding(false); }
  }

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
      <div className="p-6 border-b border-gray-100 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 text-[#164FA3]">
          <Map size={18} />
          <h2 className="font-bold text-lg">Assembly-wise Blocks</h2>
        </div>
        <button onClick={seed} disabled={seeding}
          className="text-xs font-semibold border border-gray-200 text-gray-700 hover:bg-gray-50 px-3 py-2 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50">
          {seeding ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Load standard blocks
        </button>
      </div>

      <div className="p-6 border-b border-gray-100 bg-gray-50">
        <Label>Assembly (Vidhan Sabha)</Label>
        <select value={assemblyId} onChange={(e) => { setAssemblyId(e.target.value); setErr(""); setMsg(""); }}
          className="w-full md:w-96 bg-white border border-gray-200 h-10 rounded-lg px-3 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]">
          <option value="">Select Assembly…</option>
          {assemblies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </div>

      {msg && <div className="mx-6 mt-4 text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">{msg}</div>}
      {err && <div className="mx-6 mt-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{err}</div>}

      {!assemblyId ? (
        <div className="p-8 text-center text-gray-400 text-sm">Select an Assembly to view and manage its Blocks.</div>
      ) : (
        <div className="p-6 space-y-4">
          {/* Add block */}
          {/* Total Village Count of this Assembly — only the total is entered. */}
          <form onSubmit={saveVillageCount} className="flex flex-wrap items-end gap-3 p-4 rounded-xl border border-gray-100 bg-gray-50/60" data-testid="assembly-village-count">
            <div>
              <Label>Total Village Count</Label>
              {perms.remove ? (
                <input value={villageCount} onChange={(e) => setVillageCount(e.target.value.replace(/[^\d]/g, ""))} inputMode="numeric" placeholder="Total villages in this Assembly…"
                  data-testid="assembly-village-count-input"
                  className="w-64 bg-white border border-gray-200 h-10 rounded-lg px-3 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]" />
              ) : (
                <div className="h-10 flex items-center text-sm font-semibold tabular-nums" data-testid="assembly-village-count-value">{villageSaved != null ? Number(villageSaved).toLocaleString("en-IN") : "—"}</div>
              )}
            </div>
            {perms.remove && (
              <button type="submit" disabled={villageBusy || villageCount === (villageSaved != null ? String(villageSaved) : "")} data-testid="assembly-village-count-save"
                className="bg-[#164FA3] text-white h-10 px-4 rounded-lg font-bold hover:bg-blue-800 inline-flex items-center justify-center gap-2 disabled:opacity-50">
                {villageBusy ? <Loader2 size={16} className="animate-spin" /> : null} Save
              </button>
            )}
            <span className="text-xs text-gray-500 pb-2.5">Populated Blocks (★): <b className="text-gray-800 tabular-nums" data-testid="populated-block-count">{blocks.filter((b) => b.populated).length}</b></span>
          </form>

          {perms.add && <form onSubmit={addBlock} className="grid grid-cols-1 md:grid-cols-2 gap-3 items-end">
            <div>
              <Label>Block Name <span className="text-red-500">*</span></Label>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Block name…"
                className="w-full bg-white border border-gray-200 h-10 rounded-lg px-3 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]" />
            </div>
            <button type="submit" disabled={busy}
              className="bg-[#164FA3] text-white h-10 px-4 rounded-lg font-bold hover:bg-blue-800 inline-flex items-center justify-center gap-2 disabled:opacity-50">
              {busy ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />} Add Block
            </button>
          </form>}

          {loading ? (
            <div className="py-8 text-center text-gray-400"><Loader2 className="inline animate-spin" /></div>
          ) : blocks.length === 0 ? (
            <div className="py-8 text-center text-gray-400 text-sm">No blocks for this Assembly yet.</div>
          ) : (
            <div className="overflow-x-auto border border-gray-100 rounded-xl">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-left text-xs text-gray-500">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Block</th>
                    <th className="px-4 py-2.5 font-semibold">Populated</th>
                    <th className="px-4 py-2.5 font-semibold">ID</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {blocks.map((b) => (
                    <tr key={b.id} className="hover:bg-gray-50/60">
                      <td className="px-4 py-2.5 font-medium text-gray-900" data-testid="block-name">
                        {nameEdit?.id === b.id ? (
                          <span className="inline-flex items-center gap-1">
                            <input autoFocus value={nameEdit.value} onChange={(e) => setNameEdit({ ...nameEdit, value: e.target.value })} maxLength={190}
                              onKeyDown={(e) => { if (e.key === "Enter") saveName(b); if (e.key === "Escape") setNameEdit(null); }} data-testid="block-name-input"
                              className="w-44 bg-white border border-gray-200 h-8 rounded-lg px-2 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]" />
                            <button type="button" onClick={() => saveName(b)} className="text-xs font-semibold text-emerald-700 px-1.5 py-1 rounded hover:bg-emerald-50">Save</button>
                            <button type="button" onClick={() => setNameEdit(null)} className="text-xs text-gray-400 px-1 py-1 rounded hover:bg-gray-100">Cancel</button>
                          </span>
                        ) : b.name_en}
                      </td>
                      {/* ★ Populated — click to mark / unmark; a starred Block is a Populated Block (saved at once). */}
                      <td className="px-4 py-2.5" data-testid="block-populated">
                        <button type="button" onClick={() => perms.remove && toggleStar(b)} disabled={!perms.remove || starBusy === b.id}
                          aria-pressed={!!b.populated} aria-label={b.populated ? `Unmark ${b.name_en} as Populated` : `Mark ${b.name_en} as Populated`}
                          title={!perms.remove ? (b.populated ? "Populated Block" : "Not marked") : b.populated ? "Populated — click to unmark" : "Click to mark as Populated"}
                          data-testid="block-star" data-starred={b.populated ? "1" : "0"}
                          className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2 py-1 rounded-lg ${perms.remove ? "hover:bg-amber-50" : "cursor-default"} ${b.populated ? "text-amber-600" : "text-gray-300"} disabled:opacity-100`}>
                          <Star size={18} className={b.populated ? "fill-amber-400 text-amber-500" : ""} />
                          {b.populated ? "Populated" : ""}
                        </button>
                      </td>
                      <td className="px-4 py-2.5 text-gray-400 font-mono text-xs">{b.id}</td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        {perms.edit && nameEdit?.id !== b.id && (
                          <button onClick={() => setNameEdit({ id: b.id, value: b.name_en })} data-testid="block-edit"
                            className="text-xs text-[#164FA3] hover:bg-blue-50 px-2 py-1 rounded-lg font-medium inline-flex items-center gap-1">
                            <Pencil size={14} /> Edit
                          </button>
                        )}
                        {perms.remove && (
                          <button onClick={() => removeBlock(b)} data-testid="block-remove" className="text-xs text-red-600 hover:bg-red-50 px-2 py-1 rounded-lg font-medium inline-flex items-center gap-1">
                            <Trash2 size={14} /> Remove
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Normalize a designation name so spelling/spacing/case/punctuation differences
// collapse to the same key — e.g. "Block  President", "block-president" and
// "Block President." all map to "block president". Used to flag likely dupes.
function normDesignation(name) {
  return (name || "")
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")   // punctuation -> space
    .replace(/\s+/g, " ")        // collapse whitespace
    .trim();
}

// Find, review and merge duplicate or synonymous designations into one row.
function MergeDesignations({ onChanged }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fromId, setFromId] = useState("");
  const [intoId, setIntoId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function load() {
    setLoading(true);
    const r = await fetch("/api/designations?stats=1");
    if (r.ok) setItems((await r.json()).designations || []);
    setLoading(false);
  }
  useEffect(() => { load(); }, []);

  // Groups of names that normalize to the same key (likely accidental dupes).
  // NB: this module imports lucide's `Map` icon, which shadows the global Map
  // constructor — so group with a plain object, not `new Map()`.
  const dupeGroups = useMemo(() => {
    const byKey = {};
    for (const d of items) {
      const k = normDesignation(d.name);
      (byKey[k] ||= []).push(d);
    }
    return Object.values(byKey).filter((g) => g.length > 1);
  }, [items]);

  async function merge(from_id, into_id) {
    const from = items.find((d) => d.id === from_id);
    const into = items.find((d) => d.id === into_id);
    if (!from || !into) return;
    if (!confirm(`Merge "${from.name}" into "${into.name}"?\n\nAll ${from.contact_count ?? 0} contact(s) and any calls using "${from.name}" will be moved to "${into.name}", and "${from.name}" will be deleted. This cannot be undone.`)) return;
    setBusy(true); setMessage(""); setError("");
    try {
      const r = await fetch("/api/designations/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from_id, into_id }),
      });
      const d = await r.json();
      if (!r.ok) { setError(d.message || "Merge failed"); return; }
      setMessage(`Merged "${d.merged_from}" into "${d.merged_into}" — moved ${d.moved_contacts} contact(s) and ${d.moved_calls} call(s).`);
      setFromId(""); setIntoId("");
      await load();
      onChanged?.();
    } catch {
      setError("Merge failed — network error.");
    } finally {
      setBusy(false);
    }
  }

  // Pick the busiest row in a group as the natural merge target.
  function targetOf(group) {
    return [...group].sort((a, b) => (b.contact_count ?? 0) - (a.contact_count ?? 0) || a.id - b.id)[0];
  }

  return (
    <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
      <div className="flex items-center gap-3 mb-1">
        <div className="w-9 h-9 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center"><Users size={18} /></div>
        <h2 className="text-lg font-bold text-gray-900">Merge Designations</h2>
      </div>
      <p className="text-sm text-gray-500 mb-4">Collapse duplicate or same-meaning designations into one. Contacts and calls are repointed to the target; the merged-away name is deleted.</p>

      {message && <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl p-3 text-sm mb-4">{message}</div>}
      {error && <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl p-3 text-sm mb-4">{error}</div>}

      {loading ? (
        <div className="text-gray-400 text-sm flex items-center gap-2"><Loader2 size={16} className="animate-spin" /> Loading…</div>
      ) : (
        <>
          {/* Auto-detected likely duplicates */}
          <div className="mb-6">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">Likely duplicates (same name, different spelling/case/spacing)</h3>
            {dupeGroups.length === 0 ? (
              <div className="text-sm text-gray-400">None found — no two designations normalize to the same name.</div>
            ) : (
              <ul className="space-y-3">
                {dupeGroups.map((group, gi) => {
                  const target = targetOf(group);
                  return (
                    <li key={gi} className="border border-amber-200 bg-amber-50/50 rounded-xl p-3">
                      <div className="flex flex-wrap items-center gap-2 mb-2">
                        {group.map((d) => (
                          <span key={d.id} className={`text-xs font-medium px-2 py-1 rounded-lg border ${d.id === target.id ? "bg-[#164FA3] text-white border-[#164FA3]" : "bg-white text-gray-700 border-gray-200"}`}>
                            {d.name} <span className="opacity-70">· {d.contact_count ?? 0}</span>
                          </span>
                        ))}
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs text-gray-500">Keep <b>{target.name}</b>, merge the rest in:</span>
                        <button
                          onClick={() => group.filter((d) => d.id !== target.id).reduce(
                            (p, d) => p.then(() => merge(d.id, target.id)), Promise.resolve()
                          )}
                          disabled={busy}
                          className="text-xs font-semibold bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white px-3 py-1.5 rounded-lg"
                        >
                          Merge {group.length - 1} into “{target.name}”
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Manual merge — for synonyms the normalizer can't catch */}
          <div className="border-t border-gray-100 pt-4">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">Manual merge (for synonyms — different words, same role)</h3>
            <div className="flex items-center gap-2 flex-wrap">
              <select value={fromId} onChange={(e) => setFromId(e.target.value)} className="h-9 px-3 rounded-lg border border-gray-200 text-sm bg-white min-w-[180px]">
                <option value="">Merge this…</option>
                {items.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.contact_count ?? 0})</option>)}
              </select>
              <ChevronRight size={16} className="text-gray-400" />
              <select value={intoId} onChange={(e) => setIntoId(e.target.value)} className="h-9 px-3 rounded-lg border border-gray-200 text-sm bg-white min-w-[180px]">
                <option value="">…into this</option>
                {items.filter((d) => String(d.id) !== String(fromId)).map((d) => <option key={d.id} value={d.id}>{d.name} ({d.contact_count ?? 0})</option>)}
              </select>
              <button
                onClick={() => merge(Number(fromId), Number(intoId))}
                disabled={busy || !fromId || !intoId}
                className="text-xs font-semibold bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white px-4 py-2 rounded-lg"
              >
                {busy ? "Merging…" : "Merge"}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// Lazy-loading tree view: State → Zone → District → Assembly → Block → Member. Top level: the State (plus any Zone not
// yet placed under a State). Click to expand → fetch children (each level in the Excel sequence).
function LocationsTree() {
  const { data: session } = useSession();
  const [zones, setZones] = useState([]); // the tree's root rows (the State)
  const [loading, setLoading] = useState(true);
  const [counts, setCounts] = useState({ state: 0, zone: 0, district: 0, assembly: 0, ward: 0 });
  // Locations replaced by the Excel hierarchy (status 'legacy') are never shown here; records that still point at them
  // are listed in the Location review below.
  const showLegacy = false;
  const [addMsg, setAddMsg] = useState(null);

  // New-location form state
  const [newLocation, setNewLocation] = useState({ type: "zone", name: "", parent_id: "" });
  const [allLocations, setAllLocations] = useState([]); // for parent dropdown + search
  const [adding, setAdding] = useState(false);

  // Search across the whole political-geography master data (all levels)
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();
  const byId = useMemo(() => {
    const m = {};
    allLocations.forEach((l) => { m[l.id] = l; });
    return m;
  }, [allLocations]);
  const pathOf = (node) => {
    const parts = [];
    let p = byId[node.parent_id];
    let guard = 0;
    while (p && guard++ < 10) { parts.unshift(p.name); p = byId[p.parent_id]; }
    return parts.join(" → ");
  };
  const results = useMemo(() => {
    if (!q) return null;
    return allLocations
      .filter((l) => ["state", "zone", "district", "assembly", "ward"].includes(l.type) && !["removed", "legacy"].includes(l.status || "active") && l.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 300);
  }, [q, allLocations]);

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showLegacy]);

  const [treeVersion, setTreeVersion] = useState(0);
  const refresh = async () => {
    setLoading(true);
    setTreeVersion((v) => v + 1); // remount the tree so expanded branches reload fresh data
    // Roots (no type / parent): the State, and any Zone still without a State so nothing is ever hidden.
    const [rootsRes, allRes] = await Promise.all([
      fetch(`/api/locations${showLegacy ? "?include_legacy=1" : ""}`).then((r) => r.json()),
      fetch("/api/locations?all=1").then((r) => r.json()),
    ]);
    const roots = (rootsRes.locations || []).filter((l) => l.type === "state" || l.type === "zone");
    setZones(roots.sort((a, b) => (a.type === "state" ? 0 : 1) - (b.type === "state" ? 0 : 1)));
    const all = allRes.locations || [];
    setAllLocations(all);
    const live = (t) => all.filter((l) => l.type === t && !["removed", "legacy"].includes(l.status || "active")).length;
    setCounts({ state: live("state"), zone: live("zone"), district: live("district"), assembly: live("assembly"), ward: live("ward") });
    setLoading(false);
  };

  const handleAdd = async (e) => {
    e.preventDefault();
    setAdding(true);
    try {
      setAddMsg(null);
      const res = await fetch("/api/locations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // A Zone with no State picked goes under the only State (the server applies the same default).
        body: JSON.stringify({ type: newLocation.type, name: newLocation.name, parent_id: newLocation.parent_id || (newLocation.type === "zone" ? (newLocation.ps || singleStateId(allLocations)) : null) || null }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok) {
        setNewLocation({ ...newLocation, name: "" });
        setAddMsg({ ok: true, text: "Added." });
        refresh();
      } else setAddMsg({ ok: false, text: d.message || "Could not add." });
    } finally { setAdding(false); }
  };

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
      <div className="p-6 border-b border-gray-100 flex items-center justify-between">
        <div className="flex items-center gap-2 text-[#164FA3]">
          <Map size={18} />
          <h2 className="font-bold text-lg">Political Locations</h2>
        </div>
        <div className="flex gap-4 text-xs">
          <Stat label="State"        value={counts.state} />
          <Stat label="Zones"        value={counts.zone} />
          <Stat label="Districts"    value={counts.district} />
          <Stat label="Assemblies"   value={counts.assembly} />
          <Stat label="Blocks"       value={counts.ward} />
        </div>
      </div>

      {/* Add form */}
      <div className="p-6 border-b border-gray-100 bg-gray-50">
        <form onSubmit={handleAdd} className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
          <div>
            <Label>Type</Label>
            <select
              value={newLocation.type}
              onChange={(e) => setNewLocation({ ...newLocation, type: e.target.value, parent_id: "", pz: "", pd: "" })}
              data-testid="loc-add-type"
              className="w-full bg-white border border-gray-200 h-10 rounded-lg px-3 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]"
            >
              <option value="zone">Zone</option>
              <option value="district">District</option>
              <option value="assembly">Assembly (Vidhan Sabha)</option>
              <option value="ward">Block</option>
            </select>
          </div>
          <div className="md:col-span-2">
            <Label>Parent</Label>
            {/* Dependent parent picker: State → Zone → District → Assembly, only the levels this type needs. */}
            <ParentPicker type={newLocation.type} all={allLocations} value={newLocation} onChange={(patch) => setNewLocation((n) => ({ ...n, ...patch }))} />
          </div>
          <div className="md:col-span-1">
            <Label>Name</Label>
            <div className="flex gap-2">
              <input
                value={newLocation.name}
                onChange={(e) => setNewLocation({ ...newLocation, name: e.target.value })}
                required
                placeholder="Location name…"
                className="flex-1 bg-white border border-gray-200 h-10 rounded-lg px-3 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]"
              />
              <button type="submit" disabled={adding} className="bg-[#164FA3] text-white px-3 rounded-lg font-bold hover:bg-blue-800 transition-colors flex items-center gap-1 disabled:opacity-50">
                <Plus size={16} />
              </button>
            </div>
          </div>
        </form>
        {addMsg && <div className={`mt-2 text-xs ${addMsg.ok ? "text-emerald-700" : "text-red-600"}`} data-testid="loc-add-msg">{addMsg.text}</div>}
      </div>
      <div className="px-6 pt-4">
        <HierarchyImport onApplied={refresh} canRemap={isSuperAdmin(session)} />
      </div>

      {/* Search */}
      <div className="px-6 pt-4">
        <div className="relative">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search any location — state, zone, district, assembly, block…"
            className="w-full bg-white border border-gray-200 h-10 rounded-lg pl-9 pr-9 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]"
          />
          {search && (
            <button
              onClick={() => setSearch("")}
              title="Clear"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded"
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {/* Tree, or flat search results */}
      <div className="p-4 max-h-[600px] overflow-auto">
        {loading ? (
          <div className="py-8 text-center text-gray-400"><Loader2 className="inline animate-spin" /></div>
        ) : results !== null ? (
          results.length === 0 ? (
            <div className="py-8 text-center text-gray-400">No locations match “{search.trim()}”.</div>
          ) : (
            <>
              <div className="px-2 pb-2 text-xs text-gray-400">
                {results.length}{results.length === 300 ? "+" : ""} match{results.length === 1 ? "" : "es"}
              </div>
              <ul className="divide-y divide-gray-100">
                {results.map((l) => {
                  const path = pathOf(l);
                  return (
                    <li key={l.id} className="flex items-center gap-2 py-2 px-2 rounded-lg hover:bg-blue-50">
                      <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full shrink-0 ${TYPE_COLOR[l.type]}`}>
                        {TYPE_LABEL[l.type]}
                      </span>
                      <span className="font-medium text-gray-800 shrink-0">{l.name}</span>
                      {path && <span className="text-xs text-gray-400 truncate">in {path}</span>}
                      <span className="ml-auto text-xs text-gray-400 bg-gray-100 px-2 py-1 rounded shrink-0">ID: {l.id}</span>
                    </li>
                  );
                })}
              </ul>
            </>
          )
        ) : zones.length === 0 ? (
          <div className="py-8 text-center text-gray-400">No locations yet. Import the Excel hierarchy or add a Zone above.</div>
        ) : (
          <>
          <ul key={treeVersion}>
            {zones.map((z) => <TreeNode key={z.id} node={z} depth={0} onChanged={refresh} showLegacy={showLegacy} />)}
          </ul>
          </>
        )}
      </div>
    </div>
  );
}

// State → Zone → District → Assembly → Block → Member (the Excel hierarchy; a Member is a contact of the Block).
const CHILD_TYPE = {
  state: "zone",
  zone: "district",
  district: "assembly",
  assembly: "ward",
  ward: "member",
};

// The only live State's id ("" when there are none or several).
function singleStateId(all) {
  const st = (all || []).filter((l) => l.type === "state" && !["removed", "legacy"].includes(l.status || "active"));
  return st.length === 1 ? String(st[0].id) : "";
}

// DB type keys stay 'ward'/'booth' — only the display labels changed.
const TYPE_LABEL = {
  state: "State",
  zone: "Zone",
  district: "District",
  assembly: "Assembly",
  ward: "Block",
  booth: "Polling Station",
  member: "Member",
};

const TYPE_COLOR = {
  state:     "bg-slate-800 text-white",
  zone:      "bg-[#164FA3] text-white",
  district:  "bg-emerald-100 text-emerald-800",
  assembly:  "bg-amber-100 text-amber-800",
  ward:      "bg-purple-100 text-purple-800",
  booth:     "bg-pink-100 text-pink-800",
  member:    "bg-gray-100 text-gray-700",
};

const REGION_COLOR = { North: "bg-blue-50 text-blue-700 border-blue-200", Central: "bg-teal-50 text-teal-700 border-teal-200", South: "bg-amber-50 text-amber-800 border-amber-200" };

function isValidParent(childType, parentType) {
  const allowed = {
    zone:      "state",
    district:  "zone",
    assembly:  "district",
    ward:      "assembly",
    booth:     "ward",
  };
  return allowed[childType] === parentType;
}

const PARENT_TYPE = {
  zone: "state",
  district: "zone",
  assembly: "district",
  ward: "assembly",
  booth: "ward",
};

function TreeNode({ node, depth, onChanged, showLegacy = false }) {
  const [expanded, setExpanded] = useState(false);
  const [children, setChildren] = useState(null);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(node.name);
  const [editParent, setEditParent] = useState(node.parent_id || "");
  const isAssembly = node.type === "assembly";
  const [editCategory, setEditCategory] = useState(node.reservation_category || "");
  const [parentOptions, setParentOptions] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [members, setMembers] = useState(null); // Block → { total, list }
  const childType = CHILD_TYPE[node.type];
  const parentType = PARENT_TYPE[node.type];

  const toggle = async () => {
    if (editing) return;
    if (!childType) return; // leaf
    if (expanded) { setExpanded(false); return; }
    if (children == null) {
      setLoading(true);
      const lg = showLegacy ? "&include_legacy=1" : "";
      if (node.type === "ward") {
        // Block → its Members (contacts saved with this Block), read-only.
        const r = await fetch(`/api/locations/members?block_id=${node.id}`, { cache: "no-store" });
        const d = r.ok ? await r.json() : { members: [], total: 0 };
        setMembers({ total: d.total || 0, list: d.members || [] });
        setChildren([]);
        setLoading(false);
        setExpanded(true);
        return;
      }
      // A State lists its Zones, a Zone its Districts, …; each level in the Excel sequence (sort_order).
      const r = await fetch(node.type === "zone" ? `/api/locations?type=district&zone_id=${node.id}${lg}` : `/api/locations?parent_id=${node.id}${lg}`);
      if (r.ok) setChildren(((await r.json()).locations || []).filter((c) => node.type !== "state" || c.type === "zone"));
      setLoading(false);
    }
    setExpanded(true);
  };

  async function openEdit(e) {
    e.stopPropagation();
    setEditName(node.name);
    setEditParent(node.parent_id || "");
    setEditCategory(node.reservation_category || "");
    setError("");
    if (parentType) {
      const r = await fetch(`/api/locations?type=${parentType}`);
      if (r.ok) setParentOptions((await r.json()).locations || []);
    }
    setEditing(true);
  }

  async function saveEdit(e) {
    e.stopPropagation();
    setBusy(true); setError("");
    const r = await fetch(`/api/locations/${node.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: editName, ...(parentType ? { parent_id: editParent || null } : {}), ...(isAssembly ? { reservation_category: editCategory } : {}) }),
    });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (r.ok) { setEditing(false); onChanged(); }
    else setError(d.message || "Update failed");
  }

  async function del(e) {
    e.stopPropagation();
    if (!confirm(`Delete "${node.name}"?`)) return;
    setBusy(true); setError("");
    const r = await fetch(`/api/locations/${node.id}`, { method: "DELETE" });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (r.ok) onChanged();
    else setError(d.message || "Delete failed");
  }

  return (
    <li>
      <div
        onClick={toggle}
        className={`group flex items-center gap-2 py-2 px-2 rounded-lg cursor-pointer hover:bg-blue-50 ${childType ? "" : "cursor-default hover:bg-gray-50"}`}
        style={{ paddingLeft: `${depth * 20 + 8}px` }}
      >
        {childType ? (
          expanded ? <ChevronDown size={16} className="text-gray-400 shrink-0" /> : <ChevronRight size={16} className="text-gray-400 shrink-0" />
        ) : (
          <span className="w-4 shrink-0" />
        )}
        <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full shrink-0 ${TYPE_COLOR[node.type]}`}>
          {TYPE_LABEL[node.type]}
        </span>
        {!editing ? (
          <>
            {node.sort_order != null && node.type !== "booth" && <span className="text-[11px] tabular-nums text-gray-400 w-6 text-right shrink-0" title="Sequence (Excel)">{node.sort_order}</span>}
            <span className="font-medium text-gray-800">{node.name}</span>
            {node.type === "zone" && node.region && <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${REGION_COLOR[node.region] || "bg-gray-50 text-gray-600 border-gray-200"}`} data-testid="loc-region">{node.region}</span>}
            {isAssembly && node.reservation_category && (
              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-violet-50 text-violet-700 border border-violet-100" title="Reservation category">{ASSEMBLY_CATEGORY_LABEL[node.reservation_category] || node.reservation_category}</span>
            )}
            <span className="ml-auto flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
              <button onClick={openEdit} title={parentType ? "Rename / move to another parent" : "Rename"} className="p-1.5 text-gray-400 hover:text-[#164FA3] hover:bg-blue-100 rounded-lg"><Pencil size={13} /></button>
              {node.type !== "state" && <button onClick={del} disabled={busy} title="Delete" className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg disabled:opacity-50"><Trash2 size={13} /></button>}
            </span>
            {loading && <Loader2 size={14} className="animate-spin text-gray-400" />}
          </>
        ) : (
          <span className="flex items-center gap-2 flex-1 flex-wrap" onClick={(e) => e.stopPropagation()}>
            <input value={editName} onChange={(e) => setEditName(e.target.value)} autoFocus className="border border-gray-300 rounded-lg px-2 py-1 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]" />
            {parentType && (
              <select value={editParent} onChange={(e) => setEditParent(e.target.value)} className="border border-gray-300 rounded-lg px-2 py-1 text-sm bg-white">
                <option value="">— {TYPE_LABEL[parentType]} —</option>
                {parentOptions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            )}
            {isAssembly && (
              <select value={editCategory} onChange={(e) => setEditCategory(e.target.value)} title="Reservation category" className="border border-gray-300 rounded-lg px-2 py-1 text-sm bg-white">
                <option value="">— Category —</option>
                {ASSEMBLY_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            )}
            <button onClick={saveEdit} disabled={busy || !editName.trim()} className="p-1.5 text-emerald-600 hover:bg-emerald-50 rounded-lg disabled:opacity-50"><Check size={15} /></button>
            <button onClick={(e) => { e.stopPropagation(); setEditing(false); }} className="p-1.5 text-gray-400 hover:bg-gray-100 rounded-lg"><X size={15} /></button>
            {error && <span className="text-xs text-red-600">{error}</span>}
          </span>
        )}
      </div>
      {!editing && error && (
        <div className="text-xs text-red-600" style={{ paddingLeft: `${depth * 20 + 32}px` }}>{error}</div>
      )}
      {expanded && children && children.length > 0 && (
        <ul>{children.map((c) => <TreeNode key={c.id} node={c} depth={depth + 1} onChanged={onChanged} showLegacy={showLegacy} />)}</ul>
      )}
      {expanded && node.type === "ward" && members && (
        <div data-testid="loc-members" style={{ paddingLeft: `${(depth + 1) * 20 + 8}px` }}>
          {members.list.length === 0 ? (
            <div className="text-xs text-gray-400 italic py-1">No members (no contact is saved with this Block).</div>
          ) : (
            <ul>
              {members.list.map((m) => (
                <li key={m.id} className="flex items-center gap-2 py-1 px-2 text-sm" data-testid="loc-member">
                  <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full shrink-0 ${TYPE_COLOR.member}`}>{TYPE_LABEL.member}</span>
                  <span className="text-gray-800">{m.name || "—"}</span>
                  {m.designation && <span className="text-xs text-gray-500">{m.designation}</span>}
                  {m.phone && <span className="text-xs text-gray-400 tabular-nums">{m.phone}</span>}
                  <span className="ml-auto text-xs text-gray-400">#{m.id}</span>
                </li>
              ))}
            </ul>
          )}
          {members.total > members.list.length && (
            <div className="text-[11px] text-gray-400 py-1" data-testid="loc-members-more">Showing {members.list.length} of {members.total.toLocaleString("en-IN")} members.</div>
          )}
        </div>
      )}
      {expanded && node.type !== "ward" && children && children.length === 0 && (
        <div className="text-xs text-gray-400 italic" style={{ paddingLeft: `${(depth + 1) * 20 + 8}px` }}>
          No {TYPE_LABEL[childType]?.toLowerCase()}s.
        </div>
      )}
    </li>
  );
}

function Label({ children }) {
  return <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-1">{children}</label>;
}

function Stat({ label, value }) {
  return (
    <div className="text-center">
      <div className="font-bold text-gray-900 text-base leading-tight">{value}</div>
      <div className="text-[10px] uppercase tracking-wide text-gray-500 font-semibold mt-0.5">{label}</div>
    </div>
  );
}

// Parent for a new location, chosen level by level so only related locations are offered:
// Zone → its State; District → State, then that State's Zone; Assembly → State, Zone, then that Zone's District;
// Block → State, Zone, District, then that District's Assembly. The State is pre-selected when there is only one.
function ParentPicker({ type, all, value, onChange }) {
  const live = (l) => !["removed", "legacy"].includes(l.status || "active");
  const states = all.filter((l) => l.type === "state" && live(l));
  const ps = String(value.ps || (states.length === 1 ? states[0].id : ""));
  const zones = all.filter((l) => l.type === "zone" && live(l) && (!states.length || String(l.parent_id) === ps));
  const byId = Object.fromEntries(all.map((l) => [l.id, l]));
  const zoneOf = (d) => { const p = byId[d.parent_id]; return p?.type === "zone" ? p.id : null; };
  const districts = all.filter((l) => l.type === "district" && live(l) && String(zoneOf(l)) === String(value.pz || ""));
  const assemblies = all.filter((l) => l.type === "assembly" && live(l) && String(l.parent_id) === String(value.pd || ""));
  const cls = "w-full bg-white border border-gray-200 h-10 rounded-lg px-3 text-sm outline-none focus:ring-2 focus:ring-[#164FA3] disabled:opacity-50";
  const cols = { zone: "grid-cols-1", district: "grid-cols-2", assembly: "grid-cols-3", ward: "grid-cols-4" }[type] || "grid-cols-3";
  return (
    <div className={`grid ${cols} gap-2`} data-testid="loc-parent-picker">
      <select className={cls} value={ps} data-testid="loc-parent-state"
        onChange={(e) => onChange({ ps: e.target.value, pz: "", pd: "", parent_id: type === "zone" ? e.target.value : "" })}>
        <option value="">State…</option>
        {states.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
      </select>
      {type !== "zone" && (
        <select className={cls} value={value.pz || ""} disabled={states.length > 0 && !ps} data-testid="loc-parent-zone"
          onChange={(e) => onChange({ pz: e.target.value, pd: "", parent_id: type === "district" ? e.target.value : "" })}>
          <option value="">Zone…</option>
          {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
        </select>
      )}
      {type !== "zone" && type !== "district" && (
        <select className={cls} value={value.pd || ""} disabled={!value.pz} data-testid="loc-parent-district"
          onChange={(e) => onChange({ pd: e.target.value, parent_id: type === "assembly" ? e.target.value : "" })}>
          <option value="">District…</option>
          {districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      )}
      {type === "ward" && (
        <select className={cls} value={value.parent_id || ""} disabled={!value.pd} data-testid="loc-parent-assembly"
          onChange={(e) => onChange({ parent_id: e.target.value })}>
          <option value="">Assembly…</option>
          {assemblies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      )}
    </div>
  );
}
