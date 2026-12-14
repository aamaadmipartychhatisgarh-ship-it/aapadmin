"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  BarChart3, Check, ChevronLeft, ChevronRight, Copy, Download, ExternalLink, FileText, Link2, Loader2,
  MessageCircle, Pencil, Plus, RefreshCw, Search, Settings2, Shield, Trash2, Trophy,
  UserPlus, Users, Vote, X, UserCheck,
  CalendarRange, FileSpreadsheet, ArrowDownWideNarrow, ArrowUpNarrowWide, UserX,
} from "lucide-react";
import { isTopAdmin, isCaller, isSuperAdmin, canManageRegistration, isAdmin } from "@/lib/permissions";
import { usePageAccess } from "@/components/usePageAccess";
import { usePageGuard } from "@/components/usePageGuard";
import Avatar from "@/components/Avatar";
import ProfilePhoto from "@/components/ProfilePhoto";
import { RatingBadge } from "@/components/KaryakartaRating";
import PhoneActions from "@/components/PhoneActions";
import { postContactAction, contactActionText } from "@/lib/contactActionClient";
import { BarChart, Bar, XAxis, YAxis, Tooltip, Legend, CartesianGrid } from "recharts";

// Voter & Worker Registration — the admin side of the public link drive.
//
// Four tabs, one data model:
//   Dashboard      KPIs + worker-wise and ward-wise performance
//   Workers & Links  the roster; every row owns the link that is sent out
//   Registrations  every person collected, with the worker who added them
//   Drives         the election drives the links belong to
//
// Every table here is server-aggregated (see lib/registrationStats.js); the
// client never sums rows to produce a total, so what an admin reads is exactly
// what the database counted.
const BRAND = "#164FA3";
const PERIODS = [
  ["", "All time"], ["today", "Today"], ["yesterday", "Yesterday"],
  ["week", "This Week"], ["month", "This Month"], ["custom", "Custom date range"],
];

const cardCls = "bg-white border border-gray-200 rounded-2xl shadow-sm";
const inputCls =
  "h-10 px-3 rounded-lg border border-gray-300 bg-white text-sm text-gray-900 " +
  "focus:outline-none focus:ring-2 focus:ring-[#164FA3] focus:border-transparent";
const btnCls = "h-10 px-4 rounded-lg text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-60";

function Stat({ icon: Icon, label, value, sub, tone = "brand" }) {
  const tones = {
    brand: "bg-blue-50 text-blue-700",
    green: "bg-green-50 text-green-700",
    amber: "bg-amber-50 text-amber-700",
    gray: "bg-gray-100 text-gray-600",
  };
  return (
    <div className={`${cardCls} p-4`}>
      <div className="flex items-start gap-3">
        <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${tones[tone]}`}><Icon size={19} /></div>
        <div className="min-w-0">
          <p className="text-xs font-medium text-gray-500">{label}</p>
          <p className="text-2xl font-bold text-gray-900 leading-tight truncate">{value}</p>
          {sub ? <p className="text-xs text-gray-500 truncate">{sub}</p> : null}
        </div>
      </div>
    </div>
  );
}

// A shareable link with the two actions that actually get used: copy it, or hand
// it straight to WhatsApp. `origin` is read on the client so the link is whatever
// host the admin is really on (localhost while testing, the live domain in
// production) rather than a hardcoded guess.
function ShareLink({ path, message, compact, big }) {
  const [origin, setOrigin] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => { setOrigin(window.location.origin); }, []);
  const url = origin && path ? `${origin}${path}` : "";

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch { /* the link stays selectable in the box beside the button */ }
  }
  if (!path) return <span className="text-xs text-gray-400">—</span>;

  return (
    <div className={compact ? "flex items-center gap-1.5" : "flex flex-wrap items-center gap-2"}>
      <code className={`bg-gray-100 rounded px-2 py-1 truncate ${big ? "text-sm font-semibold text-gray-900 px-3 py-2" : "text-[11px]"} ${compact ? "max-w-[190px]" : "max-w-[460px]"}`}>
        {url || "…"}
      </code>
      <button onClick={copy} title="Copy link" className={`rounded-md hover:bg-gray-100 text-gray-500 ${big ? "p-2" : "p-1.5"}`}>
        {copied ? <Check size={big ? 18 : 15} className="text-green-600" /> : <Copy size={big ? 18 : 15} />}
      </button>
      <a href={`https://wa.me/?text=${encodeURIComponent(`${message}\n${url}`)}`} target="_blank" rel="noreferrer"
         title="Share on WhatsApp" className={`rounded-md hover:bg-gray-100 text-green-600 ${big ? "p-2" : "p-1.5"}`}>
        <MessageCircle size={big ? 18 : 15} />
      </a>
    </div>
  );
}

// The on/off switch for the public link. There is no separate "link enabled"
// flag to fall out of sync: /join opens the active drive, so switching the link
// off simply closes that drive, and switching it on reopens the most recent one.
// The URL itself never changes, which is what makes it safe to print and forward.
function LinkSwitch({ drive, drives, reload, onError }) {
  const [busy, setBusy] = useState(false);
  // When nothing is live, the switch reopens the drive that ran most recently.
  const target = drive || [...drives].sort((a, b) => new Date(b.created_at) - new Date(a.created_at) || b.id - a.id)[0] || null;
  const on = !!drive;
  // EVERY currently-open drive — /join resolves to the newest active one, so the
  // link stays live while ANY drive is active, not just the newest (M4).
  const activeDrives = (drives || []).filter((c) => c.status === "active");

  async function toggle() {
    if (!target) { onError("Create an election drive first — the link opens whichever drive is active."); return; }
    if (on) {
      const msg = activeDrives.length > 1
        ? `Switch the public link OFF? All ${activeDrives.length} open drives (${activeDrives.map((d) => `“${d.name}”`).join(", ")}) will close, and anyone opening the link will be told registration is not open.`
        : `Switch the public link OFF? “${target.name}” will close and anyone opening the link will be told registration is not open.`;
      if (!window.confirm(msg)) return;
    }
    setBusy(true);
    try {
      if (on) {
        // Close ALL active drives, not just the newest. Closing only the newest
        // would leave /join live on the next-newest active drive, contradicting the
        // switch and still accepting public registrations (M4).
        for (const d of activeDrives) {
          // eslint-disable-next-line no-await-in-loop
          const r = await fetch(`/api/registration/campaigns/${d.id}`, {
            method: "PATCH", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: "closed" }),
          });
          if (!r.ok) {
            // eslint-disable-next-line no-await-in-loop
            const e = await r.json().catch(() => ({}));
            onError(e?.message || "Could not change the link."); return;
          }
        }
      } else {
        const r = await fetch(`/api/registration/campaigns/${target.id}`, {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "active" }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { onError(d?.message || "Could not change the link."); return; }
      }
      reload();
    } catch { onError("Could not change the link."); }
    finally { setBusy(false); }
  }

  return (
    <button onClick={toggle} disabled={busy}
            title={on ? "Switch the public link off" : "Switch the public link on"}
            className={`${btnCls} border ${on ? "bg-green-50 text-green-700 border-green-300" : "bg-gray-100 text-gray-600 border-gray-300"}`}>
      {busy ? <Loader2 className="animate-spin" size={16} /> : <span className={`w-2.5 h-2.5 rounded-full ${on ? "bg-green-500" : "bg-gray-400"}`} />}
      {on ? "Link is ON" : "Link is OFF"}
    </button>
  );
}

// ------------------------------------------------------------ CUSTOM DATE RANGE
// From Date / To Date / Apply / Clear. One date alone (either box) = that single day. From after To is refused here AND by the
// API (parseRegFilters → 400), so the table, counts, Excel and PDF can only ever use a valid range. The applied range is shown
// as a chip. Dates are IST calendar days; the server turns them into whole-day bounds (the To date includes the entire day).
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayWords = (ymd) => `${ymd.slice(8, 10)} ${MONTHS_SHORT[Number(ymd.slice(5, 7)) - 1]} ${ymd.slice(0, 4)}`;
const rangeWords = (r) => (!r?.from ? "" : r.to && r.to !== r.from ? `${dayWords(r.from)} – ${dayWords(r.to)}` : dayWords(r.from));
const fmtIstDate = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }); };
// Today's IST calendar date — the latest date the Custom Date Range can pick.
const istTodayClient = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

function DateRangeFilter({ title, field, applied, onApply, onClear, note, testId = "date-range" }) {
  const [from, setFrom] = useState(applied?.from || "");
  const [to, setTo] = useState(applied?.to || "");
  const [err, setErr] = useState("");
  const today = istTodayClient();
  const valid = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && s >= "2000-01-01";
  function apply() {
    let f = from, t = to;
    if (!f && !t) { setErr("Select a From Date (and a To Date for a range)."); return; }
    if ((f && !valid(f)) || (t && !valid(t))) { setErr("Enter a valid date."); return; }
    if (f && !t) t = f;                    // a single date = that one day
    if (t && !f) f = t;
    if (f > t) { setErr("From Date cannot be later than To Date."); return; }
    setErr(""); setFrom(f); setTo(t);
    onApply({ from: f, to: t });
  }
  function clear() { setFrom(""); setTo(""); setErr(""); onClear(); }
  const dateCls = `${inputCls} w-full sm:w-[160px]`;
  return (
    <div className={`${cardCls} p-3`} data-testid={testId}>
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-full sm:w-auto">
          <div className="text-xs font-bold text-gray-800 flex items-center gap-1.5"><CalendarRange size={14} style={{ color: BRAND }} />{title}</div>
          <div className="text-[11px] text-gray-500">By {field}. Pick one date for a single day.</div>
        </div>
        <label className="flex-1 min-w-[130px] sm:flex-none">
          <span className="block text-[11px] font-semibold text-gray-600 mb-0.5">From Date</span>
          <input type="date" className={dateCls} value={from} min="2000-01-01" max={today} data-testid={`${testId}-from`}
                 onChange={(e) => { setFrom(e.target.value); setErr(""); }} />
        </label>
        <label className="flex-1 min-w-[130px] sm:flex-none">
          <span className="block text-[11px] font-semibold text-gray-600 mb-0.5">To Date</span>
          <input type="date" className={dateCls} value={to} min={from || "2000-01-01"} max={today} data-testid={`${testId}-to`}
                 onChange={(e) => { setTo(e.target.value); setErr(""); }} />
        </label>
        <div className="flex gap-2 w-full sm:w-auto">
          <button type="button" onClick={apply} data-testid={`${testId}-apply`} className={`${btnCls} text-white flex-1 sm:flex-none justify-center`} style={{ background: BRAND }}>Apply Filter</button>
          <button type="button" onClick={clear} disabled={!applied && !from && !to} data-testid={`${testId}-clear`}
                  className={`${btnCls} border border-gray-300 text-gray-700 bg-white flex-1 sm:flex-none justify-center`}><X size={15} />Clear</button>
        </div>
      </div>
      {err && <p className="mt-2 text-xs text-red-600" data-testid={`${testId}-error`}>{err}</p>}
      {applied && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-[#164FA3]/10 text-[#164FA3]" data-testid={`${testId}-applied`}>
            <CalendarRange size={13} />{applied.to !== applied.from ? "Date range" : "Date"}: {rangeWords(applied)}
          </span>
          {note && <span className="text-[11px] text-gray-500">{note}</span>}
        </div>
      )}
    </div>
  );
}

function RankBadge({ rank, compact = false }) {
  const tone = rank === 1 ? "bg-amber-100 text-amber-800" : rank === 2 ? "bg-gray-200 text-gray-700"
    : rank === 3 ? "bg-orange-100 text-orange-800" : "bg-gray-100 text-gray-500";
  return <span className={`inline-flex ${compact ? "w-6 h-6 sm:w-7 sm:h-7 text-[11px] sm:text-xs" : "w-7 h-7 text-xs"} rounded-full items-center justify-center font-bold ${tone}`}>{rank}</span>;
}

