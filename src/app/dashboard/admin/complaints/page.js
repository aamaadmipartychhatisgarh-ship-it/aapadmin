"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { isOversight } from "@/lib/permissions";
import { usePageGuard } from "@/components/usePageGuard";
import { MessageSquare, Loader2, X, Droplet, Construction, Zap, Package, HelpCircle, Pencil, Search, Trash2 } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import CollapsibleSection from "@/components/CollapsibleSection";
import ComplaintWorkerAssembly from "@/components/ComplaintWorkerAssembly";
import ComplaintDetailModal from "@/components/ComplaintDetailModal";
import CommonPrintButton from "@/components/common/CommonPrintButton";
import CommonPDFExportButton from "@/components/common/CommonPDFExportButton";
import PoliticalLocationFields from "@/components/PoliticalLocationFields";

const TYPE_META = {
  water: { label: "Water", icon: Droplet, color: "text-sky-600 bg-sky-50" },
  roads: { label: "Roads", icon: Construction, color: "text-amber-600 bg-amber-50" },
  electricity: { label: "Electricity", icon: Zap, color: "text-yellow-600 bg-yellow-50" },
  ration: { label: "Ration", icon: Package, color: "text-emerald-600 bg-emerald-50" },
  other: { label: "Other", icon: HelpCircle, color: "text-gray-600 bg-gray-100" },
};
const STATUS = {
  open: "bg-red-100 text-red-700", in_progress: "bg-blue-100 text-blue-700",
  resolved: "bg-emerald-100 text-emerald-700", closed: "bg-gray-100 text-gray-500",
};
const STATUS_OPTS = ["open", "in_progress", "resolved", "closed"];

export default function Page() {
  const { data: session, status } = useSession();
  const router = useRouter();
  // Role OR a Page-Access grant for this page (managed override).
  const { ready, allowed } = usePageGuard("complaints", isOversight(session));
  useEffect(() => {
    if (status === "unauthenticated") router.push("/login");
    else if (ready && !allowed) router.push("/dashboard");
  }, [status, ready, allowed, router]);
  if (!ready || !allowed) {
    return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>;
  }
  return <Body />;
}

