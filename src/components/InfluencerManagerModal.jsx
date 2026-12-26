"use client";

import { useEffect, useMemo, useState } from "react";
import { X, UserCog, Loader2, Search, Pencil, Trash2, Plus, Check } from "lucide-react";
import Avatar from "@/components/Avatar";

// Influencer Dashboard → "Create Influencer Manager". Make an existing PERSON — a login user or any contact already in the
// system — an Influencer Manager and allocate whole Vidhan Sabhas to them: every influencer in those assemblies (now and later)
// belongs to that manager. One manager per Vidhan Sabha — picking one held by another manager moves it. A manager who can log
// in sees only those influencers. Data: /api/influencers/managers (people are searched on the server, across all contacts).
const BRAND = "#164FA3";
const roleText = (r) => String(r || "").replace(/_/g, " ");

// `assembly` (optional): open straight on that Vidhan Sabha — Influencers → Assembly-wise table → "Create Manager". The
// assembly is pre-selected and its influencers are suggested; if it already has a manager, that manager opens for editing.
export default function InfluencerManagerModal({ onClose, onChanged, assembly = null }) {
  const [data, setData] = useState(null);          // { managers, assemblies }
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  // null = list view; { manager_id|null, person|null, assembly_ids:Set, isNew }
  const [editing, setEditing] = useState(null);
  const [asmQ, setAsmQ] = useState("");
  // person search (server-side)
  const [userQ, setUserQ] = useState("");
  const [userOpen, setUserOpen] = useState(false);
  const [people, setPeople] = useState([]);
  const [searching, setSearching] = useState(false);

  async function load() {
    setErr("");
    try {
      const r = await fetch("/api/influencers/managers", { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not load Influencer Managers.");
      setData(d);
    } catch (e) { setErr(e.message); }
  }
  useEffect(() => { load(); }, []);
  // Escape closes; the page behind is locked so a touch scroll (iPad / phone) moves the popup, never the page under it.
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose?.(); };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [onClose]);
  const [presetDone, setPresetDone] = useState(false);
  useEffect(() => {
    if (!data || presetDone || !assembly) return;
    setPresetDone(true);
    const held = (data.assemblies || []).find((x) => x.id === Number(assembly.id));
    const existing = held?.manager_id ? (data.managers || []).find((m) => m.id === held.manager_id) : null;
    if (existing) { startEdit(existing); return; }
    setMsg(""); setErr(""); setUserQ(""); setAsmQ("");
    setEditing({ manager_id: null, person: null, assembly_ids: new Set([Number(assembly.id)]), isNew: true });
    setUserOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, assembly, presetDone]);

  useEffect(() => {
    const q = userQ.trim();
    const asmId = assembly ? Number(assembly.id) : null;
    // With no text yet, the manager screen opened for a Vidhan Sabha suggests that assembly's influencers.
    if (!userOpen || (q.length < 2 && !(q.length === 0 && asmId))) { setPeople([]); setSearching(false); return undefined; }
    let alive = true;
    setSearching(true);
    const t = setTimeout(() => {
      fetch(`/api/influencers/managers?q=${encodeURIComponent(q)}${asmId ? `&assembly_id=${asmId}` : ""}`, { cache: "no-store" })
        .then((r) => r.json().catch(() => ({})))
        .then((d) => { if (alive) setPeople(d.people || []); })
        .catch(() => { if (alive) setPeople([]); })
        .finally(() => { if (alive) setSearching(false); });
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [userQ, userOpen, assembly]);

  const assemblies = useMemo(() => {
    const q = asmQ.trim().toLowerCase();
    return (data?.assemblies || []).filter((a) => !q || `${a.name} ${a.zone || ""} ${a.district || ""} ${a.manager || ""}`.toLowerCase().includes(q));
  }, [data, asmQ]);

  function startNew() {
    setMsg(""); setErr(""); setUserQ(""); setAsmQ(""); setPeople([]); setUserOpen(false);
    setEditing({ manager_id: null, person: null, assembly_ids: new Set(), isNew: true });
  }
  function startEdit(m) {
    setMsg(""); setErr(""); setAsmQ("");
    setEditing({ manager_id: m.id, person: m, assembly_ids: new Set(m.assemblies.map((a) => a.id)), isNew: false });
  }
  function pickPerson(p) {
    // A person who is already a manager: continue with their existing allocation.
    const existing = p.manager_id ? (data?.managers || []).find((m) => m.id === p.manager_id) : null;
    setEditing((e) => ({
      ...e, person: p, manager_id: existing ? existing.id : null,
      assembly_ids: existing ? new Set(existing.assemblies.map((a) => a.id)) : e.assembly_ids,
    }));
    setUserOpen(false); setUserQ("");
  }
  function toggle(id) {
    setEditing((e) => { const s = new Set(e.assembly_ids); if (s.has(id)) s.delete(id); else s.add(id); return { ...e, assembly_ids: s }; });
  }
  function selectVisible(on) {
    setEditing((e) => { const s = new Set(e.assembly_ids); for (const a of assemblies) { if (on) s.add(a.id); else s.delete(a.id); } return { ...e, assembly_ids: s }; });
  }

  async function save() {
    if (!editing?.manager_id && !editing?.person) { setErr("Choose the person to make Influencer Manager."); return; }
    setBusy(true); setErr(""); setMsg("");
    try {
      const p = editing.person || {};
      const body = editing.manager_id
        ? { manager_id: editing.manager_id }
        : p.influencer_id ? { influencer_id: p.influencer_id } : (p.user_id ? { user_id: p.user_id } : { contact_id: p.contact_id });
      const r = await fetch("/api/influencers/managers", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, assembly_ids: [...editing.assembly_ids] }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not save.");
      onChanged?.(d.message);
      // Opened for one Vidhan Sabha (Assembly-wise table): done — close and let the page confirm it.
      if (assembly) { onClose?.(); return; }
      setMsg(d.message); setEditing(null); await load();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }

  async function remove(m) {
    if (!window.confirm(`Remove ${m.name} as Influencer Manager? Their ${m.assemblies.length} Vidhan Sabha(s) will become unallocated. Influencers are not changed.`)) return;
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await fetch(`/api/influencers/managers?id=${m.id}`, { method: "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not remove.");
      setMsg(d.message); await load(); onChanged?.(d.message);
      return true;
    } catch (e) { setErr(e.message); return false; } finally { setBusy(false); }
  }

  const sub = (p) => [p.username && p.name !== p.username ? p.username : null, p.role ? roleText(p.role) : null, p.assembly || null, p.phone || null]
    .filter(Boolean).join(" · ");

  return (
    // Fits the visible screen on every device (dvh — iPad / phone toolbars included): the header with the close button and the
    // action buttons always stay on screen and only the middle scrolls. Tapping outside the popup closes it.
    <div className="fixed inset-0 z-[70] bg-black/40 flex items-center justify-center p-3" data-testid="im-modal"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose?.(); }}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-3xl flex flex-col max-h-[calc(100vh-24px)] overflow-hidden"
        style={{ maxHeight: "calc(100dvh - 24px)" }}>
        <div className="flex items-center gap-3 px-5 py-4 border-b border-gray-100 shrink-0">
          <span className="w-9 h-9 rounded-lg flex items-center justify-center text-white" style={{ background: BRAND }}><UserCog size={18} /></span>
          <div className="min-w-0">
            <h2 className="font-bold text-gray-900">Influencer Managers</h2>
            <p className="text-xs text-gray-500">Make a person (user or contact) an Influencer Manager and allocate Vidhan Sabhas. With a login, they see and manage only the influencers of those Vidhan Sabhas.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" data-testid="im-close" className="ml-auto -mr-2 p-2 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100"><X size={22} /></button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto overscroll-contain flex-1 min-h-0">
          {err && <p className="text-sm text-red-600" data-testid="im-error">{err}</p>}
          {msg && <p className="text-sm text-emerald-700" data-testid="im-msg">{msg}</p>}
          {!data && !err && <div className="py-10 flex justify-center text-gray-400"><Loader2 className="animate-spin" size={20} /></div>}

          {data && !editing && (
            <>
              <button type="button" onClick={startNew} data-testid="im-new"
                className="inline-flex items-center gap-2 h-9 px-3 rounded-lg text-white text-sm font-semibold" style={{ background: BRAND }}>
                <Plus size={16} /> New Influencer Manager
              </button>
              {data.managers.length === 0 ? (
                <p className="text-sm text-gray-400">No Influencer Managers yet.</p>
              ) : (
                <div className="divide-y divide-gray-100 border border-gray-100 rounded-xl">
                  {data.managers.map((m) => (
                    <div key={m.id} className="p-3 flex flex-wrap items-start gap-3" data-testid="im-row">
                      <Avatar name={m.name} src={m.photo_url} size={36} className="bg-[#164FA3]/10 shrink-0" textClassName="text-[#164FA3] text-xs" />
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-gray-900">{m.name}
                          <span className="text-xs font-normal text-gray-400 capitalize"> · {m.influencer_id ? `influencer${m.can_login ? ` · login ${m.username || ""}` : " · no login"}` : m.can_login ? `${m.username || ""}${m.role ? ` · ${roleText(m.role)}` : ""}` : "contact · no login"}{m.is_active ? "" : " · inactive"}</span></div>
                        <div className="text-xs text-gray-500 mb-1.5">{m.assemblies.length} Vidhan Sabha{m.assemblies.length === 1 ? "" : "s"} · {m.influencers} influencer{m.influencers === 1 ? "" : "s"}</div>
                        <div className="flex flex-wrap gap-1">
                          {m.assemblies.length ? m.assemblies.map((a) => (
                            <span key={a.id} className="text-[11px] px-2 py-0.5 rounded-full bg-blue-50 text-[#164FA3]">{a.name} ({a.influencers})</span>
                          )) : <span className="text-[11px] text-gray-400 italic">No Vidhan Sabha allocated</span>}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button type="button" onClick={() => startEdit(m)} disabled={busy} data-testid="im-edit" className="inline-flex items-center gap-1 text-xs font-semibold text-[#164FA3] hover:underline"><Pencil size={13} /> Allocate</button>
                        <button type="button" onClick={() => remove(m)} disabled={busy} data-testid="im-remove" className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 hover:underline"><Trash2 size={13} /> Remove</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {data && editing && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">Person</label>
                {editing.isNew ? (
                  <div className="relative">
                    {editing.person && !userOpen ? (
                      <div className="flex items-center gap-2 min-h-11 px-2.5 py-1.5 rounded-lg border border-[#164FA3] bg-blue-50/40" data-testid="im-user-picked">
                        <Avatar name={editing.person.name} src={editing.person.photo_url} size={28} className="bg-[#164FA3]/10 shrink-0" textClassName="text-[#164FA3] text-[10px]" />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-semibold text-gray-900 truncate">{editing.person.name}</div>
                          <div className="text-[11px] text-gray-500 truncate capitalize">{sub(editing.person)}{editing.person.can_login === false ? " · no login" : ""}</div>
                        </div>
                        <button type="button" onClick={() => { setUserOpen(true); setUserQ(""); }} className="text-xs font-semibold text-[#164FA3] hover:underline">Change</button>
                      </div>
                    ) : (
                      <div className="relative">
                        <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
                        <input value={userQ} autoFocus onChange={(e) => { setUserQ(e.target.value); setUserOpen(true); }} onFocus={() => setUserOpen(true)}
                          placeholder="Type a name or mobile (users, contacts, influencers)…" data-testid="im-user-search"
                          className="w-full h-10 pl-8 pr-8 rounded-lg border border-gray-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#164FA3]/40 focus:border-[#164FA3]" />
                        {searching && <Loader2 size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 animate-spin text-gray-400" />}
                      </div>
                    )}
                    {userOpen && (userQ.trim().length >= 1 || assembly) && (
                      <>
                        <div className="fixed inset-0 z-10" onClick={() => setUserOpen(false)} />
                        <div className="absolute z-20 mt-1 w-full max-h-72 overflow-y-auto bg-white border border-gray-200 rounded-xl shadow-lg" data-testid="im-user-suggestions">
                          {userQ.trim().length === 1 ? (
                            <div className="px-3 py-3 text-sm text-gray-400">Type at least 2 letters…</div>
                          ) : searching && people.length === 0 ? (
                            <div className="px-3 py-3 text-sm text-gray-400">Searching…</div>
                          ) : people.length === 0 ? (
                            <div className="px-3 py-3 text-sm text-gray-400">{userQ.trim() ? `No user, contact or influencer matches “${userQ}”.` : "No influencers in this Vidhan Sabha yet — type a name or mobile to search everyone."}</div>
                          ) : people.map((p) => (
                            <button type="button" key={`${p.kind}-${p.influencer_id || p.user_id || p.contact_id}`} data-testid="im-user-option" onClick={() => pickPerson(p)}
                              className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-blue-50">
                              <Avatar name={p.name} src={p.photo_url} size={28} className="bg-[#164FA3]/10 shrink-0" textClassName="text-[#164FA3] text-[10px]" />
                              <span className="min-w-0 flex-1">
                                <span className="block text-sm font-medium text-gray-900 truncate">{p.name}</span>
                                <span className="block text-[11px] text-gray-500 truncate capitalize">{sub(p)}</span>
                              </span>
                              <span className={`shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded ${p.kind === "influencer" ? "bg-violet-50 text-violet-700" : p.can_login ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-500"}`}>{p.kind === "influencer" ? "Influencer" : p.can_login ? "User" : "Contact"}</span>
                              {p.manager_id && <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700">Manager</span>}
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                    {editing.person && editing.person.can_login === false && !userOpen && (
                      <p className="text-[11px] text-amber-700 mt-1">This contact has no login — they will be shown as the manager, but cannot open the app until a login user is linked to them.</p>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-2.5" data-testid="im-person">
                    <Avatar name={editing.person?.name} src={editing.person?.photo_url} size={40} className="bg-[#164FA3]/10 border border-gray-200 shrink-0" textClassName="text-[#164FA3] text-xs" />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-gray-900 truncate">{editing.person?.name}</div>
                      {editing.person?.phone && <div className="text-[11px] text-gray-500">{editing.person.phone}</div>}
                    </div>
                  </div>
                )}
              </div>

              <div>
                <div className="flex flex-wrap items-center gap-2 mb-1.5">
                  <label className="text-xs font-semibold text-gray-600">Allocate Vidhan Sabhas</label>
                  <span className="text-xs text-[#164FA3] font-semibold" data-testid="im-count">{editing.assembly_ids.size} selected</span>
                  <button type="button" onClick={() => selectVisible(true)} className="ml-auto text-xs text-[#164FA3] hover:underline">Select all{asmQ ? " shown" : ""}</button>
                  <button type="button" onClick={() => selectVisible(false)} className="text-xs text-gray-500 hover:underline">Clear{asmQ ? " shown" : ""}</button>
                </div>
                <div className="relative mb-1.5">
                  <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input value={asmQ} onChange={(e) => setAsmQ(e.target.value)} placeholder="Search Vidhan Sabha, zone, district or manager" data-testid="im-asm-search"
                    className="w-full h-9 pl-7 pr-2 rounded-lg border border-gray-200 text-sm" />
                </div>
                <div className="max-h-72 overflow-y-auto border border-gray-100 rounded-xl divide-y divide-gray-50">
                  {assemblies.map((a) => {
                    const other = a.manager_id != null && a.manager_id !== editing.manager_id;
                    const on = editing.assembly_ids.has(a.id);
                    return (
                      <label key={a.id} className={`flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-gray-50 ${on ? "bg-blue-50/50" : ""}`} data-testid="im-asm">
                        <input type="checkbox" checked={on} onChange={() => toggle(a.id)} className="accent-[#164FA3]" />
                        <span className="font-medium text-gray-900">{a.name}</span>
                        <span className="text-xs text-gray-400">{[a.zone, a.district].filter(Boolean).join(" · ")}</span>
                        <span className="ml-auto text-xs text-gray-500">{a.influencers} influencer{a.influencers === 1 ? "" : "s"}</span>
                        {other && <span className={`text-[10px] px-1.5 py-0.5 rounded ${on ? "bg-amber-100 text-amber-800" : "bg-gray-100 text-gray-500"}`}>{on ? `moves from ${a.manager}` : `Manager: ${a.manager}`}</span>}
                      </label>
                    );
                  })}
                  {assemblies.length === 0 && <p className="px-3 py-4 text-sm text-gray-400">No Vidhan Sabha matches.</p>}
                </div>
              </div>

              <div className="sticky bottom-0 -mx-5 -mb-5 px-5 py-3 bg-white border-t border-gray-100 flex items-center justify-end gap-2">
                {editing.manager_id && (
                  <button type="button" disabled={busy} data-testid="im-remove-current"
                    onClick={async () => {
                      const m = (data?.managers || []).find((x) => x.id === editing.manager_id);
                      if (!m) return;
                      if (!(await remove(m))) return;
                      if (assembly) onClose?.(); else setEditing(null);
                    }}
                    className="mr-auto inline-flex items-center gap-1 h-9 px-3 rounded-lg text-sm font-semibold text-red-600 hover:bg-red-50"><Trash2 size={14} /> Remove manager</button>
                )}
                <button type="button" onClick={() => { if (assembly) onClose?.(); else { setEditing(null); setErr(""); } }} disabled={busy} className="h-9 px-3 rounded-lg border border-gray-300 text-sm font-semibold text-gray-700">Back</button>
                <button type="button" onClick={save} disabled={busy} data-testid="im-save"
                  className="inline-flex items-center gap-2 h-9 px-4 rounded-lg text-white text-sm font-semibold disabled:opacity-60" style={{ background: BRAND }}>
                  {busy && <Loader2 size={14} className="animate-spin" />} {editing.isNew && !editing.manager_id ? "Create Influencer Manager" : "Save allocation"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
