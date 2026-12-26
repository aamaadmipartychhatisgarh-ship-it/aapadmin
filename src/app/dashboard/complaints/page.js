"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { isOversight } from "@/lib/permissions";
import { useCallerPreview, isPreviewingCallerNow } from "@/lib/useCallerPreview";
import { MessageSquare, Plus, Loader2, X, Droplet, Construction, Zap, Package, HelpCircle, Search } from "lucide-react";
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
const fmtDt = (v) => (v ? new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

// Caller-facing complaints page: log a complaint heard during a call and
// track its status. Resolution is handled by admins on the admin page.
export default function Page() {
  const { data: session, status } = useSession();
  const router = useRouter();
  // A Super Admin previewing a caller sees the caller-facing complaints page in
  // place, instead of being redirected to the admin complaints screen.
  const { previewingCaller, viewAsCaller } = useCallerPreview(session);
  useEffect(() => {
    const previewing = isPreviewingCallerNow(session);
    if (status === "unauthenticated") router.push("/login");
    // Oversight roles have their own complaints page under /dashboard/admin.
    else if (status === "authenticated" && isOversight(session) && !previewing) router.push("/dashboard/admin/complaints");
  }, [status, session, router]);
  if (status !== "authenticated" || (isOversight(session) && !previewingCaller)) {
    return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>;
  }
  return <Body previewingCaller={previewingCaller} viewAsCaller={viewAsCaller} />;
}

function Body({ previewingCaller, viewAsCaller }) {
  const [data, setData] = useState({ complaints: [], counts: {} });
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("");
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [zoneId, setZoneId] = useState("");
  const [zones, setZones] = useState([]);
  const [districtId, setDistrictId] = useState("");
  const [districts, setDistricts] = useState([]);
  const [showAdd, setShowAdd] = useState(false);
  const [detailId, setDetailId] = useState(null); // complaint opened from the name

  useEffect(() => {
    fetch("/api/locations?type=zone").then((r) => r.json()).then((d) => setZones(d.locations || []));
  }, []);

  // District options follow the chosen Zone (all Districts when no Zone).
  useEffect(() => {
    let alive = true;
    fetch(zoneId ? `/api/locations?type=district&zone_id=${zoneId}` : "/api/locations?type=district").then((r) => r.json()).then((d) => { if (alive) setDistricts(d.locations || []); });
    return () => { alive = false; };
  }, [zoneId]);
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
  const c = data.counts || {};

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {previewingCaller && viewAsCaller && (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-xl p-3">
          Viewing the Complaints page as <strong>{viewAsCaller.name}</strong> (Super Admin preview).
        </div>
      )}
      <div className="flex justify-between items-end gap-4 flex-wrap">
        <div>
          <h1 className="text-4xl font-bold text-gray-900 tracking-tight">Complaints</h1>
          <p className="text-gray-500 mt-2 font-medium">Log citizen civic issues you hear on calls. This list shows only the complaints assigned to you.</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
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
          <button onClick={() => setShowAdd(true)} className="inline-flex items-center gap-2 bg-[#164FA3] hover:bg-blue-800 text-white px-4 py-2 rounded-xl text-sm font-semibold shadow-md">
            <Plus size={16} /> Log Complaint
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <SumCard label="Total" value={c.total || 0} accent />
        <SumCard label="Open" value={c.open || 0} danger={Number(c.open) > 0} />
        <SumCard label="In Progress" value={c.in_progress || 0} />
        <SumCard label="Resolved" value={c.resolved || 0} />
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
          <div className="p-12 text-center text-gray-400"><MessageSquare size={36} className="mx-auto text-gray-300 mb-3" />{filter || search || typeFilter || zoneId || districtId ? "No complaints assigned to you match these filters." : "No complaints are assigned to you yet. Complaints you log, or that are assigned to you, appear here."}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left">
                <tr>
                  <th className="px-4 py-3 font-semibold text-gray-600">#</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">Citizen</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">Designation</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">Zone</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">District</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">Assembly</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">Type</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">Description</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">Status</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">Assigned To</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">Registered</th>
                  <th className="px-4 py-3 font-semibold text-gray-600">Last Updated</th>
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
                      <td className="px-4 py-3 text-gray-600">{cm.zone_name || "—"}</td>
                      <td className="px-4 py-3 text-gray-600">{cm.district_name || "—"}</td>
                      <td className="px-4 py-3 text-gray-600">{cm.assembly_name || "—"}</td>
                      <td className="px-4 py-3 text-gray-600">{cm.type ? (TYPE_META[cm.type] || TYPE_META.other).label : <span className="text-gray-300">—</span>}</td>
                      <td className="px-4 py-3 text-gray-600 max-w-xs"><div className="line-clamp-2 whitespace-pre-wrap">{cm.description || <span className="text-gray-300">—</span>}</div></td>
                      <td className="px-4 py-3"><span className={`text-[11px] font-semibold px-2 py-1 rounded-full ${STATUS[cm.status]}`}>{cm.status.replace("_", " ")}</span></td>
                      <td className="px-4 py-3 text-gray-600" data-testid="cm-assigned">{cm.assigned_user_name || "—"}</td>
                      <td className="px-4 py-3 text-gray-500 whitespace-nowrap text-xs">{fmtDt(cm.created_at)}</td>
                      <td className="px-4 py-3 text-gray-500 whitespace-nowrap text-xs">{fmtDt(cm.updated_at || cm.created_at)}</td>
                    </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {detailId != null && <ComplaintDetailModal id={detailId} onClose={() => setDetailId(null)} />}
      {showAdd && <AddModal onClose={() => setShowAdd(false)} onSaved={() => { setShowAdd(false); load(); }} />}
    </div>
  );
}

