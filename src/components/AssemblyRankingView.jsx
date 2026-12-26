"use client";

import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { Loader2, MapPin, Trophy, Building2, Users, Phone, History, X } from "lucide-react";
import Avatar from "@/components/Avatar";
import { isAdmin } from "@/lib/permissions";

// Assembly-wise "Area Ranking": ALL assemblies (from the locations master) ranked by
// their live worker/contact count, from /api/rankings/assemblies. Assemblies with
// zero workers still appear. Each row also shows the assembly's CURRENT MEMBER (the
// Vidhansabha Prabhari) — name + their own profile photo — resolved server-side from
// the designation relationships
// relationship by id; assemblies without one show "Not Assigned" and stay visible.
// Responsive — the table scrolls horizontally on small screens so nothing is cut off.
export default function AssemblyRankingView() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [restoreOpen, setRestoreOpen] = useState(false);
  const { data: session } = useSession();
  const admin = !!session && isAdmin(session);

  const load = useCallback(() => {
    let alive = true;
    setError("");
    fetch("/api/rankings/assemblies", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("load failed"))))
      .then((d) => { if (alive) setData(d); })
      .catch(() => { if (alive) setError("Could not load the assembly ranking."); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);
  useEffect(() => load(), [load]);

  if (loading) return <div className="flex h-40 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>;
  if (error) return <div className="rounded-2xl border border-red-200 bg-red-50 text-red-700 text-sm px-4 py-3">{error}</div>;

  const rows = data?.assemblies || [];
  const totals = data?.totals || {};

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Stat icon={Building2} label="Assemblies" value={Number(totals.assemblies || 0).toLocaleString("en-IN")} />
        <Stat icon={Users} label="Total Workers" value={Number(totals.workers || 0).toLocaleString("en-IN")} tone="blue" />
        <Stat icon={Trophy} label="Top Assembly" value={totals.top?.assembly_name || "—"} sub={totals.top ? `${Number(totals.top.workers).toLocaleString("en-IN")} workers` : "No data yet"} tone="amber" />
      </div>

      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
        <div className="px-5 py-3 border-b border-gray-100 flex items-center gap-2">
          <MapPin size={16} className="text-[#164FA3]" />
          <h3 className="text-sm font-bold text-gray-900">Assembly-wise Ranking</h3>
          <span className="ml-auto text-xs text-gray-400">Ranked by workers · state-wide</span>
          {admin ? (
            <button onClick={() => setRestoreOpen(true)} data-testid="rank-restore-open"
              className="ml-2 inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-semibold text-[#164FA3] hover:bg-blue-50">
              <History size={13} /> Restore &amp; history
            </button>
          ) : null}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[960px]">
            <thead className="bg-gray-50 text-left text-[11px] uppercase tracking-wide text-gray-400">
              <tr>
                <th className="px-4 py-2.5 w-16">Rank</th>
                <th className="px-4 py-2.5">Assembly</th>
                <th className="px-4 py-2.5">Vidhansabha Prabhari</th>
                <th className="px-4 py-2.5">Vidhansabha Sangathan Mantri</th>
                <th className="px-4 py-2.5">Zone</th>
                <th className="px-4 py-2.5">District</th>
                <th className="px-4 py-2.5 text-right">Workers</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.length === 0 ? (
                <tr><td colSpan={7} className="px-4 py-10 text-center text-gray-400">No assemblies found.</td></tr>
              ) : rows.map((a) => (
                <tr key={a.id} className="hover:bg-gray-50/60">
                  <td className="px-4 py-2.5">
                    <span className={`inline-flex items-center justify-center w-7 h-7 rounded-full text-xs font-bold ${a.rank <= 3 && a.workers > 0 ? "bg-amber-100 text-amber-700" : "bg-gray-100 text-gray-500"}`}>{a.rank}</span>
                  </td>
                  <td className="px-4 py-2.5 font-semibold text-gray-900">{a.assembly_name || "—"}</td>
                  <td className="px-4 py-2.5">
                    {a.current_member_name ? (
                      <span className="flex items-center gap-2 min-w-0">
                        <Avatar name={a.current_member_name} src={a.current_member_photo} size={28} className="bg-[#164FA3]/10" textClassName="text-[#164FA3]" />
                        <span className="min-w-0">
                          <span className="block font-medium text-gray-800 truncate">{a.current_member_name}{a.current_member_last_known ? <LastKnown /> : null}</span>
                          {/* Mobile, shown like the Sangathan Mantri's (tap to call). */}
                          {a.current_member_phone
                            ? <a href={`tel:${a.current_member_phone}`} className="inline-flex items-center gap-1 text-[11px] text-[#164FA3] hover:underline" data-testid="rank-prabhari-phone"><Phone size={10} /> {a.current_member_phone}</a>
                            : <span className="block text-[11px] text-gray-400">No mobile</span>}
                        </span>
                      </span>
                    ) : (
                      <span className="text-gray-400 italic">Not Assigned</span>
                    )}
                  </td>
                  {/* Vidhansabha Sangathan Mantri — photo, name and mobile (tap to call). */}
                  <td className="px-4 py-2.5" data-testid="rank-sangathan-mantri">
                    {a.sangathan_mantri_name ? (
                      <span className="flex items-center gap-2 min-w-0">
                        <Avatar name={a.sangathan_mantri_name} src={a.sangathan_mantri_photo} size={28} className="bg-emerald-50" textClassName="text-emerald-700" />
                        <span className="min-w-0">
                          <span className="block font-medium text-gray-800 truncate">{a.sangathan_mantri_name}{a.sangathan_mantri_last_known ? <LastKnown /> : null}</span>
                          {a.sangathan_mantri_phone
                            ? <a href={`tel:${a.sangathan_mantri_phone}`} className="inline-flex items-center gap-1 text-[11px] text-[#164FA3] hover:underline"><Phone size={10} /> {a.sangathan_mantri_phone}</a>
                            : <span className="block text-[11px] text-gray-400">No mobile</span>}
                        </span>
                      </span>
                    ) : (
                      <span className="text-gray-400 italic">Not Assigned</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-gray-600">{a.zone_name || "—"}</td>
                  <td className="px-4 py-2.5 text-gray-600">{a.district_name || "—"}</td>
                  <td className="px-4 py-2.5 text-right font-bold text-gray-900">{Number(a.workers).toLocaleString("en-IN")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {restoreOpen ? <RestorePanel onClose={() => setRestoreOpen(false)} onDone={load} /> : null}
    </div>
  );
}

function LastKnown() {
  return (
    <span data-testid="rank-last-known" title="The contact record lost this detail without a recorded change; showing the last known holder. Use Restore & history."
      className="ml-1.5 align-middle rounded bg-amber-50 px-1 py-px text-[10px] font-semibold text-amber-700">last known</span>
  );
}

const FIELD_LABEL = { person_name: "Name", phone_number: "Mobile", photo_url: "Photo", assembly_id: "Assembly", designation_id: "Designation",
  designation_ids: "Designations", zone_id: "Zone", district_id: "District", ward_id: "Block", booth_id: "Booth",
  is_wrong_number: "Wrong Number", approval_status: "Status" };
const ACTION_LABEL = { "contact.change": "Edited", "contact.update": "Edited", "contact.photo_remove": "Photo removed", "contact.photo_set": "Photo changed",
  "contact.delete": "Deleted", "contact.restore": "Restored" };
// Fields no longer shown as a political location (older history entries may still carry them).
const HIDDEN_FIELDS = new Set(["lok_sabha_id"]);
const fmtVal = (k, v) => (v == null || v === "" ? "(blank)" : k === "photo_url" ? "photo" : String(v));

function historyText(h) {
  const d = h.details || {};
  if (h.action === "contact.change" && d.changes) {
    return Object.entries(d.changes).filter(([k]) => !HIDDEN_FIELDS.has(k)).map(([k, c]) => `${FIELD_LABEL[k] || k}: ${fmtVal(k, c.from)} → ${fmtVal(k, c.to)}`).join("; ");
  }
  if (h.action === "contact.update" && Array.isArray(d.fields)) return `fields: ${d.fields.filter((k) => !HIDDEN_FIELDS.has(k)).join(", ")}`;
  if (h.action === "contact.restore" && d.restored) return Object.keys(d.restored).filter((k) => !HIDDEN_FIELDS.has(k)).map((k) => FIELD_LABEL[k] || k).join(", ");
  if (d.via) return String(d.via).replace(/_/g, " ");
  return "";
}

// Admin: refill the missing Prabhari / Sangathan Mantri details from evidence (fill-blanks only) and see who changed them.
function RestorePanel({ onClose, onDone }) {
  const [role, setRole] = useState("prabhari");
  const [state, setState] = useState({ loading: true, rows: [], error: "", msg: "" });
  const [busy, setBusy] = useState(false);

  const plan = useCallback((r, msg = "") => {
    setState((s) => ({ ...s, loading: true, error: "" }));
    fetch(`/api/rankings/assemblies/restore?role=${r}`, { cache: "no-store" })
      .then((x) => (x.ok ? x.json() : Promise.reject(new Error())))
      .then((d) => setState({ loading: false, rows: d.rows || [], error: "", msg }))
      .catch(() => setState({ loading: false, rows: [], error: "Could not load.", msg: "" }));
  }, []);
  useEffect(() => { plan(role); }, [role, plan]);

  const pending = state.rows.filter((r) => Object.keys(r.restore).length);
  const apply = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/rankings/assemblies/restore", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role, action: "apply" }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.message || "Restore failed");
      plan(role, `Restored ${d.restored} contact${d.restored === 1 ? "" : "s"}.`);
      onDone?.();
    } catch (e) {
      setState((s) => ({ ...s, error: e.message }));
    } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" data-testid="rank-restore-panel">
      <div className="w-full max-w-3xl max-h-[85vh] overflow-hidden rounded-2xl bg-white shadow-xl flex flex-col">
        <div className="flex items-center gap-2 border-b border-gray-100 px-5 py-3">
          <History size={16} className="text-[#164FA3]" />
          <h3 className="text-sm font-bold text-gray-900">Restore missing details &amp; change history</h3>
          <button onClick={onClose} className="ml-auto text-gray-400 hover:text-gray-600" aria-label="Close"><X size={18} /></button>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 px-5 py-2.5">
          {[["prabhari", "Vidhansabha Prabhari"], ["sangathan_mantri", "Sangathan Mantri"]].map(([k, l]) => (
            <button key={k} onClick={() => setRole(k)} data-testid={`rank-restore-role-${k}`}
              className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${role === k ? "bg-[#164FA3] text-white" : "bg-gray-100 text-gray-600"}`}>{l}</button>
          ))}
          <span className="text-xs text-gray-500">Only empty fields are filled, from the same person&apos;s approval, worker record, calls or earlier photo.</span>
          <button onClick={apply} disabled={busy || state.loading || pending.length === 0} data-testid="rank-restore-apply"
            className="ml-auto rounded-lg bg-[#164FA3] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40">
            {busy ? "Restoring…" : `Restore ${pending.length}`}
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-3 text-sm">
          {state.msg ? <p className="mb-2 rounded-lg bg-emerald-50 px-3 py-2 text-emerald-700" data-testid="rank-restore-msg">{state.msg}</p> : null}
          {state.error ? <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-red-700">{state.error}</p> : null}
          {state.loading ? <div className="flex h-24 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>
            : state.rows.length === 0 ? <p className="py-8 text-center text-gray-400">Nothing missing and no recorded changes.</p>
            : state.rows.map((r) => (
              <div key={r.contact_id} className="border-b border-gray-100 py-2.5" data-testid="rank-restore-row">
                <p className="font-semibold text-gray-900">{r.name || "(no name)"} <span className="font-normal text-gray-400">· #{r.contact_id}{r.assembly ? ` · ${r.assembly}` : ""}</span></p>
                {Object.keys(r.restore).length ? (
                  <p className="text-xs text-amber-700">To restore: {Object.entries(r.restore).map(([k, v]) => `${FIELD_LABEL[k] || k}${k === "photo_url" ? "" : ` = ${v}`}`).join(", ")}</p>
                ) : null}
                {r.history.length ? (
                  <ul className="mt-1 space-y-0.5 text-xs text-gray-600">
                    {r.history.map((h, i) => (
                      <li key={i} data-testid="rank-restore-history">
                        <span className="text-gray-400">{new Date(h.at).toLocaleString("en-IN")}</span> · <b>{h.by}</b> · {ACTION_LABEL[h.action] || h.action}
                        {historyText(h) ? <span className="text-gray-500"> — {historyText(h)}</span> : null}
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-xs text-gray-400">No recorded edits (changes before this update were not tracked).</p>}
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}

function Stat({ icon: Icon, label, value, sub, tone }) {
  const toneCls = tone === "blue" ? "bg-blue-50 text-blue-700" : tone === "amber" ? "bg-amber-50 text-amber-700" : "bg-gray-50 text-gray-600";
  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 flex items-center gap-3">
      <div className={`w-11 h-11 rounded-xl flex items-center justify-center ${toneCls}`}><Icon size={20} /></div>
      <div className="min-w-0">
        <p className="text-xs text-gray-500">{label}</p>
        <p className="font-bold text-gray-900 truncate">{value}</p>
        {sub ? <p className="text-xs text-gray-500 truncate">{sub}</p> : null}
      </div>
    </div>
  );
}
