"use client";
import { useEffect, useState } from "react";
import { Loader2, X, PhoneCall } from "lucide-react";
import { PHONE_PICKED_OPTIONS, UNFILTERED_FOLLOWUP_STATUSES, UNFILTERED_HIDDEN_STATUSES, phonePickedLabel } from "@/lib/unfilteredPhonePicked";
import { UNFILTERED_WRONG_REASONS, unfilteredWrongReasonLabel } from "@/lib/unfilteredWrongReasons";

// Unfiltered Contacts → click a record: its details, call history and "Change Call Status" (Admin / Super Admin). Works for
// every record, assigned or not. The options and rules are the caller form's (statuses, Phone Picked options, Wrong Number
// reasons, follow-up) — the server applies the same validation (PUT /api/unfiltered-contacts/[id]/status).
const fmt = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const statusText = (name, sentiment) => (name ? (name === "Phone Picked" && sentiment ? `${phonePickedLabel(sentiment)}` : name) : "—");

export default function UnfilteredRecordModal({ id, onClose, onSaved }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [statuses, setStatuses] = useState([]);
  const [form, setForm] = useState({ status_id: "", sentiment: "", wrong_number_reason: "", follow_up_date: "", follow_up_time: "", remarks: "" });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);

  const load = async () => {
    try {
      const r = await fetch(`/api/unfiltered-contacts/${id}/status`, { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.message || "Could not load the record."); return; }
      setData(d);
    } catch { setErr("Could not load the record — network error."); }
  };
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [id]);
  useEffect(() => {
    fetch("/api/statuses", { cache: "no-store" }).then((r) => r.json())
      .then((d) => setStatuses((d.statuses || []).filter((s) => !UNFILTERED_HIDDEN_STATUSES.includes(s.name)))).catch(() => {});
  }, []);

  const rec = data?.record;
  const stName = statuses.find((s) => String(s.id) === String(form.status_id))?.name || "";
  const isPicked = stName === "Phone Picked";
  const needsReason = stName === "Wrong Number" || (isPicked && form.sentiment === "wrong_number");
  const canFollow = UNFILTERED_FOLLOWUP_STATUSES.includes(stName);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  async function save() {
    if (saving) return;
    if (!form.status_id) { setMsg({ err: true, text: "Please pick a call status." }); return; }
    setSaving(true); setMsg(null);
    try {
      const body = {
        status_id: Number(form.status_id), remarks: form.remarks || undefined,
        sentiment: isPicked ? form.sentiment : undefined,
        wrong_number_reason: needsReason ? form.wrong_number_reason : undefined,
        follow_up_date: canFollow ? form.follow_up_date || undefined : undefined,
        follow_up_time: canFollow ? form.follow_up_time || undefined : undefined,
      };
      const r = await fetch(`/api/unfiltered-contacts/${id}/status`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg({ err: true, text: d.message || "Could not change the call status. Nothing was changed." }); return; }
      setMsg({ err: false, text: `Call status changed. ${d.message || ""}` });
      setForm({ status_id: "", sentiment: "", wrong_number_reason: "", follow_up_date: "", follow_up_time: "", remarks: "" });
      await load();
      onSaved?.();
    } catch { setMsg({ err: true, text: "Could not change the call status — network error. Nothing was changed." }); }
    finally { setSaving(false); }
  }

  const Field = ({ label, children }) => (
    <div><div className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">{label}</div><div className="text-sm text-gray-800 break-words">{children || "—"}</div></div>
  );
  const inp = "w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white";

  return (
    <div className="fixed inset-0 z-[140] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" data-testid="unfiltered-record-modal" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl max-w-2xl w-full max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100 sticky top-0 bg-white">
          <h3 className="text-lg font-bold text-gray-900">{rec ? (rec.person_name || rec.phone_key) : "Contact details"}</h3>
          <button type="button" onClick={onClose} aria-label="Close" data-testid="unfiltered-record-close" className="p-1.5 rounded-lg hover:bg-gray-100"><X size={18} /></button>
        </div>
        {err ? <div className="p-6 text-sm text-red-600">{err}</div> : !rec ? (
          <div className="p-8 text-center text-gray-400"><Loader2 className="animate-spin inline" size={20} /></div>
        ) : (
          <div className="p-6 space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
              <Field label="Name">{rec.person_name}</Field>
              <Field label="Phone Number"><span className="font-mono">{rec.phone_key}</span></Field>
              <Field label="Designation">{rec.designation}</Field>
              <Field label="Zone">{rec.zone}</Field>
              <Field label="District">{rec.district}</Field>
              <Field label="Assembly">{rec.assembly}</Field>
              <Field label="Imported">{fmt(rec.created_at)}{rec.file_name ? <div className="text-xs text-gray-500 truncate">{rec.file_name}</div> : null}</Field>
              <div className="col-span-2 sm:col-span-3"><Field label="Address">{rec.address}</Field></div>
              <Field label="Assigned to">{rec.assigned_to || "Unassigned"}</Field>
              <Field label="Call Status">
                <span data-testid="unfiltered-record-status">{statusText(rec.call_status_name, rec.call_sentiment)}</span>
                {rec.wrong_number_reason ? <div className="text-xs text-gray-500">{unfilteredWrongReasonLabel(rec.wrong_number_reason) || rec.wrong_number_reason}</div> : null}
                {rec.follow_up_date ? <div className="text-xs text-[#164FA3]">Follow-up {String(rec.follow_up_date).slice(0, 10)}{rec.follow_up_time ? ` ${String(rec.follow_up_time).slice(0, 5)}` : ""}</div> : null}
              </Field>
              <Field label="State">{rec.completed_at ? `Completed ${fmt(rec.completed_at)}` : "Pending"}</Field>
            </div>

            <div className="rounded-xl border border-gray-200 p-4 space-y-3" data-testid="change-call-status">
              <div className="flex items-center gap-2 text-sm font-bold text-gray-900"><PhoneCall size={15} /> Change Call Status</div>
              <div className="grid sm:grid-cols-2 gap-3">
                <label className="text-xs font-semibold text-gray-600">Call Status
                  <select className={inp} value={form.status_id} onChange={(e) => setForm((f) => ({ ...f, status_id: e.target.value, sentiment: "", wrong_number_reason: "", follow_up_date: "", follow_up_time: "" }))} data-testid="ccs-status">
                    <option value="">Select status…</option>
                    {statuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </label>
                {isPicked && (
                  <label className="text-xs font-semibold text-gray-600">Phone Picked option
                    <select className={inp} value={form.sentiment} onChange={(e) => set("sentiment", e.target.value)} data-testid="ccs-option">
                      <option value="">Select…</option>
                      {PHONE_PICKED_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </label>
                )}
                {needsReason && (
                  <label className="text-xs font-semibold text-gray-600">Wrong Number reason
                    <select className={inp} value={form.wrong_number_reason} onChange={(e) => set("wrong_number_reason", e.target.value)} data-testid="ccs-reason">
                      <option value="">Select…</option>
                      {UNFILTERED_WRONG_REASONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </label>
                )}
                {canFollow && (
                  <>
                    <label className="text-xs font-semibold text-gray-600">Follow-up Date (optional)
                      <input type="date" className={inp} value={form.follow_up_date} onChange={(e) => set("follow_up_date", e.target.value)} data-testid="ccs-fu-date" />
                    </label>
                    <label className="text-xs font-semibold text-gray-600">Follow-up Time (optional)
                      <input type="time" className={inp} value={form.follow_up_time} onChange={(e) => set("follow_up_time", e.target.value)} />
                    </label>
                  </>
                )}
                <label className="text-xs font-semibold text-gray-600 sm:col-span-2">Remarks (optional)
                  <textarea className={inp} rows={2} value={form.remarks} onChange={(e) => set("remarks", e.target.value)} data-testid="ccs-remarks" />
                </label>
              </div>
              {msg && <div className={`text-sm rounded-lg px-3 py-2 ${msg.err ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-700"}`} data-testid="ccs-msg">{msg.text}</div>}
              <div className="flex justify-end">
                <button type="button" onClick={save} disabled={saving || !form.status_id} data-testid="ccs-save"
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg bg-[#164FA3] text-white hover:bg-blue-800 disabled:opacity-50">
                  {saving ? <Loader2 size={15} className="animate-spin" /> : null} Save Status
                </button>
              </div>
            </div>

            <div>
              <div className="text-sm font-bold text-gray-900 mb-2">Call history</div>
              {data.history?.length ? (
                <ul className="divide-y divide-gray-100 border border-gray-100 rounded-xl" data-testid="unfiltered-record-history">
                  {data.history.map((h) => (
                    <li key={h.id} className="px-3 py-2 text-sm">
                      <div className="flex justify-between gap-2"><span className="font-semibold text-gray-800">{statusText(h.status_name, h.sentiment)}</span><span className="text-xs text-gray-400 whitespace-nowrap">{fmt(h.created_at)}</span></div>
                      <div className="text-xs text-gray-500">
                        {h.agent_name || "—"}{h.logged_by_name && h.logged_by_name !== h.agent_name ? ` · changed by ${h.logged_by_name}` : ""}
                        {h.wrong_number_reason ? ` · ${unfilteredWrongReasonLabel(h.wrong_number_reason) || h.wrong_number_reason}` : ""}
                        {h.follow_up_date ? ` · Follow-up ${String(h.follow_up_date).slice(0, 10)}` : ""}
                      </div>
                      {h.remarks ? <div className="text-xs text-gray-600 mt-0.5">{h.remarks}</div> : null}
                    </li>
                  ))}
                </ul>
              ) : <div className="text-sm text-gray-400">No calls logged yet.</div>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
