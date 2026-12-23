"use client";

import BlockSelect from "@/components/BlockSelect";
import { useEffect, useMemo, useState, useRef } from "react";
import { Users, Upload, Plus, Search, Loader2, CheckCircle2, Trash2, ClipboardList, UserCheck, UserPlus, UserMinus, MapPin, Download, X, FileSpreadsheet, FileText, AlertTriangle, Camera, Network, Printer, Link2, Copy, Share2, Shuffle } from "lucide-react";
import { shareGenerated, offerFile, responseToFile } from "@/components/pdfShare/fileShare";
import PageHeader from "@/components/PageHeader";
import DesignationMultiSelect, { parseDesignationIdList } from "@/components/contacts/DesignationMultiSelect";
import ImportEditModal from "@/components/contacts/ImportEditModal";
import QualificationField from "@/components/contacts/QualificationField";
import { qualificationLabel } from "@/lib/qualificationOptions";
import VehicleField from "@/components/contacts/VehicleField";
import WorkerProfileFields, { workerProfileFrom, workerProfileChanges, workerAgeError } from "@/components/contacts/WorkerProfileFields";
import { vehicleLabel } from "@/lib/vehicleOptions";
import BusToggle, { BusBadge, BusImg } from "@/components/contacts/BusToggle";
import ActionBar from "@/components/ActionBar";
import FilterMultiSelect from "@/components/FilterMultiSelect";
import { groupDesignationsForFilter, expandDesignationFilterIds } from "@/lib/designationFilterGroups";
import { usePageAccess } from "@/components/usePageAccess";
import { contactSourceLabel } from "@/lib/sourceLabel";
import WingMultiSelect from "@/components/WingMultiSelect";
import DesignationWingRows from "@/components/contacts/DesignationWingRows";
import { deriveRows, normalizeRows, parseDesignationPairs } from "@/lib/designationRows";
import { wingShortLabel } from "@/lib/wingLabel";
import ColumnPicker, { exportColumnsParam, hasNoColumns, NO_COLUMNS_MESSAGE } from "@/components/ColumnPicker";
import { CONTACT_EXPORT_COLUMNS } from "@/lib/contactExportColumns";
import PersonDetailModal from "@/components/PersonDetailModal";
import { isCaller, isSuperAdmin, isSupervisorRole, normalizeRole, ROLES } from "@/lib/permissions";
import CallActionIcons from "@/components/CallActionIcons";
import { hasMemberName } from "@/lib/memberWorkflowShared";
import Avatar from "@/components/Avatar";
import ProfilePhoto from "@/components/ProfilePhoto";

const PAGE_SIZE = 50; // contacts per page — keeps each query light on big tables

// ONE Contacts module, rendered by both /dashboard/admin/contacts and
// /dashboard/supervisor/contacts (each a thin auth-gate wrapper around this
// component — see those two page.js files). Same UI, same layout, same
// workflow either way; this config table is the ONLY place behavior
// branches by role, and every branch is either an API endpoint (so the
// server does the actual territory scoping) or an admin-only convenience
// that was never part of a Supervisor's granted permissions (Add Contact,
// Excel/CSV import, bulk-delete Wrong Numbers, editing a contact's
// geography — see the PUT /api/supervisor/contacts/[id] comment for why
// geo-editing specifically stays admin-only: it's a server-enforced
// restriction, not a UI choice).
const MODES = {
  admin: {
    listUrl: "/api/contacts",
    idsUrl: "/api/contacts/ids",
    bulkDistributeUrl: "/api/contacts/bulk-distribute",
    bulkUnassignUrl: "/api/contacts/bulk-unassign",
    contactUrl: (id) => `/api/contacts/${id}`,
    photoUrl: (id) => `/api/contacts/${id}/photo`,
    callersUrl: "/api/users",
    callersNeedRoleFilter: true, // /api/users returns every user; filter to callers client-side
    teamsUrl: "/api/teams",
    teamMembersUrl: (teamId) => `/api/teams/${teamId}`,
    teamMemberType: "user", // admin's team-member rows carry both user- and worker-type members
    importExcelUrl: "/api/contacts/import-excel",
    uploadCsvUrl: "/api/contacts/upload-csv",
    bulkDeleteWrongUrl: "/api/contacts/bulk-delete",
    addContactUrl: "/api/contacts",
    canAdd: true, canImport: true, canDeleteWrong: true, canEditGeo: true,
    territoryScoped: false,
    breadcrumbTrail: [{ label: "Dashboard", href: "/dashboard/admin" }, { label: "People" }, { label: "Contacts" }],
  },
  supervisor: {
    listUrl: "/api/supervisor/contacts",
    idsUrl: "/api/supervisor/contacts/ids",
    bulkDistributeUrl: "/api/supervisor/contacts/bulk-distribute",
    bulkUnassignUrl: "/api/supervisor/contacts/bulk-unassign",
    contactUrl: (id) => `/api/supervisor/contacts/${id}`,
    photoUrl: (id) => `/api/supervisor/contacts/${id}/photo`,
    callersUrl: "/api/supervisor/contacts/callers",
    callersNeedRoleFilter: false, // already role- and territory-filtered server-side
    teamsUrl: "/api/supervisor/contacts/teams",
    teamMembersUrl: (teamId) => `/api/supervisor/contacts/teams/${teamId}`,
    teamMemberType: null, // this endpoint only ever returns caller-type members
    scopeUrl: "/api/supervisor/contacts/scope",
    addContactUrl: "/api/supervisor/contacts",
    // CSV Import / Upload reuse the shared contacts endpoints (now open to
    // oversight roles) so the 3-dot menu is identical in both dashboards.
    importExcelUrl: "/api/contacts/import-excel",
    uploadCsvUrl: "/api/contacts/upload-csv",
    // Add Contact is enabled — the server stamps the new contact's geography
    // from the supervisor's own territory (see POST /api/supervisor/contacts).
    // bulk-delete-wrong stays admin-only, and geo-editing an existing contact
    // stays server-restricted (see the PUT /api/supervisor/contacts/[id] comment).
    canAdd: true, canImport: true, canDeleteWrong: false, canEditGeo: false,
    territoryScoped: true,
    breadcrumbTrail: [{ label: "Dashboard", href: "/dashboard/supervisor" }, { label: "Contacts" }],
  },
};

// Designation + Wing for one Contact List row: one "Designation – Wing" line per saved assignment, in Designation
// order, every Wing treated alike (Main, SC, ST, Youth, Mahila …) — "Vidhansabha Prabhari – Main". A designation with
// no saved Wing reads "– Wing not set"; a saved Wing tag with no designation reads "No designation – Youth".
function DesignationWingList({ contact: c }) {
  const pairs = Array.isArray(c.designation_wing_list) ? c.designation_wing_list : [];
  const lines = pairs.map((p) => ({ key: `p${p.designation_id}|${p.wing}`, designation: p.designation, wing: p.wing ? (p.wing_label || wingShortLabel(p.wing, p.is_main)) : "" }));
  // Saved Wing tags not already shown with a designation (never repeats a Wing).
  const used = new Set(pairs.filter((p) => p.wing).map((p) => (p.is_main ? "\u0001main" : String(p.wing).toLowerCase())));
  for (const w of String(c.wings || "").split(",").map((x) => x.trim()).filter(Boolean)) {
    const label = wingShortLabel(w);
    const key = label === "Main" ? "\u0001main" : w.toLowerCase();
    if (used.has(key)) continue;
    used.add(key);
    lines.push({ key: `t${w}`, designation: null, wing: label });
  }
  // A contact with no assignment rows of its own (legacy worker-position designation): no Wing is saved for it.
  if (!pairs.length && c.designation_name) {
    String(c.designation_name).split(",").map((x) => x.trim()).filter(Boolean).forEach((d, i) => lines.unshift({ key: `l${i}`, designation: d, wing: "" }));
  }
  if (!lines.length) return "—";
  return (
    <div className="flex flex-col gap-0.5 min-w-[200px]">
      {lines.map((l) => (
        <div key={l.key} data-testid={l.designation ? "designation-wing-pair" : "designation-wing-tag"} className="whitespace-nowrap">
          {l.designation ? <span className="text-gray-800">{l.designation}</span> : <span className="text-gray-400 italic">No designation</span>}
          <span className="text-gray-400"> – </span>
          {l.wing ? <span className="text-[#164FA3] font-medium" data-testid="dw-wing-label">{l.wing}</span>
            : <span className="text-amber-700 italic" data-testid="dw-wing-missing">Wing not set</span>}
        </div>
      ))}
    </div>
  );
}