export default function RegistrationApp() {
  const { data: session } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const guard = usePageGuard("voter_registration", isTopAdmin(session) || isCaller(session));
  const { has: hasModule } = usePageAccess();
  // A Caller holds the module only with an assigned Zone - /api/my-pages resolves that fresh, so a caller
  // without a Zone never gets the page (every other role keeps the existing guard result).
  const { ready } = guard;
  const allowed = isCaller(session) ? (guard.status === "authenticated" && hasModule("voter_registration")) : guard.allowed;
  // Callers hold the module to REGISTER and review people/karyakartas; drive
  // management (the Dashboard tab, the public-link switch) is for admins. The same
  // rule gates the APIs (requireRegistrationAccess({ manageOnly })), so this only
  // mirrors what the server enforces. Delete stays Super-Admin only (as the API).
  const canManage = canManageRegistration(session);
  const canDelete = isSuperAdmin(session);
  // "Convert to Contact" needs the right to create Contacts (admin role or the
  // Contacts page grant) — the convert API enforces the same rule.
  const { has: hasPage } = usePageAccess();
  const canConvert = isAdmin(session) || hasPage("contacts");

  const [tab, setTab] = useState("people");
  // Honor ?tab=people|workers|dashboard so the caller "Voter Registration" /
  // "Worker Registration" links (and any deep link) open the right tab. Driven off
  // useSearchParams so switching between the two same-route nav links — a query-only
  // navigation that does NOT remount this component — actually changes the tab (M5);
  // and keeps the role-based default: a manager lands on Dashboard, a non-manager
  // can never land on it.
  useEffect(() => {
    const t = searchParams.get("tab");
    const valid = t && ["dashboard", "workers", "people"].includes(t);
    const wanted = valid ? t : (canManage ? "dashboard" : "people");
    setTab(wanted === "dashboard" && !canManage ? "people" : wanted);
  }, [searchParams, canManage]);
  const [campaigns, setCampaigns] = useState([]);
  const [sms, setSms] = useState(null);   // { configured, balance } — drives the OTP switch
  const [campaignId, setCampaignId] = useState("");
  const [period, setPeriod] = useState("");
  // Custom date range for the shared period filter: the dates being typed, and the range actually applied (sent to every tab,
  // count and export as period=custom&from&to — the server validates it and uses whole IST calendar days).
  const [customDraft, setCustomDraft] = useState({ from: "", to: "" });
  const [customRange, setCustomRange] = useState(null);
  const [customErr, setCustomErr] = useState("");
  const [ward, setWard] = useState("");
  const [err, setErr] = useState("");

  // Shared filter query string — the one definition every tab and every export
  // builds from, so the screen and the CSV can never drift apart.
  const filterQs = useCallback((extra = {}) => {
    const p = new URLSearchParams();
    if (campaignId) p.set("campaign_id", campaignId);
    if (period === "custom") {
      // Only an APPLIED range filters; until Apply is pressed the data stays as it was (all time).
      if (customRange) { p.set("period", "custom"); p.set("from", customRange.from); p.set("to", customRange.to); }
    } else if (period) p.set("period", period);
    if (ward) p.set("ward", ward);
    for (const [k, v] of Object.entries(extra)) if (v !== "" && v != null) p.set(k, String(v));
    return p.toString();
  }, [campaignId, period, customRange, ward]);
  function applyCustom() {
    let { from, to } = customDraft;
    const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= "2000-01-01";
    if (!from && !to) { setCustomErr("Select a From Date (and a To Date for a range)."); return; }
    if ((from && !ok(from)) || (to && !ok(to))) { setCustomErr("Enter a valid date."); return; }
    if (from && !to) to = from;                 // one date = that single day
    if (to && !from) from = to;
    if (from > to) { setCustomErr("From Date cannot be later than To Date."); return; }
    setCustomErr(""); setCustomDraft({ from, to }); setCustomRange({ from, to });
  }

  const loadCampaigns = useCallback(async () => {
    try {
      const r = await fetch("/api/registration/campaigns", { cache: "no-store" });
      if (!r.ok) return;
      const d = await r.json();
      setCampaigns(d.campaigns || []);
      setSms(d.sms || null);
      // Default to the running drive so the dashboard opens on live numbers.
      setCampaignId((cur) => cur || String(d.campaigns?.find((c) => c.status === "active")?.id || ""));
    } catch { /* the tabs surface their own errors */ }
  }, []);

  useEffect(() => { if (allowed) loadCampaigns(); }, [allowed, loadCampaigns]);

  if (!ready) {
    return <div className="flex items-center justify-center py-24"><Loader2 className="animate-spin" style={{ color: BRAND }} size={28} /></div>;
  }
  if (!allowed) {
    return (
      <div className="flex h-full min-h-[60vh] items-center justify-center">
        <div className="max-w-md w-full bg-white border border-gray-200 rounded-2xl shadow-sm p-8 text-center">
          <div className="w-14 h-14 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto mb-4"><Shield size={26} /></div>
          <h2 className="text-lg font-bold text-gray-900">Access Denied</h2>
          <p className="text-sm text-gray-500 mt-2">Worker Registration is available to administrators and to Callers with an assigned Zone.</p>
          <button onClick={() => router.push("/dashboard")} className={`${btnCls} mt-6 text-white`} style={{ background: BRAND }}>Back to Dashboard</button>
        </div>
      </div>
    );
  }

  // Which drive /join currently opens: the active one. The backend picks the
  // newest active drive, so this mirrors that rule exactly.
  const liveDrive = campaigns.filter((c) => c.status === "active")
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at) || b.id - a.id)[0] || null;

  // Election Drive management is removed from the UI (§4). Registrations attach to
  // the single active drive automatically (resolved server-side); the on/off of the
  // public link stays available on the Common-registration-link card below.
  const TABS = [
    ...(canManage ? [["dashboard", "Dashboard", BarChart3]] : []),
    ["workers", canManage ? "Workers & Links" : "Worker Registration", Link2],
    ["people", "Registrations", Users],
  ];

  return (
    <div className="max-w-[1500px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl flex items-center justify-center text-white" style={{ background: BRAND }}><Vote size={22} /></div>
          <div>
            <h1 className="text-xl font-bold text-gray-900">Worker Registration</h1>
            <p className="text-sm text-gray-500">Unique worker links · automatic attribution</p>
          </div>
        </div>
      </div>

      {/* SMS/OTP gateway status — OTP verification needs a configured SMS gateway.
          When it isn't configured, admins get a clear pointer to the one place it
          is set (Administration → Integrations); non-admins just see it's off. */}
      {sms && !sms.configured && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 text-amber-800 px-4 py-3 text-sm flex flex-wrap items-center gap-2">
          <span>⚠ SMS/OTP gateway is not configured — OTP verification is disabled.</span>
          {isTopAdmin(session) && (
            <a href="/dashboard/admin/integrations" className="font-semibold underline underline-offset-2 hover:text-amber-900">Configure it in Integrations →</a>
          )}
        </div>
      )}
      {sms && sms.configured && (
        <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-800 px-4 py-2.5 text-sm flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-emerald-500" /> SMS/OTP gateway active{sms.balance != null ? ` · balance ${sms.balance}` : ""}.
        </div>
      )}

      {/* Filters shared by every tab (Election Drive filter removed — §4). */}
      <div className={`${cardCls} p-3 mb-4 flex flex-wrap items-center gap-2`}>
        <select className={inputCls} value={period} data-testid="period-select" aria-label="Period"
                onChange={(e) => { setPeriod(e.target.value); if (e.target.value !== "custom") { setCustomRange(null); setCustomErr(""); } }}>
          {PERIODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        {period === "custom" && (
          <div className="flex flex-wrap items-center gap-2" data-testid="period-custom">
            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-600">From
              <input type="date" className={`${inputCls} w-[150px]`} value={customDraft.from} min="2000-01-01" max={istTodayClient()} data-testid="period-from"
                     onChange={(e) => { setCustomDraft((d) => ({ ...d, from: e.target.value })); setCustomErr(""); }} />
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-600">To
              <input type="date" className={`${inputCls} w-[150px]`} value={customDraft.to} min={customDraft.from || "2000-01-01"} max={istTodayClient()} data-testid="period-to"
                     onChange={(e) => { setCustomDraft((d) => ({ ...d, to: e.target.value })); setCustomErr(""); }} />
            </label>
            <button type="button" onClick={applyCustom} data-testid="period-apply" className={`${btnCls} text-white`} style={{ background: BRAND }}>Apply</button>
            {customRange && <span className="text-xs font-semibold text-emerald-700" data-testid="period-applied">Showing {rangeWords(customRange)}</span>}
            {customErr && <span className="text-xs font-semibold text-red-600" data-testid="period-error">{customErr}</span>}
          </div>
        )}
        <input className={`${inputCls} w-36`} placeholder="Ward no." value={ward} onChange={(e) => setWard(e.target.value)} />
        {(period || ward) && (
          <button onClick={() => { setPeriod(""); setWard(""); setCustomRange(null); setCustomDraft({ from: "", to: "" }); setCustomErr(""); }} className="text-sm text-gray-500 hover:text-gray-800 inline-flex items-center gap-1">
            <X size={14} />Clear
          </button>
        )}
      </div>

      <div className="flex gap-1 mb-4 border-b border-gray-200 overflow-x-auto">
        {TABS.map(([key, label, Icon]) => (
          <button key={key} onClick={() => { setTab(key); setErr(""); }}
                  className={`px-4 py-2.5 text-sm font-semibold inline-flex items-center gap-2 border-b-2 -mb-px whitespace-nowrap ${
                    tab === key ? "border-current" : "border-transparent text-gray-500 hover:text-gray-800"}`}
                  style={tab === key ? { color: BRAND } : undefined}>
            <Icon size={16} />{label}
          </button>
        ))}
      </div>

      {/* THE common link. One fixed URL for the whole state — it opens the login
          screen, and each user signs in with the username + password created
          for them in Workers & Links → Generate Links. The switch turns it on/off. */}
      <div className={`${cardCls} p-4 mb-4 border-l-4`} style={{ borderLeftColor: liveDrive ? BRAND : "#d1d5db" }}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-gray-900 flex items-center gap-2">
              <Link2 size={16} style={{ color: liveDrive ? BRAND : "#9ca3af" }} />Common registration link
            </h2>
            <p className="text-xs text-gray-500 mt-0.5 max-w-2xl">
              {liveDrive
                ? <>One link for the live drive — <span className="font-semibold text-gray-700">{liveDrive.name}</span>. It opens a login screen: every user signs in with their <span className="font-semibold text-gray-700">username and password</span> (created for them in <span className="font-semibold text-gray-700">Workers &amp; Links → Generate Links</span>), and their registrations are credited to them. No per-person link is issued.</>
                : <>The link is switched off, so anyone who opens it sees “Registration is not open right now”. Use the switch to make it live.</>}
            </p>
            {campaigns.filter((c) => c.status === "active").length > 1 && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 mt-2 max-w-2xl">
                {campaigns.filter((c) => c.status === "active").length} drives are currently open. The link opens <span className="font-semibold">{liveDrive?.name}</span> (the newest); switching the link off will close all of them.
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <a href="/join" target="_blank" rel="noreferrer" className={`${btnCls} border border-gray-300 text-gray-700 bg-white`}>Open login</a>
            {canManage && <LinkSwitch drive={liveDrive} drives={campaigns} reload={loadCampaigns} onError={setErr} />}
          </div>
        </div>
        <div className="mt-3">
          <ShareLink big path="/join"
                     message={"आम आदमी पार्टी छत्तीसगढ़ — Worker एवं मतदाता पंजीयन\n\nइसी लिंक से लॉगिन करें (उपयोगकर्ता नाम व पासवर्ड आपके इन-चार्ज ने दिया है):"} />
        </div>
      </div>

      {err ? <p className="mb-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">{err}</p> : null}

      {tab === "dashboard" && canManage && <DashboardTab filterQs={filterQs} onWard={setWard} onError={setErr} />}
      {tab === "workers" && <WorkersTab filterQs={filterQs} campaignId={campaignId} campaigns={campaigns} onError={setErr} canDelete={canDelete} />}
      {tab === "people" && <PeopleTab filterQs={filterQs} onError={setErr} canDelete={canDelete} canConvert={canConvert} period={period} />}
    </div>
  );
}

