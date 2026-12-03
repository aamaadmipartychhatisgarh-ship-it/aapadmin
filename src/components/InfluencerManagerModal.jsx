"use client";

import { useEffect, useMemo, useState } from "react";
import { X, UserCog, Loader2, Search, Pencil, Trash2, Plus, Check } from "lucide-react";
import Avatar from "@/components/Avatar";

// Influencer Dashboard → "Create Influencer Manager". Make an EXISTING user an Influencer Manager and allocate whole Vidhan
// Sabhas to them: every influencer in those assemblies (now and later) belongs to that manager, who then sees only those
// influencers. One manager per Vidhan Sabha — picking one held by another manager moves it. Data: /api/influencers/managers.
const BRAND = "#164FA3";

export default function InfluencerManagerModal({ onClose, onChanged }) {
  const [data, setData] = useState(null);          // { managers, users, assemblies }
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null);     // null = list view; { user_id, assembly_ids:Set, isNew }
  const [userQ, setUserQ] = useState("");
  const [asmQ, setAsmQ] = useState("");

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

  const managerIds = useMemo(() => new Set((data?.managers || []).map((m) => m.user_id)), [data]);
  // Type-to-search suggestions: username, role, the linked contact's name or mobile — every word must match somewhere.
  const users = useMemo(() => {
    const words = userQ.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = (data?.users || []).filter((u) => {
      const hay = `${u.username} ${String(u.role || "").replace(/_/g, " ")} ${u.name || ""} ${u.phone || ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    // Best matches first: username / name starting with the query, then the rest.
    const q = words[0] || "";
    const rank = (u) => (q && (u.username.toLowerCase().startsWith(q) || String(u.name || "").toLowerCase().startsWith(q)) ? 0 : 1);
    return list.sort((a, b) => rank(a) - rank(b) || a.username.localeCompare(b.username)).slice(0, 50);
  }, [data, userQ]);
  const [userOpen, setUserOpen] = useState(false);
  const pickedUser = editing?.isNew && editing.user_id ? (data?.users || []).find((u) => u.id === Number(editing.user_id)) : null;
  const assemblies = useMemo(() => {
    const q = asmQ.trim().toLowerCase();
    return (data?.assemblies || []).filter((a) => !q || `${a.name} ${a.district || ""} ${a.manager || ""}`.toLowerCase().includes(q));
  }, [data, asmQ]);

  function startNew() { setMsg(""); setErr(""); setUserQ(""); setAsmQ(""); setUserOpen(false); setEditing({ user_id: "", assembly_ids: new Set(), isNew: true }); }
  function startEdit(m) { setMsg(""); setErr(""); setAsmQ(""); setEditing({ user_id: m.user_id, assembly_ids: new Set(m.assemblies.map((a) => a.id)), isNew: false }); }
  function toggle(id) {
    setEditing((e) => { const s = new Set(e.assembly_ids); if (s.has(id)) s.delete(id); else s.add(id); return { ...e, assembly_ids: s }; });
  }
  function selectVisible(on) {
    setEditing((e) => { const s = new Set(e.assembly_ids); for (const a of assemblies) { if (on) s.add(a.id); else s.delete(a.id); } return { ...e, assembly_ids: s }; });
  }

  async function save() {
    if (!editing?.user_id) { setErr("Choose the user to make Influencer Manager."); return; }
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await fetch("/api/influencers/managers", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: Number(editing.user_id), assembly_ids: [...editing.assembly_ids] }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not save.");
      setMsg(d.message); setEditing(null); await load(); onChanged?.();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }

  async function remove(m) {
    if (!window.confirm(`Remove ${m.username} as Influencer Manager? Their ${m.assemblies.length} Vidhan Sabha(s) will become unallocated. Influencers are not changed.`)) return;
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await fetch(`/api/influencers/managers?user_id=${m.user_id}`, { method: "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not remove.");
      setMsg(d.message); await load(); onChanged?.();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }

  const editUser = editing && !editing.isNew ? (data?.users || []).find((u) => u.id === Number(editing.user_id)) : null;

  return (
    <div className="fixed inset-0 z-[70] bg-black/40 flex items-start sm:items-center justify-center p-3 overflow-y-auto" data-testid="im-modal">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-3xl my-6">
        <div className="flex items-center gap-3 px-5 py-4 border-b border-gray-100">
          <span className="w-9 h-9 rounded-lg flex items-center justify-center text-white" style={{ background: BRAND }}><UserCog size={18} /></span>
          <div className="min-w-0">
            <h2 className="font-bold text-gray-900">Influencer Managers</h2>
            <p className="text-xs text-gray-500">Make a user an Influencer Manager and allocate Vidhan Sabhas. They see and manage only the influencers of those Vidhan Sabhas.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="ml-auto text-gray-400 hover:text-gray-700"><X size={20} /></button>
        </div>

        <div className="p-5 space-y-4">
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
                    <div key={m.user_id} className="p-3 flex flex-wrap items-start gap-3" data-testid="im-row">
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-gray-900">{m.username} <span className="text-xs font-normal text-gray-400 capitalize">· {String(m.role || "").replace(/_/g, " ")}{m.is_active ? "" : " · inactive"}</span></div>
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
                <label className="block text-xs font-semibold text-gray-600 mb-1">User</label>
                {editing.isNew ? (
                  <div className="relative">
                    {pickedUser && !userOpen ? (
                      <div className="flex items-center gap-2 h-11 px-2.5 rounded-lg border border-[#164FA3] bg-blue-50/40" data-testid="im-user-picked">
                        <Avatar name={pickedUser.name || pickedUser.username} src={pickedUser.photo_url} size={28} className="bg-[#164FA3]/10 shrink-0" textClassName="text-[#164FA3] text-[10px]" />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-semibold text-gray-900 truncate">{pickedUser.name ? `${pickedUser.name} · ` : ""}{pickedUser.username}</div>
                          <div className="text-[11px] text-gray-500 truncate capitalize">{String(pickedUser.role || "").replace(/_/g, " ")}{pickedUser.phone ? ` · ${pickedUser.phone}` : ""}</div>
                        </div>
                        <button type="button" onClick={() => { setUserOpen(true); setUserQ(""); }} className="text-xs font-semibold text-[#164FA3] hover:underline">Change</button>
                      </div>
                    ) : (
                      <div className="relative">
                        <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
                        <input value={userQ} autoFocus={userOpen} onChange={(e) => { setUserQ(e.target.value); setUserOpen(true); }} onFocus={() => setUserOpen(true)}
                          placeholder="Type a name, username, role or mobile…" data-testid="im-user-search"
                          className="w-full h-10 pl-8 pr-2 rounded-lg border border-gray-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#164FA3]/40 focus:border-[#164FA3]" />
                      </div>
                    )}
                    {userOpen && (
                      <>
                        <div className="fixed inset-0 z-10" onClick={() => setUserOpen(false)} />
                        <div className="absolute z-20 mt-1 w-full max-h-64 overflow-y-auto bg-white border border-gray-200 rounded-xl shadow-lg" data-testid="im-user-suggestions">
                          {users.length === 0 ? (
                            <div className="px-3 py-3 text-sm text-gray-400">No user matches “{userQ}”.</div>
                          ) : users.map((u) => (
                            <button type="button" key={u.id} data-testid="im-user-option"
                              onClick={() => { setEditing((x) => ({ ...x, user_id: String(u.id) })); setUserOpen(false); setUserQ(""); }}
                              className={`w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-blue-50 ${String(editing.user_id) === String(u.id) ? "bg-blue-50/60" : ""}`}>
                              <Avatar name={u.name || u.username} src={u.photo_url} size={28} className="bg-[#164FA3]/10 shrink-0" textClassName="text-[#164FA3] text-[10px]" />
                              <span className="min-w-0 flex-1">
                                <span className="block text-sm font-medium text-gray-900 truncate">{u.name ? `${u.name} · ` : ""}{u.username}</span>
                                <span className="block text-[11px] text-gray-500 truncate capitalize">{String(u.role || "").replace(/_/g, " ")}{u.phone ? ` · ${u.phone}` : ""}{managerIds.has(u.id) ? " · already a manager" : ""}</span>
                              </span>
                              {String(editing.user_id) === String(u.id) && <Check size={15} className="text-[#164FA3] shrink-0" />}
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="text-sm font-semibold text-gray-900">{editUser?.username || `User #${editing.user_id}`}</div>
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
                  <input value={asmQ} onChange={(e) => setAsmQ(e.target.value)} placeholder="Search Vidhan Sabha, district or manager" data-testid="im-asm-search"
                    className="w-full h-9 pl-7 pr-2 rounded-lg border border-gray-200 text-sm" />
                </div>
                <div className="max-h-72 overflow-y-auto border border-gray-100 rounded-xl divide-y divide-gray-50">
                  {assemblies.map((a) => {
                    const other = a.manager_id != null && a.manager_id !== Number(editing.user_id);
                    const on = editing.assembly_ids.has(a.id);
                    return (
                      <label key={a.id} className={`flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-gray-50 ${on ? "bg-blue-50/50" : ""}`} data-testid="im-asm">
                        <input type="checkbox" checked={on} onChange={() => toggle(a.id)} className="accent-[#164FA3]" />
                        <span className="font-medium text-gray-900">{a.name}</span>
                        <span className="text-xs text-gray-400">{a.district || ""}</span>
                        <span className="ml-auto text-xs text-gray-500">{a.influencers} influencer{a.influencers === 1 ? "" : "s"}</span>
                        {other && <span className={`text-[10px] px-1.5 py-0.5 rounded ${on ? "bg-amber-100 text-amber-800" : "bg-gray-100 text-gray-500"}`}>{on ? `moves from ${a.manager}` : `Manager: ${a.manager}`}</span>}
                      </label>
                    );
                  })}
                  {assemblies.length === 0 && <p className="px-3 py-4 text-sm text-gray-400">No Vidhan Sabha matches.</p>}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2">
                <button type="button" onClick={() => { setEditing(null); setErr(""); }} disabled={busy} className="h-9 px-3 rounded-lg border border-gray-300 text-sm font-semibold text-gray-700">Back</button>
                <button type="button" onClick={save} disabled={busy} data-testid="im-save"
                  className="inline-flex items-center gap-2 h-9 px-4 rounded-lg text-white text-sm font-semibold disabled:opacity-60" style={{ background: BRAND }}>
                  {busy && <Loader2 size={14} className="animate-spin" />} {editing.isNew ? "Create Influencer Manager" : "Save allocation"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
