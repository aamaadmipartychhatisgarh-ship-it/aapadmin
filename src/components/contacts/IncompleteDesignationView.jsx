"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { Loader2, Network, MapPin, FileText, Download, CheckCircle2, Circle, Phone } from "lucide-react";
import Avatar from "@/components/Avatar";
import { MultiSelect } from "@/components/MultiSelect";
import { wingShortLabel } from "@/lib/wingLabel";
import { districtColor } from "@/lib/districtColor";
import { zoneColor } from "@/lib/zoneColors";
import { AddContactModal, EditContactById } from "@/components/contacts/ContactsModule";

// CONTACTS → INCOMPLETE DESIGNATION — Level & Designation-wise assignment.
//
// Designation Master (designations.level) is the single source of truth: pick a
// LEVEL and the page shows only the designations mapped to that exact level, one
// row per (location × designation), with the person assigned to that EXACT
// location + designation, or "Not Assigned". Filled / Blank filters + live
// Total/Filled/Blank counts, and PDF/Excel export of exactly what's displayed.
// Everything is fetched live — nothing hardcoded.
const LEVELS = [
  { key: "state", label: "State" },
  { key: "zone", label: "Zone" },
  // No Lok Sabha level: Lok Sabha-level designations are retired (lib/designationRetired).
  { key: "district", label: "District" },
  { key: "assembly", label: "Assembly" },
  { key: "block", label: "Block" },
  // Member = designations of level 'member' (Booth Worker …); a Member's location is its Block, so it is shown per Block.
  { key: "member", label: "Member" },
];

const inp = "h-10 px-3 rounded-lg border border-gray-200 bg-white text-sm text-gray-900 outline-none focus:border-[#164FA3] focus:ring-1 focus:ring-[#164FA3]";

const PERSONS_PAGE_SIZE = 50;

