"use client";

import WorkerProfileFields, { workerProfileFrom, workerProfileChanges, workerAgeError } from "@/components/contacts/WorkerProfileFields";
import BlockSelect from "@/components/BlockSelect";
import { useCallback, useEffect, useState, useRef } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Phone, MapPin, ChevronRight, Play, Square, X, ListChecks, Users, Loader2, CheckCircle2, History, Pencil, Calendar, Clock, Star, MessageSquare, Search, Plus, UserRound, Flag, Check, Activity } from "lucide-react";
import { isAdmin, isOversight, normalizeRole, ROLES, isPressMedia, isSocialMedia } from "@/lib/permissions";
import { getDashboardViewAs, getViewAsUser } from "@/lib/dashboardView";
import Avatar from "@/components/Avatar";
import CallActionIcons, { WRONG_NUMBER_REASONS } from "@/components/CallActionIcons";
import ProfilePhoto from "@/components/ProfilePhoto";
import SubtaskChecklist from "@/components/SubtaskChecklist";
import { AddContactModal } from "@/components/contacts/ContactsModule";
import { MultiSelect } from "@/components/MultiSelect";
import FilterMultiSelect from "@/components/FilterMultiSelect";
import { groupDesignationsForFilter, expandDesignationFilterIds } from "@/lib/designationFilterGroups";
import { wingShortLabel } from "@/lib/wingLabel";
import DesignationWingRows from "@/components/contacts/DesignationWingRows";
import { MEMBER_PICKED, MEMBER_FOLLOWUP_STATUSES, MEMBER_ONLY_STATUSES, MEMBER_HIDDEN_STATUSES, MEMBER_WRONG_REASONS, isMemberName, memberPickedLabel } from "@/lib/memberWorkflowShared";
import { deriveRows, normalizeRows, parseDesignationPairs } from "@/lib/designationRows";
import { ACTIVE_STATUS_LABEL, ACTIVE_STATUS_OPTIONS } from "@/lib/activeStatus";
import { formatDurationHrMinSec } from "@/lib/callDuration";
import UnfilteredWorkspace from "./UnfilteredWorkspace";
import { parseContactId } from "@/lib/contactId";
import { usePageAccess } from "@/components/usePageAccess";

// Friendly labels for who assigned a contact.
const ROLE_LABELS = { super_admin: "Super Admin", supervisor: "Supervisor", caller: "Caller" };
const roleLabel = (r) => ROLE_LABELS[r] || (r ? String(r).replace(/_/g, " ") : "");
// "30 Jul 2026 • 10:45 AM" in the application timezone (Asia/Kolkata).
function fmtAssigned(v) {
  if (!v) return "";
  const d = new Date(v);
  if (isNaN(d.getTime())) return "";
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }).format(d);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true }).format(d);
  return `${date} • ${time}`;
}

// Active Status (users.active_status) is the ONE authoritative value, shared with
// the Active Workers page. It can be set here in My Workspace (an editable dropdown)
// or on the Active Workers page — both read/write the same field, so a change in one
// reflects in the other. Independent of Calling Status. The label map is the shared
// canonical source; this colour chip decorates the current value.
const ACTIVE_STATUS_CHIP = {
  VERY_ACTIVE: "bg-emerald-100 text-emerald-700",
  ACTIVE: "bg-blue-100 text-blue-700",
  AVERAGE: "bg-amber-100 text-amber-700",
  NOT_ACTIVE: "bg-gray-100 text-gray-500",
};

export default function WorkspacePage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  // Quick Dashboard Switch (src/app/dashboard/layout.js): a Super Admin
  // previewing the Caller Dashboard must NOT be bounced back to
  // /dashboard/admin by the oversight-redirect below. Computed and used
  // within ONE effect (not split across two, and not read from state that
  // hasn't committed yet) — splitting them caused a real race: on first
  // mount the redirect effect ran with the previous, stale `previewingCaller`
  // (still false) before the sibling effect's setState had committed, firing
  // the oversight redirect a render early. Read after mount only
  // (localStorage is browser-scoped, not session-scoped) and re-checked
  // against the real role so a stale value from a previous session on the
  // same browser can never bypass a non-super_admin's redirect.
  const [previewingCaller, setPreviewingCaller] = useState(false);
  const [viewAsCaller, setViewAsCaller] = useState(null);
  useEffect(() => {
    const previewing = normalizeRole(session?.user?.role) === ROLES.SUPER_ADMIN && getDashboardViewAs() === "caller";
    setPreviewingCaller(previewing);
    setViewAsCaller(previewing ? getViewAsUser() : null);
    if (status === "unauthenticated") router.push("/login");
    else if (status === "authenticated" && isOversight(session) && !previewing) {
      // The workspace is for callers only. Send oversight roles to their landing page.
      router.push(isAdmin(session) ? "/dashboard/admin" : "/dashboard/supervisor");
    } else if (status === "authenticated" && (isPressMedia(session) || isSocialMedia(session))) {
      router.push(isPressMedia(session) ? "/dashboard/media" : "/dashboard/social-management");
    }
  }, [status, session, router]);

  if (
    status === "loading" ||
    !session ||
    (isOversight(session) && !previewingCaller) ||
    isPressMedia(session) ||
    isSocialMedia(session)
  ) {
    return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>;
  }
  return <WorkspaceBody previewingCaller={previewingCaller} viewAsCaller={viewAsCaller} />;
}

