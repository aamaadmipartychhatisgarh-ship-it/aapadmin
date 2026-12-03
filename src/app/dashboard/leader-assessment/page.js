"use client";

import { useState, useEffect, useCallback, useMemo, useRef, Fragment } from "react";
import SupervisorGuard from "@/components/SupervisorGuard";
import ProfilePhoto from "@/components/ProfilePhoto";
import Avatar, { initialsOf } from "@/components/Avatar";
import PartySelect, { usePartyMaster, PartyLogo, PartyBadge, partyLogoFor } from "@/components/PartySelect";
import FilterMultiSelect from "@/components/FilterMultiSelect";
import ColumnPicker, { exportColumnsParam, hasNoColumns, NO_COLUMNS_MESSAGE } from "@/components/ColumnPicker";
import { MLA_EXPORT_COLUMNS, CANDIDATE_EXPORT_COLUMNS } from "@/lib/leaderAssessmentColumns";
import { MLA_PROFILE_SECTIONS, EMPTY_MLA_PROFILE } from "@/lib/mlaProfileFields";
import { ASSEMBLY_CATEGORY_LABEL } from "@/lib/assemblyCategoryOptions";
import { usePageAccess } from "@/components/usePageAccess";
import CommonPrintButton from "@/components/common/CommonPrintButton";
import CommonPDFExportButton from "@/components/common/CommonPDFExportButton";
import {
  LayoutDashboard, Building2, UserSquare2, Users, ClipboardCheck,
  BarChart3, Brain, Plus, Pencil, Trash2, X, Loader2, Trophy, Medal, Award,
  CheckCircle2, AlertCircle, MapPin, Phone, Calendar, Wallet,
  Target, ShieldAlert, Star, Vote, Search, ChevronDown, ChevronUp,
  Database, Power, Check, Printer, Flag, FileText,
  Upload, Download, FileSpreadsheet, AlertTriangle,
  Share2,
} from "lucide-react";
import { shareGenerated, offerFile, printRegionPdf, responseToFile } from "@/components/pdfShare/fileShare";

// 10 assessment parameters (keys match the DB columns / API). Each is scored /10
// → a 100-point total.
const PARAMS = [
  { key: "s_nature", label: "Candidate Nature" },
  { key: "s_hardworker", label: "Hard Worker" },
  { key: "s_financial", label: "Financial Condition" },
  { key: "s_political", label: "Political Knowledge" },
  { key: "s_public_reach", label: "Public Reach / Pakad" },
  { key: "s_social_reach", label: "Social / Samajik Reach" },
  { key: "s_personality", label: "Personality" },
  { key: "s_organization", label: "Organizational Strength / Sangathan Mein Pakad" },
  { key: "s_winning", label: "Election Winning Ability" },
  { key: "s_acceptability", label: "Public Acceptability" },
];
// Scores are whole numbers 1–10 (10 params → max 100). 0/blank means "not yet
// scored" and is allowed; a real score is clamped into 1..10.
const SCORE_MIN = 1;
const SCORE_MAX = 10;

const TABS = [
  { key: "overview", label: "Overview", icon: LayoutDashboard, scoped: false },
  // The "MLA Profile" tab was REMOVED: its whole section (party-wise MLAs, search, the MLA table, Create MLA Profile, Photo Audit,
  // Columns, Export) now renders inside Overview, below the Assemblies list — same component (MlaManager), same permission
  // (la_mla_profile). An old ?tab=mla link opens Overview at that section.
  // Vote-only comparison of the current MLA vs the AAP candidate, per assembly.
  { key: "comparison", label: "Results", icon: BarChart3, scoped: false },
  { key: "candidates", label: "AAP Candidates", icon: Users, scoped: false },
  // Caste Master and Voter Master (Polling Station Master) were MOVED to
  // Administration → they are no longer tabs here. The CasteMaster / PollingMaster
  // components are still defined in this file and exported for that page to reuse
  // (one implementation, no duplication).
  // The standalone "Political Analysis" tab was removed — its full functionality
  // (Top Reasons / Strengths / Weaknesses + Assembly Social Profile) lives in the
  // Full View modal (AssemblyFullView → AnalysisTab). Nothing was deleted.
];

const inp = "w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white outline-none focus:ring-2 focus:ring-[#164FA3]/40";
const lbl = "block text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-1";

// Labeled text input for the Leader Assessment forms. Defined at MODULE level so
// its component identity is STABLE across renders. The previous helper was
// declared inside each form component (`const F = …`), so every keystroke made a
// brand-new component type → React remounted the <input> → focus was lost after
// one character. Value/onChange are passed in (controlled) so the element itself
// is reconciled in place, preserving focus and cursor position.
function Field({ label, type = "text", full, value, onChange, error }) {
  return (
    <div className={full ? "col-span-2" : ""}>
      <span className={lbl}>{label}</span>
      <input type={type} className={`${inp} ${error ? "border-red-400 focus:ring-red-200" : ""}`} value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
      {error && <span className="text-[11px] text-red-500 mt-0.5 block">{error}</span>}
    </div>
  );
}
// Passport-ratio (3:4 portrait) profile photo used for the MLA and every
// candidate in the Full View. Reuses the shared initials/placeholder logic so a
// missing photo shows a clean placeholder (never a broken image); object-cover
// keeps the aspect ratio without stretching or distorting the image. `w` is the
// width in px; height is derived to keep a consistent passport ratio everywhere.
function PassportPhoto({ name, src, w = 64, className = "" }) {
  const h = Math.round((w * 4) / 3);
  const [errored, setErrored] = useState(false);
  useEffect(() => { setErrored(false); }, [src]);
  const ini = initialsOf(name);
  const showImg = src && !errored;
  return (
    <div style={{ width: w, height: h }} className={`rounded-lg overflow-hidden border border-gray-200 bg-[#164FA3]/10 flex items-center justify-center shrink-0 ${className}`}>
      {showImg ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={name || "photo"} loading="lazy" decoding="async" onError={() => setErrored(true)} className="w-full h-full object-cover" />
      ) : ini ? (
        <span className="font-bold text-[#164FA3] leading-none" style={{ fontSize: Math.round(w * 0.4) }}>{ini}</span>
      ) : (
        <UserSquare2 size={Math.round(w * 0.5)} className="text-[#164FA3]" />
      )}
    </div>
  );
}

const RANK_ICON = [Trophy, Medal, Award];
const RANK_COLOR = ["text-[#FCB712]", "text-gray-400", "text-amber-700"];
const nfmt = (v) => (v == null || v === "" ? null : Number(v).toLocaleString("en-IN"));
function fmtDate(v) {
  if (!v) return "—";
  const d = new Date(v);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

async function api(url, opts) {
  const r = await fetch(url, { cache: "no-store", ...opts });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.message || "Request failed");
  return data;
}

// Load master `locations` of one type, optionally as the children of one or more
// selected parents — the SAME endpoint + cascade the Contacts / Reports geo
// filters use, so the Comparison filters resolve identical options. Failures
// resolve to [] so a filter never hard-fails the page.
async function fetchLocations(type, parentIds) {
  try {
    if (!parentIds || parentIds.length === 0) {
      const d = await fetch(`/api/locations?type=${type}`, { cache: "no-store" }).then((r) => r.json()).catch(() => ({}));
      return d.locations || [];
    }
    const lists = await Promise.all(
      parentIds.map((id) =>
        fetch(`/api/locations?parent_id=${id}`, { cache: "no-store" })
          .then((r) => r.json()).then((d) => d.locations || []).catch(() => [])
      )
    );
    const merged = new Map();
    for (const list of lists) for (const loc of list) if (loc.type === type) merged.set(loc.id, loc);
    // Lok Sabha follows its stored master sequence; other types (no sort_order)
    // stay alphabetical via the name fallback.
    return [...merged.values()].sort((a, b) => {
      const ao = a.sort_order, bo = b.sort_order;
      if (ao != null && bo != null && ao !== bo) return ao - bo;
      if (ao != null && bo == null) return -1;
      if (ao == null && bo != null) return 1;
      return String(a.name).localeCompare(String(b.name));
    });
  } catch { return []; }
}