// ------------------------------------------------------------------ DASHBOARD
function DashboardTab({ filterQs, onWard, onError }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  // Worker-wise Performance Lok Sabha / Assembly filters (master-data ids). They go to the server with the dashboard request and the
  // exports, so the rows, their totals and the PDF/Excel are all the same filtered dataset.
  const [lsF, setLsF] = useState("");
  const [asmF, setAsmF] = useState("");
  const [disF, setDisF] = useState("");
  const [locOpts, setLocOpts] = useState({ lok_sabhas: [], districts: [], assemblies: [] });
  useEffect(() => {
    fetch("/api/registration/location-options", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d) => { if (d) setLocOpts(d); }).catch(() => {});
  }, []);
  // Assemblies follow the chosen Lok Sabha (assembly -> district -> Lok Sabha); with none chosen all are offered.
  // Lok Sabha → District → Assembly: each list follows the choices above it.
  const disOptions = lsF ? (locOpts.districts || []).filter((d) => String(d.lok_sabha_id) === String(lsF)) : (locOpts.districts || []);
  const asmOptions = locOpts.assemblies.filter((a) => (!lsF || String(a.lok_sabha_id) === String(lsF)) && (!disF || String(a.district_id) === String(disF)));
  const onLs = (v) => {
    setLsF(v);
    // A District / Assembly that no longer belongs to the new Lok Sabha is cleared; a still-valid one is kept.
    if (v && disF && !(locOpts.districts || []).some((d) => String(d.id) === String(disF) && String(d.lok_sabha_id) === String(v))) setDisF("");
    if (v && asmF && !locOpts.assemblies.some((a) => String(a.id) === String(asmF) && String(a.lok_sabha_id) === String(v))) setAsmF("");
  };
  const onDis = (v) => {
    setDisF(v);
    if (v && asmF && !locOpts.assemblies.some((a) => String(a.id) === String(asmF) && String(a.district_id) === String(v))) setAsmF("");
  };
  // Worker Count order (default: most workers first) and the table's own search box (debounced).
  const [wsort, setWsort] = useState("desc");
  const [wq, setWq] = useState("");
  const [wSearch, setWSearch] = useState("");
  useEffect(() => { const t = setTimeout(() => setWSearch(wq.trim()), 350); return () => clearTimeout(t); }, [wq]);
  const wpQs = (extra = {}) => filterQs({ ...extra, lok_sabha_id: lsF, district_id: disF, assembly_id: asmF, wsort, wsearch: wSearch });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/registration/dashboard?${filterQs({ worker_limit: 200, block_limit: 100, lok_sabha_id: lsF, district_id: disF, assembly_id: asmF, wsort, wsearch: wSearch })}`, { cache: "no-store" });
      if (!r.ok) throw new Error();
      setData(await r.json());
    } catch {
      onError("Could not load the dashboard. Please try again.");
    } finally { setLoading(false); }
  }, [filterQs, onError, lsF, disF, asmF, wsort, wSearch]);

  useEffect(() => { load(); }, [load]);

  if (loading && !data) return <div className="py-16 flex justify-center"><Loader2 className="animate-spin" style={{ color: BRAND }} size={26} /></div>;
  if (!data) return null;

  const s = data.summary;
  const p = s.period;
  const topBlock = (data.blocks || [])[0] || null; // best block (area/booth) — §9B

  return (
    <div className="space-y-4">
      {/* Worker Registration only (Voter Registration removed — no Total Voters Added card). */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Stat icon={UserPlus} label="Total New Workers" value={p.new_workers.toLocaleString("en-IN")} sub={`${s.lifetime.new_workers.toLocaleString("en-IN")} all time`} tone="green" />
        <Stat icon={BarChart3} label="Total Worker Registrations" value={p.total.toLocaleString("en-IN")} sub={`${s.lifetime.total.toLocaleString("en-IN")} all time`} tone="amber" />
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[["today", "Today"], ["yesterday", "Yesterday"], ["week", "This Week"], ["month", "This Month"]].map(([k, label]) => (
          <div key={k} className={`${cardCls} p-3`}>
            <p className="text-xs text-gray-500">{label}</p>
            <p className="text-xl font-bold text-gray-900">{s.buckets[k].total.toLocaleString("en-IN")}</p>
            <p className="text-[11px] text-gray-500">{s.buckets[k].new_workers} workers</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className={`${cardCls} p-4 flex items-center gap-3`}>
          <div className="w-11 h-11 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center"><Trophy size={20} /></div>
          <div className="min-w-0">
            <p className="text-xs text-gray-500">Top Performing Worker</p>
            <p className="font-bold text-gray-900 truncate">{s.top_worker?.name || "—"}</p>
            <p className="text-xs text-gray-500">
              {s.top_worker ? `${s.top_worker.new_workers} workers` : "No registrations yet"}
            </p>
          </div>
        </div>
        <div className={`${cardCls} p-4 flex items-center gap-3`}>
          <div className="w-11 h-11 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center"><Trophy size={20} /></div>
          <div className="min-w-0">
            <p className="text-xs text-gray-500">Best Performing Block</p>
            <p className="font-bold text-gray-900 truncate">{topBlock ? topBlock.block : "—"}</p>
            <p className="text-xs text-gray-500">
              {topBlock ? `${topBlock.new_workers} workers` : "No registrations yet"}
            </p>
          </div>
        </div>
      </div>

      <WorkerPerformance
        data={data} loading={loading} wsort={wsort} setWsort={setWsort} wq={wq} setWq={setWq}
        lsF={lsF} onLs={onLs} disF={disF} onDis={onDis} disOptions={disOptions} asmF={asmF} setAsmF={setAsmF} locOpts={locOpts} asmOptions={asmOptions}
        exportHref={`/api/registration/export?${wpQs({ report: "workers", format: "xlsx" })}`}
        pdfHref={`/api/registration/export?${wpQs({ report: "workers", format: "pdf" })}`}
        lsPdfHref={`/api/registration/export?${wpQs({ report: "workers", format: "pdf", group: "lok_sabha" })}`}
        disPdfHref={`/api/registration/export?${wpQs({ report: "workers", format: "pdf", group: "district" })}`}
        asmPdfHref={`/api/registration/export?${wpQs({ report: "workers", format: "pdf", group: "assembly" })}`}
      />

      <div className="grid grid-cols-1 gap-3">
        <RankTable
          title="Block-wise Performance"
          subtitle={`Top ${Math.min(100, (data.blocks || []).length)}`}
          exportHref={`/api/registration/export?${filterQs({ report: "blocks" })}`}
          head={["Rank", "Block", "Workers"]}
          rows={(data.blocks || []).map((b) => [
            <RankBadge key="r" rank={b.rank} />,
            <span key="b" className="font-semibold text-gray-900">{b.block}</span>,
            <span key="t" className="font-bold text-gray-900">{b.new_workers}</span>,
          ])}
          empty="No block data yet."
        />
      </div>

      {/* Assembly-wise graph — ALL assemblies (all 90) from live data, each with
          its Worker and Voter registration counts; zero-registration assemblies
          still appear with 0. Fixed-width chart inside a horizontal scroller so no
          assembly is hidden on desktop or mobile (§8). */}
      <AssemblyRegistrationGraph assemblies={data.assemblies} />
    </div>
  );
}

// WORKER-WISE PERFORMANCE — every worker (Top 200 on screen; the exports carry all) with photo, name, Worker ID, mobile,
// Designation, Lok Sabha, Assembly and their Worker Count (with a bar against the best). Sorted by Worker Count: most first by
// default; clicking the "Workers" heading switches to 0 first (ascending), and again back. Search + Lok Sabha / Assembly filters
// go to the server, so the list, its totals and the Excel / PDF exports are always the same rows in the same order.
function WorkerPerformance({ data, loading, wsort, setWsort, wq, setWq, lsF, onLs, disF, onDis, disOptions, asmF, setAsmF, locOpts, asmOptions, exportHref, pdfHref, lsPdfHref, disPdfHref, asmPdfHref }) {
  const rows = data.workers || [];
  const t = data.worker_totals || {};
  const max = Math.max(1, ...rows.map((w) => Number(w.new_workers) || 0));
  const toggle = () => setWsort(wsort === "desc" ? "asc" : "desc");
  const SortIcon = wsort === "desc" ? ArrowDownWideNarrow : ArrowUpNarrowWide;
  const btn = "h-9 px-3 rounded-lg border border-gray-200 bg-white text-xs font-semibold inline-flex items-center gap-1.5 text-gray-700 hover:bg-gray-50";
  const statBox = (label, value, tone, testId) => (
    <div className={`rounded-xl px-3 py-2 ${tone}`} data-testid={testId}>
      <p className="text-[11px] font-medium opacity-80">{label}</p>
      <p className="text-lg font-bold leading-tight">{Number(value || 0).toLocaleString("en-IN")}</p>
    </div>
  );
  return (
    <section className={cardCls} data-testid="worker-performance">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4">
        <div>
          <h3 className="text-base font-bold text-gray-900 flex items-center gap-2"><Trophy size={18} className="text-amber-500" /> Worker-wise Performance</h3>
          <p className="text-xs text-gray-500 mt-0.5">
            {rows.length < (t.workers || 0) ? `Showing ${rows.length} of ${t.workers}` : `${rows.length} user${rows.length === 1 ? "" : "s"}`} · sorted by Worker Count, {wsort === "desc" ? "highest first" : "lowest first (0 at the top)"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2" data-testid="wp-exports">
          <a href={exportHref} data-testid="export-csv" className={btn}><FileSpreadsheet size={14} className="text-emerald-600" /> Excel</a>
          <a href={pdfHref} data-testid="export-pdf" className={btn}><FileText size={14} className="text-red-600" /> PDF</a>
          <a href={lsPdfHref} data-testid="export-pdf-ls" className={btn}><FileText size={14} /> Lok Sabha-wise PDF</a>
          <a href={disPdfHref} data-testid="export-pdf-dis" className={btn}><FileText size={14} /> District-wise PDF</a>
          <a href={asmPdfHref} data-testid="export-pdf-asm" className={btn}><FileText size={14} /> Assembly-wise PDF</a>
        </div>
      </div>
      {/* Totals of the same filtered dataset (every matching user, not only the rows on screen). */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 px-4 pt-3" data-testid="wp-totals">
        {statBox("Users", t.workers, "bg-blue-50 text-blue-900", "wp-total-users")}
        {statBox("Workers added", t.new_workers, "bg-emerald-50 text-emerald-900", "wp-total-added")}
        {statBox("Added at least 1", t.with_workers, "bg-amber-50 text-amber-900", "wp-total-active")}
        {statBox("Added none (0)", t.zero_workers, "bg-gray-100 text-gray-700", "wp-total-zero")}
      </div>
      <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-gray-100" data-testid="wp-filters">
        <div className="flex items-center gap-1.5 border border-gray-200 rounded-lg px-2.5 h-9 flex-1 min-w-[200px] max-w-sm bg-white">
          <Search size={14} className="text-gray-400" />
          <input value={wq} onChange={(e) => setWq(e.target.value)} placeholder="Search name, mobile or Worker ID" className="flex-1 text-sm outline-none bg-transparent" data-testid="wp-search" />
          {wq && <button type="button" onClick={() => setWq("")} aria-label="Clear search" className="text-gray-400 hover:text-gray-700"><X size={14} /></button>}
        </div>
        <select value={lsF} onChange={(e) => onLs(e.target.value)} aria-label="Lok Sabha" data-testid="wp-filter-ls" className="h-9 border border-gray-200 rounded-lg px-2 text-sm bg-white max-w-[12rem]">
          <option value="">All Lok Sabhas</option>
          {locOpts.lok_sabhas.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <select value={disF} onChange={(e) => onDis(e.target.value)} aria-label="District" data-testid="wp-filter-dis" className="h-9 border border-gray-200 rounded-lg px-2 text-sm bg-white max-w-[12rem]">
          <option value="">All Districts</option>
          {disOptions.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <select value={asmF} onChange={(e) => setAsmF(e.target.value)} aria-label="Assembly" data-testid="wp-filter-asm" className="h-9 border border-gray-200 rounded-lg px-2 text-sm bg-white max-w-[12rem]">
          <option value="">All Assemblies</option>
          {asmOptions.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <button type="button" onClick={toggle} data-testid="wp-sort" className={`${btn} ml-auto`} title="Sort by Worker Count">
          <SortIcon size={14} /> Worker Count: {wsort === "desc" ? "High → Low" : "Low → High"}
        </button>
        {(lsF || disF || asmF || wq) && <button type="button" onClick={() => { onLs(""); onDis(""); setAsmF(""); setWq(""); }} data-testid="wp-filter-clear" className="text-xs text-gray-500 hover:underline">Clear</button>}
        {loading && <Loader2 size={15} className="animate-spin text-[#164FA3]" />}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[760px]" data-testid="wp-table">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-gray-500 bg-gray-50">
              <th className="px-4 py-2.5 font-semibold w-16">Rank</th>
              <th className="px-3 py-2.5 font-semibold">Worker</th>
              <th className="px-3 py-2.5 font-semibold">Designation</th>
              <th className="px-3 py-2.5 font-semibold">Lok Sabha</th>
              <th className="px-3 py-2.5 font-semibold">District</th>
              <th className="px-3 py-2.5 font-semibold">Assembly</th>
              <th className="px-4 py-2.5 font-semibold w-56">
                <button type="button" onClick={toggle} data-testid="wp-sort-head" aria-sort={wsort === "desc" ? "descending" : "ascending"}
                  className="inline-flex items-center gap-1 uppercase tracking-wide font-semibold text-[#164FA3] hover:underline" title="Click to change the order">
                  Workers <SortIcon size={13} />
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={7} className="px-4 py-10 text-center text-gray-500">{wq || lsF || disF || asmF ? "No workers match the search / filters." : "No workers yet — add them in the Workers & Links tab."}</td></tr>
            ) : rows.map((w) => {
              const n = Number(w.new_workers) || 0;
              return (
                <tr key={w.id} className="border-t border-gray-100 hover:bg-blue-50/30" data-testid="wp-row" data-count={n}>
                  <td className="px-4 py-2.5"><RankBadge rank={w.rank} compact /></td>
                  <td className="px-3 py-2.5">
                    <span className="flex items-center gap-2.5 min-w-0" data-testid="wp-name-cell">
                      <Avatar name={w.name} src={w.photo_url} size={36} className="bg-[#164FA3]/10 border border-gray-200 shrink-0" textClassName="text-[#164FA3] text-xs" />
                      <span className="min-w-0">
                        <span className="block font-semibold text-gray-900 break-words">{w.name}</span>
                        <span className="block text-[11px] text-gray-500">{[w.worker_code, w.mobile].filter(Boolean).join(" · ")}</span>
                      </span>
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-gray-700" data-testid="wp-designation">{w.designation || <span className="text-gray-300">—</span>}</td>
                  <td className="px-3 py-2.5 text-gray-700">{w.lok_sabha_name || <span className="text-gray-300">—</span>}</td>
                  <td className="px-3 py-2.5 text-gray-700" data-testid="wp-district">{w.district_name || <span className="text-gray-300">—</span>}</td>
                  <td className="px-3 py-2.5 text-gray-700">{w.assembly_name || <span className="text-gray-300">—</span>}</td>
                  <td className="px-4 py-2.5">
                    <span className="flex items-center gap-2">
                      <span className="w-9 text-right font-bold text-gray-900" data-testid="wp-count">{n}</span>
                      <span className="flex-1 h-2 rounded-full bg-gray-100 overflow-hidden" aria-hidden="true">
                        <span className={`block h-full rounded-full ${n ? "bg-[#FCB712]" : ""}`} style={{ width: `${(n / max) * 100}%` }} />
                      </span>
                      {n === 0 && <UserX size={13} className="text-gray-300" title="No workers added" />}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function AssemblyRegistrationGraph({ assemblies }) {
  const rows = assemblies || [];
  if (!rows.length) return null;
  // ~44px per assembly so all bars stay legible; the container scrolls sideways
  // when they don't fit (all 90 remain reachable, never hidden).
  const width = Math.max(760, rows.length * 44);
  return (
    <div className={`${cardCls} p-4`}>
      <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
        <h3 className="text-sm font-bold text-gray-900">Assembly-wise Registrations</h3>
        <span className="text-xs text-gray-500">{rows.length} assembl{rows.length === 1 ? "y" : "ies"} · Workers</span>
      </div>
      <div className="overflow-x-auto">
        <BarChart width={width} height={340} data={rows} margin={{ top: 8, right: 12, left: 0, bottom: 96 }} barGap={2}>
          <CartesianGrid strokeDasharray="3 3" stroke="#eee" vertical={false} />
          <XAxis dataKey="name" interval={0} angle={-60} textAnchor="end" height={96} tick={{ fontSize: 10, fill: "#6b7280" }} />
          <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#6b7280" }} />
          {/* itemSorter={null}: keep the bar order (Workers, then Voters) — recharts
              otherwise sorts legend/tooltip entries alphabetically. */}
          <Tooltip cursor={{ fill: "rgba(22,79,163,0.05)" }} itemSorter={null} />
          <Legend itemSorter={null} />
          <Bar dataKey="workers" name="Workers" fill="#FCB712" radius={[3, 3, 0, 0]} />
        </BarChart>
      </div>
    </div>
  );
}

function RankTable({ title, subtitle, head, rows, empty, exportHref, exportLabel = "CSV", pdfHref, extraPdfs, testId, fit, filters, meta }) {
  return (
    <div className={cardCls} data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-gray-100">
        <div>
          <h3 className="text-sm font-bold text-gray-900">{title}</h3>
          <p className="text-xs text-gray-500">{subtitle}</p>
        </div>
        {exportHref || pdfHref ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {exportHref ? (
              <a href={exportHref} data-testid="export-csv" className="text-xs font-semibold inline-flex items-center gap-1.5 text-gray-600 hover:text-gray-900">
                <Download size={14} />{exportLabel}
              </a>
            ) : null}
            {pdfHref ? (
              <a href={pdfHref} data-testid="export-pdf" className="text-xs font-semibold inline-flex items-center gap-1.5 text-gray-600 hover:text-gray-900">
                <FileText size={14} />Export PDF
              </a>
            ) : null}
            {(extraPdfs || []).map((x) => (
              <a key={x.testId} href={x.href} data-testid={x.testId} className="text-xs font-semibold inline-flex items-center gap-1.5 text-gray-600 hover:text-gray-900">
                <FileText size={14} />{x.label}
              </a>
            ))}
          </div>
        ) : null}
      </div>
      {filters ? <div className="px-4 py-2 border-b border-gray-100">{filters}</div> : null}
      {meta || null}
      <div className={fit ? "" : "overflow-x-auto"}>
        {/* fit: fixed layout with per-column % widths - every column stays inside the box (no horizontal scroll); long text wraps */}
        <table className={fit ? "w-full table-fixed text-xs sm:text-sm" : "w-full text-sm"}>
          {fit ? <colgroup>{fit.map((w, i) => <col key={i} style={{ width: `${w}%` }} />)}</colgroup> : null}
          <thead>
            <tr className="text-left text-xs text-gray-500 bg-gray-50">
              {head.map((h) => <th key={h} className={fit ? "px-1 sm:px-2.5 py-2 font-semibold [overflow-wrap:anywhere]" : "px-4 py-2 font-semibold whitespace-nowrap"}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={head.length} className="px-4 py-8 text-center text-gray-500">{empty}</td></tr>
            ) : rows.map((cells, i) => (
              <tr key={i} className="border-t border-gray-100">
                {cells.map((c, j) => <td key={j} className={fit ? "px-1 sm:px-2.5 py-2 align-top [overflow-wrap:anywhere]" : "px-4 py-2.5 whitespace-nowrap"}>{c}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// -------------------------------------------------------------- WORKERS/LINKS
function WorkersTab({ filterQs, campaignId, campaigns, onError, canDelete = false }) {
  const [rows, setRows] = useState([]);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [copied, setCopied] = useState(null);
  // Delete confirmation: the worker awaiting confirmation (null = closed) and the
  // id whose delete is in flight (guards against a double-click firing twice).
  const [confirmDel, setConfirmDel] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [editing, setEditing] = useState(null); // the karyakarta being edited (full form), or null
  // Custom Date Range of THIS page: the date each worker (their link / login) was created — reg_workers.created_at. Sent to the
  // list, the count and both exports as created_from / created_to, so all of them hold exactly the same workers.
  const [created, setCreated] = useState(null);   // { from, to } once applied
  const wqs = useCallback((extra = {}) => filterQs({ search: debounced, created_from: created?.from, created_to: created?.to, ...extra }), [filterQs, debounced, created]);

  useEffect(() => { const t = setTimeout(() => { setDebounced(search); setPage(1); }, 350); return () => clearTimeout(t); }, [search]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/registration/workers?${wqs({ page, pageSize: 25 })}`, { cache: "no-store" });
      if (r.status === 400) { const d = await r.json().catch(() => ({})); onError(d.message || "Invalid date range."); setRows([]); setTotal(0); setPages(1); return; }
      if (!r.ok) throw new Error();
      const d = await r.json();
      setRows(d.workers || []); setPages(d.pages || 1); setTotal(d.total || 0);
    } catch {
      onError("Could not load the worker list.");
    } finally { setLoading(false); }
  }, [wqs, page, onError]);

  useEffect(() => { load(); }, [load]);

  // Copy a worker's login username (= their Name). The common link is the same
  // for everyone (shown above); there is no per-person URL to copy.
  async function copyUsername(w) {
    try {
      await navigator.clipboard.writeText(w.username || w.name || "");
      setCopied(w.id);
      setTimeout(() => setCopied((c) => (c === w.id ? null : c)), 1800);
    } catch {
      onError("Could not copy. Select and copy it manually.");
    }
  }

  async function patch(id, body) {
    try {
      const r = await fetch(`/api/registration/workers/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { onError(d?.message || "Could not update this worker."); return false; }
      load();
      return true;
    } catch { onError("Could not update this worker."); return false; }
  }

  // Runs ONLY after explicit confirmation in the dialog. Guarded by deletingId so
  // a double-click (or a second confirm press) cannot fire two DELETE requests.
  async function confirmRemove() {
    const w = confirmDel;
    if (!w || deletingId) return;
    setDeletingId(w.id);
    try {
      const r = await fetch(`/api/registration/workers/${w.id}`, { method: "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        // Keep the worker visible and surface the real reason (e.g. the backend
        // blocks deleting a worker who already has registrations) — never a false
        // success. Close the dialog so the error banner is readable.
        onError(d?.message || "Could not delete this worker.");
        setConfirmDel(null);
        return;
      }
      setConfirmDel(null);
      load(); // refresh roster + counts so the deleted worker disappears at once
    } catch {
      onError("Could not delete this worker.");
      setConfirmDel(null);
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
          <input className={`${inputCls} pl-9 w-64`} placeholder="Search worker, mobile, ID" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <span className="text-sm text-gray-500" data-testid="workers-total">{total} worker{total === 1 ? "" : "s"}{created ? ` created ${rangeWords(created)}` : ""}</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {/* Every export carries the list's own filters (drive, period, ward, the search box AND the Custom Date Range) and includes
              EVERY matching worker, not just the page on screen. */}
          <a href={`/api/registration/export?${wqs({ report: "workers", all: 1, format: "xlsx" })}`} data-testid="roster-export-xlsx" className={`${btnCls} border border-gray-300 text-gray-700 bg-white`}>
            <FileSpreadsheet size={16} />Excel
          </a>
          <a href={`/api/registration/export?${wqs({ report: "workers", all: 1 })}`} data-testid="roster-export" className={`${btnCls} border border-gray-300 text-gray-700 bg-white`}>
            <Download size={16} />CSV
          </a>
          <a href={`/api/registration/export?${wqs({ report: "workers", all: 1, format: "pdf" })}`} data-testid="roster-export-pdf" className={`${btnCls} border border-gray-300 text-gray-700 bg-white`}>
            <FileText size={16} />PDF
          </a>
          <button onClick={() => setAdding(true)} className={`${btnCls} text-white`} style={{ background: BRAND }}>
            <Plus size={16} />Generate links
          </button>
        </div>
      </div>

      <DateRangeFilter title="Custom Date Range" field="the date the worker was created" testId="workers-range"
        applied={created} onApply={(r) => { setCreated(r); setPage(1); onError(""); }} onClear={() => { setCreated(null); setPage(1); onError(""); }}
        note="Only workers created in this period are listed, counted and exported." />

      {/* Each row IS one generated link, and the counts beside it are exactly
          how many people registered through it — the answer to "how is this
          karyakarta doing", with no cross-referencing. */}
      <p className="text-xs text-gray-500">
        Generate a link for each user and send it to them to share. Everyone who registers through their link is credited to them, and
        the counts below are that link&apos;s own totals.
      </p>

      {adding && (
        <AddWorkers campaignId={campaignId} campaigns={campaigns}
                    onClose={() => setAdding(false)}
                    onDone={() => { setAdding(false); load(); }}
                    onError={onError} />
      )}

      {confirmDel && (
        <ConfirmDeleteDialog
          title="Delete this worker?"
          message={<>Are you sure you want to delete <span className="font-semibold text-gray-900">{confirmDel.name}</span>? This action cannot be undone.</>}
          confirmLabel="Delete worker"
          deleting={deletingId === confirmDel.id}
          onCancel={() => { if (!deletingId) setConfirmDel(null); }}
          onConfirm={confirmRemove}
        />
      )}

      {/* Go to Page: opens the registration page (/join) that every link here leads into - the same address as "Open login" above. */}
      <div className="flex">
        <a href="/join" target="_blank" rel="noopener noreferrer" data-testid="go-to-page"
           className={`${btnCls} border border-gray-300 text-gray-700 bg-white w-full sm:w-auto justify-center`}>
          <ExternalLink size={16} />Go to Page
        </a>
      </div>

      <div className={`${cardCls} overflow-hidden`}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500 bg-gray-50">
                {["#", "User", "Mobile", "Ward / Area", "New workers", "Login username", "Status", ""].map((h) => (
                  <th key={h} className="px-3 py-2 font-semibold whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={8} className="px-4 py-10 text-center"><Loader2 className="animate-spin inline" style={{ color: BRAND }} size={22} /></td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={8} className="px-4 py-10 text-center text-gray-500">{created ? `No workers were created ${rangeWords(created).includes("–") ? "between" : "on"} ${rangeWords(created).replace("–", "and")}.` : "No user links yet. Generate one to start crediting registrations."}</td></tr>
              ) : rows.map((w) => (
                <tr key={w.id} className="border-t border-gray-100 hover:bg-gray-50/60">
                  <td className="px-3 py-2.5"><RankBadge rank={w.rank} /></td>
                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      {/* Photo comes from the LINKED Contact (via contact_id); a
                          worker with no linked contact shows initials. */}
                      <Avatar name={w.contact_name || w.name} src={w.photo_url} size={30} className="bg-[#164FA3]/10 border border-gray-200 shrink-0" textClassName="text-[#164FA3] text-[10px]" />
                      <span className="min-w-0">
                        <span className="font-semibold text-gray-900 block truncate">{w.name}</span>
                        <span className="block text-[11px] text-gray-400 font-mono">{w.worker_code}</span>
                        {w.created_at ? <span className="block text-[11px] text-gray-400" data-testid="worker-created">Created {fmtIstDate(w.created_at)}</span> : null}
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">{w.mobile || "—"}</td>
                  <td className="px-3 py-2.5 whitespace-nowrap text-gray-600">{[w.ward_number, w.area_booth].filter(Boolean).join(" · ") || "—"}</td>
                  <td className="px-3 py-2.5 font-bold text-gray-900">{w.new_workers}</td>
                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-1.5">
                      <code className="text-[11px] bg-gray-100 rounded px-2 py-1 max-w-[190px] truncate" title={w.username || w.name}>{w.username || w.name}</code>
                      <button onClick={() => copyUsername(w)} title="Copy username" className="p-1.5 rounded-md hover:bg-gray-100 text-gray-500">
                        {copied === w.id ? <Check size={15} className="text-green-600" /> : <Copy size={15} />}
                      </button>
                    </div>
                    {/* The workers who registered through THIS link (server-side
                        filtered by this worker's id) — its own page/URL. */}
                    <div className="flex items-center gap-1.5 mt-1 text-[11px] text-gray-400">
                      <span>/</span>
                      <a href={`/dashboard/admin/voter-registration/workers/${w.id}?name=${encodeURIComponent(w.name || "")}`}
                         className="inline-flex items-center gap-1 font-semibold text-[#164FA3] hover:underline">
                        <Users size={13} /> Workers List{w.new_workers ? ` (${w.new_workers})` : ""}
                      </a>
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <button onClick={() => patch(w.id, { status: w.status === "active" ? "disabled" : "active" })}
                            className={`text-[11px] font-semibold px-2 py-1 rounded-md border ${
                              w.status === "active" ? "bg-green-50 text-green-700 border-green-200" : "bg-gray-100 text-gray-500 border-gray-200"}`}>
                      {w.status === "active" ? "Active" : "Disabled"}
                    </button>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-1">
                      <button onClick={() => setEditing(w)} title="Edit worker" aria-label={`Edit ${w.name}`} className="p-1.5 rounded-md hover:bg-blue-50 text-[#164FA3]"><Pencil size={15} /></button>
                      {canDelete && <button onClick={() => setConfirmDel(w)} title="Delete worker" aria-label={`Delete ${w.name}`} className="p-1.5 rounded-md hover:bg-red-50 text-red-500"><Trash2 size={15} /></button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager page={page} pages={pages} onPage={setPage} />
      </div>

      {editing && (
        <EditWorkerDialog
          worker={editing}
          onClose={() => setEditing(null)}
          onSave={async (body) => { const ok = await patch(editing.id, body); if (ok !== false) setEditing(null); return ok; }}
        />
      )}
    </div>
  );
}

// Full-field edit for one karyakarta link row (reg_workers). PATCHes the SAME id;
// the login token/username and credited registrations are untouched.
function EditWorkerDialog({ worker, onClose, onSave }) {
  const [f, setF] = useState({
    name: worker.name || "", mobile: worker.mobile || "",
    ward_number: worker.ward_number || "", area_booth: worker.area_booth || "",
    status: worker.status || "active",
  });
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  async function save() {
    if (!String(f.name).trim()) return;
    setSaving(true);
    try { await onSave({ ...f }); } finally { setSaving(false); }
  }
  const inp = "w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]";
  const lbl = "block text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-1";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md" onClick={(e) => e.stopPropagation()}>
        <div className="p-5 border-b border-gray-100 flex items-center justify-between">
          <h3 className="font-bold text-lg text-gray-900">Edit User</h3>
          <button onClick={onClose} className="p-1.5 rounded-md hover:bg-gray-100 text-gray-500"><X size={18} /></button>
        </div>
        <div className="p-5 space-y-3">
          <div><label className={lbl}>Name *</label><input className={inp} value={f.name} onChange={(e) => set("name", e.target.value)} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className={lbl}>Mobile</label><input className={inp} value={f.mobile} onChange={(e) => set("mobile", e.target.value)} /></div>
            <div><label className={lbl}>Ward</label><input className={inp} value={f.ward_number} onChange={(e) => set("ward_number", e.target.value)} /></div>
          </div>
          <div><label className={lbl}>Area / Booth</label><input className={inp} value={f.area_booth} onChange={(e) => set("area_booth", e.target.value)} /></div>
          <div><label className={lbl}>Link status</label>
            <select className={inp} value={f.status} onChange={(e) => set("status", e.target.value)}>
              <option value="active">Active</option>
              <option value="disabled">Disabled</option>
            </select>
          </div>
        </div>
        <div className="p-5 border-t border-gray-100 flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg border border-gray-300 text-gray-700 font-semibold hover:bg-gray-50">Cancel</button>
          <button onClick={save} disabled={saving} className="px-4 py-2 rounded-lg bg-[#164FA3] text-white font-semibold hover:bg-blue-800 disabled:opacity-50 inline-flex items-center gap-2">
            {saving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />} Save changes
          </button>
        </div>
      </div>
    </div>
  );
}

// Responsive delete confirmation (spec §1/§2): the record is NEVER deleted on the
// row click — this dialog must be explicitly confirmed. Escape and the backdrop
// both cancel (they never delete), and the Delete button is disabled while the
// request is in flight so a double-click cannot send two DELETEs. Reused for both
// a worker and a registration.
function ConfirmDeleteDialog({ title, message, confirmLabel, deleting, onCancel, onConfirm }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !deleting) onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deleting, onCancel]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40"
         role="dialog" aria-modal="true" aria-labelledby="confirm-del-title"
         onClick={onCancel}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-full bg-red-50 text-red-600 flex items-center justify-center shrink-0">
            <Trash2 size={18} />
          </div>
          <div className="min-w-0">
            <h3 id="confirm-del-title" className="text-base font-bold text-gray-900">{title}</h3>
            <p className="text-sm text-gray-600 mt-1">{message}</p>
          </div>
        </div>
        <div className="mt-5 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
          <button type="button" onClick={onCancel} disabled={deleting}
                  className={`${btnCls} border border-gray-300 text-gray-700 bg-white justify-center`}>
            Cancel
          </button>
          <button type="button" onClick={onConfirm} disabled={deleting}
                  className={`${btnCls} bg-red-600 hover:bg-red-700 text-white justify-center`}>
            {deleting ? <><Loader2 size={16} className="animate-spin" />Deleting…</> : <><Trash2 size={16} />{confirmLabel}</>}
          </button>
        </div>
      </div>
    </div>
  );
}

function AddWorkers({ campaignId, campaigns, onClose, onDone, onError }) {
  // The active registration (drive) is resolved automatically — no drive picker (§4).
  const drive = campaignId || String(campaigns.find((c) => c.status === "active")?.id || "");
  const [mode, setMode] = useState("single");
  const [form, setForm] = useState({ name: "", mobile: "", ward_number: "", area_booth: "" });
  const [bulk, setBulk] = useState("");
  const [saving, setSaving] = useState(false);
  const [results, setResults] = useState(null); // created credentials — shown once
  const [note, setNote] = useState("");
  // Existing photo for the typed mobile (§1): looked up automatically (debounced)
  // from the Contacts/registration photo store, matched by mobile only. null =
  // nothing found (no photo shown). The admin never re-uploads it.
  const [photoHit, setPhotoHit] = useState(null);
  // Live duplicate check on the normalised mobile: "Already a Worker" blocks the save (the server re-checks);
  // an existing Contact that is not a Worker is just linked.
  const [match, setMatch] = useState(null);
  useEffect(() => {
    const digits = (form.mobile || "").replace(/\D/g, "");
    if (mode !== "single" || digits.length < 10 || !drive) { setMatch(null); return undefined; }
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/registration/workers/check?mobile=${encodeURIComponent(digits.slice(-10))}&campaign_id=${drive}`, { cache: "no-store" });
        const d = await r.json().catch(() => ({}));
        if (alive) setMatch(r.ok ? d : null);
      } catch { if (alive) setMatch(null); }
    }, 300);
    return () => { alive = false; clearTimeout(t); };
  }, [form.mobile, mode, drive]);
  useEffect(() => {
    const digits = (form.mobile || "").replace(/\D/g, "");
    if (digits.length < 10) { setPhotoHit(null); return; }
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/registration/photo-lookup?mobile=${encodeURIComponent(digits.slice(-10))}`, { cache: "no-store" });
        const d = await r.json().catch(() => ({}));
        if (alive) setPhotoHit(d && d.photo_url ? d : null);
      } catch { if (alive) setPhotoHit(null); }
    }, 350);
    return () => { alive = false; clearTimeout(t); };
  }, [form.mobile]);

  async function save() {
    if (!drive) { onError("Registration is not open yet. Turn on the common registration link first, then add workers."); return; }
    setSaving(true); setNote("");
    try {
      const body = mode === "bulk" ? { campaign_id: drive, bulk } : { campaign_id: drive, ...form };
      const r = await fetch("/api/registration/workers", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { onError(d?.message || "Could not create credentials."); return; }
      setResults(d.created || []);
      if (d.skipped?.length) {
        setNote(`${d.count} created. ${d.skipped.length} skipped: ` + d.skipped.map((s) => `${s.name || s.mobile || "?"} — ${s.reason}`).join("; "));
      }
    } catch { onError("Could not create credentials."); }
    finally { setSaving(false); }
  }

  // After generation: show the username + password for each karyakarta ONCE. The
  // password is not stored in clear, so it cannot be shown again later.
  if (results) {
    const copyAll = () => {
      const text = results.map((w) => `${w.name}\nUsername: ${w.credentials.username}\nPassword: ${w.credentials.password}`).join("\n\n");
      try { navigator.clipboard.writeText(text); } catch { /* box stays selectable */ }
    };
    return (
      <div className={`${cardCls} p-4`}>
        <div className="flex items-start justify-between mb-3 gap-3">
          <div>
            <h3 className="text-sm font-bold text-gray-900">Login credentials created</h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Give these to each user — the <span className="font-semibold">password is shown only once</span> and cannot be retrieved later. They sign in at the common registration link.
            </p>
          </div>
          <button onClick={onDone} className="p-1.5 rounded-md hover:bg-gray-100 text-gray-500"><X size={16} /></button>
        </div>
        {note ? <p className="mb-3 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">{note}</p> : null}
        {results.length === 0 ? (
          <p className="text-sm text-gray-500">No new credentials were created.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-gray-500 bg-gray-50">
                {["Name", "Username", "Password", ""].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}
              </tr></thead>
              <tbody>
                {results.map((w) => (
                  <tr key={w.id} className="border-t border-gray-100">
                    <td className="px-3 py-2 font-semibold text-gray-900">{w.name}{w.updated ? <span className="ml-1 text-[10px] text-amber-600">(updated)</span> : null}</td>
                    <td className="px-3 py-2 font-mono text-gray-800">{w.credentials.username}</td>
                    <td className="px-3 py-2 font-mono font-bold text-gray-900">{w.credentials.password}</td>
                    <td className="px-3 py-2">
                      <button onClick={() => { try { navigator.clipboard.writeText(`${w.credentials.username} / ${w.credentials.password}`); } catch { /* ignore */ } }}
                              className="text-xs font-semibold text-[#164FA3] hover:underline">Copy</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex justify-end gap-2 mt-3">
          {results.length > 0 ? <button onClick={copyAll} className={`${btnCls} border border-gray-300 text-gray-700 bg-white`}><Copy size={16} />Copy all</button> : null}
          <button onClick={onDone} className={`${btnCls} text-white`} style={{ background: BRAND }}>Done</button>
        </div>
      </div>
    );
  }

  return (
    <div className={`${cardCls} p-4`}>
      <div className="flex items-start justify-between mb-3 gap-3">
        <div>
          <h3 className="text-sm font-bold text-gray-900">Generate login credentials</h3>
          <p className="text-xs text-gray-500 mt-0.5">
            Each user gets a username (their name) and a password. Give it to them; they sign in at the common registration link, and everything they register is counted as theirs.
          </p>
        </div>
        <button onClick={onClose} className="p-1.5 rounded-md hover:bg-gray-100 text-gray-500"><X size={16} /></button>
      </div>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        {/* Election Drive selection removed (§4) — workers attach to the active
            registration automatically. */}
        <div className="flex rounded-lg border border-gray-300 overflow-hidden">
          {[["single", "One worker"], ["bulk", "Paste a list"]].map(([v, l]) => (
            <button key={v} onClick={() => setMode(v)}
                    className={`h-10 px-4 text-sm font-semibold ${mode === v ? "text-white" : "bg-white text-gray-600"}`}
                    style={mode === v ? { background: BRAND } : undefined}>{l}</button>
          ))}
        </div>
      </div>

      {mode === "single" ? (
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
          <input className={inputCls} placeholder="Worker name *" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input className={inputCls} placeholder="Mobile number *" value={form.mobile} onChange={(e) => setForm({ ...form, mobile: e.target.value })} />
          {match?.already_worker && <p className="text-xs font-semibold text-red-600 mt-1" data-testid="already-worker">Already a Worker</p>}
          {!match?.already_worker && match?.contact && <p className="text-xs text-emerald-700 mt-1" data-testid="contact-link-note">Existing contact: {match.contact.name} — will be linked, no duplicate contact is created.</p>}
          <input className={inputCls} placeholder="Ward no." value={form.ward_number} onChange={(e) => setForm({ ...form, ward_number: e.target.value })} />
          <input className={inputCls} placeholder="Area / Booth" value={form.area_booth} onChange={(e) => setForm({ ...form, area_booth: e.target.value })} />
          {/* Existing photo for this mobile, fetched automatically (§1) — shown, not
              re-uploaded. Appears only when a stored photo is found for the number. */}
          {photoHit && (
            <div className="sm:col-span-4 flex items-center gap-3 rounded-lg border border-blue-100 bg-blue-50/60 px-3 py-2">
              <img src={photoHit.photo_url} alt={photoHit.name || "Photo"} className="w-12 h-12 rounded-full object-cover border border-white shadow-sm shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-gray-900 truncate">{photoHit.name || "Existing contact"}</p>
                <p className="text-xs text-gray-500">Existing photo found for this mobile — used automatically.</p>
              </div>
            </div>
          )}
        </div>
      ) : (
        <>
          <textarea className={`${inputCls} w-full h-36 py-2 font-mono text-[13px]`} value={bulk} onChange={(e) => setBulk(e.target.value)}
                    placeholder={"One worker per line:\nरमेश साहू, 9876543210, 25, बूथ 12\nसुनीता वर्मा, 9876500011, 18"} />
          <p className="text-xs text-gray-500 mt-1">Name, Mobile, Ward, Area/Booth — comma or tab separated. Only the name is required; each line gets its own unique link.</p>
        </>
      )}

      <div className="flex justify-end gap-2 mt-3">
        <button onClick={onClose} className={`${btnCls} border border-gray-300 text-gray-700 bg-white`}>Cancel</button>
        <button onClick={save} disabled={saving || (mode === "single" && !!match?.already_worker)} className={`${btnCls} text-white`} style={{ background: BRAND }}>
          {saving ? <Loader2 className="animate-spin" size={16} /> : <Plus size={16} />}Create credentials
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- REGISTRATIONS
function PeopleTab({ filterQs, onError, canDelete = false, canConvert = false, period = "" }) {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [page, setPage] = useState(1);
  const [type, setType] = useState("");
  const [status, setStatus] = useState("active");
  const [source, setSource] = useState("");
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  // "Added By": a separate filter (the worker whose link collected the registration), matched by worker id - independent of the search bar.
  const [addedById, setAddedById] = useState("");
  const [addedByText, setAddedByText] = useState("");
  const [addedByOpts, setAddedByOpts] = useState([]);
  const [loading, setLoading] = useState(true);
  // Delete confirmation: the registration awaiting confirmation (null = closed),
  // the id whose delete is in flight (double-click guard), and a brief success note.
  const [confirmDel, setConfirmDel] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [okMsg, setOkMsg] = useState("");
  const [editing, setEditing] = useState(null); // the registration being edited (full form), or null

  useEffect(() => { const t = setTimeout(() => { setDebounced(search); setPage(1); }, 350); return () => clearTimeout(t); }, [search]);

  // Custom Date Range of THIS page: the registration submission date (reg_people.registered_at, IST). Applied, it is sent as
  // period=custom&from&to to the list, the count and every export — so they all hold exactly the same records.
  const [regRange, setRegRange] = useState(null);   // { from, to } once applied
  const qs = useCallback((extra = {}) => filterQs({ person_type: type, status, source, search: debounced, worker_id: addedById,
    ...(regRange ? { period: "custom", from: regRange.from, to: regRange.to } : {}), ...extra }), [filterQs, type, status, source, debounced, addedById, regRange]);

  useEffect(() => {
    fetch("/api/registration/workers/options", { cache: "no-store" }).then((r) => (r.ok ? r.json() : { workers: [] })).then((d) => setAddedByOpts(d.workers || [])).catch(() => {});
  }, []);
  const addedByLabel = (w) => `${w.name}${w.worker_code ? ` (${w.worker_code})` : w.mobile ? ` (${w.mobile})` : ""}`;
  function pickAddedBy(text) {
    setAddedByText(text);
    const m = addedByOpts.find((w) => addedByLabel(w) === text);
    setAddedById(m ? String(m.id) : "");   // only an exact option selects a creator; free text just searches the list
    setPage(1);
  }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/registration/people?${qs({ page, pageSize: 25 })}`, { cache: "no-store" });
      if (r.status === 400) { const d = await r.json().catch(() => ({})); onError(d.message || "Invalid date range."); setRows([]); setTotal(0); setPages(1); return; }
      if (!r.ok) throw new Error();
      const d = await r.json();
      setRows(d.people || []); setTotal(d.total || 0); setPages(d.pages || 1);
    } catch { onError("Could not load registrations."); }
    finally { setLoading(false); }
  }, [qs, page, onError]);

  useEffect(() => { load(); }, [load]);

  // Convert an eligible Worker to a Contact. The button is disabled while the
  // request runs (no double submit); the server re-checks everything and never
  // creates a second Contact for the same registration.
  const [converting, setConverting] = useState(null); // registration id in flight
  async function convertToContact(p) {
    if (converting) return;
    if (!confirm(`Convert ${p.name} (${p.mobile || "no mobile"}) to a Contact?\nThe registration is kept and linked to the new Contact.`)) return;
    setConverting(p.id);
    try {
      const r = await fetch(`/api/registration/people/${p.id}/convert`, { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setOkMsg(d.message || "Converted to Contact."); setTimeout(() => setOkMsg(""), 3500); }
      else onError(d.message || "Could not convert to Contact.");
      load(); // reflect the server's converted status either way
    } catch {
      onError("Could not convert to Contact — network error.");
    } finally {
      setConverting(null);
    }
  }

  // BULK Convert to Contact — the selected eligible Workers (Rank above 3) in one go. The server converts them one by one with
  // the SAME rules as the single button (eligibility, duplicates, already converted) and reports each result.
  const [convSel, setConvSel] = useState(() => new Set());
  const [bulkConverting, setBulkConverting] = useState(false);
  const eligibleRows = rows.filter((p) => p.convert_eligible && !p.converted_contact_id);
  useEffect(() => { setConvSel(new Set()); }, [rows]);
  async function bulkConvert() {
    const ids = [...convSel];
    if (!ids.length || bulkConverting) return;
    if (!confirm(`Convert ${ids.length} selected worker${ids.length === 1 ? "" : "s"} to Contacts?\nEach registration is kept and linked to its Contact.`)) return;
    setBulkConverting(true);
    try {
      const r = await fetch("/api/registration/people/convert", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) onError(d.message || "Could not convert the selected workers.");
      else {
        const failed = (d.results || []).filter((x) => !x.ok);
        setOkMsg(d.message || "Converted."); setTimeout(() => setOkMsg(""), 5000);
        if (failed.length) onError(`${failed.length} not converted: ${failed.slice(0, 5).map((x) => `${x.name || `#${x.id}`} — ${x.message}`).join("; ")}${failed.length > 5 ? " …" : ""}`);
      }
      setConvSel(new Set());
      load();
    } catch {
      onError("Could not convert the selected workers — network error.");
    } finally {
      setBulkConverting(false);
    }
  }

  async function setRowStatus(id, next) {
    try {
      const r = await fetch(`/api/registration/people/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: next }),
      });
      if (!r.ok) throw new Error();
      load();
    } catch { onError("Could not update this registration."); }
  }

  // Delete a registration — only after explicit confirmation, guarded by
  // deletingId so a double-click cannot fire two DELETEs. The backend enforces
  // permission (super-admin only); on failure the row stays and the real error
  // shows — never a false success.
  async function confirmRemove() {
    const p = confirmDel;
    if (!p || deletingId) return;
    setDeletingId(p.id);
    try {
      const r = await fetch(`/api/registration/people/${p.id}`, { method: "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { onError(d?.message || "Could not delete this registration."); setConfirmDel(null); return; }
      setConfirmDel(null);
      setOkMsg("Registration deleted.");
      setTimeout(() => setOkMsg(""), 2500);
      // If the last row on the page was removed, step back a page so the list
      // never shows an empty page; otherwise reload in place.
      if (rows.length === 1 && page > 1) setPage((n) => n - 1); else load();
    } catch {
      onError("Could not delete this registration."); setConfirmDel(null);
    } finally { setDeletingId(null); }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
          <input className={`${inputCls} pl-9 w-64`} placeholder="Search name or contact number" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="relative">
          <input list="added-by-options" className={`${inputCls} w-56`} placeholder="Added By (search worker)" aria-label="Added By" data-testid="added-by"
            value={addedByText} onChange={(e) => pickAddedBy(e.target.value)} />
          <datalist id="added-by-options">{addedByOpts.map((w) => <option key={w.id} value={addedByLabel(w)} />)}</datalist>
          {addedByText ? <button type="button" aria-label="Clear Added By" data-testid="added-by-clear" onClick={() => pickAddedBy("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700">×</button> : null}
        </div>
        <select className={inputCls} value={source} onChange={(e) => { setSource(e.target.value); setPage(1); }}>
          <option value="">All sources</option>
          <option value="worker">Through a user link</option>
          <option value="direct">Direct via /join</option>
        </select>
        <select className={inputCls} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="active">Counted</option>
          <option value="duplicate">Duplicates</option>
          <option value="rejected">Rejected</option>
        </select>
        {canConvert && convSel.size > 0 && (
          <button type="button" onClick={bulkConvert} disabled={bulkConverting} data-testid="bulk-convert-btn"
                  className={`${btnCls} text-white disabled:opacity-60`} style={{ background: BRAND }}>
            {bulkConverting ? <Loader2 size={16} className="animate-spin" /> : <UserCheck size={16} />}Bulk Convert to Contact ({convSel.size})
          </button>
        )}
        <span className="text-sm text-gray-500" data-testid="registrations-total">{total.toLocaleString("en-IN")} record{total === 1 ? "" : "s"}{regRange ? ` · ${rangeWords(regRange)}` : ""}</span>
        {okMsg ? <span className="text-sm font-semibold text-green-700 inline-flex items-center gap-1"><Check size={15} />{okMsg}</span> : null}
        <a href={`/api/registration/export?${qs({ report: "registrations", format: "xlsx" })}`} data-testid="registrations-xlsx" className={`${btnCls} ml-auto border border-gray-300 text-gray-700 bg-white`}>
          <FileSpreadsheet size={16} />Export Excel
        </a>
        <a href={`/api/registration/export?${qs({ report: "registrations" })}`} data-testid="registrations-csv" className={`${btnCls} border border-gray-300 text-gray-700 bg-white`}>
          <Download size={16} />Export CSV
        </a>
        {/* Same filters + same access scope as this list (enforced by the export API). */}
        <a href={`/api/registration/export?${qs({ report: "registrations", format: "pdf" })}`} data-testid="registrations-pdf"
           className={`${btnCls} border border-gray-300 text-gray-700 bg-white`}>
          <FileText size={16} />Export PDF
        </a>
      </div>

      <DateRangeFilter title="Custom Date Range" field="registration date" testId="registrations-range"
        applied={regRange} onApply={(r) => { setRegRange(r); setPage(1); onError(""); }} onClear={() => { setRegRange(null); setPage(1); onError(""); }}
        note={period ? "This range replaces the period selected above for this list and its exports." : "Only registrations submitted in this period are listed, counted and exported."} />

      <div className={`${cardCls} overflow-hidden`}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500 bg-gray-50">
                {/* Bulk Convert to Contact: select the eligible Workers (Rank above 3, counted, not converted yet). */}
                <th className="px-3 py-2 w-8">
                  {canConvert && eligibleRows.length > 0 && (
                    <input type="checkbox" aria-label="Select all eligible workers on this page" data-testid="convert-select-all" className="accent-[#164FA3]"
                      checked={eligibleRows.every((p) => convSel.has(p.id))}
                      onChange={(e) => setConvSel(e.target.checked ? new Set(eligibleRows.map((p) => p.id)) : new Set())} />
                  )}
                </th>
                {["Date & time", "Rating", "Photo", "Name", "Mobile", "Constituency", "Ward / Area", "Address", "Added by", "Status"].map((h) => (
                  <th key={h} className="px-3 py-2 font-semibold whitespace-nowrap">{h}</th>
                ))}
                <th className="px-3 py-2 font-semibold whitespace-nowrap text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={12} className="px-4 py-10 text-center"><Loader2 className="animate-spin inline" style={{ color: BRAND }} size={22} /></td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={12} className="px-4 py-10 text-center text-gray-500">No registrations for these filters yet.</td></tr>
              ) : rows.map((p) => (
                <tr key={p.id} className="border-t border-gray-100 hover:bg-gray-50/60 align-top">
                  <td className="px-3 py-2.5">
                    {canConvert && p.convert_eligible && !p.converted_contact_id ? (
                      <input type="checkbox" aria-label={`Select ${p.name}`} data-testid="convert-select" className="accent-[#164FA3]"
                        checked={convSel.has(p.id)}
                        onChange={(e) => setConvSel((prev) => { const n = new Set(prev); if (e.target.checked) n.add(p.id); else n.delete(p.id); return n; })} />
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap text-gray-600">
                    {new Date(p.registered_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                  </td>
                  <td className="px-3 py-2.5">
                    {p.worker_rating != null && p.worker_rating !== "" ? <RatingBadge value={p.worker_rating} /> : <span className="text-gray-400">—</span>}
                  </td>
                  {/* Photo — the record's OWN uploaded photo (reg_people.photo_url),
                      resolved by Avatar (served via /api/media for the signed-in admin).
                      Falls back to a clean initials placeholder only when the record has
                      no photo, so one record never shows another's picture. */}
                  <td className="px-3 py-2.5">
                    <Avatar name={p.name} src={p.photo_url} size={34} square className="bg-[#164FA3]/10 border border-gray-200" textClassName="text-[#164FA3] text-[11px]" />
                  </td>
                  <td className="px-3 py-2.5 font-semibold text-gray-900">
                    {p.name}
                    {/* Worker / Candidate — picked as the first field of the /join form. */}
                    {p.person_type === "worker" && (
                      <span data-testid="reg-kind" className={`block w-fit mt-1 text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded ${p.registration_kind === "candidate" ? "bg-amber-100 text-amber-800" : "bg-blue-50 text-[#164FA3]"}`}>
                        {p.registration_kind === "candidate" ? "Candidate" : "Worker"}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    {p.mobile || "—"}
                    <PhoneActions phone={p.mobile} name={p.name} size={14} className="mt-1 flex"
                                  onAction={async (action) => { await postContactAction(`/api/registration/people/${p.id}/contact-action`, { action }); load(); }} />
                    {/* Only that an action was STARTED — not that it was answered/delivered. */}
                    {contactActionText(p.last_contact_action, p.last_contact_at) && (
                      <span className="block mt-1 text-[11px] text-gray-400" data-testid="last-action">Last action: {contactActionText(p.last_contact_action, p.last_contact_at)} (initiated)</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap text-gray-600">{p.assembly_name || "—"}</td>
                  <td className="px-3 py-2.5 whitespace-nowrap text-gray-600">{[p.effective_ward && `Ward ${p.effective_ward}`, p.area_booth].filter(Boolean).join(" · ") || "—"}</td>
                  <td className="px-3 py-2.5 text-gray-600 max-w-[240px]"><span className="line-clamp-2">{p.address || "—"}</span></td>
                  {/* No worker means it came through the general /join link. */}
                  <td className="px-3 py-2.5">
                    {p.worker_name ? (
                      <>
                        <span className="font-semibold text-gray-900">{p.worker_name}</span>
                        <span className="block text-[11px] text-gray-400 font-mono">{p.worker_code}</span>
                      </>
                    ) : (
                      <span className="text-[11px] font-semibold px-2 py-1 rounded-md border bg-gray-100 text-gray-500 border-gray-200">Direct · /join</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <select className="text-[12px] border border-gray-300 rounded-md px-2 py-1 bg-white"
                            value={p.status} onChange={(e) => setRowStatus(p.id, e.target.value)}>
                      <option value="active">Counted</option>
                      <option value="duplicate">Duplicate</option>
                      <option value="rejected">Rejected</option>
                    </select>
                  </td>
                  {/* Edit (full record) + Delete — aligned to the right of the row.
                      Edit updates the SAME record (same id) and preserves the photo. */}
                  <td className="px-3 py-2.5 text-right whitespace-nowrap">
                    {p.converted_contact_id ? (
                      <span className="inline-flex items-center gap-1 mr-1 text-[11px] font-semibold px-2 py-1 rounded-md border bg-emerald-50 text-emerald-700 border-emerald-200"
                            title={`Converted${p.converted_at ? ` on ${new Date(p.converted_at).toLocaleString("en-IN")}` : ""} — Contact #${p.converted_contact_id}`} data-testid="converted-badge">
                        <UserCheck size={12} />{p.convert_mode === "auto" ? "Auto-converted" : "Converted"} · Contact #{p.converted_contact_id}
                      </span>
                    ) : p.convert_eligible && canConvert ? (
                      <button onClick={() => convertToContact(p)} disabled={!!converting} data-testid="convert-btn"
                              className="inline-flex items-center gap-1 mr-1 text-[11px] font-semibold px-2 py-1 rounded-md text-white disabled:opacity-60" style={{ background: BRAND }}>
                        {converting === p.id ? <Loader2 size={12} className="animate-spin" /> : <UserCheck size={12} />}Convert to Contact
                      </button>
                    ) : null}
                    <button onClick={() => setEditing(p)} title="Edit registration" aria-label={`Edit ${p.name}`}
                            className="p-1.5 rounded-md hover:bg-blue-50 text-[#164FA3]"><Pencil size={15} /></button>
                    {canDelete && <button onClick={() => setConfirmDel(p)} title="Delete registration" aria-label={`Delete ${p.name}`}
                            className="p-1.5 rounded-md hover:bg-red-50 text-red-500 ml-1"><Trash2 size={15} /></button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pager page={page} pages={pages} onPage={setPage} />
      </div>

      {confirmDel && (
        <ConfirmDeleteDialog
          title="Delete this registration?"
          message={<>Are you sure you want to delete the registration for <span className="font-semibold text-gray-900">{confirmDel.name}</span>? This action cannot be undone.</>}
          confirmLabel="Delete registration"
          deleting={deletingId === confirmDel.id}
          onCancel={() => { if (!deletingId) setConfirmDel(null); }}
          onConfirm={confirmRemove}
        />
      )}

      {editing && (
        <EditPersonDialog
          person={editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); setOkMsg("Registration updated."); setTimeout(() => setOkMsg(""), 2500); load(); }}
          onError={onError}
        />
      )}
    </div>
  );
}