export default function ContactsModule({ session, mode }) {
  const cfg = MODES[mode];
  const [scopeLoading, setScopeLoading] = useState(cfg.territoryScoped);
  const [hasScope, setHasScope] = useState(!cfg.territoryScoped);
  const [territory, setTerritory] = useState(null); // { level, zone, lok_sabha, district, assembly } — supervisor mode only

  const [contacts, setContacts] = useState([]);
  const [total, setTotal] = useState(0);
  const [users, setUsers] = useState([]); // callers
  const [zones, setZones] = useState([]);
  const [zoneId, setZoneId] = useState("");
  const [lokSabhas, setLokSabhas] = useState([]);
  const [lokSabhaId, setLokSabhaId] = useState("");
  const [districts, setDistricts] = useState([]);
  const [designations, setDesignations] = useState([]);
  const [designationIds, setDesignationIds] = useState([]);
  // Designation filter entries: Level-wise then Rank-wise, each post ONCE (its Wing copies / spelling variants merged).
  // designationIds holds the picked entries; designationQueryIds every designation id they cover (what the server gets).
  const designationGroups = useMemo(() => groupDesignationsForFilter(designations), [designations]);
  const designationQueryIds = useMemo(() => expandDesignationFilterIds(designationIds, designationGroups), [designationIds, designationGroups]);
  // Wings filter — options come from Master Data (/api/wings); selecting wing(s)
  // narrows the list to contacts whose designation belongs to those wings.
  const [wingOptions, setWingOptions] = useState([]); // [{value,label}]
  const [wingSel, setWingSel] = useState(() => new Set());
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE); // configurable (20/25/50/100)
  const [search, setSearch] = useState("");
  // Which tool panel is open from its icon: "" | "search" (Search & Filters) | "distribute" (Distribute Contacts Across Callers).
  const [toolPanel, setToolPanel] = useState("");
  // "Added date" filter — contacts.created_at, single IST calendar date or a range.
  const [addedMode, setAddedMode] = useState("single"); // "single" | "range"
  const [addedOn, setAddedOn] = useState("");
  const [addedFrom, setAddedFrom] = useState("");
  const [addedTo, setAddedTo] = useState("");
  // Active count-card filter: "" | "has_address" | "has_photo". Clicking the
  // Address / Photo Update count card filters the list to EXACTLY the records
  // that card counts (same backend flag), so the count and the list always match.
  // Photo / No Photo / Address / No Address checkboxes (Search & Filters). NONE ticked by default = ALL contacts. Each pair is
  // opposite (ticking Photo unticks No Photo and vice versa; the same for Address / No Address); the two pairs work alone or
  // together. Values: "" = not applied, "1" = only WITH, "0" = only WITHOUT. (Not applied in the Wrong # / Duplicates views.)
  const [hasAddressF, setHasAddressF] = useState("");
  const [hasPhotoF, setHasPhotoF] = useState("");
  const [hasBusF, setHasBusF] = useState("");   // "Bus" checkbox: "1" = only contacts marked Bus
  const mediaParams = () => ({ ...(hasAddressF ? { has_address: hasAddressF } : {}), ...(hasPhotoF ? { has_photo: hasPhotoF } : {}), ...(hasBusF ? { has_bus: hasBusF } : {}) });
  // Initialise from a ?filter= deep-link (e.g. sidebar "Wrong Numbers") on the
  // very first render, so every load uses the right filter and none race in as
  // the default. This component only mounts client-side, so reading the URL
  // here is safe.
  const [filter, setFilter] = useState(() => {
    if (typeof window !== "undefined") {
      const f = new URLSearchParams(window.location.search).get("filter");
      if (f && ["all", "pending", "done", "assigned", "pool", "duplicates", "wrong"].includes(f)) return f;
    }
    // Default is ALL (not Pending): a plain open/refresh shows every accessible
    // contact. An explicit ?filter=<status> in the URL still wins, but nothing is
    // read from localStorage/cookies, so a stale "pending" can never sneak back.
    return "all";
  }); // all | pending | done | assigned | pool | duplicates | wrong
  const [districtId, setDistrictId] = useState("");
  const [assemblies, setAssemblies] = useState([]);
  const [assemblyIds, setAssemblyIds] = useState([]);
  const [assignedTo, setAssignedTo] = useState([]); // selected caller ids (strings) - any of them
  const [sourceF, setSourceF] = useState(""); // "" = any source | "unfiltered_calls"
  const [rfaF, setRfaF] = useState("");       // "" = any | pending | correct | incorrect (the contact's saved RfA review status)
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  // Contacts → Worker Registration: generate (or reuse) a registration link
  // for a selected Contact. genBusyId = the contact whose link is being generated;
  // genResult = the returned link/credentials to show once.
  // The Generate Link action: Admin mode as before, or a Supervisor who holds the "contact_registration_link" permission (the API re-checks it).
  const { pages: myPagesForLink } = usePageAccess();
  const canGenerateLink = mode === "supervisor" && Array.isArray(myPagesForLink) && myPagesForLink.includes("contact_registration_link");
  const [genBusyId, setGenBusyId] = useState(null);
  const [genResult, setGenResult] = useState(null);
  async function generateLink(c) {
    if (genBusyId) return;
    setGenBusyId(c.id); setError("");
    try {
      const r = await fetch("/api/registration/workers/from-contact", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contact_id: c.id }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d?.message || "Could not generate the registration link."); return; }
      setGenResult({ ...d, contact: c });
      setMessage(d.reused ? `${c.person_name} already has a registration link — reused.` : `Registration link generated for ${c.person_name}.`);
    } catch { setError("Could not generate the registration link."); }
    finally { setGenBusyId(null); }
  }
  const [showAdd, setShowAdd] = useState(false);
  const [editingIndex, setEditingIndex] = useState(null); // index into `contacts`, or null
  const [editNavBusy, setEditNavBusy] = useState(false); // fetching an adjacent page mid-edit
  const [taskFor, setTaskFor] = useState(null); // contact to create a task for
  const [viewingContact, setViewingContact] = useState(null); // contact row to show in the detail modal, or null
  const [showImport, setShowImport] = useState(false);
  const [showImportEdit, setShowImportEdit] = useState(false); // separate bulk-UPDATE import
  const [uploading, setUploading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [bulkCallers, setBulkCallers] = useState([]); // selected caller ids
  const [teams, setTeams] = useState([]);
  const [bulkTeam, setBulkTeam] = useState("");
  const [bulkMode, setBulkMode] = useState("even"); // even | perCaller
  const [perCaller, setPerCaller] = useState(100);
  // §8: default OFF — pooling preserves existing assignments and only hands out
  // unassigned pool contacts. Ticking it is an explicit opt-in to pull matching
  // contacts off other callers.
  const [reassignOthers, setReassignOthers] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  // Filter-independent status breakdown for the Assignment Summary — always
  // shows the full picture (Pending/Assigned/Pool/Done) regardless of which
  // status pill is currently active, scoped by the same geo/designation filters.
  const [counts, setCounts] = useState({ pending: 0, assigned: 0, pool: 0, done: 0, address: 0, photo: 0, membership: 0 });
  const [countsLoading, setCountsLoading] = useState(true);
  // Bulk checkbox selection — an explicit set of contact ids. Empty means
  // "act on everything matching the current filters" (the original,
  // unchanged behavior); non-empty means "act on exactly these contacts".
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [selectingAll, setSelectingAll] = useState(false);
  // Server-side sort. sortKey "" = the default order; otherwise a whitelisted
  // column sorted asc/desc IN THE DATABASE over the complete filtered set (never a
  // client-side sort of one page), and the SAME order the exports use.
  const [sortKey, setSortKey] = useState("");
  const [sortDir, setSortDir] = useState("asc");
  // Export column selection — all columns checked by default. When the user
  // deselects some, only the checked columns are exported (Excel + PDF).
  const CONTACT_COL_KEYS = CONTACT_EXPORT_COLUMNS.map((c) => c.key);
  const [exportColumns, setExportColumns] = useState(CONTACT_COL_KEYS);
  const fileRef = useRef(null);
  const loadSeq = useRef(0);
  const countSeq = useRef(0);

  // Resolve the supervisor's own territory once (supervisor mode only), then
  // seed the geo filters to it (locking the levels at/above the anchor — see
  // the JSX below).
  useEffect(() => {
    if (!cfg.territoryScoped) return;
    fetch(cfg.scopeUrl).then((r) => r.json()).then((d) => {
      setHasScope(!!d.has_scope);
      setTerritory(d.territory || null);
      if (d.territory) {
        if (d.territory.zone) setZoneId(String(d.territory.zone.id));
        if (d.territory.lok_sabha) setLokSabhaId(String(d.territory.lok_sabha.id));
        if (d.territory.district) setDistrictId(String(d.territory.district.id));
        if (d.territory.assembly) setAssemblyIds([d.territory.assembly.id]);
      }
      setScopeLoading(false);
    }).catch(() => setScopeLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reload the page of results whenever a filter or the page number changes.
  useEffect(() => { if (!scopeLoading) load({ dedupe: true }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [scopeLoading, filter, zoneId, lokSabhaId, districtId, assemblyIds, designationIds, designationQueryIds, wingSel, assignedTo, sourceF, rfaF, addedMode, addedOn, addedFrom, addedTo, page, pageSize, hasAddressF, hasPhotoF, hasBusF, sortKey, sortDir]);
  // Any filter change (not a page change) jumps back to page 1 and drops any
  // bulk selection — a selection made under one filter view shouldn't silently
  // carry over and get acted on under a different one.
  useEffect(() => { setPage(1); setSelectedIds(new Set()); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [filter, zoneId, lokSabhaId, districtId, assemblyIds, designationIds, wingSel, assignedTo, sourceF, rfaF, search, hasAddressF, hasPhotoF, hasBusF, addedMode, addedOn, addedFrom, addedTo]);
  // A SORT change re-orders the whole set, so jump to page 1 — but KEEP the
  // selection (it's tracked by id and stays valid regardless of order/page).
  useEffect(() => { setPage(1); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [sortKey, sortDir]);

  useEffect(() => {
    fetch(cfg.callersUrl).then((r) => r.json()).then((d) => {
      const list = d.users || [];
      setUsers(cfg.callersNeedRoleFilter ? list.filter((u) => normalizeRole(u.role) === ROLES.CALLER) : list);
    });
    // Zone options: admin always, and supervisor too. A configured supervisor's
    // zone dropdown stays locked to their own zone (see the JSX), so loading the
    // full list is harmless there; an UNCONFIGURED (full-oversight) supervisor
    // has no locked zone, so the dropdown must offer every zone — same list the
    // Super Admin Contacts page uses (reuses the identical /api/locations loader).
    fetch("/api/locations?type=zone").then((r) => r.json()).then((d) => setZones(d.locations || []));
    fetch("/api/designations").then((r) => r.json()).then((d) => setDesignations(d.designations || []));
    fetch("/api/wings").then((r) => (r.ok ? r.json() : { wings: [] })).then((d) => setWingOptions((d.wings || []).map((w) => ({ value: w.name, label: wingShortLabel(w.name, Number(w.is_main) === 1) })))).catch(() => {});
    fetch(cfg.teamsUrl).then((r) => r.json()).then((d) => setTeams(d.teams || [])).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Assignment Summary counts — independent of the active status pill.
  useEffect(() => { if (!scopeLoading) loadCounts({ dedupe: true }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [scopeLoading, zoneId, lokSabhaId, districtId, assemblyIds, designationIds, designationQueryIds, assignedTo]);
  const lastCountsKey = useRef({ key: "", at: 0 });
  async function loadCounts({ dedupe = false } = {}) {
    const base = new URLSearchParams();
    if (zoneId) base.set("zone_id", zoneId);
    if (lokSabhaId) base.set("lok_sabha_id", lokSabhaId);
    if (districtId) base.set("district_id", districtId);
    if (assemblyIds.length) base.set("assembly_ids", assemblyIds.join(","));
    if (designationIds.length) base.set("designation_ids", designationQueryIds.join(","));
    // Caller-wise counts too (§8): the status counts must reflect the SAME
    // caller + designation scope the list uses, so the badge count can never
    // differ from the actual filtered/pooled records.
    if (assignedTo.length) base.set("assigned_to", assignedTo.join(","));
    if (sourceF) base.set("source", sourceF);
    if (rfaF) base.set("rfa_status", rfaF);
    // ONE request for every count card (?counts=1), instead of six. Skipped when the same counts were just loaded.
    base.set("counts", "1");
    const key = base.toString();
    // Effects can fire several times while the page settles (same filters): don't repeat an identical request.
    if (dedupe && key === lastCountsKey.current.key && Date.now() - lastCountsKey.current.at < 3000) return;   // the same request is already loading / just loaded
    lastCountsKey.current = { key, at: Date.now() };
    const seq = ++countSeq.current;
    setCountsLoading(true);
    let c = null;
    try {
      const r = await fetch(`${cfg.listUrl}?${base}`, { cache: "no-store" });
      c = r.ok ? (await r.json()).counts : null;
    } catch (e) { c = null; }
    const { pending = 0, assigned = 0, pool = 0, done = 0, address = 0, photo = 0, total: membership = 0 } = c || {};
    if (seq !== countSeq.current) return;
    setCounts({ pending, assigned, pool, done, address, photo, membership });
    setCountsLoading(false);
  }

  // Selecting a team pre-selects all its caller members for distribution.
  async function loadTeamCallers(teamId) {
    setBulkTeam(teamId);
    if (!teamId) return;
    const r = await fetch(cfg.teamMembersUrl(teamId));
    if (!r.ok) return;
    const d = await r.json();
    const callerIds = users.map((u) => u.id);
    const memberCallerIds = (d.members || [])
      .filter((m) => (cfg.teamMemberType ? m.member_type === cfg.teamMemberType : true) && callerIds.includes(m.user_id))
      .map((m) => m.user_id);
    setBulkCallers(memberCallerIds);
    if (memberCallerIds.length === 0) {
      setError(cfg.territoryScoped ? "This team has no caller accounts in your territory." : "This team has no caller accounts as members. Add users to the team first.");
    } else setError("");
  }

  function toggleBulkCaller(id) {
    setBulkCallers((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);
  }

  // Bulk checkbox selection — individual toggle, toggle the whole loaded
  // page, fetch+select every id matching the current filters (across every
  // page), or clear.
  function toggleSelect(id) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  const pageIds = contacts.map((c) => c.id);
  const pageFullySelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id));
  function toggleSelectPage() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (pageFullySelected) pageIds.forEach((id) => next.delete(id));
      else pageIds.forEach((id) => next.add(id));
      return next;
    });
  }
  async function selectAllMatching() {
    setSelectingAll(true);
    try {
      const r = await fetch(`${cfg.idsUrl}?${buildParams(1)}`);
      const d = await r.json();
      setSelectedIds(new Set(d.ids || []));
    } catch {
      setError("Couldn't select all — network error.");
    } finally {
      setSelectingAll(false);
    }
  }
  function clearSelection() { setSelectedIds(new Set()); }

  // Distribute contacts across the selected callers (even split or N each) —
  // either exactly the checked contacts (if any are selected), or everything
  // matching the current filters (the original, unchanged default).
  async function bulkDistribute() {
    setMessage(""); setError("");
    if (bulkCallers.length === 0) { setError("Select at least one caller to distribute to."); return; }
    const names = bulkCallers.map((id) => users.find((u) => u.id === id)?.username).filter(Boolean).join(", ");
    const desc = bulkMode === "perCaller"
      ? `${perCaller} contacts each to ${bulkCallers.length} caller(s): ${names}`
      : `evenly across ${bulkCallers.length} caller(s): ${names}`;
    const hasSelection = selectedIds.size > 0;
    const desigNames = designationGroups.filter((d) => designationIds.includes(d.id)).map((d) => d.name);
    const desigLabel = desigNames.length ? ` with designation ${desigNames.map((n) => `"${n}"`).join(", ")}` : "";
    const skipNote = !hasSelection && filter === "pending" ? " (Already-called contacts are excluded — you're viewing Pending only.)" : "";
    const targetDesc = hasSelection
      ? `${selectedIds.size} selected contact${selectedIds.size === 1 ? "" : "s"}`
      : `${filter !== "all" ? filter + " " : ""}contacts${cfg.territoryScoped ? " in your territory" : (districtId ? " in this district" : "")}${desigLabel}`;
    if (!confirm(`Distribute ${targetDesc} — ${desc}?${skipNote}`)) return;
    setBulkBusy(true);
    try {
      const r = await fetch(cfg.bulkDistributeUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          caller_ids: bulkCallers,
          mode: bulkMode,
          per_caller: bulkMode === "perCaller" ? Number(perCaller) : undefined,
          reassign: reassignOthers,
          ...(hasSelection ? { contact_ids: [...selectedIds] } : {
            status: filter,
            // Send EVERY active list filter so distribution acts on exactly the
            // same people the filtered list shows.
            zone_id: zoneId || undefined,
            lok_sabha_id: lokSabhaId || undefined,
            district_id: districtId || undefined,
            assembly_ids: assemblyIds.length ? assemblyIds.join(",") : undefined,
            designation_ids: designationIds.length ? designationQueryIds.join(",") : undefined,
            search: search || undefined,
            // Photo / Address checkboxes — the same rule as the list.
            ...(filter !== "duplicates" && filter !== "wrong" ? mediaParams() : {}),
          }),
        }),
      });
      const d = await r.json();
      if (!r.ok) { setError(d.message || "Distribute failed"); return; }
      const breakdown = Object.entries(d.per_caller_counts || {}).map(([u, n]) => `${u}: ${n}`).join(", ");
      // A matched/assigned gap only ever has one legitimate cause: "N per
      // caller" × callers capping the batch below the full match. In "even"
      // mode there's no cap at all, so matched should always equal assigned —
      // if it doesn't there, that's a real failure, not a capacity note.
      const capNote = bulkMode === "perCaller" && d.matched_total > d.assigned
        ? ` (${d.matched_total} contacts matched${hasSelection ? " your selection" : " your filters"}; ${d.matched_total - d.assigned} weren't included because "N per caller" × callers is smaller than the match — raise the per-caller count or add callers to cover them all.)`
        : "";
      const failed = d.failed > 0 ? ` ⚠ ${d.failed} failed to save — check the server log.` : "";
      const postNote = d.post_skipped ? ` ${d.post_skipped} selected contact${d.post_skipped === 1 ? " has" : "s have"} a designation other than Member — not assigned here (they go to their Zone's Permanent Caller).` : " Only Member contacts are distributed; other designations go to their Zone's Permanent Caller.";
      setMessage(`✓ Distributed ${d.assigned} of ${d.matched_total} ${hasSelection ? "selected" : "matching"} Member contacts — ${breakdown || "none matched"}.${capNote}${failed}${postNote}`);
      clearSelection();
      load();
      loadCounts();
    } catch {
      setError("Distribute failed — network error.");
    } finally {
      setBulkBusy(false);
    }
  }

  // Recall contacts from callers' workspaces — back to the pool, nothing deleted.
  // Respects the SAME scope the list shows: an explicit checkbox selection recalls
  // exactly those contacts; otherwise the active caller + designation + geo +
  // status + search filters decide, so recalling "designation X" removes ONLY the
  // matching contacts, never the caller's whole assignment (BUG #10).
  async function bulkRecall() {
    setMessage(""); setError("");
    const hasSelection = selectedIds.size > 0;
    const desigNames = designationGroups.filter((d) => designationIds.includes(d.id)).map((d) => d.name);
    const desigLabel = desigNames.length ? ` with designation ${desigNames.map((n) => `"${n}"`).join(", ")}` : "";
    const callerLabel = bulkCallers.length > 0
      ? `${bulkCallers.length} selected caller(s)`
      : (assignedTo.length ? "the selected caller(s)" : (cfg.territoryScoped ? "callers in your territory" : "callers"));
    const scope = hasSelection
      ? `${selectedIds.size} selected contact(s)`
      : `${filter !== "all" ? filter + " " : ""}contacts${desigLabel} from ${callerLabel}`;
    if (!confirm(`Return ${scope} to the pool? Only these contacts are affected — every other designation and caller stays assigned. Contacts stay in the database; completed calls are not touched.`)) return;
    setBulkBusy(true);
    try {
      const r = await fetch(cfg.bulkUnassignUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          caller_ids: bulkCallers,
          ...(hasSelection ? { contact_ids: [...selectedIds] } : {
            assigned_to: assignedTo.length ? assignedTo.join(",") : undefined,
            status: filter,
            zone_id: zoneId || undefined,
            lok_sabha_id: lokSabhaId || undefined,
            district_id: districtId || undefined,
            assembly_ids: assemblyIds.length ? assemblyIds.join(",") : undefined,
            designation_ids: designationIds.length ? designationQueryIds.join(",") : undefined,
            search: search || undefined,
          }),
        }),
      });
      const d = await r.json();
      if (!r.ok) { setError(d.message || "Recall failed"); return; }
      setMessage(`Returned ${d.unassigned} contact(s) to the pool. Other assignments are unchanged.`);
      setSelectedIds(new Set());
      load();
      loadCounts();
    } catch {
      setError("Recall failed — network error.");
    } finally {
      setBulkBusy(false);
    }
  }

  // Cascading location filters. In supervisor mode, dropdowns AT/ABOVE the
  // territory anchor are locked and this cascade skips them entirely; below
  // the anchor (and always, in admin mode) it behaves identically — Lok
  // Sabha follows Zone, selecting a Lok Sabha shows ALL of its Vidhan Sabhas
  // (assemblies) directly, District is an optional narrower filter.
  useEffect(() => {
    // Locked only when a CONFIGURED supervisor sits below the zone level. An
    // unconfigured supervisor (territory === null) cascades freely, like admin.
    if (cfg.territoryScoped && territory && territory.level !== "zone" && territory.level !== "multi") return;
    const url = zoneId ? `/api/locations?parent_id=${zoneId}` : "/api/locations?type=lok_sabha";
    fetch(url).then((r) => r.json()).then((d) => setLokSabhas((d.locations || []).filter((l) => l.type === "lok_sabha")));
    if (!cfg.territoryScoped) { setLokSabhaId(""); setDistrictId(""); setAssemblyIds([]); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoneId, territory]);
  useEffect(() => {
    // Skip only for a CONFIGURED supervisor whose anchor locks the district
    // (district/assembly level). Zone-level and unconfigured both cascade.
    if (cfg.territoryScoped && territory) {
      if (territory.level !== "zone" && territory.level !== "multi" && territory.level !== "district") return;
      if (territory.level === "district") return; // district is the fixed anchor, no cascade needed
    }
    const url = lokSabhaId ? `/api/locations?parent_id=${lokSabhaId}` : "/api/locations?type=district";
    // Several assigned districts (multi): only those districts are offered.
    const own = territory?.level === "multi" ? new Set((territory.districts || []).map((x) => String(x.id))) : null;
    fetch(url).then((r) => r.json()).then((d) => setDistricts((d.locations || []).filter((l) => l.type === "district" && (!own || own.has(String(l.id))))));
    if (!cfg.territoryScoped) setDistrictId("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lokSabhaId, territory]);

  // Assembly (Vidhan Sabha) options: if a district is picked, narrow to it; otherwise a picked Lok Sabha's, else a picked
  // Zone's assemblies; with NOTHING picked, every assembly — the dropdown always opens (and is searchable), no Zone / Lok Sabha /
  // District needed first.
  useEffect(() => {
    // Locked only for a CONFIGURED assembly-level supervisor; unconfigured cascades.
    if (cfg.territoryScoped && territory && territory.level === "assembly") return; // already at the finest grain
    let url = null;
    if (districtId) url = `/api/locations?parent_id=${districtId}`;
    else if (lokSabhaId) url = `/api/locations?assemblies_of_lok_sabha=${lokSabhaId}`;
    else if (zoneId) url = `/api/locations?assemblies_of_zone=${zoneId}`;
    else url = "/api/locations?type=assembly";
    let alive = true;
    fetch(url).then((r) => r.json()).then((d) => { if (alive) setAssemblies((d.locations || []).filter((l) => l.type === "assembly")); }).catch(() => {});
    setAssemblyIds([]);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [districtId, lokSabhaId, zoneId, territory]);

  // Shared by the main table load AND the Edit modal's "jump to the next/prev
  // page's first/last contact" boundary crossing — both must query the exact
  // same filtered set so the sequence paged through stays consistent.
  const addedRangeInvalid = addedMode === "range" && !!addedFrom && !!addedTo && addedFrom > addedTo;
  const addedActive = addedMode === "single" ? !!addedOn : !!(addedFrom || addedTo);
  // Any search / filter applied → a dot on the Search icon (the panel itself may be closed).
  const filtersApplied = !!(search.trim() || zoneId || lokSabhaId || districtId || assemblyIds.length || designationIds.length
    || wingSel.size || assignedTo.length || sourceF || rfaF || addedActive || !!hasAddressF || !!hasPhotoF || !!hasBusF || (filter && filter !== "all"));
  const clearAdded = () => { setAddedOn(""); setAddedFrom(""); setAddedTo(""); };
  const fmtDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const addedLabel = addedMode === "single" ? (addedOn ? `on ${fmtDay(addedOn)}` : "") : addedFrom && addedTo ? (addedFrom === addedTo ? `on ${fmtDay(addedFrom)}` : `from ${fmtDay(addedFrom)} to ${fmtDay(addedTo)}`) : addedFrom ? `since ${fmtDay(addedFrom)}` : addedTo ? `up to ${fmtDay(addedTo)}` : "";
  function buildParams(pageNum) {
    const params = new URLSearchParams();
    if (filter === "duplicates") params.set("duplicates", "1");
    else if (filter === "wrong") params.set("wrong", "1");
    else if (filter !== "all") params.set("status", filter);
    if (search) params.set("search", search);
    if (zoneId) params.set("zone_id", zoneId);
    if (lokSabhaId) params.set("lok_sabha_id", lokSabhaId);
    if (districtId) params.set("district_id", districtId);
    if (assemblyIds.length) params.set("assembly_ids", assemblyIds.join(","));
    if (designationIds.length) params.set("designation_ids", designationQueryIds.join(","));
    // Wings filter → the server resolves the selected wing NAMES to their member
    // designations (designations.wing), unioned with any explicitly-picked
    // designations above. A wing with no designations correctly matches nothing.
    if (wingSel.size) params.set("wings", [...wingSel].join(","));
    if (assignedTo.length) params.set("assigned_to", assignedTo.join(","));
    if (sourceF) params.set("source", sourceF);
    if (rfaF) params.set("rfa_status", rfaF);
    // Added-date filter (sent to the list, the select-all ids call and the exports alike).
    if (addedMode === "single") { if (addedOn) params.set("added_on", addedOn); }
    else if (!addedRangeInvalid) {
      if (addedFrom) params.set("added_from", addedFrom);
      if (addedTo) params.set("added_to", addedTo);
    }
    // Count-card filter — the SAME flag the card's count is computed from, so the
    // filtered list matches the card total exactly (record-for-record).
    if (filter !== "duplicates" && filter !== "wrong") {
      for (const [k, v] of Object.entries(mediaParams())) params.set(k, v);
    }
    // Active server-side sort (also carried into exports so file order == screen).
    if (sortKey) { params.set("sort", sortKey); params.set("dir", sortDir); }
    params.set("page", String(pageNum));
    params.set("page_size", String(pageSize));
    return params;
  }

  // Cycle a column's sort on header click: none → asc → desc → none (default).
  function toggleSort(key) {
    if (sortKey !== key) { setSortKey(key); setSortDir("asc"); }
    else if (sortDir === "asc") setSortDir("desc");
    else { setSortKey(""); setSortDir("asc"); }
  }
  // A clickable, sortable column header. Shows ↕ when idle, ▲/▼ for the active
  // asc/desc. A plain JSX helper (not a component) so it never remounts.
  const sortTh = (label, key, extra = "") => {
    const active = sortKey === key;
    return (
      <th className={`px-4 py-3 font-semibold text-gray-600 ${extra}`}>
        <button type="button" onClick={() => toggleSort(key)} title={`Sort by ${label}`}
          className={`inline-flex items-center gap-1 ${active ? "text-[#164FA3]" : "hover:text-[#164FA3]"}`}>
          {label}
          <span className="text-[10px] text-gray-400">{active ? (sortDir === "asc" ? "▲" : "▼") : "↕"}</span>
        </button>
      </th>
    );
  };

  // Export contacts to Excel / PDF / CSV. Priority (same on server): (1) if any
  // contacts are checkbox-SELECTED, export exactly those; else (2) the CURRENT
  // filters (search, geo, designation, caller, status); else (3) everything. The
  // server reuses the same filter + role scope as the on-screen list, so what
  // downloads is what's shown (and, for a supervisor, only their territory).
  const [exportingFormat, setExportingFormat] = useState(""); // which format is in flight
  async function exportData(format) {
    if (hasNoColumns(exportColumns)) { setMessage(""); setError(NO_COLUMNS_MESSAGE); return; }
    setExporting(true); setExportingFormat(format); setError(""); setMessage("");
    // Abort so the menu can never hang if the server stalls building a big PDF.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      const params = buildParams(1);
      params.delete("page"); params.delete("page_size");
      params.set("format", format);
      // Priority 1 — an explicit checkbox selection overrides the filters.
      if (selectedIds.size > 0) params.set("ids", [...selectedIds].join(","));
      // Column selection — sent only when the user has customized it.
      const colParam = exportColumnsParam(exportColumns, CONTACT_COL_KEYS);
      if (colParam) params.set("columns", colParam.join(","));
      const r = await fetch(`${cfg.listUrl}?${params}`, { cache: "no-store", signal: controller.signal });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        setError(d.message || "Export failed. Please try again.");
        return;
      }
      const cd = r.headers.get("content-disposition") || "";
      const m = cd.match(/filename="?([^"]+)"?/i);
      const ext = format === "xlsx" ? "xlsx" : format;
      const filename = m ? m[1] : `Contacts_Export_${new Date().toISOString().slice(0, 10)}.${ext}`;
      const blob = await r.blob();
      if (!blob || blob.size === 0) { setError("The export came back empty. Please adjust the selection and try again."); return; }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      const scopeNote = selectedIds.size > 0 ? `${selectedIds.size} selected` : "current filters";
      setMessage(`${format === "pdf" ? "PDF" : format === "xlsx" ? "Excel" : "CSV"} export ready (${scopeNote}) — downloading “${filename}”.`);
    } catch (e) {
      setError(e.name === "AbortError" ? "Export timed out — narrow the selection and try again." : "Export failed — network error.");
    } finally {
      clearTimeout(timer);
      setExporting(false); setExportingFormat("");
    }
  }

  // Share PDF / Share Excel (common file sharing) — the SAME request as Export (same selection / filters / columns), offered
  // to the common share panel without downloading: the native share sheet with the actual file, or a secure sign-in-only link.
  function shareExport(format) {
    if (hasNoColumns(exportColumns)) { setMessage(""); setError(NO_COLUMNS_MESSAGE); return; }
    setError("");
    shareGenerated(async () => {
      const params = buildParams(1);
      params.delete("page"); params.delete("page_size");
      params.set("format", format);
      if (selectedIds.size > 0) params.set("ids", [...selectedIds].join(","));
      const colParam = exportColumnsParam(exportColumns, CONTACT_COL_KEYS);
      if (colParam) params.set("columns", colParam.join(","));
      const r = await fetch(`${cfg.listUrl}?${params}`, { cache: "no-store" });
      return responseToFile(r, `Contacts_Export_${new Date().toISOString().slice(0, 10)}.${format}`);
    }, { label: format === "pdf" ? "PDF" : "Excel" });
  }

  // Print — reuses the SAME PDF the export builds (so it honors the exact
  // selected/filtered/sorted dataset), opening it in a new tab and triggering the
  // browser print dialog. Selection priority is identical to exportData.
  async function printData() {
    if (hasNoColumns(exportColumns)) { setMessage(""); setError(NO_COLUMNS_MESSAGE); return; }
    setExporting(true); setExportingFormat("print"); setError(""); setMessage("");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      const params = buildParams(1);
      params.delete("page"); params.delete("page_size");
      params.set("format", "pdf");
      if (selectedIds.size > 0) params.set("ids", [...selectedIds].join(","));
      const colParam = exportColumnsParam(exportColumns, CONTACT_COL_KEYS);
      if (colParam) params.set("columns", colParam.join(","));
      const r = await fetch(`${cfg.listUrl}?${params}`, { cache: "no-store", signal: controller.signal });
      if (!r.ok) { const d = await r.json().catch(() => ({})); setError(d.message || "Print failed. Please try again."); return; }
      const blob = await r.blob();
      if (!blob || blob.size === 0) { setError("Nothing to print for the current selection."); return; }
      const url = URL.createObjectURL(blob);
      const w = window.open(url, "_blank");
      // The printed PDF is kept for sharing too (common share panel) — the user can send exactly what was printed.
      offerFile(blob, (r.headers.get("content-disposition") || "").match(/filename="?([^"]+)"?/i)?.[1] || `Contacts_Print_${new Date().toISOString().slice(0, 10)}.pdf`, { origin: "print" });
      if (!w) { setError("Allow pop-ups for this site to print."); URL.revokeObjectURL(url); return; }
      // Trigger the print dialog once the PDF viewer has loaded.
      try { w.addEventListener("load", () => { try { w.focus(); w.print(); } catch { /* viewer blocks scripted print — user can Ctrl+P */ } }); } catch { /* ignore */ }
      const scopeNote = selectedIds.size > 0 ? `${selectedIds.size} selected` : "current filters";
      setMessage(`Print ready (${scopeNote}) — opened in a new tab.`);
    } catch (e) {
      setError(e.name === "AbortError" ? "Print timed out — narrow the selection and try again." : "Print failed — network error.");
    } finally {
      clearTimeout(timer);
      setExporting(false); setExportingFormat("");
    }
  }

  async function fetchContactsPage(pageNum) {
    const r = await fetch(`${cfg.listUrl}?${buildParams(pageNum)}`, { cache: "no-store" });
    if (!r.ok) return null;
    const d = await r.json();
    return { contacts: d.contacts || [], total: d.total ?? (d.contacts || []).length };
  }

  const lastLoadKey = useRef({ key: "", at: 0 });
  async function load({ dedupe = false } = {}) {
    // Filter effects can fire several times while the page settles with the SAME filters (array identities change, deep-link
    // values arrive): an identical request made moments ago is not sent again. Explicit reloads (after a save) always run.
    const key = buildParams(page).toString();
    if (dedupe && key === lastLoadKey.current.key && Date.now() - lastLoadKey.current.at < 2000) return;
    lastLoadKey.current = { key, at: Date.now() };
    // Several effects (filter change, URL deep-link, search debounce) can fire
    // loads near-simultaneously. Tag each request and only let the latest one
    // apply, so a slower earlier response can't clobber the current filter.
    const seq = ++loadSeq.current;
    setLoading(true);
    const d = await fetchContactsPage(page);
    if (seq !== loadSeq.current) return; // a newer load started — drop this stale result
    if (d) { setContacts(d.contacts); setTotal(d.total); }
    setLoading(false);
  }

  // Edit-and-advance navigation: move to the next/previous contact in the
  // SAME filtered order the table shows, crossing a page boundary (fetching
  // that page) when the current one runs out — never have to close the
  // modal, refind their place, and reopen the next row by hand.
  async function editStep(delta) {
    if (editingIndex == null) return;
    const nextInPage = editingIndex + delta;
    if (nextInPage >= 0 && nextInPage < contacts.length) { setEditingIndex(nextInPage); return; }
    const targetPage = page + delta;
    if (targetPage < 1 || (delta > 0 && (targetPage - 1) * pageSize >= total)) return; // nothing further
    setEditNavBusy(true);
    const d = await fetchContactsPage(targetPage);
    setEditNavBusy(false);
    if (!d || d.contacts.length === 0) return;
    setContacts(d.contacts);
    setTotal(d.total);
    setPage(targetPage);
    setEditingIndex(delta > 0 ? 0 : d.contacts.length - 1);
  }

  const editingContact = editingIndex != null ? contacts[editingIndex] : null;
  const editingPosition = editingIndex != null ? (page - 1) * pageSize + editingIndex + 1 : null;
  const editingHasPrev = editingIndex != null && ((editingIndex > 0) || page > 1);
  const editingHasNext = editingIndex != null && ((editingIndex < contacts.length - 1) || page * pageSize < total);

  useEffect(() => {
    const t = setTimeout(() => load({ dedupe: true }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  // Upload CSV: inserts new contacts and SKIPS duplicates (unique phone), so it
  // never creates duplicate contacts. Reports processed vs. failed counts.
  async function uploadCsv(file) {
    setMessage(""); setError("");
    setUploading(true);
    try {
      const text = await file.text();
      const r = await fetch(cfg.uploadCsvUrl, {
        method: "POST",
        headers: { "Content-Type": "text/csv" },
        body: text,
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { setError(data.message || "Upload failed. Check the CSV columns and try again."); return; }
      const failed = Array.isArray(data.errors) ? data.errors.length : 0;
      let msg = `Upload complete: ${data.inserted} added, ${data.duplicates} duplicate${data.duplicates === 1 ? "" : "s"} skipped`;
      if (failed) msg += `, ${failed} failed`;
      msg += ` (of ${data.total_rows} rows).`;
      setMessage(msg);
      load();
    } catch {
      setError("Upload failed — network error.");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  // Import Excel/CSV is handled by the self-contained <ImportModal> (opened from
  // the ⋮ menu). It POSTs to cfg.importExcelUrl, shows filename/size/progress and
  // the imported/updated/skipped/failed result, then refreshes the list here.

  // Delete every wrong-number contact in the current view (optionally scoped to
  // the selected district). The endpoint only ever targets wrong numbers.
  async function bulkDeleteWrong() {
    setMessage(""); setError("");
    if (total === 0) return;
    if (!confirm(`Delete all ${total} wrong-number contact(s)${districtId ? " in this district" : ""}? Their call history is kept, but the contacts are removed from the calling list. This cannot be undone.`)) return;
    try {
      const r = await fetch(cfg.bulkDeleteWrongUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ district_id: districtId || undefined }),
      });
      const d = await r.json();
      if (!r.ok) { setError(d.message || "Delete failed"); return; }
      setMessage(`Deleted ${d.deleted} wrong-number contact(s).`);
      load();
    } catch {
      setError("Delete failed — network error.");
    }
  }

  async function removeContact(c) {
    if (!confirm(`Delete contact "${c.person_name}" (${c.phone_number})? Their call history stays, but the contact is removed from the calling list.`)) return;
    const r = await fetch(cfg.contactUrl(c.id), { method: "DELETE" });
    if (r.ok) { setMessage(`Deleted ${c.person_name}.`); load(); loadCounts(); }
    else { const d = await r.json().catch(() => ({})); setError(d.message || "Delete failed"); }
  }

  async function assign(contactId, userId) {
    const r = await fetch(cfg.contactUrl(contactId), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assigned_to_user_id: userId || null }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); setError(d.message || "Assign failed"); }
    else { setError(""); setMessage(userId ? "Contact assigned." : "Contact returned to the pool."); }
    load(); loadCounts();
  }

  if (scopeLoading) {
    return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>;
  }

  // A Supervisor with no configured territory used to get a full-page warning
  // here. Instead, always render the full Contacts module — the server scopes
  // their data strictly (an unscoped account simply sees an empty table via the
  // normal empty state, never everyone else's contacts).

  const territoryLabel = territory ? [territory.zone?.name, territory.lok_sabha?.name, territory.district?.name, territory.assembly?.name].filter(Boolean).join(" → ") : "";

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <PageHeader
        icon={UserCheck}
        title="Contacts"
        description={
          cfg.territoryScoped ? (
            <>
              <span className="font-bold text-[#164FA3]">{total.toLocaleString()}</span>{" "}
              {filter === "duplicates" ? "possible duplicate" : filter === "wrong" ? "wrong-number" : filter !== "all" ? filter : ""} contact{total === 1 ? "" : "s"} in your territory.
            </>
          ) : (
            <>
              <span className="font-bold text-[#164FA3]">{total.toLocaleString()}</span>{" "}
              {filter === "duplicates" ? "possible duplicate" : filter === "wrong" ? "wrong-number" : filter !== "all" ? filter : ""} contact{total === 1 ? "" : "s"}{districtId ? " in this district" : ""}.
              {filter === "duplicates" ? " Same phone number saved in different formats — review and delete the extras."
                : filter === "wrong" ? " Latest call outcome was “Wrong Number” — review and delete them from the calling list."
                : " Calling list for the team."}
            </>
          )
        }
        breadcrumb={cfg.breadcrumbTrail}
        actions={
          // Column picker (controls which columns the Excel/PDF/Print exports
          // include) sits to the left of the ⋮ menu that triggers those exports.
          <div className="flex items-center gap-2">
          <ColumnPicker columns={CONTACT_EXPORT_COLUMNS} selected={exportColumns} onChange={setExportColumns} />
          {/* One shared 3-dot (⋮) menu — identical in the admin and supervisor
              dashboards — holding exactly Import CSV / Export CSV / Upload CSV.
              Add Contact stays its own primary button, immediately to the right
              of the ⋮ (ActionBar renders the menu first, then the primary). */}
          <ActionBar items={[
            { key: "hierarchy", label: "Designation Hierarchy", icon: Network, menuOnly: true, onClick: () => { window.location.href = "/dashboard/admin/contacts-hierarchy"; } },
            cfg.canImport && { key: "import", label: "Import Excel", icon: Upload, menuOnly: true, onClick: () => setShowImport(true) },
            // Import Edit — a SEPARATE import that updates existing contacts (by Contact ID /
            // phone) from a sheet; the normal Import above only adds new ones.
            cfg.canImport && { key: "import-edit", label: "Import Edit", icon: Upload, menuOnly: true, onClick: () => setShowImportEdit(true) },
            // Export — Excel / PDF / CSV. The label reflects the priority: when
            // contacts are checkbox-selected it exports ONLY those, otherwise the
            // current filters (or everything when unfiltered).
            { key: "export-xlsx", label: (exporting && exportingFormat === "xlsx") ? "Exporting…" : `Export Excel${selectedIds.size > 0 ? ` (${selectedIds.size} selected)` : ""}`, icon: FileSpreadsheet, loading: exporting && exportingFormat === "xlsx", disabled: exporting, menuOnly: true, onClick: () => exportData("xlsx") },
            { key: "export-pdf", label: (exporting && exportingFormat === "pdf") ? "Exporting…" : `Export PDF${selectedIds.size > 0 ? ` (${selectedIds.size} selected)` : ""}`, icon: FileText, loading: exporting && exportingFormat === "pdf", disabled: exporting, menuOnly: true, onClick: () => exportData("pdf") },
            { key: "export-csv", label: (exporting && exportingFormat === "csv") ? "Exporting…" : "Export CSV", icon: Download, loading: exporting && exportingFormat === "csv", disabled: exporting, menuOnly: true, onClick: () => exportData("csv") },
            { key: "print", label: (exporting && exportingFormat === "print") ? "Preparing…" : `Print${selectedIds.size > 0 ? ` (${selectedIds.size} selected)` : ""}`, icon: Printer, loading: exporting && exportingFormat === "print", disabled: exporting, menuOnly: true, onClick: () => printData() },
            { key: "share-pdf", label: `Share PDF${selectedIds.size > 0 ? ` (${selectedIds.size} selected)` : ""}`, icon: Share2, disabled: exporting, menuOnly: true, onClick: () => shareExport("pdf") },
            { key: "share-xlsx", label: `Share Excel${selectedIds.size > 0 ? ` (${selectedIds.size} selected)` : ""}`, icon: Share2, disabled: exporting, menuOnly: true, onClick: () => shareExport("xlsx") },
            cfg.canImport && { key: "upload", label: uploading ? "Uploading…" : "Upload", icon: Upload, loading: uploading, menuOnly: true, onClick: () => fileRef.current?.click() },
            cfg.canAdd && { key: "add", label: "Add Contact", icon: Plus, variant: "primary", onClick: () => setShowAdd(true) },
          ]} />
          </div>
        }
      />
      {cfg.canImport && (
        <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden"
               onChange={(e) => e.target.files?.[0] && uploadCsv(e.target.files[0])} />
      )}
      {showImportEdit && (
        <ImportEditModal onClose={() => setShowImportEdit(false)} onApplied={() => load()} />
      )}
      {showImport && (
        <ImportModal
          url={cfg.importExcelUrl}
          templateUrl="/api/contacts/import-edit/template"
          hint="Columns are matched by heading — the template lists every contact field (Name, Mobile Number, Address, Qualification, Education Level, Vehicle, Designation, Wing, Zone, Lok Sabha, District, Assembly, Block, Photo URL, Assigned Caller, Status, Remarks…). Numbers already in Contacts are skipped; use Import Edit to update them."
          onClose={() => setShowImport(false)}
          onImported={() => load()}
        />
      )}

      {cfg.territoryScoped && territoryLabel && (
        <div className="bg-blue-50 border border-blue-100 rounded-xl px-4 py-2.5 flex items-center gap-2 text-sm text-[#164FA3] font-medium">
          <MapPin size={16} /> Your territory: {territoryLabel}
        </div>
      )}

      {message && <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl p-3 flex items-center gap-2"><CheckCircle2 size={16} />{message}</div>}
      {error && <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl p-3">{error}</div>}

      {/* Top count cards (PROMPT 2) — live from the DB for the current scope.
          Address Count = contacts with a real (saved) address; Photo Update Count
          = contacts with a stored photo. CLICK a card to filter the list to
          exactly those records: the list uses the SAME backend flag the count is
          built from, so the card total and the filtered list always match. Click
          again (or Total Contacts) to clear the filter. */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          // Total Worker Membership = every contact in the current scope / location filters, regardless of the Photo / Address
          // checkboxes — the same "Actual No. of Contacts" the dashboard's Worker Membership card shows.
          { label: "Total Worker Membership", value: counts.membership, Icon: Users, tint: "text-emerald-600", live: true, flag: "membership", sub: "Actual No. of Contacts" },
          { label: "Total Contacts", value: total, Icon: UserCheck, tint: "text-[#164FA3]", live: false, flag: "" },
          { label: "Address Count", value: counts.address, Icon: MapPin, tint: "text-emerald-600", live: true, flag: "has_address" },
          { label: "Photo Update Count", value: counts.photo, Icon: Camera, tint: "text-amber-600", live: true, flag: "has_photo" },
        ].map((s) => {
          // Total Contacts = back to the default view (both checkboxes ticked); the Address / Photo cards only show their counts —
          // the Photo / Address checkboxes in Search & Filters do the filtering.
          const isActive = s.flag === "" && !hasAddressF && !hasPhotoF && !hasBusF;
          return (
            <button
              key={s.label}
              type="button"
              onClick={() => {
                if (s.flag) return;          // Address / Photo cards: counts only
                setHasAddressF(""); setHasPhotoF(""); setHasBusF("");
              }}
              aria-pressed={isActive}
              data-testid={s.flag === "membership" ? "contacts-membership-card" : undefined}
              title={s.flag === "membership" ? "All contacts (worker membership) — not affected by the Photo / Address filters" : s.flag ? `Contacts with ${s.flag === "has_photo" ? "an uploaded photo" : "an address"}` : "Show all contacts (clear the Photo / Address filters)"}
              className={`text-left bg-white rounded-2xl border shadow-sm px-4 py-3 flex items-center gap-3 transition-colors ${isActive ? "border-[#164FA3] ring-1 ring-[#164FA3]/30 bg-[#164FA3]/5" : "border-gray-200 hover:bg-gray-50"}`}
            >
              <span className={`w-9 h-9 rounded-lg bg-gray-50 border border-gray-100 flex items-center justify-center ${s.tint}`}><s.Icon size={18} /></span>
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">{s.label}</div>
                <div className="text-xl font-bold text-gray-900">{s.live && countsLoading ? "…" : Number(s.value || 0).toLocaleString()}</div>
                {s.sub && <div className="text-[11px] text-gray-400">{s.sub}</div>}
              </div>
            </button>
          );
        })}
      </div>


      {/* Tool icons — Search & Filters and Distribute Contacts Across Callers open from these icons instead of always-visible
          sections. A dot on an icon means a search / filter is currently applied. */}
      <div className="flex items-center justify-end gap-2" data-testid="contacts-tool-icons">
        <button type="button" onClick={() => setToolPanel((p) => (p === "search" ? "" : "search"))} aria-label="Search & Filters" title="Search & Filters"
          aria-pressed={toolPanel === "search"} data-testid="contacts-search-icon"
          className={`relative w-11 h-11 rounded-xl border shadow-sm flex items-center justify-center transition-colors ${toolPanel === "search" ? "bg-[#164FA3] border-[#164FA3] text-white" : "bg-white border-gray-200 text-[#164FA3] hover:bg-blue-50"}`}>
          <Search size={19} />
          {filtersApplied && <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-amber-500 ring-2 ring-white" />}
        </button>
        {filter !== "duplicates" && filter !== "wrong" && (
          <button type="button" onClick={() => setToolPanel((p) => (p === "distribute" ? "" : "distribute"))} aria-label="Distribute Contacts Across Callers" title="Distribute Contacts Across Callers"
            aria-pressed={toolPanel === "distribute"} data-testid="contacts-distribute-icon"
            className={`w-11 h-11 rounded-xl border shadow-sm flex items-center justify-center transition-colors ${toolPanel === "distribute" ? "bg-[#164FA3] border-[#164FA3] text-white" : "bg-white border-gray-200 text-[#164FA3] hover:bg-blue-50"}`}>
            <Shuffle size={19} />
          </button>
        )}
      </div>

      {toolPanel === "search" && (
      <div className="rounded-2xl border shadow-sm bg-white border-gray-100" data-testid="contacts-search-panel">
        <div className="flex items-center gap-2 px-4 py-3">
          <Search size={16} className="text-[#164FA3]" />
          <span className="text-sm font-semibold text-gray-700">Search & Filters</span>
          <button type="button" onClick={() => setToolPanel("")} aria-label="Close" className="ml-auto w-7 h-7 rounded-lg flex items-center justify-center text-gray-400 hover:text-gray-700 hover:bg-gray-50"><X size={16} /></button>
        </div>
        <div className="px-4 pb-4 space-y-3">
      <div className="flex items-center gap-3 flex-wrap">
        <Search size={18} className="text-gray-400 ml-2" />
        <input type="text" placeholder="Search by name or phone" value={search} onChange={(e) => setSearch(e.target.value)} className="flex-1 min-w-[180px] outline-none text-sm py-2" />
        {/* Photo / No Photo / Address / No Address — none ticked = all contacts. Each pair is opposite; the pairs combine. */}
        {[
          ["photo", "1", "Photo", Camera, hasPhotoF, setHasPhotoF, "border-amber-500 bg-amber-50 text-amber-700", "accent-amber-600", "Only contacts whose photo has been uploaded"],
          ["no-photo", "0", "No Photo", Camera, hasPhotoF, setHasPhotoF, "border-amber-500 bg-amber-50 text-amber-700", "accent-amber-600", "Only contacts without a photo"],
          ["address", "1", "Address", MapPin, hasAddressF, setHasAddressF, "border-emerald-500 bg-emerald-50 text-emerald-700", "accent-emerald-600", "Only contacts whose address is available"],
          ["no-address", "0", "No Address", MapPin, hasAddressF, setHasAddressF, "border-emerald-500 bg-emerald-50 text-emerald-700", "accent-emerald-600", "Only contacts without an address"],
          ["bus", "1", "Bus", BusImg, hasBusF, setHasBusF, "border-amber-500 bg-amber-50 text-amber-700", "accent-amber-600", "Only contacts marked Bus"],
        ].map(([key, val, label, Icon, cur, setter, onCls, accent, title]) => (
          <label key={key} title={title} className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border text-sm font-medium cursor-pointer select-none ${cur === val ? onCls : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}>
            <input type="checkbox" checked={cur === val} onChange={(e) => setter(e.target.checked ? val : "")} data-testid={`filter-${key}`} className={accent} />
            <Icon size={key === "bus" ? 20 : 14} /> {label}
          </label>
        ))}
        <select value={zoneId} disabled={cfg.territoryScoped && !!territory?.zone} onChange={(e) => setZoneId(e.target.value)} className="h-9 px-3 rounded-lg border border-gray-200 text-sm bg-white disabled:bg-gray-50 disabled:text-gray-500">
          {cfg.territoryScoped && territory?.zone ? (
            <option value={territory.zone.id}>{territory.zone.name}</option>
          ) : (
            <>
              <option value="">All zones</option>
              {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </>
          )}
        </select>
        <select value={lokSabhaId} disabled={cfg.territoryScoped && territory && territory.level !== "zone" && territory.level !== "multi"} onChange={(e) => setLokSabhaId(e.target.value)} className="h-9 px-3 rounded-lg border border-gray-200 text-sm bg-white disabled:bg-gray-50 disabled:text-gray-500">
          {!cfg.territoryScoped || !territory || (territory.level === "zone" || territory.level === "multi") ? (
            <>
              <option value="">All Lok Sabhas</option>
              {lokSabhas.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </>
          ) : territory?.lok_sabha ? <option value={territory.lok_sabha.id}>{territory.lok_sabha.name}</option> : <option value="">—</option>}
        </select>
        <select value={districtId} disabled={cfg.territoryScoped && territory && territory.level !== "zone" && territory.level !== "multi"} onChange={(e) => setDistrictId(e.target.value)} className="h-9 px-3 rounded-lg border border-gray-200 text-sm bg-white disabled:bg-gray-50 disabled:text-gray-500">
          {!cfg.territoryScoped || !territory || (territory.level === "zone" || territory.level === "multi") ? (
            <>
              <option value="">All districts</option>
              {districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </>
          ) : territory?.district ? <option value={territory.district.id}>{territory.district.name}</option> : <option value="">—</option>}
        </select>
        {cfg.territoryScoped && territory?.level === "assembly" ? (
          <select disabled className="h-9 px-3 rounded-lg border border-gray-200 text-sm bg-gray-50 text-gray-500">
            <option>{territory.assembly.name}</option>
          </select>
        ) : (
          <FilterMultiSelect
            label="assemblies" items={assemblies} selected={assemblyIds} onChange={setAssemblyIds} searchable
          />
        )}
        <FilterMultiSelect
          label="designations" items={designationGroups} selected={designationIds} onChange={setDesignationIds}
        />
        <WingMultiSelect options={wingOptions} value={wingSel} onChange={setWingSel} placeholder="All wings" className="min-w-[160px]" />
        <FilterMultiSelect
          label="callers" items={users.map((u) => ({ id: String(u.id), name: u.username }))} selected={assignedTo} onChange={setAssignedTo}
        />
        {(assignedTo.length > 0 || designationIds.length > 0) && (
          /* Selected callers / designations as removable chips: drop one without clearing the rest. */
          <div className="w-full flex flex-wrap items-center gap-1.5" data-testid="selected-chips">
            {assignedTo.map((id) => (
              <span key={`c${id}`} data-testid="chip-caller" className="inline-flex items-center gap-1 text-xs bg-blue-50 text-[#164FA3] border border-blue-200 rounded-full pl-2 pr-1 py-0.5">
                Caller: {users.find((u) => String(u.id) === String(id))?.username || id}
                <button type="button" aria-label="Remove caller" onClick={() => setAssignedTo(assignedTo.filter((x) => x !== id))} className="hover:bg-blue-100 rounded-full px-1">×</button>
              </span>
            ))}
            {designationIds.map((id) => (
              <span key={`d${id}`} data-testid="chip-designation" className="inline-flex items-center gap-1 text-xs bg-violet-50 text-violet-700 border border-violet-200 rounded-full pl-2 pr-1 py-0.5">
                Designation: {designationGroups.find((d) => String(d.id) === String(id))?.name || id}
                <button type="button" aria-label="Remove designation" onClick={() => setDesignationIds(designationIds.filter((x) => String(x) !== String(id)))} className="hover:bg-violet-100 rounded-full px-1">×</button>
              </span>
            ))}
            <button type="button" data-testid="chips-clear" onClick={() => { setAssignedTo([]); setDesignationIds([]); }} className="text-[11px] font-semibold text-gray-500 hover:underline">Clear caller &amp; designation</button>
          </div>
        )}
        {/* Source — contacts that came from (or were updated from) Unfiltered Calls. */}
        <select value={sourceF} onChange={(e) => setSourceF(e.target.value)} data-testid="source-filter" aria-label="Source" className="h-9 px-3 rounded-lg border border-gray-200 text-sm bg-white">
          <option value="">Any source</option>
          <option value="unfiltered_calls">Source: Unfiltered Calls</option>
        </select>
        {/* RfA Status — the contact's saved Review-for-Announce status (set to Pending when Supervisor-2 submits it). */}
        <select value={rfaF} onChange={(e) => setRfaF(e.target.value)} data-testid="rfa-status-filter" aria-label="RfA Status" className="h-9 px-3 rounded-lg border border-gray-200 text-sm bg-white">
          <option value="">RfA Status</option>
          <option value="pending">RfA Pending</option>
          <option value="correct">RfA Correct</option>
          <option value="incorrect">RfA Incorrect</option>
        </select>
        {/* Added date — contacts.created_at: one date or a start–end range. */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <select value={addedMode} onChange={(e) => { setAddedMode(e.target.value); clearAdded(); }} className="h-9 px-2 rounded-lg border border-gray-200 text-sm bg-white" aria-label="Added date mode">
            <option value="single">Added on</option>
            <option value="range">Added between</option>
          </select>
          {addedMode === "single" ? (
            <input type="date" value={addedOn} onChange={(e) => setAddedOn(e.target.value)} className="h-9 px-2 rounded-lg border border-gray-200 text-sm bg-white" aria-label="Added on date" />
          ) : (
            <>
              <input type="date" value={addedFrom} max={addedTo || undefined} onChange={(e) => setAddedFrom(e.target.value)} className="h-9 px-2 rounded-lg border border-gray-200 text-sm bg-white" aria-label="Added from date" />
              <span className="text-xs text-gray-400">to</span>
              <input type="date" value={addedTo} min={addedFrom || undefined} onChange={(e) => setAddedTo(e.target.value)} className="h-9 px-2 rounded-lg border border-gray-200 text-sm bg-white" aria-label="Added to date" />
            </>
          )}
          {addedActive && <button type="button" onClick={clearAdded} className="h-9 px-2.5 rounded-lg text-xs font-semibold text-gray-600 bg-gray-100 hover:bg-gray-200">Clear dates</button>}
        </div>
        <div className="flex gap-1 flex-wrap">
          {["all", "pending", "done", "assigned", "pool", "duplicates", "wrong"].map((f) => (
            <button key={f} onClick={() => setFilter(f)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold uppercase ${filter === f ? (f === "duplicates" ? "bg-amber-500 text-white" : f === "wrong" ? "bg-red-600 text-white" : "bg-[#164FA3] text-white") : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}>{f === "wrong" ? "Wrong #" : f}</button>
          ))}
        </div>
      </div>
        </div>
      </div>
      )}

      {addedRangeInvalid && (
        <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl px-4 py-2.5 text-sm">The start date is after the end date — the date filter is not applied until it is fixed.</div>
      )}
      {addedActive && !addedRangeInvalid && (
        <div className="bg-blue-50 border border-blue-100 text-[#164FA3] rounded-xl px-4 py-2.5 text-sm font-medium flex items-center gap-3 flex-wrap">
          <span>
            {loading ? <Loader2 size={14} className="inline animate-spin mr-1.5" /> : null}
            <span className="font-bold text-base">{total}</span> contact{total === 1 ? "" : "s"} added {addedLabel}
            <span className="text-blue-400 font-normal"> · with the filters above</span>
          </span>
          <button type="button" onClick={clearAdded} className="ml-auto text-xs font-semibold underline">Clear date filter</button>
        </div>
      )}

      {/* Distribute Contacts Across Callers — hidden in duplicates/wrong views,
          those aren't assignable scopes. */}
      {filter !== "duplicates" && filter !== "wrong" && toolPanel === "distribute" && (
      <div className="rounded-2xl border shadow-sm bg-blue-50 border-blue-100" data-testid="contacts-distribute-panel">
        <div className="flex items-center gap-2 px-4 py-3">
          <Shuffle size={16} className="text-[#164FA3]" />
          <span className="text-sm font-semibold text-gray-700">Distribute Contacts Across Callers</span>
          <button type="button" onClick={() => setToolPanel("")} aria-label="Close" className="ml-auto w-7 h-7 rounded-lg flex items-center justify-center text-gray-400 hover:text-gray-700 hover:bg-white"><X size={16} /></button>
        </div>
        <div className="px-4 pb-4 space-y-3">
        {/* Assignment Summary — dynamic counters */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          {[
            { label: "Pending", value: counts.pending },
            { label: "Assigned", value: counts.assigned },
            { label: "Pool", value: counts.pool },
            { label: "Done", value: counts.done },
            { label: "Selected Contacts", value: selectedIds.size > 0 ? selectedIds.size : total },
            { label: "Selected Callers", value: bulkCallers.length },
          ].map((s) => (
            <div key={s.label} className="bg-white rounded-xl border border-gray-200 px-3 py-2">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">{s.label}</div>
              <div className="text-lg font-bold text-gray-900">{countsLoading && s.label !== "Selected Contacts" && s.label !== "Selected Callers" ? "…" : Number(s.value).toLocaleString()}</div>
            </div>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <UserPlus size={18} className="text-[#164FA3]" />
          <span className="text-sm text-gray-800 font-semibold">
            Distribute the {total.toLocaleString()} {filter !== "all" ? filter + " " : ""}contacts
            {cfg.territoryScoped ? " in your territory" : (districtId ? ` in ${districts.find((d) => String(d.id) === String(districtId))?.name || "this district"}` : "")}
            {designationIds.length ? ` — ${designationIds.length} designation${designationIds.length === 1 ? "" : "s"}` : ""} across callers
          </span>
        </div>

        {/* team shortcut — selects all caller accounts in the team */}
        {teams.length > 0 && (
          <div className="flex items-center gap-2">
            <select value={bulkTeam} onChange={(e) => loadTeamCallers(e.target.value)} className="h-9 px-3 rounded-lg border border-gray-200 text-sm bg-white">
              <option value="">Pick callers from a team…</option>
              {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            <span className="text-xs text-gray-500">or pick callers individually below</span>
          </div>
        )}

        {/* caller multi-select */}
        <div className="flex flex-wrap gap-2">
          {users.length === 0 && <span className="text-xs text-gray-500">{cfg.territoryScoped ? "No callers in your territory yet." : "No callers exist yet. Create caller users first."}</span>}
          {users.map((u) => {
            const on = bulkCallers.includes(u.id);
            return (
              <button key={u.id} onClick={() => toggleBulkCaller(u.id)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition ${on ? "bg-[#164FA3] text-white border-[#164FA3]" : "bg-white text-gray-600 border-gray-200 hover:border-[#164FA3]"}`}>
                {on ? "✓ " : ""}{u.username}{u.caller_type === "temporary" ? " · Temporary" : ""}
              </button>
            );
          })}
          {users.length > 1 && (
            <button onClick={() => setBulkCallers(bulkCallers.length === users.length ? [] : users.map((u) => u.id))}
              className="px-3 py-1.5 rounded-full text-xs font-medium text-[#164FA3] underline">
              {bulkCallers.length === users.length ? "clear all" : "select all"}
            </button>
          )}
        </div>

        {/* mode + action */}
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex gap-1 bg-white rounded-lg border border-gray-200 p-1">
            <button onClick={() => setBulkMode("even")} className={`px-3 py-1.5 rounded-md text-xs font-semibold ${bulkMode === "even" ? "bg-[#164FA3] text-white" : "text-gray-600"}`}>Split evenly</button>
            <button onClick={() => setBulkMode("perCaller")} className={`px-3 py-1.5 rounded-md text-xs font-semibold ${bulkMode === "perCaller" ? "bg-[#164FA3] text-white" : "text-gray-600"}`}>N per caller</button>
          </div>
          {bulkMode === "perCaller" && (
            <input type="number" min="1" value={perCaller} onChange={(e) => setPerCaller(e.target.value)} className="h-9 w-24 px-3 rounded-lg border border-gray-200 text-sm" placeholder="per caller" />
          )}
          <button onClick={bulkDistribute} disabled={bulkBusy || bulkCallers.length === 0} className="inline-flex items-center gap-2 bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white px-4 py-2 rounded-xl text-sm font-semibold shadow-sm">
            {bulkBusy ? <Loader2 size={16} className="animate-spin" /> : <UserPlus size={16} />}
            {bulkBusy ? "Distributing…" : bulkMode === "even"
              ? `Split evenly to ${bulkCallers.length || 0} caller(s)`
              : `Give ${perCaller || 0} each to ${bulkCallers.length || 0} caller(s)`}
          </button>
          <span className="text-xs text-gray-500">
            {filter === "pending"
              ? "Already-called (Done) contacts are excluded — you're viewing Pending only."
              : filter === "done"
              ? "Only already-called (Done) contacts will be distributed — you're viewing Done only."
              : "Distributes every contact matching the current status filter, including Done ones — switch to \"Pending\" to exclude them."}
          </span>
        </div>

        <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
          <input type="checkbox" checked={reassignOthers} onChange={(e) => setReassignOthers(e.target.checked)} />
          Take contacts already assigned to other callers
          <span className="text-xs text-gray-400 font-normal">(off = only hand out unassigned pool)</span>
        </label>

        {/* Recall — pull assigned contacts back out of caller workspaces (no deletion) */}
        <div className="flex items-center gap-3 flex-wrap pt-2 border-t border-blue-100">
          <button onClick={bulkRecall} disabled={bulkBusy} className="inline-flex items-center gap-2 bg-white border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-50 px-4 py-2 rounded-xl text-sm font-semibold">
            <UserMinus size={16} />
            {bulkCallers.length > 0 ? `Remove contacts from ${bulkCallers.length} selected caller(s)` : `Remove contacts from ALL callers${cfg.territoryScoped ? " in your territory" : ""}`}
          </button>
          <span className="text-xs text-gray-500">Contacts go back to the pool — nothing is deleted from the database.</span>
        </div>
        </div>
      </div>
      )}

      {/* Wrong-number cleanup bar — bulk-delete everything in this filtered view */}
      {cfg.canDeleteWrong && filter === "wrong" && (
        <div className="bg-red-50 border border-red-100 rounded-2xl p-4 flex items-center gap-3 flex-wrap">
          <Trash2 size={18} className="text-red-600" />
          <span className="text-sm text-gray-800 font-semibold">
            {total.toLocaleString()} wrong-number contact{total === 1 ? "" : "s"}
            {districtId ? ` in ${districts.find((d) => String(d.id) === String(districtId))?.name || "this district"}` : ""}.
          </span>
          <button onClick={bulkDeleteWrong} disabled={total === 0}
            className="inline-flex items-center gap-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white px-4 py-2 rounded-xl text-sm font-semibold shadow-sm">
            <Trash2 size={16} />
            {`Delete all ${total.toLocaleString()} wrong number${total === 1 ? "" : "s"}`}
          </button>
          <span className="text-xs text-gray-500">Call history is kept — only the contact is removed from the calling list.</span>
        </div>
      )}

      {((!loading && contacts.length > 0) || total > pageSize) && (
        <div className="flex items-center gap-3 flex-wrap text-sm">
          {!loading && selectedIds.size > 0 && (
            <span className="font-semibold text-[#164FA3]">{selectedIds.size.toLocaleString()} selected</span>
          )}
          {!loading && total > contacts.length && (
            <button onClick={selectAllMatching} disabled={selectingAll} className="text-[#164FA3] font-medium hover:underline disabled:opacity-50">
              {selectingAll ? "Selecting…" : `Select all ${total.toLocaleString()} matching filters`}
            </button>
          )}
          {!loading && selectedIds.size > 0 && (
            <button onClick={clearSelection} className="text-gray-500 font-medium hover:underline">Clear selection</button>
          )}
          {/* Go to Page — at the TOP, next to the list controls (it used to sit in the pager below the table). */}
          {total > pageSize && (
            <span className="ml-auto"><GoToPage page={page} pageCount={Math.max(1, Math.ceil(total / pageSize))} onPage={setPage} disabled={loading} placement="down" /></span>
          )}
        </div>
      )}

      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
        {loading ? (
          <div className="p-8 text-gray-400">Loading…</div>
        ) : contacts.length === 0 ? (
          <div className="p-8 text-gray-400">No contacts match.</div>
        ) : (
          <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left">
              <tr>
                <th className="px-4 py-3 w-8">
                  <input type="checkbox" checked={pageFullySelected} onChange={toggleSelectPage} aria-label="Select all on this page" />
                </th>
                {/* Fixed logical column order (PROMPT 3): Name · Phone · Designation
                    · Zone · Lok Sabha · District · Assembly · Block · Address ·
                    Status · Assigned To · Convert · Action. Header and every row
                    cell below follow this exact sequence. */}
                {sortTh("Name", "name")}
                {sortTh("Phone Number", "phone")}
                {sortTh("Designation & Wing", "designation")}
                {sortTh("Zone", "zone")}
                {sortTh("Lok Sabha", "lok_sabha")}
                {sortTh("District", "district")}
                {sortTh("Assembly", "assembly")}
                <th className="px-4 py-3 font-semibold text-gray-600">Block</th>
                {sortTh("Address", "address")}
                <th className="px-4 py-3 font-semibold text-gray-600">Qualification</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Vehicle</th>
                <th className="px-4 py-3 font-semibold text-gray-600">RfA Status</th>
                <th className="px-4 py-3 font-semibold text-gray-600 whitespace-nowrap">Announcement</th>
                <th className="px-4 py-3 font-semibold text-gray-600 whitespace-nowrap">Announced On</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Status</th>
                <th className="px-4 py-3 font-semibold text-gray-600">Assigned To</th>
                {isSuperAdmin(session) && <th className="px-4 py-3 font-semibold text-gray-600">Convert</th>}
                <th className="px-4 py-3 font-semibold text-gray-600 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {contacts.map((c, i) => (
                <tr key={c.id} className={`border-t border-gray-100 hover:bg-gray-50 ${selectedIds.has(c.id) ? "bg-blue-50/50" : ""}`}>
                  <td className="px-4 py-3">
                    <input type="checkbox" checked={selectedIds.has(c.id)} onChange={() => toggleSelect(c.id)} aria-label={`Select ${c.person_name}`} />
                  </td>
                  <td className="px-4 py-3 font-medium text-gray-900">
                    <div className="flex items-center gap-2.5">
                      <Avatar name={c.person_name} src={c.photo_url} size={32} className="bg-[#164FA3]/10 border border-gray-200" textClassName="text-[#164FA3] text-[11px]" />
                      <div className="min-w-0">
                      <span className="inline-flex items-center gap-1.5">
                      <button onClick={() => setViewingContact(c)} className="hover:underline hover:text-[#164FA3] text-left" title="View details">
                        {c.person_name}
                      </button>
                      <BusBadge contact={c} />
                      </span>
                      {/* Created by "Convert to Contact" on a Worker registration —
                          linked permanently to that Registration (contacts.source_registration_id). */}
                      {/* Added automatically from a Positive / Supporter Unfiltered Call. */}
                      {/* The contact's OWN original source (any value other than Unfiltered Calls) is always shown as recorded. */}
                      {c.source && c.source !== "unfiltered_calls" && contactSourceLabel({ source: c.source }) ? (
                        <span data-testid="contact-own-source" title={`Source: ${contactSourceLabel({ source: c.source })}`}
                          className="block w-fit mt-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-gray-50 text-gray-700 border border-gray-200 whitespace-nowrap">
                          Source: {contactSourceLabel({ source: c.source })}
                        </span>
                      ) : null}
                      {c.source === "unfiltered_calls" || c.source_unfiltered_contact_id ? (
                        <span
                          title={`${c.source === "unfiltered_calls" ? "Source" : "Linked to"}: Unfiltered Calls (record #${c.source_unfiltered_contact_id || "?"})`}
                          data-testid="from-unfiltered-calls"
                          className="block w-fit mt-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-teal-50 text-teal-700 border border-teal-200 whitespace-nowrap"
                        >
                          {c.source === "unfiltered_calls" ? "Source" : "Linked"}: Unfiltered Calls
                        </span>
                      ) : null}
                      {c.source_registration_id ? (
                        <span
                          title={`Converted from Worker Registration #${c.source_registration_id}`}
                          data-testid="converted-from-registration"
                          className="block w-fit mt-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-violet-50 text-violet-700 border border-violet-200 whitespace-nowrap"
                        >
                          Converted from Registrations · #{c.source_registration_id}
                        </span>
                      ) : null}
                      </div>
                      {/* A contact a Caller added (live at once — there is no approval step) stays identifiable. */}
                      {c.approval_status === "approved" && (
                        <span
                          title={`Added by caller${c.submitted_by_name ? ` ${c.submitted_by_name}` : ""}`}
                          className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200"
                        >
                          Caller-added
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-gray-600 font-mono text-xs">
                    <div className="flex items-center gap-2">
                      <span>{c.phone_number}</span>
                      <CallActionIcons
                        phone={c.phone_number} personName={c.person_name} contactId={c.id}
                        canLog={isCaller(session)} onLogged={load} isMember={hasMemberName(c.designation_name)}
                      />
                    </div>
                  </td>
                  {/* Every Designation together with the Wing it is held under (one row per contact):
                      "Main:" lists the Main-wing designations, "Wings:" lists "Wing – Designation" for every other Wing,
                      plus any saved Wing tag that carries no designation. Wing names are display labels (no "Wing"). */}
                  <td className="px-4 py-3 text-gray-600" data-testid="designation-wing-cell">
                    <DesignationWingList contact={c} />
                  </td>
                  <td className="px-4 py-3 text-gray-600">{c.zone_name || "—"}</td>
                  <td className="px-4 py-3 text-gray-600">{c.lok_sabha_name || "—"}</td>
                  <td className="px-4 py-3 text-gray-600">{c.district_name || "—"}</td>
                  <td className="px-4 py-3 text-gray-600">{c.assembly_name || "—"}</td>
                  <td className="px-4 py-3 text-gray-600">{c.ward_name || "—"}</td>
                  {/* Show the FULL current address (wraps up to ~3 lines) so an
                      updated long address never looks cut off / partial; the
                      value comes straight from the DB record (c.address). */}
                  <td className="px-4 py-3 text-gray-600 min-w-[180px] max-w-[280px]"><div className="whitespace-normal break-words line-clamp-3" title={c.address || ""}>{c.address || "—"}</div></td>
                  <td className="px-4 py-3 text-gray-600 whitespace-nowrap">{qualificationLabel(c.qualification, c.education_level) || "—"}</td>
                  <td className="px-4 py-3 text-gray-600 whitespace-nowrap">{vehicleLabel(c.vehicle) || "—"}</td>
                  <td className="px-4 py-3 whitespace-nowrap" data-testid="rfa-status-cell">
                    {c.rfa_status && RFA_CHIP[c.rfa_status]
                      ? <span className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded-md border ${RFA_CHIP[c.rfa_status]}`}>RfA {c.rfa_status}</span>
                      : <span className="text-gray-400">—</span>}
                  </td>
                  {/* Announcement Status / Announced On / Announcement Letter — set when a letter announcing this contact is
                      marked Final (or with Announced on Announcement Pending). */}
                  <td className="px-4 py-3 whitespace-nowrap text-xs" data-testid="announcement-cell" data-status={c.announcement_status || ""}>
                    {c.announcement_status === "Announced" ? (
                      <div className="space-y-0.5">
                        <span className="inline-block font-semibold px-2 py-0.5 rounded-md border bg-emerald-50 text-emerald-700 border-emerald-200">Announced</span>
                        {c.announcement_doc_id
                          ? <a href={`/dashboard/admin/announcement?doc=${c.announcement_doc_id}`} className="text-[#164FA3] hover:underline" data-testid="announcement-letter" onClick={(e) => e.stopPropagation()}>{c.announcement_ref || `Letter #${c.announcement_doc_id}`}</a>
                          : <div className="text-gray-400">Marked manually</div>}
                      </div>
                    ) : c.announcement_status === "Pending" || c.rfa_status === "Correct"
                      ? <span className="inline-block font-semibold px-2 py-0.5 rounded-md border bg-amber-50 text-amber-700 border-amber-200">Pending</span>
                      : <span className="text-gray-400">—</span>}
                  </td>
                  {/* Announced On — the actual date written in the Final Announcement Letter; blank until it is finalized. */}
                  <td className="px-4 py-3 whitespace-nowrap text-xs text-gray-700" data-testid="announced-on">
                    {c.announcement_status === "Announced" && c.announced_on
                      ? new Date(c.announced_on).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
                      : ""}
                  </td>
                  <td className="px-4 py-3">
                    {c.is_completed ? (
                      <span className="text-emerald-700 font-medium text-xs">Done</span>
                    ) : c.locked_by_user_id ? (
                      <span className="text-amber-600 font-medium text-xs">In progress</span>
                    ) : (
                      <span className="text-gray-500 text-xs">Pending</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {/* Member contacts are assigned here by an Admin; every other designation / post goes automatically to its
                        Zone's Permanent Caller (assigned / removed only from their Zone Contacts) — shown read-only. */}
                    {Number(c.member_contact) === 0 ? (
                      <span className="inline-flex flex-col gap-0.5" data-testid={`contact-zone-managed-${c.id}`}
                        title="Designation other than Member — assigned automatically to the Zone's Permanent Caller; managed from their Zone Contacts">
                        <span className="text-xs text-gray-700">{c.assigned_to_username || "Zone pool"}</span>
                        <span className="text-[10px] font-semibold uppercase tracking-wide text-indigo-700 bg-indigo-50 rounded px-1.5 py-0.5 w-fit">Zone · Permanent Caller</span>
                      </span>
                    ) : (
                    <select
                      value={c.assigned_to_user_id || ""}
                      onChange={(e) => assign(c.id, e.target.value)}
                      className="text-xs border border-gray-200 rounded px-2 py-1 bg-white"
                      data-testid={`contact-assign-${c.id}`}
                    >
                      <option value="">— pool —</option>
                      {users.map((u) => <option key={u.id} value={u.id}>{u.username}{u.caller_type === "temporary" ? " (Temporary)" : ""}</option>)}
                    </select>
                    )}
                    {c.assigned_caller_type === "temporary" && <span className="ml-1 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-orange-100 text-orange-800" data-testid="contact-temp-badge" title="With a Temporary Caller — Disabled for the Zone's Permanent Callers until removed">Temporary</span>}
                  </td>
                  {isSuperAdmin(session) && (
                    <td className="px-4 py-3"><ConvertControl contact={c} onDone={setMessage} onFail={setError} /></td>
                  )}
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <button onClick={() => setTaskFor(c)} className="inline-flex items-center gap-1 text-xs text-emerald-700 hover:bg-emerald-50 px-2 py-1 rounded-lg font-medium">
                      <ClipboardList size={14} /> Task
                    </button>
                    {/* Review for Announce (RfA): a Supervisor-2 submits the contact to the
                        Super Admin's RfA Review List. Other roles only see the status. Shown to a Supervisor-2 in
                        BOTH Contact List views: their own Supervisor list and the main Contacts page they
                        reach through a Contacts Page-Access grant. POST /api/rfa re-checks the role. */}
                    <RfaControl contact={c} canSubmit={isSupervisorRole(session)} onDone={(m) => { setMessage(m); load(); }} onFail={setError} />
                    {/* Generate (or reuse) a Worker Registration link for this
                        Contact — uses the Contact's existing name/phone/photo; the
                        worker row keeps the stable contact_id (admin only). */}
                    {(mode === "admin" || canGenerateLink) && (
                      <button onClick={() => generateLink(c)} disabled={genBusyId === c.id}
                        className="inline-flex items-center gap-1 text-xs text-[#164FA3] hover:bg-blue-50 px-2 py-1 rounded-lg font-medium disabled:opacity-50">
                        {genBusyId === c.id ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />} Link
                      </button>
                    )}
                    {/* The row-level Edit was a duplicate of the profile card's Edit
                        (open a contact via its name/avatar, then Edit there). Removed
                        to leave a single edit entry point. */}
                    <button onClick={() => removeContact(c)} className="inline-flex items-center gap-1 text-xs text-red-600 hover:bg-red-50 px-2 py-1 rounded-lg font-medium">
                      <Trash2 size={14} /> Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>

      <Pagination total={total} page={page} pageSize={pageSize} onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }} loading={loading} />

      {cfg.canAdd && showAdd && (
        <AddContactModal
          addUrl={cfg.addContactUrl}
          territory={cfg.territoryScoped ? territory : null}
          territoryLabel={cfg.territoryScoped ? territoryLabel : ""}
          scopedDistricts={cfg.territoryScoped ? districts : null}
          onClose={() => setShowAdd(false)}
          onSaved={() => { setShowAdd(false); setError(""); setMessage("Contact created successfully."); load(); loadCounts(); }}
        />
      )}

      {genResult && <GenerateLinkResult data={genResult} onClose={() => setGenResult(null)} />}
      {editingContact && (
        <EditContactModal
          contact={editingContact}
          contactUrl={cfg.contactUrl}
          canEditGeo={cfg.canEditGeo}
          position={editingPosition}
          total={total}
          hasPrev={editingHasPrev}
          hasNext={editingHasNext}
          navBusy={editNavBusy}
          onPrev={() => editStep(-1)}
          onNext={() => editStep(1)}
          onClose={() => setEditingIndex(null)}
          onSaved={(updated) => {
            // Optimistic: show the server's fresh, fully-resolved record at once.
            setContacts((prev) => prev.map((c, i) => (i === editingIndex ? { ...c, ...updated } : c)));
            loadCounts(); // refresh Address / Photo counts after an edit (PROMPT 2)
            if (editingHasNext) editStep(1);
            else { setEditingIndex(null); load(); } // re-sync list + search/filter on close
          }}
        />
      )}
      {taskFor && <ContactTaskModal contact={taskFor} users={users} onClose={() => setTaskFor(null)} onSaved={() => { setTaskFor(null); setMessage(`Task assigned for ${taskFor.person_name}.`); }} />}
      {viewingContact && (
        <PersonDetailModal
          type="contact"
          data={viewingContact}
          onClose={() => setViewingContact(null)}
          canEdit
          canEditGeo={cfg.canEditGeo}
          canEditStatus={mode === "admin"}
          contactUrl={cfg.contactUrl}
          photoUrl={cfg.photoUrl}
          users={users}
          designations={designations}
          onSaved={(updated) => {
            // Reflect the change instantly in the modal AND the table row with
            // the server's fully-resolved record, then re-sync the list so
            // search/filter immediately use the updated value (no stale copy).
            setViewingContact(updated);
            setContacts((prev) => prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)));
            load();
            loadCounts();
            setError("");
            setMessage("Contact updated successfully.");
          }}
        />
      )}
    </div>
  );
}

// Page-number controls (1 · 2 · 3 …) with Prev/Next + a rows-per-page selector.
// The selector always shows (so the page size is configurable even on one page);
// the page buttons appear only when there's more than one page. Server-side
// pagination means every record is reachable across pages — nothing is dropped.
const PAGE_SIZE_OPTIONS = [20, 25, 50, 100];
// Result of generating a registration link from a Contact: the Contact's photo +
// name + phone (reused, not re-entered), the generated/existing User ID, the
// password (shown ONCE for a fresh account), and the common link. On a reuse the
// account already existed — no new password is shown. The worker now appears in
// Worker Registration → Workers Link with this same Contact photo.
function GenerateLinkResult({ data, onClose }) {
  const c = data.contact || {};
  const w = data.worker || {};
  const cred = data.credentials || null;
  const link = typeof window !== "undefined" ? `${window.location.origin}${data.link || "/join"}` : (data.link || "/join");
  const [copied, setCopied] = useState("");
  const copy = (text, key) => { try { navigator.clipboard.writeText(text); setCopied(key); setTimeout(() => setCopied(""), 1500); } catch { /* select manually */ } };
  const Row = ({ label, value, copyKey }) => (
    <div className="flex items-center justify-between gap-3 border border-gray-100 rounded-lg px-3 py-2">
      <div className="min-w-0"><div className="text-[11px] text-gray-400">{label}</div><div className="font-semibold text-gray-900 truncate">{value || "—"}</div></div>
      {value && copyKey ? (
        <button onClick={() => copy(String(value), copyKey)} className="p-1.5 rounded-md hover:bg-gray-100 text-gray-500 shrink-0" title="Copy">
          {copied === copyKey ? <CheckCircle2 size={15} className="text-green-600" /> : <Copy size={15} />}
        </button>
      ) : null}
    </div>
  );
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/40" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[90vh] overflow-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b border-gray-100">
          <h3 className="text-base font-bold text-gray-900 inline-flex items-center gap-2"><Link2 size={18} className="text-[#164FA3]" /> Registration Link</h3>
          <button onClick={onClose} className="p-1.5 rounded-md hover:bg-gray-100 text-gray-500"><X size={18} /></button>
        </div>
        <div className="p-5 space-y-3">
          <div className="flex items-center gap-3">
            <Avatar name={w.contact_name || c.person_name} src={w.photo_url || c.photo_url} size={52} className="bg-[#164FA3]/10 border border-gray-200" textClassName="text-[#164FA3]" />
            <div className="min-w-0">
              <div className="font-bold text-gray-900 truncate">{c.person_name || w.name}</div>
              <div className="text-sm text-gray-500">{w.mobile || c.phone_number}</div>
            </div>
          </div>
          {data.reused ? (
            <div className="rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs px-3 py-2">
              This contact already has a registration link — the existing account was reused (no duplicate created). The password was issued when it was first created.
            </div>
          ) : (
            <div className="rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs px-3 py-2">
              Save these credentials now — the password is shown only once.
            </div>
          )}
          <Row label="User ID (username)" value={cred?.username || w.username} copyKey="user" />
          {cred?.password ? <Row label="Password" value={cred.password} copyKey="pass" /> : null}
          <Row label="Registration link" value={link} copyKey="link" />
          <p className="text-[11px] text-gray-400">This contact now appears in Worker Registration → Workers &amp; Links, linked by contact ID. The registration form shows this same contact photo.</p>
        </div>
      </div>
    </div>
  );
}

function Pagination({ total, page, pageSize, onPage, onPageSize, loading }) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);

  // A compact window of page numbers around the current page.
  const nums = [];
  const push = (n) => { if (n >= 1 && n <= pageCount && !nums.includes(n)) nums.push(n); };
  push(1); push(2);
  for (let n = page - 1; n <= page + 1; n++) push(n);
  push(pageCount - 1); push(pageCount);
  nums.sort((a, b) => a - b);

  return (
    <div className="flex items-center justify-between gap-3 flex-wrap">
      <div className="flex items-center gap-3 text-xs text-gray-500">
        <span>Showing {from.toLocaleString()}–{to.toLocaleString()} of {total.toLocaleString()}</span>
        {onPageSize && (
          <label className="flex items-center gap-1.5">
            <span>Rows</span>
            <select value={pageSize} onChange={(e) => onPageSize(Number(e.target.value))} disabled={loading}
              className="border border-gray-200 rounded-lg px-1.5 py-1 text-xs outline-none focus:ring-2 focus:ring-[#164FA3]/30">
              {PAGE_SIZE_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        )}
      </div>
      {pageCount <= 1 ? null : (
      <div className="flex items-center gap-1">
        <button onClick={() => onPage(page - 1)} disabled={page <= 1 || loading}
          className="px-2.5 py-1.5 rounded-lg text-sm font-medium bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40">Prev</button>
        {nums.map((n, i) => {
          const gap = i > 0 && n - nums[i - 1] > 1;
          return (
            <span key={n} className="flex items-center">
              {gap && <span className="px-1 text-gray-400">…</span>}
              <button onClick={() => onPage(n)} disabled={loading}
                className={`min-w-[34px] px-2.5 py-1.5 rounded-lg text-sm font-semibold ${n === page ? "bg-[#164FA3] text-white" : "bg-white border border-gray-200 text-gray-600 hover:bg-gray-50"}`}>{n}</button>
            </span>
          );
        })}
        <button onClick={() => onPage(page + 1)} disabled={page >= pageCount || loading}
          className="px-2.5 py-1.5 rounded-lg text-sm font-medium bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40">Next</button>
      </div>
      )}
    </div>
  );
}

// Assign a task pinned to a contact — the telecaller sees it in the workspace
// while calling that person and can update its status there.
function ContactTaskModal({ contact, users, onClose, onSaved }) {
  const [form, setForm] = useState({
    title: "",
    description: "",
    priority: "medium",
    deadline: "",
    assigned_to_user_id: contact.assigned_to_user_id || "",
    show_for: "",   // SHOW FOR — required: how long the task stays on the dashboard (hours), or "always"
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    if (!form.show_for) { setError("Select Show For — how long this task stays on the dashboard."); return; }
    setSaving(true); setError("");
    const { show_for, ...rest } = form;
    // India-time wall clock "YYYY-MM-DDTHH:MM", like the Tasks page.
    const until = show_for === "always" ? "" : new Date(Date.now() + 330 * 60000 + Number(show_for) * 3600000).toISOString().slice(0, 16);
    const r = await fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...rest, contact_id: contact.id, district_id: contact.district_id || null, visible_until: until, show_always: show_for === "always" }),
    });
    if (r.ok) { onSaved(); return; }
    const d = await r.json().catch(() => ({}));
    setError(d.message || "Failed to create task");
    setSaving(false);
  }

  const inp = "w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]";
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 space-y-3">
        <h2 className="text-xl font-bold text-gray-900">Task for {contact.person_name}</h2>
        <p className="text-xs text-gray-500 -mt-2">{contact.phone_number} · shown to the caller during the call</p>
        {error && <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg p-2 text-sm">{error}</div>}
        <input className={inp} placeholder="Task title *" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        <textarea className={inp} rows={2} placeholder="Description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        <div className="grid grid-cols-2 gap-3">
          <select className={inp} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
            <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="urgent">Urgent</option>
          </select>
          <input type="date" className={inp} value={form.deadline} onChange={(e) => setForm({ ...form, deadline: e.target.value })} />
        </div>
        <select className={inp} value={form.show_for} onChange={(e) => setForm({ ...form, show_for: e.target.value })} data-testid="contact-task-show-for" aria-label="Show For">
          <option value="" disabled>Show For * — how long it stays on the dashboard…</option>
          {[["24", "1 Day"], ["72", "3 Days"], ["168", "1 Week"], ["336", "2 Weeks"], ["720", "30 Days"], ["always", "Always (no time limit)"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select className={inp} value={form.assigned_to_user_id} onChange={(e) => setForm({ ...form, assigned_to_user_id: e.target.value })}>
          <option value="">Assign to caller (optional)…</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.username}{u.caller_type === "temporary" ? " (Temporary)" : ""}</option>)}
        </select>
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">Cancel</button>
          <button onClick={save} disabled={saving || !form.title || !form.show_for} className="px-4 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white rounded-lg font-semibold">{saving ? "Saving…" : "Assign Task"}</button>
        </div>
      </div>
    </div>
  );
}

// Formats a contact into the modal's editable field shape — reused whenever
// the modal is handed a new `contact` prop (initial open, and every
// Prev/Next/save-and-advance step, since the modal stays mounted). Geography
// fields are only included when the caller may edit them (see canEditGeo).
// Convert control (Super Admin) — turns a contact into a Candidate or
// Spokesperson from its existing data. The contact is never changed or removed;
// the backend links the new record to the contact id and refuses to create a
// duplicate on a second click.
function ConvertControl({ contact, onDone, onFail }) {
  const [busy, setBusy] = useState(false);
  async function convert(target) {
    const label = target === "candidate" ? "Candidate" : "Spokesperson";
    if (!confirm(`Convert "${contact.person_name}" into a ${label}?\n\nThe contact stays exactly as it is — this only creates a new ${label} record from its details.`)) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/contacts/${contact.id}/convert`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Conversion failed.");
      onDone?.(d.message || `Converted to ${label}.`);
    } catch (e) { onFail?.(e.message || "Conversion failed."); }
    finally { setBusy(false); }
  }
  return (
    <select
      value=""
      disabled={busy}
      onChange={(e) => { const v = e.target.value; e.target.value = ""; if (v) convert(v); }}
      className="text-xs border border-gray-200 rounded px-2 py-1 bg-white disabled:opacity-50"
      title="Convert this contact"
    >
      <option value="">{busy ? "Converting…" : "Convert…"}</option>
      <option value="candidate">Candidate</option>
      <option value="spokesperson">Spokesperson</option>
    </select>
  );
}

function contactToForm(contact, canEditGeo) {
  const base = {
    person_name: contact.person_name || "",
    phone_number: contact.phone_number || "",
    address: contact.address || "",
    // Qualification — preload the saved values (Illiterate never carries a level).
    qualification: contact.qualification || "",
    education_level: contact.qualification === "literate" ? (contact.education_level || "") : "",
    vehicle: contact.vehicle || "",
    has_bus: Number(contact.has_bus) ? 1 : 0,
    // Multi-designation (PROMPT 5): preload every currently-assigned designation.
    designation_ids: parseDesignationIdList(contact.designation_ids ?? contact.designation_id),
    // Wings (saved tags) — preload the contact's currently-saved wings so they load
    // automatically and stay checked until the user changes them. Stored as an array
    // of Master-Data wing names (the CSV the API returns, split back out).
    wings: String(contact.wings || "").split(",").map((w) => w.trim()).filter(Boolean),
    photo_url: contact.photo_url || "",
    // Age / Occupation (+ remark) / Permanent Caller Remark — preloaded from the saved worker profile.
    ...workerProfileFrom(contact),
  };
  if (!canEditGeo) return base;
  return {
    ...base,
    zone_id: contact.zone_id || "",
    lok_sabha_id: contact.lok_sabha_id || "",
    district_id: contact.district_id || "",
    assembly_id: contact.assembly_id || "",
    ward_id: contact.ward_id || "",
    booth_id: contact.booth_id || "",
  };
}

// Edit-and-advance: save commits then automatically opens the next contact in
// the SAME filtered/sorted order the table shows — no return to page 1, no
// reload. Prev/Next buttons, arrow-key navigation (ignored while typing so it
// doesn't fight normal text-field cursor movement), a live "N of Total"
// counter, and an unsaved-changes guard on every way out (Cancel, backdrop,
// Escape, Prev/Next, and browser close/refresh) round out the workflow.
// Open the full Edit Contact form for ONE contact by its id (e.g. from Incomplete Designation): its saved record is
// fetched fresh, so every existing detail appears in its editable field, and saving updates that same contact (PUT).
export function EditContactById({ contactId, contactUrl = (id) => `/api/contacts/${id}`, canEditGeo = true, onClose, onSaved }) {
  const [contact, setContact] = useState(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let alive = true;
    setContact(null); setErr("");
    fetch(contactUrl(contactId), { cache: "no-store" })
      .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.message || "Could not load this contact."); return d; })
      .then((d) => { if (alive) setContact(d.contact); })
      .catch((e) => { if (alive) setErr(e.message); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contactId]);
  if (!contact) {
    return (
      <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} data-testid="edit-by-id-loading">
        <div className="bg-white rounded-2xl shadow-xl px-6 py-5 text-sm text-gray-700 flex items-center gap-2">
          {err ? <><span className="text-red-700">{err}</span><button onClick={onClose} className="ml-3 text-xs font-semibold text-gray-600 underline">Close</button></> : <><Loader2 size={16} className="animate-spin text-[#164FA3]" /> Loading contact…</>}
        </div>
      </div>
    );
  }
  return <EditContactModal contact={contact} contactUrl={contactUrl} canEditGeo={canEditGeo} position={null} total={0}
    hasPrev={false} hasNext={false} navBusy={false} onPrev={() => {}} onNext={() => {}} onClose={onClose} onSaved={onSaved} />;
}

function EditContactModal({ contact, contactUrl, canEditGeo, position, total, hasPrev, hasNext, navBusy, onPrev, onNext, onClose, onSaved }) {
  const [form, setForm] = useState(() => contactToForm(contact, canEditGeo));
  const [zones, setZones] = useState([]);
  const [lokSabhas, setLokSabhas] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [designations, setDesignations] = useState([]);
  const [wingOptions, setWingOptions] = useState([]); // [{value,label}] from Master Data
  const [wingMaster, setWingMaster] = useState(null); // raw /api/wings entries (null = loading)
  // Combined Designation + Wing rows: derived once the masters are loaded; rowsPrev is the baseline
  // the form was opened with (the server saves only what changed from it).
  const [dwRows, setDwRows] = useState(null);
  const [dwPrev, setDwPrev] = useState(null);
  const [assemblies, setAssemblies] = useState([]);
  const [wards, setWards] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Upload the newly cropped photo now and hold its URL; the PUT saves it onto
  // the contact. Same flow as Add Contact (persistPhoto). blob === null clears.
  async function persistPhoto(blob) {
    if (!blob) return null;
    const fd = new FormData();
    fd.append("file", new File([blob], "photo.jpg", { type: "image/jpeg" }));
    const up = await fetch("/api/uploads", { method: "POST", body: fd });
    const d = await up.json().catch(() => ({}));
    if (!up.ok) throw new Error(d.message || "Image upload failed");
    return d.url;
  }

  // The modal stays mounted across Prev/Next/save-and-advance — reset the
  // form (and the dirty baseline) whenever a DIFFERENT contact is handed in,
  // but not on every re-render of the same one.
  useEffect(() => {
    setForm(contactToForm(contact, canEditGeo));
    setError("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contact.id]);

  const dirty = JSON.stringify(form) !== JSON.stringify(contactToForm(contact, canEditGeo));

  // Native "close the tab" warning — the in-modal Cancel/Escape/Prev/Next
  // guards below handle every in-app way out; this covers a hard refresh/close.
  useEffect(() => {
    if (!dirty) return;
    const handler = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  function guardedExit(action) {
    if (dirty && !confirm("You have unsaved changes. Discard them?")) return;
    action();
  }

  // Arrow-key Prev/Next — only when focus isn't in a text field/select, so
  // typing (which also uses arrow keys, for the cursor) is never hijacked.
  useEffect(() => {
    function onKeyDown(e) {
      const tag = document.activeElement?.tagName;
      const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (e.key === "Escape") { e.preventDefault(); guardedExit(onClose); return; }
      if (typing) return;
      if (e.key === "ArrowRight" && hasNext) { e.preventDefault(); guardedExit(onNext); }
      else if (e.key === "ArrowLeft" && hasPrev) { e.preventDefault(); guardedExit(onPrev); }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, hasPrev, hasNext]);

  // Location cascade (Zone → Lok Sabha → District → Assembly → Block) — the
  // SAME dependent behavior as Add Contact. On open the pre-filled ids drive
  // each fetch so every existing selection's option list is present and the
  // value shows; changing an upper level refetches and clears the lower ones.
  useEffect(() => {
    fetch("/api/designations").then((r) => r.json()).then((d) => setDesignations(d.designations || []));
    fetch("/api/wings").then((r) => (r.ok ? r.json() : { wings: [] })).then((d) => { setWingOptions((d.wings || []).map((w) => ({ value: w.name, label: wingShortLabel(w.name, Number(w.is_main) === 1) }))); setWingMaster(d.wings || []); }).catch(() => setWingMaster([]));
    if (!canEditGeo) return;
    fetch("/api/locations?type=zone").then((r) => r.json()).then((d) => setZones(d.locations || []));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (dwRows || !wingMaster || !designations.length) return;
    const designationWings = Object.fromEntries(designations.map((d) => [d.id, d.wings && d.wings.length ? d.wings : d.wing ? [d.wing] : []]));
    const rows = deriveRows({
      pairs: parseDesignationPairs(contact.designation_pairs),
      wings: String(contact.wings || "").split(",").map((w) => w.trim()).filter(Boolean),
      designationWings, mainNames: wingMaster.filter((w) => w.is_main).map((w) => w.name),
    });
    setDwPrev(rows); setDwRows(rows.length ? rows : [{ designation_id: "", wing: "" }]);
  }, [dwRows, wingMaster, designations, contact]);
  useEffect(() => {
    if (!canEditGeo) return;
    const url = form.zone_id ? `/api/locations?parent_id=${form.zone_id}` : "/api/locations?type=lok_sabha";
    fetch(url).then((r) => r.json()).then((d) => setLokSabhas((d.locations || []).filter((l) => l.type === "lok_sabha")));
  }, [canEditGeo, form.zone_id]);
  useEffect(() => {
    if (!canEditGeo) return;
    const url = form.lok_sabha_id ? `/api/locations?parent_id=${form.lok_sabha_id}` : "/api/locations?type=district";
    // (Edit form: geography is editable only in admin mode, which has no supervisor territory — every district is offered.
    // It used to read the Add form's `territory` here, which does not exist in this component and crashed the form.)
    fetch(url).then((r) => r.json()).then((d) => setDistricts((d.locations || []).filter((l) => l.type === "district")));
  }, [canEditGeo, form.lok_sabha_id]);
  useEffect(() => {
    if (!canEditGeo || !form.district_id) { setAssemblies([]); return; }
    fetch(`/api/locations?parent_id=${form.district_id}`).then((r) => r.json()).then((d) => setAssemblies((d.locations || []).filter((l) => l.type === "assembly")));
  }, [canEditGeo, form.district_id]);
  useEffect(() => {
    if (!canEditGeo || !form.assembly_id) { setWards([]); return; }
    fetch(`/api/locations?parent_id=${form.assembly_id}`).then((r) => r.json()).then((d) => setWards(d.locations || []));
  }, [canEditGeo, form.assembly_id]);

  async function save() {
    if (workerAgeError(form)) { setError(workerAgeError(form)); return; }
    setSaving(true); setError("");
    const body = {
      person_name: form.person_name,
      phone_number: form.phone_number,
      address: form.address,
      // The address the form was opened with — written only if the user changed it (see the server rule).
      address_prev: contact.address || "",
      qualification: form.qualification || "",
      education_level: form.qualification === "literate" ? (form.education_level || "") : "",
      vehicle: form.vehicle || "",
      has_bus: form.has_bus ? 1 : 0,
      ...workerProfileChanges(form, contact),
      // Designation + Wing rows: sent with the rows the form was opened with; the server saves only
      // what the user changed (and never overwrites a combination changed meanwhile).
      ...(dwRows && dwPrev ? { designation_rows: normalizeRows(dwRows), designation_rows_prev: dwPrev } : {}),
      // The photo is only sent when a NEW one was picked in this form, together with the photo the
      // form was opened with — the server then attaches it only if the contact still has that one,
      // so a stale form can never revert a photo that was replaced meanwhile.
      ...((form.photo_url || "") !== (contact.photo_url || "") && form.photo_url ? { photo_url: form.photo_url, photo_url_prev: contact.photo_url || null } : {}),
      ...(canEditGeo ? {
        zone_id: form.zone_id || null,
        lok_sabha_id: form.lok_sabha_id || null,
        district_id: form.district_id || null,
        assembly_id: form.assembly_id || null,
        ward_id: form.ward_id || null,
        booth_id: form.booth_id || null,
        // The locations this form was opened with: a blank only clears a field that had a value (server rule).
        location_prev: { zone_id: contact.zone_id || "", lok_sabha_id: contact.lok_sabha_id || "", district_id: contact.district_id || "",
                         assembly_id: contact.assembly_id || "", ward_id: contact.ward_id || "", booth_id: contact.booth_id || "" },
      } : {}),
    };
    const r = await fetch(contactUrl(contact.id), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await r.json();
    setSaving(false);
    if (!r.ok) { setError(data.message || "Save failed"); return; }
    // Use the server's fully-resolved record (fresh display names) so the list
    // never keeps stale zone/district/assembly/designation labels. Fall back to
    // a local merge only if the API somehow didn't return the record.
    if ((data.address_conflict || data.designation_conflict) && data.contact) {
      onSaved(data.contact); setForm(contactToForm(data.contact, canEditGeo));
      const d = data;
      setError(`Saved — but ${(d.address_conflict && d.designation_conflict ? "the address and the designation were" : d.address_conflict ? "the address was" : "the designation was")} changed by someone else after you opened this form, so your edit of it was NOT applied. The latest value is shown.`); return;
    }
    onSaved(data.contact || { ...contact, ...body, address_prev: undefined, designation_ids_prev: undefined });
  }

  const inp = "w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white";
  const lockedGeo = "w-full border border-gray-200 bg-gray-50 rounded-lg px-3 py-2 text-xs text-gray-500 truncate";
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) guardedExit(onClose); }}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Avatar name={contact.person_name} src={contact.photo_url} size={40} className="bg-[#164FA3]/10 border border-gray-200" textClassName="text-[#164FA3] text-sm" />
            <div className="min-w-0">
              <h2 className="text-xl font-bold text-gray-900 truncate">Edit Contact</h2>
              {position != null && <p className="text-xs text-gray-500">Contact {position.toLocaleString()} of {total.toLocaleString()}{dirty ? " · unsaved changes" : ""}</p>}
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button onClick={() => guardedExit(onPrev)} disabled={!hasPrev || navBusy} title="Previous (←)" className="p-1.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-30">
              <ChevronLeftIcon />
            </button>
            <button onClick={() => guardedExit(onNext)} disabled={!hasNext || navBusy} title="Next (→)" className="p-1.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-30">
              <ChevronRightIcon />
            </button>
          </div>
        </div>
        {/* Profile photo: shows the existing photo (or a blank default) and lets
            the user upload / change / remove it. Same control & formats as Add
            Contact; the new URL is saved onto the contact by the PUT below. */}
        <div className="flex flex-col items-center gap-1.5 pb-1">
          <ProfilePhoto
            name={form.person_name} src={form.photo_url} size={92} square editable
            persist={persistPhoto} onChange={(url) => setForm((f) => ({ ...f, photo_url: url || "" }))}
            className="bg-[#164FA3]/10 border border-gray-200" textClassName="text-[#164FA3]"
          />
          <span className="text-[11px] text-gray-400">Upload Photo (optional) · JPG, PNG, WEBP</span>
        </div>
        {error && <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg p-2 text-sm">{error}</div>}
        <input className={inp} placeholder="Person name *" value={form.person_name} onChange={(e) => setForm({ ...form, person_name: e.target.value })} />
        <input className={inp} placeholder="Phone number *" value={form.phone_number} onChange={(e) => setForm({ ...form, phone_number: e.target.value })} />
        <textarea rows={2} className={`${inp} resize-none`} placeholder="Address" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
        <QualificationField qualification={form.qualification} educationLevel={form.education_level} onChange={(v) => setForm((f) => ({ ...f, ...v }))} />
        <VehicleField value={form.vehicle} onChange={(v) => setForm((f) => ({ ...f, vehicle: v }))} />
        <WorkerProfileFields value={form} onChange={(patch) => setForm((f) => ({ ...f, ...patch }))} />
        {/* Designation + Wing — one combined row per combination (any Master-Data Wing, Main included). */}
        {dwRows ? (
          <DesignationWingRows rows={dwRows} onChange={setDwRows} designations={designations} wingMaster={wingMaster || []} />
        ) : <div className="text-xs text-gray-400">Loading designations…</div>}
        {/* Location hierarchy — same field set, order and dependent cascade as
            Add Contact (Zone → Lok Sabha → District → Assembly → Block). Admins
            edit it freely; each existing value is pre-selected. */}
        {canEditGeo ? (
          <div className="grid grid-cols-2 gap-2">
            <select className={inp} value={form.zone_id} onChange={(e) => setForm({ ...form, zone_id: e.target.value, lok_sabha_id: "", district_id: "", assembly_id: "", ward_id: "" })}>
              <option value="">Zone</option>
              {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </select>
            <select className={inp} value={form.lok_sabha_id} onChange={(e) => setForm({ ...form, lok_sabha_id: e.target.value, district_id: "", assembly_id: "", ward_id: "" })}>
              <option value="">Lok Sabha</option>
              {lokSabhas.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
            <select className={inp} value={form.district_id} onChange={(e) => setForm({ ...form, district_id: e.target.value, assembly_id: "", ward_id: "" })}>
              <option value="">District</option>
              {districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <select className={inp} value={form.assembly_id} disabled={!form.district_id} onChange={(e) => setForm({ ...form, assembly_id: e.target.value, ward_id: "" })}>
              <option value="">{form.district_id ? "Assembly" : "Pick district"}</option>
              {assemblies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <BlockSelect className={inp} assemblyId={form.assembly_id} value={form.ward_id} testId="cm-edit-block"
              currentName={String(form.ward_id) === String(contact?.ward_id || "") ? contact?.ward_name : ""}
              onChange={(v) => setForm((f) => ({ ...f, ward_id: v }))} />
          </div>
        ) : (
          // Supervisor: geography is fixed to their territory and not editable
          // here (server-enforced), so the contact's current Zone / Lok Sabha /
          // District / Assembly are shown read-only rather than as dropdowns.
          (contact.zone_name || contact.lok_sabha_name || contact.district_name || contact.assembly_name) && (
            <div className="grid grid-cols-2 gap-2">
              {contact.zone_name && <div className={lockedGeo}>Zone: <span className="font-medium text-gray-700">{contact.zone_name}</span></div>}
              {contact.lok_sabha_name && <div className={lockedGeo}>Lok Sabha: <span className="font-medium text-gray-700">{contact.lok_sabha_name}</span></div>}
              {contact.district_name && <div className={lockedGeo}>District: <span className="font-medium text-gray-700">{contact.district_name}</span></div>}
              {contact.assembly_name && <div className={lockedGeo}>Assembly: <span className="font-medium text-gray-700">{contact.assembly_name}</span></div>}
            </div>
          )
        )}
        <div className="flex items-center justify-between gap-2 pt-2">
          <span className="inline-flex items-center gap-3">
            <BusToggle value={form.has_bus} onChange={(v) => setForm((f) => ({ ...f, has_bus: v }))} disabled={saving} />
            <span className="text-[11px] text-gray-400">Esc to close · ← → to move between contacts</span>
          </span>
          <div className="flex gap-2">
            <button onClick={() => guardedExit(onClose)} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">Cancel</button>
            <button onClick={save} disabled={saving || !form.person_name || !form.phone_number} className="px-4 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white rounded-lg font-semibold">
              {saving ? "Saving…" : hasNext ? "Save & Next" : "Save"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function ChevronLeftIcon() { return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>; }
function ChevronRightIcon() { return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>; }

// `territory` (supervisor mode only) locks the new contact to the supervisor's
// own scope: their geography is applied server-side regardless, and the UI
// reflects that — a fixed district for a district/assembly supervisor, or a
// choice among the zone's districts for a zone-level supervisor.
// Exported so the Caller workspace reuses this EXACT form (same fields, validation
// and payload) with addUrl pointed at the caller Add Contact endpoint (/api/contacts/pending — saved straight into the Contact List). `notice`
// (optional) renders an info banner at the top of the form.
// `preset` (optional) pre-fills the form — e.g. Incomplete Designation → "Blank": { lok_sabha_id, district_id, assembly_id,
// ward_id, designation_id, wing } of the vacant post, so only the person's own details need typing.
export function AddContactModal({ addUrl, territory = null, territoryLabel = "", scopedDistricts = null, notice = "", onClose, onSaved, preset = null }) {
  const districtLocked = !!(territory && territory.district); // district/assembly anchor → fixed
  const zoneLevel = !!(territory && (territory.level === "zone" || territory.level === "multi")); // may pick a district in-zone
  const [form, setForm] = useState({
    person_name: "", phone_number: "", address: "", remarks: "",
    designation_rows: [{ designation_id: preset?.designation_id ? String(preset.designation_id) : "", wing: preset?.wing || "" }], photo_url: "",
    qualification: "", education_level: "", vehicle: "", has_bus: 0, age: "", occupation: "", private_remark: "", business_remark: "", permanent_caller_remark: "",
    // Full location hierarchy. For a supervisor the levels their territory fixes
    // are pre-filled (and shown locked); the rest cascade from what's chosen.
    zone_id: territory?.zone ? String(territory.zone.id) : (preset?.zone_id ? String(preset.zone_id) : ""),
    lok_sabha_id: territory?.lok_sabha ? String(territory.lok_sabha.id) : (preset?.lok_sabha_id ? String(preset.lok_sabha_id) : ""),
    district_id: territory?.district ? String(territory.district.id) : (preset?.district_id ? String(preset.district_id) : ""),
    assembly_id: territory?.assembly ? String(territory.assembly.id) : (preset?.assembly_id ? String(preset.assembly_id) : ""),
    ward_id: preset?.ward_id ? String(preset.ward_id) : "",
  });
  // Cascading option lists — every value comes from the location master data.
  const [zones, setZones] = useState([]);
  const [lokSabhas, setLokSabhas] = useState([]);
  const [districts, setDistricts] = useState(scopedDistricts || []);
  const [assemblies, setAssemblies] = useState([]);
  const [blocks, setBlocks] = useState([]);
  const [designations, setDesignations] = useState([]);
  // Wings (from Master Data) narrow the Designation choices below.
  const [wingMaster, setWingMaster] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Highlights the mobile field when the server rejects a duplicate number.
  const [phoneDup, setPhoneDup] = useState(false);

  // Upload the cropped image to storage now and hold its URL; it's saved onto
  // the contact by the create request. blob === null clears the selection.
  async function persistPhoto(blob) {
    if (!blob) return null;
    const fd = new FormData();
    fd.append("file", new File([blob], "photo.jpg", { type: "image/jpeg" }));
    const up = await fetch("/api/uploads", { method: "POST", body: fd });
    const d = await up.json().catch(() => ({}));
    if (!up.ok) throw new Error(d.message || "Image upload failed");
    return d.url;
  }

  useEffect(() => {
    fetch("/api/designations").then((r) => r.json()).then((d) => setDesignations(d.designations || []));
    fetch("/api/wings").then((r) => (r.ok ? r.json() : { wings: [] })).then((d) => setWingMaster(d.wings || [])).catch(() => {});
  }, []);

  // ----- Location cascade (Zone → Lok Sabha → District → Assembly → Block) ----
  // An admin picks freely from the top; a supervisor's upper levels are fixed by
  // territory, so those fetches are skipped and only Assembly/Block cascade.
  const adminGeo = !territory; // full free hierarchy only for admins
  useEffect(() => {
    if (!adminGeo) return;
    fetch("/api/locations?type=zone").then((r) => r.json()).then((d) => setZones(d.locations || []));
  }, [adminGeo]);
  // Lok Sabha is the COMPLETE master list, independent of the chosen Zone — a
  // user's zone must NOT hide any Lok Sabha. It drives District → Assembly → Block
  // below, so the cascade (and District/Assembly scoping) is unchanged; only the
  // Lok Sabha choices are no longer narrowed by Zone.
  useEffect(() => {
    if (!adminGeo) return;
    fetch("/api/locations?type=lok_sabha").then((r) => r.json()).then((d) => setLokSabhas((d.locations || []).filter((l) => l.type === "lok_sabha")));
  }, [adminGeo]);
  // District follows the chosen Lok Sabha (all districts when none picked).
  useEffect(() => {
    if (!adminGeo) return;
    const url = form.lok_sabha_id ? `/api/locations?parent_id=${form.lok_sabha_id}` : "/api/locations?type=district";
    // Several assigned districts (multi): only those districts are offered.
    const own = territory?.level === "multi" ? new Set((territory.districts || []).map((x) => String(x.id))) : null;
    fetch(url).then((r) => r.json()).then((d) => setDistricts((d.locations || []).filter((l) => l.type === "district" && (!own || own.has(String(l.id))))));
  }, [adminGeo, form.lok_sabha_id]);
  // Assembly follows the district (admin AND supervisor).
  useEffect(() => {
    if (!form.district_id) { setAssemblies([]); return; }
    fetch(`/api/locations?parent_id=${form.district_id}`).then((r) => r.json()).then((d) => setAssemblies((d.locations || []).filter((l) => l.type === "assembly")));
  }, [form.district_id]);
  // Block (ward) follows the assembly.
  useEffect(() => {
    if (!form.assembly_id) { setBlocks([]); return; }
    fetch(`/api/locations?parent_id=${form.assembly_id}`).then((r) => r.json()).then((d) => setBlocks(d.locations || []));
  }, [form.assembly_id]);

  async function save() {
    if (workerAgeError(form)) { setError(workerAgeError(form)); return; }
    setSaving(true); setError(""); setPhoneDup(false);
    const r = await fetch(addUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Each Designation + Wing row is saved as its own combination (validated against Master Data on the server).
      body: JSON.stringify({ ...form, designation_rows: normalizeRows(form.designation_rows), education_level: form.qualification === "literate" ? form.education_level : "" }),
    });
    const data = await r.json().catch(() => ({}));
    // On any error the modal stays open with every field intact so the user can
    // fix just the mobile number; a 409 is the duplicate-number case.
    if (!r.ok) { setError(data.message || "Save failed"); if (r.status === 409) setPhoneDup(true); setSaving(false); return; }
    onSaved();
  }

  const sel = "w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white disabled:bg-gray-50 disabled:text-gray-400";
  const locked = "w-full border border-gray-200 bg-gray-50 rounded-lg px-3 py-2 text-sm text-gray-500";

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 space-y-4 max-h-[90vh] overflow-auto">
        <h2 className="text-xl font-bold text-gray-900">Add Contact</h2>
        {notice && (
          <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2 text-xs">{notice}</div>
        )}
        {territory && territoryLabel && (
          <div className="bg-blue-50 border border-blue-100 text-[#164FA3] rounded-lg px-3 py-2 text-xs flex items-center gap-1.5">
            <MapPin size={14} /> Added to your territory: <span className="font-semibold">{territoryLabel}</span>
          </div>
        )}
        {/* Profile photo (optional): upload / preview / change / remove before
            saving. The image is uploaded now and its URL saved with the contact. */}
        <div className="flex flex-col items-center gap-1.5 pb-1">
          <ProfilePhoto
            name={form.person_name} src={form.photo_url} size={92} square editable
            persist={persistPhoto} onChange={(url) => setForm((f) => ({ ...f, photo_url: url || "" }))}
            className="bg-[#164FA3]/10 border border-gray-200" textClassName="text-[#164FA3]"
          />
          <span className="text-[11px] text-gray-400">Upload Photo (optional) · JPG, PNG, WEBP</span>
        </div>
        {error && <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg p-2 text-sm">{error}</div>}
        <input className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" placeholder="Person name *" value={form.person_name} onChange={(e) => setForm({ ...form, person_name: e.target.value })} />
        <input className={`w-full border rounded-lg px-3 py-2 text-sm ${phoneDup ? "border-red-400 ring-1 ring-red-300 bg-red-50" : "border-gray-200"}`} placeholder="Phone number *" value={form.phone_number} onChange={(e) => { setForm({ ...form, phone_number: e.target.value }); if (phoneDup) { setPhoneDup(false); setError(""); } }} />
        <input className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" placeholder="Address" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
        <QualificationField qualification={form.qualification} educationLevel={form.education_level} onChange={(v) => setForm((f) => ({ ...f, ...v }))} />
        <VehicleField value={form.vehicle} onChange={(v) => setForm((f) => ({ ...f, vehicle: v }))} />
        <WorkerProfileFields value={form} onChange={(patch) => setForm((f) => ({ ...f, ...patch }))} />
        <textarea rows={2} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" placeholder="Remarks / Notes" aria-label="Remarks / Notes" data-testid="add-remarks" value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} />
        {/* Designation + Wing — one combined row per combination; "Add Designation" adds another row below. */}
        <DesignationWingRows rows={form.designation_rows} onChange={(rows) => setForm({ ...form, designation_rows: rows })} designations={designations} wingMaster={wingMaster} />
        {/* Location hierarchy: Zone → Lok Sabha → District → Assembly → Block.
            Admin picks freely; a supervisor's territory-fixed levels are shown
            locked and only the levels below their anchor are selectable. */}
        {adminGeo ? (
          <div className="grid grid-cols-2 gap-2">
            {/* Zone is independent of Lok Sabha now (it no longer narrows the Lok
                Sabha list), so changing it does not clear the Lok Sabha / downstream
                selection — Lok Sabha drives District → Assembly → Block. */}
            <select className={sel} value={form.zone_id} onChange={(e) => setForm({ ...form, zone_id: e.target.value })}>
              <option value="">Zone</option>
              {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </select>
            <select className={sel} value={form.lok_sabha_id} onChange={(e) => setForm({ ...form, lok_sabha_id: e.target.value, district_id: "", assembly_id: "", ward_id: "" })}>
              <option value="">Lok Sabha</option>
              {lokSabhas.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
            <select className={sel} value={form.district_id} onChange={(e) => setForm({ ...form, district_id: e.target.value, assembly_id: "", ward_id: "" })}>
              <option value="">District</option>
              {districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <select className={sel} value={form.assembly_id} disabled={!form.district_id} onChange={(e) => setForm({ ...form, assembly_id: e.target.value, ward_id: "" })}>
              <option value="">{form.district_id ? "Assembly" : "Pick district"}</option>
              {assemblies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <BlockSelect className={sel} assemblyId={form.assembly_id} value={form.ward_id} testId="cm-add-block"
              onChange={(v) => setForm((f) => ({ ...f, ward_id: v }))} />
          </div>
        ) : (
          <div className="space-y-2">
            {/* Supervisor: upper geography comes from their territory. */}
            {territory.zone && <div className={locked}>Zone: <span className="font-medium text-gray-700">{territory.zone.name}</span></div>}
            {territory.lok_sabha && <div className={locked}>Lok Sabha: <span className="font-medium text-gray-700">{territory.lok_sabha.name}</span></div>}
            {districtLocked ? (
              <div className={locked}>District: <span className="font-medium text-gray-700">{territory.district.name}</span></div>
            ) : (
              <select className={sel} value={form.district_id} onChange={(e) => setForm({ ...form, district_id: e.target.value, assembly_id: "", ward_id: "" })}>
                <option value="">{zoneLevel ? "Select a district in your zone *" : "District"}</option>
                {districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            )}
            <select className={sel} value={form.assembly_id} disabled={!form.district_id} onChange={(e) => setForm({ ...form, assembly_id: e.target.value, ward_id: "" })}>
              <option value="">{form.district_id ? "Assembly" : "Pick district"}</option>
              {assemblies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <BlockSelect className={sel} assemblyId={form.assembly_id} value={form.ward_id} testId="cm-add-block"
              onChange={(v) => setForm((f) => ({ ...f, ward_id: v }))} />
          </div>
        )}
        <div className="flex items-center gap-2 pt-2">
          <BusToggle value={form.has_bus} onChange={(v) => setForm((f) => ({ ...f, has_bus: v }))} disabled={saving} />
          <span className="flex-1" />
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">Cancel</button>
          {/* A zone-level supervisor must choose a district (scope is keyed on it). */}
          <button onClick={save} disabled={saving || !form.person_name || !form.phone_number || (zoneLevel && !form.district_id)} className="px-4 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white rounded-lg font-semibold">
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Import Excel/CSV modal — self-contained. Pick an .xlsx/.xls/.csv file, see its
// name + size, then Import. Shows a spinner while the request runs (button
// disabled, no double-submit), a hard 2-minute abort so it can never hang, the
// imported / updated / skipped / failed result with per-row failure reasons, or
// the real backend error (modal stays open to retry). On success it refreshes
// the contacts list via onImported().
// Also reused by the Unfiltered Contact page: the optional props below change
// only its wording, add a browser-side pre-check of the chosen file, and a
// per-importer duplicate breakdown. Contacts passes none of them, so its import
// modal is unchanged.
// ---------------------------------------------------------------------------
export function ImportModal({ url, onClose, onImported, title = "Import Contacts (Excel / CSV)", hint, addedLabel = "new contacts added", invalidLabel = "invalid rows", precheck, duplicateNote, templateUrl }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [check, setCheck] = useState(null); // precheck(file) → { error?, info? }
  const inputRef = useRef(null);

  async function pickFile(f) {
    setError(""); setCheck(null); setFile(f || null);
    if (f && precheck) {
      try { setCheck(await precheck(f)); } catch { setCheck({ error: "Could not read the file. Use .xlsx, .xls, or .csv." }); }
    }
  }

  const fmtSize = (n) => {
    if (n == null) return "";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  };

  async function doImport() {
    if (!file || busy || check?.error) return; // guard against double-submit / failed pre-check
    setBusy(true); setError(""); setResult(null);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 120000); // 2-min hard cap
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch(url, { method: "POST", body: fd, signal: controller.signal });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.message || "Import failed. Check the file and try again."); return; }
      // Rows that failed validation (missing name, etc.) — shown as detail.
      const failedRows = (Array.isArray(d.row_errors) ? d.row_errors : []).filter((e) => e.severity === "error");
      setResult({
        raw: d,
        total: d.total_rows || 0,
        added: d.added ?? d.contacts_inserted ?? 0,
        duplicates: d.duplicates ?? 0,
        duplicatesInFile: d.duplicates_in_file ?? 0,
        duplicatesExisting: d.duplicates_existing ?? 0,
        invalid: d.invalid ?? failedRows.length,
        failedRows: failedRows.slice(0, 50),
        unmatchedAssemblies: d.unmatched_assemblies || [],
        unmatchedDistricts: d.unmatched_districts || [],
      });
      onImported(); // refresh the contacts list so new rows appear immediately
    } catch (e) {
      setError(e?.name === "AbortError"
        ? "Import timed out. Try a smaller file or split it into batches."
        : "Import failed — network error. Please try again.");
    } finally {
      clearTimeout(timeoutId);
      setBusy(false);
    }
  }

  const inp = "w-full border border-gray-200 rounded-lg px-3 py-2 text-sm";
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
          <h2 className="text-lg font-bold text-gray-900">{title}</h2>
          <button onClick={onClose} disabled={busy} className="text-gray-400 hover:text-gray-600 disabled:opacity-40"><X size={20} /></button>
        </div>

        <div className="px-6 py-5 space-y-4 overflow-y-auto">
          {!result ? (
            <>
              <p className="text-sm text-gray-500">
                Accepted formats: <span className="font-medium text-gray-700">.xlsx, .xls, .csv</span>. {hint || "Columns are matched by header name (Name, Phone/Mobile, District, Assembly, Designation, Address…), in any order."}
              </p>
              {templateUrl && (
                <a href={templateUrl} data-testid="import-template" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#164FA3] hover:underline"><Download size={13} /> Download the template (every contact field)</a>
              )}

              <input
                ref={inputRef} type="file" accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
                className="hidden"
                onChange={(e) => pickFile(e.target.files?.[0])}
              />

              {file ? (
                <div className="flex items-center gap-3 border border-gray-200 rounded-xl p-3">
                  <FileSpreadsheet size={22} className="text-emerald-600 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-gray-800 truncate">{file.name}</div>
                    <div className="text-xs text-gray-400">{fmtSize(file.size)}</div>
                  </div>
                  <button onClick={() => inputRef.current?.click()} disabled={busy} className="text-xs font-semibold text-[#164FA3] hover:underline disabled:opacity-40">Change</button>
                </div>
              ) : (
                <button
                  onClick={() => inputRef.current?.click()}
                  className="w-full border-2 border-dashed border-gray-200 rounded-xl p-6 text-center hover:border-[#164FA3]/40 hover:bg-blue-50/30"
                >
                  <Upload size={22} className="mx-auto text-gray-400 mb-1.5" />
                  <div className="text-sm font-semibold text-gray-700">Choose a file</div>
                  <div className="text-xs text-gray-400 mt-0.5">.xlsx, .xls or .csv</div>
                </button>
              )}

              {check?.info && !check.error && (
                <div className="bg-blue-50 border border-blue-100 text-blue-900 rounded-lg px-3 py-2.5 text-sm" data-testid="import-precheck">{check.info}</div>
              )}
              {check?.error && (
                <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg px-3 py-2.5 text-sm flex items-start gap-2" data-testid="import-precheck-error">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0" /><span>{check.error}</span>
                </div>
              )}
              {error && (
                <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg px-3 py-2.5 text-sm flex items-start gap-2">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0" /><span>{error}</span>
                </div>
              )}
            </>
          ) : (
            <>
              <div className={`${result.added > 0 ? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-gray-50 border-gray-200 text-gray-700"} border rounded-xl p-4`}>
                <div className="flex items-center gap-2 font-bold"><CheckCircle2 size={18} /> {result.added > 0 ? "Import completed successfully" : "Import completed — nothing new to add"}</div>
                <div className="grid grid-cols-2 gap-2 mt-3 text-sm">
                  <div className="text-gray-600"><span className="font-bold text-gray-900">{result.total}</span> total rows</div>
                  <div className="text-gray-600"><span className="font-bold text-emerald-700">{result.added}</span> {addedLabel}</div>
                  <div className="text-gray-600"><span className="font-bold text-gray-900">{result.duplicates}</span> duplicates skipped</div>
                  <div className="text-gray-600"><span className={`font-bold ${result.invalid ? "text-red-600" : "text-gray-900"}`}>{result.invalid}</span> {invalidLabel}</div>
                </div>
                {duplicateNote ? duplicateNote(result.raw) : (result.duplicatesInFile > 0 || result.duplicatesExisting > 0) && (
                  <div className="text-[11px] text-gray-400 mt-1.5">
                    Duplicates: {result.duplicatesExisting} already in the database, {result.duplicatesInFile} repeated in this file — existing contacts were left unchanged.
                  </div>
                )}
              </div>

              {result.invalid > 0 && result.failedRows.length > 0 && (
                <div className="border border-red-100 rounded-xl overflow-hidden">
                  <div className="bg-red-50 px-3 py-2 text-xs font-bold text-red-700 uppercase tracking-wide">Invalid rows</div>
                  <div className="max-h-48 overflow-y-auto divide-y divide-gray-100">
                    {result.failedRows.map((e, i) => (
                      <div key={i} className="px-3 py-1.5 text-xs text-gray-600 flex gap-2">
                        <span className="font-semibold text-gray-500 shrink-0">Row {e.row}</span>
                        <span className="truncate">{e.name || e.mobile || "—"} — {(e.reasons || []).join("; ")}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(result.unmatchedAssemblies?.length > 0 || result.unmatchedDistricts?.length > 0) && (
                <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Some geography names didn’t match and were left blank
                  {result.unmatchedDistricts?.length ? ` — districts: ${result.unmatchedDistricts.slice(0, 5).join(", ")}${result.unmatchedDistricts.length > 5 ? "…" : ""}` : ""}
                  {result.unmatchedAssemblies?.length ? ` — assemblies: ${result.unmatchedAssemblies.slice(0, 5).join(", ")}${result.unmatchedAssemblies.length > 5 ? "…" : ""}` : ""}.
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex justify-end gap-2 px-6 py-4 border-t border-gray-100">
          {!result ? (
            <>
              <button onClick={onClose} disabled={busy} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg disabled:opacity-50">Cancel</button>
              <button onClick={doImport} disabled={!file || busy || !!check?.error} className="px-5 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 disabled:opacity-60 text-white rounded-lg font-semibold inline-flex items-center gap-2">
                {busy && <Loader2 size={15} className="animate-spin" />}{busy ? "Importing…" : "Import"}
              </button>
            </>
          ) : (
            <button onClick={onClose} className="px-5 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 text-white rounded-lg font-semibold">Done</button>
          )}
        </div>
      </div>
    </div>
  );
}


// Review for Announce (RfA) — button for a Supervisor-2, status chip for everyone
// else. Pending/Correct disable the button (the backend refuses duplicates too);
// Incorrect allows a resubmission.
const RFA_CHIP = {
  Pending: "bg-amber-50 text-amber-700 border-amber-200",
  Correct: "bg-emerald-50 text-emerald-700 border-emerald-200",
  Incorrect: "bg-red-50 text-red-700 border-red-200",
};
export function RfaControl({ contact, canSubmit, onDone, onFail }) {
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState(null); // { loading } | { review } | { error } — read-only reason popup
  const st = contact.rfa_status || null;
  async function submit() {
    if (busy) return; // repeated clicks while the request is in flight
    setBusy(true);
    try {
      const r = await fetch("/api/rfa", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contact_id: contact.id }) });
      const d = await r.json().catch(() => ({}));
      if (r.ok) onDone?.(`${contact.person_name} submitted for Review for Announce (RfA).`);
      else onFail?.(d.message || "Could not submit for RfA.");
      if (r.status === 409) onDone?.(null);
    } catch { onFail?.("Could not submit for RfA."); }
    finally { setBusy(false); }
  }
  // Fetch the Super Admin's latest saved review fresh on every open (read-only).
  async function showReason() {
    setDetail({ loading: true });
    try {
      const r = await fetch(`/api/rfa/contact/${contact.id}`, { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      setDetail(r.ok ? { review: d.review } : { error: d.message || "Could not load the review." });
    } catch { setDetail({ error: "Could not load the review." }); }
  }
  const chip = st ? (
    <span data-testid="rfa-status" title={`RfA review: ${st}`} className={`inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded-md border whitespace-nowrap ${RFA_CHIP[st] || ""}`}>RfA · {st}</span>
  ) : null;
  if (!canSubmit) return chip ? <span className="mr-1">{chip}</span> : null;
  if (st === "Pending") {
    return <button disabled data-testid="rfa-button" title="Already submitted — RfA Pending" className="inline-flex items-center gap-1 text-xs text-gray-400 px-2 py-1 rounded-lg font-medium cursor-not-allowed">RfA Pending</button>;
  }
  if (st === "Correct") {
    return <span data-testid="rfa-verdict-correct" title="Super Admin marked this contact Correct" className="inline-flex items-center gap-1 text-xs text-emerald-700 px-2 py-1 font-medium">✅ RfA Correct</span>;
  }
  return (
    <>
      {st === "Incorrect" && (
        <button onClick={showReason} data-testid="rfa-verdict-incorrect" title="Marked Incorrect by Super Admin — click to see the reason"
          className="inline-flex items-center gap-1 text-xs text-red-600 hover:bg-red-50 px-2 py-1 rounded-lg font-medium">❌ Incorrect</button>
      )}
      <button onClick={submit} disabled={busy} data-testid="rfa-button"
        className="inline-flex items-center gap-1 text-xs text-violet-700 hover:bg-violet-50 px-2 py-1 rounded-lg font-medium disabled:opacity-50">
        {busy ? <Loader2 size={14} className="animate-spin" /> : null} {st === "Incorrect" ? "Resubmit RfA" : "RfA"}
      </button>
      {detail && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 text-left" onClick={() => setDetail(null)}>
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-5 whitespace-normal" onClick={(e) => e.stopPropagation()} data-testid="rfa-reason-modal">
            <h3 className="text-base font-bold text-gray-900">❌ Marked Incorrect</h3>
            <p className="text-sm text-gray-500 mt-0.5">{contact.person_name}</p>
            {detail.loading && <div className="py-6 text-center"><Loader2 className="animate-spin inline text-gray-400" size={18} /></div>}
            {detail.error && <p className="mt-3 text-sm text-red-600">{detail.error}</p>}
            {detail.review && (
              <div className="mt-3">
                <div className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Reason from Super Admin</div>
                <p className="text-sm text-gray-800 whitespace-pre-wrap break-words rounded-lg bg-red-50 border border-red-100 px-3 py-2" data-testid="rfa-reason-text">{detail.review.remark || "No reason was recorded."}</p>
                <p className="text-[11px] text-gray-400 mt-2">{detail.review.reviewed_by_name ? `Reviewed by ${detail.review.reviewed_by_name}` : "Reviewed"}{detail.review.reviewed_at ? ` · ${new Date(detail.review.reviewed_at).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true })}` : ""}</p>
                <p className="text-[11px] text-gray-400 mt-1">Fix the contact's details, then use “Resubmit RfA”.</p>
              </div>
            )}
            <div className="flex justify-end mt-4"><button onClick={() => setDetail(null)} className="h-9 px-4 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50">Close</button></div>
          </div>
        </div>
      )}
    </>
  );
}


// "Go to Page" — a small popover next to Prev/Next: type a page number, OK jumps straight
// there through the same onPage the other controls use, so the search, filters, sort and
// page size stay exactly as they are. Nothing is sent for an invalid entry.
function GoToPage({ page, pageCount, onPage, disabled, placement = "up" }) {
  const [open, setOpen] = useState(false);
  const [val, setVal] = useState("");
  const [err, setErr] = useState("");
  const boxRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  function validate(raw) {
    const v = String(raw ?? "").trim();
    if (!v) return { error: "Enter a page number." };
    if (!/^-?\d+$/.test(v)) return { error: "Enter a whole page number (digits only)." };
    const n = Number(v);
    if (!Number.isSafeInteger(n)) return { error: `Enter a page number between 1 and ${pageCount}.` };
    if (n < 0) return { error: "Page number cannot be negative." };
    if (n === 0) return { error: "Page numbers start at 1." };
    if (n > pageCount) return { error: `Page ${n.toLocaleString()} doesn't exist — there ${pageCount === 1 ? "is 1 page" : `are ${pageCount.toLocaleString()} pages`}.` };
    return { n };
  }
  function go() {
    const r = validate(val);
    if (r.error) { setErr(r.error); return; }
    setErr(""); setOpen(false); setVal("");
    if (r.n !== page) onPage(r.n);
  }

  return (
    <div className="relative ml-1" ref={boxRef}>
      <button type="button" onClick={() => { setOpen((o) => !o); setErr(""); setVal(""); }} disabled={disabled} data-testid="goto-page-btn"
        className="px-2.5 py-1.5 rounded-lg text-sm font-medium bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-40">Go to Page</button>
      {open && (
        <div className={`absolute right-0 ${placement === "down" ? "top-full mt-2" : "bottom-full mb-2"} z-30 w-60 rounded-xl border border-gray-200 bg-white shadow-lg p-3`} data-testid="goto-page-box" role="dialog" aria-label="Go to page">
          <label className="block text-xs font-medium text-gray-500 mb-1">Page number (1–{pageCount.toLocaleString()})</label>
          <input autoFocus value={val} inputMode="numeric" data-testid="goto-page-input" placeholder={`e.g. ${Math.min(pageCount, 25)}`}
            onChange={(e) => { setVal(e.target.value); if (err) setErr(""); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); go(); } else if (e.key === "Escape") setOpen(false); }}
            className={`w-full h-9 rounded-lg border px-2.5 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]/30 ${err ? "border-red-300" : "border-gray-200"}`} />
          {err && <p className="text-xs text-red-600 mt-1" data-testid="goto-page-error">{err}</p>}
          <div className="flex justify-end gap-2 mt-2.5">
            <button type="button" onClick={() => setOpen(false)} className="px-3 py-1.5 rounded-lg text-xs font-medium border border-gray-200 text-gray-600 hover:bg-gray-50">Cancel</button>
            <button type="button" onClick={go} data-testid="goto-page-ok" className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#164FA3] text-white hover:bg-blue-800">OK</button>
          </div>
        </div>
      )}
    </div>
  );
}