function SumCard({ label, value, accent, danger }) {
  return (
    <div className={`${accent ? "bg-[#164FA3] text-white" : danger ? "bg-red-50 border border-red-200" : "bg-white border border-gray-100"} rounded-xl p-4 shadow-sm`}>
      <div className={`text-2xl font-bold ${accent ? "" : danger ? "text-red-700" : "text-gray-900"}`}>{value}</div>
      <div className={`text-xs font-medium mt-1 ${accent ? "text-blue-200" : danger ? "text-red-500" : "text-gray-500"}`}>{label}</div>
    </div>
  );
}

function AddModal({ onClose, onSaved }) {
  const [form, setForm] = useState({ citizen_name: "", citizen_phone: "", citizen_address: "", designation_id: "", description: "", zone_id: "", district_id: "" });
  const [designations, setDesignations] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [workerId, setWorkerId] = useState(null); // the worker the phone number resolved to
  useEffect(() => { fetch("/api/designations").then((r) => r.json()).then((d) => setDesignations(d.designations || [])).catch(() => {}); }, []);
  async function save() {
    setSaving(true); setError("");
    const r = await fetch("/api/complaints", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...form, contact_id: workerId || undefined }) });
    if (r.ok) onSaved();
    else {
      const d = await r.json().catch(() => ({}));
      setError(d.message || "Failed to log complaint");
      setSaving(false);
    }
  }
  const inp = "w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]";
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 space-y-3">
        <div className="flex items-center justify-between"><h2 className="text-xl font-bold text-gray-900">Log Complaint</h2><button onClick={onClose} className="text-gray-400"><X size={20} /></button></div>
        {error && <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg p-2 text-sm">{error}</div>}
        <input className={inp} placeholder="Citizen name *" value={form.citizen_name} onChange={(e) => setForm({ ...form, citizen_name: e.target.value })} />
        <input className={inp} placeholder="Phone" value={form.citizen_phone} onChange={(e) => setForm({ ...form, citizen_phone: e.target.value })} />
        <input className={inp} placeholder="Address" value={form.citizen_address} onChange={(e) => setForm({ ...form, citizen_address: e.target.value })} data-testid="complaint-address" />
        {/* Assembly is fetched from the Worker record behind this mobile number. */}
        <ComplaintWorkerAssembly phone={form.citizen_phone} onResolved={({ contactId }) => setWorkerId(contactId)} />
        {/* Designation — a separate field, stored independently from the name
            (references the existing designations master). */}
        <select className={inp} value={form.designation_id} onChange={(e) => setForm({ ...form, designation_id: e.target.value })}>
          <option value="">Designation (optional)</option>
          {designations.map((dg) => <option key={dg.id} value={dg.id}>{dg.name}</option>)}
        </select>
        <PoliticalLocationFields testIdPrefix="complaint" showAssembly={false} showBlock={false}
          value={form} onChange={(patch) => setForm((f) => ({ ...f, ...patch }))} />
        <textarea className={inp} rows={3} placeholder="Description — enter complaint details…" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">Cancel</button>
          <button onClick={save} disabled={saving || !form.citizen_name} className="px-4 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white rounded-lg font-semibold">{saving ? "Saving…" : "Log"}</button>
        </div>
      </div>
    </div>
  );
}