function WorkspaceBody({ previewingCaller, viewAsCaller }) {
  const router = useRouter();
  const pageAccess = usePageAccess();
  // The signed-in session — needed for role checks in this body (e.g. whether a
  // caller may remove a contact photo). Without this, `isOversight(session)`
  // below referenced an undefined `session` and threw a ReferenceError at render,
  // blanking the whole caller workspace page.
  const { data: session } = useSession();
  const [queue, setQueue] = useState({ assigned: [], assigned_total: 0, scheduled: [], pool_count: 0, home_district: null, active_lock: null });
  // Queue search / hierarchical geography + designation filters. Zone is not a
  // dropdown — it's the caller's own zone (shown in Your Queue) and auto-scopes
  // the Lok Sabha list.
  // Caller filters PERSIST across refresh / remount / starting a call (stored
  // per-browser), so the selected dataset is never silently reset — they change only
  // when the caller edits a filter or clears it.
  const WS_FILTER_KEY = "aapadmin.workspace.filters.v1";
  const loadWsFilters = () => {
    if (typeof window === "undefined") return {};
    try { return JSON.parse(window.localStorage.getItem(WS_FILTER_KEY) || "{}") || {}; } catch { return {}; }
  };
  const [qSearch, setQSearch] = useState("");
  // Multi-select filters — each holds an array of selected ids ([] = All). They start
  // empty (so SSR and the first client render match — no hydration mismatch) and are
  // hydrated from localStorage in a mount effect below.
  const [qLokSabha, setQLokSabha] = useState([]);
  const [qDistrict, setQDistrict] = useState([]);
  const [qAssembly, setQAssembly] = useState([]);
  const [qDesignation, setQDesignation] = useState([]);
  // Wing filter (multi-select, [] = All). Narrows the queue to contacts whose
  // designation belongs to one of the selected wings — the wing list itself comes
  // from Master Data (/api/wings), the single source of truth.
  const [qWing, setQWing] = useState([]);
  // Call History filter (single-select): "" | blank | picked | not_picked | busy.
  // Filters the assigned list by the contact's COMPLETE past-call history.
  const [qCallHistory, setQCallHistory] = useState("");
  const filtersHydrated = useRef(false);
  // Quick section filter for the assigned list: "all" | "fresh" | "followup".
  // Ordering itself stays server-side; this only chooses which section(s) show.
  const [queueTab, setQueueTab] = useState("all");
  const [showAddContact, setShowAddContact] = useState(false); // caller "Add Contact" modal (added straight to the Contact List)
  const [submissionsKey, setSubmissionsKey] = useState(0); // bump to refresh "Contacts I added"
  const didMountQueue = useRef(false);
  const [active, setActive] = useState(null); // { ...contact, started_at }
  // The id of the contact currently on screen, readable from async callbacks: a response for any OTHER contact (a slow request for the
  // contact that was open before) must never be written into the contact that is open now.
  const activeIdRef = useRef(null);
  activeIdRef.current = active?.id ?? null;
  const [claiming, setClaiming] = useState(false); // a claim request is in flight: the list can't start a second one
  // Regular Calls ↔ Unfiltered Calls. Kept in the URL (?calls=unfiltered) so a
  // refresh / shared link reopens the same list. The two lists never mix: the
  // Unfiltered view has its own data, APIs and call records.
  const [callType, setCallType] = useState("regular");
  const [unfCounts, setUnfCounts] = useState(null); // null = not available to this user
  const [unfBusy, setUnfBusy] = useState(false); // an Unfiltered Call is in progress
  useEffect(() => {
    try { if (new URLSearchParams(window.location.search).get("calls") === "unfiltered") setCallType("unfiltered"); } catch {}
    fetch("/api/unfiltered-calls?view=pending", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).then((d) => { if (d?.counts) setUnfCounts(d.counts); }).catch(() => {});
  }, []);
  const switchCallType = useCallback((t) => {
    setCallType(t);
    try {
      const u = new URL(window.location.href);
      if (t === "unfiltered") u.searchParams.set("calls", "unfiltered"); else u.searchParams.delete("calls");
      window.history.replaceState(null, "", u.toString());
    } catch {}
  }, []);
  const [activeStatus, setActiveStatus] = useState(null); // users.active_status (this caller's) — editable here
  const [savingActiveStatus, setSavingActiveStatus] = useState(false);
  // Worker Status of the contact currently on the call (contacts.active_status —
  // stored against the WORKER, read back from the DB; null = not rated yet).
  const [workerStatus, setWorkerStatus] = useState(null);
  const [savingWorkerStatus, setSavingWorkerStatus] = useState(false);
  const [statuses, setStatuses] = useState([]);
  const [zones, setZones] = useState([]);
  const [lokSabhas, setLokSabhas] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [assemblies, setAssemblies] = useState([]);
  const [designations, setDesignations] = useState([]);
  const [wingOptions, setWingOptions] = useState([]);
  // Edit Details: the SAME combined Wing + Designation rows as Add / Edit Contact (/api/wings master + designation_rows).
  const [wingMaster, setWingMaster] = useState(null);
  const [dwRows, setDwRows] = useState(null);
  const [dwPrev, setDwPrev] = useState(null);
  // Member workflow: only a contact whose Designation is Member gets the Member status / Phone Picked / follow-up options.
  const activeDesigIds = String(active?.designation_ids || active?.designation_id || "").split(",").map((x) => x.trim()).filter(Boolean);
  // Derived from the contact's designation set once the designation list is loaded (so it follows a designation edit); until then the
  // server's own verdict (is_member, from the same rule POST /api/calls validates with) is used - never a silent "not a Member".
  const isMember = !!active && (designations.length
    ? activeDesigIds.some((id) => isMemberName(designations.find((d) => String(d.id) === id)?.name))
    : active.is_member === true);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  // Bumped after each logged call so "Your Progress" refetches its outcome counts.
  const [progressKey, setProgressKey] = useState(0);

  const [form, setForm] = useState(initialForm());
  const [elapsed, setElapsed] = useState(0);
  const timerRef = useRef(null);

  // History of previous attempts for the active contact
  const [history, setHistory] = useState([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Quick complaint logging while on a call
  const [showComplaint, setShowComplaint] = useState(false);

  // Report wrong number / switched off — step 1 of the number-correction
  // workflow ("Caller marks number"). Separate from Log Outcome: that
  // records what happened on THIS call, this asks someone to fix the data.
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState("wrong_number");
  const [reportNote, setReportNote] = useState("");
  const [reportSaving, setReportSaving] = useState(false);
  const [reportDone, setReportDone] = useState(false);
  const [reportErr, setReportErr] = useState("");

  async function submitReport() {
    setReportSaving(true); setReportErr("");
    try {
      const r = await fetch(`/api/contacts/${active.id}/report-issue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reportReason, note: reportNote || undefined }),
      });
      if (!r.ok) throw new Error((await r.json()).message || "Failed to report");
      setReportDone(true);
      setTimeout(() => { setReportOpen(false); setReportDone(false); setReportNote(""); }, 1200);
    } catch (e) {
      setReportErr(e.message);
    } finally {
      setReportSaving(false);
    }
  }

  // Tasks pinned to the active contact
  const [contactTasks, setContactTasks] = useState([]);
  // Ids of the tasks the "Today's Tasks" panel is already showing - the same task is never listed again under the contact.
  const [todayTaskIds, setTodayTaskIds] = useState([]);

  // Inline contact edit state. Callers can edit every detail of the contact
  // (like an admin) except its queue assignment — and they can't delete it.
  const [editing, setEditing] = useState(false);
  const [edit, setEdit] = useState(initialEdit());
  const [editSaving, setEditSaving] = useState(false);
  // Cascading location options for the edit form (zone → lok sabha; district →
  // assembly). Block/Ward is a free-text field, not a cascade.
  const [editLokSabhas, setEditLokSabhas] = useState([]);
  const [editAssemblies, setEditAssemblies] = useState([]);
  // Block dropdown: ONLY the Blocks of the selected Assembly (Master Data → Assembly-wise Blocks). null = loading.
  const [editBlocks, setEditBlocks] = useState([]);

  useEffect(() => {
    // Apply this caller's standing assignment rules (reclaim stale + top up to
    // the daily quota), then load the freshly-filled queue. Failures are
    // non-fatal — the queue still loads.
    fetch("/api/workspace/topup", { method: "POST" }).catch(() => {}).finally(() => loadQueue());
    fetch("/api/statuses").then((r) => r.json()).then((d) => setStatuses(d.statuses || []));
    fetch("/api/workspace/active-status").then((r) => r.json()).then((d) => setActiveStatus(d.active_status || null)).catch(() => {});
    fetch("/api/locations?type=zone").then((r) => r.json()).then((d) => setZones(d.locations || []));
    fetch("/api/locations?type=lok_sabha").then((r) => r.json()).then((d) => setLokSabhas(d.locations || []));
    fetch("/api/locations?type=district").then((r) => r.json()).then((d) => setDistricts(d.locations || []));
    fetch("/api/locations?type=assembly").then((r) => r.json()).then((d) => setAssemblies(d.locations || []));
    // /api/designations already returns rows in the Designation Master order
    // (sort_order); use it as-is — never re-sort by name/keyword on the client.
    fetch("/api/designations").then((r) => r.json()).then((d) => setDesignations(d.designations || []));
    fetch("/api/wings").then((r) => (r.ok ? r.json() : { wings: [] })).then((d) => setWingMaster(d.wings || [])).catch(() => setWingMaster([]));
    // Wing list comes from Master Data (/api/wings) — single source of truth.
    fetch("/api/wings").then((r) => (r.ok ? r.json() : { wings: [] })).then((d) => setWingOptions((d.wings || []).map((w) => ({ id: w.name, name: wingShortLabel(w.name) })))).catch(() => {});
  }, []);

  // When a call is opened (Log Outcome becomes visible for a contact), pull the
  // latest Active Status from the backend so it reflects whatever the Active
  // Worker page last saved — one authoritative value, always current.
  useEffect(() => {
    if (!active?.id) return;
    fetch("/api/workspace/active-status").then((r) => r.json()).then((d) => setActiveStatus(d.active_status || null)).catch(() => {});
  }, [active?.id]);

  // Deep-link support: arriving from My Calls' "Edit in Workspace" carries a
  // ?contact_id=, so the console opens straight onto that exact contact. Fires
  // once. Browser Back returns to the My Calls list.
  const didAutoOpen = useRef(false);
  // When a contact is opened for edit-only (not a live call), the active-change
  // effect below reads this to land straight on the edit form instead of the
  // default call view.
  const wantEditOnOpen = useRef(false);
  useEffect(() => {
    if (didAutoOpen.current) return;
    const raw = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("contact_id") : null;
    if (raw == null) return;
    didAutoOpen.current = true;
    // A malformed / empty id in the link is refused with a message - it must NOT open some other (e.g. the next) contact.
    const cid = parseContactId(raw);
    if (cid == null) { setError("This contact link is not valid, so no contact was opened."); return; }
    openContactForEdit(cid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Lok Sabha is the COMPLETE master list, independent of the chosen Zone — a
  // user's zone must not hide any Lok Sabha. Loaded once; District still cascades
  // from the district list, so this only widens the Lok Sabha choices.
  useEffect(() => {
    fetch("/api/locations?type=lok_sabha").then((r) => r.json()).then((d) => setEditLokSabhas((d.locations || []).filter((l) => l.type === "lok_sabha")));
  }, []);
  // Assembly options follow the chosen district.
  useEffect(() => {
    if (!edit.district_id) { setEditAssemblies([]); return; }
    fetch(`/api/locations?parent_id=${edit.district_id}`).then((r) => r.json()).then((d) => setEditAssemblies(d.locations || []));
  }, [edit.district_id]);
  // Block options follow the chosen Assembly (re-read whenever the Assembly changes; never another Assembly's blocks).
  useEffect(() => {
    if (!edit.assembly_id) { setEditBlocks([]); return undefined; }
    let alive = true;
    setEditBlocks(null);
    fetch(`/api/assemblies/${edit.assembly_id}/blocks`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { blocks: [] }))
      .then((d) => { if (alive) setEditBlocks((d.blocks || []).filter((b) => b.status !== "inactive")); })
      .catch(() => { if (alive) setEditBlocks([]); });
    return () => { alive = false; };
  }, [edit.assembly_id]);

  // Restore active lock if the user reloaded mid-call
  useEffect(() => {
    if (queue.active_lock && !active) {
      const lockTime = new Date(queue.active_lock.locked_at).getTime();
      startActive(queue.active_lock, lockTime);
    }
  }, [queue.active_lock]);

  useEffect(() => {
    if (active) {
      timerRef.current = setInterval(() => {
        // Clamp at the source: a resumed lock time (server timestamp) can land
        // slightly ahead of the browser clock, so guard against a negative.
        setElapsed(Math.max(0, Math.floor((Date.now() - active.started_at) / 1000)));
      }, 1000);
      return () => clearInterval(timerRef.current);
    }
  }, [active]);

  // Tasks assigned on this contact — shown so the caller can act during the call.
  async function loadContactTasks(contactId) {
    try {
      const r = await fetch(`/api/tasks?contact_id=${contactId}`);
      if (!r.ok) return;
      const d = await r.json();
      // Only if that contact is still the one on screen (a late response for the previous contact is dropped).
      if (activeIdRef.current === contactId) setContactTasks(d.tasks || []);
    } catch { /* leave the panel as it was */ }
  }
  useEffect(() => {
    setContactTasks([]); // never keep the previous contact's tasks while the new one's load
    if (!active) return;
    loadContactTasks(active.id);
  }, [active?.id]);

  // Tasks pinned to this contact that are NOT already in the Today's Tasks panel, one entry per task id.
  const contactOnlyTasks = [...new Map(contactTasks.filter((t) => !todayTaskIds.includes(t.id)).map((t) => [t.id, t])).values()];
  async function setTaskStatus(taskId, newStatus) {
    await fetch(`/api/tasks/${taskId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: newStatus }),
    });
    if (active) loadContactTasks(active.id);
  }

  // Whenever a contact becomes active, fetch its prior call history
  useEffect(() => {
    setReportOpen(false); setReportReason("wrong_number"); setReportNote(""); setReportErr("");
    setHistory([]); // never show the previous contact's call history under this one while it loads
    if (!active) { setHistoryOpen(false); return; }
    setHistoryLoading(true);
    let alive = true; // dropped when another contact opens first (or this one closes)
    fetch(`/api/contacts/${active.id}/history`)
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        setHistory(d.history || []);
        // Auto-open if there are prior attempts so the caller knows context
        setHistoryOpen((d.history || []).length > 0);
      })
      .catch(() => {})
      .finally(() => { if (alive) setHistoryLoading(false); });
    setEdit({
      person_name: active.person_name || "",
      phone_number: active.phone_number || "",
      address: active.address || "",
      designation_id: active.designation_id || "",
      zone_id: active.zone_id || "",
      lok_sabha_id: active.lok_sabha_id || "",
      district_id: active.district_id || "",
      assembly_id: active.assembly_id || "",
      ward_name: active.ward_name || "",
      ...workerProfileFrom(active),   // Age / Occupation (+ remark) / Permanent Caller Remark
    });
    // Normally a freshly-opened contact starts in the call view; an edit-only
    // deep link opens straight on the edit form.
    setEditing(wantEditOnOpen.current);
    wantEditOnOpen.current = false;
    return () => { alive = false; };
  }, [active?.id]);

  // Merge the explicit Designation filter with the Wing filter into one
  // designation_id list: wings resolve to their member designations (via the
  // Master Data mapping), unioned with any directly-picked designations. When a
  // wing is selected but no designation belongs to it, return the "0" sentinel so
  // the queue shows nothing (never fall back to "All"). "" = no designation/wing
  // filter active.
  function effectiveDesignationParam() {
    // Same as Zone Contact: each picked entry covers every designation id of its post (Wing copies / spellings merged).
    const picked = expandDesignationFilterIds(qDesignation, groupDesignationsForFilter(designations)).map(String);
    // A selected designation is the calling context: it is never widened by a Wing selection.
    if (picked.length || !qWing.length) return picked.length ? picked.join(",") : "";
    const wingSet = new Set(qWing);
    const wingIds = designations.filter((d) => (d.wings && d.wings.length ? d.wings : d.wing ? [d.wing] : []).some((w) => wingSet.has(w))).map((d) => String(d.id));
    const merged = [...new Set([...picked, ...wingIds])];
    return merged.length ? merged.join(",") : "0";
  }

  // `silent` skips the loading spinner — used by the background auto-refresh so
  // a supervisor/super-admin assignment appears (at the top, newest first)
  // without flicker or a manual reload.
  async function loadQueue({ silent = false } = {}) {
    if (!silent) setLoading(true);
    const params = new URLSearchParams();
    if (qSearch.trim()) params.set("search", qSearch.trim());
    if (qLokSabha.length) params.set("lok_sabha_id", qLokSabha.join(","));
    if (qDistrict.length) params.set("district_id", qDistrict.join(","));
    if (qAssembly.length) params.set("assembly_id", qAssembly.join(","));
    const desigParam = effectiveDesignationParam();
    if (desigParam) params.set("designation_id", desigParam);
    if (qCallHistory) params.set("call_history", qCallHistory);
    const qs = params.toString();
    const r = await fetch(`/api/workspace/queue${qs ? `?${qs}` : ""}`);
    let data = null;
    if (r.ok) { data = await r.json(); setQueue(data); }
    if (!silent) setLoading(false);
    return data;
  }

  // Auto-refresh the queue so newly (re)assigned calls surface on their own —
  // poll on an interval and whenever the tab regains focus. Uses the latest
  // filter values via a ref so the poll always fetches the current view.
  const loadQueueRef = useRef(loadQueue);
  loadQueueRef.current = loadQueue;
  useEffect(() => {
    const tick = () => loadQueueRef.current({ silent: true });
    const iv = setInterval(tick, 10000);
    const onFocus = () => tick();
    window.addEventListener("focus", onFocus);
    return () => { clearInterval(iv); window.removeEventListener("focus", onFocus); };
  }, []);

  // Re-load the queue when search / filters change (debounced for typing).
  useEffect(() => {
    if (!didMountQueue.current) { didMountQueue.current = true; return; }
    const t = setTimeout(() => loadQueue(), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qSearch, qLokSabha.join(","), qDistrict.join(","), qAssembly.join(","), qDesignation.join(","), qWing.join(","), qCallHistory, designations.length]);

  // Cascade pruning: when a parent's selection changes, drop any child selection
  // that no longer belongs to a selected parent ([] parent = "All" → no pruning).
  useEffect(() => {
    if (!qLokSabha.length) return;
    // Don't prune while the option list is still loading/empty — otherwise a valid
    // child selection would be wiped the moment the queue (and its scoped options)
    // is refreshed, e.g. right after starting a call.
    if (!districts.length) return;
    const ok = new Set(districts.filter((d) => qLokSabha.map(String).includes(String(d.parent_id))).map((d) => String(d.id)));
    setQDistrict((prev) => { const nx = prev.filter((id) => ok.has(String(id))); return nx.length === prev.length ? prev : nx; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qLokSabha.join(",")]);
  useEffect(() => {
    if (!qDistrict.length && !qLokSabha.length) return;
    if (!assemblies.length) return; // same guard — never prune against an empty list
    const dLS = {}; districts.forEach((d) => { dLS[d.id] = d.parent_id; });
    const ok = new Set(assemblies.filter((a) =>
      qDistrict.length ? qDistrict.map(String).includes(String(a.parent_id))
        : qLokSabha.map(String).includes(String(dLS[a.parent_id]))
    ).map((a) => String(a.id)));
    setQAssembly((prev) => { const nx = prev.filter((id) => ok.has(String(id))); return nx.length === prev.length ? prev : nx; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qLokSabha.join(","), qDistrict.join(",")]);

  // Hydrate saved filters AFTER mount (not in the useState initializer) so the first
  // client render matches the server HTML. Runs once; marks hydrated so the persist
  // effect below never writes an empty set over the saved one before this restores it.
  useEffect(() => {
    if (filtersHydrated.current) return;
    const s = loadWsFilters();
    if (Array.isArray(s.lok_sabha) && s.lok_sabha.length) setQLokSabha(s.lok_sabha);
    if (Array.isArray(s.district) && s.district.length) setQDistrict(s.district);
    if (Array.isArray(s.assembly) && s.assembly.length) setQAssembly(s.assembly);
    if (Array.isArray(s.designation) && s.designation.length) setQDesignation(s.designation.filter((x) => x !== "none"));
    if (Array.isArray(s.wing) && s.wing.length) setQWing(s.wing);
    if (s.call_history) setQCallHistory(s.call_history);
    // The selected section (All / Fresh / Follow-up) is part of the filter: it survives refresh, save, next and updates.
    if (s.queue_tab === "fresh" || s.queue_tab === "followup") setQueueTab(s.queue_tab);
    filtersHydrated.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist the current filter selection so it survives refresh / remount / a call.
  useEffect(() => {
    if (typeof window === "undefined" || !filtersHydrated.current) return;
    try {
      window.localStorage.setItem(WS_FILTER_KEY, JSON.stringify({
        lok_sabha: qLokSabha, district: qDistrict, assembly: qAssembly,
        designation: qDesignation, wing: qWing, call_history: qCallHistory, queue_tab: queueTab,
      }));
    } catch { /* ignore quota/private-mode */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qLokSabha.join(","), qDistrict.join(","), qAssembly.join(","), qDesignation.join(","), qWing.join(","), qCallHistory, queueTab]);

  // Derive the Edit Details Wing + Designation rows from the opened contact (re-derived when another contact opens).
  useEffect(() => {
    setDwRows(null); setDwPrev(null);
  }, [active?.id]);
  useEffect(() => {
    if (!active || dwRows || !wingMaster || !designations.length) return;
    const designationWings = Object.fromEntries(designations.map((d) => [d.id, d.wings && d.wings.length ? d.wings : d.wing ? [d.wing] : []]));
    let pairs = parseDesignationPairs(active.designation_pairs);
    if (!pairs.length && active.designation_id) pairs = [{ designation_id: active.designation_id, wing: null }]; // legacy single designation
    const rows = deriveRows({
      pairs, wings: String(active.wings || "").split(",").map((w) => w.trim()).filter(Boolean),
      designationWings, mainNames: wingMaster.filter((w) => w.is_main).map((w) => w.name),
    });
    setDwPrev(rows); setDwRows(rows.length ? rows : [{ designation_id: "", wing: "" }]);
  }, [active, dwRows, wingMaster, designations]);

  function startActive(contact, startedAtMs = Date.now()) {
    setActive({ ...contact, started_at: startedAtMs });
    setForm({ ...initialForm(), person_name: contact.person_name, phone_number: contact.phone_number });
    setElapsed(Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)));
    setMessage("");
    setError("");
  }

  // The active "Assigned to You" filters — sent with Start Next Call so the blue
  // card opens the next contact from the SAME filtered list the caller sees.
  function currentQueueFilters() {
    return {
      search: qSearch.trim() || undefined,
      lok_sabha_id: qLokSabha.length ? qLokSabha.join(",") : undefined,
      district_id: qDistrict.length ? qDistrict.join(",") : undefined,
      assembly_id: qAssembly.length ? qAssembly.join(",") : undefined,
      designation_id: effectiveDesignationParam() || undefined,
      call_history: qCallHistory || undefined,
    };
  }

  // ASSIGNED TO YOU works the same way (src "fresh"): a call opened from a fresh assigned card is followed by the next
  // assigned contact automatically - back-to-back, no click needed.
  // FOLLOW-UP RUN: a call opened from the Follow-up section (a worked card in the queue, or the Follow-up Calls list) is
  // part of a follow-up run - after it is saved the NEXT pending follow-up opens by itself (never a fresh call), until
  // none is left. fuRun = { src: "due" | "scheduled", ids: [the list order when it was opened], done: Set } | null.
  const fuRunRef = useRef(null);
  const startFollowUpRun = (src, ids) => {
    const prev = fuRunRef.current;
    fuRunRef.current = { src, ids: (ids || []).map(Number), done: prev && prev.src === src ? prev.done : new Set() };
  };
  const lastClaimMsg = useRef("");
  const claimingRef = useRef(false);
  const claimBrokeRef = useRef(false); // the last claim FAILED (network / wrong contact) - as opposed to "nothing available"
  // claim()          -> Start Next Call (the next contact of the filtered list).
  // claim(contactId) -> EXACTLY that contact. An explicit id that is missing / invalid is refused with a message - it never falls back to
  //                     "the next contact" - and the contact the server returns must be the one asked for, or nothing is opened.
  // One claim at a time: a second tap while one is in flight is ignored, so two answers can never arrive out of order and replace the
  // contact the caller chose last.
  async function claim(...args) {
    const explicit = args.length > 0;
    let cid = null;
    if (explicit) {
      cid = parseContactId(args[0]);
      if (cid == null) { setError("This contact could not be opened: its id is missing or not valid."); return false; }
    }
    if (claimingRef.current) return false;
    claimingRef.current = true; setClaiming(true); claimBrokeRef.current = false;
    setMessage("");
    setError("");
    try {
      const r = await fetch("/api/workspace/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // A specific contact is claimed directly; "next" carries the active filters.
        body: JSON.stringify(explicit ? { contact_id: cid } : { filters: currentQueueFilters() }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        lastClaimMsg.current = data.message || "";
        setError(data.message || "Could not claim a contact");
        return false;
      }
      if (!data.contact || (explicit && Number(data.contact.id) !== cid)) {
        claimBrokeRef.current = true;
        setError("The contact that came back is not the one you chose, so nothing was opened. Please try again.");
        return false;
      }
      lastClaimMsg.current = "";
      startActive(data.contact);
      loadQueue();
      return true;
    } catch {
      claimBrokeRef.current = true;
      setError("Could not reach the server. Please try again.");
      return false;
    } finally {
      claimingRef.current = false; setClaiming(false);
    }
  }

  // Open a specific contact for EDITING from the "Edit in Workspace" deep link.
  // First try the normal live-call claim (opens + locks it for calling). If it
  // isn't claimable for a live call — already completed, or held by someone else
  // — fall back to fetching the record by its unique id and opening it straight
  // in the edit form, so the caller can still fix its details. This is why the
  // edit no longer shows "missing details/error": the record is always loaded
  // from the database by id, not gated behind claimability.
  async function openContactForEdit(cid) {
    fuRunRef.current = null;
    const claimed = await claim(cid);
    if (claimed) return;
    try {
      const r = await fetch(`/api/contacts/${cid}`);
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        // A missing record (404) - or one this caller may not read (401) - is reported as "not found / not available", never as a bare
        // "Unauthorized", and nothing else is opened in its place.
        setError(r.status === 404 || r.status === 401 ? "That contact could not be found, or is not available to you." : (data.message || "Could not open that contact."));
        return;
      }
      if (Number(data.contact?.id) !== cid) { setError("The contact that came back is not the one you chose, so nothing was opened."); return; }
      wantEditOnOpen.current = true; // land on the edit form (the active effect honors this)
      startActive(data.contact);
      setError("");
      setMessage("Opened for editing.");
    } catch {
      setError("Could not open that contact.");
    }
  }

  async function release() {
    await fetch("/api/workspace/release", { method: "POST" });
    setActive(null);
    setForm(initialForm());
    setElapsed(0);
    loadQueue();
  }

  // Manually set the caller's Active Status. Writes users.active_status (the SAME
  // field the Active Workers page reads/writes — never a duplicate), so the change
  // reflects there automatically. Optimistic: the new value shows immediately with
  // no page refresh, and reverts if the save fails. The backend saves against the
  // acting user only (self, or the previewed caller for a Super Admin), so nobody
  // edits a status they are not authorized to manage. It never touches Calling Status.
  async function updateActiveStatus(value) {
    if (!value || value === activeStatus || savingActiveStatus) return;
    const prev = activeStatus;
    setActiveStatus(value);
    setSavingActiveStatus(true);
    setError("");
    try {
      const r = await fetch("/api/workspace/active-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active_status: value }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d?.message || "Failed");
      if (d?.active_status) setActiveStatus(d.active_status);
    } catch (e) {
      setActiveStatus(prev); // revert — the stored value is unchanged
      setError(e?.message === "Failed" ? "Could not update Active Status. Please try again." : (e?.message || "Could not update Active Status."));
    } finally {
      setSavingActiveStatus(false);
    }
  }

  // Load the current worker's stored status whenever a call opens (never assumed).
  useEffect(() => {
    if (!active?.id) { setWorkerStatus(null); return; }
    let alive = true;
    fetch(`/api/contacts/${active.id}/active-status`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { active_status: null }))
      .then((d) => { if (alive) setWorkerStatus(d.active_status || null); })
      .catch(() => { if (alive) setWorkerStatus(null); });
    return () => { alive = false; };
  }, [active?.id]);

  // Caller marks THIS worker as Active / Very Active / Average / Not Active. Saved
  // on the contact row (one value per worker) so the Active Workers page shows the
  // same stored value. Optimistic; reverts if the save fails. Never touches the
  // Calling Status or the caller's own My Active Status.
  async function updateWorkerStatus(value) {
    if (!active?.id || !value || value === workerStatus || savingWorkerStatus) return;
    const prev = workerStatus;
    setWorkerStatus(value);
    setSavingWorkerStatus(true);
    setError("");
    try {
      const r = await fetch(`/api/contacts/${active.id}/active-status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active_status: value }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d?.message || "Could not update the worker status.");
      if (d?.active_status) setWorkerStatus(d.active_status);
    } catch (e) {
      setWorkerStatus(prev);
      setError(e?.message || "Could not update the worker status.");
    } finally {
      setSavingWorkerStatus(false);
    }
  }

  const submitLock = useRef(false);
  async function submit() {
    if (submitLock.current) return; // synchronous guard: a double click must not send two saves
    if (!form.status_id) { setError("Please pick a status"); return; }
    if (form.follow_up_time && !form.follow_up_date) {
      setError("Please select a Follow-up Date before choosing a Follow-up Time.");
      return;
    }
    // Sentiment and follow-up date are both optional. A follow-up date, when
    // set, implies a follow-up is required (the two are no longer coupled to a
    // separate checkbox).
    submitLock.current = true;
    setSubmitting(true);
    setError("");
    let savedOk = false;
    try {
      // Sentiment only applies to a connected ("Phone Picked") call — never save
      // a stale sentiment for any other status.
      const statusNameNow = statuses.find((s) => String(s.id) === String(form.status_id))?.name;
      const isPicked = statusNameNow === "Phone Picked";
      // Member: Phone Picked is Active, or Not Active + a reason; follow-up only on the four follow-up statuses.
      let memberSentiment = null;
      if (isMember && isPicked) {
        memberSentiment = form.member_pp === "active" ? "active" : (form.member_pp === "not_active" ? (form.sentiment || "") : "");
        if (!memberSentiment) { setError(form.member_pp === "not_active" ? "Please choose Wrong Number, Opponent or Not Interested." : "Please choose Active or Not Active."); setSubmitting(false); return; }
      }
      const fuAllowed = !isMember || MEMBER_FOLLOWUP_STATUSES.includes(statusNameNow);
      const payload = {
        ...form,
        ...(fuAllowed ? {} : { is_follow_up_required: false, follow_up_date: "", follow_up_time: "" }),
        sentiment: isPicked ? (isMember ? memberSentiment : (form.sentiment || null)) : null,
        contact_id: active.id,
        designation_id: active.designation_id,
        zone_id: active.zone_id,
        lok_sabha_id: active.lok_sabha_id,
        district_id: active.district_id,
        assembly_id: active.assembly_id,
        ward_id: active.ward_id,
        booth_id: active.booth_id,
        address: active.address,
        duration_seconds: elapsed,
        // A follow-up flag left over from a previously selected status (the controls are hidden for this one) is never sent.
        is_follow_up_required: fuAllowed ? !!form.is_follow_up_required : false,
        is_vip: !!form.is_vip,
      };
      const r = await fetch("/api/calls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await r.json().catch(() => ({}));
      // On any failure the form stays exactly as entered so the caller can retry.
      if (!r.ok) { setError(data.message || `Failed to save (error ${r.status}). Your entries are still here - please try again.`); return; }
      savedOk = true; // from here on the call IS saved: a later problem must never be reported as "not saved"
      setProgressKey((k) => k + 1); // refresh outcome progress
      const savedDuration = elapsed;
      const scheduledFor = payload.is_follow_up_required && payload.follow_up_date ? payload.follow_up_date : null;
      const followMsg = scheduledFor ? ` Reminder set for ${scheduledFor}${payload.follow_up_time ? ` at ${payload.follow_up_time}` : ""}.` : "";
      // Member outcomes that move the contact to the Wrong Number / Not Interested page: a user who may open that page goes
      // straight there (already saved); anyone else (e.g. a Caller) stays here and gets the next contact - never Access Denied.
      if (isMember) {
        const goWrong = statusNameNow === "Wrong Number" || (isPicked && (memberSentiment === "wrong_number" || memberSentiment === "member_opponent"));
        const goNI = isPicked && memberSentiment === "not_interested";
        if ((goWrong || goNI) && pageAccess.has("wrong_numbers") && !previewingCaller) {
          setActive(null); setForm(initialForm()); setElapsed(0);
          router.push(goWrong ? "/dashboard/admin/wrong-numbers?tab=wrong" : "/dashboard/admin/wrong-numbers?tab=not_interested");
          return;
        }
      }
      // Reset the active state, then immediately auto-claim the next contact.
      const savedId = Number(active.id);
      setActive(null);
      setForm(initialForm());
      setElapsed(0);
      // A follow-up run continues with the next PENDING follow-up of the same list (never a fresh call, never the one just
      // saved); when none is left the caller is told so and nothing else opens.
      // FILTER-LOCKED: with the Fresh / Follow-up section selected, Save & Next stays inside that section (and the other active
      // filters, which the queue is loaded with) - it never jumps to a contact of another list or the open pool.
      if (!fuRunRef.current && queueTab !== "all") fuRunRef.current = { src: queueTab === "fresh" ? "fresh" : "due", ids: [], done: new Set() };
      const run = fuRunRef.current;
      if (run) {
        run.done.add(savedId);
        const q = await loadQueue({ silent: true });
        let candidates;
        if (run.src === "due") {
          // The due Follow-up / Recall section, in its order (as refreshed now).
          candidates = (q?.assigned || []).filter((c) => c.is_worked).map((c) => Number(c.id));
        } else if (run.src === "fresh") {
          // ASSIGNED TO YOU back-to-back calling: the next not-yet-called assigned contact, in the list's order
          // (the ones after the saved call first, then any earlier one still waiting).
          const waiting = (q?.assigned || []).filter((c) => !c.is_worked).map((c) => Number(c.id));
          const at = run.ids.indexOf(savedId);
          const after = at >= 0 ? run.ids.slice(at + 1) : [];
          candidates = [...after.filter((id) => waiting.includes(id)), ...waiting.filter((id) => !after.includes(id))];
        } else {
          // The Follow-up Calls list as it was shown: the ones after the saved call first, then any earlier one still pending.
          const pending = new Set((q?.scheduled || []).map((c) => Number(c.id)));
          const at = run.ids.indexOf(savedId);
          const order = at >= 0 ? [...run.ids.slice(at + 1), ...run.ids.slice(0, at)] : run.ids;
          candidates = order.filter((id) => pending.has(id));
        }
        candidates = candidates.filter((id) => !run.done.has(id));
        for (const id of candidates) {
          if (await claim(id)) { setMessage(`Saved (${savedDuration}s).${followMsg} ${run.src === "fresh" ? "Next assigned contact opened." : "Next follow-up call opened."}`); return; }
          if (claimBrokeRef.current) break;
          run.done.add(id);   // not claimable right now (held by someone else / no longer pending) - try the next one
        }
        fuRunRef.current = null;
        setError("");
        setMessage(`Saved (${savedDuration}s).${followMsg} ${run.src === "fresh" ? "All your assigned contacts are done. Use Start Next Call for new contacts." : "No more pending follow-up calls — all follow-ups are done. Use Start Next Call for new contacts."}`);
        return;
      }
      const claimed = await claim();
      if (claimed) {
        setMessage(`Saved (${savedDuration}s).${followMsg} Next contact ready.`);
      } else if (claimBrokeRef.current) {
        // The call IS saved; loading the next contact failed (claim() already showed why). Never claim "all caught up" here.
        setMessage(`Saved (${savedDuration}s).${followMsg} The next contact could not be loaded - use Start Next Call.`);
        loadQueue();
      } else {
        // With a designation selected the server says "No more calls are available for this designation." — the
        // designation itself stays selected until the caller clears it.
        setError("");
        setMessage(`Saved (${savedDuration}s).${followMsg} ${qDesignation.length ? (lastClaimMsg.current || "No more calls are available for this designation.") : "No calls are available right now — you're all caught up."}`);
        loadQueue();
      }
    } catch {
      setError(savedOk
        ? "The call was saved, but the next contact could not be loaded. Please reload the page."
        : "Could not reach the server - the call was not confirmed saved. Your entries are still here; please try again (a repeat will not create a duplicate).");
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  }

  async function next() {
    setMessage("");
    fuRunRef.current = null;   // Start Next Call = the normal queue order
    if (queueTab === "all") { claim(); return; }
    // A section is selected: Start Next Call opens the first contact of THAT section (same filters), never the pool.
    const src = queueTab === "fresh" ? "fresh" : "due";
    const q = await loadQueue({ silent: true });
    const ids = (q?.assigned || []).filter((c) => (src === "fresh" ? !c.is_worked : c.is_worked)).map((c) => Number(c.id));
    startFollowUpRun(src, ids);
    for (const id of ids) {
      if (await claim(id)) return;
      if (claimBrokeRef.current) return;
      fuRunRef.current?.done.add(id);
    }
    fuRunRef.current = null;
    setMessage(src === "fresh" ? "No fresh assigned contacts match the selected filter." : "No follow-up contacts match the selected filter.");
  }

  async function saveEdit() {
    if (editSaving) return; // guard against duplicate submissions
    // Validate before sending the update.
    if (!String(edit.person_name || "").trim()) { setError("Name is required."); return; }
    if (!String(edit.phone_number || "").trim()) { setError("Phone number is required."); return; }
    if (workerAgeError(edit)) { setError(workerAgeError(edit)); return; }
    setEditSaving(true);
    setError("");
    try {
      const r = await fetch(`/api/contacts/${active.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        // address_prev = the address when this contact was opened: the server writes the address only if
        // it was actually edited (and not changed by someone else meanwhile).
        body: JSON.stringify({
          ...(({ designation_id, age, occupation, private_remark, business_remark, permanent_caller_remark, ...rest }) => rest)(edit),   // the single designation is replaced by the Wing + Designation rows
          ...workerProfileChanges(edit, active),   // only the profile fields really changed are sent
          address_prev: active.address || "",
          // The locations this contact was opened with: a blank never clears a saved location unless it was there to remove.
          location_prev: { zone_id: active.zone_id || "", lok_sabha_id: active.lok_sabha_id || "", district_id: active.district_id || "",
                           assembly_id: active.assembly_id || "", ward_id: active.ward_id || "", ward_name: active.ward_name || "" },
          ...(dwRows && dwPrev ? { designation_rows: normalizeRows(dwRows), designation_rows_prev: dwPrev } : {}),
        }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        // Keep the form open with the entered data so nothing is lost.
        setError(data.message || "Failed to update contact");
        return;
      }
      // Patch the active contact in place so the card reflects the new details
      // (the DB is already updated; this just avoids a refetch for the names).
      const districtName = districts.find((d) => String(d.id) === String(edit.district_id))?.name || (edit.district_id ? active.district_name : null);
      // If the stored address was changed by someone else meanwhile, keep THEIR (latest) address.
      const keptAddress = data.address_conflict && data.contact ? { address: data.contact.address || "" } : {};
      const keptDesignation = data.designation_conflict && data.contact ? { designation_id: data.contact.designation_id || "" } : {};
      const srv = data.contact || {};
      const fromServer = dwRows ? { designation_pairs: srv.designation_pairs ?? active.designation_pairs, wings: srv.wings ?? active.wings, designation_ids: srv.designation_ids ?? active.designation_ids, designation_id: srv.designation_id ?? (normalizeRows(dwRows)[0]?.designation_id || null) } : {};
      setActive({
        ...active,
        ...edit,
        ...keptAddress,
        ...keptDesignation,
        ...fromServer,
        district_name: districtName,
        ward_name: edit.ward_name || null,
        // The saved locations as the server kept them (a blank never clears a retained location).
        ...(srv.id ? { zone_id: srv.zone_id ?? "", lok_sabha_id: srv.lok_sabha_id ?? "", district_id: srv.district_id ?? "", assembly_id: srv.assembly_id ?? "",
                       ward_id: srv.ward_id ?? null, ward_name: srv.ward_name || null, district_name: srv.district_name || null } : {}),
        designation_id: keptDesignation.designation_id ?? (dwRows ? (fromServer.designation_id ?? null) : (edit.designation_id || null)),
      });
      setForm({ ...form, person_name: edit.person_name, phone_number: edit.phone_number });
      setDwRows(null); setDwPrev(null); // re-derive the Wing + Designation rows from the saved record
      setEditing(false);
      setMessage(data.address_conflict || data.designation_conflict ? "Contact updated — but the address or designation had been changed by someone else, so your edit of it was not applied (the latest value is shown)." : "Contact updated.");
      // Refresh the queue so the list reflects the saved changes without a reload.
      loadQueue({ silent: true });
    } finally {
      setEditSaving(false);
    }
  }

  // Persist the active contact's profile photo (ProfilePhoto already cropped +
  // compressed the blob). Uploads the file, then saves the URL on the linked
  // worker so it shows across every module. `blob === null` removes the photo.
  async function saveActivePhoto(blob) {
    if (!active) return null;
    let url = null;
    if (blob) {
      const fd = new FormData();
      fd.append("file", new File([blob], "photo.jpg", { type: "image/jpeg" }));
      const up = await fetch("/api/uploads", { method: "POST", body: fd });
      const upData = await up.json();
      if (!up.ok) throw new Error(upData.message || "Upload failed");
      url = upData.url;
    }
    const r = await fetch(`/api/contacts/${active.id}/photo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ photo_url: url }),
    });
    if (!r.ok) {
      // Surface the ACTUAL backend reason (e.g. an authorization or schema error)
      // instead of a generic "Could not save", and log it for debugging.
      const d = await r.json().catch(() => ({}));
      const msg = d?.message || `Could not save the photo (error ${r.status}).`;
      console.error("[workspace] save contact photo failed:", r.status, msg);
      throw new Error(msg);
    }
    return url;
  }

  // Hierarchical filter options, cascaded from the location tree (parent_id).
  // The zone is the caller's own zone (from Your Queue), applied automatically.
  const callerZone = queue.zone_id;
  const lsZone = {}; lokSabhas.forEach((l) => { lsZone[l.id] = l.parent_id; });
  const distLS = {}; districts.forEach((d) => { distLS[d.id] = d.parent_id; });
  const eq = (a, b) => String(a) === String(b);
  const has = (arr, v) => arr.map(String).includes(String(v));
  // Lok Sabha is the COMPLETE master list for every user — the caller's assigned
  // zone must NOT hide any Lok Sabha (only Lok Sabha; District/Assembly keep their
  // existing zone scoping below). Selecting one still filters the assigned list.
  const lokSabhaOptions = lokSabhas;
  const districtOptions = qLokSabha.length
    ? districts.filter((d) => has(qLokSabha, d.parent_id))
    : callerZone ? districts.filter((d) => eq(lsZone[d.parent_id], callerZone)) : districts;
  const assemblyOptions = qDistrict.length
    ? assemblies.filter((a) => has(qDistrict, a.parent_id))
    : qLokSabha.length ? assemblies.filter((a) => has(qLokSabha, distLS[a.parent_id]))
    : callerZone ? assemblies.filter((a) => eq(lsZone[distLS[a.parent_id]], callerZone)) : assemblies;

  // Designation options include a synthetic "No Designation" entry so it can be
  // selected/deselected like any other option in the multi-select.
  // The SAME Designation filter as Zone Contact: Level-wise then Rank-wise, each post once (Wing copies merged).
  const designationGroups = groupDesignationsForFilter(designations);
  const designationOptions = designationGroups.map((g) => ({ id: String(g.id), name: g.name }));

  // While a call of one type is in progress, the other type is locked so a live
  // call (and its regular-contact lock) is never left behind unseen.
  const regularCount = queue.assigned_total ?? queue.assigned.length;
  const callTypeToggle = unfCounts && (
    <div className="flex flex-wrap items-center gap-3">
      <div role="tablist" aria-label="Call type" className="inline-flex bg-white border border-gray-200 rounded-xl p-1 shadow-sm">
        {[
          ["regular", "Regular Calls", regularCount, !!unfBusy],
          ["unfiltered", "Unfiltered Calls", unfCounts.pending, !!active],
        ].map(([k, label, n, locked]) => (
          <button key={k} role="tab" aria-selected={callType === k} data-testid={`calltype-${k}`}
            onClick={() => callType !== k && !locked && switchCallType(k)}
            disabled={callType !== k && locked}
            title={callType !== k && locked ? "Finish or cancel the current call first" : undefined}
            className={`h-9 px-4 rounded-lg text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-50 ${callType === k ? "bg-[#164FA3] text-white" : "text-gray-600 hover:bg-gray-50"}`}>
            {label}
            <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded-full ${callType === k ? "bg-white/20 text-white" : "bg-gray-100 text-gray-600"}`}>{n}</span>
          </button>
        ))}
      </div>
      <span className="text-xs text-gray-500" data-testid="calltype-label">
        Showing <strong className="text-gray-800">{callType === "unfiltered" ? "Unfiltered Calls" : "Regular Calls"}</strong>
        {callType === "unfiltered" ? " — Unfiltered Contacts assigned to you." : " — contacts assigned from the Contact page."}
      </span>
    </div>
  );

  if (callType === "unfiltered" && unfCounts) {
    return (
      <div className="space-y-4">
        {callTypeToggle}
        <UnfilteredWorkspace statuses={statuses} onCounts={setUnfCounts} onBusy={setUnfBusy} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
    {callTypeToggle}
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-in fade-in duration-300">
      {/* LEFT: queue */}
      <div className="lg:col-span-1 space-y-4">
        {previewingCaller && (
          <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-xl p-3">
            {viewAsCaller
              ? <>Viewing <strong>{viewAsCaller.name}</strong>&apos;s Caller Dashboard as Super Admin — this is their live queue and data. Actions you take here are recorded under {viewAsCaller.name}.</>
              : <>Previewing the Caller Dashboard as Super Admin. Pick a caller from the Quick Dashboard Switch to load their queue.</>}
          </div>
        )}
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
          <div className="flex items-center gap-2 mb-3 text-[#164FA3]">
            <ListChecks size={18} />
            <h2 className="font-bold">Your Queue</h2>
          </div>
          <div className="text-sm text-gray-600 mb-4">
            {queue.territory
              ? <>{queue.territory.type === "zone" ? "Zone" : "District"}: <span className="font-semibold text-gray-900">{queue.territory.name}</span></>
              : <span className="text-amber-600">No zone set. Ask an admin.</span>}
          </div>


          <button
            onClick={next}
            disabled={!!active || claiming}
            className="w-full bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white font-semibold py-3 rounded-xl flex items-center justify-center gap-2"
          >
            <Play size={18} /> Start Next Call
          </button>

          {/* Total Assigned (all my open contacts) · Due Today. (The Not Assigned card was removed.) */}
          <div className="mt-4 grid grid-cols-2 gap-2 text-sm">
            <div className="bg-indigo-50 rounded-xl p-3" data-testid="ws-total-assigned" title="Every contact assigned to you — to call (due + scheduled) and already Done">
              <div className="text-indigo-900 font-bold text-2xl tabular-nums">{Number(queue.total_assigned ?? queue.assigned_all_total ?? 0).toLocaleString("en-IN")}</div>
              <div className="text-indigo-700 text-[11px] uppercase tracking-wide font-medium">Total Assigned</div>
              {queue.open_assigned != null && (
                <div className="text-[10px] text-indigo-600 mt-0.5" data-testid="ws-total-split">{Number(queue.open_assigned).toLocaleString("en-IN")} to call · {Number(queue.done_total || 0).toLocaleString("en-IN")} Done</div>
              )}
            </div>
            <div className="bg-blue-50 rounded-xl p-3" data-testid="ws-due-today">
              <div className="text-blue-900 font-bold text-2xl tabular-nums">{Number(queue.assigned_total ?? queue.assigned.length).toLocaleString("en-IN")}</div>
              <div className="text-blue-700 text-[11px] uppercase tracking-wide font-medium">Due Today</div>
            </div>
          </div>
        </div>

        {/* My Active Status — a manual, self-set working status. It writes the same
            users.active_status the Active Workers page shows, so setting it here is
            immediately reflected there. Always available (not tied to being on a
            call) and independent of Calling Status. */}
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-2 text-[#164FA3]">
              <Activity size={18} />
              <h2 className="font-bold">My Active Status</h2>
            </div>
            {activeStatus && (
              <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${ACTIVE_STATUS_CHIP[activeStatus] || "bg-gray-100 text-gray-400"}`}>
                {ACTIVE_STATUS_LABEL[activeStatus]}
              </span>
            )}
          </div>
          <p className="text-xs text-gray-500 mb-2.5">Set your working status — it shows on the Active Workers page. This does not change any Calling Status.</p>
          <div className="relative">
            <select
              value={activeStatus || ""}
              onChange={(e) => updateActiveStatus(e.target.value)}
              disabled={savingActiveStatus}
              className={`${inputCls} disabled:opacity-60`}
            >
              <option value="" disabled>Select your active status…</option>
              {ACTIVE_STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {savingActiveStatus && <Loader2 size={15} className="animate-spin text-[#164FA3] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />}
          </div>
        </div>

        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-bold text-sm text-gray-900 flex items-center gap-2">
              <Users size={16} /> Assigned to You
            </h3>
            {/* Callers can add a new contact — it goes straight into the Contact List. */}
            <button onClick={() => setShowAddContact(true)}
              className="inline-flex items-center gap-1.5 bg-[#164FA3] text-white px-3 py-1.5 rounded-lg text-xs font-semibold hover:bg-blue-800">
              <Plus size={14} /> Add Contact
            </button>
          </div>

          {/* Search + filters */}
          <div className="space-y-2 mb-3">
            <div className="relative">
              <Search size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                value={qSearch}
                onChange={(e) => setQSearch(e.target.value)}
                placeholder="Search name or number…"
                className="w-full bg-white border border-gray-200 h-9 rounded-lg pl-8 pr-8 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]"
              />
              {qSearch && (
                <button onClick={() => setQSearch("")} title="Clear" className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-gray-400 hover:text-gray-700">
                  <X size={14} />
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <MultiSelect options={lokSabhaOptions} value={qLokSabha} onChange={setQLokSabha} allLabel="All Lok Sabhas" />
              <MultiSelect options={districtOptions} value={qDistrict} onChange={setQDistrict} allLabel="All Districts" />
              <MultiSelect options={assemblyOptions} value={qAssembly} onChange={setQAssembly} allLabel="All Assemblies" />
              {/* Designations: pick ONE OR MORE (the dropdown stays open while ticking). The selection is the calling context —
                  Start Next Call and Save & Next serve only these designations — until it is cleared. */}
              <div data-testid="designation-filter">
                <FilterMultiSelect label="designations" items={designationGroups} selected={qDesignation} onChange={setQDesignation} />
              </div>
              <div className={qDesignation.length ? "opacity-50 pointer-events-none" : ""} title={qDesignation.length ? "Clear the designation to filter by Wing" : undefined}>
                <MultiSelect options={wingOptions} value={qWing} onChange={setQWing} allLabel="All Wings" />
              </div>
              {qDesignation.length > 0 && (
                <div className="col-span-2 flex items-center justify-between gap-2 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 text-sm" data-testid="designation-locked">
                  <span className="min-w-0 truncate text-[#164FA3]" title={qDesignation.map((id) => designationOptions.find((o) => o.id === String(id))?.name || id).join(", ")}>
                    Designation{qDesignation.length > 1 ? `s (${qDesignation.length})` : ""}: <strong>{qDesignation.map((id) => designationOptions.find((o) => o.id === String(id))?.name || id).join(", ")}</strong>
                  </span>
                  <button onClick={() => setQDesignation([])} data-testid="clear-designation" className="shrink-0 text-xs font-semibold text-[#164FA3] border border-[#164FA3]/30 hover:bg-blue-100 rounded-md px-2 py-1">
                    Clear Designation
                  </button>
                </div>
              )}
            </div>
            {/* Call History — filters the assigned list by the contact's complete
                past-call history. "" shows all; Blank = never called. */}
            <select
              value={qCallHistory}
              onChange={(e) => setQCallHistory(e.target.value)}
              className={`w-full h-9 px-3 rounded-lg border text-sm bg-white outline-none focus:ring-2 focus:ring-[#164FA3] ${qCallHistory ? "border-[#164FA3] text-[#164FA3] font-medium" : "border-gray-200 text-gray-600"}`}
            >
              <option value="">Call History (all)</option>
              <option value="blank">Blank — never called</option>
              <option value="picked">Call Picked</option>
              <option value="not_picked">Not Picked</option>
              <option value="busy">Busy Call</option>
            </select>
          </div>

          {!loading && (queue.assigned_all_total ?? 0) > (queue.assigned_total ?? 0) && (qSearch.trim() || qLokSabha.length || qDistrict.length || qAssembly.length || qDesignation.length || qWing.length || qCallHistory) && (
            <div data-testid="filters-hiding" className="mb-2 flex items-center justify-between gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-900">
              <span>{queue.assigned_all_total - (queue.assigned_total ?? 0)} of your {queue.assigned_all_total} assigned contacts are hidden by the filters above.</span>
              <button onClick={() => { setQSearch(""); setQLokSabha([]); setQDistrict([]); setQAssembly([]); setQDesignation([]); setQWing([]); setQCallHistory(""); }} data-testid="clear-all-filters" className="shrink-0 font-semibold text-[#164FA3] border border-[#164FA3]/30 hover:bg-blue-100 rounded px-2 py-1">Clear filters</button>
            </div>
          )}

          {loading ? (
            <div className="text-gray-400 text-sm">Loading…</div>
          ) : queue.assigned.length === 0 ? (
            <div className="text-gray-400 text-sm">
              {qDesignation.length ? "No more calls are available for this designation." : qSearch || qLokSabha.length || qDistrict.length || qAssembly.length || qWing.length || qCallHistory ? "No assigned contacts match your search/filters." : "Nothing due today. Click Start Next Call to pull from the pool."}
            </div>
          ) : (
            <>
              {/* Two server-ordered sections: Fresh (never-worked) then
                  Follow-up/Recall (already worked). Split for display only —
                  the server decides the order within each. */}
              {(() => {
                // Fresh = no saved sentiment and no saved call status (server
                // sets is_worked). Split for section headers only; the server
                // already ordered fresh-first then follow-up.
                const fresh = queue.assigned.filter((c) => !c.is_worked);
                const followup = queue.assigned.filter((c) => c.is_worked);
                const showFresh = queueTab !== "followup";
                const showFollow = queueTab !== "fresh";
                const renderCard = (c) => (
                  <li key={c.id}>
                    <button
                      disabled={!!active || claiming}
                      onClick={() => { if (c.is_worked) startFollowUpRun("due", followup.map((x) => x.id)); else startFollowUpRun("fresh", fresh.map((x) => x.id)); claim(c.id); }}
                      data-testid={`queue-card-${c.id}`} data-followup={c.is_worked ? "1" : "0"}
                      className={`w-full text-left p-3 rounded-lg border disabled:opacity-60 flex items-center gap-2 ${c.is_daily ? "bg-amber-50 border-amber-300 hover:bg-amber-100" : "border-gray-100 hover:bg-blue-50 disabled:hover:bg-white"}`}
                    >
                      <Avatar name={c.person_name} src={c.photo_url} size={36} className="bg-[#164FA3]/10" textClassName="text-[#164FA3]" />
                      <div className="flex-1 min-w-0">
                        <div className="font-medium text-gray-900 text-sm flex items-center gap-1 flex-wrap">
                          {c.is_daily ? <span className="text-[9px] font-bold uppercase bg-[#FCB712] text-[#164FA3] px-1.5 py-0.5 rounded">Daily</span> : null}
                          {c.person_name}
                          {c.is_vip ? <Star size={12} className="text-[#FCB712] fill-[#FCB712]" /> : null}
                          {c.attempts > 0 ? <span className="ml-1 text-[10px] font-bold text-gray-400">×{c.attempts}</span> : null}
                        </div>
                        <div className="text-xs text-gray-500">{c.phone_number} · {c.district_name || "—"}</div>
                        {c.attempts > 0 && c.follow_up_date && (
                          <div className="mt-0.5 flex items-center gap-1 text-[11px] text-[#164FA3] font-medium">
                            <Calendar size={11} className="shrink-0" /> Follow-up {String(c.follow_up_date).slice(0, 10)}
                            {c.follow_up_time ? ` · ${String(c.follow_up_time).slice(0, 5)}` : ""}
                          </div>
                        )}
                        {c.assigned_by_name && (
                          <div className="mt-1 flex items-start gap-1 text-[11px] text-gray-400 leading-tight">
                            <UserRound size={12} className="shrink-0 mt-px" />
                            <span className="min-w-0">
                              Assigned by: <span className="text-gray-500 font-medium">{c.assigned_by_name}</span>
                              {c.assigned_by_role ? ` (${roleLabel(c.assigned_by_role)})` : ""}
                              {c.assigned_at ? <><br />{fmtAssigned(c.assigned_at)}</> : null}
                            </span>
                          </div>
                        )}
                      </div>
                      <ChevronRight size={16} className="text-gray-400" />
                    </button>
                  </li>
                );
                return (
                  <>
                    <div className="flex items-center justify-between mb-2 gap-2">
                      <div className="text-[11px] text-gray-400 shrink-0">
                        Showing {queue.assigned.length}{(queue.assigned_total ?? 0) > queue.assigned.length ? ` of ${queue.assigned_total}` : ""}
                      </div>
                      {/* Quick section filters */}
                      <div className="flex items-center gap-1">
                        {[["all", "All"], ["fresh", `Fresh${fresh.length ? ` ${fresh.length}` : ""}`], ["followup", `Follow-up${followup.length ? ` ${followup.length}` : ""}`]].map(([key, label]) => (
                          <button
                            key={key}
                            onClick={() => setQueueTab(key)}
                            className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${queueTab === key ? "bg-[#164FA3] text-white border-[#164FA3]" : "bg-white text-gray-500 border-gray-200 hover:bg-gray-50"}`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="max-h-[300px] overflow-y-auto space-y-3">
                      {showFresh && fresh.length > 0 && (
                        <div>
                          <div className="text-[11px] font-bold uppercase tracking-wide text-emerald-600 mb-1.5 flex items-center gap-1">
                            <Play size={11} /> Fresh Calls · {fresh.length}
                          </div>
                          <ul className="space-y-2">{fresh.map(renderCard)}</ul>
                        </div>
                      )}
                      {showFollow && followup.length > 0 && (
                        <div>
                          <div className="text-[11px] font-bold uppercase tracking-wide text-[#164FA3] mb-1.5 flex items-center gap-1">
                            <Calendar size={11} /> Follow-up / Recall · {followup.length}
                          </div>
                          <ul className="space-y-2">{followup.map(renderCard)}</ul>
                        </div>
                      )}
                      {((showFresh && fresh.length === 0 && queueTab === "fresh") || (showFollow && followup.length === 0 && queueTab === "followup")) && (
                        <div className="text-gray-400 text-sm py-2">
                          {queueTab === "fresh" ? "No fresh calls — all assigned contacts have been worked." : "No follow-up calls yet."}
                        </div>
                      )}
                    </div>
                  </>
                );
              })()}
            </>
          )}
        </div>

        {/* The contacts this user added — each already in the Contact List, with an Edit link. */}
        <MySubmittedContacts refreshKey={submissionsKey} />
        <FollowUpCalls scheduled={queue.scheduled || []} disabled={!!active || claiming} onOpen={(id, ids) => { startFollowUpRun("scheduled", ids); claim(id); }} />

        {/* Done contacts ASSIGNED to this caller (e.g. taken in Zone Contacts): part of Total Assigned, shown here so every
            assignment is visible; open one to call it again (its status is not changed until a new call is logged). */}
        {(queue.done_total || 0) > 0 && (
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4" data-testid="ws-done-assigned">
            <h3 className="font-bold text-sm text-gray-900 flex items-center gap-2"><CheckCircle2 size={16} className="text-emerald-600" /> Assigned to you · already Done <span className="text-gray-500 font-semibold">({Number(queue.done_total).toLocaleString("en-IN")})</span></h3>
            <p className="text-[11px] text-gray-500 mt-0.5">These contacts are assigned to you and already completed. Open one to call again.</p>
            <ul className="mt-2 divide-y divide-gray-100 max-h-72 overflow-y-auto">
              {(queue.done || []).map((c) => (
                <li key={c.id} className="py-2 flex items-center justify-between gap-2" data-testid="ws-done-row" data-id={c.id}>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-gray-900 truncate">{c.person_name || "—"}</div>
                    <div className="text-[11px] text-gray-500 truncate">{c.phone_number}{c.district_name ? ` · ${c.district_name}` : ""}{c.last_status ? ` · ${c.last_status}` : ""}</div>
                  </div>
                  <button type="button" onClick={() => claim(c.id)} disabled={!!active || claiming} data-testid="ws-done-open"
                    className="shrink-0 text-xs font-semibold text-[#164FA3] border border-blue-200 rounded-lg px-2.5 py-1 hover:bg-blue-50 disabled:opacity-40">Open</button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <ProgressPanel refreshKey={progressKey} />
      </div>

      {/* RIGHT: active call */}
      <div className="lg:col-span-2 space-y-4">
        {message && <div data-testid="ws-message" className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl p-3 flex items-center gap-2"><CheckCircle2 size={18} />{message}</div>}
        {error && <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl p-3">{error}</div>}

        {active && (
          <>
            {/* Contact information header (permanent while on a call) */}
            <div className="bg-[#164FA3] text-white rounded-2xl shadow-sm p-6">
              {!editing ? (
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-start gap-4 min-w-0">
                    <div className="shrink-0">
                      <ProfilePhoto
                        name={active.person_name}
                        src={active.photo_url}
                        size={84}
                        square
                        className="bg-white/15 border-2 border-white/25"
                        textClassName="text-white"
                        canRemove={isOversight(session)}
                        persist={saveActivePhoto}
                        onChange={(url) => {
                          // Update every on-page surface that shows this person's
                          // avatar (active card + Assigned-to-You list + lock).
                          setActive((a) => (a ? { ...a, photo_url: url } : a));
                          setQueue((q) => ({
                            ...q,
                            assigned: (q.assigned || []).map((c) => (c.id === active.id ? { ...c, photo_url: url } : c)),
                            active_lock: q.active_lock && q.active_lock.id === active.id ? { ...q.active_lock, photo_url: url } : q.active_lock,
                          }));
                        }}
                      />
                    </div>
                    <div className="min-w-0">
                    <div className="text-xs uppercase tracking-wider text-blue-200 mb-1 flex items-center gap-2">
                      Calling
                      {history.length > 0 && <span className="bg-[#FCB712] text-[#164FA3] text-[10px] font-bold px-2 py-0.5 rounded-full">RETRY ×{history.length}</span>}
                    </div>
                    <h2 className="text-3xl font-bold" data-testid="ws-active-name" data-id={active.id}>{active.person_name}</h2>
                    {active.designation_id && (
                      <div className="text-sm font-semibold text-[#FCB712] mt-1">
                        {designations.find((d) => String(d.id) === String(active.designation_id))?.name || ""}
                      </div>
                    )}
                    <a href={`tel:${active.phone_number}`} className="text-xl font-mono mt-1 inline-block hover:underline">{active.phone_number}</a>
                    <div className="mt-2">
                      <CallActionIcons
                        phone={active.phone_number}
                        personName={active.person_name}
                        contactId={active.id}
                        dark
                      />
                    </div>
                    {(active.district_name || active.ward_name) && (
                      <div className="flex items-center gap-1 mt-3 text-blue-200 text-sm min-w-0">
                        <MapPin size={14} className="shrink-0" />
                        <span className="truncate">{[active.district_name, active.ward_name].filter(Boolean).join(" / ")}</span>
                      </div>
                    )}
                    {active.address && <div className="text-sm text-blue-200 mt-1">{active.address}</div>}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-xs uppercase tracking-wider text-blue-200">Duration</div>
                    <div className="font-mono text-4xl font-bold tabular-nums">{fmtTime(elapsed)}</div>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="text-xs uppercase tracking-wider text-blue-200 mb-2">Edit contact details</div>
                  <input
                    value={edit.person_name}
                    onChange={(e) => setEdit({ ...edit, person_name: e.target.value })}
                    placeholder="Name"
                    className="w-full bg-white/10 border border-white/20 rounded-lg px-3 py-2 text-white placeholder-blue-200 text-sm outline-none focus:bg-white/20"
                  />
                  <input
                    value={edit.phone_number}
                    onChange={(e) => setEdit({ ...edit, phone_number: e.target.value })}
                    placeholder="Phone"
                    className="w-full bg-white/10 border border-white/20 rounded-lg px-3 py-2 text-white placeholder-blue-200 text-sm font-mono outline-none focus:bg-white/20"
                  />
                  <textarea rows={2}
                    value={edit.address}
                    onChange={(e) => setEdit({ ...edit, address: e.target.value })}
                    placeholder="Address"
                    className="resize-none w-full bg-white/10 border border-white/20 rounded-lg px-3 py-2 text-white placeholder-blue-200 text-sm outline-none focus:bg-white/20"
                  />
                  <div className="bg-white rounded-lg p-2 text-gray-900" data-testid="edit-worker-profile">
                    <WorkerProfileFields value={edit} onChange={(patch) => setEdit((e) => ({ ...e, ...patch }))} />
                  </div>
                  {/* Wings immediately before Designation - the same combined rows as Add Contact. */}
                  <div className="bg-white rounded-lg p-2 text-gray-900" data-testid="edit-wing-designation">
                    {dwRows ? (
                      <DesignationWingRows rows={dwRows} onChange={setDwRows} designations={designations} wingMaster={wingMaster || []} />
                    ) : <div className="text-xs text-gray-400 px-1 py-2">Loading Wings & Designations…</div>}
                  </div>

                  <div className="pt-1 border-t border-white/15">
                    <div className="text-[11px] uppercase tracking-wide text-blue-200 mb-2 mt-2">Location</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] uppercase tracking-wide text-blue-200 mb-1">Zone</label>
                        <select
                          value={edit.zone_id || ""}
                          onChange={(e) => setEdit({ ...edit, zone_id: e.target.value })}
                          className={editSelectCls}
                        >
                          <option className="text-gray-900" value="">No zone</option>
                          {zones.map((z) => <option key={z.id} value={z.id} className="text-gray-900">{z.name}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] uppercase tracking-wide text-blue-200 mb-1">Lok Sabha</label>
                        <select
                          value={edit.lok_sabha_id || ""}
                          onChange={(e) => setEdit({ ...edit, lok_sabha_id: e.target.value })}
                          className={editSelectCls}
                        >
                          <option className="text-gray-900" value="">No Lok Sabha</option>
                          {editLokSabhas.map((l) => <option key={l.id} value={l.id} className="text-gray-900">{l.name}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] uppercase tracking-wide text-blue-200 mb-1">District</label>
                        <select
                          value={edit.district_id || ""}
                          onChange={(e) => setEdit({ ...edit, district_id: e.target.value, assembly_id: "", ward_name: "" })}
                          className={editSelectCls}
                        >
                          <option className="text-gray-900" value="">No district</option>
                          {districts.map((d) => <option key={d.id} value={d.id} className="text-gray-900">{d.name}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] uppercase tracking-wide text-blue-200 mb-1">Assembly</label>
                        <select
                          value={edit.assembly_id || ""}
                          onChange={(e) => setEdit({ ...edit, assembly_id: e.target.value, ward_name: "" })}
                          data-testid="edit-assembly"
                          disabled={!edit.district_id}
                          className={editSelectCls}
                        >
                          <option className="text-gray-900" value="">{edit.district_id ? "No assembly" : "Pick district first"}</option>
                          {editAssemblies.map((a) => <option key={a.id} value={a.id} className="text-gray-900">{a.name}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] uppercase tracking-wide text-blue-200 mb-1">Block</label>
                        {/* Appears once an Assembly is chosen and lists ONLY that Assembly's Blocks. A block name saved earlier that is
                            not in the master list stays selectable (marked) so it is never lost by just opening the form. */}
                        {edit.assembly_id ? (
                          // "+ Add New Block" / "Edit Block" inside the dropdown (per the user's Block permissions); a saved name
                          // not in the master list stays selectable so it is never lost by just opening the form.
                          <BlockSelect valueKind="name" assemblyId={edit.assembly_id} value={edit.ward_name || ""} testId="edit-block"
                            onChange={(v) => setEdit((e) => ({ ...e, ward_name: v }))} className={`${editSelectCls} [&>option]:text-gray-900`} />
                        ) : (
                          <div className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-blue-200 text-sm" data-testid="edit-block-hint">Select an Assembly first</div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}
              <div className="flex gap-2 mt-6">
                {!editing ? (
                  <>
                    <button onClick={release} className="bg-white/10 hover:bg-white/20 text-white px-4 py-2 rounded-lg text-sm flex items-center gap-2">
                      <X size={16} /> Release (no log)
                    </button>
                    <button onClick={() => setEditing(true)} data-testid="ws-edit" className="bg-white/10 hover:bg-white/20 text-white px-4 py-2 rounded-lg text-sm flex items-center gap-2">
                      <Pencil size={16} /> Edit details
                    </button>
                    <button onClick={() => setShowComplaint(true)} className="bg-[#FCB712] text-[#164FA3] font-bold px-4 py-2 rounded-lg text-sm flex items-center gap-2">
                      <MessageSquare size={16} /> Log Complaint
                    </button>
                  </>
                ) : (
                  <>
                    <button onClick={saveEdit} disabled={editSaving} className="bg-[#FCB712] text-[#164FA3] font-bold px-4 py-2 rounded-lg text-sm disabled:opacity-50">
                      {editSaving ? "Saving…" : "Save changes"}
                    </button>
                    <button onClick={() => setEditing(false)} className="bg-white/10 hover:bg-white/20 text-white px-4 py-2 rounded-lg text-sm">
                      Cancel
                    </button>
                  </>
                )}
              </div>
            </div>
          </>
        )}

        {/* Permanent Today's Task panel — always visible, reads from My Tasks */}
        <TodaysTaskPanel onLogComplaint={() => setShowComplaint(true)} onVisibleIds={setTodayTaskIds} />

        {active && (
          <>
            {/* Tasks assigned on this contact */}
            {contactOnlyTasks.length > 0 && (
              <div className="bg-white rounded-2xl shadow-sm border border-emerald-200 p-4">
                <div className="flex items-center gap-2 text-emerald-700 mb-3">
                  <ListChecks size={16} />
                  <span className="font-bold text-sm">Assigned tasks for this contact ({contactOnlyTasks.length})</span>
                </div>
                <ul className="space-y-2">
                  {contactOnlyTasks.map((t) => (
                    <li key={t.id} className="flex items-start justify-between gap-3 border border-gray-100 rounded-xl p-3">
                      <div className="flex-1 min-w-0">
                        <div className="font-medium text-gray-900 text-sm break-words">
                          {t.title}
                          <span className={`ml-2 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${
                            t.priority === "urgent" ? "bg-red-100 text-red-700" :
                            t.priority === "high" ? "bg-orange-100 text-orange-700" :
                            t.priority === "medium" ? "bg-amber-100 text-amber-700" : "bg-gray-100 text-gray-600"
                          }`}>{t.priority}</span>
                        </div>
                        {t.deadline && <div className="text-[11px] text-gray-400 mt-0.5">Due {t.deadline.slice(0, 10)}</div>}
                        {t.assignee_name && <div className="text-[11px] text-gray-400 mt-0.5">Assigned to {t.assignee_name}</div>}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {["pending", "in_progress", "completed"].map((s) => (
                          <button
                            key={s}
                            onClick={() => setTaskStatus(t.id, s)}
                            className={`text-[10px] font-semibold uppercase px-2 py-1 rounded-lg ${
                              t.status === s
                                ? s === "completed" ? "bg-emerald-600 text-white" : s === "in_progress" ? "bg-[#164FA3] text-white" : "bg-gray-600 text-white"
                                : "bg-gray-100 text-gray-500 hover:bg-gray-200"
                            }`}
                          >
                            {s.replace("_", " ")}
                          </button>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Previous attempts history */}
            {history.length > 0 && (
              <div className="bg-white rounded-2xl shadow-sm border border-amber-200">
                <button
                  onClick={() => setHistoryOpen(!historyOpen)}
                  className="w-full p-4 flex items-center justify-between text-left"
                >
                  <div className="flex items-center gap-2 text-amber-700">
                    <History size={16} />
                    <span className="font-bold text-sm">Previous attempts ({history.length})</span>
                  </div>
                  <ChevronRight size={16} className={`text-gray-400 transition-transform ${historyOpen ? "rotate-90" : ""}`} />
                </button>
                {historyOpen && (
                  <div className="border-t border-amber-100 divide-y divide-gray-100 max-h-[280px] overflow-y-auto">
                    {historyLoading ? (
                      <div className="p-4 text-gray-400 text-sm"><Loader2 className="inline animate-spin" /></div>
                    ) : (
                      history.map((h) => (
                        <div key={h.id} className="p-4 text-sm">
                          <div className="flex items-center justify-between mb-1">
                            <span className="font-medium text-gray-900">
                              {new Date(h.called_at).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                            </span>
                            <span className="text-xs text-gray-500">{h.agent_name} · {h.status_name}</span>
                          </div>
                          {h.remarks && <div className="text-gray-600 italic">"{h.remarks}"</div>}
                          <div className="text-xs text-gray-400 mt-1">
                            {h.duration_seconds != null && <span>{formatDurationHrMinSec(h.duration_seconds, "0 Sec")} talk</span>}
                            {h.sentiment && <span> · {memberPickedLabel(h.sentiment) || h.sentiment}</span>}
                            {h.is_follow_up_required && h.follow_up_date && <span> · follow-up scheduled {h.follow_up_date.slice(0, 10)}{h.follow_up_time ? ` ${String(h.follow_up_time).slice(0, 5)}` : ""}</span>}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Outcome form */}
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
              <div className="flex items-center justify-between mb-4 gap-2 flex-wrap">
                <h3 className="font-bold text-gray-900 flex items-center gap-2"><Square size={16} /> Log Outcome</h3>
                <div className="flex items-center gap-2">
                  {/* Worker Status — how active THIS worker is (Active / Very Active /
                      Average / Not Active). Stored on the contact row and shown on the
                      Active Workers page. Separate from the Calling Status below and
                      from the caller's own "My Active Status". */}
                  <label className="inline-flex items-center gap-1.5 text-xs" title={workerStatus ? `Worker status: ${ACTIVE_STATUS_LABEL[workerStatus]}` : "Worker status not set yet"}>
                    <span className="font-semibold uppercase tracking-wide text-gray-400">Worker Status</span>
                    <select
                      value={workerStatus || ""}
                      onChange={(e) => updateWorkerStatus(e.target.value)}
                      disabled={savingWorkerStatus}
                      aria-label="Worker status"
                      className={`text-xs font-semibold rounded-lg border px-2 py-1 bg-white outline-none focus:ring-2 focus:ring-[#164FA3] disabled:opacity-60 ${workerStatus ? "border-gray-300 text-gray-800" : "border-gray-200 text-gray-400"}`}
                    >
                      <option value="" disabled>Not set</option>
                      {ACTIVE_STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </label>
                  <button onClick={() => setReportOpen((o) => !o)} className="flex items-center gap-1.5 text-xs font-semibold text-amber-600 hover:bg-amber-50 px-2.5 py-1.5 rounded-lg">
                    <Flag size={13} /> Report number issue
                  </button>
                </div>
              </div>

              {reportOpen && (
                <div className="mb-4 p-4 bg-amber-50 border border-amber-100 rounded-xl space-y-2.5">
                  {reportDone ? (
                    <div className="flex items-center gap-2 text-emerald-700 text-sm font-semibold py-1"><Check size={16} /> Reported — a supervisor will review it.</div>
                  ) : (
                    <>
                      <div className="text-xs font-semibold text-amber-800 uppercase tracking-wide">Send this number for correction</div>
                      <div className="flex gap-2">
                        {[["wrong_number", "Wrong Number"], ["switched_off", "Switched Off"]].map(([v, label]) => (
                          <button key={v} type="button" onClick={() => setReportReason(v)}
                            className={`flex-1 h-9 rounded-lg text-xs font-semibold border ${reportReason === v ? "bg-amber-500 text-white border-amber-500" : "bg-white text-gray-600 border-gray-200"}`}>
                            {label}
                          </button>
                        ))}
                      </div>
                      <textarea value={reportNote} onChange={(e) => setReportNote(e.target.value)} placeholder="Note (optional)" rows={2} className={`${inputCls} resize-none`} />
                      {reportErr && <div className="text-xs text-red-600">{reportErr}</div>}
                      <button onClick={submitReport} disabled={reportSaving} className="w-full h-9 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-sm font-semibold disabled:opacity-50 flex items-center justify-center gap-1.5">
                        {reportSaving ? <Loader2 size={14} className="animate-spin" /> : <Flag size={14} />}
                        {reportSaving ? "Sending…" : "Send for review"}
                      </button>
                    </>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Sentiment only makes sense for a connected call, so it shows
                    only when the status is "Phone Picked". For every other
                    status the field is hidden and Status takes the full width. */}
                {(() => {
                  const isPicked = statuses.find((s) => String(s.id) === String(form.status_id))?.name === "Phone Picked";
                  const isWrongNum = statuses.find((s) => String(s.id) === String(form.status_id))?.name === "Wrong Number";
                  return (
                    <>
                      <Field label="Status *" className={isPicked || isWrongNum ? "" : "md:col-span-2"}>
                        <select
                          value={form.status_id}
                          onChange={(e) => {
                            const picked = statuses.find((s) => String(s.id) === String(e.target.value))?.name === "Phone Picked";
                            // Reset sentiment whenever the status is not Phone Picked.
                            // A Member's follow-up exists only for Not Picked / Not in Service / Switched Off / Incoming Off: moving to any other
                            // status (e.g. Phone Picked -> Active) drops the date/time chosen under the previous one, so no hidden value is left behind.
                            const nextName = statuses.find((s) => String(s.id) === String(e.target.value))?.name;
                            const keepFu = !isMember || MEMBER_FOLLOWUP_STATUSES.includes(nextName);
                            setForm({ ...form, status_id: e.target.value, sentiment: picked ? form.sentiment : "", member_pp: "", wrong_number_reason: "",
                              ...(keepFu ? {} : { is_follow_up_required: false, follow_up_date: "", follow_up_time: "" }) });
                          }}
                          className={inputCls}
                          data-testid="ws-status"
                        >
                          <option value="">Select…</option>
                          {statuses.filter((s) => isMember ? !MEMBER_HIDDEN_STATUSES.includes(s.name) : !MEMBER_ONLY_STATUSES.includes(s.name)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                      </Field>
                      {isPicked && isMember && (
                        <Field label="Phone Picked *">
                          <select value={form.member_pp} onChange={(e) => setForm({ ...form, member_pp: e.target.value, sentiment: "" })} className={inputCls} data-testid="member-pp">
                            <option value="">Select…</option>
                            <option value="active">Active</option>
                            <option value="not_active">Not Active</option>
                          </select>
                        </Field>
                      )}
                      {isPicked && isMember && form.member_pp === "not_active" && (
                        <Field label="Not Active - reason *">
                          <select value={form.sentiment} onChange={(e) => setForm({ ...form, sentiment: e.target.value })} className={inputCls} data-testid="member-notactive">
                            <option value="">Select…</option>
                            {MEMBER_PICKED.filter((o) => o.value !== "active").map((o) => <option key={o.value} value={o.value}>{o.label.replace("Not Active · ", "")}</option>)}
                          </select>
                        </Field>
                      )}
                      {isPicked && !isMember && (
                        <Field label="Sentiment">
                          <select value={form.sentiment} onChange={(e) => setForm({ ...form, sentiment: e.target.value })} className={inputCls} data-testid="regular-sentiment">
                            <option value="">Select…</option>
                            <option value="positive">Positive</option>
                            <option value="neutral">Neutral</option>
                            <option value="negative">Negative</option>
                          </select>
                        </Field>
                      )}
                      {isWrongNum && (
                        <Field label="Reason">
                          <select value={form.wrong_number_reason} onChange={(e) => setForm({ ...form, wrong_number_reason: e.target.value })} className={inputCls} data-testid="wrong-number-reason">
                            <option value="">Select reason (optional)…</option>
                            {(isMember ? MEMBER_WRONG_REASONS : WRONG_NUMBER_REASONS).map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                          </select>
                        </Field>
                      )}
                    </>
                  );
                })()}
                <div className="md:col-span-2">
                  <Field label="Remarks">
                    <textarea rows={3} value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} className={inputCls} placeholder="What did they say?" />
                  </Field>
                </div>
                <div className="md:col-span-2 flex flex-wrap items-end gap-6">
                  {/* Follow-up DATE picker (a Member contact: only for Not Picked / Not in Service / Switched Off / Incoming Off) */}
                  {(!isMember || MEMBER_FOLLOWUP_STATUSES.includes(statuses.find((s) => String(s.id) === String(form.status_id))?.name)) && (<>
                  <div data-testid="followup-date-block">
                    <label className="block text-xs font-semibold text-gray-600 mb-1 uppercase tracking-wide">Follow-up Date (optional)</label>
                    <div className="flex items-center gap-2">
                      <div className="flex items-center gap-2 border border-gray-200 rounded px-2.5 py-1.5 bg-white focus-within:ring-2 focus-within:ring-[#164FA3]">
                        <Calendar size={15} className="text-gray-400 shrink-0" />
                        <input
                          type="date"
                          value={form.follow_up_date}
                          onChange={(e) => setForm({ ...form, follow_up_date: e.target.value, is_follow_up_required: !!e.target.value })}
                          className="text-sm outline-none bg-transparent"
                        />
                      </div>
                      {form.follow_up_date && (
                        <button type="button" onClick={() => setForm({ ...form, follow_up_date: "", follow_up_time: "", is_follow_up_required: false })} className="text-xs text-gray-400 hover:text-gray-700 underline">
                          clear
                        </button>
                      )}
                    </div>
                    <p className="text-[11px] text-gray-400 mt-1">Sets a reminder; leave blank if none needed.</p>
                  </div>
                  {/* Follow-up TIME picker (hour / minute / AM-PM via the native time input) */}
                  <div>
                    <label className="block text-xs font-semibold text-gray-600 mb-1 uppercase tracking-wide">Follow-up Time (optional)</label>
                    <div className={`flex items-center gap-2 border border-gray-200 rounded px-2.5 py-1.5 bg-white focus-within:ring-2 focus-within:ring-[#164FA3] ${!form.follow_up_date ? "opacity-50" : ""}`}>
                      <Clock size={15} className="text-gray-400 shrink-0" />
                      <input
                        type="time"
                        value={form.follow_up_time}
                        onChange={(e) => setForm({ ...form, follow_up_time: e.target.value })}
                        disabled={!form.follow_up_date}
                        title={form.follow_up_date ? "" : "Pick a date first"}
                        className="text-sm outline-none bg-transparent disabled:cursor-not-allowed"
                      />
                    </div>
                    <p className="text-[11px] text-gray-400 mt-1">Defaults to the day's reminder time if blank.</p>
                  </div>
                  </>)}
                  <label className="flex items-center gap-2 text-sm font-medium text-gray-700 pb-1.5">
                    <input type="checkbox" checked={form.is_vip} onChange={(e) => setForm({ ...form, is_vip: e.target.checked })} />
                    VIP
                  </label>
                </div>
              </div>

              <div className="mt-6 flex gap-3 justify-end">
                <button onClick={submit} disabled={submitting} data-testid="ws-save" className="bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white font-bold px-6 py-2.5 rounded-xl">
                  {submitting ? "Saving…" : "Save & Next"}
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {showComplaint && (
        <ComplaintModal
          contact={active}
          districts={districts}
          designations={designations}
          onClose={() => setShowComplaint(false)}
          onSaved={() => { setShowComplaint(false); setMessage("Complaint logged."); }}
        />
      )}

      {showAddContact && (
        // The SAME Add Contact form the admin Contacts page uses (identical fields,
        // validation and payload) — only the destination differs: the submission is
        // added straight to the Contact List (no approval step).
        <AddContactModal
          addUrl="/api/contacts/pending"
          notice="This contact is added straight to the Contact List."
          onClose={() => setShowAddContact(false)}
          onSaved={() => { setShowAddContact(false); setMessage("Contact added to the Contact List."); setSubmissionsKey((k) => k + 1); }}
        />
      )}
    </div>
    </div>
  );
}

// "21 Sep 2026" from a plain YYYY-MM-DD (built from parts → local date, so it
// never shifts a day across timezones).
function fmtFollowUpDate(ymd) {
  if (!ymd) return "";
  const [y, m, d] = String(ymd).split("-").map(Number);
  if (!y || !m || !d) return ymd;
  const dt = new Date(y, m - 1, d);
  if (isNaN(dt.getTime())) return ymd;
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(dt);
}

// Follow-up Calls — the caller's scheduled follow-ups, with a date filter. Default
// (no date) preserves the existing behaviour: the upcoming scheduled follow-ups
// passed in from the queue. Pick a date and it loads ONLY the follow-up calls whose
// stored follow-up date is that exact date (server-side, caller-scoped), timezone-
// safe (DATE columns are plain 'YYYY-MM-DD'). "Show all" clears the filter.
function FollowUpCalls({ scheduled, disabled, onOpen }) {
  const [date, setDate] = useState("");
  const [rows, setRows] = useState(null); // null = not date-filtering
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!date) { setRows(null); setErr(""); setLoading(false); return; }
    let alive = true;
    setLoading(true); setErr("");
    fetch(`/api/workspace/follow-ups?date=${encodeURIComponent(date)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(r)))
      .then((d) => { if (alive) setRows(Array.isArray(d.follow_ups) ? d.follow_ups : []); })
      .catch(() => { if (alive) { setRows([]); setErr("Could not load follow-up calls. Please try again."); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [date]);

  const filtering = !!date;
  const list = filtering ? (rows || []) : (scheduled || []);

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
      <div className="flex items-center justify-between gap-2 mb-2">
        <h3 className="font-bold text-sm text-gray-900 flex items-center gap-2">
          <Calendar size={16} /> Follow-up Calls
        </h3>
        <div className="flex items-center gap-1.5">
          <div className="flex items-center gap-1.5 border border-gray-200 rounded-lg px-2 py-1 bg-white focus-within:ring-2 focus-within:ring-[#164FA3]">
            <Calendar size={14} className="text-gray-400 shrink-0" />
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              aria-label="Filter follow-up calls by date"
              className="text-xs outline-none bg-transparent"
            />
          </div>
          {filtering && (
            <button type="button" onClick={() => setDate("")} className="text-[11px] font-semibold text-gray-500 hover:text-gray-800 underline shrink-0">Show all</button>
          )}
        </div>
      </div>

      {filtering ? (
        <p className="text-[11px] font-semibold text-[#164FA3] mb-2">Selected date: {fmtFollowUpDate(date)}</p>
      ) : (
        <p className="text-[11px] text-gray-400 mb-2">Tap any contact to call back now — logging the call updates the reminder.</p>
      )}

      {loading ? (
        <div className="py-6 flex justify-center"><Loader2 size={20} className="animate-spin text-[#164FA3]" /></div>
      ) : err ? (
        <div className="text-xs text-red-600 py-2">{err}</div>
      ) : list.length === 0 ? (
        <div className="text-gray-400 text-sm py-3">
          {filtering ? "No follow-up calls found for this date." : "No upcoming follow-up calls."}
        </div>
      ) : (
        <ul className="space-y-2 max-h-[240px] overflow-y-auto">
          {list.slice(0, 50).map((c) => (
            <li key={c.id}>
              <button
                disabled={disabled}
                onClick={() => onOpen(c.id, list.slice(0, 50).map((x) => x.id))}
                data-testid={`fu-call-${c.id}`}
                title="Call back now — reopens this contact so you can log the call and update the reminder"
                className="w-full text-left p-3 rounded-lg border border-gray-100 hover:bg-blue-50 disabled:opacity-60 disabled:hover:bg-white"
              >
                <div className="font-medium text-gray-900 text-sm flex items-center gap-1 min-w-0">
                  <span className="truncate">{c.person_name}</span>
                  {c.is_vip ? <Star size={12} className="text-[#FCB712] fill-[#FCB712] shrink-0" /> : null}
                </div>
                <div className="text-xs text-gray-500">{c.phone_number} · {c.district_name || "—"}</div>
                <div className="text-[11px] font-semibold text-[#164FA3] mt-1">Follow up on {c.follow_up_date?.slice(0, 10)}{c.follow_up_time ? ` at ${String(c.follow_up_time).slice(0, 5)}` : ""} · tap to call back</div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// The caller's current assigned task, read from My Tasks. Shows today's pending
// task first, then today's in-progress, then the most recently assigned open
// task. Auto-refreshes so a supervisor-assigned task appears without a reload.
const PRIORITY_BADGE = {
  urgent: "bg-red-100 text-red-700", high: "bg-orange-100 text-orange-700",
  medium: "bg-amber-100 text-amber-700", low: "bg-gray-100 text-gray-600",
};
// "30 Jul 2026 • 05:15 PM" in IST for the task's assignment time.
function fmtTaskAssigned(v) {
  if (!v) return "";
  const d = new Date(v);
  if (isNaN(d.getTime())) return "";
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }).format(d);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: true }).format(d);
  return `${date} • ${time}`;
}

// Today's Tasks — the caller's own assigned tasks that are relevant TODAY:
// open tasks whose date range (start_date … deadline) includes today, plus any
// overdue task (past deadline, not completed). Date-driven from the DB via
// view=mine (server-scoped to this caller — never another caller's tasks).
function TodaysTaskPanel({ onLogComplaint, onVisibleIds }) {
  const [tasks, setTasks] = useState(undefined); // undefined = loading
  const [busy, setBusy] = useState({});
  const today = new Date().toISOString().slice(0, 10);

  async function load() {
    try {
      const r = await fetch("/api/tasks?view=mine", { cache: "no-store" });
      if (!r.ok) { setTasks([]); return; }
      const all = (await r.json()).tasks || [];
      const open = all.filter((t) => t.status === "pending" || t.status === "in_progress");
      const relevant = open.filter((t) => {
        if (t.is_overdue) return true; // keep overdue visible
        const start = t.start_date ? String(t.start_date).slice(0, 10) : null;
        const dl = t.deadline ? String(t.deadline).slice(0, 10) : null;
        const afterStart = !start || start <= today;
        const beforeEnd = !dl || dl >= today;
        return afterStart && beforeEnd; // active date range includes today
      });
      relevant.sort((a, b) =>
        (b.is_overdue - a.is_overdue) || (b.due_today - a.due_today) ||
        String(a.deadline || "9999-12-31").localeCompare(String(b.deadline || "9999-12-31"))
      );
      // one entry per task id (a repeated load can never list the same task twice)
      const uniq = [...new Map(relevant.map((t) => [t.id, t])).values()];
      setTasks(uniq); onVisibleIds?.(uniq.map((t) => t.id));
    } catch { setTasks([]); }
  }
  useEffect(() => {
    load();
    const iv = setInterval(load, 25000);
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => { clearInterval(iv); window.removeEventListener("focus", onFocus); };
  }, []);

  async function setStatus(id, s) {
    setBusy((b) => ({ ...b, [id]: true }));
    await fetch(`/api/tasks/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: s }) }).catch(() => {});
    await load();
    setBusy((b) => ({ ...b, [id]: false }));
  }

  const todayLabel = new Date().toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short" });

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <h3 className="font-bold text-gray-900 flex items-center gap-2"><ListChecks size={16} className="text-[#164FA3]" /> Today's Tasks</h3>
          <span className="text-[11px] font-medium text-gray-400">Today, {todayLabel}</span>
        </div>
        {Array.isArray(tasks) && tasks.length > 0 && <span className="text-[11px] font-semibold px-2 py-1 rounded-full bg-blue-100 text-blue-700">{tasks.length}</span>}
      </div>

      {tasks === undefined ? (
        <div className="space-y-2.5 py-1">
          {[0, 1].map((i) => <div key={i} className="h-16 rounded-xl bg-gray-100 animate-pulse" />)}
        </div>
      ) : tasks.length === 0 ? (
        <div className="text-center py-6">
          <CheckCircle2 size={26} className="mx-auto text-emerald-400 mb-2" />
          <div className="font-semibold text-gray-700 text-sm">You&apos;re all caught up for today.</div>
          <p className="text-xs text-gray-400 mt-0.5">No tasks are scheduled for today.</p>
        </div>
      ) : (
        <div className="space-y-3 max-h-[440px] overflow-y-auto">
          {tasks.map((t) => (
            <div key={t.id} className={`border rounded-xl p-3 ${t.is_overdue ? "border-red-200 bg-red-50/40" : "border-gray-100"}`}>
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold text-gray-900 text-sm min-w-0 truncate">{t.title}</div>
                <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${PRIORITY_BADGE[t.priority] || "bg-gray-100 text-gray-600"}`}>{t.priority}</span>
              </div>
              <div className="flex items-center gap-1.5 mt-1 mb-2 flex-wrap">
                {t.is_overdue ? <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">OVERDUE</span>
                  : t.due_today ? <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">DUE TODAY</span> : null}
                {t.subtask_total > 0 && <span className="text-[11px] text-gray-500">{t.subtask_done}/{t.subtask_total} completed</span>}
                {t.created_by_name && <span className="text-[11px] text-gray-400">· by {t.created_by_name}</span>}
              </div>
              {t.subtask_total > 0 ? (
                <SubtaskChecklist compact subtasks={t.subtasks} onProgress={(done, total, status) => { if (status === "completed") setTimeout(load, 600); }} />
              ) : (
                <div className="flex flex-wrap gap-2">
                  {t.status === "pending" && <button onClick={() => setStatus(t.id, "in_progress")} disabled={busy[t.id]} className="text-xs font-semibold border border-[#164FA3]/30 text-[#164FA3] px-3 py-1.5 rounded-lg hover:bg-blue-50 disabled:opacity-50">Start Task</button>}
                  <button onClick={() => setStatus(t.id, "completed")} disabled={busy[t.id]} className="text-xs font-semibold border border-emerald-200 text-emerald-700 px-3 py-1.5 rounded-lg hover:bg-emerald-50 disabled:opacity-50">Complete Task</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="mt-4 pt-3 border-t border-gray-100 text-center">
        <button onClick={onLogComplaint} className="inline-flex items-center gap-2 text-sm font-semibold text-[#164FA3] hover:underline">
          <MessageSquare size={15} /> Log Complaint
        </button>
      </div>
    </div>
  );
}

// Today's calling progress grouped by call OUTCOME (not by date). Each row shows
// the status, a colored progress bar (count ÷ total), and the live count. Counts
// come from a single aggregated query and refresh whenever a call is logged
// (refreshKey bumps). Follows the caller's day in the application timezone.
const OUTCOME_ROWS = [
  { key: "connected", label: "Phone Picked", color: "#10B981" },
  { key: "no_answer", label: "Not Picked", color: "#3B82F6" },
  { key: "busy", label: "Busy", color: "#8B5CF6" },
  { key: "switched_off", label: "Switched Off", color: "#0EA5E9" },
  { key: "wrong_number", label: "Wrong Number", color: "#6B7280" },
  { key: "rejected", label: "Rude / Rejected", color: "#EF4444" },
  { key: "follow_up", label: "Follow-up", color: "#FCB712" },
];

function ProgressPanel({ refreshKey = 0 }) {
  const [data, setData] = useState({ total_calls: 0, outcomes: {} });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    fetch(`/api/workspace/progress`)
      .then((r) => r.json())
      .then((d) => setData({ total_calls: d.total_calls || 0, outcomes: d.outcomes || {} }))
      .finally(() => setLoading(false));
  }, [refreshKey]);

  const total = Number(data.total_calls) || 0;

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-bold text-sm text-gray-900 flex items-center gap-2">
          <History size={16} /> Your Progress
        </h3>
        <span className="text-xs text-gray-500">Today</span>
      </div>

      {loading ? (
        <div className="text-gray-400 text-sm">Loading…</div>
      ) : total === 0 ? (
        <div className="text-gray-400 text-sm py-2">No progress available for selected period.</div>
      ) : (
        <>
          <div className="text-sm font-semibold text-gray-900 mb-3">
            Total Calls : <span className="text-[#164FA3]">{total.toLocaleString()}</span>
          </div>
          <ul className="space-y-2.5">
            {OUTCOME_ROWS.map((row) => {
              const count = Number(data.outcomes[row.key]) || 0;
              const pct = total > 0 ? (count / total) * 100 : 0;
              return (
                <li key={row.key} className="text-sm">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-gray-600 text-xs font-medium">{row.label}</span>
                    <span className="font-semibold text-gray-900 text-xs">{count.toLocaleString()}</span>
                  </div>
                  <div className="bg-gray-100 rounded-full h-2.5 overflow-hidden">
                    <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, backgroundColor: row.color }} />
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <p className="text-[11px] text-gray-400 mt-3">Completed contacts don't reappear — start your next call to resume where you left off.</p>
    </div>
  );
}

// Quick complaint capture — prefilled from the contact the caller is talking to.

function ComplaintModal({ contact, districts, designations = [], onClose, onSaved }) {
  const [form, setForm] = useState({
    citizen_name: contact?.person_name || "",
    citizen_phone: contact?.phone_number || "",
    description: "",
    district_id: contact?.district_id || "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Designation is READ-ONLY here: it is the designation of the contact being
  // called, never typed or picked. It follows the contact automatically and is
  // cleared when there is no contact or the phone no longer belongs to it. The
  // server re-derives it from the contact record (client values are ignored).
  const last10 = (v) => String(v || "").replace(/\D/g, "").slice(-10);
  const linked = contact?.id && last10(form.citizen_phone) && last10(form.citizen_phone) === last10(contact.phone_number);
  const designationName = linked && contact.designation_id
    ? designations.find((d) => String(d.id) === String(contact.designation_id))?.name || ""
    : "";

  async function save() {
    setSaving(true); setError("");
    const { citizen_name, citizen_phone, description, district_id } = form;
    const r = await fetch("/api/complaints", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ citizen_name, citizen_phone, description, district_id, contact_id: linked ? contact.id : undefined, designation_from_contact: true }),
    });
    if (r.ok) { onSaved(); return; }
    const d = await r.json().catch(() => ({}));
    setError(d.message || "Failed to log complaint");
    setSaving(false);
  }

  const inp = "w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]";
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold text-gray-900">Log Complaint</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
        </div>
        {error && <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg p-2 text-sm">{error}</div>}
        <input className={inp} placeholder="Citizen name *" value={form.citizen_name} onChange={(e) => setForm({ ...form, citizen_name: e.target.value })} />
        <input className={inp} placeholder="Phone" value={form.citizen_phone} onChange={(e) => setForm({ ...form, citizen_phone: e.target.value })} />
        {/* Designation — display only, fetched from the contact record. */}
        <div data-testid="complaint-designation" role="textbox" aria-readonly="true" aria-label="Designation" title="Fetched from the contact record — not editable here"
          className="w-full border border-gray-200 bg-gray-50 rounded-lg px-3 py-2 text-sm text-gray-700 cursor-not-allowed select-text">
          <span className="text-gray-400 text-xs mr-1">Designation:</span>
          {designationName || <span className="text-gray-400">{linked ? "No designation" : "—"}</span>}
        </div>
        <select className={inp} value={form.district_id} onChange={(e) => setForm({ ...form, district_id: e.target.value })}>
          <option value="">District</option>
          {districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <textarea className={inp} rows={3} placeholder="Description — enter complaint details…" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">Cancel</button>
          <button onClick={save} disabled={saving || !form.citizen_name} className="px-4 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white rounded-lg font-semibold">{saving ? "Saving…" : "Log Complaint"}</button>
        </div>
      </div>
    </div>
  );
}

function initialForm() {
  return {
    person_name: "",
    phone_number: "",
    status_id: "",
    sentiment: "",
    member_pp: "",   // Member workflow: Phone Picked -> active | not_active (the Not Active reason goes in `sentiment`)
    wrong_number_reason: "",
    remarks: "",
    is_follow_up_required: false,
    follow_up_date: "",
    follow_up_time: "",
    is_vip: false,
  };
}

// Blank state for the inline contact editor — every detail a caller may change.
function initialEdit() {
  return {
    person_name: "", phone_number: "", address: "", designation_id: "",
    zone_id: "", lok_sabha_id: "", district_id: "", assembly_id: "", ward_name: "",
  };
}

// Shared styling for the on-call edit form's selects (dark card, light popup).
const editSelectCls = "w-full bg-white/10 border border-white/20 rounded-lg px-3 py-2 text-white text-sm outline-none focus:bg-white/20 disabled:opacity-50 disabled:cursor-not-allowed";

function fmtTime(s) {
  if (s == null) return "—";
  // Never render a negative/NaN duration — a bad value shows as 00:00.
  let n = Math.floor(Number(s));
  if (!Number.isFinite(n) || n < 0) n = 0;
  const m = Math.floor(n / 60).toString().padStart(2, "0");
  const sec = (n % 60).toString().padStart(2, "0");
  return `${m}:${sec}`;
}

const inputCls = "w-full bg-gray-50 border border-gray-200 text-gray-900 h-10 rounded-lg px-3 focus:ring-2 focus:ring-[#FCB712] outline-none";

function Field({ label, children, className = "" }) {
  return (
    <div className={className}>
      <label className="block text-xs font-semibold text-gray-600 mb-1 uppercase tracking-wide">{label}</label>
      {children}
    </div>
  );
}

// The contacts this user ADDED (Add Contact). There is no approval step: each one is in the Contact List the moment it is saved,
// and the user can open it here to edit it (the same edit form as "Edit in Workspace"). Records from before approval was removed
// that a reviewer had rejected, or that repeated a number already in the list, are shown as such (they are kept, not listed).
function MySubmittedContacts({ refreshKey }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    let alive = true;
    fetch("/api/contacts/pending?mine=1", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { contacts: [] }))
      .then((d) => { if (alive) setRows(d.contacts || []); })
      .catch(() => { if (alive) setRows([]); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [refreshKey]);
  if (!loading && rows.length === 0) return null;
  const live = (c) => !c.approval_status || c.approval_status === "approved";
  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5" data-testid="my-added-contacts">
      <button type="button" onClick={() => setOpen((o) => !o)} className="w-full flex items-center justify-between">
        <h3 className="font-bold text-sm text-gray-900 flex items-center gap-2"><Plus size={16} /> Contacts I added</h3>
        <span className="text-xs text-gray-500">{rows.length} · {open ? "hide" : "show"}</span>
      </button>
      {open && (
        <ul className="mt-3 space-y-2 max-h-[240px] overflow-y-auto">
          {loading ? <li className="text-sm text-gray-400">Loading…</li> : rows.map((c) => (
            <li key={c.id} className="p-3 rounded-lg border border-gray-100" data-testid="my-added-row">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium text-gray-900 text-sm truncate">{c.person_name}</div>
                  <div className="text-xs text-gray-500">{c.phone_number}{c.designation_names ? ` · ${c.designation_names}` : ""}</div>
                </div>
                {live(c) ? (
                  <a href={`/dashboard/workspace?contact_id=${c.id}`} data-testid="my-added-edit"
                    className="shrink-0 text-[11px] font-semibold px-2 py-1 rounded-md border border-[#164FA3]/30 text-[#164FA3] hover:bg-blue-50">Edit</a>
                ) : (
                  <span className="shrink-0 text-[11px] font-semibold px-2 py-0.5 rounded-md border bg-gray-50 text-gray-600 border-gray-200">Not in Contact List</span>
                )}
              </div>
              {c.approval_status === "rejected" && (
                <div className="text-[11px] text-gray-600 mt-1">Turned down before approval was removed{c.rejection_reason ? `: ${c.rejection_reason}` : ""}. Add this number again to bring it back.</div>
              )}
              {c.approval_status === "duplicate" && (
                <div className="text-[11px] text-gray-600 mt-1">This number is already in the Contact List as another record, so this one was not added again.</div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