// Full-field edit for one registration (reg_people). Mirrors EVERY field of the
// registration form — photo, name, mobile, type, Karyakarta rating, assembly,
// block (ward name), ward no., area/booth, address — plus the triage status, and
// applies the same rules (name required; a worker needs a block; the block must
// belong to the chosen assembly — re-validated server-side). It PATCHes the SAME
// record id: the photo is only sent when the user changed it, so an untouched
// photo is never dropped, and no new row is ever created.
function EditPersonDialog({ person, onClose, onSaved, onError }) {
  const [f, setF] = useState({
    name: person.name || "",
    mobile: person.mobile || "",
    person_type: person.person_type || "voter",
    worker_rating: person.worker_rating ?? "",
    address: person.address || "",
    assembly_id: person.assembly_id != null ? String(person.assembly_id) : "",
    block_id: person.block_id != null ? String(person.block_id) : "",
    ward_number: person.ward_number || "",
    area_booth: person.area_booth || "",
    status: person.status || "active",
    photo_url: person.photo_url || "",
  });
  const [photoChanged, setPhotoChanged] = useState(false);
  const [assemblies, setAssemblies] = useState([]);
  const [blocks, setBlocks] = useState(null); // null = loading / no assembly
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));

  // Assemblies from the location master (same source as the registration form).
  useEffect(() => {
    let alive = true;
    fetch("/api/locations?type=assembly", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { locations: [] }))
      .then((d) => { if (alive) setAssemblies((d.locations || []).filter((l) => l.type === "assembly")); })
      .catch(() => { if (alive) setAssemblies([]); });
    return () => { alive = false; };
  }, []);
  // Blocks mapped to the chosen assembly — the same endpoint the form's dependent
  // Block dropdown uses, so the options can never disagree with it.
  useEffect(() => {
    if (!f.assembly_id) return;
    let alive = true;
    fetch(`/api/public/registration/assemblies/${encodeURIComponent(f.assembly_id)}/blocks`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { blocks: [] }))
      .then((d) => { if (alive) setBlocks(d.blocks || []); })
      .catch(() => { if (alive) setBlocks([]); });
    return () => { alive = false; };
  }, [f.assembly_id]);
  const blockOptions = f.assembly_id ? (blocks || []) : [];

  // Photo: upload a new one via the app's upload store (same /uploads reference
  // the PATCH accepts). Only an actual change is sent on save.
  async function persistPhoto(blob) {
    if (!blob) return null;
    const fd = new FormData();
    fd.append("file", new File([blob], "photo.jpg", { type: "image/jpeg" }));
    const up = await fetch("/api/uploads", { method: "POST", body: fd });
    const d = await up.json().catch(() => ({}));
    if (!up.ok) throw new Error(d.message || "Image upload failed");
    return d.url;
  }

  async function save() {
    if (!String(f.name).trim()) { onError("Name is required."); return; }
    if (!f.assembly_id) { onError("Select the assembly."); return; }
    if (f.person_type === "worker" && !f.block_id) { onError("Select the Block (ward name) for a worker."); return; }
    if (f.person_type === "worker" && !(Number(f.worker_rating) >= 1 && Number(f.worker_rating) <= 10)) { onError("Please select the Worker Rating (1 to 10) — it is required."); return; }
    setSaving(true);
    try {
      const body = {
        name: f.name, mobile: f.mobile, person_type: f.person_type,
        worker_rating: f.person_type === "worker" ? (f.worker_rating === "" ? null : f.worker_rating) : null,
        address: f.address,
        assembly_id: f.assembly_id,
        block_id: f.person_type === "worker" ? f.block_id : (f.block_id || ""),
        ward_number: f.ward_number, area_booth: f.area_booth, status: f.status,
      };
      // Sent only when changed — the PATCH touches only the fields it receives, so
      // an untouched photo is preserved exactly as stored.
      if (photoChanged) body.photo_url = f.photo_url || "";
      const r = await fetch(`/api/registration/people/${person.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { onError(d?.message || "Could not update this registration."); return; }
      onSaved(d.person);
    } finally { setSaving(false); }
  }

  const inp = "w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[#164FA3] disabled:bg-gray-50 disabled:text-gray-400";
  const lbl = "block text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-1";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-auto" onClick={(e) => e.stopPropagation()}>
        <div className="p-5 border-b border-gray-100 flex items-center justify-between">
          <div>
            <h3 className="font-bold text-lg text-gray-900">Edit Registration</h3>
            <p className="text-xs text-gray-500">Record #{person.id} — every field of the registration form can be changed; the same record is updated.</p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-md hover:bg-gray-100 text-gray-500"><X size={18} /></button>
        </div>
        <div className="p-5 space-y-3">
          <div className="flex items-center gap-3">
            <ProfilePhoto
              name={f.name} src={f.photo_url} size={64} square editable
              persist={persistPhoto}
              onChange={(url) => { set("photo_url", url || ""); setPhotoChanged(true); }}
              className="bg-[#164FA3]/10 border border-gray-200" textClassName="text-[#164FA3]"
            />
            <span className="text-xs text-gray-400">{photoChanged ? "Photo will be updated on save." : "Photo is kept unless you change it."}</span>
          </div>
          <div><label className={lbl}>Name *</label><input className={inp} value={f.name} onChange={(e) => set("name", e.target.value)} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className={lbl}>Mobile</label><input className={inp} value={f.mobile} onChange={(e) => set("mobile", e.target.value)} inputMode="numeric" /></div>
            {/* Worker Registration only: the Type can only move an OLD voter record to Worker, never back. */}
            {person.person_type === "voter" ? (
              <div>
                <label className={lbl}>Type</label>
                <select className={inp} value={f.person_type} onChange={(e) => set("person_type", e.target.value)}>
                  <option value="voter">Voter (old record)</option>
                  <option value="worker">Worker</option>
                </select>
              </div>
            ) : <div />}
          </div>
          {f.person_type === "worker" && (
            <div><label className={lbl}>User Rating (1–10) *</label>
              <input type="number" min="1" max="10" className={inp} value={f.worker_rating} onChange={(e) => set("worker_rating", e.target.value)} /></div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div><label className={lbl}>Assembly *</label>
              <select className={inp} value={f.assembly_id} onChange={(e) => { setBlocks(null); setF((p) => ({ ...p, assembly_id: e.target.value, block_id: "" })); }}>
                <option value="">Select assembly…</option>
                {assemblies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                {f.assembly_id && !assemblies.some((a) => String(a.id) === String(f.assembly_id)) && (
                  <option value={f.assembly_id}>{person.assembly_name || `Assembly #${f.assembly_id}`}</option>
                )}
              </select>
            </div>
            <div><label className={lbl}>Block (Ward Name){f.person_type === "worker" ? " *" : ""}</label>
              <select className={inp} value={f.block_id} onChange={(e) => set("block_id", e.target.value)} disabled={!f.assembly_id}>
                <option value="">{!f.assembly_id ? "Pick assembly first" : blocks === null ? "Loading…" : blockOptions.length ? "Select block…" : "No blocks mapped"}</option>
                {blockOptions.map((b) => <option key={b.id} value={b.id}>{b.name_en || b.name_hi || b.name}</option>)}
                {f.block_id && !blockOptions.some((b) => String(b.id) === String(f.block_id)) && (
                  <option value={f.block_id}>{person.ward_name || `Block #${f.block_id}`}</option>
                )}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className={lbl}>Ward no.</label><input className={inp} value={f.ward_number} onChange={(e) => set("ward_number", e.target.value)} /></div>
            <div><label className={lbl}>Area / Booth</label><input className={inp} value={f.area_booth} onChange={(e) => set("area_booth", e.target.value)} /></div>
          </div>
          <div><label className={lbl}>Address</label><textarea rows={2} className={inp} value={f.address} onChange={(e) => set("address", e.target.value)} /></div>
          <div><label className={lbl}>Status</label>
            <select className={inp} value={f.status} onChange={(e) => set("status", e.target.value)}>
              <option value="active">Counted</option>
              <option value="duplicate">Duplicate</option>
              <option value="rejected">Rejected</option>
            </select>
          </div>
        </div>
        <div className="p-5 border-t border-gray-100 flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg border border-gray-300 text-gray-700 font-semibold hover:bg-gray-50">Cancel</button>
          <button onClick={save} disabled={saving} className="px-4 py-2 rounded-lg bg-[#164FA3] text-white font-semibold hover:bg-blue-800 disabled:opacity-50 inline-flex items-center gap-2">
            {saving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />} Save changes
          </button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------- DRIVES
const BLANK_DRIVE = { name: "", election_type: "assembly", constituency: "", ward_number: "", election_year: String(new Date().getFullYear()), status: "active" };

function DrivesTab({ campaigns, sms, reload, onError }) {
  const [form, setForm] = useState(BLANK_DRIVE);
  const [editId, setEditId] = useState(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!form.name.trim()) { onError("Enter the election name."); return; }
    setSaving(true);
    try {
      const r = await fetch(editId ? `/api/registration/campaigns/${editId}` : "/api/registration/campaigns", {
        method: editId ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { onError(d?.message || "Could not save this drive."); return; }
      setForm(BLANK_DRIVE); setEditId(null); reload();
    } catch { onError("Could not save this drive."); }
    finally { setSaving(false); }
  }

  // Opening a drive is the same action as switching the public link on, so both
  // controls route through here.
  async function setStatus(c, status) { return setStatusFields(c, { status }); }

  async function setStatusFields(c, patch) {
    try {
      const r = await fetch(`/api/registration/campaigns/${c.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { onError(d?.message || "Could not change this drive."); return; }
      reload();
    } catch { onError("Could not change this drive."); }
  }

  async function remove(c) {
    if (!window.confirm(`Delete "${c.name}"? Its worker links will be removed too.`)) return;
    try {
      const r = await fetch(`/api/registration/campaigns/${c.id}`, { method: "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { onError(d?.message || "Could not delete this drive."); return; }
      reload();
    } catch { onError("Could not delete this drive."); }
  }

  return (
    <div className="space-y-3">
      {/* Switching OTP on with no credit left would reject every registration in
          the state, so the balance is shown next to the switch rather than
          somewhere an admin has to go looking for it. */}
      {sms ? (
        <div className={`${cardCls} p-3 text-xs flex flex-wrap items-center gap-2`}>
          <span className="font-semibold text-gray-700">Mobile verification (SMS OTP):</span>
          {!sms.configured ? (
            <span className="text-gray-500">No SMS provider configured — the OTP switch stays off.</span>
          ) : (
            <>
              <span className={`px-2 py-1 rounded-md font-semibold ${
                sms.balance === null ? "bg-gray-100 text-gray-600"
                  : sms.balance <= 50 ? "bg-red-50 text-red-700" : "bg-green-50 text-green-700"}`}>
                {sms.balance === null ? "balance unknown" : `${sms.balance} SMS credits left`}
              </span>
              <span className="text-gray-500">
                Each verification spends one credit. Requiring OTP with an empty balance stops registrations.
              </span>
            </>
          )}
        </div>
      ) : null}

      <div className={`${cardCls} p-4`}>
        <h3 className="text-sm font-bold text-gray-900 mb-3">{editId ? "Edit election drive" : "New election drive"}</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
          <input className={inputCls} placeholder="Election name *" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <select className={inputCls} value={form.election_type} onChange={(e) => setForm({ ...form, election_type: e.target.value })}>
            <option value="assembly">Assembly</option>
            <option value="lok_sabha">Lok Sabha</option>
          </select>
          <input className={inputCls} placeholder="Assembly / Lok Sabha" value={form.constituency} onChange={(e) => setForm({ ...form, constituency: e.target.value })} />
          <input className={inputCls} placeholder="Ward number" value={form.ward_number} onChange={(e) => setForm({ ...form, ward_number: e.target.value })} />
          <input className={inputCls} placeholder="Election year" value={form.election_year} onChange={(e) => setForm({ ...form, election_year: e.target.value })} />
        </div>
        <div className="flex justify-end gap-2 mt-3">
          {editId ? <button onClick={() => { setForm(BLANK_DRIVE); setEditId(null); }} className={`${btnCls} border border-gray-300 text-gray-700 bg-white`}>Cancel</button> : null}
          <button onClick={save} disabled={saving} className={`${btnCls} text-white`} style={{ background: BRAND }}>
            {saving ? <Loader2 className="animate-spin" size={16} /> : <Plus size={16} />}{editId ? "Save changes" : "Create drive"}
          </button>
        </div>
      </div>

      <div className={`${cardCls} overflow-hidden`}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500 bg-gray-50">
                {["Election", "Constituency", "Ward", "Year", "Workers", "Registrations", "Public link", "OTP", ""].map((h) => (
                  <th key={h} className="px-3 py-2 font-semibold whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {campaigns.length === 0 ? (
                <tr><td colSpan={9} className="px-4 py-10 text-center text-gray-500">No election drives yet. Create one to switch the public link on.</td></tr>
              ) : campaigns.map((c) => (
                <tr key={c.id} className="border-t border-gray-100">
                  <td className="px-3 py-2.5">
                    <span className="font-semibold text-gray-900">{c.name}</span>
                    <span className="block text-[11px] text-gray-500">{c.election_type === "lok_sabha" ? "Lok Sabha" : "Assembly"}</span>
                  </td>
                  <td className="px-3 py-2.5 text-gray-600">{c.constituency || "—"}</td>
                  <td className="px-3 py-2.5 text-gray-600">{c.ward_number || "—"}</td>
                  <td className="px-3 py-2.5 text-gray-600">{c.election_year || "—"}</td>
                  <td className="px-3 py-2.5">{c.worker_count}</td>
                  <td className="px-3 py-2.5 font-semibold">{c.registration_count}</td>
                  {/* Opening a drive is what makes /join live; closing it switches
                      the same link off. One control, no second flag to desync. */}
                  <td className="px-3 py-2.5">
                    <button onClick={() => setStatus(c, c.status === "active" ? "closed" : "active")}
                            title={c.status === "active" ? "Close this drive — the public link switches off" : "Open this drive — the public link points here"}
                            className={`text-[11px] font-semibold px-2 py-1 rounded-md border inline-flex items-center gap-1.5 ${
                              c.status === "active" ? "bg-green-50 text-green-700 border-green-200" : "bg-gray-100 text-gray-500 border-gray-200"}`}>
                      <span className={`w-2 h-2 rounded-full ${c.status === "active" ? "bg-green-500" : "bg-gray-400"}`} />
                      {c.status === "active" ? "Live on /join" : "Off"}
                    </button>
                  </td>
                  {/* Mobile OTP was removed from the registration form — it is never asked. */}
                  <td className="px-3 py-2.5">
                    <span className="text-[11px] font-semibold px-2 py-1 rounded-md border inline-flex items-center gap-1.5 bg-gray-100 text-gray-500 border-gray-200" title="Mobile OTP is not used on the registration form">
                      <span className="w-2 h-2 rounded-full bg-gray-400" /> Not used
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-1">
                      <button onClick={() => { setEditId(c.id); setForm({ name: c.name, election_type: c.election_type, constituency: c.constituency || "", ward_number: c.ward_number || "", election_year: c.election_year || "", status: c.status }); }}
                              className="text-xs font-semibold px-2 py-1 rounded-md hover:bg-gray-100 text-gray-600">Edit</button>
                      <button onClick={() => remove(c)} className="p-1.5 rounded-md hover:bg-red-50 text-red-500"><Trash2 size={15} /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function Pager({ page, pages, onPage }) {
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-between px-4 py-3 border-t border-gray-100">
      <span className="text-xs text-gray-500">Page {page} of {pages}</span>
      <div className="flex gap-1">
        <button disabled={page <= 1} onClick={() => onPage(page - 1)} className="p-2 rounded-lg border border-gray-300 disabled:opacity-40"><ChevronLeft size={15} /></button>
        <button disabled={page >= pages} onClick={() => onPage(page + 1)} className="p-2 rounded-lg border border-gray-300 disabled:opacity-40"><ChevronRight size={15} /></button>
      </div>
    </div>
  );
}
