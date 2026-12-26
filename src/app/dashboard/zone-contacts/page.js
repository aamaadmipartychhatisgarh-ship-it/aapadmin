"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { UserCheck, Loader2, Search, X, ChevronUp, ChevronDown, ChevronLeft, ChevronRight, MapPin, Camera } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import Avatar from "@/components/Avatar";
import PersonDetailModal from "@/components/PersonDetailModal";
import RfaReviewList from "@/components/RfaReviewList";
import { RfaControl } from "@/components/contacts/ContactsModule";
import { usePageGuard } from "@/components/usePageGuard";
import { isCaller } from "@/lib/permissions";
import FilterMultiSelect from "@/components/FilterMultiSelect";
import { BusBadge, BusImg } from "@/components/contacts/BusToggle";
import WingMultiSelect from "@/components/WingMultiSelect";
import { wingShortLabel } from "@/lib/wingLabel";
import { groupDesignationsForFilter, expandDesignationFilterIds } from "@/lib/designationFilterGroups";

// Caller → Contacts: every contact of the caller's CURRENT Zone, read-only.
// The list comes from the SAME /api/contacts endpoint the Contacts module uses
// (same search / filters / sort / pagination parameters); the server confines a
// caller to their Zone (lib/callerZoneScope), re-reading the Zone on every
// request — this page never decides what the caller may see.
const PAGE_SIZES = [25, 50, 100];
const COLS = [
  { key: null, label: "" },
  { key: "name", label: "Name" },
  { key: "phone", label: "Mobile" },
  { key: "designation", label: "Designation" },
  { key: null, label: "Wings" },
  { key: null, label: "Zone" },
  { key: "district", label: "District" },
  { key: "assembly", label: "Assembly" },
  { key: null, label: "Block" },
  { key: null, label: "Assignment" },
  { key: null, label: "Calling" },
  { key: null, label: "RfA" },
];