function Body() {
  const [data, setData] = useState({ complaints: [], counts: {}, byType: [] });
  const [loading, setLoading] = useState(true);
  const [assignees, setAssignees] = useState([]);   // active Callers a complaint can be assigned to
  const [filter, setFilter] = useState("");
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [zoneId, setZoneId] = useState("");
  const [zones, setZones] = useState([]);
  const [districtId, setDistrictId] = useState("");
  const [districts, setDistricts] = useState([]);
  const [editing, setEditing] = useState(null);
  const [detailId, setDetailId] = useState(null); // complaint opened from the name

  useEffect(() => {
    fetch("/api/locations?type=zone").then((r) => r.json()).then((d) => setZones(d.locations || []));
    fetch("/api/complaints/assignees", { cache: "no-store" }).then((r) => (r.ok ? r.json() : { users: [] })).then((d) => setAssignees(d.users || [])).catch(() => {});
  }, []);
  // District options follow the chosen Zone (all Districts when no Zone).
  useEffect(() => {
    let alive = true;
    fetch(zoneId ? `/api/locations?type=district&zone_id=${zoneId}` : "/api/locations?type=district").then((r) => r.json()).then((d) => { if (alive) setDistricts(d.locations || []); });
    return () => { alive = false; };
  }, [zoneId]);
  // Assign / reassign / unassign a complaint to a Caller (they then see it in their own Complaint List; the previous Caller no
  // longer does). The server checks the target is an active Caller and records the change in the assignment history.
  async function assignTo(id, userId) {
    const r = await fetch(`/api/complaints/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ assigned_user_id: userId || null }) });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.message || "Could not assign this complaint."); }
    load();
  }

  useEffect(() => {
    const t = setTimeout(load, search ? 300 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, search, typeFilter, zoneId, districtId]);
  async function load() {
    setLoading(true);
    const p = new URLSearchParams();
    if (filter) p.set("status", filter);
    if (search) p.set("search", search);
    if (typeFilter) p.set("type", typeFilter);
    if (zoneId) p.set("zone_id", zoneId);
    if (districtId) p.set("district_id", districtId);
    const r = await fetch(`/api/complaints?${p}`);
    if (r.ok) setData(await r.json());
    setLoading(false);
  }
  async function setStatus(id, s) {
    await fetch(`/api/complaints/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: s }) });
    load();
  }
  // Delete one complaint after an explicit confirmation. The server deletes by the
  // exact id, so the row's list position can never cause the wrong record to go.
  async function removeComplaint(cm) {
    if (!window.confirm("Are you sure you want to delete this complaint?")) return;
    const r = await fetch(`/api/complaints/${cm.id}`, { method: "DELETE" });
    if (r.ok) load();
    else {
      const d = await r.json().catch(() => ({}));
      alert(d.message || "Could not delete this complaint.");
    }
  }
  const c = data.counts || {};

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <PageHeader
        icon={MessageSquare}
        title="Complaints"
        description="Review and resolve citizen civic issues. Complaints are logged by callers."
        breadcrumb={[{ label: "Dashboard", href: "/dashboard/admin" }, { label: "Task Management" }, { label: "Complaints" }]}
        actions={
          <div className="flex items-center gap-2">
            <CommonPrintButton title="Complaints" />
            <CommonPDFExportButton
            filename="complaints.pdf"
            fetchUrl={() => {
              // Same filters as the on-screen list; the server reads the complaints itself.
              const p = new URLSearchParams();
              if (filter) p.set("status", filter);
              if (search) p.set("search", search);
              if (typeFilter) p.set("type", typeFilter);
              if (zoneId) p.set("zone_id", zoneId);
              if (districtId) p.set("district_id", districtId);
              return `/api/complaints/export?${p}`;
            }}
          />
          </div>
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <SumCard label="Total" value={c.total || 0} accent />
        <SumCard label="Open" value={c.open || 0} danger={Number(c.open) > 0} />
        <SumCard label="In Progress" value={c.in_progress || 0} />
        <SumCard label="Resolved" value={c.resolved || 0} />
        <SumCard label={`Overdue (>${data.slaHours || 72}h)`} value={c.overdue || 0} danger={Number(c.overdue) > 0} />
      </div>

      <CollapsibleSection title="Search & Filters">
      <div className="flex items-center gap-3 flex-wrap">
        <Search size={18} className="text-gray-400 ml-2" />
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, phone number or address" className="flex-1 min-w-[180px] outline-none text-sm py-2" />
        <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="h-9 px-3 rounded-lg border border-gray-200 text-sm bg-white">
          <option value="">All types</option>
          {Object.entries(TYPE_META).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <select value={zoneId} onChange={(e) => { setZoneId(e.target.value); setDistrictId(""); }} aria-label="Zone" className="h-9 px-3 rounded-lg border border-gray-200 text-sm bg-white">
          <option value="">All zones</option>
          {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
        </select>
        <select value={districtId} onChange={(e) => setDistrictId(e.target.value)} aria-label="District" className="h-9 px-3 rounded-lg border border-gray-200 text-sm bg-white">
          <option value="">All districts</option>
          {districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </div>

      <div className="flex gap-2 flex-wrap">
        {["", ...STATUS_OPTS].map((s) => (
          <button key={s || "all"} onClick={() => setFilter(s)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold uppercase ${filter === s ? "bg-[#164FA3] text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}>{s || "all"}</button>
        ))}
      </div>
      </CollapsibleSection>

      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-gray-400"><Loader2 className="inline animate-spin" /></div>
        ) : data.complaints.length === 0 ? (
          <div className="p-12 text-center text-gray-400"><MessageSquare size={36} className="mx-auto text-gray-300 mb-3" />No complaints.</div>
        ) : (
          <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left">
              <tr>
                <th className="px-4 py-3 font-semibold text-gray-600">#</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Citizen</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Designation</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Description</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Zone</th>
                <th className="px-4 py-3 font-semibold text-gray-600">District</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Assembly</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Status</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Assigned To</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Update</th>
              </tr>
            </thead>
            <tbody>
              {data.complaints.map((cm) => (
                  <tr key={cm.id} className="border-t border-gray-100 hover:bg-gray-50 align-top">
                    <td className="px-4 py-3 text-gray-400 font-mono text-xs">#{cm.id}</td>
                    <td className="px-4 py-3">
                      <button type="button" onClick={() => setDetailId(cm.id)} title="View full complaint" className="font-medium text-[#164FA3] hover:underline text-left">{cm.citizen_name}</button>
                      <div className="text-xs text-gray-400">{cm.citizen_phone || ""}</div>
                      {cm.citizen_address && <div className="text-xs text-gray-400 max-w-[16rem] truncate" title={cm.citizen_address}>{cm.citizen_address}</div>}
                    </td>
                    <td className="px-4 py-3 text-gray-600">{cm.designation_name || <span className="text-gray-300">—</span>}</td>
                    {/* Full description is available in the edit modal; the cell clamps
                        long text so the row layout never breaks. */}
                    <td className="px-4 py-3 text-gray-600 max-w-xs"><div className="line-clamp-2 whitespace-pre-wrap">{cm.description || <span className="text-gray-300">—</span>}</div></td>
                    <td className="px-4 py-3 text-gray-600">{cm.zone_name || "—"}</td>
                    <td className="px-4 py-3 text-gray-600">{cm.district_name || "—"}</td>
                    <td className="px-4 py-3 text-gray-600">{cm.assembly_name || "—"}</td>
                    <td className="px-4 py-3">
                      <span className={`text-[11px] font-semibold px-2 py-1 rounded-full ${STATUS[cm.status]}`}>{cm.status.replace("_", " ")}</span>
                      <div className="mt-1"><SlaBadge cm={cm} /></div>
                    </td>
                    <td className="px-4 py-3">
                      <select value={cm.assigned_user_id || ""} onChange={(e) => assignTo(cm.id, e.target.value)} aria-label={`Assign complaint #${cm.id}`} data-testid="cm-assign"
                        className="text-xs border border-gray-200 rounded px-2 py-1 bg-white max-w-[10rem]">
                        <option value="">Unassigned</option>
                        {cm.assigned_user_id && !assignees.some((u) => Number(u.id) === Number(cm.assigned_user_id)) && <option value={cm.assigned_user_id}>{cm.assigned_user_name || `User #${cm.assigned_user_id}`}</option>}
                        {assignees.map((u) => <option key={u.id} value={u.id}>{u.username}</option>)}
                      </select>
                      {cm.updated_at && <div className="text-[10px] text-gray-400 mt-1">Updated {new Date(cm.updated_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" })}</div>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <select value={cm.status} onChange={(e) => setStatus(cm.id, e.target.value)} className="text-xs border border-gray-200 rounded px-2 py-1 bg-white">
                          {STATUS_OPTS.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
                        </select>
                        <button onClick={() => setEditing(cm)} title="Edit" className="p-1.5 text-gray-400 hover:text-[#164FA3] hover:bg-blue-50 rounded-lg"><Pencil size={13} /></button>
                        <button onClick={() => removeComplaint(cm)} title="Delete" className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg"><Trash2 size={13} /></button>
                      </div>
                    </td>
                  </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>

      {detailId != null && <ComplaintDetailModal id={detailId} onClose={() => setDetailId(null)} />}
      {editing && <AddModal editing={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </div>
  );
}

// SLA timer + escalation flag for one complaint. Resolved/closed rows show nothing;
// unresolved rows show either the time left before the SLA or an "Overdue" flag
// (red) once the target has passed — the signal an escalation is due.
function SlaBadge({ cm }) {
  if (cm.status === "resolved" || cm.status === "closed") return null;
  const fmt = (h) => { const n = Math.abs(Math.round(h)); return n >= 48 ? `${Math.round(n / 24)}d` : `${n}h`; };
  if (cm.overdue) {
    return <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-red-700 bg-red-50 border border-red-200 rounded px-1.5 py-0.5" title={`Overdue by ${fmt(-(cm.hours_remaining ?? 0))} (SLA ${cm.sla_hours}h)`}>⚠ Overdue · escalate</span>;
  }
  return <span className="text-[10px] text-gray-400" title={`Age ${fmt(cm.age_hours)} · SLA ${cm.sla_hours}h`}>{fmt(cm.hours_remaining)} left</span>;
}

function SumCard({ label, value, accent, danger }) {
  return (
    <div className={`${accent ? "bg-[#164FA3] text-white" : danger ? "bg-red-50 border border-red-200" : "bg-white border border-gray-100"} rounded-xl p-4 shadow-sm`}>
      <div className={`text-2xl font-bold ${accent ? "" : danger ? "text-red-700" : "text-gray-900"}`}>{value}</div>
      <div className={`text-xs font-medium mt-1 ${accent ? "text-blue-200" : danger ? "text-red-500" : "text-gray-500"}`}>{label}</div>
    </div>
  );
}

function AddModal({ onClose, onSaved, editing }) {
  const [form, setForm] = useState(editing ? {
    citizen_name: editing.citizen_name || "",
    citizen_phone: editing.citizen_phone || "",
    citizen_address: editing.citizen_address || "",
    designation_id: editing.designation_id ? String(editing.designation_id) : "",
    description: editing.description || "",
    zone_id: editing.zone_id || "",
    district_id: editing.district_id || "",
    resolution_notes: editing.resolution_notes || "",
  } : { citizen_name: "", citizen_phone: "", citizen_address: "", designation_id: "", description: "", zone_id: "", district_id: "", resolution_notes: "" });
  const [designations, setDesignations] = useState([]);
  const [saving, setSaving] = useState(false);
  const [workerId, setWorkerId] = useState(null); // the worker the phone number resolved to
  const key10 = (v) => String(v || "").replace(/\D/g, "").slice(-10);
  const phoneChanged = !editing || key10(form.citizen_phone) !== key10(editing.citizen_phone);
  useEffect(() => { fetch("/api/designations").then((r) => r.json()).then((d) => setDesignations(d.designations || [])).catch(() => {}); }, []);
  async function save() {
    setSaving(true);
    const url = editing ? `/api/complaints/${editing.id}` : "/api/complaints";
    const method = editing ? "PUT" : "POST";
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(phoneChanged && workerId ? { ...form, contact_id: workerId } : form) });
    if (r.ok) onSaved(); else setSaving(false);
  }
  const inp = "w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]";
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 space-y-3">
        <div className="flex items-center justify-between"><h2 className="text-xl font-bold text-gray-900">{editing ? "Edit Complaint" : "Log Complaint"}</h2><button onClick={onClose} className="text-gray-400"><X size={20} /></button></div>
        <input className={inp} placeholder="Citizen name *" value={form.citizen_name} onChange={(e) => setForm({ ...form, citizen_name: e.target.value })} />
        <input className={inp} placeholder="Phone" value={form.citizen_phone} onChange={(e) => setForm({ ...form, citizen_phone: e.target.value })} />
        <input className={inp} placeholder="Address" value={form.citizen_address} onChange={(e) => setForm({ ...form, citizen_address: e.target.value })} />
        {/* Assembly is fetched from the Worker record behind this mobile number; an
            unchanged number on an existing complaint just shows the saved Assembly. */}
        {phoneChanged
          ? <ComplaintWorkerAssembly phone={form.citizen_phone} onResolved={({ contactId }) => setWorkerId(contactId)} />
          : <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700"><span className="text-xs text-gray-500">Assembly</span><div className="font-semibold">{editing.assembly_name || "Not recorded"}</div></div>}
        {/* Designation — stored independently from the name (references the existing
            designations master). */}
        <select className={inp} value={form.designation_id} onChange={(e) => setForm({ ...form, designation_id: e.target.value })}>
          <option value="">Designation (optional)</option>
          {designations.map((dg) => <option key={dg.id} value={dg.id}>{dg.name}</option>)}
        </select>
        <PoliticalLocationFields testIdPrefix="complaint" showAssembly={false} showBlock={false}
          value={form} names={{ district: editing?.district_name }} onChange={(patch) => setForm((f) => ({ ...f, ...patch }))} />
        <textarea className={inp} rows={3} placeholder="Description — enter complaint details…" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        {editing && (
          <textarea className={inp} rows={2} placeholder="Resolution notes" value={form.resolution_notes} onChange={(e) => setForm({ ...form, resolution_notes: e.target.value })} />
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">Cancel</button>
          <button onClick={save} disabled={saving || !form.citizen_name} className="px-4 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white rounded-lg font-semibold">{saving ? "Saving…" : (editing ? "Save" : "Log")}</button>
        </div>
      </div>
    </div>
  );
}