// Load a same-origin photo URL and return a JPEG data URI via canvas, so the
// EXACT photo shown in the app can be embedded in the PDF regardless of its
// stored format — canvas always outputs JPEG, which react-pdf can render (it
// cannot render WEBP). Waits for the image to fully load; resolves null on any
// failure so a missing/blocked photo never breaks the export (the PDF then shows
// an initials placeholder for that record).
function imageToJpegDataUri(url, max = 240) {
  return new Promise((resolve) => {
    if (!url || typeof window === "undefined") return resolve(null);
    const img = new window.Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        if (!w || !h) return resolve(null);
        const scale = Math.min(1, max / Math.max(w, h));
        const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement("canvas");
        canvas.width = cw; canvas.height = ch;
        canvas.getContext("2d").drawImage(img, 0, 0, cw, ch);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      } catch { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}
// Attach a client-rendered JPEG (photo_data) to each row for the PDF export.
async function rowsWithPhotoData(rows) {
  return Promise.all(rows.map(async (r) => ({ ...r, photo_data: r.photo_url ? await imageToJpegDataUri(r.photo_url) : null })));
}

// Active castes from the centralized Caste Master — the SINGLE source for every
// caste/community dropdown (Social Profile, MLA, Candidate). Loaded live, never
// hardcoded, so adding/editing/deleting a caste in Caste Master flows everywhere.
function useActiveCastes() {
  const [castes, setCastes] = useState([]);
  useEffect(() => {
    let alive = true;
    api("/api/leader-assessment/castes?active=1").then((d) => { if (alive) setCastes(d.castes || []); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  return castes;
}

// Designations from the SAME master the Contacts → Designation dropdown uses
// (GET /api/designations → [{ id, name }]). Loaded live, so a designation added
// there automatically appears in Create Candidate too. Read-only here — this
// never changes Contacts' designation behaviour.
function useDesignations() {
  const [designations, setDesignations] = useState([]);
  useEffect(() => {
    let alive = true;
    api("/api/designations").then((d) => { if (alive) setDesignations(d.designations || []); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  return designations;
}

export default function Page() {
  return <SupervisorGuard><Body /></SupervisorGuard>;
}

// A Leader Assessment tab → its Page-Access key. A page-restricted user sees a
// tab only when they hold that key (a module grant covers all of them; a
// sub-section grant covers just that one). Overview maps to the module key, so
// anyone who can open Leader Assessment always sees it.
const LA_TAB_KEY = {
  overview: "leader_assessment",
  mla: "la_mla_profile",
  candidates: "la_aap_candidates",
  comparison: "la_comparison",
};

function Body() {
  // Effective page access — used to gate the tabs for page-restricted users.
  const { pages: accessKeys, restricted } = usePageAccess();
  const effective = new Set(accessKeys || []);
  // Unrestricted (role-based) users see every tab exactly as before; a restricted
  // user sees only the sub-sections they were granted.
  const canTab = (key) => (restricted ? effective.has(LA_TAB_KEY[key]) : true);
  // Overview is shown to anyone granted Overview OR MLA Profile (the MLA section lives inside it now).
  const canSee = (key) => (key === "overview" ? canTab("overview") || canTab("mla") : canTab(key));
  const visibleTabs = TABS.filter((t) => canSee(t.key));

  const [tab, setTab] = useState(() => {
    if (typeof window !== "undefined") {
      const t = new URLSearchParams(window.location.search).get("tab");
      if (t === "mla") return "overview";
      if (TABS.some((x) => x.key === t)) return t;
    }
    return "overview";
  });
  // Keep the active tab valid for this user: if their granted set doesn't include
  // the current tab, fall back to the first tab they can see.
  useEffect(() => {
    if (accessKeys && !canSee(tab) && visibleTabs[0]) setTab(visibleTabs[0].key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessKeys, restricted, tab]);
  // Cross-tab: an "Edit" on the Current MLA in the Comparison table jumps to the
  // MLA Profile tab and opens that assembly's MLA editor (la_assemblies.id).
  const [mlaEditAssembly, setMlaEditAssembly] = useState(null);
  // Bring the MLA section (inside Overview) into view: for an old ?tab=mla link and for an "Edit" from the Results tab.
  const [scrollToMla, setScrollToMla] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab") === "mla");
  useEffect(() => {
    if (!scrollToMla || tab !== "overview") return undefined;
    // Overview content above it loads in after a moment and pushes the section down, so settle the scroll a few times.
    const go = () => document.getElementById("mla-profiles")?.scrollIntoView({ block: "start" });
    const ts = [700, 1800, 3500].map((ms) => setTimeout(go, ms));
    const done = setTimeout(() => setScrollToMla(false), 3600);
    return () => { ts.forEach(clearTimeout); clearTimeout(done); };
  }, [scrollToMla, tab]);
  const [notice, setNotice] = useState("");
  const [err, setErr] = useState("");
  const flash = (m) => { setNotice(m); setErr(""); };
  const fail = (m) => { setErr(m); setNotice(""); };
  useEffect(() => { if (notice || err) { const t = setTimeout(() => { setNotice(""); setErr(""); }, 3500); return () => clearTimeout(t); } }, [notice, err]);

  return (
    <div className="space-y-5 animate-in fade-in duration-500">
      {notice && <Toast kind="ok">{notice}</Toast>}
      {err && <Toast kind="err">{err}</Toast>}

      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-[#164FA3]/10 text-[#164FA3] flex items-center justify-center"><UserSquare2 size={22} /></div>
          <div>
            <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Leader Assessment</h1>
            <p className="text-sm text-gray-500">Assembly-wise MLA & AAP candidate assessment.</p>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-gray-200 -mb-px overflow-x-auto">
        {visibleTabs.map((t) => {
          const Icon = t.icon;
          return (
            <button key={t.key} onClick={() => setTab(t.key)}
              className={`px-3.5 py-2 text-sm font-semibold border-b-2 -mb-px whitespace-nowrap flex items-center gap-1.5 ${tab === t.key ? "border-[#164FA3] text-[#164FA3]" : "border-transparent text-gray-500 hover:text-gray-700"}`}>
              <Icon size={15} /> {t.label}
            </button>
          );
        })}
      </div>

      {tab === "overview" && canTab("overview") && <Overview flash={flash} fail={fail} />}
      {tab === "overview" && canTab("mla") && (
        <div id="mla-profiles" className="scroll-mt-24" data-testid="overview-mla-section">
          <MlaManager flash={flash} fail={fail} editAssemblyId={mlaEditAssembly} onEditConsumed={() => setMlaEditAssembly(null)} />
        </div>
      )}
      {tab === "comparison" && canTab("comparison") && <VoteComparisonTab flash={flash} fail={fail} onEditMla={(assemblyId) => { setMlaEditAssembly(assemblyId); setTab("overview"); setScrollToMla(true); }} />}
      {tab === "candidates" && canTab("candidates") && <CandidatesTab flash={flash} fail={fail} />}
    </div>
  );
}

// --------------------------- shared primitives ----------------------------
function Toast({ kind, children }) {
  return <div className={`fixed top-4 right-4 z-[80] flex items-center gap-2 text-white text-sm font-medium px-4 py-2.5 rounded-lg shadow-lg ${kind === "ok" ? "bg-emerald-600" : "bg-red-600"}`}>{kind === "ok" ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}{children}</div>;
}
function Empty({ msg, action }) {
  return <div className="bg-white rounded-2xl border border-dashed border-gray-200 p-10 text-center"><div className="text-gray-400 text-sm">{msg}</div>{action && <div className="mt-3">{action}</div>}</div>;
}
function LoadingBlock() {
  return <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-10 flex items-center justify-center text-gray-400"><Loader2 className="animate-spin mr-2" size={18} /> Loading…</div>;
}
function ErrorBlock({ msg, onRetry }) {
  return <div className="bg-red-50 border border-red-200 rounded-2xl p-6 text-center"><div className="text-red-700 text-sm font-medium">{msg}</div><button onClick={onRetry} className="mt-2 text-sm font-semibold text-[#164FA3] hover:underline">Retry</button></div>;
}
function Card({ title, icon: Icon, children, right, sub }) {
  return (
    <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5">
      {(title || right) && (
        <div className="flex items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="font-bold text-gray-900 flex items-center gap-2">{Icon && <Icon size={17} className="text-[#164FA3]" />}{title}</h3>
            {sub && <p className="text-xs text-gray-400 mt-0.5">{sub}</p>}
          </div>
          {right}
        </div>
      )}
      {children}
    </div>
  );
}
function OverviewHero({ stats: s, totalAssemblies, children }) {
  const n = (v) => (v != null && v !== "" ? Number(v) : null);
  const pct = (a, b) => (a != null && b ? Math.max(0, Math.min(100, Math.round((a / b) * 100))) : null);
  const mla = n(s?.assemblies_with_mla), cand = n(s?.total_candidates), done = n(s?.assessments_completed), asm = n(s?.total_completed_assemblies);
  const total = totalAssemblies || null;
  const items = [
    { label: "MLA Data", value: mla, icon: UserSquare2, sub: total ? `of ${total} assemblies` : "assemblies with an MLA", pct: pct(mla, total) },
    { label: "Total Candidate", value: cand, icon: Users, sub: "AAP candidates added" },
    { label: "Candidate Assessment Done", value: done, icon: ClipboardCheck, sub: cand ? `of ${cand} candidates` : "complete assessments", pct: pct(done, cand) },
    { label: "Assembly Candidate", value: asm, icon: Building2, sub: total ? `of ${total} complete` : "assemblies complete", pct: pct(asm, total) },
  ];
  return (
    // Not overflow-hidden itself (the assembly search's dropdown must be able to open below the panel) — the glow shapes are
    // clipped by their own layer instead.
    <div className="relative z-10 rounded-3xl shadow-lg text-white" data-testid="la-hero"
      style={{ background: "linear-gradient(135deg, #0f3a7d 0%, #164FA3 55%, #2a6bd1 100%)" }}>
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden rounded-3xl">
        <div className="absolute -top-24 -right-16 w-72 h-72 rounded-full bg-white/10 blur-2xl" />
        <div className="absolute -bottom-28 -left-10 w-80 h-80 rounded-full bg-sky-300/10 blur-3xl" />
      </div>
      <div className="relative p-5 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-white/60">Leader Assessment</div>
            <div className="text-lg sm:text-xl font-bold">Overview at a glance</div>
          </div>
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-white/10 ring-1 ring-white/20">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-pulse" /> Live
          </span>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 rounded-2xl bg-white/[0.07] ring-1 ring-white/15 backdrop-blur-sm">
          {items.map((it, i) => {
            const Icon = it.icon;
            return (
              <div key={it.label} data-testid="la-hero-stat"
                className={`p-4 sm:p-5 min-w-0 border-white/10 ${i % 2 ? "border-l" : ""} ${i === 2 ? "lg:border-l" : ""} ${i >= 2 ? "border-t lg:border-t-0" : ""}`}>
                <div className="flex items-center gap-2 mb-3">
                  <span className="w-8 h-8 rounded-xl bg-white/15 ring-1 ring-white/20 flex items-center justify-center shrink-0"><Icon size={16} /></span>
                  <span className="text-[11px] sm:text-xs font-semibold text-white/75 leading-tight">{it.label}</span>
                </div>
                <div className={`text-3xl sm:text-4xl font-extrabold tracking-tight tabular-nums ${it.value == null ? "text-white/40" : ""}`}>{it.value == null ? "N/A" : it.value.toLocaleString("en-IN")}</div>
                <div className="text-[11px] text-white/60 mt-1 truncate">{it.sub}</div>
                {it.pct != null && (
                  <div className="mt-2.5 flex items-center gap-2">
                    <div className="flex-1 h-1.5 rounded-full bg-white/15 overflow-hidden"><div className="h-full rounded-full bg-gradient-to-r from-emerald-300 to-sky-200" style={{ width: `${it.pct}%` }} /></div>
                    <span className="text-[11px] font-bold text-white/80 tabular-nums">{it.pct}%</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="mt-5">
          <div className="flex items-center gap-2 mb-2 text-sm font-semibold"><Search size={15} className="text-white/80" /> Find an Assembly
            <span className="hidden sm:inline text-xs font-normal text-white/55">· search any assembly by name to load its assessment</span></div>
          <div className="rounded-xl bg-white text-gray-900 shadow-md">{children}</div>
        </div>
      </div>
    </div>
  );
}

function ScoreBar({ value, max = 10, showValue = true }) {
  const v = Number(value) || 0;
  const pct = Math.max(0, Math.min(100, (v / max) * 100));
  const color = pct >= 70 ? "bg-emerald-500" : pct >= 40 ? "bg-[#164FA3]" : "bg-amber-500";
  return (
    <div className="flex items-center gap-2 min-w-[120px]">
      <div className="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden"><div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} /></div>
      {showValue && <span className="text-xs font-semibold text-gray-600 w-10 text-right">{value != null && value !== "" ? `${v}/${max}` : "—"}</span>}
    </div>
  );
}
function SaveBtn({ onClick, saving, label = "Save" }) {
  return <button onClick={onClick} disabled={saving} className="inline-flex items-center gap-1.5 bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white px-3.5 py-2 rounded-lg text-sm font-semibold">{saving ? <Loader2 size={14} className="animate-spin" /> : null} {label}</button>;
}
function AssemblyHeader({ a, status }) {
  const items = [
    ["Total Voters", nfmt(a.total_voters)], ["Male Voters", nfmt(a.male_voters)], ["Female Voters", nfmt(a.female_voters)],
    ["Total Booths", nfmt(a.total_booths)], ["Polling Stations", a.total_polling_stations], ["District", a.district],
    ["Lok Sabha", a.lok_sabha], ["Last Election", a.election_year],
  ];
  return (
    <div className="bg-gradient-to-br from-[#164FA3] to-[#0B3A82] rounded-2xl p-5 text-white shadow-sm">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <div className="text-xs text-white/70 font-medium">विधानसभा</div>
          <h2 className="text-2xl font-bold">{a.name}</h2>
          <div className="text-sm text-white/85 flex items-center gap-2 mt-0.5"><MapPin size={13} /> {a.district || "—"}{a.number ? ` · Seat #${a.number}` : ""}</div>
        </div>
        <span className={`text-xs font-bold px-3 py-1.5 rounded-full ${status.completed ? "bg-emerald-400/25 text-emerald-50" : "bg-white/15 text-white/90"}`}>
          {status.completed ? "● Completed" : "○ Pending"}
        </span>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 mt-4">
        {items.map(([k, v]) => (
          <div key={k} className="bg-white/10 rounded-xl px-3 py-2">
            <div className="text-[11px] text-white/70">{k}</div>
            <div className="font-bold truncate">{v != null && v !== "" ? v : "N/A"}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ------------------------------- OVERVIEW ---------------------------------
function Overview({ flash, fail }) {
  const { byName: partyByName } = usePartyMaster(); // live party logos by name (BUG 28)
  const [data, setData] = useState(null);
  const [assemblies, setAssemblies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pickedId, setPickedId] = useState(null);
  const [openId, setOpenId] = useState(null);       // assembly whose Full View modal is open
  const [dataVersion, setDataVersion] = useState(0); // bumped on any edit so child panels reload
  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    setError("");
    try {
      // Both come straight from Master Data on the backend. On failure we surface
      // an error rather than showing stale/fake/cached assembly data.
      const [ov, asm] = await Promise.all([
        api("/api/leader-assessment/overview"),
        api("/api/leader-assessment/assemblies"),
      ]);
      setData(ov);
      setAssemblies(asm.assemblies || []);
    } catch (e) {
      // On a silent refresh keep the last good data rather than blanking the page.
      if (!silent) { setError(e.message || "Failed to load the overview."); setData(null); setAssemblies([]); }
    } finally { if (!silent) setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  // After any assessment edit: re-pull the overview stats/rankings AND bump the
  // version so the open panel/full-view reload their own bundles — everything
  // updates with no manual refresh.
  const refresh = useCallback(() => { load({ silent: true }); setDataVersion((v) => v + 1); }, [load]);

  // THE single entry point to the one Full Assessment modal (AssemblyFullView).
  // BOTH the Assembly Search panel's "Full View" button AND every Assemblies List
  // "Open" button call this exact function with the assembly's real DB id — so
  // there is only ever one Full View component, one data flow, one popup. Guards
  // a missing/invalid id so a bad row can never open an "undefined" assembly.
  const openAssemblyFullView = useCallback((assemblyId) => {
    const id = Number(assemblyId);
    if (!Number.isInteger(id) || id <= 0) return;
    setOpenId(id);
  }, []);

  // Assemblies list grouped Lok Sabha → District → Assembly (Master hierarchy; Lok Sabha by its Master order then name, District and
  // Assembly by name). Assemblies whose District has no Lok Sabha are kept, under "Lok Sabha not set", last.
  const [lsFilter, setLsFilter] = useState("");
  const lsGroups = useMemo(() => {
    const m = new Map();
    for (const a of assemblies) {
      const key = a.lok_sabha_id != null ? `id:${a.lok_sabha_id}` : a.lok_sabha ? `n:${a.lok_sabha}` : "none";
      if (!m.has(key)) m.set(key, { key, name: a.lok_sabha || "Lok Sabha not set", sort: a.lok_sabha_sort, none: key === "none", items: [] });
      m.get(key).items.push(a);
    }
    const cmp = (x, y) => String(x || "").localeCompare(String(y || ""));
    return [...m.values()].sort((x, y) => (x.none - y.none)
      || ((x.sort ?? 1e9) - (y.sort ?? 1e9)) || cmp(x.name, y.name)).map((g) => {
      const d = new Map();
      for (const a of g.items) { const k = a.district || "District not set"; if (!d.has(k)) d.set(k, []); d.get(k).push(a); }
      const districts = [...d.entries()].sort((x, y) => cmp(x[0], y[0])).map(([name, items]) => ({ name, items: items.sort((x, y) => cmp(x.name, y.name)) }));
      return { key: g.key, name: g.name, none: g.none, count: g.items.length, districts };
    });
  }, [assemblies]);
  useEffect(() => { if (lsFilter && !lsGroups.some((g) => g.key === lsFilter)) setLsFilter(""); }, [lsGroups, lsFilter]);

  const s = data?.stats;
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-end gap-2">
        <CommonPrintButton title="Leader Assessment Overview" />
        <CommonPDFExportButton
          filename="leader-assessment-overview.pdf"
          getPayload={() => ({
            title: "Leader Assessment — Overview",
            subtitle: `${new Date().toLocaleString("en-GB")}`,
            orientation: "landscape",
            sections: [
              {
                title: "Summary",
                columns: [{ header: "Metric", flex: 2 }, { header: "Value", flex: 1, align: "right" }],
                rows: [
                  ["MLA Data", String(s?.assemblies_with_mla ?? "—")],
                  ["Total Candidate", String(s?.total_candidates ?? "—")],
                  ["Candidate Assessment Done", String(s?.assessments_completed ?? "—")],
                  ["Assembly Candidate", String(s?.total_completed_assemblies ?? "—")],
                ],
              },
              {
                title: "Top 10 Ranked Assemblies",
                columns: [{ header: "Rank", flex: 0.5 }, { header: "Assembly", flex: 2 }, { header: "District", flex: 1.5 }, { header: "MLA", flex: 1.8 }, { header: "Score", flex: 0.8, align: "right" }],
                rows: (data?.top_assemblies || []).slice(0, 10).map((r) => [r.rank, r.assembly_name || "—", r.district || "—", r.mla_name || "—", `${r.assembly_score}/100`]),
              },
              {
                title: "Top 10 Ranked Candidates",
                columns: [{ header: "Rank", flex: 0.5 }, { header: "Candidate", flex: 2 }, { header: "Assembly", flex: 1.8 }, { header: "Score", flex: 0.8, align: "right" }],
                rows: (data?.top_candidates || []).slice(0, 10).map((c, i) => [i + 1, c.name || "—", c.assembly_name || "—", `${c.total}/100`]),
              },
              {
                title: "Assemblies",
                columns: [
                  { header: "Lok Sabha", flex: 1.3 },
                  { header: "District", flex: 1.3 },
                  { header: "Assembly", flex: 1.6 },
                  { header: "Current MLA", flex: 1.8 },
                  { header: "Candidates", flex: 0.9 },
                  { header: "Top Candidate", flex: 1.8 },
                  { header: "Score", flex: 0.8, align: "right" },
                  { header: "Status", flex: 1 },
                  { header: "Influencer Manager", flex: 1.4 },
                ],
                // Same order as the screen: Lok Sabha → District → Assembly.
                rows: lsGroups.flatMap((g) => g.districts.flatMap((dg) => dg.items.map((a) => [g.name, dg.name, a]))).map(([ls, dist, a]) => [
                  ls,
                  dist,
                  a.name || "—",
                  a.mla_name || "No MLA",
                  `${a.candidate_count ?? 0}/3`,
                  a.top_candidate || "—",
                  a.top_score != null ? `${a.top_score}/100` : "—",
                  a.completed ? "Completed" : "Pending",
                  a.influencer_manager || "—",
                ]),
              },
            ],
          })}
        />
      </div>
      {/* BUG 30 — the two metric cards are the FIRST thing on the dashboard, above
          Find an Assembly. Rendered unconditionally (outside the load/error gate)
          so they appear on initial load; values fill in from `data.stats` when it
          arrives (Stat shows N/A until then). Calculations/counts are UNCHANGED —
          only the position moved. Two rows of two = the two named cards, in order:
            Row 1 — MLA Data · Total Candidate
            Row 2 — Candidate Assessment Done (Assessment) · Assembly Candidate. */}
      {/* TOP SECTION — one premium panel instead of four separate cards + a separate search card: the four Overview figures
          (same values / calculations as before, N/A until loaded) with their progress, and Find an Assembly built into it. */}
      <OverviewHero stats={s} totalAssemblies={assemblies.length}>
        <AssemblyCombobox assemblies={assemblies} value={pickedId} onPick={setPickedId} />
      </OverviewHero>
      {/* Search result / selected assembly — a SEPARATE container directly BELOW
          the Search Card. key={pickedId} cleanly remounts it when another assembly
          is searched, so only the result changes while the card stays put. */}
      {pickedId && <AssemblyAssessmentPanel key={pickedId} assemblyId={pickedId} onOpen={openAssemblyFullView} version={dataVersion} />}

      {/* Only the DATA-DEPENDENT overview content (rankings, stats, assemblies
          list) is gated on load/error — never the Search Card above it. So during
          the initial load, an error, or a refetch, the Search Card remains mounted
          at the very top. */}
      {loading ? <LoadingBlock /> : error ? <ErrorBlock msg={error} onRetry={() => load()} /> : (
      <>
      {/* Top 10 rankings — side-by-side on desktop (LEFT: assemblies, RIGHT:
          candidates), stacked on tablet/mobile. Both ranked by the real
          assessment scores computed on the backend and capped at 10; fewer than
          10 valid records simply show fewer rows. */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* LEFT: Top 10 Ranked Assemblies (by Assembly Score, highest → lowest) */}
        <Card title="Top 10 Ranked Assemblies" icon={Trophy} sub="By Assembly Score = the assembly's top AAP candidate assessment total (highest → lowest).">
          {!(data?.top_assemblies?.length > 0) ? (
            <div className="text-sm text-gray-400">No assemblies have an assessment score yet.</div>
          ) : (
            <div className="space-y-2.5">
              {data.top_assemblies.slice(0, 10).map((r) => (
                <div key={r.assembly_id} onClick={() => setPickedId(r.assembly_id)} className="flex items-center gap-3 cursor-pointer hover:bg-gray-50 rounded-lg -mx-1 px-1 py-1" title="Open this assembly">
                  <span className={`w-6 text-center font-bold shrink-0 ${r.rank <= 3 ? RANK_COLOR[r.rank - 1] : "text-gray-400"}`}>{r.rank}</span>
                  <div className="w-36 min-w-0"><div className="font-semibold text-gray-900 truncate text-sm">{r.assembly_name}</div><div className="text-xs text-gray-400 truncate">{[r.district, r.mla_name].filter(Boolean).join(" · ") || "—"}</div></div>
                  <div className="flex-1 min-w-0"><ScoreBar value={r.assembly_score} max={100} showValue={false} /></div>
                  <span className="font-bold text-[#164FA3] w-16 text-right shrink-0">{r.assembly_score}/100</span>
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* RIGHT: Top 10 Ranked Candidates (by total assessment score) */}
        <Card title="Top 10 Ranked Candidates" icon={Trophy} sub="By total 10-parameter assessment score, 0–100 (highest → lowest).">
          {!(data?.top_candidates?.length > 0) ? (
            <div className="text-sm text-gray-400">No candidates have an assessment score yet.</div>
          ) : (
            <div className="space-y-2.5">
              {data.top_candidates.slice(0, 10).map((c, i) => (
                <div key={c.id} className="flex items-center gap-3">
                  <span className={`w-6 text-center font-bold shrink-0 ${i < 3 ? RANK_COLOR[i] : "text-gray-400"}`}>{i + 1}</span>
                  <div className="w-36 min-w-0"><div className="font-semibold text-gray-900 truncate text-sm">{c.name}</div><div className="text-xs text-gray-400 truncate">{c.assembly_name}</div></div>
                  <div className="flex-1 min-w-0"><ScoreBar value={c.total} max={100} showValue={false} /></div>
                  <span className="font-bold text-[#164FA3] w-16 text-right shrink-0">{c.total}/100</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Overview status cards moved to the TOP of the dashboard (BUG 30) — see the
          two-row Stat grid above Find an Assembly. Counts/logic unchanged. */}

      <Card title="Assemblies" icon={Building2} sub="Grouped Lok Sabha-wise, then District-wise (from Master Data).">
        {assemblies.length === 0 ? <Empty msg="No assemblies yet. Add one on the Assemblies tab." /> : (
          <>
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <select value={lsFilter} onChange={(e) => setLsFilter(e.target.value)} data-testid="la-ls-filter" aria-label="Lok Sabha"
              className={`h-9 px-2 rounded-lg border text-sm bg-white max-w-full ${lsFilter ? "border-[#164FA3] text-[#164FA3] font-semibold" : "border-gray-200 text-gray-700"}`}>
              <option value="">All Lok Sabha</option>
              {lsGroups.map((g) => <option key={g.key} value={g.key}>{g.name} ({g.count})</option>)}
            </select>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-gray-500"><tr>{["Assembly", "Current MLA", "Candidates", "Top Candidate", "Score", "Status", "Influencer Manager"].map((h, i) => <th key={i} className="px-3 py-2.5 font-semibold whitespace-nowrap">{h}</th>)}</tr></thead>
              {lsGroups.filter((g) => !lsFilter || g.key === lsFilter).map((g) => (
              <tbody key={g.key} className="divide-y divide-gray-100" data-testid="la-ls-group">
                <tr className="bg-[#164FA3]/[0.07]"><td colSpan={7} className="px-3 py-2 font-bold text-[#164FA3] text-sm" data-testid="la-ls-heading">{g.none ? g.name : `${g.name} Lok Sabha`} <span className="font-normal text-xs text-gray-500">· {g.count} assembl{g.count === 1 ? "y" : "ies"}</span></td></tr>
                {g.districts.map((dg) => (
                <Fragment key={dg.name}>
                <tr className="bg-gray-50/70"><td colSpan={7} className="px-3 py-1.5 pl-5 text-xs font-semibold text-gray-600 uppercase tracking-wide" data-testid="la-district-heading">{dg.name} District <span className="font-normal normal-case text-gray-400">· {dg.items.length}</span></td></tr>
                {dg.items.map((a) => (
                  // The whole row opens the assembly's full details popup (replaces the "Open" button column).
                  <tr key={a.id} className="hover:bg-blue-50/60 cursor-pointer" data-testid="la-asm-row" title="Click to open full details"
                    tabIndex={0} onClick={() => openAssemblyFullView(a.id)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openAssemblyFullView(a.id); } }}>
                    <td className="px-3 py-2.5"><div className="font-semibold text-gray-900">{a.name}</div><div className="text-xs text-gray-400">{a.district || "—"}</div></td>
                    <td className="px-3 py-2.5 text-gray-700">
                      {a.mla_name ? (
                        <div className="flex items-center gap-2 min-w-0">
                          {/* Order: Party Logo → MLA Photo → MLA Name (party logo
                              resolved live from Party Master by this MLA's party). */}
                          <PartyLogoSlot party={a.mla_party} partyByName={partyByName} size={18} />
                          <Avatar name={a.mla_name} src={a.mla_photo_url} size={30} className="bg-[#164FA3]/10 border border-gray-200 shrink-0" textClassName="text-[#164FA3] text-[10px]" />
                          <span className="truncate">{a.mla_name}</span>
                        </div>
                      ) : <span className="text-gray-300">No MLA</span>}
                    </td>
                    <td className="px-3 py-2.5"><span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{a.candidate_count}/3</span></td>
                    <td className="px-3 py-2.5 text-gray-700">
                      {a.top_candidate ? (
                        <div className="flex items-center gap-2 min-w-0">
                          {/* Order (BUG 28): Party Logo → Candidate Photo → Name */}
                          <PartyLogoSlot party={a.top_candidate_party} partyByName={partyByName} size={18} />
                          <Avatar name={a.top_candidate} src={a.top_candidate_photo_url} size={30} className="bg-[#164FA3]/10 border border-gray-200 shrink-0" textClassName="text-[#164FA3] text-[10px]" /><span className="truncate">{a.top_candidate}</span>
                        </div>
                      ) : <span className="text-gray-300">—</span>}
                    </td>
                    <td className="px-3 py-2.5 font-semibold">{a.top_score != null ? `${a.top_score}/100` : <span className="text-gray-300">—</span>}</td>
                    <td className="px-3 py-2.5">{a.completed
                      ? <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">Completed</span>
                      : <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">Pending</span>}</td>
                    {/* The assembly's Influencer Manager (Influencers → Create Influencer Manager), or "Not assigned". */}
                    <td className="px-3 py-2.5" data-testid="la-asm-influencer-manager">
                      {a.influencer_manager ? (
                        <div className="flex items-center gap-2 min-w-0">
                          <Avatar name={a.influencer_manager} src={a.influencer_manager_photo} size={26} className="bg-emerald-50 border border-gray-200 shrink-0" textClassName="text-emerald-700 text-[10px]" />
                          <span className="truncate text-gray-800">{a.influencer_manager}</span>
                        </div>
                      ) : <span className="text-xs text-gray-300 italic whitespace-nowrap">Not assigned</span>}
                    </td>
                  </tr>
                ))}
                </Fragment>
                ))}
              </tbody>
              ))}
            </table>
          </div>
          </>
        )}
      </Card>
      </>
      )}

      {/* ONE Full View modal for the whole Overview — used identically by the
          Assemblies List "Open" and the Assembly Search panel's "Full View"
          (both just set openId to the real la_assemblies id). key={openId}
          forces a fresh mount per assembly, so switching from Assembly A to B
          never shows A's stale data. Editing inside triggers a silent refresh of
          the stats/rankings + open panel, so every surface updates. */}
      {openId && <AssemblyFullView key={openId} assemblyId={openId} onClose={() => setOpenId(null)} onChange={refresh} flash={flash} fail={fail} />}
    </div>
  );
}

// Searchable assembly picker. Options come ONLY from the master-backed list
// passed in (each carries its real DB id); selecting one calls onPick(id). Filter
// is client-side over the already-loaded list, so it stays instant even with the
// full 90 assemblies, and ids are de-duped defensively.
function AssemblyCombobox({ assemblies, value, onPick }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const selected = assemblies.find((a) => String(a.id) === String(value));
  const seen = new Set();
  const list = assemblies.filter((a) => (seen.has(a.id) ? false : (seen.add(a.id), true)));
  const needle = q.trim().toLowerCase();
  const filtered = needle
    ? list.filter((a) => `${a.name} ${a.district || ""}`.toLowerCase().includes(needle))
    : list;
  return (
    <div className="relative">
      <div className="flex items-center gap-2 border border-gray-200 rounded-xl px-3 py-2.5 bg-white focus-within:ring-2 focus-within:ring-[#164FA3]/40">
        <Search size={16} className="text-gray-400 shrink-0" />
        <input
          value={open ? q : (selected ? `${selected.name}${selected.district ? ` · ${selected.district}` : ""}` : q)}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }}
          onFocus={() => { setOpen(true); setQ(""); }}
          placeholder="Search any assembly by name…"
          className="flex-1 outline-none text-sm bg-transparent text-gray-900"
        />
        {selected && !open && (
          <button onClick={() => { onPick(null); setQ(""); }} className="text-gray-400 hover:text-gray-600" title="Clear"><X size={15} /></button>
        )}
      </div>
      {open && (
        <>
          <div className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
          <div className="absolute z-30 mt-1 w-full bg-white border border-gray-200 rounded-xl shadow-lg max-h-72 overflow-auto">
            {filtered.length === 0 ? (
              <div className="px-3 py-3 text-sm text-gray-400">No assemblies match “{q}”.</div>
            ) : filtered.map((a) => (
              <button
                key={a.id}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { onPick(a.id); setOpen(false); setQ(""); }}
                className={`w-full text-left px-3 py-2 hover:bg-gray-50 text-sm ${String(a.id) === String(value) ? "bg-[#164FA3]/5" : ""}`}
              >
                <span className="font-semibold text-gray-900">{a.name}</span>
                {a.district && <span className="text-gray-400"> · {a.district}</span>}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// Assembly Overview panel for the assembly picked in the search box. Fetches the
// full bundle by the assembly's DB id (loading / error / empty states) and lays
// it out as: LEFT = Top 3 AAP candidates by Total Assessment Score (highest
// first); RIGHT = the sitting MLA. A prominent "Full View" button opens the
// complete assessment.
function AssemblyAssessmentPanel({ assemblyId, onOpen, version }) {
  const { byName: partyByName } = usePartyMaster(); // live party logos by name (BUG 28)
  const [bundle, setBundle] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // `version` is bumped by the parent after any edit, so the panel re-fetches and
  // its Top 3 candidates + MLA score reflect the latest assessment automatically.
  const load = useCallback(async () => {
    // Clear stale data so a previously-selected assembly's overview never lingers
    // while the newly-picked assembly loads.
    setLoading(true); setError(""); setBundle(null);
    try { setBundle(await api(`/api/leader-assessment/assemblies/${assemblyId}`)); }
    catch (e) { setError(e.message || "Failed to load the assessment."); setBundle(null); }
    finally { setLoading(false); }
  }, [assemblyId, version]);
  useEffect(() => { load(); }, [load]);

  if (loading) return <Card title="Assembly Overview" icon={ClipboardCheck}><LoadingBlock /></Card>;
  if (error) return <Card title="Assembly Overview" icon={ClipboardCheck}><ErrorBlock msg={error} onRetry={load} /></Card>;
  if (!bundle?.assembly) return null;
  const { assembly, mla, candidates = [], status } = bundle;
  // Sorted by Total Assessment Score, highest first; take the top 3.
  const top3 = [...candidates].sort((a, b) => b.total - a.total).slice(0, 3);
  const hasAnything = candidates.length > 0 || (mla && mla.name);

  return (
    <>
      <Card
        title={`Assembly Overview · ${assembly.name}`}
        icon={ClipboardCheck}
        sub={[assembly.district, assembly.number ? `Seat #${assembly.number}` : null].filter(Boolean).join(" · ")}
        right={
          <button type="button" onClick={() => onOpen(assembly.id)} className="inline-flex items-center gap-1.5 bg-[#164FA3] hover:bg-blue-800 text-white px-3.5 py-2 rounded-lg text-sm font-semibold">
            <BarChart3 size={16} /> Full View
          </button>
        }
      >
        {!hasAnything ? (
          <Empty
            msg="No assessment recorded for this assembly yet."
            action={<button onClick={() => onOpen(assembly.id)} className="inline-flex items-center gap-1.5 bg-[#164FA3] text-white px-3 py-2 rounded-lg text-sm font-semibold">Start assessing →</button>}
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* LEFT (previously the Candidate position): now the Current Sitting
                MLA of THIS assembly. `mla` is fetched by the selected assembly id,
                so it always belongs to this assembly — never stale from another. */}
            <div>
              <div className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-2">Current Sitting MLA</div>
              {mla && mla.name ? (
                <div className="border border-gray-100 rounded-xl p-4">
                  <div className="flex flex-col items-center text-center">
                    <ProfilePhoto name={mla.name} src={mla.photo_url} size={96} square editable={false} className="bg-[#164FA3]/10 border border-gray-200" textClassName="text-[#164FA3]" />
                    <div className="font-bold text-gray-900 mt-2 truncate max-w-full">{mla.name}</div>
                    <div className="text-[11px] text-emerald-700 font-semibold mt-0.5">Current MLA · {assembly.name}{assembly.district ? ` · ${assembly.district}` : ""}</div>
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 mt-3 text-left">
                    <MlaField label="Age" value={mla.age != null ? String(mla.age) : "—"} />
                    <div className="flex justify-between text-sm gap-2 items-center">
                      <span className="text-gray-400 shrink-0">Party</span>
                      <span className="font-medium text-gray-700 truncate text-right min-w-0"><PartyBadge name={mla.party} /></span>
                    </div>
                    <MlaField label="Caste" value={mla.caste || "—"} />
                    <MlaField label="Criminal Cases" value={mla.criminal_cases != null ? String(mla.criminal_cases) : "—"} />
                    <MlaField label="Net Worth" value={mla.net_worth || "—"} />
                    <MlaField label="Times Won" value={mla.times_won != null ? String(mla.times_won) : "—"} />
                    <MlaField label="Winning Margin" value={mla.competitor_margin != null ? nfmt(mla.competitor_margin) : "—"} />
                    <MlaField label="MLA Score" value={mla.assessment_done ? `${mla.total}/100` : "Not assessed"} accent={mla.assessment_done} />
                  </div>
                </div>
              ) : (
                <div className="border border-dashed border-gray-200 rounded-xl p-6 text-center">
                  <UserSquare2 size={28} className="mx-auto text-gray-300 mb-2" />
                  <div className="text-sm font-medium text-gray-500">MLA Data Not Available</div>
                  <div className="text-[11px] text-gray-400 mt-1">No MLA profile is linked to this assembly yet.</div>
                </div>
              )}
            </div>
            {/* RIGHT (previously the MLA position): now the AAP candidates. This
                search-result card intentionally shows ONLY Age / Caste / Net Worth
                per candidate (fuller details live in the candidate profile / Full
                View). */}
            <div className="lg:col-span-2">
              <div className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-2">Top 3 AAP Candidates</div>
              {top3.length === 0 ? (
                <div className="text-sm text-gray-400">No AAP candidates added yet.</div>
              ) : (
                <div className="space-y-2.5">
                  {top3.map((c, i) => (
                    <div key={c.id} className="flex items-center gap-3 border border-gray-100 rounded-xl p-2.5">
                      <span className={`w-6 text-center font-bold shrink-0 ${i < 3 ? RANK_COLOR[i] : "text-gray-400"}`}>{i + 1}</span>
                      {/* Order (BUG 28): Party Logo → Candidate Photo → Name */}
                      <PartyLogoSlot party={c.party} partyByName={partyByName} size={26} />
                      <ProfilePhoto name={c.name} src={c.photo_url} size={48} editable={false} className="bg-[#164FA3]/10 border border-gray-200 shrink-0" textClassName="text-[#164FA3]" />
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-gray-900 truncate text-sm">{c.name}</div>
                        <div className="text-xs text-gray-500 mt-0.5 flex flex-wrap gap-x-4 gap-y-0.5 items-center">
                          <span>Age: <span className="text-gray-700 font-medium">{c.age != null ? c.age : "—"}</span></span>
                          <span>Caste: <span className="text-gray-700 font-medium">{c.caste || "—"}</span></span>
                          <span>Net Worth: <span className="text-gray-700 font-medium">{c.net_worth || "—"}</span></span>
                        </div>
                      </div>
                      {/* Actual assessment score — the live 10-parameter total
                          (assessmentTotal), the SAME value Rankings / Overview /
                          Full View use. Always shown as a number for consistency;
                          a small "pending" marker flags an incomplete assessment
                          without hiding the score. */}
                      <div className="shrink-0 text-right">
                        <div className="text-base font-bold text-[#164FA3] leading-none">{c.total}<span className="text-gray-400 font-normal text-xs">/100</span></div>
                        {c.assessment_done
                          ? <div className="text-[10px] text-gray-400 mt-0.5">Score</div>
                          : <div className="text-[10px] font-semibold text-amber-600 mt-0.5">pending</div>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Card>
    </>
  );
}

// One label/value row inside the Sitting MLA card.
function MlaField({ label, value, accent }) {
  return (
    <div className="flex justify-between text-sm gap-2">
      <span className="text-gray-400 shrink-0">{label}</span>
      <span className={`font-medium truncate text-right ${accent ? "text-[#164FA3] font-semibold" : "text-gray-700"}`} title={value}>{value}</span>
    </div>
  );
}

// Full View — the COMPLETE assessment of one assembly in a single modal: the
// gradient header, the 10-parameter per-candidate assessment + ranking +
// MLA-vs-AAP + recommendation (ComparisonTab), and the editable Top 3 Reasons /
// Top 5 Strengths / Top 10 Weaknesses + Assembly Social Profile (AnalysisTab).
// Everything is fetched live by the assembly id and re-fetched after any edit.
function AssemblyFullView({ assemblyId, onClose, onChange, flash, fail }) {
  const [bundle, setBundle] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    // Clear the previous assembly's bundle up front so its data can never be
    // shown while the newly-selected assembly loads (no stale A → B carryover).
    setLoading(true); setError(""); setBundle(null);
    try { setBundle(await api(`/api/leader-assessment/assemblies/${assemblyId}`)); }
    catch (e) { setError(e.message || "Failed to load the assessment."); setBundle(null); }
    finally { setLoading(false); }
  }, [assemblyId]);
  useEffect(() => { load(); }, [load]);
  // Any edit inside reloads this modal AND notifies the parent (Overview) so its
  // stats, rankings and open panel refresh too — no manual page refresh.
  const reload = () => { load(); onChange?.(); };
  return (
    <Modal title="Full Assessment" onClose={onClose} size="full" printable>
      {loading ? <LoadingBlock /> : error ? <ErrorBlock msg={error} onRetry={load} /> : bundle?.assembly ? (
        <div className="space-y-5">
          <AssemblyHeader a={bundle.assembly} status={bundle.status} />
          <MlaProfileDetails mla={bundle.mla} assembly={bundle.assembly} />
          {bundle.candidates?.length > 0
            ? <ComparisonTab b={bundle} onChange={reload} flash={flash} fail={fail} />
            : <Empty msg="No AAP candidates yet — add candidates and score them to see the 10-parameter assessment." />}
          <AnalysisTab b={bundle} onChange={reload} flash={flash} fail={fail} />
        </div>
      ) : (
        // Graceful empty state instead of a blank modal when the assembly has no
        // loadable record (e.g. removed from Master Data after the list loaded).
        <Empty msg="This assembly's assessment could not be loaded. It may no longer exist in Master Data." action={<button onClick={load} className="text-sm font-semibold text-[#164FA3] hover:underline">Retry</button>} />
      )}
    </Modal>
  );
}

// The COMPLETE saved MLA Profile of the assembly, inside the Open (Full View)
// modal. Every field comes from the shared MLA_PROFILE_SECTIONS list — the same
// list the MLA Profile form is built around — and every value is read from this
// assembly's own la_mla_profiles row (bundle.mla), so the two never drift apart.
function mlaDateText(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? ""));
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}
function mlaFieldValue(f, mla, assembly) {
  const raw = f.kind === "voter" ? assembly?.[f.key] : mla?.[f.key];
  if (f.kind === "age") return mla?.age != null ? `${mla.age} years` : null;
  if (raw == null || String(raw).trim() === "") return null;
  if (f.kind === "date") return mlaDateText(raw);
  if (f.kind === "votes" || f.kind === "voter" || f.kind === "margin") return nfmt(raw);
  return String(raw);
}
function MlaProfileDetails({ mla, assembly }) {
  const { byName: partyByName } = usePartyMaster(); // one party-master load for all party fields
  if (!mla || !mla.name) {
    return (
      <Card title="MLA Profile" icon={UserSquare2}>
        <div className="text-sm text-gray-400">MLA Data Not Available — no MLA profile is linked to this assembly yet.</div>
      </Card>
    );
  }
  return (
    <Card title="MLA Profile" icon={UserSquare2} sub="All fields saved in the MLA Profile for this assembly.">
      <div className="flex items-center gap-3 mb-4">
        <ProfilePhoto name={mla.name} src={mla.photo_url} size={72} square editable={false} className="bg-[#164FA3]/10 border border-gray-200" textClassName="text-[#164FA3]" />
        <div className="min-w-0">
          <div className="font-bold text-gray-900 text-lg">{mla.name}</div>
          <div className="text-xs text-emerald-700 font-semibold">Current MLA · {assembly?.name}{assembly?.district ? ` · ${assembly.district}` : ""}</div>
        </div>
      </div>
      <div className="space-y-4" data-testid="mla-profile-details">
        {MLA_PROFILE_SECTIONS.map((sec) => (
          <div key={sec.title}>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-2">{sec.title}</div>
            <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {sec.fields.map((f) => {
                const v = mlaFieldValue(f, mla, assembly);
                return (
                  <div key={f.key} data-field={f.key} className={`rounded-xl border border-gray-100 bg-gray-50/60 px-3 py-2 min-w-0 ${f.full ? "sm:col-span-2 lg:col-span-3" : ""}`}>
                    <dt className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">{f.label}</dt>
                    <dd className={`text-sm font-semibold text-gray-800 mt-0.5 ${f.kind === "long" ? "whitespace-pre-wrap break-words font-medium" : "break-words"}`}>
                      {v == null ? <span className="text-gray-300 font-normal">—</span>
                        : f.kind === "party" ? <PartyLogo name={v} byName={partyByName} size={16} />
                        : v}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
        ))}
      </div>
    </Card>
  );
}

// -------------------------------- MLA -------------------------------------
const EMPTY_MLA = EMPTY_MLA_PROFILE; // shared field list (src/lib/mlaProfileFields.js)

// Winning Margin — computed live for the form preview (the backend recomputes and
// stores the authoritative value). ALWAYS (MLA votes − Competitor 1 votes);
// Competitor 2 is never used. Returns null unless BOTH values are valid numbers.
function winningMargin(mlaVotes, comp1Votes) {
  const a = String(mlaVotes ?? "").trim(), b = String(comp1Votes ?? "").trim();
  if (a === "" || b === "") return null;
  const n1 = Number(a), n2 = Number(b);
  if (!Number.isFinite(n1) || !Number.isFinite(n2)) return null;
  return n1 - n2;
}
// (The old per-assembly MlaTab was replaced by the global MlaManager below.)

// Party buckets for the MLA Profile party-wise filter/count card. Each MLA is
// classified live by the party NAME stored on its profile — BJP, INC, or every
// other party — so counts come straight from real data with no hardcoding. The
// cards are ordered by their ACTUAL counts (highest first), never a fixed order.
const MLA_PARTY_BUCKETS = [
  { key: "bjp", label: "BJP MLA" },
  { key: "inc", label: "INC MLA" },
  { key: "other", label: "Other Party MLA" },
];
function mlaPartyBucket(party) {
  const s = String(party || "").toLowerCase().replace(/[.\s]+/g, " ").trim();
  if (!s) return "other";
  // BJP — the abbreviation on its own, or the full name.
  if (s === "bjp" || s.includes("bharatiya janata")) return "bjp";
  // INC — the abbreviation, the full name, or plain "congress" as the party name.
  // Deliberately does NOT match on a bare "congress" substring, so parties like
  // Nationalist Congress Party (NCP) or Trinamool Congress are NOT miscounted as
  // INC — they fall under Other Party, which is the correct classification.
  if (s === "inc" || s === "congress" || s.includes("indian national congress")) return "inc";
  return "other";
}

// --------------------------- MLA MANAGER ----------------------------------
// The MLA Profile tab: a global manager with a "+ Create MLA Profile" action and
// the complete, DB-driven MLA Data List (one row per MLA). Each row shows MLA
// name, assembly, district, party, assessment score and status, with Open (view/
// edit the full profile) and Add Assessment (score the 10 parameters). MLAs are
// one-per-assembly (unique), so no duplicates are created; the list refreshes
// immediately after any save with no browser refresh.
function MlaManager({ flash, fail, editAssemblyId, onEditConsumed }) {
  const { byName: partyByName } = usePartyMaster(); // live party logos by name (BUG 29)
  const [assemblies, setAssemblies] = useState([]);
  const [mlas, setMlas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(null);          // null | "new" | mla  (profile create/edit)
  const [expandedId, setExpandedId] = useState(null);    // inline-expanded MLA row
  const [editingAssessment, setEditingAssessment] = useState(null); // mla (full assessment edit)
  const [version, setVersion] = useState(0);             // bumped after an edit to refresh the inline view
  const [q, setQ] = useState("");                        // MLA-list search
  const [partyFilter, setPartyFilter] = useState("");    // "" | bjp | inc | other
  const [districtFilter, setDistrictFilter] = useState(""); // "" = all districts
  const [showPhotoAudit, setShowPhotoAudit] = useState(false);

  const loadAssemblies = useCallback(async () => {
    try { const d = await api("/api/leader-assessment/assemblies"); setAssemblies(d.assemblies || []); } catch { /* surfaced by MLA load */ }
  }, []);
  const loadMlas = useCallback(async () => {
    setLoading(true); setError("");
    try { const d = await api("/api/leader-assessment/mlas"); setMlas(d.mlas || []); }
    catch (e) { setError(e.message); setMlas([]); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { loadAssemblies(); loadMlas(); }, [loadAssemblies, loadMlas]);
  // Cross-tab edit request from the Comparison tab: once the MLAs are loaded,
  // open the editor for the requested assembly's MLA (matched by la_assemblies.id),
  // then clear the request. If that assembly has no MLA profile, just tell the user.
  useEffect(() => {
    if (!editAssemblyId || loading) return;
    const target = mlas.find((m) => Number(m.assembly_id) === Number(editAssemblyId));
    if (target) setEditing(target);
    else fail?.("No MLA profile exists for that assembly yet — create one first.");
    onEditConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editAssemblyId, loading]);
  // After any assessment/analysis edit, refresh both the list and the inline view.
  const afterEdit = () => { loadMlas(); setVersion((v) => v + 1); };
  // Delete ONE MLA by its unique id (with confirmation). Its assessment cascades
  // away; the list + count refresh from the DB so no stale row lingers.
  const [deletingId, setDeletingId] = useState(null);
  async function del(m) {
    if (!confirm(`Are you sure you want to delete this MLA profile?\n\n${m.name}${m.assembly_name ? ` · ${m.assembly_name}` : ""}\n\nThis also removes its assessment and cannot be undone.`)) return;
    setDeletingId(m.id);
    try {
      await api(`/api/leader-assessment/mlas/${m.id}`, { method: "DELETE" });
      if (expandedId === m.id) setExpandedId(null);
      flash?.(`"${m.name}" deleted.`);
      await loadMlas();
      setVersion((v) => v + 1);
    } catch (e) { fail?.(e.message); } finally { setDeletingId(null); }
  }

  // Assemblies that already have an MLA — excluded from the Create dropdown so a
  // second profile can't be created for the same assembly (edit the existing one).
  const takenAsm = new Set(mlas.map((m) => Number(m.assembly_id)));
  // Keep an open assessment modal bound to the freshest record after a refresh.
  const editingAssessmentLive = editingAssessment ? (mlas.find((m) => m.id === editingAssessment.id) || editingAssessment) : null;
  // Base MLA set for BOTH the party counts and the displayed list, so the two can
  // never disagree: valid records only (must have a name) and de-duplicated by the
  // unique MLA id, so no record is ever counted or listed twice.
  const baseMlas = useMemo(() => {
    const seen = new Set();
    const out = [];
    for (const m of mlas) {
      if (!m || m.id == null || seen.has(m.id)) continue;   // drop duplicates
      if (!String(m.name || "").trim()) continue;            // valid records only
      seen.add(m.id);
      out.push(m);
    }
    return out;
  }, [mlas]);

  // Text search narrows the base set; the party counts are computed over this
  // SAME searched set, so selecting a party yields exactly the card's count.
  const needle = q.trim().toLowerCase();
  // District filter narrows it too (before the party counts, so the cards count the chosen district).
  const districtOptions = useMemo(() => {
    const m = new Map();
    for (const x of baseMlas) { const d = String(x.district || "").trim(); if (d) m.set(d, (m.get(d) || 0) + 1); }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, count]) => ({ name, count }));
  }, [baseMlas]);
  const searchFiltered = useMemo(() => {
    let list = districtFilter ? baseMlas.filter((m) => String(m.district || "").trim() === districtFilter) : baseMlas;
    if (needle) list = list.filter((m) => `${m.name || ""} ${m.assembly_name || ""} ${m.district || ""} ${m.party || ""}`.toLowerCase().includes(needle));
    return list;
  }, [baseMlas, needle, districtFilter]);

  // Party-wise counts — same data + same classifier the list filter uses,
  // ordered highest→lowest (most MLAs first). No hardcoded or separately
  // maintained counts; recomputed automatically whenever the MLA data changes.
  const partyBuckets = useMemo(() => {
    const counts = { bjp: 0, inc: 0, other: 0 };
    for (const m of searchFiltered) counts[mlaPartyBucket(m.party)] += 1;
    return MLA_PARTY_BUCKETS.map((b) => ({ ...b, count: counts[b.key] })).sort((a, b) => b.count - a.count);
  }, [searchFiltered]);

  // Displayed list = the searched base narrowed by the selected party bucket, so
  // shown.length === the selected party's card count. Clearing restores the list.
  const shown = partyFilter ? searchFiltered.filter((m) => mlaPartyBucket(m.party) === partyFilter) : searchFiltered;

  // Export the CURRENTLY-shown MLA list to a PDF — each MLA's own photo embedded
  // server-side from durable storage. Sends exactly what's displayed (search /
  // party filter preserved).
  // Export column selection — all columns checked by default; the SAME selection
  // drives both the PDF and the Excel export.
  const MLA_COL_KEYS = MLA_EXPORT_COLUMNS.map((c) => c.key);
  const [exportColumns, setExportColumns] = useState(MLA_COL_KEYS);
  const [exportingFmt, setExportingFmt] = useState(""); // "pdf" | "xlsx" | ""
  const exportingPdf = exportingFmt !== "";
  async function exportList(format) {
    if (exportingFmt || shown.length === 0) return;
    if (hasNoColumns(exportColumns)) { fail?.(NO_COLUMNS_MESSAGE); return; }
    setExportingFmt(format);
    try {
      const rows = await rowsWithPhotoData(shown); // exact displayed photos → JPEG
      const columns = exportColumnsParam(exportColumns, MLA_COL_KEYS); // null → all
      const r = await fetch("/api/leader-assessment/mlas/export", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows, format, columns, subtitle: `${shown.length} MLA${shown.length === 1 ? "" : "s"}${districtFilter ? ` · ${districtFilter} district` : ""}${partyFilter ? ` · ${partyFilter.toUpperCase()}` : ""} · ${new Date().toLocaleString("en-GB")}` }),
      });
      if (!r.ok) { const d = await r.json().catch(() => ({})); fail?.(d.message || "Export failed."); return; }
      const blob = await r.blob();
      if (!blob || blob.size === 0) { fail?.("The export came back empty."); return; }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = `MLA_Profiles_${new Date().toISOString().slice(0, 10)}.${format === "xlsx" ? "xlsx" : "pdf"}`;
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    } catch { fail?.("Export failed — network error."); }
    finally { setExportingFmt(""); }
  }

  return (
    <div className="space-y-5">
      <Card
        title="MLA Profiles"
        icon={UserSquare2}
        sub="Every sitting MLA. Create a profile, then score them with Add Assessment."
        right={
          <div className="flex items-center gap-2">
            <button onClick={() => setShowPhotoAudit(true)} title="Check & repair photo storage" className="inline-flex items-center gap-1.5 border border-gray-200 hover:bg-gray-50 text-gray-600 px-3 py-2 rounded-lg text-sm font-semibold"><Database size={15} /> Photo Audit</button>
            <ColumnPicker columns={MLA_EXPORT_COLUMNS} selected={exportColumns} onChange={setExportColumns} />
            <button onClick={() => exportList("xlsx")} disabled={exportingPdf || shown.length === 0} title="Export the shown MLA list to Excel (selected columns)" className="inline-flex items-center gap-1.5 border border-gray-200 hover:bg-gray-50 text-gray-600 px-3 py-2 rounded-lg text-sm font-semibold disabled:opacity-50">{exportingFmt === "xlsx" ? <Loader2 size={15} className="animate-spin" /> : <Database size={15} />} Export Excel</button>
            <button onClick={() => exportList("pdf")} disabled={exportingPdf || shown.length === 0} title="Export the shown MLA list to PDF (selected columns, with photos)" className="inline-flex items-center gap-1.5 border border-gray-200 hover:bg-gray-50 text-gray-600 px-3 py-2 rounded-lg text-sm font-semibold disabled:opacity-50">{exportingFmt === "pdf" ? <Loader2 size={15} className="animate-spin" /> : <FileText size={15} />} Export PDF</button>
            <button onClick={() => setEditing("new")} className="inline-flex items-center gap-1.5 bg-[#164FA3] hover:bg-blue-800 text-white px-3.5 py-2 rounded-lg text-sm font-semibold"><Plus size={16} /> Create MLA Profile</button>
          </div>
        }
      >
        {loading ? <LoadingBlock /> : error ? <ErrorBlock msg={error} onRetry={loadMlas} /> : mlas.length === 0 ? (
          <Empty msg="No MLA profiles yet." action={<button onClick={() => setEditing("new")} className="inline-flex items-center gap-1.5 bg-[#164FA3] text-white px-3 py-2 rounded-lg text-sm font-semibold"><Plus size={15} /> Create MLA Profile</button>} />
        ) : (
          <>
            {/* Party-wise filter & count card — counts computed live from the MLA
                data, ordered highest→lowest. Click a party to filter the list to
                only its MLAs; click again (or All) to clear. */}
            <div className="mb-4 rounded-xl border border-gray-200 bg-gray-50/60 p-3">
              <div className="flex items-center gap-2 mb-2">
                <Flag size={15} className="text-[#164FA3]" />
                <span className="text-sm font-bold text-gray-800">Party-wise MLAs</span>
                <span className="text-xs text-gray-400">({baseMlas.length} total)</span>
                {partyFilter && (
                  <button onClick={() => setPartyFilter("")} className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-[#164FA3] hover:underline">
                    <X size={13} /> Clear filter
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {partyBuckets.map((b) => {
                  const active = partyFilter === b.key;
                  return (
                    <button
                      key={b.key}
                      onClick={() => setPartyFilter(active ? "" : b.key)}
                      className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors ${active ? "border-[#164FA3] bg-[#164FA3]/10 ring-1 ring-[#164FA3]/30" : "border-gray-200 bg-white hover:bg-gray-50"}`}
                    >
                      <span className={`text-sm font-semibold ${active ? "text-[#164FA3]" : "text-gray-700"}`}>{b.label}</span>
                      <span className={`text-lg font-bold ${active ? "text-[#164FA3]" : "text-gray-900"}`}>{b.count.toLocaleString()}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 mb-4">
              <div className="flex items-center gap-2 border border-gray-200 rounded-xl px-3 py-2 bg-white w-full max-w-md focus-within:ring-2 focus-within:ring-[#164FA3]/40">
                <Search size={15} className="text-gray-400 shrink-0" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search MLA, assembly, district or party…" className="flex-1 outline-none text-sm bg-transparent" />
                {q && <button onClick={() => setQ("")} className="text-gray-400 hover:text-gray-600"><X size={15} /></button>}
              </div>
              {/* District-wise filter of the MLA list (the party cards and exports follow it). */}
              <select value={districtFilter} onChange={(e) => setDistrictFilter(e.target.value)} data-testid="mla-district-filter" aria-label="District"
                className={`h-10 px-3 rounded-xl border text-sm bg-white max-w-full ${districtFilter ? "border-[#164FA3] text-[#164FA3] font-semibold" : "border-gray-200 text-gray-700"}`}>
                <option value="">All Districts</option>
                {districtOptions.map((d) => <option key={d.name} value={d.name}>{d.name} ({d.count})</option>)}
              </select>
            </div>
            {shown.length === 0 ? <div className="text-sm text-gray-400 py-6 text-center">No MLAs match the current filter.{(partyFilter || q || districtFilter) && <button onClick={() => { setPartyFilter(""); setQ(""); setDistrictFilter(""); }} className="ml-1 text-[#164FA3] font-semibold hover:underline">Clear</button>}</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              {/* Fixed share per column so Assembly / District / Party sit evenly spaced (the MLA column no longer swallows the width). */}
              <thead className="bg-gray-50 text-left text-gray-500"><tr>{[["MLA", "w-[26%]"], ["Assembly", "w-[14%]"], ["District", "w-[14%]"], ["Party", "w-[11%]"], ["Drawbacks", "w-[18%]"], ["", ""]].map(([h, w]) => <th key={h || "act"} className={`px-3 py-2.5 font-semibold whitespace-nowrap ${w}`}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-gray-100">
                {shown.map((m) => {
                  const open = expandedId === m.id;
                  return (
                    <Fragment key={m.id}>
                      <tr className={`group ${open ? "bg-[#164FA3]/5" : "hover:bg-gray-50"}`}>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-2.5 min-w-0">
                            {/* Click the MLA's photo (or name) to open / close their full details below the row (replaces the "Open" button). */}
                            <button type="button" onClick={() => setExpandedId(open ? null : m.id)} data-testid="mla-photo-open" aria-expanded={open}
                              title={open ? "Close details" : "Open full details"}
                              className={`shrink-0 rounded-full cursor-pointer transition-shadow ${open ? "ring-2 ring-[#164FA3] ring-offset-1" : "hover:ring-2 hover:ring-[#164FA3]/50 hover:ring-offset-1"}`}>
                              <ProfilePhoto name={m.name} src={m.photo_url} size={34} editable={false} className="bg-[#164FA3]/10 border border-gray-200 shrink-0" textClassName="text-[#164FA3]" />
                            </button>
                            <button type="button" onClick={() => setExpandedId(open ? null : m.id)} className="min-w-0 text-left cursor-pointer" title={open ? "Close details" : "Open full details"}>
                              <div className={`font-semibold truncate hover:text-[#164FA3] ${open ? "text-[#164FA3]" : "text-gray-900"}`}>{m.name}</div>{m.phone && <div className="text-[11px] text-gray-400 truncate">{m.phone}</div>}
                            </button>
                            {/* Edit / Delete right by the name — no need to scroll to
                                the far-right Action column. Revealed on row hover /
                                keyboard focus (always shown while the row is open). */}
                            <div className={`ml-auto pl-2 flex items-center gap-0.5 transition-opacity ${open ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"}`}>
                              <button onClick={() => setEditing(m)} title="Edit MLA profile" className="p-1.5 rounded-md text-gray-500 hover:text-[#164FA3] hover:bg-[#164FA3]/10"><Pencil size={14} /></button>
                              <button onClick={() => del(m)} disabled={deletingId === m.id} title="Delete MLA profile" className="p-1.5 rounded-md text-gray-500 hover:text-red-600 hover:bg-red-50 disabled:opacity-50">{deletingId === m.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}</button>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-gray-700 whitespace-nowrap">{m.assembly_name || "—"}</td>
                        <td className="px-3 py-2.5 text-gray-600 whitespace-nowrap">{m.district || "—"}</td>
                        <td className="px-3 py-2.5 text-gray-700">{m.party ? <PartyLogo name={m.party} byName={partyByName} size={18} /> : "—"}</td>
                        <td className="px-3 py-2.5"><div className="flex items-center gap-2 min-w-[130px]"><ScoreBar value={m.total} max={100} showValue={false} /><span className="text-sm font-bold text-[#164FA3] w-14 text-right">{m.total}/100</span></div></td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <button onClick={() => setEditingAssessment(m)} className="text-xs font-bold text-[#164FA3] hover:bg-[#164FA3]/10 px-2.5 py-1 rounded-lg inline-flex items-center gap-1"><ClipboardCheck size={13} /> Add Assessment</button>
                        </td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={6} className="px-3 pb-4 pt-0 bg-[#164FA3]/5">
                            <MlaInlineAssessment
                              mla={m}
                              version={version}
                              onEditAssessment={() => setEditingAssessment(m)}
                              onEditProfile={() => setEditing(m)}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
            )}
          </>
        )}
      </Card>

      {editing && (
        <MlaProfileModal
          assemblies={assemblies}
          taken={takenAsm}
          initial={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); flash("MLA profile saved."); loadMlas(); }}
          fail={fail}
        />
      )}
      {editingAssessmentLive && <MlaAssessmentEditModal mla={editingAssessmentLive} onClose={() => setEditingAssessment(null)} onChange={afterEdit} flash={flash} fail={fail} />}
      {showPhotoAudit && <PhotoAuditModal onClose={() => setShowPhotoAudit(false)} onRepaired={() => { loadMlas(); }} flash={flash} fail={fail} />}
    </div>
  );
}

// Photo persistence audit + repair (Leader Assessment). Reports where every
// stored MLA/Candidate photo's bytes actually live (durable store, legacy tables,
// disk, or nowhere) and can make disk-only files durable in one click — the exact
// diagnosis + safe repair for "photos uploaded but not showing", without deleting
// or re-creating any record.
function PhotoAuditModal({ onClose, onRepaired, flash, fail }) {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try { setReport(await api("/api/leader-assessment/photo-audit")); }
    catch (e) { fail?.(e.message); setReport(null); }
    finally { setLoading(false); }
  }, [fail]);
  useEffect(() => { load(); }, [load]);

  async function repair() {
    setBusy(true);
    try {
      const d = await api("/api/leader-assessment/photo-audit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "backfill_disk" }) });
      flash?.(d.message || "Repair complete.");
      await load();
      onRepaired?.();
    } catch (e) { fail?.(e.message); } finally { setBusy(false); }
  }

  const s = report?.summary;
  return (
    <Modal title="Photo Storage Audit" onClose={onClose} wide>
      {loading ? <LoadingBlock /> : !s ? <Empty msg="Could not run the audit." /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="rounded-xl border border-gray-100 p-3"><div className="text-[11px] font-bold uppercase tracking-wide text-gray-400">Photo references</div><div className="text-2xl font-bold text-gray-900">{s.total_references}</div></div>
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-3"><div className="text-[11px] font-bold uppercase tracking-wide text-emerald-600">Displaying</div><div className="text-2xl font-bold text-emerald-700">{s.resolvable}</div></div>
            <div className="rounded-xl border border-red-100 bg-red-50/50 p-3"><div className="text-[11px] font-bold uppercase tracking-wide text-red-600">Missing bytes</div><div className="text-2xl font-bold text-red-700">{s.missing}</div></div>
          </div>
          <div className="text-xs text-gray-500 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1">
            <span>Durable store: <strong className="text-gray-800">{s.by_store.media_files}</strong></span>
            <span>Legacy (user/worker): <strong className="text-gray-800">{s.by_store.user_photos + s.by_store.worker_photos}</strong></span>
            <span>External URL: <strong className="text-gray-800">{s.by_store.external}</strong></span>
            <span>Disk-only (at risk): <strong className="text-amber-700">{s.by_store.disk_only}</strong></span>
            <span>Nowhere (lost): <strong className="text-red-700">{s.by_store.nowhere}</strong></span>
          </div>

          {s.backfillable_from_disk > 0 ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
              <strong>{s.backfillable_from_disk}</strong> photo(s) are still on disk but not yet in the durable store — they will vanish on the next redeploy. Click <em>Make durable</em> to save them permanently now.
            </div>
          ) : (
            <div className="rounded-xl border border-gray-100 bg-gray-50 p-3 text-sm text-gray-600">Every resolvable photo is already in durable storage — nothing to back-fill.</div>
          )}

          {s.missing > 0 && (
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wide text-gray-400 mb-1">Profiles whose photo bytes are gone (need re-upload)</div>
              <div className="max-h-40 overflow-auto rounded-xl border border-gray-100 divide-y divide-gray-50">
                {report.missing.map((m, i) => (
                  <div key={i} className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs">
                    <span className="font-medium text-gray-700 truncate">{m.name || "(unnamed)"}<span className="text-gray-400 ml-1">· {m.kind}</span></span>
                    <span className="text-gray-400 font-mono truncate max-w-[45%]" title={m.photo_url}>{m.photo_url}</span>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-gray-400 mt-1">Their bytes are no longer in storage (uploaded before durable storage was enabled). The reference is kept — re-upload the photo on that profile to restore it. Nothing was deleted.</p>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm font-semibold text-gray-600 hover:bg-gray-100">Close</button>
            <button onClick={repair} disabled={busy || s.backfillable_from_disk === 0} className="inline-flex items-center gap-1.5 bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold">
              {busy && <Loader2 size={15} className="animate-spin" />} Make disk photos durable
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
// Inline (expanded-row) read view of an MLA's complete assessment: the
// 10-parameter scores + total, the assembly's Top 3 Reasons / Top 5 Strengths /
// Top 10 Weaknesses, and the Assembly Social Profile (Top 3 caste/community with
// percentages). "Edit Assessment" opens the editable form; "Edit Profile" opens
// the MLA profile form. `version` forces a re-fetch after an edit.
function MlaInlineAssessment({ mla, version, onEditAssessment, onEditProfile }) {
  const [ctx, setCtx] = useState(null);   // { analysis, social } for the assembly
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const { byName: partyByName } = usePartyMaster(); // live party logos by name
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const b = await api(`/api/leader-assessment/assemblies/${mla.assembly_id}`);
      setCtx({ analysis: b.analysis || {}, social: b.social || [] });
    } catch (e) { setError(e.message || "Failed to load."); setCtx(null); }
    finally { setLoading(false); }
  }, [mla.assembly_id, version]);
  useEffect(() => { load(); }, [load]);

  const reasons = (ctx?.analysis?.reasons_won || []).filter((x) => String(x || "").trim()).slice(0, 3);
  const strengths = (ctx?.analysis?.strengths || []).filter((x) => String(x || "").trim()).slice(0, 5);
  const weaknesses = (ctx?.analysis?.weaknesses || []).filter((x) => String(x || "").trim()).slice(0, 10);
  const social = (ctx?.social || []).slice(0, 3);

  return (
    <div className="bg-white rounded-xl border border-gray-100 p-4 space-y-5">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h4 className="font-bold text-gray-900 flex items-center gap-2"><ClipboardCheck size={16} className="text-[#164FA3]" /> MLA Assessment · {mla.name}</h4>
        <div className="flex items-center gap-2">
          <button onClick={onEditProfile} className="inline-flex items-center gap-1.5 text-sm font-semibold text-gray-600 hover:text-[#164FA3] px-2 py-1.5 rounded-lg"><UserSquare2 size={14} /> Edit Profile</button>
          <button onClick={onEditAssessment} className="inline-flex items-center gap-1.5 bg-[#164FA3] hover:bg-blue-800 text-white px-3 py-1.5 rounded-lg text-sm font-semibold"><Pencil size={14} /> Edit Assessment</button>
        </div>
      </div>

      {/* 10-parameter assessment — ALL ten parameters in ONE horizontal row on
          desktop; scrolls sideways on narrow screens instead of stacking. Scores
          come from the saved MLA assessment (mla.assessment). */}
      <div>
        <div className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-2">10-Parameter Assessment</div>
        {/* Portrait / vertical layout — each of the 10 parameters is its own row
            (number · label · score), so all ten read top-to-bottom with no
            horizontal scrolling and stay responsive on small screens. Scores come
            straight from the saved MLA assessment (mla.assessment); nothing here
            changes the data or the order. */}
        <div className="space-y-1.5">
          {PARAMS.map((p, i) => {
            const v = mla.assessment?.[p.key];
            const pct = Math.max(0, Math.min(100, (Number(v) || 0) * 10));
            return (
              <div key={p.key} className="flex items-center gap-3 rounded-xl border border-gray-100 bg-gray-50/60 px-3 py-2">
                <span className="text-[11px] font-bold text-gray-300 w-5 shrink-0 text-right">{i + 1}</span>
                <span className="text-sm font-medium text-gray-700 flex-1 min-w-0">{p.label}</span>
                <div className="hidden sm:block w-28 h-1.5 rounded-full bg-gray-200 overflow-hidden shrink-0"><div className="h-full bg-[#164FA3]" style={{ width: `${pct}%` }} /></div>
                <span className="text-sm font-bold text-gray-900 w-14 text-right shrink-0">{v != null ? v : "—"}<span className="text-gray-400 font-normal text-xs">/10</span></span>
              </div>
            );
          })}
        </div>
        <div className="mt-2 pt-2 border-t border-gray-200 flex items-center justify-between">
          <span className="text-sm font-semibold text-gray-700">Total Score</span>
          <span className="text-lg font-bold text-[#164FA3]">{mla.total} / 100</span>
        </div>
      </div>

      {/* Current MLA vs the three competitors — one comparison row so it is
          visually obvious who is in each position. The Current MLA is the first
          card (Name · Party Logo · Votes), followed by Competitor 1/2/3 in the
          SAME structure (each read straight from that person's own stored fields,
          never shifted or filtered), then the derived margin. Absent values on
          legacy profiles → "—". */}
      <div>
        <div className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-2">Election Result · MLA vs Competitors</div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <div className="rounded-xl border border-[#164FA3]/20 bg-[#164FA3]/5 p-3">
            <div className="text-[11px] font-bold text-[#164FA3] uppercase tracking-wide">Current MLA</div>
            <div className="font-semibold text-gray-900 truncate">{mla.name || "—"}</div>
            <div className="text-xs text-gray-500 truncate">{mla.party ? <PartyLogo name={mla.party} byName={partyByName} size={16} /> : "—"}</div>
            <div className="text-sm text-gray-600">{mla.mla_votes != null ? `${nfmt(mla.mla_votes)} votes` : "—"}</div>
          </div>
          <div className="rounded-xl border border-gray-100 p-3">
            <div className="text-[11px] font-bold text-gray-400 uppercase tracking-wide">Competitor 1</div>
            <div className="font-semibold text-gray-900 truncate">{mla.competitor1_name || "—"}</div>
            <div className="text-xs text-gray-500 truncate">{mla.competitor1_party ? <PartyLogo name={mla.competitor1_party} byName={partyByName} size={16} /> : "—"}</div>
            <div className="text-sm text-gray-600">{mla.competitor1_votes != null ? `${nfmt(mla.competitor1_votes)} votes` : "—"}</div>
          </div>
          <div className="rounded-xl border border-gray-100 p-3">
            <div className="text-[11px] font-bold text-gray-400 uppercase tracking-wide">Competitor 2</div>
            <div className="font-semibold text-gray-900 truncate">{mla.competitor2_name || "—"}</div>
            <div className="text-xs text-gray-500 truncate">{mla.competitor2_party ? <PartyLogo name={mla.competitor2_party} byName={partyByName} size={16} /> : "—"}</div>
            <div className="text-sm text-gray-600">{mla.competitor2_votes != null ? `${nfmt(mla.competitor2_votes)} votes` : "—"}</div>
          </div>
          <div className="rounded-xl border border-gray-100 p-3">
            <div className="text-[11px] font-bold text-gray-400 uppercase tracking-wide">Competitor 3</div>
            <div className="font-semibold text-gray-900 truncate">{mla.competitor3_name || "—"}</div>
            <div className="text-xs text-gray-500 truncate">{mla.competitor3_party ? <PartyLogo name={mla.competitor3_party} byName={partyByName} size={16} /> : "—"}</div>
            <div className="text-sm text-gray-600">{mla.competitor3_votes != null ? `${nfmt(mla.competitor3_votes)} votes` : "—"}</div>
          </div>
          <div className="rounded-xl border border-[#164FA3]/20 bg-[#164FA3]/5 p-3">
            <div className="text-[11px] font-bold text-[#164FA3] uppercase tracking-wide">Winning Margin</div>
            <div className="text-lg font-bold text-[#164FA3]">{mla.competitor_margin != null ? nfmt(mla.competitor_margin) : "—"}</div>
            <div className="text-[11px] text-gray-400">MLA − Competitor 1</div>
          </div>
        </div>
      </div>

      {loading ? <LoadingBlock /> : error ? <ErrorBlock msg={error} onRetry={load} /> : (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* Order: Weakness → Strength → Winning. */}
            <ReadList title="Top 10 Weaknesses" items={weaknesses} accent="text-red-600" empty="No weaknesses recorded." />
            <ReadList title="Top 5 Strengths" items={strengths} accent="text-[#164FA3]" empty="No strengths recorded." />
            <ReadList title="Top 3 Reasons for Winning" items={reasons} accent="text-emerald-700" empty="No reasons recorded." />
          </div>
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-2">Assembly Social Profile · Top 3 Caste / Community</div>
            {social.length === 0 ? <div className="text-sm text-gray-400">No social profile recorded.</div> : (
              <div className="space-y-1.5">
                {social.map((row, i) => {
                  const pct = Number(row.percentage) || 0;
                  return (
                    <div key={i} className="flex items-center gap-3 text-sm">
                      <span className="text-xs font-bold text-gray-400 w-14 shrink-0">Caste {i + 1}</span>
                      <span className="text-gray-800 font-medium w-40 truncate">{row.name || "—"}</span>
                      <div className="flex-1 hidden sm:block"><div className="h-2 bg-gray-100 rounded-full overflow-hidden"><div className="h-full bg-[#164FA3] rounded-full" style={{ width: `${Math.min(100, pct)}%` }} /></div></div>
                      <span className="font-semibold text-gray-900 w-12 text-right shrink-0">{pct}%</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
function ReadList({ title, items, accent, empty }) {
  return (
    <div>
      <div className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-2">{title}</div>
      {items.length === 0 ? <div className="text-sm text-gray-400">{empty}</div> : (
        <ol className="space-y-1">
          {items.map((it, i) => <li key={i} className="text-sm text-gray-700 flex gap-2"><span className={`font-bold shrink-0 ${accent}`}>{i + 1}.</span><span className="min-w-0">{it}</span></li>)}
        </ol>
      )}
    </div>
  );
}
// The COMPLETE MLA assessment form (opened by both "Add Assessment" and the
// inline "Edit Assessment"): the MLA 10-parameter editor (auto-total, never
// manually set) + the assembly's Top 3 Reasons / Top 5 Strengths / Top 10
// Weaknesses and Social Profile — keeping the MLA↔Assembly relationship intact.
function MlaAssessmentEditModal({ mla, onClose, onChange, flash, fail }) {
  const [bundle, setBundle] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { setBundle(await api(`/api/leader-assessment/assemblies/${mla.assembly_id}`)); }
    catch (e) { setError(e.message || "Failed to load."); setBundle(null); }
    finally { setLoading(false); }
  }, [mla.assembly_id]);
  useEffect(() => { load(); }, [load]);
  const reload = () => { load(); onChange(); };
  return (
    <Modal title={`Assessment · ${mla.name}`} onClose={onClose} size="full">
      {loading ? <LoadingBlock /> : error ? <ErrorBlock msg={error} onRetry={load} /> : bundle ? (
        <div className="space-y-5">
          {/* Current MLA header — ABOVE the 10 parameters so the person being
              assessed is clear before any question is answered. Scoped to the
              selected assembly's MLA (bundle.mla); shows a clear not-available
              state if the assembly has no MLA. */}
          {(bundle.mla && bundle.mla.name) ? (
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 flex items-center gap-4">
              <PassportPhoto name={bundle.mla.name} src={bundle.mla.photo_url} w={72} />
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Current MLA</div>
                <h3 className="text-lg font-bold text-gray-900 truncate flex items-center gap-2">
                  {bundle.mla.name}
                  {bundle.mla.party && <span className="text-xs font-semibold text-[#164FA3] bg-[#164FA3]/10 px-2 py-0.5 rounded-full inline-flex items-center"><PartyBadge name={bundle.mla.party} size={14} /></span>}
                </h3>
                <div className="text-sm text-gray-500 flex items-center gap-1.5 mt-0.5"><MapPin size={13} className="text-[#164FA3]" /> {bundle.assembly?.name || mla.assembly_name || "—"}{bundle.assembly?.district ? ` · ${bundle.assembly.district}` : (mla.district ? ` · ${mla.district}` : "")}</div>
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-dashed border-gray-200 p-6 flex items-center gap-4 text-gray-500">
              <PassportPhoto name="" src={null} w={64} />
              <div>
                <div className="text-sm font-semibold text-gray-600">Current MLA not available</div>
                <div className="text-[11px] text-gray-400 mt-0.5">No MLA profile is linked to this assembly yet.</div>
              </div>
            </div>
          )}
          <Card title="10 Assessment Parameters" icon={ClipboardCheck} sub="Each parameter is scored 1–10; the total is calculated automatically out of 100.">
            <AssessmentEditor c={mla} endpoint={`/api/leader-assessment/mlas/${mla.id}/assessment`} onChange={reload} flash={flash} fail={fail} />
          </Card>
          <AnalysisTab b={bundle} onChange={reload} flash={flash} fail={fail} />
        </div>
      ) : null}
    </Modal>
  );
}
// Create / edit an MLA profile. The form carries every existing MLA field from
// the schema (no invented duplicates); the assembly comes from the Master-Data
// list and its DB id is the stored relationship. Saving upserts the single MLA
// row for that assembly (one per assembly → no duplicates).
function MlaProfileModal({ assemblies, taken, initial, onClose, onSaved, fail }) {
  const [form, setForm] = useState(() => ({
    ...EMPTY_MLA,
    ...(initial || {}),
    assembly_id: initial?.assembly_id != null ? String(initial.assembly_id) : "",
    date_of_birth: initial?.date_of_birth ? String(initial.date_of_birth).slice(0, 10) : "",
  }));
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({}); // { assembly_id, name, _server }
  const set = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setErrors((e) => (e[k] ? { ...e, [k]: undefined } : e)); };
  const age = ageOf(form.date_of_birth);
  const casteOptions = useActiveCastes();
  // Winning Margin preview = MLA votes − Competitor 1 votes (Competitor 2 unused);
  // the server recomputes and stores the authoritative value.
  const liveMargin = winningMargin(form.mla_votes, form.competitor1_votes);
  // Voter Master data (Total / Male / Female) for the selected assembly — fetched
  // live by Assembly ID from Voter Master, the single source of truth. Displayed
  // read-only (never manually entered) and re-fetched whenever the assembly
  // changes, so it always reflects the latest Voter Master values.
  const [voter, setVoter] = useState(null);
  const [voterLoading, setVoterLoading] = useState(false);
  useEffect(() => {
    const aid = String(form.assembly_id || "").trim();
    if (!/^\d+$/.test(aid)) { setVoter(null); return; }
    let alive = true;
    setVoterLoading(true);
    api(`/api/leader-assessment/polling/${aid}`)
      .then((d) => { if (alive) setVoter(d.polling || null); })
      .catch(() => { if (alive) setVoter(null); })
      .finally(() => { if (alive) setVoterLoading(false); });
    return () => { alive = false; };
  }, [form.assembly_id]);
  // On create, hide assemblies that already have an MLA (prevents accidental
  // duplicate profiles); on edit, the assembly is fixed.
  const options = initial ? assemblies : assemblies.filter((a) => !(taken && taken.has(Number(a.id))));
  async function persistPhoto(blob) {
    if (!blob) return null;
    const fd = new FormData(); fd.append("file", new File([blob], "photo.jpg", { type: "image/jpeg" }));
    const up = await fetch("/api/uploads", { method: "POST", body: fd }); const d = await up.json().catch(() => ({}));
    if (!up.ok) throw new Error(d.message || "Upload failed"); return d.url;
  }
  async function save() {
    if (saving) return; // ignore extra clicks while the first request is in flight
    const errs = {};
    if (!String(form.assembly_id).trim()) errs.assembly_id = "Select the assembly this MLA represents.";
    if (!String(form.name).trim()) errs.name = "MLA name is required.";
    // Votes must be numeric only (whole number ≥ 0); invalid text is blocked so it
    // can never be stored as a vote count. Empty is allowed (no NaN produced).
    const validVotes = (v) => { const s = String(v ?? "").trim(); if (s === "") return true; const n = Number(s); return Number.isFinite(n) && Number.isInteger(n) && n >= 0; };
    if (!validVotes(form.mla_votes)) errs.mla_votes = "Enter a whole number of votes (0 or more).";
    if (!validVotes(form.competitor1_votes)) errs.competitor1_votes = "Enter a whole number of votes (0 or more).";
    if (!validVotes(form.competitor2_votes)) errs.competitor2_votes = "Enter a whole number of votes (0 or more).";
    if (!validVotes(form.competitor3_votes)) errs.competitor3_votes = "Enter a whole number of votes (0 or more).";
    setErrors(errs);
    if (Object.keys(errs).length) return; // keep the form open, values intact
    setSaving(true);
    try {
      await api(`/api/leader-assessment/assemblies/${form.assembly_id}/mla`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form) });
      onSaved(); // parent closes the modal + refreshes + toasts
    } catch (e) {
      setErrors({ _server: e.message || "Could not save the MLA profile. Please try again." });
      setSaving(false);
    }
  }
  return (
    <Modal title={initial ? "Edit MLA Profile" : "Create MLA Profile"} onClose={onClose} wide>
      <div className="flex flex-col items-center gap-1.5 pb-2">
        <ProfilePhoto name={form.name} src={form.photo_url} size={88} square editable persist={persistPhoto} onChange={(url) => set("photo_url", url || "")} className="bg-[#164FA3]/10 border border-gray-200" textClassName="text-[#164FA3]" />
        <span className="text-[11px] text-gray-400">JPG, PNG, WEBP</span>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2">
          <span className={lbl}>Assembly *</span>
          <select className={`${inp} ${errors.assembly_id ? "border-red-400 focus:ring-red-200" : ""}`} value={form.assembly_id ?? ""} disabled={!!initial} onChange={(e) => set("assembly_id", e.target.value)}>
            <option value="">— select assembly —</option>
            {options.map((a) => <option key={a.id} value={a.id}>{a.name}{a.district ? ` · ${a.district}` : ""}</option>)}
          </select>
          {errors.assembly_id && <span className="text-[11px] text-red-500 mt-0.5 block">{errors.assembly_id}</span>}
          {initial && <span className="text-[11px] text-gray-400">One MLA per assembly — the assembly can't be changed here.</span>}
        </div>
        <Field label="Full Name *" full value={form.name} onChange={(v) => set("name", v)} error={errors.name} />
        <Field label="Phone" value={form.phone} onChange={(v) => set("phone", v)} />
        <div><span className={lbl}>Party</span><PartySelect value={form.party} onChange={(v) => set("party", v)} /></div>
        <Field label="Date of Birth" type="date" value={form.date_of_birth} onChange={(v) => set("date_of_birth", v)} />
        <div><span className={lbl}>Age (auto)</span><div className={`${inp} bg-gray-50 text-gray-600`}>{age != null ? `${age} years` : "Age not available"}</div></div>
        <div>
          <span className={lbl}>Caste</span>
          <CasteSelect value={{ caste_id: null, name: form.caste }} options={casteOptions} onPick={(p) => set("caste", p.name)} placeholder="Select from Caste Master" />
        </div>
        <Field label="Net Worth" value={form.net_worth} onChange={(v) => set("net_worth", v)} />
        <Field label="Criminal Cases" type="number" value={form.criminal_cases} onChange={(v) => set("criminal_cases", v)} />
        <Field label="Address" full value={form.address} onChange={(v) => set("address", v)} />
        <div className="col-span-2 border-t border-gray-100 pt-2 text-[11px] font-semibold uppercase tracking-wide text-gray-400">Political / Election details</div>
        <Field label="Times Won" type="number" value={form.times_won} onChange={(v) => set("times_won", v)} /><Field label="Times Contested" type="number" value={form.times_contested} onChange={(v) => set("times_contested", v)} />
        <Field label="Largest Winning Margin" type="number" value={form.largest_winning_margin} onChange={(v) => set("largest_winning_margin", v)} /><Field label="Previous Winning Margin" type="number" value={form.previous_winning_margin} onChange={(v) => set("previous_winning_margin", v)} />
        <div><span className={lbl}>Party Won From</span><PartySelect value={form.party_won_from} onChange={(v) => set("party_won_from", v)} /></div>
        <div><span className={lbl}>Party Defeated</span><PartySelect value={form.party_defeated} onChange={(v) => set("party_defeated", v)} /></div>

        {/* Voter data — auto-fetched from Voter Master by the selected Assembly ID
            (the single source of truth). Read-only here; never manually entered.
            Always reflects the latest Voter Master values. */}
        <div className="col-span-2 border-t border-gray-100 pt-2 text-[11px] font-semibold uppercase tracking-wide text-gray-400">Voter data · from Voter Master {voterLoading && <Loader2 size={11} className="inline animate-spin ml-1" />}</div>
        <div className="col-span-2 grid grid-cols-1 sm:grid-cols-3 gap-2">
          {[["Total Voter", voter?.total_voters], ["Male Voter", voter?.male_voters], ["Female Voter", voter?.female_voters]].map(([k, v]) => (
            <div key={k} className="rounded-xl border border-gray-100 bg-gray-50/60 px-3 py-2">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">{k}</div>
              <div className="text-sm font-semibold text-gray-800">{v != null ? nfmt(v) : (String(form.assembly_id || "").trim() ? "Not set in Voter Master" : "—")}</div>
            </div>
          ))}
        </div>
        <div className="col-span-2 text-[11px] text-gray-400 -mt-1">Manage these under Administration → Polling Station Master; the MLA profile always reads the latest values from there.</div>

        <div className="col-span-2 border-t border-gray-100 pt-2 text-[11px] font-semibold uppercase tracking-wide text-gray-400">Election result</div>
        <div className="col-span-2">
          <Field label="MLA Total Votes" full type="number" value={form.mla_votes} onChange={(v) => set("mla_votes", v)} error={errors.mla_votes} />
        </div>
        <div className="col-span-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <div className="rounded-xl border border-gray-100 bg-gray-50/60 p-3 space-y-2">
            <div className="text-[11px] font-bold text-gray-500 uppercase tracking-wide">Competitor 1</div>
            <Field label="Competitor 1 Name" full value={form.competitor1_name} onChange={(v) => set("competitor1_name", v)} />
            <div><span className={lbl}>Competitor 1 Party</span><PartySelect value={form.competitor1_party} onChange={(v) => set("competitor1_party", v)} /></div>
            <Field label="Competitor 1 Votes" full type="number" value={form.competitor1_votes} onChange={(v) => set("competitor1_votes", v)} error={errors.competitor1_votes} />
          </div>
          <div className="rounded-xl border border-gray-100 bg-gray-50/60 p-3 space-y-2">
            <div className="text-[11px] font-bold text-gray-500 uppercase tracking-wide">Competitor 2</div>
            <Field label="Competitor 2 Name" full value={form.competitor2_name} onChange={(v) => set("competitor2_name", v)} />
            <div><span className={lbl}>Competitor 2 Party</span><PartySelect value={form.competitor2_party} onChange={(v) => set("competitor2_party", v)} /></div>
            <Field label="Competitor 2 Votes" full type="number" value={form.competitor2_votes} onChange={(v) => set("competitor2_votes", v)} error={errors.competitor2_votes} />
          </div>
          <div className="rounded-xl border border-gray-100 bg-gray-50/60 p-3 space-y-2">
            <div className="text-[11px] font-bold text-gray-500 uppercase tracking-wide">Competitor 3</div>
            <Field label="Competitor 3 Name" full value={form.competitor3_name} onChange={(v) => set("competitor3_name", v)} />
            <div><span className={lbl}>Competitor 3 Party</span><PartySelect value={form.competitor3_party} onChange={(v) => set("competitor3_party", v)} /></div>
            <Field label="Competitor 3 Votes" full type="number" value={form.competitor3_votes} onChange={(v) => set("competitor3_votes", v)} error={errors.competitor3_votes} />
          </div>
        </div>
        <div className="col-span-2">
          <span className={lbl}>Winning Margin (auto-calculated)</span>
          <div className={`${inp} bg-gray-50 text-gray-700 font-semibold`}>
            {liveMargin != null ? nfmt(liveMargin) : "—"}
            <span className="ml-2 text-[11px] font-normal text-gray-400">= MLA Total Votes − Competitor 1 Votes</span>
          </div>
        </div>
      </div>
      {errors._server && <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mt-3">{errors._server}</div>}
      <ModalActions onClose={onClose} onSave={save} saving={saving} />
    </Modal>
  );
}

// ----------------------------- ELECTIONS ----------------------------------
// Election History (the old MLA Profile Election History section) was removed —
// that functionality now lives in the Candidate / Election Data structure. The
// la_mla_elections table and its API routes are intentionally KEPT so existing
// election records are preserved and remain accessible; only the old UI is gone.

// ----------------------------- CANDIDATES ---------------------------------
// Standalone, Master-Data-driven Candidates workspace: a "+ Create Candidate"
// action on top and the COMPLETE candidate list (every assembly) below — no
// pre-selection needed. The assembly a candidate belongs to is chosen in the
// form from the same master-linked assembly list used across the module, and the
// list refreshes from the database immediately after every create/edit/remove.
// BUG 28 — the Party Logo slot that leads every Assembly List candidate display
// (order: Party Logo → Candidate Photo → Candidate Name). The logo resolves live
// from Party Master by the candidate's OWN party name (never an unrelated one).
// A party with no logo shows the initials placeholder; a candidate with no party
// shows a neutral slot so the layout/order stays identical everywhere.
function PartyLogoSlot({ party, partyByName, size = 20 }) {
  if (!party) return <span className="rounded bg-gray-100 border border-gray-200 shrink-0" style={{ width: size, height: size }} title="No party" />;
  return (
    <Avatar name={party} src={partyLogoFor(partyByName, party)} size={size} square
      className="bg-gray-100 border border-gray-200 shrink-0" textClassName="text-gray-500 text-[9px]" title={party} />
  );
}

const EMPTY_CAND = { assembly_id: "", photo_url: "", name: "", phone: "", address: "", date_of_birth: "", caste: "", party: "", net_worth: "", business: "", monthly_income: "", education: "", political_experience: "", previous_elections: "", current_position: "" };
function CandidatesTab({ flash, fail }) {
  const { byName: partyByName } = usePartyMaster(); // live party logos by name (BUG 27)
  const [assemblies, setAssemblies] = useState([]);
  const [candidates, setCandidates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filterAsm, setFilterAsm] = useState("");   // "" = all assemblies
  const [sortBy, setSortBy] = useState("assembly"); // "assembly" | "score"
  const [editing, setEditing] = useState(null);      // null | "new" | candidate
  const [opening, setOpening] = useState(null);      // candidate whose profile + assessment is open
  const [bundle, setBundle] = useState(null);        // per-assembly comparison (when a single assembly is selected)

  const loadAssemblies = useCallback(async () => {
    try { const d = await api("/api/leader-assessment/assemblies"); setAssemblies(d.assemblies || []); } catch { /* surfaced by the candidate load */ }
  }, []);
  const loadCandidates = useCallback(async (asmId) => {
    setLoading(true); setError("");
    try {
      const d = await api(`/api/leader-assessment/candidates${asmId ? `?assembly_id=${asmId}` : ""}`);
      setCandidates(d.candidates || []);
    } catch (e) { setError(e.message); setCandidates([]); }
    finally { setLoading(false); }
  }, []);
  const loadBundle = useCallback(async (asmId) => {
    if (!asmId) { setBundle(null); return; }
    try { setBundle(await api(`/api/leader-assessment/assemblies/${asmId}`)); } catch { setBundle(null); }
  }, []);

  useEffect(() => { loadAssemblies(); }, [loadAssemblies]);
  useEffect(() => { loadCandidates(filterAsm); loadBundle(filterAsm); }, [filterAsm, loadCandidates, loadBundle]);
  const refresh = useCallback(() => { loadCandidates(filterAsm); loadBundle(filterAsm); }, [filterAsm, loadCandidates, loadBundle]);

  // Keep the open profile/assessment modal bound to the freshest record after a
  // refresh (so the total/status reflect a just-saved assessment).
  const openingLive = opening ? (candidates.find((c) => c.id === opening.id) || opening) : null;
  // Ranked view when sorting by Total Score (desc), else the DB order (assembly).
  const view = sortBy === "score"
    ? [...candidates].sort((a, b) => (b.total - a.total) || String(a.name || "").localeCompare(String(b.name || "")))
    : candidates;

  const [deletingId, setDeletingId] = useState(null);
  async function del(c) {
    // Delete by the candidate's unique id (never the name). Its assessment and
    // election records cascade away (FKs ON DELETE CASCADE); nothing else changes.
    if (!confirm(`Are you sure you want to delete this candidate?\n\n${c.name}${c.assembly_name ? ` · ${c.assembly_name}` : ""}\n\nThis also removes its assessment and election records and cannot be undone.`)) return;
    setDeletingId(c.id);
    try { await api(`/api/leader-assessment/candidates/${c.id}`, { method: "DELETE" }); flash("Candidate deleted."); refresh(); }
    catch (e) { fail(e.message); } finally { setDeletingId(null); }
  }

  // Export the shown candidate list to PDF — each candidate's own photo embedded
  // server-side from durable storage (respects the assembly filter + sort).
  const CAND_COL_KEYS = CANDIDATE_EXPORT_COLUMNS.map((c) => c.key);
  const [exportColumns, setExportColumns] = useState(CAND_COL_KEYS);
  const [exportingFmt, setExportingFmt] = useState(""); // "pdf" | "xlsx" | ""
  const exportingPdf = exportingFmt !== "";
  async function exportList(format) {
    if (exportingFmt || view.length === 0) return;
    if (hasNoColumns(exportColumns)) { fail?.(NO_COLUMNS_MESSAGE); return; }
    setExportingFmt(format);
    try {
      const rows = await rowsWithPhotoData(view); // exact displayed photos → JPEG
      const columns = exportColumnsParam(exportColumns, CAND_COL_KEYS); // null → all
      const r = await fetch("/api/leader-assessment/candidates/export", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows, format, columns, subtitle: `${view.length} candidate${view.length === 1 ? "" : "s"} · ${new Date().toLocaleString("en-GB")}` }),
      });
      if (!r.ok) { const d = await r.json().catch(() => ({})); fail?.(d.message || "Export failed."); return; }
      const blob = await r.blob();
      if (!blob || blob.size === 0) { fail?.("The export came back empty."); return; }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = `AAP_Candidates_${new Date().toISOString().slice(0, 10)}.${format === "xlsx" ? "xlsx" : "pdf"}`;
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    } catch { fail?.("Export failed — network error."); }
    finally { setExportingFmt(""); }
  }

  return (
    <div className="space-y-5">
      <Card
        title="AAP Candidates"
        icon={Users}
        sub="Every AAP candidate across all assemblies. Click Open on a candidate to view their profile and score the 10-parameter assessment."
        right={
          <div className="flex items-center gap-2">
            <ColumnPicker columns={CANDIDATE_EXPORT_COLUMNS} selected={exportColumns} onChange={setExportColumns} />
            <button onClick={() => exportList("xlsx")} disabled={exportingPdf || view.length === 0} title="Export the shown candidate list to Excel (selected columns)" className="inline-flex items-center gap-1.5 border border-gray-200 hover:bg-gray-50 text-gray-600 px-3 py-2 rounded-lg text-sm font-semibold disabled:opacity-50">{exportingFmt === "xlsx" ? <Loader2 size={15} className="animate-spin" /> : <Database size={15} />} Export Excel</button>
            <button onClick={() => exportList("pdf")} disabled={exportingPdf || view.length === 0} title="Export the shown candidate list to PDF (selected columns, with photos)" className="inline-flex items-center gap-1.5 border border-gray-200 hover:bg-gray-50 text-gray-600 px-3 py-2 rounded-lg text-sm font-semibold disabled:opacity-50">{exportingFmt === "pdf" ? <Loader2 size={15} className="animate-spin" /> : <FileText size={15} />} Export PDF</button>
            <button onClick={() => setEditing("new")} className="inline-flex items-center gap-1.5 bg-[#164FA3] hover:bg-blue-800 text-white px-3.5 py-2 rounded-lg text-sm font-semibold">
              <Plus size={16} /> Create Candidate
            </button>
          </div>
        }
      >
        <div className="flex items-center gap-2 mb-4 flex-wrap">
          <span className="text-sm font-semibold text-gray-600 flex items-center gap-1.5"><MapPin size={15} className="text-[#164FA3]" /> Assembly</span>
          <select value={filterAsm} onChange={(e) => setFilterAsm(e.target.value)} className={`${inp} max-w-xs`}>
            <option value="">All assemblies</option>
            {assemblies.map((a) => <option key={a.id} value={a.id}>{a.name}{a.district ? ` · ${a.district}` : ""}</option>)}
          </select>
          <span className="text-sm font-semibold text-gray-600 flex items-center gap-1.5 ml-1">Sort</span>
          <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} className={`${inp} max-w-[200px]`}>
            <option value="assembly">Assembly (A–Z)</option>
            <option value="score">Total Score (high → low)</option>
          </select>
        </div>

        {loading ? <LoadingBlock /> : error ? <ErrorBlock msg={error} onRetry={refresh} /> : candidates.length === 0 ? (
          <Empty msg={filterAsm ? "No candidates for this assembly yet." : "No candidates yet."} action={<button onClick={() => setEditing("new")} className="inline-flex items-center gap-1.5 bg-[#164FA3] text-white px-3 py-2 rounded-lg text-sm font-semibold"><Plus size={15} /> Create Candidate</button>} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-gray-500"><tr>{[sortBy === "score" ? "#" : "", "Candidate", "Assembly", "District", "Current Designation", "Status", "Assessment Score", ""].map((h, i) => <th key={i} className={`px-3 py-2.5 font-semibold ${h === "Current Designation" ? "w-[150px]" : "whitespace-nowrap"}`}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-gray-100">
                {view.map((c, idx) => (
                  <tr key={c.id} className="group hover:bg-gray-50">
                    <td className="px-3 py-2.5 text-gray-400 font-bold w-8">{sortBy === "score" ? idx + 1 : ""}</td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {/* Order (BUG 28): Party Logo → Candidate Photo → Name */}
                        <PartyLogoSlot party={c.party} partyByName={partyByName} size={22} />
                        <ProfilePhoto name={c.name} src={c.photo_url} size={34} editable={false} className="bg-[#164FA3]/10 border border-gray-200 shrink-0" textClassName="text-[#164FA3]" />
                        <div className="min-w-0">
                          <div className="font-semibold text-gray-900 truncate">{c.name}</div>
                          <AgeLine person={c} />
                          {c.phone && <div className="text-[11px] text-gray-400 truncate">{c.phone}</div>}
                        </div>
                        {/* Edit / Delete right by the name — revealed on row hover /
                            keyboard focus, so no scroll to the far-right column. */}
                        <div className="ml-auto pl-2 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                          <button onClick={() => setEditing(c)} title="Edit candidate" className="p-1.5 rounded-md text-gray-500 hover:text-[#164FA3] hover:bg-[#164FA3]/10"><Pencil size={14} /></button>
                          <button onClick={() => del(c)} disabled={deletingId === c.id} title="Delete candidate" className="p-1.5 rounded-md text-gray-500 hover:text-red-600 hover:bg-red-50 disabled:opacity-50">{deletingId === c.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}</button>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-gray-700 whitespace-nowrap">{c.assembly_name || "—"}</td>
                    <td className="px-3 py-2.5 text-gray-600 whitespace-nowrap">{c.district || "—"}</td>
                    {/* Current Designation — fixed width; long names wrap inside
                        the column instead of expanding the table. Value is the
                        candidate's saved current designation (current_position). */}
                    <td className="px-3 py-2.5 align-top w-[150px] max-w-[150px]"><div className="whitespace-normal break-words text-xs font-semibold text-[#164FA3]">{c.current_position || "—"}</div></td>
                    <td className="px-3 py-2.5"><span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${c.assessment_done ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-500"}`}>{c.assessment_done ? "Completed" : "Pending"}</span></td>
                    <td className="px-3 py-2.5"><div className="flex items-center gap-2 min-w-[130px]"><ScoreBar value={c.total} max={100} showValue={false} /><span className="text-sm font-bold text-[#164FA3] w-14 text-right">{c.total}/100</span></div></td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      <button onClick={() => setOpening(c)} className="text-xs font-bold text-[#164FA3] hover:bg-[#164FA3]/10 px-2.5 py-1 rounded-lg inline-flex items-center gap-1"><ClipboardCheck size={14} /> Open</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* When a single assembly is selected, keep the rich per-assembly comparison. */}
      {filterAsm && bundle?.candidates?.length > 0 && (
        <ComparisonTab b={bundle} onChange={refresh} flash={flash} fail={fail} />
      )}

      {editing && (
        <CandidateModal
          assemblies={assemblies}
          defaultAssemblyId={filterAsm || ""}
          initial={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); flash("Candidate saved."); refresh(); }}
          fail={fail}
        />
      )}
      {openingLive && (
        <CandidateOpenModal
          c={openingLive}
          onClose={() => setOpening(null)}
          onEdit={() => { setEditing(openingLive); setOpening(null); }}
          onChange={refresh}
          flash={flash}
          fail={fail}
        />
      )}
    </div>
  );
}
function CandidateModal({ assemblies, defaultAssemblyId, initial, onClose, onSaved, fail }) {
  const [form, setForm] = useState(() => ({
    ...EMPTY_CAND,
    ...(initial || {}),
    assembly_id: initial?.assembly_id != null ? String(initial.assembly_id) : (defaultAssemblyId ? String(defaultAssemblyId) : ""),
    date_of_birth: initial?.date_of_birth ? String(initial.date_of_birth).slice(0, 10) : "",
  }));
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({}); // { assembly_id, name, _server }
  const [showElections, setShowElections] = useState(false);
  const [electionsDraft, setElectionsDraft] = useState([]); // staged rows for a NEW candidate
  const casteOptions = useActiveCastes();
  const designationOptions = useDesignations();
  const set = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setErrors((e) => (e[k] ? { ...e, [k]: undefined } : e)); };
  const age = ageOf(form.date_of_birth);
  async function persistPhoto(blob) {
    if (!blob) return null;
    const fd = new FormData(); fd.append("file", new File([blob], "photo.jpg", { type: "image/jpeg" }));
    const up = await fetch("/api/uploads", { method: "POST", body: fd }); const d = await up.json().catch(() => ({}));
    if (!up.ok) throw new Error(d.message || "Upload failed"); return d.url;
  }
  async function save() {
    if (saving) return; // ignore extra clicks while the first request is in flight
    // Validate → field-level errors; DON'T close, keep every entered value.
    const errs = {};
    if (!String(form.assembly_id).trim()) errs.assembly_id = "Select the assembly this candidate belongs to.";
    if (!form.name.trim()) errs.name = "Candidate name is required.";
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    try {
      const url = initial ? `/api/leader-assessment/candidates/${initial.id}` : `/api/leader-assessment/assemblies/${form.assembly_id}/candidates`;
      const resp = await api(url, { method: initial ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form) });
      // NEW candidate: persist any staged election history against the freshly
      // created candidate id (one insert per record → no duplicates). Existing
      // candidates manage their election history live, so nothing to flush here.
      if (!initial && resp?.id && electionsDraft.length) {
        for (const e of electionsDraft) {
          // eslint-disable-next-line no-await-in-loop
          await api(`/api/leader-assessment/candidates/${resp.id}/elections`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(e) });
        }
      }
      onSaved(); // parent closes the modal + refreshes the list + shows a toast
    } catch (e) {
      // Server error → keep the form open with all data; show a clear message.
      setErrors({ _server: e.message || "Could not save the candidate. Please try again." });
      setSaving(false);
    }
  }
  return (
    <Modal title={initial ? "Edit Candidate" : "Create AAP Candidate"} onClose={onClose}>
      <div className="flex flex-col items-center gap-1.5 pb-2">
        <ProfilePhoto name={form.name} src={form.photo_url} size={88} square editable persist={persistPhoto} onChange={(url) => set("photo_url", url || "")} className="bg-[#164FA3]/10 border border-gray-200" textClassName="text-[#164FA3]" />
        <span className="text-[11px] text-gray-400">JPG, PNG, WEBP</span>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2">
          <span className={lbl}>Assembly *</span>
          <select className={`${inp} ${errors.assembly_id ? "border-red-400 focus:ring-red-200" : ""}`} value={form.assembly_id ?? ""} onChange={(e) => set("assembly_id", e.target.value)}>
            <option value="">— select assembly —</option>
            {assemblies.map((a) => <option key={a.id} value={a.id}>{a.name}{a.district ? ` · ${a.district}` : ""}</option>)}
          </select>
          {errors.assembly_id && <span className="text-[11px] text-red-500 mt-0.5 block">{errors.assembly_id}</span>}
        </div>
        <Field label="Full Name *" full value={form.name} onChange={(v) => set("name", v)} error={errors.name} />
        <Field label="Phone" value={form.phone} onChange={(v) => set("phone", v)} /><Field label="Date of Birth" type="date" value={form.date_of_birth} onChange={(v) => set("date_of_birth", v)} />
        <div><span className={lbl}>Age (auto)</span><div className={`${inp} bg-gray-50 text-gray-600`}>{age != null ? `${age} years` : "Age not available"}</div></div>
        <div>
          <span className={lbl}>Caste</span>
          <CasteSelect value={{ caste_id: null, name: form.caste }} options={casteOptions} onPick={(p) => set("caste", p.name)} placeholder="Select from Caste Master" />
        </div>
        <div>
          {/* BUG 27 — Party from the Party Master (dropdown only, no free text).
              Stored by the master's unique name; name + logo resolve live from
              the master everywhere the candidate is shown. */}
          <span className={lbl}>Party</span>
          <PartySelect value={form.party} onChange={(v) => set("party", v)} placeholder="Select from Party Master" />
        </div>
        <Field label="Net Worth" value={form.net_worth} onChange={(v) => set("net_worth", v)} /><Field label="Business" value={form.business} onChange={(v) => set("business", v)} />
        <Field label="Monthly Income" value={form.monthly_income} onChange={(v) => set("monthly_income", v)} /><Field label="Education" value={form.education} onChange={(v) => set("education", v)} />
        <div>
          <span className={lbl}>Current Designation</span>
          {/* Same designation master as Contacts → Designation (/api/designations).
              Stored on current_position by NAME, so existing saved values keep
              showing; a legacy value not in the master is preserved as an option. */}
          <select className={inp} value={form.current_position || ""} onChange={(e) => set("current_position", e.target.value)}>
            <option value="">— Select designation —</option>
            {form.current_position && !designationOptions.some((d) => d.name === form.current_position) && (
              <option value={form.current_position}>{form.current_position}</option>
            )}
            {designationOptions.map((d) => <option key={d.id} value={d.name}>{d.name}</option>)}
          </select>
        </div>
        <Field label="Political Experience" value={form.political_experience} onChange={(v) => set("political_experience", v)} />
        <Field label="Previous Elections" value={form.previous_elections} onChange={(v) => set("previous_elections", v)} />
        <Field label="Address" full value={form.address} onChange={(v) => set("address", v)} />
      </div>

      {/* Election Data — candidate-level previous election history (Times Won,
          Party Defeated, Total Votes, Party Won). Linked to the Candidate ID. */}
      <div className="mt-3 border-t border-gray-100 pt-3">
        <button type="button" onClick={() => setShowElections((s) => !s)} className="w-full flex items-center justify-between gap-2 text-left">
          <span className="text-sm font-bold text-gray-800 flex items-center gap-2"><Vote size={15} className="text-[#164FA3]" /> Election Data <span className="text-[11px] font-medium text-gray-400">Previous election history</span></span>
          {showElections ? <ChevronUp size={16} className="text-gray-400" /> : <ChevronDown size={16} className="text-gray-400" />}
        </button>
        {showElections && (
          <div className="mt-3">
            <CandidateElections
              candidateId={initial ? initial.id : null}
              staged={electionsDraft}
              onStagedChange={setElectionsDraft}
              flash={() => {}}
              fail={(m) => setErrors({ _server: m })}
            />
            {!initial && <div className="text-[11px] text-gray-400 mt-2">These records are saved together with the new candidate.</div>}
          </div>
        )}
      </div>

      {errors._server && <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mt-3">{errors._server}</div>}
      <ModalActions onClose={onClose} onSave={save} saving={saving} />
    </Modal>
  );
}

// Candidate-level Election Data manager. Records the candidate's previous
// election history — Times Won, Party Defeated, Total Votes, Party Won — linked
// to the Candidate ID (NOT the old MLA Election History).
//   • Live mode  (candidateId set): every add/edit/delete persists immediately to
//     /candidates/[cid]/elections; deleting asks for confirmation.
//   • Staged mode (candidateId null, new candidate): rows are held locally and
//     bubbled via onStagedChange so the parent can save them right after it
//     creates the candidate — one insert per record, so no duplicates.
const EMPTY_CELEC = { times_won: "", party_defeated: "", total_votes: "", party_won: "" };
function CandidateElections({ candidateId, staged, onStagedChange, flash, fail, readOnly = false }) {
  const live = candidateId != null;
  const [rows, setRows] = useState(() => (live ? [] : (staged || [])));
  const [loading, setLoading] = useState(live);
  const [form, setForm] = useState(null); // { _mode:'new'|'edit', id?, _idx?, ...fields }
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!live) return;
    let alive = true;
    api(`/api/leader-assessment/candidates/${candidateId}/elections`)
      .then((d) => { if (alive) setRows(d.elections || []); })
      .catch((e) => fail?.(e.message))
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [live, candidateId, fail]);

  const applyStaged = (next) => { setRows(next); onStagedChange?.(next); };
  const validate = (f) => {
    for (const [k, label] of [["times_won", "Times Won"], ["total_votes", "Total Votes"]]) {
      const s = String(f[k] ?? "").trim();
      if (s === "") continue;
      const n = Number(s);
      if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return `${label} must be a whole number (0 or more).`;
    }
    return "";
  };

  async function saveRow() {
    const v = validate(form); if (v) { fail?.(v); return; }
    const payload = { times_won: form.times_won, party_defeated: form.party_defeated, total_votes: form.total_votes, party_won: form.party_won };
    if (live) {
      setBusy(true);
      try {
        if (form.id) {
          const d = await api(`/api/leader-assessment/candidates/${candidateId}/elections/${form.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
          setRows((rs) => rs.map((r) => (r.id === form.id ? d.election : r)));
        } else {
          const d = await api(`/api/leader-assessment/candidates/${candidateId}/elections`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
          setRows((rs) => [...rs, d.election]);
        }
        flash?.("Election record saved.");
        setForm(null);
      } catch (e) { fail?.(e.message); } finally { setBusy(false); }
    } else {
      if (form._idx != null) applyStaged(rows.map((r, i) => (i === form._idx ? payload : r)));
      else applyStaged([...rows, payload]);
      setForm(null);
    }
  }

  async function del(row, idx) {
    if (!confirm("Delete this election record?")) return;
    if (live) {
      try { await api(`/api/leader-assessment/candidates/${candidateId}/elections/${row.id}`, { method: "DELETE" }); setRows((rs) => rs.filter((r) => r.id !== row.id)); flash?.("Election record removed."); }
      catch (e) { fail?.(e.message); }
    } else {
      applyStaged(rows.filter((_, i) => i !== idx));
    }
  }

  if (loading) return <div className="py-4 text-sm text-gray-400 flex items-center gap-2"><Loader2 size={15} className="animate-spin" /> Loading election history…</div>;

  return (
    <div className="space-y-3">
      {rows.length === 0 && !form ? (
        <div className="text-sm text-gray-400">No previous election history recorded{readOnly ? "." : " — add one below."}</div>
      ) : (
        <div className="space-y-2">
          {rows.map((r, i) => (
            <div key={r.id ?? i} className="flex items-center gap-3 flex-wrap rounded-xl border border-gray-100 bg-gray-50/60 px-3 py-2 text-sm">
              <span className="text-[11px] font-bold text-gray-400 uppercase tracking-wide shrink-0">Election {i + 1}</span>
              <span className="text-gray-700"><span className="text-gray-400">Times Won:</span> <span className="font-semibold">{r.times_won != null && r.times_won !== "" ? r.times_won : "—"}</span></span>
              <span className="text-gray-700"><span className="text-gray-400">Party Won:</span> <span className="font-semibold">{r.party_won || "—"}</span></span>
              <span className="text-gray-700"><span className="text-gray-400">Party Defeated:</span> <span className="font-semibold">{r.party_defeated || "—"}</span></span>
              <span className="text-gray-700"><span className="text-gray-400">Total Votes:</span> <span className="font-semibold">{r.total_votes != null && r.total_votes !== "" ? nfmt(r.total_votes) : "—"}</span></span>
              {!readOnly && (
                <span className="ml-auto flex items-center gap-1 shrink-0">
                  <button type="button" onClick={() => setForm({ _mode: "edit", id: r.id, _idx: i, times_won: r.times_won ?? "", party_defeated: r.party_defeated ?? "", total_votes: r.total_votes ?? "", party_won: r.party_won ?? "" })} className="text-gray-500 hover:text-[#164FA3] p-1" title="Edit"><Pencil size={13} /></button>
                  <button type="button" onClick={() => del(r, i)} className="text-gray-400 hover:text-red-600 p-1" title="Delete"><Trash2 size={13} /></button>
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      {!readOnly && form && (
        <div className="rounded-xl border border-[#164FA3]/20 bg-[#164FA3]/5 p-3 space-y-2">
          <div className="text-[11px] font-bold text-[#164FA3] uppercase tracking-wide">{form.id != null || form._idx != null ? "Edit Election" : "New Election"}</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Field label="Times Won" type="number" value={form.times_won} onChange={(v) => setForm((f) => ({ ...f, times_won: v }))} />
            <Field label="Total Votes" type="number" value={form.total_votes} onChange={(v) => setForm((f) => ({ ...f, total_votes: v }))} />
            <div><span className={lbl}>Party Won</span><PartySelect value={form.party_won} onChange={(v) => setForm((f) => ({ ...f, party_won: v }))} /></div>
            <div><span className={lbl}>Party Defeated</span><PartySelect value={form.party_defeated} onChange={(v) => setForm((f) => ({ ...f, party_defeated: v }))} /></div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setForm(null)} className="px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">Cancel</button>
            <button type="button" onClick={saveRow} disabled={busy} className="px-3 py-1.5 text-sm bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white rounded-lg font-semibold inline-flex items-center gap-1.5">{busy ? <Loader2 size={14} className="animate-spin" /> : null} Save Record</button>
          </div>
        </div>
      )}

      {!readOnly && !form && (
        <button type="button" onClick={() => setForm({ _mode: "new", ...EMPTY_CELEC })} className="inline-flex items-center gap-1 text-sm font-semibold text-[#164FA3] hover:underline"><Plus size={14} /> Add Election</button>
      )}
    </div>
  );
}

// ---------------------------- ASSESSMENT ----------------------------------
// The 10-parameter score editor for ONE candidate, embedded in that candidate's
// Open view (CandidateOpenModal). Scores load from the DB, the total is ALWAYS
// computed (never typed), each entry is clamped to 1..10, and a refresh re-seeds
// from c.assessment so nothing is lost. Saving upserts only this candidate's
// assessment row (no duplicate rows, other candidates untouched).
function AssessmentEditor({ c, endpoint, onChange, flash, fail }) {
  const url = endpoint || `/api/leader-assessment/candidates/${c.id}/assessment`;
  const [scores, setScores] = useState(() => Object.fromEntries(PARAMS.map((p) => [p.key, c.assessment?.[p.key] ?? ""])));
  const [saving, setSaving] = useState(false);
  useEffect(() => { setScores(Object.fromEntries(PARAMS.map((p) => [p.key, c.assessment?.[p.key] ?? ""]))); }, [c.id, c.assessment]);
  const total = PARAMS.reduce((s, p) => s + (Number(scores[p.key]) || 0), 0);
  // Live completion progress — a parameter counts only with a valid score (>0),
  // the SAME rule the backend uses (assessmentComplete). All 10 → Completed.
  const filledParams = PARAMS.filter((p) => Number(scores[p.key]) > 0);
  const completedCount = filledParams.length;
  const isComplete = completedCount === PARAMS.length;
  const missing = PARAMS.filter((p) => !(Number(scores[p.key]) > 0));
  function setScore(k, v) {
    if (v === "") return setScores((s) => ({ ...s, [k]: "" }));
    let n = Math.floor(Number(v)); if (isNaN(n)) return; n = Math.max(SCORE_MIN, Math.min(SCORE_MAX, n));
    setScores((s) => ({ ...s, [k]: n }));
  }
  async function save() {
    if (saving) return; // prevent duplicate submissions
    setSaving(true);
    try { await api(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(scores) }); flash(`Assessment saved for ${c.name}.`); onChange(); }
    catch (e) { fail(e.message); } finally { setSaving(false); }
  }
  return (
    <div>
      {/* Assessment progress — X/10 completed + status. Backend re-validates on
          save; this is the live in-form indicator. */}
      <div className="mb-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-gray-400">Assessment Progress</span>
          <span className="text-sm font-bold text-gray-800 tabular-nums">{completedCount} / {PARAMS.length} completed</span>
          <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${isComplete ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>{isComplete ? "Completed" : "Incomplete"}</span>
        </div>
        <div className="w-40 h-2 bg-gray-100 rounded-full overflow-hidden">
          <div className={`h-full rounded-full ${isComplete ? "bg-emerald-500" : "bg-[#164FA3]"}`} style={{ width: `${(completedCount / PARAMS.length) * 100}%` }} />
        </div>
      </div>
      <div className="space-y-2">
        {PARAMS.map((p, i) => (
          <div key={p.key} className="flex items-center gap-3">
            <span className="text-sm text-gray-700 w-56 shrink-0"><span className="text-gray-400 mr-1">{i + 1}.</span>{p.label}</span>
            <ScoreBar value={scores[p.key]} />
            <div className="flex items-center gap-1 shrink-0">
              <input type="number" min={SCORE_MIN} max={SCORE_MAX} step={1} value={scores[p.key]} onChange={(e) => setScore(p.key, e.target.value)} className="w-14 border border-gray-200 rounded-lg px-2 py-1 text-sm text-center outline-none focus:ring-2 focus:ring-[#164FA3]/40" />
              <span className="text-xs text-gray-400 font-semibold w-6">/10</span>
            </div>
          </div>
        ))}
      </div>
      {!isComplete && missing.length > 0 && (
        <div className="mt-3 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          <span className="font-semibold">{missing.length} parameter{missing.length === 1 ? "" : "s"} still needed for completion:</span>{" "}
          {missing.map((p) => p.label).join(", ")}
        </div>
      )}
      <div className="mt-3 pt-3 border-t border-gray-100 flex items-center justify-between">
        <span className="text-sm font-semibold text-gray-700">TOTAL (auto)</span>
        <div className="flex items-center gap-3">
          <span className={`text-xl font-bold ${total >= 70 ? "text-emerald-600" : "text-[#164FA3]"}`}>{total} / 100</span>
          <SaveBtn onClick={save} saving={saving} />
        </div>
      </div>
    </div>
  );
}
// The candidate's "Open" view: complete profile + the 10-parameter assessment
// interface together on the same page (a modal, NOT a separate route). Profile
// fields are read-only here (Edit opens the full form); the assessment saves,
// reloads and re-totals through AssessmentEditor.
function CandidateOpenModal({ c, onClose, onEdit, onChange, flash, fail }) {
  const { byName: partyByName } = usePartyMaster(); // live party logos by name
  const rows = [
    ["Assembly", c.assembly_name], ["District", c.district],
    ["Phone", c.phone],
    ["Caste", c.caste], ["Current Designation", c.current_position],
    ["Net Worth", c.net_worth], ["Business", c.business],
    ["Monthly Income", c.monthly_income], ["Education", c.education],
    ["Political Experience", c.political_experience],
    ["Previous Elections", c.previous_elections], ["Address", c.address],
  ];
  return (
    <Modal title={`Candidate · ${c.name}`} onClose={onClose} wide>
      <div className="space-y-5">
        {/* Complete profile */}
        <div className="flex items-start gap-4">
          <ProfilePhoto name={c.name} src={c.photo_url} size={72} square editable={false} className="bg-[#164FA3]/10 border border-gray-200 shrink-0" textClassName="text-[#164FA3]" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              {/* Party Logo — resolved live from Party Master by the candidate's
                  party name (same mapping the Assembly list uses). */}
              <PartyLogoSlot party={c.party} partyByName={partyByName} size={24} />
              <h3 className="text-lg font-bold text-gray-900 truncate">{c.name}</h3>
              {c.party && <span className="text-xs font-semibold text-gray-500">{c.party}</span>}
              <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${c.assessment_done ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-500"}`}>{c.assessment_done ? "Completed" : "Pending"}</span>
              <span className="text-sm font-bold text-[#164FA3]">{c.total}/100</span>
            </div>
            <AgeLine person={c} />
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5 mt-3 text-xs">
              {rows.map(([k, v]) => (
                <div key={k} className="min-w-0"><span className="text-gray-400">{k}</span><div className="text-gray-800 font-medium truncate" title={v || ""}>{v || "—"}</div></div>
              ))}
            </div>
            <button onClick={onEdit} className="mt-3 text-xs font-semibold text-[#164FA3] hover:underline inline-flex items-center gap-1"><Pencil size={13} /> Edit profile</button>
          </div>
        </div>
        {/* Election Data — candidate-level previous election history (live: add /
            edit / delete persist immediately against this candidate id). */}
        <div className="border-t border-gray-100 pt-4">
          <h4 className="font-bold text-gray-900 flex items-center gap-2 mb-1"><Vote size={16} className="text-[#164FA3]" /> Election Data</h4>
          <p className="text-xs text-gray-400 mb-3">Previous election history — Times Won, Party Defeated, Total Votes, Party Won.</p>
          <CandidateElections candidateId={c.id} flash={flash} fail={fail} />
        </div>
        {/* 10-parameter assessment interface */}
        <div className="border-t border-gray-100 pt-4">
          <h4 className="font-bold text-gray-900 flex items-center gap-2 mb-1"><ClipboardCheck size={16} className="text-[#164FA3]" /> 10-Parameter Assessment</h4>
          <p className="text-xs text-gray-400 mb-3">Each parameter is scored 1–10. The total is calculated automatically out of 100.</p>
          <AssessmentEditor c={c} onChange={onChange} flash={flash} fail={fail} />
        </div>
      </div>
    </Modal>
  );
}

// ----------------------------- COMPARISON ---------------------------------
function ComparisonTab({ b, onChange, flash, fail }) {
  const ranked = b.candidates;
  if (ranked.length === 0) return <Empty msg="No AAP candidates to compare yet. Add candidates and score them first." />;

  // ONE unified comparison: the sitting MLA is the first column, followed by all
  // AAP candidates — the single source of truth for parameter-wise scores and
  // totals. MLA scores come ONLY from the actual MLA assessment (b.mla.assessment);
  // nothing is invented. A parameter with no stored MLA score shows "N/A", and an
  // MLA with no assessment at all shows "Not Assessed" for its total.
  // MLA is scoped to THIS assembly only (b.mla comes from this assembly's bundle),
  // so it can never show another assembly's MLA. Candidate/MLA photos + data come
  // straight from their saved profiles.
  const mla = b.mla;
  const mlaAssessed = !!(mla && PARAMS.some((p) => mla.assessment?.[p.key] != null));
  const columns = [];
  if (mla && mla.name) columns.push({ id: "mla", name: mla.name, role: "Sitting MLA", isMla: true, photo: mla.photo_url, assessment: mla.assessment || {}, total: mla.total, assessed: mlaAssessed });
  ranked.forEach((c, i) => columns.push({ id: `c${c.id}`, name: c.name, role: `Candidate ${i + 1}`, isMla: false, photo: c.photo_url, assessment: c.assessment || {}, total: c.total, assessed: true }));

  // Highest score per parameter (across MLA + all candidates); unscored (null)
  // counts as nothing. Totals only rank columns that carry a real assessment, so
  // a not-assessed MLA never wins the total highlight.
  const maxOf = (key) => Math.max(0, ...columns.map((col) => Number(col.assessment?.[key]) || 0));
  const maxTotal = Math.max(0, ...columns.filter((col) => col.assessed).map((col) => Number(col.total) || 0));
  return (
    <div className="space-y-4">
      {/* THE ONE comparison for the whole Full View: the sitting MLA is the first
          column, followed by every AAP candidate — one combined 10-parameter table.
          There is deliberately NO separate MLA profile card and NO second MLA-vs-
          candidate section; the MLA lives only as a column here (photo + name in
          the header, its own scores + total). */}
      <Card title="MLA + Candidate 10-Parameter Comparison" icon={BarChart3} sub="Sitting MLA and all AAP candidates side by side, scored on the same 10 parameters. Highest score in each row is highlighted; scroll sideways if needed.">
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[560px]">
            <thead><tr><th className="px-3 py-2 text-left font-semibold text-gray-500 min-w-[150px] align-bottom">Parameter</th>{columns.map((col) => (
              <th key={col.id} className={`px-3 py-2 text-center font-semibold text-gray-900 min-w-[110px] align-bottom ${col.isMla ? "bg-blue-50" : ""}`}>
                <div className="flex flex-col items-center gap-1.5">
                  <PassportPhoto name={col.name} src={col.photo} w={40} />
                  <div className="leading-tight">
                    <div className="truncate max-w-[120px]">{col.name}</div>
                    <div className="text-[10px] font-medium text-gray-400 uppercase tracking-wide">{col.role}</div>
                  </div>
                </div>
              </th>
            ))}</tr></thead>
            <tbody className="divide-y divide-gray-100">
              {PARAMS.map((p) => { const mx = maxOf(p.key); return (
                <tr key={p.key}>
                  <td className="px-3 py-2 text-gray-600">{p.label} <span className="text-gray-400">/10</span></td>
                  {columns.map((col) => {
                    const v = col.assessment?.[p.key];
                    const hi = v != null && Number(v) === mx && mx > 0;
                    const display = v != null ? v : (col.isMla ? "N/A" : "—");
                    return <td key={col.id} className={`px-3 py-2 text-center ${hi ? "bg-emerald-50 font-bold text-emerald-700" : col.isMla ? "bg-blue-50/40 text-gray-700" : ""}`}>{display}</td>;
                  })}
                </tr>
              ); })}
              <tr className="bg-gray-50 font-bold">
                <td className="px-3 py-2.5 text-gray-900">TOTAL / 100</td>
                {columns.map((col) => {
                  if (col.isMla && !col.assessed) return <td key={col.id} className="px-3 py-2.5 text-center bg-blue-50/60 text-gray-400 font-semibold">Not Assessed</td>;
                  const hi = Number(col.total) === maxTotal && maxTotal > 0;
                  return <td key={col.id} className={`px-3 py-2.5 text-center ${hi ? "bg-amber-100 text-amber-800" : col.isMla ? "bg-blue-50/60 text-[#164FA3]" : "text-[#164FA3]"}`}>{col.total}</td>;
                })}
              </tr>
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Automatic Ranking" icon={Trophy} sub="Ranking is computed from total score. Tie-breaker: Winning Ability → Public Acceptability → earliest added.">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {ranked.map((c, i) => {
            const Icon = RANK_ICON[c.rank - 1] || Award;
            return (
              <div key={c.id} className={`rounded-2xl border p-4 text-center ${c.rank === 1 && c.total > 0 ? "border-[#FCB712] bg-amber-50" : "border-gray-100"}`}>
                <Icon size={26} className={`mx-auto ${RANK_COLOR[c.rank - 1] || "text-gray-400"}`} />
                <div className="text-xs font-bold text-gray-400 mt-1">Rank {c.rank}{c.tied ? " (tie)" : ""}</div>
                <div className="font-bold text-gray-900 truncate">{c.name}</div>
                <div className="text-lg font-bold text-[#164FA3]">{c.total}/100</div>
              </div>
            );
          })}
        </div>
      </Card>

      <Recommendation b={b} ranked={ranked} onChange={onChange} flash={flash} fail={fail} />
    </div>
  );
}

function Recommendation({ b, ranked, onChange, flash, fail }) {
  const strongest = ranked.find((c) => c.rank === 1 && c.total > 0);
  const seed = () => {
    const s = b.strategy || {};
    return {
      mla_biggest_weakness: "", aap_biggest_strength: "", target_community: "", target_booth: "", main_issue: "",
      election_issue_1: "", election_issue_2: "", election_issue_3: "",
      ...s,
      // Candidate 1/2/3 kept as id strings for the <select> (or "" when unset).
      candidate_1_id: s.candidate_1_id != null ? String(s.candidate_1_id) : "",
      candidate_2_id: s.candidate_2_id != null ? String(s.candidate_2_id) : "",
      candidate_3_id: s.candidate_3_id != null ? String(s.candidate_3_id) : "",
    };
  };
  const [form, setForm] = useState(seed);
  const [saving, setSaving] = useState(false);
  useEffect(() => { setForm(seed()); /* eslint-disable-next-line */ }, [b.assembly.id, b.strategy]);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  async function save() {
    setSaving(true);
    try { await api(`/api/leader-assessment/assemblies/${b.assembly.id}/strategy`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form) }); flash("Recommendation saved."); onChange(); }
    catch (e) { fail(e.message); } finally { setSaving(false); }
  }
  const strengths = strongest ? PARAMS.map((p) => ({ label: p.label, v: Number(strongest.assessment?.[p.key]) || 0 })).sort((a, b2) => b2.v - a.v).slice(0, 3).filter((x) => x.v > 0) : [];
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <Card title="Final Recommendation" icon={Star}>
        {strongest ? (
          <>
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex items-center gap-3">
              <Trophy size={22} className="text-[#FCB712]" />
              <div><div className="text-xs text-emerald-700 font-semibold">Recommended Candidate (auto-selected)</div><div className="font-bold text-gray-900 text-lg">{strongest.name}</div><div className="text-sm text-gray-600">Rank {strongest.rank} · {strongest.total}/100</div></div>
            </div>
            {strengths.length > 0 && (
              <div className="mt-3">
                <div className={lbl}>Why this candidate ranks highest</div>
                <ul className="space-y-1">{strengths.map((s) => <li key={s.label} className="text-sm text-gray-700 flex items-center gap-2"><CheckCircle2 size={14} className="text-emerald-500" /> Strong {s.label} ({s.v}/10)</li>)}</ul>
              </div>
            )}
          </>
        ) : <Empty msg="Assessment not completed — no recommended candidate yet." />}
      </Card>
      <Card title="Election Strategy" icon={Target} right={<SaveBtn onClick={save} saving={saving} />}>
        <div className="space-y-3">
          {/* Candidate 1/2/3 (B) — dropdowns of THIS assembly's existing candidates,
              saved by candidate ID. The same candidate can't fill two slots. */}
          <div>
            <span className={lbl}><UserSquare2 size={12} className="inline mr-1" />Priority Candidates</span>
            {(b.candidates || []).length === 0 ? (
              <div className="text-xs text-gray-400">Add AAP candidates to this assembly to designate Candidate 1 / 2 / 3.</div>
            ) : (
              <div className="space-y-2">
                {[1, 2, 3].map((n) => {
                  const key = `candidate_${n}_id`;
                  const others = [1, 2, 3].filter((m) => m !== n).map((m) => form[`candidate_${m}_id`]).filter(Boolean);
                  return (
                    <div key={n} className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-gray-500 w-24 shrink-0">Candidate {n}</span>
                      <select className={inp} value={form[key] ?? ""} onChange={(e) => set(key, e.target.value)}>
                        <option value="">— none —</option>
                        {(b.candidates || []).map((c) => (
                          <option key={c.id} value={String(c.id)} disabled={others.includes(String(c.id))}>{c.name}{others.includes(String(c.id)) ? " (already selected)" : ""}</option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          <div><span className={lbl}><ShieldAlert size={12} className="inline mr-1" />MLA's Major Weakness</span><textarea rows={2} className={inp} value={form.mla_biggest_weakness ?? ""} onChange={(e) => set("mla_biggest_weakness", e.target.value)} /></div>
          <div><span className={lbl}><Star size={12} className="inline mr-1" />AAP Candidate's Major Strength</span><textarea rows={2} className={inp} value={form.aap_biggest_strength ?? ""} onChange={(e) => set("aap_biggest_strength", e.target.value)} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><span className={lbl}>Key Community / Group</span><input className={inp} value={form.target_community ?? ""} onChange={(e) => set("target_community", e.target.value)} /></div>
            <div><span className={lbl}>Target Booth</span><input className={inp} value={form.target_booth ?? ""} onChange={(e) => set("target_booth", e.target.value)} /></div>
          </div>
          {/* Three independent Election Issues (§1.7). Each is its own field/column;
              editing one never overwrites the others. */}
          <div><span className={lbl}><Vote size={12} className="inline mr-1" />Election Issue 1</span><textarea rows={2} className={inp} value={form.election_issue_1 ?? ""} onChange={(e) => set("election_issue_1", e.target.value)} /></div>
          <div><span className={lbl}><Vote size={12} className="inline mr-1" />Election Issue 2</span><textarea rows={2} className={inp} value={form.election_issue_2 ?? ""} onChange={(e) => set("election_issue_2", e.target.value)} /></div>
          <div><span className={lbl}><Vote size={12} className="inline mr-1" />Election Issue 3</span><textarea rows={2} className={inp} value={form.election_issue_3 ?? ""} onChange={(e) => set("election_issue_3", e.target.value)} /></div>
        </div>
      </Card>
    </div>
  );
}

// ----------------------------- ANALYSIS -----------------------------------
function AnalysisTab({ b, onChange, flash, fail }) {
  const [reasons, setReasons] = useState(() => padTo(b.analysis?.reasons_won, 3));
  const [weaknesses, setWeaknesses] = useState(() => padTo(b.analysis?.weaknesses, 10));
  const [strengths, setStrengths] = useState(() => padTo(b.analysis?.strengths, 5));
  const [social, setSocial] = useState(() => seedSocial(b.social));
  const [casteOptions, setCasteOptions] = useState([]);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setReasons(padTo(b.analysis?.reasons_won, 3)); setWeaknesses(padTo(b.analysis?.weaknesses, 10)); setStrengths(padTo(b.analysis?.strengths, 5)); setSocial(seedSocial(b.social));
  }, [b.assembly.id, b.analysis, b.social]);
  // Load the ACTIVE Caste Master so new selections come only from it. Deactivated
  // castes are intentionally excluded here (historical rows still show their
  // stored name via CasteSelect).
  useEffect(() => {
    let alive = true;
    api("/api/leader-assessment/castes?active=1").then((d) => { if (alive) setCasteOptions(d.castes || []); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  async function saveAnalysis() {
    setSaving(true);
    try { await api(`/api/leader-assessment/assemblies/${b.assembly.id}/analysis`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reasons_won: reasons, weaknesses, strengths }) }); flash("Political analysis saved."); onChange(); }
    catch (e) { fail(e.message); } finally { setSaving(false); }
  }
  // Percentage is validated to a number in [0, 100] (numeric only). Out-of-range
  // input is clamped to the bound; non-numeric input is ignored. We never
  // auto-normalise the set to sum to 100 — user-entered values are kept as-is.
  const setPct = (i, val) => {
    if (String(val).trim() === "") return setSocial((a) => a.map((x, j) => (j === i ? { ...x, percentage: "" } : x)));
    let n = Number(val);
    if (!Number.isFinite(n)) return;
    n = Math.max(0, Math.min(100, n));
    setSocial((a) => a.map((x, j) => (j === i ? { ...x, percentage: n } : x)));
  };
  const combinedPct = social.reduce((s, r) => s + (Number(r.percentage) || 0), 0);
  async function saveSocial() {
    // Keep only rows that carry a community (from the master, or a legacy name).
    const rows = social.filter((r) => r.caste_id != null || String(r.name || "").trim());
    for (const r of rows) {
      const raw = String(r.percentage ?? "").trim();
      if (raw !== "") {
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0 || n > 100) { fail("Each community percentage must be a number between 0 and 100."); return; }
      }
    }
    // No duplicate community in the list.
    const seen = new Set();
    for (const r of rows) {
      const key = r.caste_id != null ? `id:${r.caste_id}` : `nm:${String(r.name).trim().toLowerCase()}`;
      if (seen.has(key)) { fail(`Duplicate community "${r.name}" — each caste can be listed only once.`); return; }
      seen.add(key);
    }
    const payload = rows.map((r) => ({ caste_id: r.caste_id ?? null, name: r.name, percentage: r.percentage }));
    try { await api(`/api/leader-assessment/assemblies/${b.assembly.id}/social`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rows: payload }) }); flash("Social profile saved."); onChange(); }
    catch (e) { fail(e.message); }
  }
  const numbered = (title, items, setItems, accent) => (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-2">{title}</div>
      <div className="space-y-2">
        {items.map((v, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className={`text-xs font-bold w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${accent}`}>{i + 1}</span>
            <input className={inp} value={v} onChange={(e) => setItems((arr) => arr.map((x, j) => (j === i ? e.target.value : x)))} />
          </div>
        ))}
      </div>
    </div>
  );
  return (
    <div className="space-y-4">
      <Card title="Political Analysis" icon={Brain} right={<SaveBtn onClick={saveAnalysis} saving={saving} />}>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Order: Weakness → Strength → Winning (values/edit unchanged). */}
          {numbered("Top 10 Weaknesses", weaknesses, setWeaknesses, "bg-red-100 text-red-600")}
          {numbered("Top 5 Strengths", strengths, setStrengths, "bg-[#164FA3]/10 text-[#164FA3]")}
          {numbered("Top 3 Reasons for Winning", reasons, setReasons, "bg-emerald-100 text-emerald-700")}
        </div>
      </Card>
      <Card title="Assembly Social Profile" icon={Users} sub="Top castes / communities. Each community is chosen from the centralized Caste Master; percentages are validated 0–100 and never auto-adjusted. Add new castes under Administration → Caste Master." right={<SaveBtn onClick={saveSocial} />}>
        <div className="space-y-3">
          {social.map((row, i) => {
            const pct = Number(row.percentage) || 0;
            return (
              <div key={i} className="flex items-center gap-3">
                <span className="text-xs font-bold text-gray-400 w-14 shrink-0">Caste {i + 1}</span>
                <CasteSelect
                  value={{ caste_id: row.caste_id, name: row.name }}
                  options={casteOptions}
                  onPick={(picked) => setSocial((a) => a.map((x, j) => (j === i ? { ...x, caste_id: picked.caste_id, name: picked.name } : x)))}
                />
                <div className="flex-1 hidden sm:block"><div className="h-2 bg-gray-100 rounded-full overflow-hidden"><div className="h-full bg-[#164FA3] rounded-full" style={{ width: `${Math.min(100, pct)}%` }} /></div></div>
                <div className="relative shrink-0"><input type="number" min={0} max={100} step="0.1" className={`${inp} w-24 pr-6`} placeholder="%" value={row.percentage} onChange={(e) => setPct(i, e.target.value)} /><span className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">%</span></div>
                <button onClick={() => setSocial((a) => a.filter((_, j) => j !== i))} className="text-gray-400 hover:text-red-600 p-1.5 shrink-0" title="Remove"><X size={14} /></button>
              </div>
            );
          })}
        </div>
        <div className="mt-3 flex items-center justify-between border-t border-gray-100 pt-3">
          <button onClick={() => setSocial((a) => [...a, { caste_id: null, name: "", percentage: "" }])} className="inline-flex items-center gap-1 text-sm font-semibold text-[#164FA3] hover:underline"><Plus size={14} /> Add Community</button>
          <div className="text-sm">
            <span className="text-gray-500 mr-2">Combined</span>
            <span className={`font-bold ${combinedPct > 100 ? "text-red-600" : "text-gray-800"}`}>{Math.round(combinedPct * 10) / 10}%</span>
          </div>
        </div>
        {combinedPct > 100 && <div className="text-[11px] text-red-500 mt-1 text-right">The listed percentages add up to over 100%. Values are kept exactly as entered — adjust them if needed.</div>}
      </Card>
    </div>
  );
}

// --------------------------- Caste Master ----------------------------------
// Centralized Caste / Community master management. Admins can Add, Edit, Search,
// and Activate/Deactivate castes. Every caste has a Unique ID, Name, Status and
// Created/Updated timestamps. Deactivating never deletes and never touches
// historical records — it only stops a caste appearing for NEW selections.
export function CasteMaster({ flash, fail }) {
  const [castes, setCastes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(true);
  const [editing, setEditing] = useState(null); // null | {} (new) | caste (edit)
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await api("/api/leader-assessment/castes");
      setCastes(d.castes || []);
    } catch (e) { fail(e.message); } finally { setLoading(false); }
  }, [fail]);
  useEffect(() => { load(); }, [load]);

  const q = search.trim().toLowerCase();
  const visible = castes.filter((c) => (showInactive || c.is_active) && (!q || c.name.toLowerCase().includes(q)));

  async function toggleActive(c) {
    setBusyId(c.id);
    try {
      await api(`/api/leader-assessment/castes/${c.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ is_active: !c.is_active }) });
      flash(c.is_active ? `"${c.name}" deactivated.` : `"${c.name}" activated.`);
      await load();
    } catch (e) { fail(e.message); } finally { setBusyId(null); }
  }
  async function removeCaste(c) {
    const used = c.usage_count > 0 ? `\n\nIt is used by ${c.usage_count} record${c.usage_count === 1 ? "" : "s"} — those keep their recorded caste name, but lose the link to this master entry.` : "";
    if (!confirm(`Delete "${c.name}" from the Caste Master? This cannot be undone.${used}\n\nTip: use Deactivate instead to keep it but hide it from new selections.`)) return;
    setBusyId(c.id);
    try {
      await api(`/api/leader-assessment/castes/${c.id}`, { method: "DELETE" });
      flash(`"${c.name}" deleted.`);
      await load();
    } catch (e) { fail(e.message); } finally { setBusyId(null); }
  }

  return (
    <div className="space-y-4">
      <Card
        title="Caste / Community Master"
        icon={Database}
        sub="The single source of truth for every Caste / Community used in Leader Assessment. Add, edit, search and activate/deactivate here."
        right={<button onClick={() => setEditing({})} className="inline-flex items-center gap-1.5 bg-[#164FA3] hover:bg-blue-800 text-white px-3.5 py-2 rounded-lg text-sm font-semibold"><Plus size={15} /> Add Caste</button>}
      >
        <div className="flex items-center gap-3 flex-wrap mb-4">
          <div className="relative flex-1 min-w-[200px]">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search castes / communities…" className={`${inp} pl-9`} />
          </div>
          <label className="flex items-center gap-2 text-sm text-gray-600 select-none cursor-pointer">
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} className="rounded border-gray-300" />
            Show deactivated
          </label>
        </div>

        {loading ? (
          <div className="py-10 flex items-center justify-center text-gray-400"><Loader2 className="animate-spin mr-2" size={18} /> Loading…</div>
        ) : visible.length === 0 ? (
          <div className="py-10 text-center text-sm text-gray-400">{castes.length === 0 ? "No castes yet. Click “Add Caste” to create the first one." : "No castes match your search."}</div>
        ) : (
          <div className="overflow-x-auto -mx-1">
            <table className="w-full text-sm min-w-[640px]">
              <thead>
                <tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-gray-400 border-b border-gray-100">
                  <th className="py-2 pr-3 w-16">ID</th>
                  <th className="py-2 pr-3">Name</th>
                  <th className="py-2 pr-3 w-24">Status</th>
                  <th className="py-2 pr-3 w-20">Used</th>
                  <th className="py-2 pr-3 w-36">Created</th>
                  <th className="py-2 pr-3 w-36">Updated</th>
                  <th className="py-2 pr-3 w-40 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((c) => (
                  <tr key={c.id} className="border-b border-gray-50 hover:bg-gray-50/60">
                    <td className="py-2.5 pr-3 text-gray-400 font-mono text-xs">#{c.id}</td>
                    <td className="py-2.5 pr-3 font-semibold text-gray-800">{c.name}</td>
                    <td className="py-2.5 pr-3">
                      <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${c.is_active ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-500"}`}>{c.is_active ? "Active" : "Deactivated"}</span>
                    </td>
                    <td className="py-2.5 pr-3 text-gray-500">{c.usage_count}</td>
                    <td className="py-2.5 pr-3 text-gray-500 text-xs">{fmtDateTime(c.created_at)}</td>
                    <td className="py-2.5 pr-3 text-gray-500 text-xs">{fmtDateTime(c.updated_at)}</td>
                    <td className="py-2.5 pr-3">
                      <div className="flex items-center justify-end gap-1">
                        <button onClick={() => setEditing(c)} className="text-gray-500 hover:text-[#164FA3] p-1.5 rounded-md hover:bg-blue-50" title="Edit"><Pencil size={15} /></button>
                        <button onClick={() => toggleActive(c)} disabled={busyId === c.id} className={`p-1.5 rounded-md ${c.is_active ? "text-gray-500 hover:text-red-600 hover:bg-red-50" : "text-gray-500 hover:text-emerald-600 hover:bg-emerald-50"}`} title={c.is_active ? "Deactivate" : "Activate"}>
                          {busyId === c.id ? <Loader2 size={15} className="animate-spin" /> : c.is_active ? <Power size={15} /> : <Check size={15} />}
                        </button>
                        <button onClick={() => removeCaste(c)} disabled={busyId === c.id} className="p-1.5 rounded-md text-gray-400 hover:text-red-600 hover:bg-red-50" title="Delete"><Trash2 size={15} /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {editing && <CasteEditor caste={editing} existing={castes} onClose={() => setEditing(null)} onSaved={(msg) => { setEditing(null); flash(msg); load(); }} fail={fail} />}
    </div>
  );
}

function CasteEditor({ caste, existing, onClose, onSaved, fail }) {
  const isNew = !caste?.id;
  const [name, setName] = useState(caste?.name || "");
  const [active, setActive] = useState(caste?.is_active !== false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  // Live client-side duplicate hint (case-insensitive) so the admin sees the
  // clash before submitting; the server enforces it authoritatively too.
  const norm = name.replace(/\s+/g, " ").trim().toLowerCase();
  const dup = norm && (existing || []).some((c) => c.id !== caste?.id && c.name.trim().toLowerCase() === norm);

  async function save() {
    const clean = name.replace(/\s+/g, " ").trim();
    if (!clean) { setErr("Caste / community name is required."); return; }
    if (dup) { setErr(`"${clean}" already exists in the caste master.`); return; }
    setSaving(true); setErr("");
    const body = { name: clean, is_active: active };
    try {
      if (isNew) {
        await api("/api/leader-assessment/castes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        onSaved(`"${clean}" added to the caste master.`);
      } else {
        await api(`/api/leader-assessment/castes/${caste.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        onSaved(`"${clean}" updated.`);
      }
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  }

  return (
    <Modal title={isNew ? "Add Caste / Community" : "Edit Caste / Community"} onClose={onClose}>
      <div className="space-y-4">
        <div>
          <label className={lbl}>Caste Name <span className="text-red-500">*</span></label>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Yadav, Sahu, Satnami…" className={inp} />
          {dup && <div className="text-[11px] text-amber-600 mt-1">This name already exists in the caste master.</div>}
        </div>
        <label className="flex items-center gap-2 text-sm text-gray-700 select-none cursor-pointer">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="rounded border-gray-300" />
          Active <span className="text-gray-400">(available for new selections)</span>
        </label>
        {!isNew && caste?.usage_count > 0 && !active && (
          <div className="text-[11px] text-gray-500 bg-gray-50 border border-gray-100 rounded-lg p-2.5">
            This caste is used by {caste.usage_count} record{caste.usage_count === 1 ? "" : "s"}. Deactivating keeps every existing record valid and unchanged — it only removes the caste from new selection lists.
          </div>
        )}
        {err && <div className="text-sm text-red-600">{err}</div>}
      </div>
      <ModalActions onClose={onClose} onSave={save} saving={saving} />
    </Modal>
  );
}

// Searchable single-select bound to the ACTIVE Caste Master (plus, when editing a
// historical row, its own possibly-deactivated caste so the value still shows).
// Emits { caste_id, name } on pick. `value` = { caste_id, name }.
function CasteSelect({ value, options, onPick, placeholder = "Select community / caste" }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const label = value?.name || "";
  const ql = q.trim().toLowerCase();
  const list = (options || []).filter((c) => !ql || c.name.toLowerCase().includes(ql));
  // A historical caste that's been deactivated won't be in `options`; surface it
  // (disabled) so the reader still understands what's stored.
  const historicalMissing = value?.caste_id != null && !(options || []).some((c) => c.id === value.caste_id);

  return (
    <div className="relative max-w-xs w-full">
      <button type="button" onClick={() => { setOpen((o) => !o); setQ(""); }} className={`${inp} flex items-center justify-between gap-2 text-left`}>
        <span className={label ? "text-gray-800 truncate" : "text-gray-400"}>{label || placeholder}</span>
        <ChevronDown size={15} className="text-gray-400 shrink-0" />
      </button>
      {historicalMissing && <div className="text-[10px] text-amber-600 mt-0.5">Recorded value (this caste is now deactivated)</div>}
      {open && (
        <>
          <div className="fixed inset-0 z-[60]" onClick={() => setOpen(false)} />
          <div className="absolute z-[61] mt-1 w-full bg-white border border-gray-200 rounded-lg shadow-lg max-h-60 overflow-auto">
            <div className="p-2 sticky top-0 bg-white border-b border-gray-100">
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…" className={`${inp} text-sm py-1.5`} />
            </div>
            {list.length === 0 ? (
              <div className="px-3 py-3 text-sm text-gray-400">No active castes match. Add it under Administration → Caste Master.</div>
            ) : list.map((c) => (
              <button key={c.id} type="button" onClick={() => { onPick({ caste_id: c.id, name: c.name }); setOpen(false); }} className={`w-full text-left px-3 py-2 text-sm hover:bg-blue-50 flex items-center justify-between gap-2 ${value?.caste_id === c.id ? "bg-blue-50/60 font-semibold text-[#164FA3]" : "text-gray-700"}`}>
                <span className="truncate">{c.name}</span>
                {value?.caste_id === c.id && <Check size={14} className="text-[#164FA3] shrink-0" />}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function fmtDateTime(v) {
  if (!v) return "—";
  const d = new Date(v);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

// --------------------------- Polling Station Master ------------------------
// Assembly-wise polling data (Total Booths / Total Voters / Male / Female). Every
// record is keyed to its assembly by ID (never by name), so data is never mixed
// between assemblies. An assembly with no record shows "No polling data available"
// rather than a fake 0. Search/select an assembly, then edit its figures.
export function PollingMaster({ flash, fail }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState(null); // the assembly row being edited
  const [villagesFor, setVillagesFor] = useState(null); // the row whose villages are being managed
  const [importing, setImporting] = useState(false); // bulk-import modal open
  const [templateBusy, setTemplateBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { const d = await api("/api/leader-assessment/polling"); setItems(d.items || []); }
    catch (e) { fail(e.message); } finally { setLoading(false); }
  }, [fail]);
  useEffect(() => { load(); }, [load]);

  // Download the ready-to-fill sample template (server builds it from real master
  // assembly names, so the admin can't guess a name that won't match).
  async function downloadTemplate() {
    if (templateBusy) return;
    setTemplateBusy(true);
    try {
      const r = await fetch("/api/leader-assessment/polling/template", { cache: "no-store" });
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.message || "Could not download the template."); }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = "Polling_Station_Master_Template.xlsx";
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
    } catch (e) { fail(e.message); } finally { setTemplateBusy(false); }
  }

  const q = search.trim().toLowerCase();
  const visible = items.filter((r) => !q || `${r.assembly_name} ${r.district || ""} ${r.lok_sabha || ""} ${r.zone || ""} ${(r.villages || []).map((v) => v.name).join(" ")}`.toLowerCase().includes(q));

  return (
    <div className="space-y-4">
      <Card
        title="Voter Master"
        icon={Building2}
        sub="Assembly-wise voter & booth data. District, Lok Sabha and Zone are derived automatically from Master Data by the selected Assembly (never typed). Each record is tied to its Assembly by ID; select an assembly to view or edit only its data."
        right={
          <div className="flex items-center gap-2 shrink-0">
            <button onClick={downloadTemplate} disabled={templateBusy} title="Download a sample .xlsx template pre-filled with valid assembly names" className="inline-flex items-center gap-1.5 border border-gray-200 hover:bg-gray-50 text-gray-600 px-3 py-2 rounded-lg text-sm font-semibold disabled:opacity-50">
              {templateBusy ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Template
            </button>
            <button onClick={() => setImporting(true)} title="Bulk import assembly-wise voter & booth data from Excel/CSV" className="inline-flex items-center gap-1.5 bg-[#164FA3] hover:bg-blue-800 text-white px-3 py-2 rounded-lg text-sm font-semibold">
              <Upload size={15} /> Import
            </button>
          </div>
        }
      >
        <div className="relative max-w-md mb-4">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search assembly, district, Lok Sabha or zone…" className={`${inp} pl-9`} />
        </div>

        {loading ? (
          <div className="py-10 flex items-center justify-center text-gray-400"><Loader2 className="animate-spin mr-2" size={18} /> Loading…</div>
        ) : visible.length === 0 ? (
          <div className="py-10 text-center text-sm text-gray-400">{items.length === 0 ? "No assemblies found." : "No assemblies match your search."}</div>
        ) : (
          <div className="overflow-x-auto -mx-1">
            <table className="w-full text-sm min-w-[920px]">
              <thead>
                <tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-gray-400 border-b border-gray-100">
                  <th className="py-2 pr-3">Assembly</th>
                  <th className="py-2 pr-3">District</th>
                  <th className="py-2 pr-3">Lok Sabha</th>
                  <th className="py-2 pr-3">Zone</th>
                  <th className="py-2 pr-3 text-right">Total Voters</th>
                  <th className="py-2 pr-3 text-right">Male</th>
                  <th className="py-2 pr-3 text-right">Female</th>
                  <th className="py-2 pr-3 text-right">Total Booths</th>
                  <th className="py-2 pr-3">Villages</th>
                  <th className="py-2 pr-3 text-right w-24">Action</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.assembly_id} className="border-b border-gray-50 hover:bg-gray-50/60">
                    <td className="py-2.5 pr-3 font-semibold text-gray-800">{r.assembly_name}</td>
                    <td className="py-2.5 pr-3 text-gray-600">{r.district || "—"}</td>
                    <td className="py-2.5 pr-3 text-gray-600">{r.lok_sabha || "—"}</td>
                    <td className="py-2.5 pr-3 text-gray-600">{r.zone || "—"}</td>
                    {r.has_data ? (
                      <>
                        <td className="py-2.5 pr-3 text-right tabular-nums">{r.total_voters != null ? nfmt(r.total_voters) : "—"}</td>
                        <td className="py-2.5 pr-3 text-right tabular-nums">{r.male_voters != null ? nfmt(r.male_voters) : "—"}</td>
                        <td className="py-2.5 pr-3 text-right tabular-nums">{r.female_voters != null ? nfmt(r.female_voters) : "—"}</td>
                        <td className="py-2.5 pr-3 text-right tabular-nums">{r.total_booths != null ? nfmt(r.total_booths) : "—"}</td>
                      </>
                    ) : (
                      <td colSpan={4} className="py-2.5 pr-3 text-center text-gray-400 italic">No voter data available</td>
                    )}
                    {/* Villages of this Vidhan Sabha — many per row; managed (add many / edit / delete) in the Villages dialog. */}
                    <td className="py-2.5 pr-3 max-w-[18rem]" data-testid="pm-villages">
                      <button onClick={() => setVillagesFor(r)} className="text-left w-full group" title="Add, edit or delete villages">
                        {(r.villages || []).length ? (
                          <span className="block">
                            <span className="text-xs font-bold text-[#164FA3]">{(r.villages || []).length} village{(r.villages || []).length === 1 ? "" : "s"}</span>
                            <span className="block text-[11px] text-gray-500 truncate group-hover:underline">{r.villages.slice(0, 4).map((v) => v.name).join(", ")}{r.villages.length > 4 ? ` +${r.villages.length - 4} more` : ""}</span>
                          </span>
                        ) : <span className="text-xs font-semibold text-[#164FA3] hover:underline inline-flex items-center gap-1"><Plus size={12} /> Add villages</span>}
                      </button>
                    </td>
                    <td className="py-2.5 pr-3 text-right">
                      <button onClick={() => setEditing(r)} className="text-xs font-bold text-[#164FA3] hover:bg-[#164FA3]/10 px-2.5 py-1 rounded-lg inline-flex items-center gap-1"><Pencil size={13} /> {r.has_data ? "Edit" : "Add"}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {editing && <PollingEditor row={editing} onClose={() => setEditing(null)} onSaved={(msg) => { setEditing(null); flash(msg); load(); }} fail={fail} />}
      {villagesFor && <PollingVillagesModal row={villagesFor} onClose={() => { setVillagesFor(null); load(); }} flash={flash} fail={fail} />}
      {importing && <PollingImportModal onClose={() => setImporting(false)} onImported={() => load()} flash={flash} />}
    </div>
  );
}

// Villages of ONE Polling Station Master row (one Vidhan Sabha): add many at once (one per line or comma-separated), rename or
// delete each. A village already listed is skipped, never duplicated. Saved by the Vidhan Sabha's id.
function PollingVillagesModal({ row, onClose, flash, fail }) {
  const [villages, setVillages] = useState(row.villages || []);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [editId, setEditId] = useState(null);
  const [editName, setEditName] = useState("");
  const call = async (url, method, body) => {
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.message || "Could not save.");
    return d;
  };
  async function add() {
    if (!text.trim() || busy) return;
    setBusy(true); setMsg("");
    try { const d = await call(`/api/leader-assessment/polling/${row.assembly_id}/villages`, "POST", { villages: text }); setVillages(d.villages || []); setText(""); setMsg(d.message); flash?.(d.message); }
    catch (e) { fail(e.message); } finally { setBusy(false); }
  }
  async function saveEdit(v) {
    if (!editName.trim() || busy) return;
    setBusy(true);
    try { const d = await call(`/api/leader-assessment/polling/villages/${v.id}`, "PUT", { name: editName }); setVillages(d.villages || []); setEditId(null); setMsg(`Renamed to "${editName.trim()}".`); }
    catch (e) { fail(e.message); } finally { setBusy(false); }
  }
  async function remove(v) {
    if (busy || !window.confirm(`Delete the village "${v.name}"?`)) return;
    setBusy(true);
    try { const d = await call(`/api/leader-assessment/polling/villages/${v.id}`, "DELETE"); setVillages(d.villages || []); setMsg(`"${v.name}" deleted.`); }
    catch (e) { fail(e.message); } finally { setBusy(false); }
  }
  return (
    <Modal title={`Villages — ${row.assembly_name}`} onClose={onClose}>
      <div className="space-y-4" data-testid="pm-villages-modal">
        <div>
          <label className="block text-xs font-semibold text-gray-600 mb-1">Add villages (one per line, or separated by commas)</label>
          <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} className={inp} placeholder={"Village A, Village B\nVillage C"} data-testid="pm-villages-input" />
          <div className="flex items-center gap-2 mt-2">
            <button onClick={add} disabled={busy || !text.trim()} data-testid="pm-villages-add" className="inline-flex items-center gap-1.5 bg-[#164FA3] hover:bg-blue-800 text-white px-3 py-2 rounded-lg text-sm font-semibold disabled:opacity-50">
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Add villages
            </button>
            {msg && <span className="text-xs text-emerald-700 font-semibold" data-testid="pm-villages-msg">{msg}</span>}
          </div>
        </div>
        <div>
          <div className="text-xs font-bold text-gray-500 uppercase tracking-wide mb-2">{villages.length} village{villages.length === 1 ? "" : "s"}</div>
          {villages.length === 0 ? <div className="text-sm text-gray-400 py-3">No villages added yet.</div> : (
            <div className="max-h-72 overflow-y-auto divide-y divide-gray-100 border border-gray-100 rounded-lg">
              {villages.map((v) => (
                <div key={v.id} className="flex items-center gap-2 px-3 py-2 text-sm" data-testid="pm-village-row">
                  {editId === v.id ? (
                    <>
                      <input value={editName} onChange={(e) => setEditName(e.target.value)} className={`${inp} flex-1`} autoFocus onKeyDown={(e) => { if (e.key === "Enter") saveEdit(v); }} />
                      <button onClick={() => saveEdit(v)} disabled={busy} className="text-xs font-bold text-emerald-700 px-2 py-1 rounded hover:bg-emerald-50">Save</button>
                      <button onClick={() => setEditId(null)} className="text-xs text-gray-500 px-2 py-1 rounded hover:bg-gray-100">Cancel</button>
                    </>
                  ) : (
                    <>
                      <span className="flex-1 text-gray-800">{v.name}</span>
                      <button onClick={() => { setEditId(v.id); setEditName(v.name); }} title="Edit" className="p-1.5 text-gray-400 hover:text-[#164FA3] hover:bg-blue-50 rounded"><Pencil size={13} /></button>
                      <button onClick={() => remove(v)} title="Delete" className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded"><Trash2 size={13} /></button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

// Bulk import modal for the Polling Station Master (Voter Master). Pick or drag
// an .xlsx/.xls/.csv, PREVIEW (server dry-run — validates & counts, writes
// nothing) so the admin sees exactly what will be added / updated / skipped /
// rejected, then Import (same parse, real commit inside one transaction). Shows
// a per-row error report and any assembly names that didn't match Master Data.
// Both requests hit the same backend gate (guard + polling_master), so an
// unauthorized user can neither preview nor import.
function PollingImportModal({ onClose, onImported, flash }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);      // a request is in flight
  const [stage, setStage] = useState("pick");   // pick | preview | done
  const [preview, setPreview] = useState(null); // dry-run result
  const [result, setResult] = useState(null);   // committed result
  const [error, setError] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef(null);

  const fmtSize = (n) => {
    if (n == null) return "";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  };
  const pickFile = (f) => { if (!f) return; setError(""); setPreview(null); setStage("pick"); setFile(f); };
  const onDrop = (e) => {
    e.preventDefault(); setDragOver(false);
    const f = e.dataTransfer?.files?.[0];
    if (f) pickFile(f);
  };

  // One call for both preview (dry_run=1) and commit. A hard 2-minute abort so it
  // can never hang.
  async function send(dry) {
    if (!file || busy) return;
    setBusy(true); setError("");
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 120000);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const url = `/api/leader-assessment/polling/import${dry ? "?dry_run=1" : ""}`;
      const r = await fetch(url, { method: "POST", body: fd, signal: controller.signal });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.message || "Import failed. Check the file and try again."); return; }
      const shaped = {
        total: d.total_rows || 0,
        added: d.added || 0,
        updated: d.updated || 0,
        duplicatesInFile: d.duplicates_in_file || 0,
        invalid: d.invalid || 0,
        rowErrors: (Array.isArray(d.row_errors) ? d.row_errors : []).slice(0, 100),
        unmatchedAssemblies: d.unmatched_assemblies || [],
      };
      if (dry) { setPreview(shaped); setStage("preview"); }
      else { setResult(shaped); setStage("done"); onImported(); flash?.(shaped.added || shaped.updated ? "Voter data imported." : "Import finished — nothing to write."); }
    } catch (e) {
      setError(e?.name === "AbortError"
        ? "Import timed out. Try a smaller file or split it into batches."
        : "Import failed — network error. Please try again.");
    } finally { clearTimeout(timeoutId); setBusy(false); }
  }

  const view = stage === "done" ? result : preview;

  return (
    <Modal title="Import Voter Master (Excel / CSV)" onClose={onClose} wide>
      <div className="space-y-4">
        {stage !== "done" && (
          <>
            <p className="text-sm text-gray-500">
              One row per <span className="font-medium text-gray-700">Assembly</span>, with Total Voters, Male, Female and Total Booths.
              Assemblies are matched to Master Data by name — <span className="font-medium text-gray-700">new assemblies are never created</span>,
              and District / Lok Sabha / Zone are derived automatically. Use the <span className="font-medium text-gray-700">Template</span> for the exact columns.
            </p>

            <input
              ref={inputRef} type="file" className="hidden"
              accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
              onChange={(e) => pickFile(e.target.files?.[0] || null)}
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
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={onDrop}
                className={`w-full border-2 border-dashed rounded-xl p-7 text-center transition-colors ${dragOver ? "border-[#164FA3] bg-blue-50/50" : "border-gray-200 hover:border-[#164FA3]/40 hover:bg-blue-50/30"}`}
              >
                <Upload size={22} className="mx-auto text-gray-400 mb-1.5" />
                <div className="text-sm font-semibold text-gray-700">Drag &amp; drop a file here, or click to choose</div>
                <div className="text-xs text-gray-400 mt-0.5">.xlsx, .xls or .csv</div>
              </button>
            )}

            {error && (
              <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg px-3 py-2.5 text-sm flex items-start gap-2">
                <AlertTriangle size={15} className="mt-0.5 shrink-0" /><span>{error}</span>
              </div>
            )}
          </>
        )}

        {stage === "preview" && view && (
          <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-4">
            <div className="text-sm font-bold text-gray-800 mb-2">Preview — nothing has been saved yet</div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-sm">
              <div className="text-gray-600"><span className="font-bold text-gray-900">{nfmt(view.total) || 0}</span> data rows</div>
              <div className="text-gray-600"><span className="font-bold text-emerald-700">{nfmt(view.added) || 0}</span> new</div>
              <div className="text-gray-600"><span className="font-bold text-[#164FA3]">{nfmt(view.updated) || 0}</span> to update</div>
              <div className="text-gray-600"><span className="font-bold text-amber-600">{nfmt(view.duplicatesInFile) || 0}</span> in-file duplicates</div>
              <div className="text-gray-600"><span className={`font-bold ${view.invalid ? "text-red-600" : "text-gray-900"}`}>{nfmt(view.invalid) || 0}</span> invalid</div>
            </div>
            {view.updated > 0 && <div className="text-[11px] text-gray-500 mt-2">{nfmt(view.updated)} assembl{view.updated === 1 ? "y" : "ies"} already have data and will be overwritten with the file’s figures.</div>}
          </div>
        )}

        {stage === "done" && view && (
          <div className={`${(view.added || view.updated) ? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-gray-50 border-gray-200 text-gray-700"} border rounded-xl p-4`}>
            <div className="flex items-center gap-2 font-bold"><CheckCircle2 size={18} /> {(view.added || view.updated) ? "Import completed successfully" : "Import completed — nothing to write"}</div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-3 text-sm">
              <div className="text-gray-600"><span className="font-bold text-gray-900">{nfmt(view.total) || 0}</span> data rows</div>
              <div className="text-gray-600"><span className="font-bold text-emerald-700">{nfmt(view.added) || 0}</span> added</div>
              <div className="text-gray-600"><span className="font-bold text-[#164FA3]">{nfmt(view.updated) || 0}</span> updated</div>
              <div className="text-gray-600"><span className="font-bold text-amber-600">{nfmt(view.duplicatesInFile) || 0}</span> duplicates skipped</div>
              <div className="text-gray-600"><span className={`font-bold ${view.invalid ? "text-red-600" : "text-gray-900"}`}>{nfmt(view.invalid) || 0}</span> invalid skipped</div>
            </div>
          </div>
        )}

        {/* Error report — every rejected/skipped row with its reason. */}
        {view && view.rowErrors.length > 0 && (
          <div className="border border-red-100 rounded-xl overflow-hidden">
            <div className="bg-red-50 px-3 py-2 text-xs font-bold text-red-700 uppercase tracking-wide">Rows needing attention ({view.rowErrors.length})</div>
            <div className="max-h-52 overflow-y-auto divide-y divide-gray-100">
              {view.rowErrors.map((e, i) => (
                <div key={i} className="px-3 py-1.5 text-xs text-gray-600 flex gap-2">
                  <span className="font-semibold text-gray-500 shrink-0">Row {e.row}</span>
                  <span className="truncate">{e.assembly || "—"} — {(e.reasons || []).join("; ")}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {view && view.unmatchedAssemblies.length > 0 && (
          <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            These assembly names didn’t match Master Data and were skipped: {view.unmatchedAssemblies.slice(0, 8).join(", ")}{view.unmatchedAssemblies.length > 8 ? `, +${view.unmatchedAssemblies.length - 8} more` : ""}. Fix the spelling (or add a District column) and re-import.
          </div>
        )}
      </div>

      <div className="flex justify-end gap-2 pt-4">
        {stage === "done" ? (
          <button onClick={onClose} className="px-5 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 text-white rounded-lg font-semibold">Done</button>
        ) : (
          <>
            <button onClick={onClose} disabled={busy} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg disabled:opacity-50">Cancel</button>
            {stage === "preview" && (
              <button onClick={() => { setStage("pick"); setPreview(null); }} disabled={busy} className="px-4 py-2 text-sm text-gray-600 border border-gray-200 hover:bg-gray-50 rounded-lg disabled:opacity-50">Back</button>
            )}
            {stage !== "preview" ? (
              <button onClick={() => send(true)} disabled={!file || busy} className="px-5 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 disabled:opacity-60 text-white rounded-lg font-semibold inline-flex items-center gap-2">
                {busy && <Loader2 size={15} className="animate-spin" />}{busy ? "Checking…" : "Preview"}
              </button>
            ) : (
              <button onClick={() => send(false)} disabled={busy || (view && view.added === 0 && view.updated === 0)} title={view && view.added === 0 && view.updated === 0 ? "No valid rows to import" : ""} className="px-5 py-2 text-sm bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white rounded-lg font-semibold inline-flex items-center gap-2">
                {busy && <Loader2 size={15} className="animate-spin" />}{busy ? "Importing…" : `Import ${nfmt((view?.added || 0) + (view?.updated || 0)) || 0} row${((view?.added || 0) + (view?.updated || 0)) === 1 ? "" : "s"}`}
              </button>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

function PollingEditor({ row, onClose, onSaved, fail }) {
  const [form, setForm] = useState({ total_booths: "", total_voters: "", male_voters: "", female_voters: "" });
  const [meta, setMeta] = useState(null); // { auto_booths, auto_polling_stations }
  const [geo, setGeo] = useState({ district: row.district || null, lok_sabha: row.lok_sabha || null, zone: row.zone || null });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const d = await api(`/api/leader-assessment/polling/${row.assembly_id}`);
        if (!alive) return;
        const p = d.polling || {};
        // District / Lok Sabha / Zone come from the server (Master Data tree) for
        // the selected assembly — auto-loaded, never asked from the user.
        setGeo({ district: d.assembly?.district || null, lok_sabha: d.assembly?.lok_sabha || null, zone: d.assembly?.zone || null });
        setForm({
          total_booths: p.total_booths ?? "",
          total_voters: p.total_voters ?? "",
          male_voters: p.male_voters ?? "",
          female_voters: p.female_voters ?? "",
        });
        setMeta({ auto_booths: p.auto_booths ?? 0, auto_polling_stations: p.auto_polling_stations ?? 0 });
      } catch (e) { setErr(e.message); } finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
  }, [row.assembly_id, row.district, row.lok_sabha, row.zone]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const num = (v) => { const s = String(v ?? "").trim(); return s === "" ? null : Number(s); };
  const maleFemale = (Number(form.male_voters) || 0) + (Number(form.female_voters) || 0);
  const totalV = num(form.total_voters);
  const exceeds = totalV != null && (form.male_voters !== "" || form.female_voters !== "") && maleFemale > totalV;

  function validate() {
    for (const [k, label] of [["total_booths", "Total Booths"], ["total_voters", "Total Voters"], ["male_voters", "Male Voters"], ["female_voters", "Female Voters"]]) {
      const s = String(form[k] ?? "").trim();
      if (s === "") continue;
      const n = Number(s);
      if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return `${label} must be a whole number (0 or more).`;
    }
    if (exceeds) return "Male + Female voters cannot exceed Total Voters.";
    return "";
  }

  async function save() {
    const v = validate();
    if (v) { setErr(v); return; }
    setSaving(true); setErr("");
    try {
      await api(`/api/leader-assessment/polling/${row.assembly_id}`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ total_booths: form.total_booths, total_voters: form.total_voters, male_voters: form.male_voters, female_voters: form.female_voters }),
      });
      onSaved(`Polling data saved for ${row.assembly_name}.`);
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  }

  return (
    <Modal title={`Voter Data · ${row.assembly_name}`} onClose={onClose} wide>
      {loading ? <LoadingBlock /> : (
        <div className="space-y-4">
          {/* Auto-derived from Master Data by the selected Assembly — read-only,
              never manually entered. */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {[["Assembly", row.assembly_name], ["District", geo.district], ["Lok Sabha", geo.lok_sabha], ["Zone", geo.zone]].map(([k, v]) => (
              <div key={k} className="rounded-xl border border-gray-100 bg-gray-50/60 px-3 py-2">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">{k}</div>
                <div className="text-sm font-semibold text-gray-800 truncate" title={v || ""}>{v || "—"}</div>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Total Voters" type="number" value={form.total_voters} onChange={(v) => set("total_voters", v)} />
            <div className="grid grid-cols-2 gap-3">
              <Field label="Male Voters" type="number" value={form.male_voters} onChange={(v) => set("male_voters", v)} />
              <Field label="Female Voters" type="number" value={form.female_voters} onChange={(v) => set("female_voters", v)} />
            </div>
            <Field label="Total Booths" type="number" value={form.total_booths} onChange={(v) => set("total_booths", v)} />
            <div>
              <span className={lbl}>Polling Stations (auto)</span>
              <div className={`${inp} bg-gray-50 text-gray-600`}>{meta?.auto_polling_stations != null ? nfmt(meta.auto_polling_stations) || 0 : "—"}</div>
              {meta?.auto_booths ? <div className="text-[11px] text-gray-400 mt-0.5">Master location tree has {nfmt(meta.auto_booths)} booth{meta.auto_booths === 1 ? "" : "s"} mapped under this assembly.</div> : null}
            </div>
          </div>
          <div className="text-xs text-gray-500 bg-gray-50 border border-gray-100 rounded-lg p-2.5">
            Male + Female = <span className={`font-semibold ${exceeds ? "text-red-600" : "text-gray-700"}`}>{nfmt(maleFemale) || 0}</span>
            {totalV != null && <> of Total Voters <span className="font-semibold text-gray-700">{nfmt(totalV) || 0}</span></>}
            . Leave a field blank if unknown — blanks are stored as no value, not 0.
          </div>
          {err && <div className="text-sm text-red-600">{err}</div>}
        </div>
      )}
      <ModalActions onClose={onClose} onSave={save} saving={saving || loading} />
    </Modal>
  );
}

// ------------------------------- helpers ----------------------------------
function Modal({ title, onClose, children, wide, size, printable }) {
  const panelRef = useRef(null);
  const width = size === "full" ? "max-w-5xl" : wide ? "max-w-2xl" : "max-w-lg";
  // When printable, the overlay is tagged `la-print-root` so the print CSS
  // (globals.css) can hide the rest of the app and print ONLY this modal's
  // content — in full, with the modal's scroll/height caps lifted so nothing is
  // clipped to the visible portion (§1.6).
  return (
    <div className={`fixed inset-0 bg-black/40 flex items-center justify-center z-[70] p-4 ${printable ? "la-print-root" : ""}`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={panelRef} className={`la-print-panel bg-white rounded-2xl shadow-xl w-full ${width} p-6 max-h-[90vh] overflow-auto`}>
        <div className="flex items-center justify-between mb-4 gap-3">
          <h2 className="text-xl font-bold text-gray-900">{title}</h2>
          <div className="flex items-center gap-1.5 la-no-print">
            {printable && (
              <button onClick={() => window.print()} className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#164FA3] border border-[#164FA3]/30 hover:bg-[#164FA3]/10 px-3 py-1.5 rounded-lg" title="Print this Full View">
                <Printer size={15} /> Print
              </button>
            )}
            {printable && (
              // Share beside Print: the print dialog makes no file, so Share turns this printable view into a PDF (common
              // generator) and hands it to the common share panel.
              <button onClick={() => shareGenerated(printRegionPdf(panelRef.current, { title, orientation: "portrait" }), { label: "PDF" })}
                data-testid="modal-share" className="inline-flex items-center gap-1.5 text-sm font-semibold text-gray-700 border border-gray-200 hover:bg-gray-50 px-3 py-1.5 rounded-lg" title="Share this Full View as a PDF">
                <Share2 size={15} /> Share
              </button>
            )}
            <button onClick={onClose} className="text-gray-400 hover:text-gray-600 p-1"><X size={20} /></button>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}
function ModalActions({ onClose, onSave, saving }) {
  return (
    <div className="flex justify-end gap-2 pt-4">
      <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">Cancel</button>
      <button onClick={onSave} disabled={saving} className="px-4 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white rounded-lg font-semibold inline-flex items-center gap-2">{saving ? <><Loader2 size={15} className="animate-spin" /> Saving…</> : "Save"}</button>
    </div>
  );
}
function padTo(arr, n) { const a = Array.isArray(arr) ? [...arr] : []; while (a.length < n) a.push(""); return a.slice(0, n); }
function seedSocial(social) { return social?.length ? social.map((s) => ({ caste_id: s.caste_id ?? null, name: s.name || "", percentage: s.percentage ?? "" })) : [{ caste_id: null, name: "", percentage: "" }, { caste_id: null, name: "", percentage: "" }, { caste_id: null, name: "", percentage: "" }]; }
function ageOf(dob) {
  if (!dob) return null; const d = new Date(dob); if (isNaN(d.getTime())) return null;
  const now = new Date(); let age = now.getFullYear() - d.getFullYear(); const mo = now.getMonth() - d.getMonth();
  if (mo < 0 || (mo === 0 && now.getDate() < d.getDate())) age--; return age >= 0 && age < 130 ? age : null;
}
// A person's displayable age: prefer an official stored `age` value if the
// record carries one, else derive it from the stored date_of_birth (never a
// guess). Returns the number or null.
function personAge(p) {
  if (p == null) return null;
  if (p.age != null && p.age !== "") return Number(p.age);
  return ageOf(p.date_of_birth);
}
// "Age: 27" / "Age: —" label shown directly under a candidate/MLA name.
function AgeLine({ person }) {
  const a = personAge(person);
  return <div className="text-[11px] text-gray-500 font-normal">Age: {a != null ? a : "—"}</div>;
}

// ===========================================================================
// Comparison — Current MLA vs AAP Candidate, by VOTES only (spec §1-§18).
// Purely a vote comparison: no assessment scores, strengths, or rankings (§17).
// The screen, Excel export and PDF export all read the SAME server dataset
// (/api/leader-assessment/comparison) with the SAME filters, so their values can
// never disagree (§14). Pagination only slices the current page — totals,
// summary and exports always use the COMPLETE filtered dataset (§13).
// ===========================================================================
const emptyGeo = () => ({ zone_id: [], lok_sabha_id: [], district_id: [], assembly_id: [] });

// Vote value → Indian-grouped string, or "Not Available" when the DB has no value
// (never a fake 0 — §7).
// One person's COLUMN cell in an assembly's Comparison row — the Current MLA or a
// competitor — showing (optional photo) · Name · Party Logo · Votes from that
// person's OWN stored fields. Positions are never shifted and a competitor's party
// is whatever is stored (never assumed AAP). Pass `photo` (even null) to render the
// portrait/placeholder — used for the Current MLA; omit it for competitors.
function PersonCol({ name, party, votes, photo, highlight, partyByName }) {
  const withPhoto = photo !== undefined;
  return (
    <div className="flex items-start gap-2 min-w-0">
      {withPhoto && (
        <ProfilePhoto name={name || "?"} src={photo} size={38} editable={false}
          className="bg-[#164FA3]/10 border border-gray-200 shrink-0" textClassName="text-[#164FA3]" />
      )}
      <div className="min-w-0">
        <div className={`font-semibold truncate ${highlight ? "text-[#164FA3]" : "text-gray-900"}`} title={name || ""}>{name || <span className="text-gray-400 font-normal">Not Available</span>}</div>
        <div className="text-xs text-gray-500 truncate mt-0.5">{party ? <PartyLogo name={party} byName={partyByName} size={14} /> : "—"}</div>
        <div className="text-xs text-gray-700 mt-0.5 whitespace-nowrap">{votes != null ? `${nfmt(votes)} votes` : "—"}</div>
      </div>
    </div>
  );
}

// Vote Lead / Margin cell for an assembly row: the winning margin (winner −
// runner-up) prominently, with the AAP-vs-BJP and BJP-vs-Congress vote
// differences beneath it. A genuine tie shows "Tie"; missing data shows "—".
function MarginCell({ stats }) {
  if (!stats) return <span className="text-gray-400">—</span>;
  const num = (v) => (v == null ? "N/A" : Number(v).toLocaleString("en-IN"));
  const { winning_margin, winner_tie, aap_bjp_diff, bjp_inc_diff } = stats;
  return (
    <div className="min-w-0">
      <div className="font-bold text-[#164FA3] whitespace-nowrap">
        {winner_tie ? <span className="text-amber-700">Tie</span> : winning_margin == null ? "—" : `${Number(winning_margin).toLocaleString("en-IN")} Votes`}
      </div>
      <div className="text-[11px] text-gray-500 mt-0.5 space-y-0.5">
        <div className="whitespace-nowrap">AAP vs BJP: {num(aap_bjp_diff)}</div>
        <div className="whitespace-nowrap">BJP vs Cong: {num(bjp_inc_diff)}</div>
      </div>
    </div>
  );
}

// Searchable single-select party picker for the Comparison filters. Options are
// every party saved as a Current MLA's OR a competitor's party, each with the
// number of assemblies it appears in (= the rows the filter returns) and its MLA
// count; picking one shows every assembly that party contested.
function PartyFilter({ options, value, onChange, partyByName }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const list = needle ? options.filter((o) => o.party.toLowerCase().includes(needle)) : options;
  const current = options.find((o) => o.party.toLowerCase() === String(value).toLowerCase());
  return (
    <div className="relative">
      <button type="button" onClick={() => { setOpen((o) => !o); setQ(""); }} data-testid="party-filter"
        className={`h-9 px-3 rounded-lg border text-sm bg-white flex items-center gap-2 ${value ? "border-[#164FA3] text-[#164FA3] font-semibold" : "border-gray-200 text-gray-700"}`}>
        <Flag size={13} />
        <span>{value ? `${value}${current ? ` (${current.assemblies ?? current.count})` : ""}` : "All parties"}</span>
        <span className="text-gray-400">▾</span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
          <div className="absolute z-30 mt-1 w-64 bg-white border border-gray-200 rounded-xl shadow-lg">
            <div className="p-2 border-b border-gray-100">
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search party…" className="w-full h-8 px-2 rounded-md border border-gray-200 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]/30" />
            </div>
            <div className="max-h-64 overflow-y-auto py-1">
              <button type="button" onClick={() => { onChange(""); setOpen(false); }} className={`w-full text-left px-3 py-1.5 text-sm hover:bg-gray-50 ${!value ? "font-semibold text-[#164FA3]" : "text-gray-700"}`}>All parties</button>
              {list.length === 0 ? <div className="px-3 py-2 text-xs text-gray-400">No party matches “{q}”.</div> : list.map((o) => (
                <button key={o.party} type="button" onClick={() => { onChange(o.party); setOpen(false); }}
                  className={`w-full text-left px-3 py-1.5 text-sm hover:bg-gray-50 flex items-center justify-between gap-2 ${o.party.toLowerCase() === String(value).toLowerCase() ? "bg-blue-50/60 font-semibold text-[#164FA3]" : "text-gray-700"}`}>
                  <PartyLogo name={o.party} byName={partyByName} size={16} />
                  <span className={`text-[11px] shrink-0 text-right ${(o.assemblies ?? o.count) ? "text-gray-500" : "text-gray-300"}`} data-testid="party-option-count">
                    {o.assemblies ?? o.count} assembl{(o.assemblies ?? o.count) === 1 ? "y" : "ies"} · {o.count} MLA{o.count === 1 ? "" : "s"}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function VoteComparisonTab({ flash, fail, onEditMla }) {
  const { byName: partyByName, parties: partyMaster } = usePartyMaster(); // live party logos by name
  const [geo, setGeo] = useState(emptyGeo());
  // Party filter: "" = all parties, else a party name saved as the Current MLA's
  // or a competitor's party.
  const [party, setParty] = useState("");
  // Assembly reservation category: "" = all, "SC" or "GEN" (from the assembly master).
  const [category, setCategory] = useState("");
  const [partyCounts, setPartyCounts] = useState([]);
  const [zones, setZones] = useState([]);
  const [lokSabhas, setLokSabhas] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [assemblies, setAssemblies] = useState([]);

  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 20, total: 0, totalPages: 1 });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState("");
  const [selected, setSelected] = useState(() => new Set()); // assembly_id set for selective export

  // Build the shared filter query string used by both the list and the exports.
  const geoParams = useCallback(() => {
    const p = new URLSearchParams();
    for (const k of ["zone_id", "lok_sabha_id", "district_id", "assembly_id"]) {
      if (geo[k]?.length) p.set(k, geo[k].join(","));
    }
    if (party) p.set("party", party);
    if (category) p.set("category", category);
    return p;
  }, [geo, party, category]);

  // Zones bootstrap once; the lower levels cascade from the selected parents.
  useEffect(() => { fetchLocations("zone", []).then(setZones); }, []);
  useEffect(() => {
    fetchLocations("lok_sabha", geo.zone_id).then((list) => {
      setLokSabhas(list);
      setGeo((g) => { const ok = new Set(list.map((x) => x.id)); const f = g.lok_sabha_id.filter((id) => ok.has(id)); return f.length === g.lok_sabha_id.length ? g : { ...g, lok_sabha_id: f }; });
    });
  }, [geo.zone_id]);
  useEffect(() => {
    fetchLocations("district", geo.lok_sabha_id).then((list) => {
      setDistricts(list);
      setGeo((g) => { const ok = new Set(list.map((x) => x.id)); const f = g.district_id.filter((id) => ok.has(id)); return f.length === g.district_id.length ? g : { ...g, district_id: f }; });
    });
  }, [geo.lok_sabha_id]);
  useEffect(() => {
    fetchLocations("assembly", geo.district_id).then((list) => {
      setAssemblies(list);
      setGeo((g) => { const ok = new Set(list.map((x) => x.id)); const f = g.assembly_id.filter((id) => ok.has(id)); return f.length === g.assembly_id.length ? g : { ...g, assembly_id: f }; });
    });
  }, [geo.district_id]);

  // Any filter change resets to page 1 (so the count/list stay consistent, §9).
  useEffect(() => { setPage(1); }, [geo, party, category]);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const p = geoParams();
      p.set("page", String(page));
      p.set("pageSize", "20");
      const d = await api(`/api/leader-assessment/comparison?${p.toString()}`);
      setRows(d.data || []);
      setSummary(d.summary || null);
      setPartyCounts(d.party_counts || []);
      setPagination(d.pagination || { page: 1, pageSize: 20, total: (d.data || []).length, totalPages: 1 });
    } catch (e) { setError(e.message); setRows([]); setSummary(null); }
    finally { setLoading(false); }
  }, [geoParams, page]);
  useEffect(() => { load(); }, [load]);

  // Print = the same complete PDF the export produces (every field, all filtered
  // rows, landscape, paginated) — never the on-screen table, whose 20-row page and
  // horizontal scroll would cut columns/rows off.
  async function printComparison() {
    if (exporting) return;
    setExporting("print");
    try {
      const p = geoParams();
      p.set("format", "pdf");
      p.set("disposition", "inline");
      if (selected.size) p.set("ids", [...selected].join(","));
      const r = await fetch(`/api/leader-assessment/comparison/export?${p.toString()}`, { cache: "no-store" });
      if (!r.ok) { const d = await r.json().catch(() => ({})); fail?.(d.message || "Print failed."); return; }
      const printBlob = await r.blob();
      // The printed PDF is kept for sharing too (common share panel), so the user can send exactly what was printed.
      offerFile(printBlob, "MLA_vs_AAP_Vote_Comparison.pdf", { origin: "print" });
      const url = URL.createObjectURL(printBlob);
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
      frame.src = url;
      frame.onload = () => {
        try { frame.contentWindow.focus(); frame.contentWindow.print(); }
        catch { window.open(url, "_blank"); }
        setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 60000);
      };
      document.body.appendChild(frame);
    } catch { fail?.("Print failed — network error."); }
    finally { setExporting(""); }
  }

  async function exportAs(format) {
    if (exporting) return;
    setExporting(format);
    try {
      const p = geoParams();
      p.set("format", format);
      if (selected.size) p.set("ids", [...selected].join(","));
      const r = await fetch(`/api/leader-assessment/comparison/export?${p.toString()}`, { cache: "no-store" });
      if (!r.ok) { const d = await r.json().catch(() => ({})); fail?.(d.message || "Export failed."); return; }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `MLA_vs_AAP_Vote_Comparison.${format === "pdf" ? "pdf" : "xlsx"}`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      flash?.(`${format === "pdf" ? "PDF" : "Excel"} exported${selected.size ? ` (${selected.size} selected)` : ""}.`);
    } catch { fail?.("Export failed — network error."); }
    finally { setExporting(""); }
  }

  const clearFilters = () => { setGeo(emptyGeo()); setParty(""); setCategory(""); };
  const hasFilters = geo.zone_id.length || geo.lok_sabha_id.length || geo.district_id.length || geo.assembly_id.length || party || category;
  // Party options: every party saved as a Current MLA's OR a competitor's party in
  // the current area (with its assembly + MLA counts), plus the remaining Party
  // Master parties (0) so any party can be searched and picked.
  const partyOptions = (() => {
    // Label each counted party with its Party Master spelling when one matches
    // (the filter itself is case-insensitive, so "Bjp" and "BJP" are one party).
    const counted = partyCounts.map((c) => ({ ...c, party: partyByName.get(c.party.trim().toLowerCase())?.name || c.party }));
    const seen = new Set(counted.map((c) => c.party.trim().toLowerCase()));
    const extra = (partyMaster || []).map((p) => String(p.name || "").trim()).filter((n) => n && !seen.has(n.toLowerCase()))
      .sort((a, b) => a.localeCompare(b)).map((n) => ({ party: n, count: 0, assemblies: 0 }));
    return [...counted, ...extra];
  })();

  // Page-level select-all toggles only the visible rows' assemblies.
  const pageIds = rows.map((r) => r.assembly_id);
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const toggleAllPage = () => setSelected((s) => {
    const n = new Set(s);
    if (allPageSelected) pageIds.forEach((id) => n.delete(id));
    else pageIds.forEach((id) => n.add(id));
    return n;
  });
  const toggleOne = (id) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  // Party-wise vote totals for the summary cards, summed live from Election
  // History across the filtered assemblies (each party's votes at every
  // assembly's most recent election). The 5th card is the AAP-vs-BJP margin with
  // an explicit "ahead by" line.
  const marginHint = summary
    ? summary.margin_leader === "BJP" ? `BJP Ahead by ${Number(summary.aap_bjp_margin).toLocaleString("en-IN")}`
      : summary.margin_leader === "AAP" ? `AAP Ahead by ${Number(summary.aap_bjp_margin).toLocaleString("en-IN")}`
      : "Equal Votes"
    : "";
  const cards = summary ? [
    { label: "Total Assemblies", value: summary.total_assemblies, cls: "text-gray-900" },
    { label: "Total BJP Votes", value: summary.bjp_total ?? 0, cls: "text-[#FF6634]" },
    { label: "Total INC Votes", value: summary.inc_total ?? 0, cls: "text-[#19AAF8]" },
    { label: "Total AAP Votes", value: summary.aap_total ?? 0, cls: "text-emerald-600" },
    { label: "AAP vs BJP Margin", value: summary.aap_bjp_margin ?? 0, cls: "text-amber-600", hint: marginHint },
  ] : [];

  return (
    <div className="space-y-4">
      {/* Summary cards — party-wise vote totals over the same filtered dataset. */}
      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {cards.map((c) => (
            <div key={c.label} className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4">
              <div className={`text-2xl font-bold ${c.cls}`}>{Number(c.value).toLocaleString("en-IN")}</div>
              <div className="text-xs text-gray-500 mt-0.5">{c.label}</div>
              {c.hint ? <div className="text-[11px] font-semibold text-gray-600 mt-0.5">{c.hint}</div> : null}
            </div>
          ))}
        </div>
      )}

      <Card
        title="Current MLA vs Competitors — Vote Comparison"
        icon={BarChart3}
        sub="Assembly-wise comparison of vote counts only. Each assembly shows the Current MLA and all three competitors from the MLA Profile — name, party, party logo and votes — with no popup required."
        right={
          <div className="flex items-center gap-2">
            <button onClick={() => exportAs("xlsx")} disabled={!!exporting || loading}
              className="inline-flex items-center gap-1.5 border border-gray-200 hover:bg-gray-50 disabled:opacity-50 text-gray-700 px-3 py-2 rounded-lg text-sm font-semibold">
              {exporting === "xlsx" ? <Loader2 size={14} className="animate-spin" /> : <Database size={14} />} Export Excel
            </button>
            <button onClick={() => exportAs("pdf")} disabled={!!exporting || loading}
              className="inline-flex items-center gap-1.5 border border-gray-200 hover:bg-gray-50 disabled:opacity-50 text-gray-700 px-3 py-2 rounded-lg text-sm font-semibold">
              {exporting === "pdf" ? <Loader2 size={14} className="animate-spin" /> : <FileText size={14} />} Export PDF
            </button>
            <button onClick={printComparison} disabled={!!exporting || loading} data-testid="comparison-print"
              className="inline-flex items-center gap-1.5 border border-gray-200 hover:bg-gray-50 disabled:opacity-50 text-gray-700 px-3 py-2 rounded-lg text-sm font-semibold">
              {exporting === "print" ? <Loader2 size={14} className="animate-spin" /> : <Printer size={14} />} Print
            </button>
            <button onClick={() => shareGenerated(async () => {
                const p = geoParams(); p.set("format", "pdf"); if (selected.size) p.set("ids", [...selected].join(","));
                return responseToFile(await fetch(`/api/leader-assessment/comparison/export?${p.toString()}`, { cache: "no-store" }), "MLA_vs_AAP_Vote_Comparison.pdf");
              }, { label: "PDF" })} disabled={!!exporting || loading} data-testid="comparison-share" title="Share the comparison PDF (WhatsApp, Email, …)"
              className="inline-flex items-center gap-1.5 border border-gray-200 hover:bg-gray-50 disabled:opacity-50 text-gray-700 px-3 py-2 rounded-lg text-sm font-semibold">
              <Share2 size={14} /> Share
            </button>
          </div>
        }
      >
        {/* Filters (§9) — reuse the shared cascading multi-select. */}
        <div className="flex flex-wrap items-center gap-2 mb-4">
          <FilterMultiSelect label="zones" items={zones.map((z) => ({ id: z.id, name: z.name }))} selected={geo.zone_id} onChange={(v) => setGeo((g) => ({ ...g, zone_id: v }))} />
          <FilterMultiSelect label="Lok Sabhas" items={lokSabhas.map((l) => ({ id: l.id, name: l.name }))} selected={geo.lok_sabha_id} onChange={(v) => setGeo((g) => ({ ...g, lok_sabha_id: v }))} />
          <FilterMultiSelect label="districts" items={districts.map((d) => ({ id: d.id, name: d.name }))} selected={geo.district_id} onChange={(v) => setGeo((g) => ({ ...g, district_id: v }))} />
          <FilterMultiSelect label="assemblies" items={assemblies.map((a) => ({ id: a.id, name: a.name }))} selected={geo.assembly_id} onChange={(v) => setGeo((g) => ({ ...g, assembly_id: v }))} />
          <PartyFilter options={partyOptions} value={party} onChange={setParty} partyByName={partyByName} />
          <select value={category} onChange={(e) => setCategory(e.target.value)} data-testid="category-filter" title="Assembly reservation category"
            className={`h-9 px-3 rounded-lg border text-sm bg-white ${category ? "border-[#164FA3] text-[#164FA3] font-semibold" : "border-gray-200 text-gray-700"}`}>
            <option value="">All categories</option>
            <option value="SC">SC Assembly</option>
            <option value="GEN">General Assembly</option>
          </select>
          {hasFilters ? <button onClick={clearFilters} className="text-xs font-semibold text-gray-500 hover:text-gray-700 px-2 py-1">Clear filters</button> : null}
          {selected.size > 0 ? <span className="text-xs font-semibold text-[#164FA3] ml-auto">{selected.size} selected for export · <button onClick={() => setSelected(new Set())} className="underline">clear</button></span> : null}
        </div>

        {loading ? <LoadingBlock /> : error ? <ErrorBlock msg={error} onRetry={load} /> : rows.length === 0 ? (
          <Empty msg={(() => {
            const cat = category === "SC" ? "SC" : category === "GEN" ? "General" : "";
            if (party && cat) return `No MLAs from ${party} in ${cat} assemblies match the current selection.`;
            if (party) return `No MLAs from ${party} match the current selection.`;
            if (cat) return `No ${cat} assemblies match the current selection.`;
            return "No assemblies match the current selection.";
          })()} />
        ) : (
          <>
            {/* Comparison LIST — ONE ROW per assembly (not cards). Columns: the
                Current MLA (with photo + name + party + votes), each available
                competitor (Competitor 1/2/3, name + party + votes), and the Vote
                Lead / Margin. Every person keeps their OWN stored party/votes —
                positions fixed, never assumed AAP — and all available competitors
                are shown. The table scrolls horizontally on small screens so no
                information is cut off. */}
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[1040px]">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-wide text-gray-400 border-b border-gray-200">
                    <th className="py-2 pr-2 w-8"><input type="checkbox" checked={allPageSelected} onChange={toggleAllPage} className="accent-[#164FA3]" title="Select page" /></th>
                    <th className="py-2 pr-3 min-w-[140px]">Assembly</th>
                    <th className="py-2 px-3 min-w-[190px] border-l border-gray-100">Current MLA</th>
                    <th className="py-2 px-3 min-w-[150px] border-l border-gray-100">Competitor 1</th>
                    <th className="py-2 px-3 min-w-[150px] border-l border-gray-100">Competitor 2</th>
                    <th className="py-2 px-3 min-w-[150px] border-l border-gray-100">Competitor 3</th>
                    <th className="py-2 px-3 min-w-[130px] border-l border-gray-100">Vote Lead / Margin</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.assembly_id} className="border-t border-gray-200 hover:bg-gray-50/60 align-top">
                      <td className="py-3 pr-2"><input type="checkbox" checked={selected.has(r.assembly_id)} onChange={() => toggleOne(r.assembly_id)} className="accent-[#164FA3]" /></td>
                      <td className="py-3 pr-3">
                        <div className="font-semibold text-gray-900">{r.assembly_name || "—"}{r.election_year ? <span className="ml-1 text-[10px] font-normal text-gray-400">({r.election_year})</span> : null}
                          {r.assembly_category ? <span data-testid="assembly-category" className="ml-1.5 align-middle text-[10px] font-bold px-1.5 py-0.5 rounded bg-violet-50 text-violet-700 border border-violet-100">{ASSEMBLY_CATEGORY_LABEL[r.assembly_category] || r.assembly_category}</span> : null}</div>
                        <div className="text-xs text-gray-500">{r.district_name || "—"}</div>
                        {r.mla_name && onEditMla ? (
                          <button onClick={() => onEditMla(r.assembly_id)} title="Edit this MLA's profile"
                            className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-gray-500 hover:text-[#164FA3]"><Pencil size={12} /> Edit MLA</button>
                        ) : null}
                      </td>
                      <td className="py-3 px-3 border-l border-gray-100"><PersonCol highlight photo={r.mla_photo_url} name={r.mla_name} party={r.mla_party} votes={r.mla_votes} partyByName={partyByName} /></td>
                      <td className="py-3 px-3 border-l border-gray-100"><PersonCol name={r.competitor1_name} party={r.competitor1_party} votes={r.competitor1_votes} partyByName={partyByName} /></td>
                      <td className="py-3 px-3 border-l border-gray-100"><PersonCol name={r.competitor2_name} party={r.competitor2_party} votes={r.competitor2_votes} partyByName={partyByName} /></td>
                      <td className="py-3 px-3 border-l border-gray-100"><PersonCol name={r.competitor3_name} party={r.competitor3_party} votes={r.competitor3_votes} partyByName={partyByName} /></td>
                      <td className="py-3 px-3 border-l border-gray-100"><MarginCell stats={r.vote_stats} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination (§13) — controls only the current page. */}
            <div className="flex items-center justify-between flex-wrap gap-2 mt-4">
              <div className="text-xs text-gray-500">
                Showing {(pagination.page - 1) * pagination.pageSize + 1}–{Math.min(pagination.page * pagination.pageSize, pagination.total)} of {pagination.total.toLocaleString("en-IN")} assemblies
              </div>
              <div className="flex items-center gap-1">
                <button disabled={pagination.page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 rounded-lg border border-gray-200 text-sm font-semibold text-gray-700 disabled:opacity-40 hover:bg-gray-50">Prev</button>
                <span className="text-xs text-gray-500 px-2">Page {pagination.page} / {pagination.totalPages}</span>
                <button disabled={pagination.page >= pagination.totalPages} onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                  className="px-3 py-1.5 rounded-lg border border-gray-200 text-sm font-semibold text-gray-700 disabled:opacity-40 hover:bg-gray-50">Next</button>
              </div>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