export default function ZoneContactsPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const { ready, allowed } = usePageGuard("zone_contacts", isCaller(session));

  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [zone, setZone] = useState(null); // { zone_id, zone_name }
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  // District / Assembly / Status — checkbox dropdowns like the Admin Contact List (several can be ticked).
  const [zoneF, setZoneF] = useState("");   // one of the caller's own Zones ("" = all of them); the server ANDs it onto the caller's scope
  const [districtIds, setDistrictIds] = useState([]);
  // State of the caller's Zone(s) — shown first (State → Zone → District → Assembly), fixed like the Zone itself.
  const [stateRows, setStateRows] = useState({ states: [], zones: [] });
  const [assemblyIds, setAssemblyIds] = useState([]);
  // Designation filter: the SAME list as the Contacts page — Level-wise then Rank-wise, each post once (its Wing copies /
  // spelling variants merged into one entry that covers all their ids). designationIds = the picked entries.
  const [designationIds, setDesignationIds] = useState([]);
  const [statusFs, setStatusFs] = useState([]);
  // Photo / No Photo / Address / No Address — exactly as in Admin → Contact List: none ticked = all; each pair is opposite
  // ("1" = only WITH, "0" = only WITHOUT, "" = not applied); the two pairs combine.
  const [hasPhotoF, setHasPhotoF] = useState("");
  const [hasAddressF, setHasAddressF] = useState("");
  const [hasBusF, setHasBusF] = useState("");   // "Bus" checkbox
  const [sortKey, setSortKey] = useState("");
  const [sortDir, setSortDir] = useState("asc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [districts, setDistricts] = useState([]);
  const [assemblies, setAssemblies] = useState([]);
  const [designations, setDesignations] = useState([]);
  const designationGroups = useMemo(() => groupDesignationsForFilter(designations), [designations]);
  const designationQueryIds = useMemo(() => expandDesignationFilterIds(designationIds, designationGroups), [designationIds, designationGroups]);
  const [viewing, setViewing] = useState(null);
  // Self-assign: eligible = unassigned (pool), whatever its calling status (Completed included). Selection spans the current filter/page.
  const [picked, setPicked] = useState(() => new Set());
  const [assigning, setAssigning] = useState(false);
  const [notice, setNotice] = useState(null);
  // "contacts" | "rfa" (RfA Review List of this Zone) — kept in the URL so a refresh stays on the same view.
  const [view, setViewState] = useState(() => (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("view") === "rfa" ? "rfa" : "contacts"));
  const setView = (v) => {
    setViewState(v);
    try { const u = new URL(window.location.href); if (v === "rfa") u.searchParams.set("view", "rfa"); else u.searchParams.delete("view"); window.history.replaceState(null, "", u); } catch { /* ignore */ }
  };
  // Remove Assignment: contacts assigned to THIS caller that are ticked for removal (separate from the pool selection above).
  const [pickedMine, setPickedMine] = useState(() => new Set());
  const [removing, setRemoving] = useState(false);
  // Wings (Master Data list, the same one the Contact section uses): filter by Wing, and add / remove a Wing on the selected contacts.
  const [wingList, setWingList] = useState([]);
  const wingOptions = useMemo(() => wingList.map((w) => ({ value: w.name, label: wingShortLabel(w.name, !!w.is_main) })), [wingList]);
  const wingLabelOf = (name) => wingOptions.find((o) => o.value === name)?.label || wingShortLabel(name);
  // Wing filter: the SAME multi-select + short labels (Main, SC, Youth, महिला …) as the Contacts page.
  const [wingF, setWingF] = useState(() => new Set());
  const [wingPick, setWingPick] = useState("");
  const [wingBusy, setWingBusy] = useState(false);
  const [selectingAllMine, setSelectingAllMine] = useState(false);

  useEffect(() => {
    if (status === "unauthenticated") router.push("/login");
    else if (ready && !allowed) router.push("/dashboard");
  }, [status, ready, allowed, router]);

  useEffect(() => { const t = setTimeout(() => setSearch(searchInput.trim()), 400); return () => clearTimeout(t); }, [searchInput]);
  useEffect(() => { setPicked(new Set()); setPickedMine(new Set()); }, [search, zoneF, districtIds, assemblyIds, designationIds, statusFs, wingF]);
  useEffect(() => { setPage(1); }, [search, zoneF, districtIds, assemblyIds, designationIds, statusFs, wingF, hasPhotoF, hasAddressF, hasBusF, pageSize, sortKey, sortDir]);

  const qs = useMemo(() => {
    const p = new URLSearchParams();
    if (search) p.set("search", search);
    if (zoneF) p.set("zone_id", zoneF);
    if (districtIds.length) p.set("district_id", districtIds.join(","));
    if (assemblyIds.length) p.set("assembly_ids", assemblyIds.join(","));
    if (designationQueryIds.length) p.set("designation_ids", designationQueryIds.join(","));
    if (statusFs.length) p.set("status", statusFs.join(","));
    if (wingF.size) p.set("wings", [...wingF].join(","));
    if (hasPhotoF) p.set("has_photo", hasPhotoF);
    if (hasAddressF) p.set("has_address", hasAddressF);
    if (hasBusF) p.set("has_bus", hasBusF);
    if (sortKey) { p.set("sort", sortKey); p.set("dir", sortDir); }
    p.set("page", String(page));
    p.set("page_size", String(pageSize));
    return p.toString();
  }, [search, zoneF, districtIds, assemblyIds, designationQueryIds, statusFs, wingF, hasPhotoF, hasAddressF, hasBusF, sortKey, sortDir, page, pageSize]);

  const load = useCallback(async () => {
    setLoading(true); setErr("");
    try {
      const r = await fetch(`/api/contacts?${qs}`, { cache: "no-store" });
      if (!r.ok) { const m = (await r.json().catch(() => ({}))).message; throw new Error(r.status === 401 ? (m && m !== "Unauthorized" ? m : "You do not have access to Zone Contacts.") : "Could not load contacts."); }
      const d = await r.json();
      const tot = Number(d.total ?? d.pagination?.total ?? 0);
      // After removals the current page may no longer exist (e.g. with the "Assigned" status filter): go to the last page.
      const lastPage = Math.max(1, Math.ceil(tot / pageSize));
      if (page > lastPage) { setPage(lastPage); return; }
      setRows(d.contacts || []); setTotal(tot); setZone(d.caller_zone || null);
    } catch (e) {
      setRows([]); setTotal(0); setErr(e.message || "Could not load contacts.");
    } finally { setLoading(false); }
  }, [qs, page, pageSize]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (allowed) load(); }, [allowed, load]);
  // The Zone is re-read by the server on every request; reload when the tab
  // regains focus so a Zone change by an Admin shows up without a manual refresh.
  useEffect(() => {
    if (!allowed) return undefined;
    const onFocus = () => { if (document.visibilityState === "visible") load(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [allowed, load]);

  // Filter options, limited to the caller's Zone(s) — every assigned Zone (zone_ids), else the single older zone_id.
  const zoneId = zone?.zone_id || null;
  const zoneKey = (zone?.zone_ids?.length ? zone.zone_ids : zoneId ? [zoneId] : []).join(",");
  useEffect(() => {
    if (!allowed) return;
    fetch("/api/designations").then((r) => (r.ok ? r.json() : { designations: [] })).then((d) => setDesignations(d.designations || [])).catch(() => {});
    fetch("/api/wings", { cache: "no-store" }).then((r) => (r.ok ? r.json() : { wings: [] })).then((d) => setWingList(d.wings || [])).catch(() => {});
  }, [allowed]);
  useEffect(() => {
    if (!allowed) return;
    Promise.all([
      fetch("/api/locations?type=state").then((r) => (r.ok ? r.json() : { locations: [] })),
      fetch("/api/locations?type=zone&include_legacy=1").then((r) => (r.ok ? r.json() : { locations: [] })),
    ]).then(([st, zs]) => setStateRows({ states: st.locations || [], zones: zs.locations || [] })).catch(() => {});
  }, [allowed]);
  const myStates = (() => {
    const mine = new Set(zoneKey ? zoneKey.split(",") : []);
    const ids = new Set(stateRows.zones.filter((z) => mine.has(String(z.id))).map((z) => String(z.parent_id)));
    const list = stateRows.states.filter((st) => ids.has(String(st.id)));
    return list.length ? list : (zoneKey && stateRows.states.length === 1 ? stateRows.states : []);
  })();
  useEffect(() => {
    if (!zoneKey) { setDistricts([]); return; }
    Promise.all([
      // Zone → District: only the Districts of the caller's Zones (include_legacy: a caller still on an older Zone keeps its Districts).
      Promise.all(zoneKey.split(",").map((z) => fetch(`/api/locations?type=district&zone_id=${z}&include_legacy=1`).then((r) => (r.ok ? r.json() : { locations: [] }))))
        .then((all) => ({ locations: all.flatMap((d, i) => (d.locations || []).map((l) => ({ ...l, caller_zone_id: zoneKey.split(",")[i] }))) })),
      fetch("/api/locations?type=assembly").then((r) => (r.ok ? r.json() : { locations: [] })),
    ]).then(([dist, asm]) => {
      const seen = new Set();
      const ds = (dist.locations || []).filter((d) => d.type === "district" && !seen.has(d.id) && seen.add(d.id));
      const dIds = new Set(ds.map((d) => d.id));
      setDistricts(ds);
      setAssemblies((asm.locations || []).filter((a) => dIds.has(a.parent_id)));   // every Assembly of the Zone
    }).catch(() => {});
    setZoneF(""); setDistrictIds([]); setAssemblyIds([]);
  }, [zoneKey]);
  // Each list narrows to what is ticked above it (the Zone's Districts → their Assemblies).
  const districtOptions = zoneF ? districts.filter((d) => String(d.caller_zone_id) === String(zoneF)) : districts;
  const assemblyOptions = (() => {
    const dIds = new Set((districtIds.length ? districtIds : districtOptions.map((d) => d.id)));
    return assemblies.filter((a) => dIds.has(a.parent_id));
  })();

  // An assignment is managed independently of the contact's calling status: a Completed contact can be taken from the pool
  // and removed from your assignment like any other (its Completed status and history are never changed).
  // MEMBER contacts (designation Member / none) are assigned and removed by an Admin only — read-only here. Every other
  // designation / post is this Zone's: assigned and removed by its Permanent Caller from this page.
  const isMember = (c) => Number(c.member_contact) === 1;
  const eligible = (c) => !c.assigned_to_user_id && !isMember(c);
  const eligibleRows = rows.filter(eligible);
  const pageAllPicked = eligibleRows.length > 0 && eligibleRows.every((c) => picked.has(c.id));
  const togglePick = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // BULK in batches — any number of contacts (thousands) is assigned / removed 500 at a time, one batch after another, with a
  // live progress bar; every batch is checked again by the server (Zone, designation, still free / still mine).
  const [progress, setProgress] = useState(null);   // { label, done, total }
  // Batches run one after another; the FIRST failed batch (server error or network) stops the run, and everything not yet
  // done is reported as "not processed" — never counted as a success. Each batch is all-or-nothing on the server.
  async function inBatches(label, url, ids, extra = {}) {
    const all = [...new Set([...ids].map(Number))];
    const totals = { ok: 0, skipped: 0, failed: 0, okIds: [], skippedIds: [], notProcessed: 0, error: null };
    setProgress({ label, done: 0, total: all.length });
    for (let i = 0; i < all.length; i += 500) {
      const part = all.slice(i, i + 500);
      let r = null, d = {};
      try {
        // eslint-disable-next-line no-await-in-loop
        r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contact_ids: part, ...extra }), cache: "no-store" });
        // eslint-disable-next-line no-await-in-loop
        d = await r.json().catch(() => ({}));
      } catch { r = null; }
      if (!r || !r.ok) {
        totals.failed += part.length;
        totals.notProcessed += all.length - (i + part.length);
        totals.error = (r && d.message) || "Network error — the server could not be reached.";
        break;
      }
      const okIds = d.assigned_ids || d.removed_ids || [];
      totals.ok += Number(d.assigned ?? d.removed ?? okIds.length) || 0; totals.okIds.push(...okIds.map(Number));
      totals.skipped += (d.skipped || []).length; totals.skippedIds.push(...(d.skipped || []).map((x) => Number(x.id)));
      totals.failed += (d.failed || []).length;
      setProgress({ label, done: Math.min(all.length, i + part.length), total: all.length });
    }
    setProgress(null);
    return totals;
  }
  // Clicks can arrive faster than React re-renders: a ref (not state) blocks a second run immediately.
  const busyRef = useRef(false);
  async function assignToMe() {
    if (busyRef.current || assigning || !picked.size) return;
    const dName = designationIds.length ? designationGroups.filter((d) => designationIds.includes(d.id)).map((d) => d.name).join(", ") : null;
    if (!confirm(`Assign ${picked.size.toLocaleString("en-IN")} selected contact${picked.size === 1 ? "" : "s"}${dName ? ` (${dName})` : ""} to yourself?`)) return;
    busyRef.current = true; setAssigning(true); setNotice(null);
    try {
      const t = await inBatches("Assigning to you", "/api/zone-contacts/self-assign", picked, { designation_id: designationQueryIds.length ? designationQueryIds : undefined });
      setNotice({ err: !t.ok || t.failed > 0, text: t.error && !t.ok ? t.error : `Assigned ${t.ok.toLocaleString("en-IN")} contact${t.ok === 1 ? "" : "s"} to you — they are in your Workspace now.${t.skipped ? ` ${t.skipped.toLocaleString("en-IN")} not assigned (already taken, Member contacts or not eligible).` : ""}${t.failed ? ` ${t.failed} failed — try again.` : ""}` });
      setPicked(new Set());
      await load();
    } catch { setProgress(null); setNotice({ err: true, text: "Could not assign the contacts — network error." }); }
    finally { busyRef.current = false; setAssigning(false); }
  }
  // Select EVERY unassigned contact of my Zone matching the filters (any Worker Status) — all pages, no limit (Member contacts are left out:
  // an Admin assigns those).
  const [selectingAllPool, setSelectingAllPool] = useState(false);
  async function selectAllPool() {
    if (selectingAllPool) return;
    setSelectingAllPool(true); setNotice(null);
    try {
      const base = new URLSearchParams(qs); base.delete("page"); base.delete("page_size");
      // Every UNASSIGNED contact, whatever its Worker Status (Done, Pending or any other) — the Status filter, if one is
      // chosen, is kept as it is (the "pool" status would leave Done contacts out).
      base.set("unassigned", "1"); base.set("post_only", "1");
      const r = await fetch(`/api/contacts/ids?${base}`, { cache: "no-store" });
      if (!r.ok) throw new Error();
      const ids = (await r.json()).ids || [];
      setPicked(new Set(ids));
      setNotice({ err: false, text: ids.length ? `${ids.length.toLocaleString("en-IN")} unassigned contact${ids.length === 1 ? "" : "s"} selected — click Assign to me.` : "No unassigned contacts match these filters." });
    } catch { setNotice({ err: true, text: "Could not select the contacts — please try again." }); }
    finally { setSelectingAllPool(false); }
  }
  const isMine = (c) => c.assigned_to_user_id != null && String(c.assigned_to_user_id) === String(session?.user?.id);
  const removable = (c) => isMine(c);   // anything assigned to me can be given back (only ASSIGNING Member contacts is Admin-only)
  const mineRows = rows.filter(removable);
  const togglePickMine = (id) => setPickedMine((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // Single or bulk: always the same endpoint, always after a confirmation that states how many contacts are affected.
  // Removes ONLY the given ids (the selection — on this page, several pages, or "all pages"), never anything else.
  async function removeAssignments(ids) {
    const list = [...new Set(ids.map(Number))];
    if (busyRef.current || removing || !list.length) return;
    if (!confirm(`Remove the assignment of ${list.length.toLocaleString("en-IN")} selected contact${list.length === 1 ? "" : "s"}?\n\nThey leave your Workspace and go back to the Zone pool. The contacts and their call history are not deleted or changed.`)) return;
    busyRef.current = true; setRemoving(true); setNotice(null);
    try {
      const t = await inBatches("Removing assignments", "/api/zone-contacts/remove-assignment", list);
      const n = (x) => x.toLocaleString("en-IN");
      const parts = [];
      if (t.ok) parts.push(`Removed ${n(t.ok)} assignment${t.ok === 1 ? "" : "s"} — removed from your Workspace too.`);
      if (t.skipped) parts.push(`${n(t.skipped)} not removed (no longer assigned to you).`);
      if (t.failed || t.notProcessed) parts.push(`${n(t.failed + t.notProcessed)} could not be removed: ${t.error || "server error"} They are still selected — try again.`);
      if (!parts.length) parts.push("No assignment was removed.");
      setNotice({ err: !t.ok || t.skipped > 0 || t.failed > 0 || t.notProcessed > 0, text: parts.join(" ") });
      // Only the contacts actually removed leave the selection; failed / not-processed ones stay selected for a retry.
      // Removed ones and ones the server says are not this caller's (nothing to retry) leave the selection; failed / not
      // processed ones stay selected for a retry. Selected contacts that were not part of this request are left alone.
      setPickedMine((s) => { const next = new Set(s); for (const id of [...t.okIds, ...t.skippedIds]) next.delete(id); return next; });
      await load();
    } catch { setProgress(null); setNotice({ err: true, text: "Could not remove the assignments — please try again. Your selection is kept." }); }
    finally { busyRef.current = false; setRemoving(false); }
  }
  // A contact held by a TEMPORARY Caller (always a Member contact) is Disabled here; only an Admin can change that assignment.
  const isTempHeld = (c) => c.assigned_to_user_id != null && c.assigned_caller_type === "temporary" && String(c.assigned_to_user_id) !== String(session?.user?.id);
  // Select ALL contacts assigned to me that match the current filters — every page, not just this one (at most 500, the
  // Remove Assignment limit). Read from the same list endpoint with the same filters, narrowed to my own assignment.
  async function selectAllMine() {
    if (selectingAllMine) return;
    setSelectingAllMine(true); setNotice(null);
    try {
      // Every contact assigned to me that matches the filters — all pages, no limit.
      const base = new URLSearchParams(qs); base.delete("page"); base.delete("page_size");
      base.set("assigned_to", String(session?.user?.id || ""));   // every contact assigned to me — Member and outside-Zone ones too
      const r = await fetch(`/api/contacts/ids?${base}`, { cache: "no-store" });
      if (!r.ok) throw new Error();
      const ids = (await r.json()).ids || [];
      setPickedMine(new Set(ids));
      setNotice({ err: false, text: ids.length ? `${ids.length.toLocaleString("en-IN")} contact${ids.length === 1 ? "" : "s"} assigned to you selected — click Remove Assignment.` : "No contacts assigned to you match these filters." });
    } catch { setNotice({ err: true, text: "Could not select your contacts — please try again." }); }
    finally { setSelectingAllMine(false); }
  }
  // Add / remove the chosen Wing on every selected contact (pool + mine).
  async function changeWing(action) {
    const ids = [...new Set([...picked, ...pickedMine])];
    if (wingBusy || !ids.length || !wingPick) return;
    if (!confirm(`${action === "add" ? "Add" : "Remove"} ${ids.length} selected contact${ids.length === 1 ? "" : "s"} ${action === "add" ? "to" : "from"} ${wingPick}?`)) return;
    setWingBusy(true); setNotice(null);
    try {
      const r = await fetch("/api/zone-contacts/wings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contact_ids: ids, wing: wingPick, action }) });
      const d = await r.json().catch(() => ({}));
      setNotice({ err: !r.ok || !(d.changed_ids || []).length || (d.skipped || []).length > 0, text: d.message || (r.ok ? "Done." : "Could not update the Wings.") });
      await load();
    } catch { setNotice({ err: true, text: "Could not update the Wings — network error." }); }
    finally { setWingBusy(false); }
  }
  const selectedCount = new Set([...picked, ...pickedMine]).size;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const anyFilter = !!(search || zoneF || districtIds.length || assemblyIds.length || designationIds.length || statusFs.length || wingF.size || hasPhotoF || hasAddressF || hasBusF);
  const clear = () => { setSearchInput(""); setSearch(""); setZoneF(""); setDistrictIds([]); setAssemblyIds([]); setDesignationIds([]); setStatusFs([]); setWingF(new Set()); setHasPhotoF(""); setHasAddressF(""); setHasBusF(""); };
  const sortBy = (k) => { if (!k) return; if (sortKey === k) setSortDir(sortDir === "asc" ? "desc" : "asc"); else { setSortKey(k); setSortDir("asc"); } };
  const sel = "h-10 rounded-lg border border-gray-200 text-sm px-2 bg-white";

  if (!ready || !allowed) return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>;

  return (
    <div className="space-y-5 animate-in fade-in duration-500">
      <PageHeader icon={UserCheck} title="Contacts" description="All contacts in your assigned Zone."
        breadcrumb={[{ label: "Dashboard", href: "/dashboard" }, { label: "Contacts" }]} />

      <div className="flex gap-1" role="tablist">
        {[["contacts", "Zone Contacts"], ["rfa", "RfA Review List"]].map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)} data-testid={`zc-view-${k}`}
            className={`px-3 py-1.5 rounded-lg text-sm font-semibold border ${view === k ? "bg-[#164FA3] text-white border-[#164FA3]" : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"}`}>{l}</button>
        ))}
      </div>
      {/* RfA Review List — the same list and actions as the Super Admin's, limited (server-side) to this caller's Zone. */}
      {view === "rfa" && <RfaReviewList zoneMode />}
      <div className={view === "rfa" ? "hidden" : "contents"}>

      <div className="flex flex-wrap items-center gap-3">
        <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#164FA3] bg-blue-50 border border-blue-100 rounded-lg px-3 py-1.5" data-testid="zc-zone">
          <MapPin size={14} /> {zone?.zones?.length > 1 ? `Zones: ${zone.zones.map((z) => z.name).filter(Boolean).join(", ")}` : zone?.zone_name ? `Zone: ${zone.zone_name}` : "No Zone assigned"}
        </span>
        <span className="text-sm text-gray-500" data-testid="zc-total">{loading ? "…" : `${Number(total).toLocaleString("en-IN")} contact${total === 1 ? "" : "s"}`}</span>
        {/* Go to Page — at the top with the page controls (moved up from the pager under the table). */}
        {totalPages > 1 && <span className="ml-auto"><ZoneGoToPage pageCount={totalPages} onPage={setPage} disabled={loading} placement="down" /></span>}
      </div>

      {!loading && !zone?.zone_id && !err && (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-xl px-4 py-3 text-sm">You have no Zone assigned yet. Ask an Admin to assign your Zone to see its contacts.</div>
      )}

      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-8 gap-3">
          <label className="relative lg:col-span-2">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Search name or mobile…" aria-label="Search"
              className="w-full h-10 pl-9 pr-3 rounded-lg border border-gray-200 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]" />
          </label>
          {/* State (fixed) → Zone (the caller's own) → District → Assembly. */}
          <select disabled value={myStates[0]?.id || ""} aria-label="State" data-testid="zc-state"
            className="h-10 w-full px-3 rounded-lg border border-gray-200 text-sm bg-gray-50 text-gray-600">
            {myStates.length ? myStates.map((st) => <option key={st.id} value={st.id}>{st.name}</option>) : <option value="">State —</option>}
          </select>
          <select value={zoneF} onChange={(e) => { setZoneF(e.target.value); setDistrictIds([]); setAssemblyIds([]); }} className={sel} aria-label="Zone" data-testid="zc-zone-filter">
            <option value="">All Zones</option>
            {(zone?.zones?.length ? zone.zones : zoneId ? [{ id: zoneId, name: zone?.zone_name }] : []).map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </select>
          <div className="[&>button]:h-10 [&>button]:w-full [&>button]:justify-between" data-testid="zc-district">
            <FilterMultiSelect label="Districts" items={districtOptions.map((l) => ({ id: l.id, name: l.name }))} selected={districtIds} searchable
              onChange={(v) => { setDistrictIds(v); setAssemblyIds([]); }} />
          </div>
          <div className="[&>button]:h-10 [&>button]:w-full [&>button]:justify-between" data-testid="zc-assembly">
            <FilterMultiSelect label="Assemblies" items={assemblyOptions.map((l) => ({ id: l.id, name: l.name }))} selected={assemblyIds} onChange={setAssemblyIds} searchable />
          </div>
          <div className="[&>button]:h-10 [&>button]:w-full [&>button]:justify-between" data-testid="zc-designation">
            <FilterMultiSelect label="designations" items={designationGroups} selected={designationIds} onChange={setDesignationIds} searchable />
          </div>
          <div data-testid="zc-wing-filter">
            <WingMultiSelect options={wingOptions} value={wingF} onChange={setWingF} placeholder="All wings" className="w-full" />
          </div>
          <div className="[&>button]:h-10 [&>button]:w-full [&>button]:justify-between" data-testid="zc-status">
            <FilterMultiSelect label="statuses" selected={statusFs} onChange={setStatusFs}
              items={[{ id: "pending", name: "Pending" }, { id: "done", name: "Done" }, { id: "assigned", name: "Assigned to a caller" }, { id: "unassigned", name: "Unassigned (any status)" }]} />
          </div>
        </div>
        {/* Photo / No Photo / Address / No Address — same as Admin → Contact List. */}
        <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="zc-media-filters">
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
        </div>
        {anyFilter && <button type="button" onClick={clear} className="mt-3 inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-800"><X size={14} /> Clear filters</button>}
      </div>

      {err && <div className="rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm px-4 py-3">{err}</div>}
      {notice && <div className={`rounded-lg border text-sm px-4 py-3 ${notice.err ? "bg-amber-50 border-amber-200 text-amber-800" : "bg-emerald-50 border-emerald-200 text-emerald-800"}`} data-testid="zc-notice">{notice.text}</div>}
      {progress && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-[#164FA3]" data-testid="zc-progress" role="status">
          <div className="flex items-center justify-between gap-3 mb-1.5"><span className="font-semibold inline-flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> {progress.label}…</span>
            <span className="tabular-nums">{progress.done.toLocaleString("en-IN")} / {progress.total.toLocaleString("en-IN")}</span></div>
          <div className="h-2 rounded-full bg-blue-100 overflow-hidden"><div className="h-full bg-[#164FA3] transition-all" style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} /></div>
        </div>
      )}
      {zone?.zone_id && (
        <div className="flex flex-wrap items-center gap-3" data-testid="zc-assign-bar">
          <button type="button" onClick={assignToMe} disabled={!picked.size || assigning} data-testid="zc-assign-me"
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg bg-[#164FA3] text-white hover:bg-blue-800 disabled:opacity-40 disabled:cursor-not-allowed">
            {assigning ? <Loader2 size={15} className="animate-spin" /> : <UserCheck size={15} />} Assign to me{picked.size ? ` (${picked.size})` : ""}
          </button>
          <button type="button" onClick={selectAllPool} disabled={selectingAllPool} className="text-xs font-semibold text-[#164FA3] hover:underline disabled:opacity-50" data-testid="zc-pool-all-pages">
            {selectingAllPool ? "Selecting…" : "Select all unassigned (all pages)"}
          </button>
          <span className="text-xs text-gray-500">Tick unassigned contacts of your Zone (filter by Designation first if you like) and assign them to yourself. Member contacts are assigned by an Admin.</span>
          {picked.size > 0 && <button type="button" onClick={() => setPicked(new Set())} className="text-xs text-gray-500 hover:underline" data-testid="zc-pick-clear">Clear selection</button>}
          <span className="hidden sm:inline text-gray-300">|</span>
          <button type="button" onClick={() => removeAssignments([...pickedMine])} disabled={!pickedMine.size || removing} data-testid="zc-remove-bulk"
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg border border-red-200 text-red-700 bg-white hover:bg-red-50 disabled:opacity-40 disabled:cursor-not-allowed">
            {removing ? <Loader2 size={15} className="animate-spin" /> : null} Remove Assignment{pickedMine.size ? ` (${pickedMine.size})` : ""}
          </button>
          {mineRows.length > 0 && <button type="button" onClick={() => setPickedMine((s) => { const all = mineRows.every((c) => s.has(c.id)); const n = new Set(s); for (const c of mineRows) { if (all) n.delete(c.id); else n.add(c.id); } return n; })} className="text-xs text-gray-500 hover:underline" data-testid="zc-mine-all">{mineRows.every((c) => pickedMine.has(c.id)) ? `Unselect my ${mineRows.length} on this page` : `Select my ${mineRows.length} assigned on this page`}</button>}
          <button type="button" onClick={selectAllMine} disabled={selectingAllMine} className="text-xs font-semibold text-[#164FA3] hover:underline disabled:opacity-50" data-testid="zc-mine-all-pages">
            {selectingAllMine ? "Selecting…" : "Select all assigned to me (all pages)"}
          </button>
          {pickedMine.size > 0 && <button type="button" onClick={() => setPickedMine(new Set())} className="text-xs text-gray-500 hover:underline" data-testid="zc-mine-clear">Clear</button>}
          {selectedCount > 0 && (
            <button type="button" onClick={() => { setPicked(new Set()); setPickedMine(new Set()); }} data-testid="zc-deselect-all"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-gray-300 text-gray-700 bg-white hover:bg-gray-50">
              Deselect All ({selectedCount})
            </button>
          )}
        </div>
      )}
      {zone?.zone_id && (
        <div className="flex flex-wrap items-center gap-2" data-testid="zc-wing-bar">
          <span className="text-sm font-semibold text-gray-700">Wings:</span>
          <select aria-label="Wing to add or remove" data-testid="zc-wing-pick" className="h-9 rounded-lg border border-gray-200 text-sm px-2 bg-white" value={wingPick} onChange={(e) => setWingPick(e.target.value)}>
            <option value="">Choose a Wing…</option>
            {wingOptions.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
          </select>
          <button type="button" onClick={() => changeWing("add")} disabled={!wingPick || !selectedCount || wingBusy} data-testid="zc-wing-add"
            className="px-3 py-1.5 text-sm font-semibold rounded-lg bg-[#164FA3] text-white hover:bg-blue-800 disabled:opacity-40 disabled:cursor-not-allowed">
            {wingBusy ? <Loader2 size={14} className="inline animate-spin" /> : null} Add to Wing{selectedCount ? ` (${selectedCount})` : ""}
          </button>
          <button type="button" onClick={() => changeWing("remove")} disabled={!wingPick || !selectedCount || wingBusy} data-testid="zc-wing-remove"
            className="px-3 py-1.5 text-sm font-semibold rounded-lg border border-gray-300 text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed">
            Remove from Wing
          </button>
          <span className="text-xs text-gray-500">Tick contacts (in the pool or assigned to you), choose a Wing, then add them to it or remove them from it.</span>
        </div>
      )}

      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[1000px]" data-testid="zc-table">
            <thead>
              <tr className="bg-gray-50 text-left text-gray-500 text-xs uppercase tracking-wide">
                {COLS.map((c) => c.label === "" ? (
                  <th key="pick" className="px-3 py-3 w-8"><input type="checkbox" checked={pageAllPicked} disabled={!eligibleRows.length} onChange={() => setPicked((s) => { const n = new Set(s); for (const x of eligibleRows) { if (pageAllPicked) n.delete(x.id); else n.add(x.id); } return n; })} aria-label="Select all eligible contacts on this page" data-testid="zc-pick-page" /></th>
                ) : (
                  <th key={c.label} className={`px-3 py-3 font-semibold ${c.key ? "cursor-pointer select-none hover:text-gray-800" : ""}`} onClick={() => sortBy(c.key)}>
                    <span className="inline-flex items-center gap-1">{c.label}
                      {c.key && sortKey === c.key && (sortDir === "asc" ? <ChevronUp size={13} /> : <ChevronDown size={13} />)}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                <tr><td colSpan={COLS.length} className="py-12 text-center text-gray-400"><Loader2 className="inline animate-spin text-[#164FA3]" /></td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={COLS.length} className="py-12 text-center text-gray-400">{anyFilter ? "No contacts match these filters." : "No contacts in your Zone."}</td></tr>
              ) : rows.map((c) => (
                <tr key={c.id} className={`cursor-pointer ${isTempHeld(c) ? "bg-gray-50 text-gray-400 opacity-60 hover:opacity-80" : "hover:bg-gray-50"}`} data-testid="zc-row" data-id={c.id}
                  data-disabled={isTempHeld(c) ? "1" : "0"} title={isTempHeld(c) ? "Disabled — assigned to a Temporary Caller" : undefined} onClick={() => setViewing(c)}>
                  <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                    {eligible(c) ? <input type="checkbox" checked={picked.has(c.id)} onChange={() => togglePick(c.id)} aria-label={`Select ${c.person_name}`} data-testid="zc-pick-row" />
                      : removable(c) ? <input type="checkbox" checked={pickedMine.has(c.id)} onChange={() => togglePickMine(c.id)} aria-label={`Select ${c.person_name} to remove from your assignment`} data-testid="zc-pick-mine" /> : null}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className="inline-flex items-center gap-2">
                      <Avatar name={c.person_name} src={c.photo_url} size={28} className="bg-[#164FA3]/10 border border-gray-200" textClassName="text-[#164FA3] text-[10px]" />
                      <span className="font-medium text-gray-900">{c.person_name}</span>
                      <BusBadge contact={c} />
                      {(c.source === "unfiltered_calls" || c.source_unfiltered_contact_id) && (
                        <span data-testid="from-unfiltered-calls" title="Added from Unfiltered Calls" className="ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-teal-50 text-teal-700 border border-teal-200 whitespace-nowrap">Unfiltered Calls</span>
                      )}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-xs text-gray-700">{c.phone_number}</td>
                  <td className="px-3 py-2.5 text-gray-700">{c.designation_name || "—"}</td>
                  <td className="px-3 py-2.5 text-gray-600" data-testid="zc-wings">{c.wings ? String(c.wings).split(",").map((w) => wingLabelOf(w.trim())).join(", ") : "—"}</td>
                  <td className="px-3 py-2.5 text-gray-600">{c.zone_name || "—"}</td>
                  <td className="px-3 py-2.5 text-gray-600">{c.district_name || "—"}</td>
                  <td className="px-3 py-2.5 text-gray-600">{c.assembly_name || "—"}</td>
                  <td className="px-3 py-2.5 text-gray-600">{c.ward_name || "—"}</td>
                  <td className="px-3 py-2.5" data-testid="zc-assign-status">
                    {/* Who holds the contact — shown for every contact, Completed included (completion is in the Calling column). */}
                    {isMember(c) ? <span className="inline-flex items-center gap-1.5 flex-wrap" data-testid="zc-member">
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-violet-50 text-violet-700" title="Member contacts are assigned by an Admin; you can give back one assigned to you">Member · Admin assigns</span>
                          {c.assigned_to_user_id && <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${isMine(c) ? "bg-blue-50 text-[#164FA3]" : isTempHeld(c) ? "bg-gray-200 text-gray-600" : "bg-amber-50 text-amber-700"}`}>
                            {isMine(c) ? "Assigned to you" : `${isTempHeld(c) ? "Temporary Caller" : "Assigned"} · ${c.assigned_to_username || "another user"}`}</span>}
                          {isMine(c) && <button type="button" onClick={(e) => { e.stopPropagation(); removeAssignments([c.id]); }} disabled={removing} data-testid="zc-remove-one"
                            className="text-[11px] font-semibold px-2 py-0.5 rounded-md border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-40">Remove Assignment</button>}</span>
                      : !c.assigned_to_user_id ? <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">Available in Pool</span>
                      : String(c.assigned_to_user_id) === String(session?.user?.id) ? <span className="inline-flex items-center gap-2"><span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-blue-50 text-[#164FA3]">Assigned to you</span>
                          <button type="button" onClick={(e) => { e.stopPropagation(); removeAssignments([c.id]); }} disabled={removing} data-testid="zc-remove-one"
                            className="text-[11px] font-semibold px-2 py-0.5 rounded-md border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-40">Remove Assignment</button></span>
                      : <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700" title="Only a Supervisor / Admin can reassign">Assigned · {c.assigned_to_username || "another user"}</span>}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${c.is_completed ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>{c.is_completed ? "Done" : "Pending"}</span>
                  </td>
                  {/* Review for Announce: submit this worker to the Admin / Super Admin (same workflow as Supervisor-2). */}
                  <td className="px-3 py-2.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()} data-testid="zc-rfa">
                    <RfaControl contact={c} canSubmit onDone={(m) => { if (m) setNotice({ err: false, text: m }); load(); }} onFail={(m) => setNotice({ err: true, text: m })} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-gray-100 text-sm text-gray-600">
          <label className="inline-flex items-center gap-2">Rows
            <select aria-label="Page size" value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))} className="h-8 rounded-md border border-gray-200 px-1.5 bg-white">
              {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <span data-testid="zc-page">Page {Math.min(page, totalPages)} of {totalPages}</span>
          <span className="inline-flex gap-2">
            <button type="button" aria-label="Previous page" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))} className="h-8 px-2 rounded-md border border-gray-200 disabled:opacity-40"><ChevronLeft size={15} /></button>
            <button type="button" aria-label="Next page" disabled={page >= totalPages || loading} onClick={() => setPage((p) => p + 1)} className="h-8 px-2 rounded-md border border-gray-200 disabled:opacity-40"><ChevronRight size={15} /></button>
          </span>
        </div>
      </div>

      {/* Callers may add / replace a contact's photo here ("+" on the photo); removing a photo stays with Admin / Supervisor. */}
      {/* …and Edit the contact's details (name, phone, address, designation…); assignment / status stay with Admin. */}
      </div>
      {viewing && <PersonDetailModal type="contact" data={viewing} onClose={() => setViewing(null)} canEdit canEditGeo canEditPhoto canRemovePhoto={false} canAssign={false}
        contactUrl={(id) => `/api/contacts/${id}`} designations={designations}
        onSaved={(u) => { setRows((rs) => rs.map((r) => (r.id === u.id ? { ...r, ...u } : r))); load(); }} />}
    </div>
  );
}


// "Go to Page" for the Zone Contacts pager. Self-contained (it shares nothing with the
// Contact Page's pagination): enter a page number, OK jumps there through this page's own
// setPage, so the search, filters, sort and page size in `qs` are untouched. Invalid
// entries (empty, non-numeric, decimal, negative, zero, out of range) show a message and
// never navigate.
function ZoneGoToPage({ pageCount, onPage, disabled, placement = "up" }) {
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

  function check(raw) {
    const v = String(raw ?? "").trim();
    if (!v) return { error: "Enter a page number." };
    if (!/^-?\d+$/.test(v)) return { error: "Enter a whole page number (digits only)." };
    const n = Number(v);
    if (!Number.isSafeInteger(n)) return { error: `Enter a page number between 1 and ${pageCount}.` };
    if (n < 0) return { error: "Page number cannot be negative." };
    if (n === 0) return { error: "Page numbers start at 1." };
    if (n > pageCount) return { error: `Page ${n.toLocaleString()} doesn't exist — there are ${pageCount.toLocaleString()} pages.` };
    return { n };
  }
  function go() {
    const r = check(val);
    if (r.error) { setErr(r.error); return; }
    setErr(""); setOpen(false); setVal("");
    onPage(r.n);
  }

  return (
    <span className="relative" ref={boxRef}>
      <button type="button" onClick={() => { setOpen((o) => !o); setErr(""); setVal(""); }} disabled={disabled} data-testid="zc-goto-btn"
        className="h-8 px-2.5 rounded-md border border-gray-200 text-xs font-medium disabled:opacity-40">Go to Page</button>
      {open && (
        <div className={`absolute right-0 ${placement === "down" ? "top-full mt-2" : "bottom-full mb-2"} z-30 w-60 rounded-xl border border-gray-200 bg-white shadow-lg p-3 text-left`} data-testid="zc-goto-box" role="dialog" aria-label="Go to page">
          <label className="block text-xs font-medium text-gray-500 mb-1">Page number (1–{pageCount.toLocaleString()})</label>
          <input autoFocus value={val} inputMode="numeric" data-testid="zc-goto-input" placeholder={`e.g. ${Math.min(pageCount, 25)}`}
            onChange={(e) => { setVal(e.target.value); if (err) setErr(""); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); go(); } else if (e.key === "Escape") setOpen(false); }}
            className={`w-full h-9 rounded-lg border px-2.5 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]/30 ${err ? "border-red-300" : "border-gray-200"}`} />
          {err && <p className="text-xs text-red-600 mt-1" data-testid="zc-goto-error">{err}</p>}
          <div className="flex justify-end gap-2 mt-2.5">
            <button type="button" onClick={() => setOpen(false)} className="px-3 py-1.5 rounded-lg text-xs font-medium border border-gray-200 text-gray-600 hover:bg-gray-50">Cancel</button>
            <button type="button" onClick={go} data-testid="zc-goto-ok" className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#164FA3] text-white hover:bg-blue-800">OK</button>
          </div>
        </div>
      )}
    </span>
  );
}