export default function IncompleteDesignationView() {
  const [editId, setEditId] = useState(null);   // contact whose Edit form is open
  const [level, setLevel] = useState("state");
  // The location level of the rows: a Member's location is its Block, so the Member level groups / filters like Block.
  const geo = level === "member" ? "block" : level;
  const [designationId, setDesignationId] = useState("");
  // Wing filter by Wing-master id. null = the DEFAULT view (not touched yet): the request carries no Wing and the server applies
  // the Main Wing — so the very first load is already State + Main, never an unfiltered list. [] = All Wings (wing_ids=all).
  const [wingF, setWingF] = useState(null);
  const [wingOptions, setWingOptions] = useState([]); // [{ id: wingId, name: shortLabel }]
  const [mainWingIds, setMainWingIds] = useState([]); // the master's Main Wing id(s) — what the default shows as selected
  const [locationId, setLocationId] = useState("");
  const [status, setStatus] = useState("all"); // all | filled | blank
  // "matrix" = the location × designation table; "persons" = the flattened Total
  // Assigned Person list (opened by clicking that card), server-side paginated.
  const [view, setView] = useState("matrix");
  const [ppage, setPpage] = useState(1);
  const [data, setData] = useState({ rows: [], level_designations: [], all_locations: [], counts: { total: 0, filled: 0, blank: 0, assigned_persons: 0, assigned_unique: 0 } });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Build the querystring ONCE so the table fetch and the PDF/Excel export use
  // the identical filters — the export can never drift from the on-screen data.
  const qs = useCallback(() => {
    const p = new URLSearchParams({ level });
    if (designationId) p.set("designation_id", designationId);
    if (wingF !== null) p.set("wing_ids", wingF.length ? wingF.join(",") : "all");
    if (locationId) p.set("location_id", locationId);
    if (status !== "all") p.set("status", status);
    return p.toString();
  }, [level, designationId, wingF, locationId, status]);

  // The list query adds the persons view + pagination on top of the shared filters.
  const listQs = useCallback(() => {
    const p = new URLSearchParams(qs());
    if (view === "persons") {
      p.set("view", "persons");
      p.set("page", String(ppage));
      p.set("page_size", String(PERSONS_PAGE_SIZE));
    }
    return p.toString();
  }, [qs, view, ppage]);

  const load = useCallback(() => {
    setLoading(true);
    fetch(`/api/contacts/incomplete?${listQs()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("Failed to load."))))
      .then((d) => { setData(d); setError(""); })
      .catch((e) => setError(e.message || "Failed to load."))
      .finally(() => setLoading(false));
  }, [listQs]);

  useEffect(() => { load(); }, [load]);
  // A chosen Designation that is not part of the newly selected Wing / Level is cleared (it would only show an empty table).
  useEffect(() => {
    if (!designationId || loading) return;
    if (!(data.level_designations || []).some((d) => String(d.id) === String(designationId))) setDesignationId("");
  }, [data.level_designations, designationId, loading]);
  // Changing the level clears the level-specific designation & location filters.
  // Wing is cross-level (a global grouping), so it is NOT reset here.
  useEffect(() => { setDesignationId(""); setLocationId(""); }, [level]);
  // Any filter change resets the persons page so the count and the list stay in
  // step (page 1 of the freshly-filtered set).
  useEffect(() => { setPpage(1); }, [level, designationId, wingF, locationId, view]);

  // Wing options come from Master Data (/api/wings) — the single source of truth.
  useEffect(() => {
    let alive = true;
    fetch("/api/wings")
      .then((r) => (r.ok ? r.json() : { wings: [] }))
      .then((d) => {
        if (!alive) return;
        setWingOptions((d.wings || []).map((w) => ({ id: String(w.id), name: wingShortLabel(w.name) })));
        setMainWingIds((d.wings || []).filter((w) => Number(w.is_main) === 1).map((w) => String(w.id)));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  // Designation level review (admins / Master Data users only — anyone else gets 401 and sees nothing): the designations the
  // one-time mapping gave a level by name, and those still without a level (they appear at no level until one is set).
  const [levelReview, setLevelReview] = useState(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/designations/level-review", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive && d) setLevelReview(d); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const rows = data.rows || [];
  // WHATSAPP (Block level): tick vacant posts, then the WhatsApp button on their Assembly heading sends the list to that
  // Assembly's Vidhan Sabha Prabhari. Key = "<block id>:<designation id>".
  const [waSel, setWaSel] = useState(() => new Set());
  // "Blank" / "Not Assigned" → the Add Contact form, pre-filled with this vacant post's location + designation.
  const [addFor, setAddFor] = useState(null);
  const [addMsg, setAddMsg] = useState("");
  // Political location only (Zone → District → Assembly → Block); a party-level Lok Sabha post carries no contact location.
  const presetFor = (r) => ({
    district_id: r.district_id ?? null,
    assembly_id: r.assembly_id ?? null,
    ward_id: geo === "block" ? r.location_id : null,
    designation_id: r.designation_id,
    wing: r.designation_wing || "",
  });
  useEffect(() => { setWaSel(new Set()); }, [level, designationId, wingF, locationId, status]);
  const rowKey = (r) => `${r.location_id}:${r.designation_id}`;
  // Totals for every District / Assembly heading: assemblies, blocks (or posts' locations), members and vacant posts
  // under it — computed from the same rows the table shows, so a heading always matches the rows beneath it.
  const headStats = new Map();
  for (const r of rows) {
    for (const h of groupHeads(geo, r)) {
      if (!headStats.has(h.key)) headStats.set(h.key, { asm: new Set(), loc: new Set(), dist: new Set(), members: 0, vacant: 0 });
      const st = headStats.get(h.key);
      if (r.district_id != null) st.dist.add(String(r.district_id));
      if (r.assembly_id != null) st.asm.add(String(r.assembly_id));
      st.loc.add(String(r.location_id));
      st.members += r.people?.length || 0;
      if (!r.filled) st.vacant += 1;
    }
  }
  const asmRows = new Map();   // assembly id → its rows (Block level)
  if (geo === "block") for (const r of rows) { const k = String(r.assembly_id ?? "x"); if (!asmRows.has(k)) asmRows.set(k, []); asmRows.get(k).push(r); }
  const toggleRow = (r) => setWaSel((s0) => { const s1 = new Set(s0); const k = rowKey(r); if (s1.has(k)) s1.delete(k); else s1.add(k); return s1; });
  const toggleAssembly = (asmId, on) => setWaSel((s0) => {
    const s1 = new Set(s0);
    for (const r of asmRows.get(String(asmId ?? "x")) || []) { if (r.filled) continue; if (on) s1.add(rowKey(r)); else s1.delete(rowKey(r)); }
    return s1;
  });
  const persons = data.persons || [];
  const memberStats = new Map();   // members view: heading → number of members under it
  if (data.head_counts) for (const [k, n] of Object.entries(data.head_counts)) memberStats.set(k, n);   // all pages (server)
  else for (const p of persons) for (const h of memberHeads(geo, p)) memberStats.set(h.key, (memberStats.get(h.key) || 0) + 1);
  // District colour band: a subtle pastel background + darker left edge, one colour per
  // district (stable by district id). Rows with no district stay plain white.
  // Legend of the districts present in what is currently shown (only when more than one).
  const legend = (() => {
    const seen = new Map();
    for (const x of view === "persons" ? persons : (data.rows || [])) if (x.district_id && !seen.has(x.district_id)) seen.set(x.district_id, x.district_name || "District");
    return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  })();
  const bandStyle = (districtId) => {
    const c = districtColor(districtId);
    return c ? { backgroundColor: c.bg, boxShadow: `inset 3px 0 0 ${c.accent}` } : undefined;
  };
  const personsPagination = data.pagination || { page: 1, pageSize: PERSONS_PAGE_SIZE, total: 0, totalPages: 1 };
  const levelDesignations = data.level_designations || [];
  const allLocations = data.all_locations || [];
  const counts = data.counts || { total: 0, filled: 0, blank: 0, assigned_persons: 0, assigned_unique: 0 };
  const levelLabel = LEVELS.find((l) => l.key === level)?.label || level;
  const locLabel = level === "member" ? "Block" : levelLabel;   // the location column / filter of the level
  const isState = level === "state";
  const personsView = view === "persons";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-9 h-9 rounded-lg bg-[#164FA3]/10 text-[#164FA3] flex items-center justify-center"><Network size={18} /></div>
        <div className="mr-auto">
          <h2 className="text-lg font-bold text-gray-900">Incomplete Designation</h2>
          <p className="text-sm text-gray-500">Level &amp; designation-wise assignment — mapped live from Designation Master.</p>
          {Array.isArray(data?.applied?.zone_ids) && (
            <p className="text-xs font-semibold text-amber-700 mt-0.5" data-testid="inc-zone-only">
              {data.applied.zone_ids.length ? "Showing only your assigned Zone's records." : "No Zone is assigned to you, so no records are shown."}
            </p>
          )}
        </div>
        {/* Export the CURRENT filtered view (level + designation + location + filled/blank). */}
        <a href={`/api/contacts/incomplete/export/xlsx?${qs()}`}
          className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-lg border border-gray-200 bg-white text-sm font-semibold text-gray-700 hover:bg-gray-50">
          <Download size={15} /> Excel
        </a>
        <a href={`/api/contacts/incomplete/export/pdf?${qs()}`}
          className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-lg border border-gray-200 bg-white text-sm font-semibold text-gray-700 hover:bg-gray-50">
          <FileText size={15} /> PDF
        </a>
      </div>

      {/* Counts. "Total Assigned Person" is clickable — it opens the flattened,
          paginated list of every assigned person behind the count. */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <CountCard label="Total Designations" value={counts.total} tone="blue" active={!personsView} onClick={() => setView("matrix")} />
        <CountCard label="Filled" value={counts.filled} tone="green" active={!personsView && status === "filled"} onClick={() => { setView("matrix"); setStatus("filled"); }} />
        <CountCard label="Blank" value={counts.blank} tone="amber" active={!personsView && status === "blank"} onClick={() => { setView("matrix"); setStatus("blank"); }} />
        <CountCard
          label="Total Assigned Person"
          value={counts.assigned_persons}
          hint={counts.assigned_unique != null ? `${Number(counts.assigned_unique).toLocaleString()} unique` : null}
          tone="violet"
          active={personsView}
          onClick={() => setView("persons")}
        />
      </div>

      {/* Controls: Level + Designation + Location + Filled/Blank */}
      <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-4 flex flex-wrap items-end gap-4">
        <div>
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-1">Level</label>
          <select className={inp} value={level} onChange={(e) => setLevel(e.target.value)}>
            {LEVELS.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-1">Designation ({levelLabel})</label>
          <select className={inp} value={designationId} onChange={(e) => setDesignationId(e.target.value)}>
            <option value="">All {levelLabel} designations</option>
            {levelDesignations.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-1">Wing</label>
          <MultiSelect options={wingOptions} value={wingF ?? mainWingIds} onChange={(v) => setWingF(v)} allLabel="All Wings" className="h-10 min-w-[160px]" />
        </div>
        {!isState && (
          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-1">{locLabel}</label>
            <select className={inp} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
              <option value="">All {locLabel.toLowerCase()}s</option>
              {groupedLocationOptions(geo, allLocations).map((g, gi) => g.label
                ? <optgroup key={`${gi}-${g.label}`} label={g.label}>{g.items.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</optgroup>
                : g.items.map((l) => <option key={l.id} value={l.id}>{l.name}</option>))}
            </select>
          </div>
        )}
        {personsView ? (
          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-1">View</label>
            <button onClick={() => setView("matrix")}
              className="h-10 px-3.5 text-sm font-semibold rounded-lg border border-gray-200 bg-white text-gray-600 hover:bg-gray-50">
              ← Back to designation matrix
            </button>
          </div>
        ) : (
          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-1">Status</label>
            <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden">
              {[["all", "All"], ["filled", "Filled"], ["blank", "Blank"]].map(([k, lbl]) => (
                <button key={k} onClick={() => setStatus(k)}
                  className={`h-10 px-3.5 text-sm font-semibold transition-colors ${status === k ? "bg-[#164FA3] text-white" : "bg-white text-gray-600 hover:bg-gray-50"}`}>
                  {lbl}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="ml-auto text-sm text-gray-500 self-center">
          {loading ? <span className="inline-flex items-center gap-1.5"><Loader2 size={14} className="animate-spin" /> Loading…</span>
            : personsView ? <span><strong className="text-gray-900">{Number(personsPagination.total).toLocaleString()}</strong> assigned persons</span>
            : <span><strong className="text-gray-900">{rows.length.toLocaleString()}</strong> {status === "all" ? "records" : status}</span>}
        </div>
      </div>

      {error && <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-2.5 text-sm">{error}</div>}
      {/* Holders saved on a location that is no longer in Administration Master Data (removed / old): not counted against any
          post (only current Master Data locations are listed), but named here so they can be corrected in Contacts. */}
      {(() => {
        const old = (data.unmapped_holders || []).filter((u) => u.old_location);
        if (!old.length || isState) return null;
        return (
          <details className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-2.5 text-sm" data-testid="idv-old-location">
            <summary className="cursor-pointer font-semibold text-gray-700">
              {old.length} holder{old.length === 1 ? "" : "s"} saved on a {locLabel} that is not in Master Data — not listed above
            </summary>
            <ul className="mt-2 space-y-0.5 text-xs text-gray-600">
              {old.slice(0, 200).map((u, i) => <li key={`${u.contact_id}:${u.designation_id}:${i}`}><strong className="text-gray-800">{u.person_name}</strong> · {u.designation_name || "—"} — {u.reason}</li>)}
            </ul>
          </details>
        );
      })()}
      {levelReview && ((levelReview.unmapped || []).length > 0 || (levelReview.mapped || []).length > 0) && (
        <details className="bg-amber-50/60 border border-amber-200 rounded-xl px-4 py-2.5 text-sm" data-testid="idv-level-review">
          <summary className="cursor-pointer text-amber-900 font-semibold">
            Designation levels: {(levelReview.mapped || []).length} mapped by name · {(levelReview.unmapped || []).length} without a level
          </summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2 text-[13px]">
            <div data-testid="idv-level-review-mapped">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-1">Mapped (one-time, by name)</div>
              {(levelReview.mapped || []).length ? (levelReview.mapped || []).map((m) => (
                <div key={m.id}>{m.name} → <strong>{m.new_level_label || m.new_level}</strong></div>
              )) : <div className="text-gray-400">None</div>}
            </div>
            <div data-testid="idv-level-review-unmapped">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-1">Without a level (not shown at any level)</div>
              {(levelReview.unmapped || []).length ? (levelReview.unmapped || []).map((m) => (
                <div key={m.id}>{m.name} <span className="text-gray-500">— {m.reason}</span></div>
              )) : <div className="text-gray-400">None</div>}
            </div>
          </div>
        </details>
      )}
      {addMsg && <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl px-4 py-2.5 text-sm" data-testid="idv-add-msg">{addMsg}</div>}
      {/* Click a worker → their Edit Contact form, filled from the saved record; saving updates that contact and the list. */}
      {editId && (
        <EditContactById contactId={editId} onClose={() => setEditId(null)}
          onSaved={(c) => { setEditId(null); setAddMsg(`Saved ${c?.person_name || "the worker"} — the list is updated.`); load(); setTimeout(() => setAddMsg(""), 6000); }} />
      )}
      {addFor && (
        <AddContactModal addUrl="/api/contacts" preset={presetFor(addFor)}
          notice={`Adding a contact for the vacant post: ${addFor.location_name} — ${addFor.designation_name}. Location and designation are filled in; check and save.`}
          onClose={() => setAddFor(null)}
          onSaved={() => { setAddMsg(`Contact added for ${addFor.location_name} — ${addFor.designation_name}.`); setAddFor(null); load(); setTimeout(() => setAddMsg(""), 6000); }} />
      )}

      {/* A Block is chosen: its Assembly and that Assembly's Vidhan Sabha Prabhari are fetched automatically (no manual entry). */}
      {geo === "block" && locationId && (() => {
        const b = allLocations.find((l) => String(l.id) === String(locationId));
        const pr = rows.find((r) => String(r.location_id) === String(locationId))?.assembly_prabhari;
        if (!b) return null;
        return (
          <div className="bg-blue-50 border border-blue-100 rounded-xl px-4 py-3 text-sm flex flex-wrap gap-x-6 gap-y-1" data-testid="idv-block-info">
            <span><span className="text-gray-500">Block:</span> <strong className="text-gray-900">{b.name}</strong></span>
            <span><span className="text-gray-500">Assembly:</span> <strong className="text-gray-900" data-testid="idv-block-assembly">{b.assembly_name || "—"}</strong></span>
            <span><span className="text-gray-500">Vidhan Sabha Prabhari:</span> <strong className="text-gray-900" data-testid="idv-block-prabhari">{pr?.name || "Not assigned"}</strong>{pr?.phone ? <span className="text-gray-600"> · {pr.phone}</span> : null}</span>
            <span className="text-gray-500">{b.district_name ? `${b.district_name} District` : ""}</span>
          </div>
        );
      })()}

      {legend.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-gray-500" aria-label="District colour legend">
          <span className="font-semibold uppercase tracking-wide text-gray-400 mr-1">Districts</span>
          {legend.map((d) => {
            const c = districtColor(d.id);
            return <span key={d.id} className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-gray-700" style={{ backgroundColor: c.bg, boxShadow: `inset 0 0 0 1px ${c.accent}66` }}><span className="w-2 h-2 rounded-full" style={{ backgroundColor: c.accent }} />{d.name}</span>;
          })}
        </div>
      )}

      {/* PERSONS VIEW — the Total Assigned Person drill-down, server-side
          paginated. The count on the card equals personsPagination.total. */}
      {personsView ? (
        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-gray-500">
                <tr>
                  <th className="px-4 py-2.5 font-semibold whitespace-nowrap">Assigned Person</th>
                  <th className="px-4 py-2.5 font-semibold whitespace-nowrap">Designation</th>
                  <th className="px-4 py-2.5 font-semibold whitespace-nowrap">{isState ? "Level" : locLabel}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {loading && persons.length === 0 ? (
                  <tr><td colSpan={3} className="px-4 py-10 text-center text-gray-400"><Loader2 className="animate-spin inline text-[#164FA3]" /></td></tr>
                ) : persons.length === 0 ? (
                  <tr><td colSpan={3} className="px-4 py-10 text-center text-gray-400">No assigned persons match the current filters.</td></tr>
                ) : persons.map((p, i) => (
                  <Fragment key={`${p.contact_id}:${p.designation_id}:${p.location_id}:${i}`}>
                  {headRowsFor(persons, i, (x) => memberHeads(geo, x)).map((h) => <HeadRow key={h.key} h={h} colSpan={3} testId="idv-member-head" memberCount={memberStats.get(h.key)} />)}
                  <tr style={bandStyle(p.district_id)} className="hover:brightness-95">
                    <td className="px-4 py-2.5">
                      <span className="inline-flex items-center gap-2">
                        <Avatar name={p.person_name} src={p.photo_url} size={28} className="bg-[#164FA3]/10 border border-gray-200" textClassName="text-[#164FA3] text-[10px]" />
                        <span className="leading-tight">
                          <button type="button" onClick={() => setEditId(p.contact_id)} data-testid="idv-edit-person" title="Edit this worker"
                            className="block text-left text-gray-900 font-medium hover:text-[#164FA3] hover:underline">{p.person_name}</button>
                          {/* The worker's own saved Assembly (from Contacts), shown under the name. */}
                          <span className={`block text-[11px] ${p.assembly_name ? "text-gray-600" : "text-gray-600 italic"}`}>{p.assembly_name || "Assembly not set"}</span>
                          {/* Age | Education | Vehicle — from this worker's own profile. */}
                          {p.profile ? <span className="block text-[11px] text-[#164FA3] font-medium" data-testid="idv-person-profile">{p.profile}</span> : null}
                        </span>
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-gray-700">{p.designation_name}</td>
                    <td className="px-4 py-2.5">
                      <span className="inline-flex items-center gap-1.5 text-gray-900"><MapPin size={14} className="text-[#164FA3]" />{p.location_name}</span>
                    </td>
                  </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {/* Pagination — controls the page only; the count above is the full set. */}
          {personsPagination.total > 0 && (
            <div className="flex items-center justify-between flex-wrap gap-2 px-4 py-3 border-t border-gray-100">
              <div className="text-xs text-gray-500">
                Showing {(personsPagination.page - 1) * personsPagination.pageSize + 1}–{Math.min(personsPagination.page * personsPagination.pageSize, personsPagination.total)} of {personsPagination.total.toLocaleString()} assigned persons
              </div>
              <div className="flex items-center gap-1">
                <button disabled={personsPagination.page <= 1} onClick={() => setPpage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 rounded-lg border border-gray-200 text-sm font-semibold text-gray-700 disabled:opacity-40 hover:bg-gray-50">Prev</button>
                <span className="text-xs text-gray-500 px-2">Page {personsPagination.page} / {personsPagination.totalPages}</span>
                <button disabled={personsPagination.page >= personsPagination.totalPages} onClick={() => setPpage((p) => Math.min(personsPagination.totalPages, p + 1))}
                  className="px-3 py-1.5 rounded-lg border border-gray-200 text-sm font-semibold text-gray-700 disabled:opacity-40 hover:bg-gray-50">Next</button>
              </div>
            </div>
          )}
        </div>
      ) : /* Matrix table: Location → Designation → Assigned Person → Status */
      levelDesignations.length === 0 && !loading ? (
        <div className="bg-white rounded-2xl border border-gray-200 p-10 text-center text-gray-400">
          No {levelLabel}-level designations are configured. Map a designation to the {levelLabel} level in Master Data → Designation.
        </div>
      ) : loading && rows.length === 0 ? (
        <div className="flex h-40 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>
      ) : (
        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-gray-500">
                <tr>
                  <th className="px-4 py-2.5 font-semibold whitespace-nowrap">{isState ? "Level" : locLabel}</th>
                  <th className="px-4 py-2.5 font-semibold whitespace-nowrap">Designation</th>
                  <th className="px-4 py-2.5 font-semibold whitespace-nowrap">Assigned Person</th>
                  <th className="px-4 py-2.5 font-semibold whitespace-nowrap text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.length === 0 ? (
                  <tr><td colSpan={4} className="px-4 py-10 text-center text-gray-400">No records match the current filters.</td></tr>
                ) : rows.map((r, i) => (
                  <Fragment key={`${r.location_id}:${r.designation_id}`}>
                  {headRowsFor(rows, i, (x) => groupHeads(geo, x)).map((h) => (
                    <HeadRow key={h.key} h={h} colSpan={4} testId="idv-group-head" level={geo} stats={h.showPrabhari ? null : headStats.get(h.key)}
                      wa={h.showPrabhari ? { rows: asmRows.get(String(r.assembly_id ?? "x")) || [], selected: waSel, rowKey, assemblyName: r.assembly_name, onToggleAll: (on) => toggleAssembly(r.assembly_id, on) } : null} />
                  ))}
                  <tr style={bandStyle(r.district_id)} className="hover:brightness-95">
                    <td className="px-4 py-2.5">
                      <span className="inline-flex items-center gap-1.5 font-medium text-gray-900">
                        {/* Block level: tick vacant posts to send to the Vidhan Sabha Prabhari on WhatsApp. */}
                        {geo === "block" && (
                          <input type="checkbox" data-testid="idv-wa-row" disabled={r.filled} checked={!r.filled && waSel.has(rowKey(r))} onChange={() => toggleRow(r)}
                            title={r.filled ? "Already filled" : "Include this vacant post in the WhatsApp message"} className="accent-[#25D366] w-4 h-4 mr-1 disabled:opacity-30" />
                        )}
                        <MapPin size={14} className="text-[#164FA3]" />{r.location_name}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-gray-700">{r.designation_name}</td>
                    <td className="px-4 py-2.5">
                      {r.filled ? (
                        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                          {r.people.map((p) => (
                            <button type="button" key={p.id} onClick={() => setEditId(p.id)} data-testid="idv-edit-person" title="Edit this worker"
                              className="inline-flex items-center gap-2 text-left rounded-lg hover:bg-white/70 hover:ring-1 hover:ring-[#164FA3]/30 px-1 -mx-1">
                              <Avatar name={p.person_name} src={p.photo_url} size={28} className="bg-[#164FA3]/10 border border-gray-200" textClassName="text-[#164FA3] text-[10px]" />
                              <span className="leading-tight">
                                <span className="block text-gray-900">{p.person_name}</span>
                                <span className={`block text-[11px] ${p.assembly_name ? "text-gray-600" : "text-gray-600 italic"}`}>{p.assembly_name || "Assembly not set"}</span>
                                {p.profile ? <span className="block text-[11px] text-[#164FA3] font-medium" data-testid="idv-person-profile">{p.profile}</span> : null}
                              </span>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <button type="button" onClick={() => setAddFor(r)} title="Add a contact for this post" data-testid="idv-add-contact"
                          className="text-xs font-semibold text-amber-700 bg-amber-50 hover:bg-amber-100 px-2.5 py-1 rounded-full">Not Assigned · + Add</button>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {r.filled
                        ? <span className="inline-flex items-center gap-1 text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full text-xs font-semibold"><CheckCircle2 size={12} /> Filled</span>
                        : <button type="button" onClick={() => setAddFor(r)} title="Add a contact for this vacant post" data-testid="idv-blank"
                            className="inline-flex items-center gap-1 text-amber-700 bg-amber-50 hover:bg-amber-100 hover:ring-1 hover:ring-amber-300 px-2 py-0.5 rounded-full text-xs font-semibold cursor-pointer"><Circle size={12} /> Blank</button>}
                    </td>
                  </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function CountCard({ label, value, tone, hint, onClick, active }) {
  const tones = {
    blue: "bg-[#164FA3]/5 border-[#164FA3]/15 text-[#164FA3]",
    green: "bg-emerald-50 border-emerald-100 text-emerald-700",
    amber: "bg-amber-50 border-amber-100 text-amber-700",
    violet: "bg-violet-50 border-violet-100 text-violet-700",
  };
  const clickable = typeof onClick === "function";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!clickable}
      className={`text-left rounded-2xl border p-4 transition-shadow ${tones[tone]} ${clickable ? "cursor-pointer hover:shadow-sm" : "cursor-default"} ${active ? "ring-2 ring-offset-1 ring-current" : ""}`}
    >
      <div className="text-[11px] font-semibold uppercase tracking-wide opacity-70">{label}</div>
      <div className="text-2xl font-bold mt-0.5">{Number(value || 0).toLocaleString()}</div>
      {hint ? <div className="text-[11px] font-medium opacity-60 mt-0.5">{hint}</div> : null}
    </button>
  );
}

// HIERARCHY GROUPING (District → Assembly → Block — Lok Sabha is not a political location). The server orders rows along the
// location chain; these helpers give the headings a row sits under, and a heading row is drawn whenever one changes.
// District level: none; Assembly level: District; Block level: District → Assembly (with its Vidhan Sabha Prabhari, fetched
// automatically).
// ZONE heading (v0.1.743): every District / Assembly / Block / Member list is grouped Zone-wise first (Zone 1 … 15 in the Master
// Data sequence, each in its fixed Zone colour — the same colours as Designation Vacancies), then District → Assembly.
function zoneHead(r) {
  const label = r.zone_id == null ? "Zone not set"
    : r.zone_old ? `${r.zone_name} — old zone (not in Master Data)`
    : /\bzone\b/i.test(r.zone_name || "") ? r.zone_name : `${r.zone_name} Zone`;
  return { key: `z:${r.zone_id ?? "x"}`, depth: 0, zone: true, label, zone_no: r.zone_old ? null : r.zone_sort, color: r.zone_old ? null : zoneColor(r.zone_sort) };
}
function groupHeads(level, r) {
  const heads = [];
  if (!["district", "assembly", "block"].includes(level)) return heads;
  heads.push(zoneHead(r));
  if (level === "district") return heads;
  heads.push({ key: `d:${r.district_id ?? "x"}`, depth: 1, label: r.district_name ? `${r.district_name} District` : "District not set", zc: zoneColor(r.zone_sort) });
  if (level === "block") heads.push({ key: `a:${r.assembly_id ?? "x"}`, depth: 2, label: r.assembly_name ? `${r.assembly_name} Assembly` : "Assembly not set", prabhari: r.assembly_prabhari || null, showPrabhari: true });
  return heads;
}
// Members list: District → Assembly → (All Assembly Members | <Block> Block Members). The District level groups by
// District only.
function memberHeads(level, p) {
  const heads = [];
  if (!["district", "assembly", "block"].includes(level)) return heads;
  heads.push(zoneHead(p));
  heads.push({ key: `d:${p.district_id ?? "x"}`, depth: 1, label: p.district_name ? `${p.district_name} District` : "District not set", zc: zoneColor(p.zone_sort) });
  if (level === "assembly" || level === "block") {
    heads.push({ key: `a:${p.assembly_id ?? "x"}`, depth: 2, label: p.assembly_name_h ? `${p.assembly_name_h} Assembly` : "Assembly not set" });
    heads.push(p.block_id != null
      ? { key: `b:${p.block_id}`, depth: 3, label: `${/\bblock\s*$/i.test(p.block_name || "") ? p.block_name : `${p.block_name} Block`} Members`, sub: true }
      : { key: `b:asm:${p.assembly_id ?? "x"}`, depth: 3, label: "All Assembly Members", sub: true });
  }
  return heads;
}
const HEAD_STYLE = [
  "font-bold text-sm",                                              // Zone (coloured inline by its Zone colour)
  "bg-[#164FA3]/[0.08] text-[#164FA3] font-bold text-sm",           // District
  "bg-amber-50/60 text-amber-900 font-semibold text-[13px]",        // Assembly
  "bg-white text-gray-500 font-semibold text-[11px] uppercase tracking-wide",
];
const HEAD_PAD = ["pl-3", "pl-7", "pl-10", "pl-14"];
// Heading rows to draw before row i (those whose key differs from the previous row's heading at that depth).
function headRowsFor(list, i, headsOf) {
  const cur = headsOf(list[i]);
  const prev = i > 0 ? headsOf(list[i - 1]) : [];
  const out = [];
  let changed = false;
  for (let k = 0; k < cur.length; k++) {
    if (changed || !prev[k] || prev[k].key !== cur[k].key) { changed = true; out.push(cur[k]); }
  }
  return out;
}
function HeadRow({ h, colSpan, testId, wa = null, stats = null, level = "", memberCount = null }) {
  // Assembly heading at Block level: counts + select-all + WhatsApp to the Vidhan Sabha Prabhari.
  const vacant = wa ? wa.rows.filter((r) => !r.filled) : [];
  const picked = wa ? vacant.filter((r) => wa.selected.has(wa.rowKey(r))) : [];
  const members = wa ? wa.rows.reduce((n, r) => n + (r.people?.length || 0), 0) : 0;
  const blocks = wa ? new Set(wa.rows.map((r) => r.location_id)).size : 0;
  const allOn = vacant.length > 0 && picked.length === vacant.length;
  const send = () => {
    const list = picked.length ? picked : vacant;     // nothing ticked = every vacant post of this Assembly
    const url = whatsappUrl(h.prabhari?.phone, vacancyMessage(list));
    if (url) window.open(url, "_blank", "noopener,noreferrer");
  };
  return (
    <tr className={`${HEAD_STYLE[h.depth] || HEAD_STYLE[3]} ${h.zone && !h.color ? "bg-gray-100 text-gray-600" : ""}`} data-testid={h.zone ? "idv-zone-head" : testId}
      data-zone-no={h.zone ? (h.zone_no ?? "") : undefined}
      style={h.zone && h.color ? { background: `${h.color}1A`, color: h.color, boxShadow: `inset 4px 0 0 ${h.color}` } : h.zc ? { boxShadow: `inset 4px 0 0 ${h.zc}80` } : undefined}>
      <td colSpan={colSpan} className={`${HEAD_PAD[h.depth] || "pl-4"} pr-4 py-2`}>
        {h.zone && h.zone_no && (
          <span className="inline-flex items-center justify-center min-w-6 h-6 px-1 mr-2 rounded-full text-white text-[12px] font-bold align-middle" style={{ background: h.color }} data-testid="idv-zone-no">{h.zone_no}</span>
        )}
        {wa && (
          <input type="checkbox" checked={allOn} disabled={!vacant.length} onChange={(e) => wa.onToggleAll(e.target.checked)} data-testid="idv-wa-all"
            title="Select every vacant post of this Assembly" className="accent-[#25D366] w-4 h-4 mr-2 align-middle disabled:opacity-30" />
        )}
        <span>{h.label}</span>
        {stats && (
          <span className="ml-2 normal-case tracking-normal font-normal text-[11px] text-gray-600" data-testid="idv-head-counts">
            ({h.zone && level !== "district" ? <><strong className="text-gray-800">{stats.dist.size}</strong> district{stats.dist.size === 1 ? "" : "s"} · </> : null}
            {level === "block" || level === "assembly" ? <><strong className="text-gray-800">{stats.asm.size}</strong> assembl{stats.asm.size === 1 ? "y" : "ies"} · </> : null}
            {level === "block" ? <><strong className="text-gray-800">{stats.loc.size}</strong> block{stats.loc.size === 1 ? "" : "s"} · </> : level === "district" ? <><strong className="text-gray-800">{stats.loc.size}</strong> district{stats.loc.size === 1 ? "" : "s"} · </> : null}
            <strong className="text-emerald-700">{stats.members}</strong> member{stats.members === 1 ? "" : "s"} · <strong className="text-amber-700">{stats.vacant}</strong> vacant)
          </span>
        )}
        {memberCount != null && (
          <span className="ml-2 normal-case tracking-normal font-normal text-[11px] text-gray-600" data-testid="idv-member-head-count">
            (<strong className="text-emerald-700">{memberCount}</strong> member{memberCount === 1 ? "" : "s"})
          </span>
        )}
        {wa && (
          <span className="ml-2 normal-case font-normal text-[11px] text-gray-600" data-testid="idv-asm-counts">
            ({blocks} block{blocks === 1 ? "" : "s"} · <strong className="text-emerald-700">{members}</strong> member{members === 1 ? "" : "s"} · <strong className="text-amber-700">{vacant.length}</strong> vacant{picked.length ? <> · <strong className="text-[#128C7E]">{picked.length}</strong> selected</> : null})
          </span>
        )}
        {h.showPrabhari && (
          <span className="ml-3 normal-case font-normal text-xs text-gray-600" data-testid="idv-asm-prabhari">
            Vidhan Sabha Prabhari: {h.prabhari ? <strong className="text-gray-800">{h.prabhari.name}</strong> : <em className="text-gray-400">Not assigned</em>}
            {h.prabhari?.phone ? <a href={`tel:${h.prabhari.phone}`} className="ml-1.5 inline-flex items-center gap-0.5 text-[#164FA3] hover:underline"><Phone size={10} />{h.prabhari.phone}</a> : null}
          </span>
        )}
        {wa && (
          <button type="button" onClick={send} disabled={!h.prabhari?.phone || !vacant.length} data-testid="idv-wa-send"
            title={!h.prabhari?.phone ? "No mobile number for the Vidhan Sabha Prabhari" : !vacant.length ? "No vacant posts in this Assembly"
              : `Send ${picked.length || vacant.length} vacant post(s) to ${h.prabhari.name} on WhatsApp`}
            className="float-right inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full bg-[#25D366] text-white text-xs font-semibold normal-case shadow-sm hover:bg-[#1ebe5a] disabled:opacity-40 disabled:cursor-not-allowed">
            <WhatsAppIcon size={15} /> {picked.length ? `Send ${picked.length}` : "Send all vacant"}
          </button>
        )}
      </td>
    </tr>
  );
}
// Location dropdown grouped by the hierarchy: Assembly by District; Block by District › Assembly (District level: one list).
function groupedLocationOptions(level, list) {
  const label = (l) => level === "assembly" ? (l.district_name || "")
    : level === "block" ? [l.district_name, l.assembly_name].filter(Boolean).join(" › ")
    : "";
  const groups = [];
  for (const l of list) {
    const g = label(l);
    if (!groups.length || groups[groups.length - 1].label !== g) groups.push({ label: g, items: [] });
    groups[groups.length - 1].items.push(l);
  }
  return groups;
}

// WhatsApp message for the chosen vacant Block posts — the requested Hindi format, one "Block-Designation" line per post.
function vacancyMessage(list) {
  const lines = list.map((r, i) => `${i + 1}. ${r.location_name}-${r.designation_name}`);
  return [
    "नमस्कार सर/मैडम,",
    "",
    "निम्नलिखित पद वर्तमान में रिक्त हैं:",
    "",
    ...lines,
    "",
    "अतः अनुरोध है कि इन रिक्त पदों को जल्द से जल्द भरवाने की कृपा करें। कृपया इस कार्य को प्राथमिकता देते हुए आवश्यक कार्रवाई करने का कष्ट करें।",
  ].join("\n");
}
// wa.me link to an Indian mobile (10 digits → 91XXXXXXXXXX) with the message pre-filled; null when the number isn't usable.
function whatsappUrl(phone, text) {
  const d = String(phone || "").replace(/\D/g, "");
  const ten = d.length >= 10 ? d.slice(-10) : null;
  if (!ten) return null;
  return `https://wa.me/91${ten}?text=${encodeURIComponent(text)}`;
}
function WhatsAppIcon({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" />
    </svg>
  );
}
