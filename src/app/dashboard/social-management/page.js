"use client";

import { useEffect, useState, useRef, useMemo, useDeferredValue } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { usePageGuard } from "@/components/usePageGuard";
import { usePageAccess } from "@/components/usePageAccess";
import { canAccessSocial } from "@/lib/permissions";
import {
  Share2, Loader2, Plus, X, Upload,
  Clock, ThumbsUp, Camera, ChevronRight, ChevronLeft, FileText, Pencil, Trash2,
  Bird, CheckCircle2, Calendar,
} from "lucide-react";
import SocialDashboardTab from "@/components/social/SocialDashboardTab";
import FollowersGrowth from "@/components/social/FollowersGrowth";
import ProfilePhoto from "@/components/ProfilePhoto";
import Avatar from "@/components/Avatar";
import FollowersMondayReminder from "@/components/social/FollowersMondayReminder";
import CommonPrintButton from "@/components/common/CommonPrintButton";
import CommonPDFExportButton from "@/components/common/CommonPDFExportButton";
import { captureCharts } from "@/lib/print/captureNode";

// The Social Media Master supports exactly these three networks (kept in sync
// with ALLOWED_PLATFORMS in the pages API and the social_pages.platform enum).
// Adding a further platform later is one more entry here (icon + brand color)
// plus one more allowed value server-side — no other redesign needed.
const PLATFORM = {
  facebook:  { label: "Facebook",  icon: ThumbsUp,      color: "#1877F2" },
  instagram: { label: "Instagram", icon: Camera,        color: "#E4405F" },
  twitter:   { label: "Twitter/X", icon: Bird,          color: "#000000" },
};
// A page has NOT completed today's post when its live today_posts count (from
// Log a Post, dated to today) is 0 → drives the RED "pending" state (PROMPT 9).
// Derived from the actual DB count, never a manually set flag; the moment a
// valid post is logged today the count becomes > 0 and the page returns to
// normal on the next refetch.
const noPostToday = (p) => !(Number(p?.today_posts) > 0);

const POST_TYPE = ["post", "reel", "story", "video", "poster"];
// Log a Post (BUG 2) exposes exactly these three post types.
const LOG_POST_TYPES = [["photo", "Photo"], ["video", "Video"], ["reel", "Reel"]];
// Content is unlimited long-form text — NO word/character maximum and no
// minimum beyond being non-empty (1 word through 10,000+ words are all valid).
const isValidUrl = (s) => { try { const u = new URL(String(s).trim()); return u.protocol === "http:" || u.protocol === "https:"; } catch { return false; } };
// Dashboard and Overview are merged into ONE unified section (PROMPT 6): the
// "Dashboard" tab renders the dashboard metrics followed by the overview
// panels. No separate Overview tab. The "Approvals" tab/module was removed
// entirely (BUG 18) — posts are live as soon as they're logged, no gate.
const TABS = [
  { k: "dashboard", l: "Dashboard" },
  { k: "pages", l: "Pages" },
  { k: "log", l: "Post Log" },
];

export default function Page() {
  const { data: session, status } = useSession();
  const router = useRouter();
  // Access = the role baseline (Oversight / Social Media) OR an explicit Page
  // Access grant for "social_management". usePageGuard mirrors the backend
  // exactly (managed user → must hold the grant; unmanaged → role check) and
  // WAITS for /api/my-pages to resolve before deciding, so a granted Caller
  // never gets a false Access-Denied flicker. This is the same key the sidebar,
  // the layout route-guard and the /api/social-management* routes authorize on.
  const { ready, allowed } = usePageGuard("social_management", canAccessSocial(session));
  useEffect(() => {
    if (status === "unauthenticated") router.push("/login");
    else if (ready && !allowed) router.push("/dashboard");
  }, [status, ready, allowed, router]);
  if (!ready || !allowed) {
    return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>;
  }
  return <Body />;
}

function fmt(n) {
  n = Number(n || 0);
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
  return String(n);
}

function Body() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState("dashboard");
  // Sub-tab visibility follows Page Access: a MANAGED user sees only the tabs
  // whose `social_<tab>` sub-page was assigned; an unmanaged/role user sees all.
  const { pages: myPages, restricted: pageRestricted } = usePageAccess();
  const SOCIAL_TAB_KEY = { dashboard: "social_dashboard", pages: "social_pages", log: "social_log" };
  const tabAllowed = (k) => !pageRestricted || (Array.isArray(myPages) && myPages.includes(SOCIAL_TAB_KEY[k]));
  const visibleTabs = TABS.filter((t) => tabAllowed(t.k));
  useEffect(() => {
    if (visibleTabs.length && !visibleTabs.some((t) => t.k === tab)) setTab(visibleTabs[0].k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageRestricted, myPages]);
  const [showAdd, setShowAdd] = useState(false);
  const [showCalendar, setShowCalendar] = useState(false);
  const [editing, setEditing] = useState(null);
  const [msg, setMsg] = useState("");
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(""), 3500); return () => clearTimeout(t); }, [msg]);

  useEffect(() => { load(); }, []);
  async function load() {
    setLoading(true);
    // no-store so an edit/delete always reloads the LATEST DB state, never a
    // cached copy of the Post Log.
    const r = await fetch("/api/social-management", { cache: "no-store" });
    if (r.ok) setData(await r.json());
    setLoading(false);
  }

  if (loading || !data) return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>;
  const o = data.overview || {};

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {msg && (
        <div className="fixed top-4 right-4 z-[80] flex items-center gap-2 bg-emerald-600 text-white text-sm font-medium px-4 py-2.5 rounded-lg shadow-lg">
          <CheckCircle2 size={16} /> {msg}
        </div>
      )}
      {/* Monday "update Followers" reminder — Social users/admins only (this
          page is already gated to them), once per Monday. */}
      <FollowersMondayReminder />
      <div className="flex justify-between items-end gap-4 flex-wrap">
        <div>
          <h1 className="text-4xl font-bold text-gray-900 tracking-tight">Social Media Command Center</h1>
          <p className="text-gray-500 mt-2 font-medium">Manual logging only — team posts on each platform, then logs it here. <span className="text-amber-600">Platform API integration not enabled.</span></p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <CommonPrintButton title="Social Media Command Center" />
          <CommonPDFExportButton
            filename="social-command-centre.pdf"
            getPayload={async () => {
              const images = await captureCharts("#social-dashboard-capture");
              const pages = data.pages || [];
              return {
                title: "Social Media Command Center",
                subtitle: `Total Posts ${o.total_posts || 0} · FB Followers ${o.fb_followers || 0} · IG Followers ${o.ig_followers || 0} · ${new Date().toLocaleString("en-GB")}`,
                orientation: "portrait",
                images,
                sections: [
                  {
                    title: "Summary",
                    columns: [{ header: "Metric", flex: 2 }, { header: "Value", flex: 1, align: "right" }],
                    rows: [
                      ["Total Posts", String(o.total_posts || 0)],
                      ["Today's Posts — Facebook", String(o.fb_today_posts || 0)],
                      ["Today's Posts — Instagram", String(o.ig_today_posts || 0)],
                      ["Facebook Total Followers", String(o.fb_followers || 0)],
                      ["Instagram Total Followers", String(o.ig_followers || 0)],
                    ],
                  },
                  {
                    title: "Registered Pages",
                    columns: [
                      { header: "Platform", flex: 1 },
                      { header: "Page / Handle", flex: 2 },
                      { header: "Followers", flex: 1, align: "right" },
                      { header: "Today's Posts", flex: 1, align: "right" },
                    ],
                    rows: pages.map((p) => [
                      PLATFORM[p.platform]?.label || p.platform || "—",
                      p.handle || "—",
                      String(p.followers ?? "—"),
                      String(p.today_posts ?? 0),
                    ]),
                  },
                ],
              };
            }}
          />
          <button onClick={() => setShowAdd(true)} className="inline-flex items-center gap-2 bg-[#164FA3] hover:bg-blue-800 text-white px-4 py-2 rounded-xl text-sm font-semibold shadow-md">
            <Plus size={16} /> Log a Post
          </button>
        </div>
      </div>

      {/* Calendar — top-left, above the platform (Instagram) cards. Opens the
          content calendar of logged posts (reuses the already-loaded posts and
          this page's existing access). */}
      <div className="flex">
        <button onClick={() => setShowCalendar(true)}
          className="inline-flex items-center gap-2 bg-white border border-gray-200 hover:border-[#164FA3] hover:text-[#164FA3] text-gray-700 px-4 py-2 rounded-xl text-sm font-semibold shadow-sm">
          <Calendar size={16} /> Calendar
        </button>
      </div>

      {/* Search cards — Total Posts (the COMPLETE DB count, not the current page)
          followed by the four live-DB platform cards: today's FB/IG post counts
          and FB/IG follower totals. */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Kpi label="Total Posts" value={fmt(o.total_posts || 0)} highlight />
        <Kpi label="Today's Total Post — Facebook" value={fmt(o.fb_today_posts || 0)} accent />
        <Kpi label="Today's Total Post — Instagram" value={fmt(o.ig_today_posts || 0)} accent />
        <Kpi label="Facebook Total Followers" value={fmt(o.fb_followers || 0)} />
        <Kpi label="Instagram Total Followers" value={fmt(o.ig_followers || 0)} />
      </div>

      <div className="flex gap-2 flex-wrap border-b border-gray-200">
        {visibleTabs.map((t) => (
          <button key={t.k} onClick={() => setTab(t.k)} className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px ${tab === t.k ? "border-[#164FA3] text-[#164FA3]" : "border-transparent text-gray-500 hover:text-gray-700"}`}>{t.l}</button>
        ))}
      </div>

      {/* Unified Dashboard / Overview (PROMPT 6) — dashboard metrics + overview
          panels in one section. "overview" is accepted as a fallback so any old
          deep-link lands on the same unified view instead of a blank tab. */}
      {(tab === "dashboard" || tab === "overview") && (
        <div id="social-dashboard-capture" className="space-y-6">
          <SocialDashboardTab />
          <OverviewTab data={data} />
        </div>
      )}
      {tab === "pages"     && <PagesTab data={data} onReload={load} />}
      {tab === "log"       && <LogTab data={data} onEdit={setEditing} onReload={load} />}

      {showCalendar && <SocialCalendarModal posts={data.recentPosts || []} onClose={() => setShowCalendar(false)} onEdit={(p) => { setShowCalendar(false); setEditing(p); }} />}
      {showAdd && <PostModal pages={data.pages} onClose={() => setShowAdd(false)} onSaved={() => { setShowAdd(false); setMsg("Post logged successfully."); load(); }} />}
      {editing && <PostModal editing={editing} pages={data.pages} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); setMsg("Post updated successfully."); load(); }} />}
    </div>
  );
}

// Content calendar for the Social Command dashboard — a month grid of the logged
// posts, built from the SAME post data + helpers the Log tab uses (postDateKey /
// fmtDateTime / postDests / PLATFORM), so there is no duplicate calendar system or
// data source. Days that have posts are marked with a count; selecting one lists
// that day's posts (with a shortcut to edit). Access is inherited from this page,
// which is already gated to Social users/admins.
function SocialCalendarModal({ posts, onClose, onEdit }) {
  const [cursor, setCursor] = useState(() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() }; });
  const [selected, setSelected] = useState("");

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const byDay = useMemo(() => {
    const map = {};
    for (const p of posts) {
      const k = postDateKey(p);
      if (!k) continue;
      (map[k] ||= []).push(p);
    }
    return map;
  }, [posts]);

  const pad = (n) => String(n).padStart(2, "0");
  const monthKey = (day) => `${cursor.y}-${pad(cursor.m + 1)}-${pad(day)}`;
  const first = new Date(cursor.y, cursor.m, 1);
  const startDow = first.getDay();
  const daysInMonth = new Date(cursor.y, cursor.m + 1, 0).getDate();
  const monthLabel = first.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  const cells = [];
  for (let i = 0; i < startDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  const move = (delta) => { setSelected(""); setCursor((c) => { const d = new Date(c.y, c.m + delta, 1); return { y: d.getFullYear(), m: d.getMonth() }; }); };
  const now = new Date();
  const todayKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const selectedPosts = selected ? (byDay[selected] || []) : [];

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/40" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b border-gray-100 sticky top-0 bg-white z-10">
          <h3 className="text-base font-bold text-gray-900 inline-flex items-center gap-2"><Calendar size={18} className="text-[#164FA3]" /> Content Calendar</h3>
          <button onClick={onClose} className="p-1.5 rounded-md hover:bg-gray-100 text-gray-500"><X size={18} /></button>
        </div>
        <div className="p-5">
          <div className="flex items-center justify-between mb-3">
            <button onClick={() => move(-1)} aria-label="Previous month" className="p-2 rounded-lg border border-gray-200 hover:bg-gray-50"><ChevronLeft size={16} /></button>
            <div className="font-bold text-gray-900">{monthLabel}</div>
            <button onClick={() => move(1)} aria-label="Next month" className="p-2 rounded-lg border border-gray-200 hover:bg-gray-50"><ChevronRight size={16} /></button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold text-gray-400 mb-1">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => <div key={d} className="py-1">{d}</div>)}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {cells.map((d, i) => {
              if (d == null) return <div key={`e${i}`} />;
              const key = monthKey(d);
              const count = (byDay[key] || []).length;
              const isSel = selected === key;
              const isToday = key === todayKey;
              return (
                <button key={key} onClick={() => setSelected(count ? key : "")}
                  className={`aspect-square rounded-lg border text-sm flex flex-col items-center justify-center gap-0.5 ${isSel ? "border-[#164FA3] bg-[#164FA3]/10" : isToday ? "border-[#164FA3]/40" : "border-gray-100"} ${count ? "hover:border-[#164FA3] cursor-pointer" : "text-gray-400 cursor-default"}`}>
                  <span className={`font-semibold ${isToday ? "text-[#164FA3]" : "text-gray-800"}`}>{d}</span>
                  {count ? <span className="text-[10px] font-bold text-white bg-[#164FA3] rounded-full px-1.5 leading-4">{count}</span> : null}
                </button>
              );
            })}
          </div>

          <div className="mt-4">
            {!selected ? (
              <p className="text-xs text-gray-400 text-center">Select a highlighted day to see its posts.</p>
            ) : selectedPosts.length === 0 ? (
              <p className="text-xs text-gray-400 text-center">No posts on this day.</p>
            ) : (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-gray-500">{selectedPosts.length} post{selectedPosts.length === 1 ? "" : "s"} on {selected.split("-").reverse().join("-")}</div>
                {selectedPosts.map((p) => (
                  <div key={p.id} className="border border-gray-100 rounded-xl p-3 flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap text-xs text-gray-500">
                        {postDests(p).map((d, j) => (
                          <span key={j} className="inline-flex items-center gap-1 font-medium text-gray-600">{PLATFORM[d.platform]?.label || d.platform}{d.page_name ? ` · ${d.page_name}` : ""}</span>
                        ))}
                        <span className="text-gray-400">{fmtDateTime(p.posted_at || p.created_at)}</span>
                      </div>
                      <div className="text-sm text-gray-800 mt-1 line-clamp-2">{p.content || <span className="text-gray-400">—</span>}</div>
                    </div>
                    {onEdit && <button onClick={() => onEdit(p)} title="Edit post" className="p-1.5 rounded-md text-gray-400 hover:text-[#164FA3] hover:bg-[#164FA3]/10 shrink-0"><Pencil size={14} /></button>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Kpi({ label, value, accent, highlight }) {
  return (
    <div className={`${accent ? "bg-[#164FA3] text-white" : highlight ? "bg-amber-50 border border-amber-200" : "bg-white border border-gray-100"} rounded-xl p-4 shadow-sm`}>
      <div className={`text-2xl font-bold ${accent ? "" : highlight ? "text-amber-700" : "text-gray-900"}`}>{value}</div>
      <div className={`text-xs font-medium mt-1 ${accent ? "text-blue-200" : highlight ? "text-amber-600" : "text-gray-500"}`}>{label}</div>
    </div>
  );
}

// ============================================================ OVERVIEW
// Unified Overview (PROMPT 7): exactly three platform columns — Instagram,
// Facebook, Twitter/X — each listing its registered Pages straight from the
// Social Media Pages Master (data.pages, i.e. social_pages). Counts (e.g. the
// "11" Instagram/Facebook pages) are derived live from the fetched rows, never
// hardcoded: add a page and it appears here, remove one and it's gone. Only the
// three supported platforms are shown; LinkedIn/WhatsApp/Telegram cannot appear
// because they aren't in PLATFORM and aren't allowed in social_pages.
const OVERVIEW_ORDER = ["instagram", "facebook", "twitter"];

function OverviewTab({ data }) {
  const columns = OVERVIEW_ORDER.filter((k) => PLATFORM[k]).map((key) => {
    const pages = data.pages.filter((p) => p.platform === key);
    const followers = pages.reduce((s, p) => s + (Number(p.followers) || 0), 0);
    return { key, meta: PLATFORM[key], pages, followers };
  });

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
      {columns.map(({ key, meta, pages, followers }) => {
        const Icon = meta.icon;
        return (
          <div key={key} className="bg-white rounded-2xl shadow-sm border border-gray-100 flex flex-col">
            {/* Column header — platform + live page count + total followers */}
            <div className="flex items-center gap-2.5 p-4 border-b border-gray-100">
              <span className="w-9 h-9 rounded-lg flex items-center justify-center text-white shrink-0" style={{ background: meta.color }}><Icon size={18} /></span>
              <div className="flex-1 min-w-0">
                <div className="font-bold text-gray-900">{meta.label}</div>
                <div className="text-xs text-gray-400">{pages.length} page{pages.length === 1 ? "" : "s"} · {fmt(followers)} followers</div>
              </div>
            </div>
            {/* Registered pages for this platform */}
            <div className="p-3 space-y-2 max-h-[560px] overflow-auto">
              {pages.length === 0 ? (
                <div className="text-xs text-gray-400 border border-dashed border-gray-200 rounded-xl p-4 text-center">No {meta.label} pages yet.</div>
              ) : pages.map((p) => (
                <div key={p.id} className="flex items-center gap-2.5 rounded-xl border border-gray-100 px-3 py-2 hover:bg-gray-50">
                  {p.photo_url ? (
                    <Avatar name={p.handle} src={p.photo_url} size={34} square className="border border-gray-200 shrink-0" />
                  ) : (
                    <span className="w-[34px] h-[34px] rounded-lg flex items-center justify-center text-white shrink-0" style={{ background: meta.color }}><Icon size={15} /></span>
                  )}
                  <div className="flex-1 min-w-0">
                    {/* Page-wise daily post status (done / not done, today's count) was
                        removed from the dashboard — this list shows the page + followers. */}
                    <div className="font-semibold text-sm truncate text-gray-900">{p.handle}</div>
                    <div className="text-xs truncate text-gray-400">{p.area_name || "All Zones"}</div>
                  </div>
                  <div className="flex items-stretch gap-3 shrink-0 text-right">
                    <div>
                      <div className="text-sm font-bold text-gray-900">{fmt(p.followers)}</div>
                      <div className="text-[10px] text-gray-400 uppercase tracking-wide">Followers</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ============================================================ PAGES
// Social Media Master (BUG 1). Pages are grouped by platform (Facebook /
// Instagram / Twitter-X) with an Add Page action. Page names are stored in the
// social_pages table (handle) — the single source of truth every page-name
// dropdown across the module reads from; nothing is hardcoded.
function PagesTab({ data, onReload }) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const pages = data.pages || [];
  // Order the platform groups by the master PLATFORM map so all three always
  // show (even with zero pages), and each supports any number of pages (≥20).
  const groups = Object.keys(PLATFORM).map((key) => ({
    key,
    meta: PLATFORM[key],
    items: pages.filter((p) => p.platform === key),
  }));

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h3 className="font-bold text-gray-900">Social Media Master · Pages</h3>
          <p className="text-sm text-gray-500">Add and manage pages per platform. Page names are saved in the database and used everywhere a page is selected.</p>
        </div>
        <button onClick={() => setAdding(true)} className="inline-flex items-center gap-1.5 bg-[#164FA3] hover:bg-blue-800 text-white px-3.5 py-2 rounded-lg text-sm font-semibold"><Plus size={15} /> Add Page</button>
      </div>

      <FollowersGrowth />

      {groups.map(({ key, meta, items }) => {
        const Icon = meta.icon;
        return (
          <div key={key}>
            <div className="flex items-center gap-2 mb-2">
              <span className="w-6 h-6 rounded-md flex items-center justify-center text-white" style={{ background: meta.color }}><Icon size={13} /></span>
              <h4 className="font-semibold text-gray-800 text-sm">{meta.label}</h4>
              <span className="text-xs text-gray-400">({items.length})</span>
            </div>
            {items.length === 0 ? (
              <div className="text-xs text-gray-400 border border-dashed border-gray-200 rounded-xl p-4">No {meta.label} pages yet — click “Add Page”.</div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {items.map((p) => (
                  <div key={p.id} className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 group">
                    <div className="flex items-center gap-2 mb-3">
                      {/* DP thumbnail when the page has one, else the platform badge. */}
                      {p.photo_url ? (
                        <div className="relative shrink-0">
                          <Avatar name={p.handle} src={p.photo_url} size={36} square className="border border-gray-200" />
                          <span className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full flex items-center justify-center text-white ring-2 ring-white" style={{ background: meta.color }}><Icon size={9} /></span>
                        </div>
                      ) : (
                        <div className="w-9 h-9 rounded-lg flex items-center justify-center text-white shrink-0" style={{ background: meta.color }}><Icon size={16} /></div>
                      )}
                      <div className="flex-1 min-w-0">
                        <div className={`font-bold text-sm truncate flex items-center gap-1.5 ${noPostToday(p) ? "text-red-600" : "text-gray-900"}`}>
                          {noPostToday(p) && <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" title="Today's post not completed" />}
                          <span className="truncate">{p.handle}</span>
                        </div>
                        <div className={`text-xs truncate ${noPostToday(p) ? "text-red-500 font-medium" : "text-gray-500"}`}>
                          {noPostToday(p) ? "Today's post not completed" : (p.area_name || "All Zones")}
                        </div>
                      </div>
                      <button onClick={() => setEditing(p)} title="Edit page / followers" className="p-1.5 text-gray-300 hover:text-[#164FA3] hover:bg-blue-50 rounded-lg opacity-0 group-hover:opacity-100"><Pencil size={13} /></button>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div><div className="text-gray-400">Total Followers</div><div className="font-bold text-gray-900">{fmt(p.followers)}</div></div>
                      <div><div className="text-gray-400">Today's Posts</div><div className="font-bold text-gray-900">{p.today_posts ?? 0}</div></div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {adding && <PageModal onClose={() => setAdding(false)} onSaved={() => { setAdding(false); onReload?.(); }} />}
      {editing && <PageModal editing={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onReload?.(); }} />}
    </div>
  );
}

// Add / Edit a page in the Social Media Master: platform + page name + optional
// area (Zone → District; none = all zones) + Followers (the admin follower-update mechanism, BUG 4). Add → POST, Edit →
// PUT /api/social-management/pages/[id]. Duplicate names per platform are
// rejected server-side.
function PageModal({ onClose, onSaved, editing }) {
  const isEdit = !!editing?.id;
  const [platform, setPlatform] = useState(editing?.platform || "facebook");
  const [handle, setHandle] = useState(editing?.handle || "");
  const [followers, setFollowers] = useState(editing?.followers != null ? String(editing.followers) : "0");
  // DP (page photo). ProfilePhoto uploads the bytes to the durable store
  // (/api/uploads) as soon as the user picks/crops one and hands back a
  // permanent URL; Remove sets it back to null. The chosen value is persisted
  // to social_pages.photo_url when the page is saved below.
  const [photoUrl, setPhotoUrl] = useState(editing?.photo_url || null);
  // Optional area from Master Data: Zone, then a District of that Zone. Changing the Zone resets the District.
  const [zoneId, setZoneId] = useState(editing?.zone_id ? String(editing.zone_id) : "");
  const [districtId, setDistrictId] = useState(editing?.district_id ? String(editing.district_id) : "");
  const [zones, setZones] = useState([]);
  const [districts, setDistricts] = useState([]);
  useEffect(() => {
    fetch("/api/locations?type=zone", { cache: "no-store" }).then((r) => (r.ok ? r.json() : { locations: [] })).then((d) => setZones(d.locations || [])).catch(() => {});
  }, []);
  useEffect(() => {
    if (!zoneId) return undefined;
    let alive = true;
    fetch(`/api/locations?type=district&zone_id=${zoneId}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : { locations: [] })).then((d) => { if (alive) setDistricts(d.locations || []); }).catch(() => {});
    return () => { alive = false; };
  }, [zoneId]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  async function save() {
    if (saving) return;
    const name = handle.replace(/\s+/g, " ").trim();
    if (!name) { setErr("Page name is required."); return; }
    const fol = Math.max(0, Math.floor(Number(followers) || 0));
    setSaving(true); setErr("");
    try {
      const url = isEdit ? `/api/social-management/pages/${editing.id}` : "/api/social-management/pages";
      const method = isEdit ? "PUT" : "POST";
      const r = await fetch(url, {
        method, headers: { "Content-Type": "application/json" },
        // Always send photo_url so a changed DP is saved, a removed DP (null)
        // clears only that column, and an untouched DP is preserved on edit.
        body: JSON.stringify({ platform, handle: name, followers: fol, photo_url: photoUrl ?? null, zone_id: zoneId || null, district_id: districtId || null }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(b.message || "Could not save the page.");
      onSaved();
    } catch (e) { setErr(e.message); setSaving(false); }
  }
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-[70] p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-gray-900">{isEdit ? "Edit Page" : "Add Page"}</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={18} /></button>
        </div>
        {/* Page DP — upload / change / remove. The current DP is shown when
            editing; the "+" menu offers Upload / Take Photo / View / Remove. */}
        <div className="flex flex-col items-center gap-1.5">
          <ProfilePhoto
            name={handle || "Page"}
            src={photoUrl}
            size={84}
            square
            onChange={(u) => setPhotoUrl(u || null)}
          />
          <span className="text-[11px] text-gray-400">{photoUrl ? "Page DP — use “+” to change or remove" : "Add a page DP (optional)"}</span>
        </div>
        <div>
          <label className="block text-xs font-semibold text-gray-500 mb-1">Platform *</label>
          <select value={platform} onChange={(e) => setPlatform(e.target.value)} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white outline-none focus:ring-2 focus:ring-[#164FA3]/30">
            {Object.keys(PLATFORM).map((k) => <option key={k} value={k}>{PLATFORM[k].label}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-xs font-semibold text-gray-500 mb-1">Page Name *</label>
          <input autoFocus value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="e.g. AAP Raipur Official" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white outline-none focus:ring-2 focus:ring-[#164FA3]/30" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-gray-500 mb-1">Zone</label>
            <select value={zoneId} onChange={(e) => { setZoneId(e.target.value); setDistrictId(""); setDistricts([]); }} data-testid="page-zone" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white outline-none focus:ring-2 focus:ring-[#164FA3]/30">
              <option value="">All Zones</option>
              {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-500 mb-1">District</label>
            <select value={districtId} onChange={(e) => setDistrictId(e.target.value)} disabled={!zoneId} data-testid="page-district" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white outline-none focus:ring-2 focus:ring-[#164FA3]/30 disabled:bg-gray-50">
              <option value="">{zoneId ? "All Districts" : "Select a Zone first"}</option>
              {districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
        </div>
        <div>
          <label className="block text-xs font-semibold text-gray-500 mb-1">Followers</label>
          <input type="number" min="0" value={followers} onChange={(e) => setFollowers(e.target.value)} placeholder="0" className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white outline-none focus:ring-2 focus:ring-[#164FA3]/30" />
          <p className="text-[11px] text-gray-400 mt-1">Used by the dashboard follower totals (summed per platform).</p>
        </div>
        {err && <div className="text-sm text-red-600">{err}</div>}
        <div className="flex justify-end gap-2 pt-1">
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm font-semibold text-gray-600 hover:bg-gray-100">Cancel</button>
          <button onClick={save} disabled={saving} className="inline-flex items-center gap-1.5 bg-[#164FA3] hover:bg-blue-800 text-white px-4 py-2 rounded-lg text-sm font-semibold disabled:opacity-60">
            {saving && <Loader2 size={15} className="animate-spin" />} Save
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================ LOG
// A Social Media Post's Date & Time is a manually entered WALL-CLOCK value. The
// API returns it as a naive "YYYY-MM-DDTHH:mm" string (the value as stored, with
// no timezone), and everything below reads those digits AS WRITTEN — never
// through a JS Date or Intl timezone — so the time shown, filtered and edited is
// exactly the time the user typed, on every browser and server (no UTC/DST shift,
// no AM/PM).
function dtParts(v) {
  return String(v || "").match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
}
// The post's calendar day (YYYY-MM-DD) for the date filter — read straight from
// the stored wall-clock so a selected date always matches the row's shown date.
function postDateKey(p) {
  const m = dtParts(p.posted_at || p.created_at);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
}
// Display: "DD-MM-YYYY HH:mm" — 24-hour, no AM/PM, exactly as stored.
function fmtDateTime(v) {
  const m = dtParts(v);
  return m ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]}` : "—";
}
// The datetime-local value ("YYYY-MM-DDTHH:mm") from a stored wall-clock — for
// the Edit form, so it shows exactly the saved time with no timezone conversion.
function toLocalInput(v) {
  const m = dtParts(v);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}` : "";
}
// "Now" in the app timezone (Asia/Kolkata) as a naive "YYYY-MM-DDTHH:mm" — the
// default for a NEW post's Date & Time, i.e. the real local time, never a
// UTC/browser-shifted one.
const IST_NOW_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
function naiveNowLocal() {
  const p = Object.fromEntries(IST_NOW_FMT.formatToParts(new Date()).map((x) => [x.type, x.value]));
  const hh = p.hour === "24" ? "00" : p.hour; // en-CA can emit 24 at midnight
  return `${p.year}-${p.month}-${p.day}T${hh}:${p.minute}`;
}

// A post's destinations, with a legacy fallback for any pre-destinations row.
function postDests(p) {
  if (p.destinations && p.destinations.length) return p.destinations;
  if (p.page_id) return [{ platform: p.platform, page_name: p.handle, post_link: p.external_url, page_id: p.page_id }];
  return [];
}

const LOG_PAGE_SIZE = 50;
function LogTab({ data, onEdit, onReload }) {
  const posts = data.recentPosts || [];
  const [date, setDate] = useState("");     // "" = all dates
  const [q, setQ] = useState("");
  const [platform, setPlatform] = useState("");
  const [pageId, setPageId] = useState(""); // §13 page filter
  const [deletingId, setDeletingId] = useState(null);

  // Delete one post (with confirmation). On success reload the page data so the
  // list, the Total Posts card and the other counts all refresh together.
  async function del(p) {
    if (!confirm(`Delete this post?\n\n${(p.caption || "(no content)").slice(0, 120)}\n\nThis permanently removes the post and its destinations and cannot be undone.`)) return;
    setDeletingId(p.id);
    try {
      const r = await fetch(`/api/social-management/posts/${p.id}`, { method: "DELETE" });
      if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.message || "Delete failed."); return; }
      await onReload?.();
    } catch { alert("Delete failed — network error."); }
    finally { setDeletingId(null); }
  }
  // Comma-joined page names for a post (the actual pages it was posted to), from
  // its real destinations — never hardcoded. Falls back to the post's own page.
  const pageNames = (p) => {
    const names = [...new Set(postDests(p).map((d) => d.page_name).filter(Boolean))];
    if (names.length) return names.join(", ");
    return p.handle || "—";
  };

  // The search text is applied DEFERRED, so typing stays responsive however long the log is.
  const deferredQ = useDeferredValue(q);
  const needle = deferredQ.trim().toLowerCase();
  // Each post's destinations, date key and search text are worked out ONCE per load (not on every keystroke / render).
  const indexed = useMemo(() => posts.map((p) => {
    const dests = postDests(p);
    return { p, dests, day: postDateKey(p), hay: `${p.caption || ""} ${dests.map((d) => d.page_name || "").join(" ")}`.toLowerCase() };
  }), [posts]);
  // Filtering runs over the real records + their destinations (a post matches a
  // platform/page filter if ANY of its destinations does).
  const shown = useMemo(() => indexed.filter(({ dests, day, hay }) => {
    if (date && day !== date) return false;
    if (platform && !dests.some((d) => d.platform === platform)) return false;
    if (pageId && !dests.some((d) => String(d.page_id) === String(pageId))) return false;
    if (needle && !hay.includes(needle)) return false;
    return true;
  }).map((x) => x.p), [indexed, date, platform, pageId, needle]);
  // The table shows LOG_PAGE_SIZE posts at a time (Print / PDF still cover every filtered post). Drawing the whole log
  // at once — 1,500 rows and hundreds of full-size screenshots — froze the browser ("This page isn't responding").
  // Any filter change goes back to page 1 (the page number is remembered per filter combination).
  const filterKey = `${date}|${platform}|${pageId}|${needle}`;
  const [pageState, setPageState] = useState({ key: filterKey, no: 1 });
  if (pageState.key !== filterKey) setPageState({ key: filterKey, no: 1 });   // filters changed → page 1 (adjust-on-change)
  const pageNo = pageState.key === filterKey ? pageState.no : 1;
  const setPageNo = (no) => setPageState({ key: filterKey, no });
  const pageCount = Math.max(1, Math.ceil(shown.length / LOG_PAGE_SIZE));
  const curPage = Math.min(pageNo, pageCount);
  const [printAll, setPrintAll] = useState(false);   // Print shows every filtered post, only while printing
  const pageRows = printAll ? shown : shown.slice((curPage - 1) * LOG_PAGE_SIZE, curPage * LOG_PAGE_SIZE);
  // Pages to offer in the page filter (only ones that appear as destinations).
  const filterPages = (data.pages || []).filter((pg) => !platform || pg.platform === platform);

  return (
    <div className="space-y-3">
      {/* Filter bar — date (over the real DB Date & Time) + platform + page + text. */}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm px-4 py-3 flex flex-wrap items-center gap-3">
        <span className="text-xs font-semibold uppercase tracking-wide text-gray-400 inline-flex items-center gap-1"><Clock size={13} /> Date</span>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]/30" />
        <select value={platform} onChange={(e) => { setPlatform(e.target.value); setPageId(""); }} className="border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]/30">
          <option value="">All platforms</option>
          {Object.keys(PLATFORM).map((k) => <option key={k} value={k}>{PLATFORM[k].label}</option>)}
        </select>
        <select value={pageId} onChange={(e) => setPageId(e.target.value)} className="border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]/30">
          <option value="">All pages</option>
          {filterPages.map((pg) => <option key={pg.id} value={pg.id}>{PLATFORM[pg.platform]?.label} · {pg.handle}</option>)}
        </select>
        <div className="relative flex-1 min-w-[160px]">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search content / page…" className="w-full border border-gray-200 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]/30" />
        </div>
        <span className="text-xs text-gray-500">{shown.length} post{shown.length === 1 ? "" : "s"}</span>
        {(date || platform || pageId || needle) && (
          <button onClick={() => { setDate(""); setPlatform(""); setPageId(""); setQ(""); }} className="text-xs text-gray-500 hover:text-red-600 inline-flex items-center gap-1"><X size={13} /> Clear</button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <CommonPrintButton title="Social Media Post Log"
            beforePrint={() => new Promise((r) => { setPrintAll(true); setTimeout(r, 300); })}
            afterPrint={() => setPrintAll(false)} />
          <CommonPDFExportButton
            filename="social-media-post-log.pdf"
            getPayload={() => ({
              title: "Social Media Post Log",
              subtitle: `${shown.length} post${shown.length === 1 ? "" : "s"}${platform ? ` · ${PLATFORM[platform]?.label || platform}` : ""}${date ? ` · ${date}` : ""}${needle ? ` · "${q.trim()}"` : ""}`,
              orientation: "landscape",
              table: {
                columns: [
                  { header: "Date & Time", flex: 1.3 },
                  { header: "Content", flex: 3 },
                  { header: "Page Name", flex: 1.6 },
                  { header: "Destinations", flex: 2.4 },
                  { header: "Format", flex: 0.9 },
                  { header: "Access", flex: 0.9 },
                  { header: "Status", flex: 1 },
                ],
                rows: shown.map((p) => {
                  const dests = postDests(p);
                  const destText = dests.length
                    ? dests.map((d) => `${d.page_name || `#${d.page_id}`}${d.post_link ? ` (${d.post_link})` : ""}`).join("; ")
                    : "—";
                  const fmtLabel = LOG_POST_TYPES.find(([k]) => k === p.post_type)?.[1]
                    || (p.post_type ? p.post_type[0].toUpperCase() + p.post_type.slice(1) : "—");
                  return [
                    fmtDateTime(p.posted_at || p.created_at),
                    p.caption || "(no content)",
                    pageNames(p),
                    destText,
                    fmtLabel,
                    p.media_url ? "Screenshot" : "—",
                    p.publish_status === "scheduled" ? "Scheduled" : "Published",
                  ];
                }),
              },
            })}
          />
        </div>
      </div>

      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
        <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[900px]">
          <thead className="bg-gray-50 text-left">
            <tr>
              <th className="px-4 py-3 font-semibold text-gray-600 whitespace-nowrap">Date &amp; Time</th>
              <th className="px-4 py-3 font-semibold text-gray-600">Content</th>
              <th className="px-4 py-3 font-semibold text-gray-600">Page Name</th>
              <th className="px-4 py-3 font-semibold text-gray-600">Destinations (Page → Link)</th>
              <th className="px-4 py-3 font-semibold text-gray-600">Post Access</th>
              <th className="px-4 py-3 font-semibold text-gray-600">Format</th>
              <th className="px-4 py-3 font-semibold text-gray-600">Status</th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <tr><td colSpan={8} className="px-4 py-10 text-center text-gray-400 text-sm">{posts.length === 0 ? "No posts yet — use “Log a Post”." : "No posts match the selected filters."}</td></tr>
            ) : pageRows.map((p) => {
              const scheduled = p.publish_status === "scheduled";
              const dests = postDests(p);
              return (
                <tr key={p.id} className="border-t border-gray-100 hover:bg-gray-50 align-top">
                  <td className="px-4 py-3 text-gray-600 text-xs whitespace-nowrap">{fmtDateTime(p.posted_at || p.created_at)}</td>
                  <td className="px-4 py-3 text-gray-700 max-w-[20rem]">
                    <div className="text-xs text-gray-600 whitespace-pre-wrap break-words max-h-40 overflow-y-auto">{p.caption || <span className="text-gray-300">(no content)</span>}</div>
                  </td>
                  {/* Page Name — the actual social page(s) this post went to (live
                      from its destinations), never hardcoded. */}
                  <td className="px-4 py-3 text-gray-700 text-xs min-w-[9rem] max-w-[12rem]"><div className="whitespace-normal break-words font-medium">{pageNames(p)}</div></td>
                  {/* All destinations for this post — every platform/page + its own link (§12) */}
                  <td className="px-4 py-3 min-w-[16rem]">
                    {dests.length === 0 ? <span className="text-gray-300 text-xs">—</span> : (
                      <div className="space-y-1">
                        {dests.map((d) => {
                          const meta = PLATFORM[d.platform] || {};
                          const Icon = meta.icon || Share2;
                          return (
                            <div key={`${p.id}-${d.page_id}`} className="flex items-center gap-1.5 text-xs">
                              <Icon size={12} style={{ color: meta.color }} className="shrink-0" />
                              <span className="text-gray-700 truncate max-w-[9rem]">{d.page_name || `#${d.page_id}`}</span>
                              {d.post_link
                                ? <a href={d.post_link} target="_blank" rel="noreferrer" className="text-[#164FA3] hover:underline inline-flex items-center gap-0.5 shrink-0"><ChevronRight size={11} /> Link</a>
                                : <span className="text-gray-300 shrink-0">no link</span>}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {p.media_url ? (
                      <a href={p.media_url} target="_blank" rel="noreferrer" title="Open screenshot"><img src={p.media_url} alt="" width={40} height={40} loading="lazy" decoding="async" className="w-10 h-10 rounded object-cover border border-gray-200" /></a>
                    ) : <span className="text-gray-300 text-xs">—</span>}
                  </td>
                  {/* Format — always the plain text label ("Photo" / "Video" /
                      "Reel"), never an icon. */}
                  <td className="px-4 py-3"><span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{LOG_POST_TYPES.find(([k]) => k === p.post_type)?.[1] || (p.post_type ? p.post_type[0].toUpperCase() + p.post_type.slice(1) : "—")}</span></td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <span className={`text-[11px] font-bold uppercase px-2 py-0.5 rounded-full ${scheduled ? "bg-amber-100 text-amber-700" : "bg-emerald-100 text-emerald-700"}`}>{scheduled ? "Scheduled" : "Published"}</span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1 whitespace-nowrap">
                      <button onClick={() => onEdit(p)} title="Edit / view post" className="p-1.5 text-gray-400 hover:text-[#164FA3] hover:bg-blue-50 rounded-lg"><Pencil size={13} /></button>
                      <button onClick={() => del(p)} disabled={deletingId === p.id} title="Delete post" className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg disabled:opacity-50">{deletingId === p.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}</button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
        {shown.length > LOG_PAGE_SIZE && !printAll && (
          <div className="no-print flex items-center justify-between gap-3 flex-wrap border-t border-gray-100 px-4 py-2.5 text-xs text-gray-600" data-testid="log-pager">
            <span data-testid="log-range">Showing {((curPage - 1) * LOG_PAGE_SIZE + 1).toLocaleString("en-IN")}–{Math.min(curPage * LOG_PAGE_SIZE, shown.length).toLocaleString("en-IN")} of {shown.length.toLocaleString("en-IN")} posts</span>
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => setPageNo(1)} disabled={curPage === 1} className="px-2 py-1 rounded-lg border border-gray-200 hover:bg-gray-50 disabled:opacity-40">« First</button>
              <button type="button" onClick={() => setPageNo(curPage - 1)} disabled={curPage === 1} data-testid="log-prev" className="px-2.5 py-1 rounded-lg border border-gray-200 hover:bg-gray-50 disabled:opacity-40">‹ Prev</button>
              <span className="px-2 font-semibold text-gray-800" data-testid="log-page">Page {curPage} of {pageCount}</span>
              <button type="button" onClick={() => setPageNo(curPage + 1)} disabled={curPage === pageCount} data-testid="log-next" className="px-2.5 py-1 rounded-lg border border-gray-200 hover:bg-gray-50 disabled:opacity-40">Next ›</button>
              <button type="button" onClick={() => setPageNo(pageCount)} disabled={curPage === pageCount} className="px-2 py-1 rounded-lg border border-gray-200 hover:bg-gray-50 disabled:opacity-40">Last »</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================ PER-LS

// ============================================================ LOG A POST MODAL
// Platform → Page (filtered) → Content (primary field, unlimited long-form text,
// no word/char limit) → Date/Time → Screenshot (durable upload) → Post Type →
// Link (URL-validated) → Status (Publish/Schedule). The complete record is saved
// to social_posts (caption is LONGTEXT, never truncated); the screenshot goes
// through /api/uploads (durable DB-backed store) so it survives refresh/redeploy.
// Guarded against duplicate submits.
const INP = "w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]";
const LBL = "block text-xs font-semibold text-gray-500 mb-1";

// Build a fresh empty post block. Destinations live in `dest` keyed by page id:
//   dest = { [pageId]: { platform, link } }   ·   platforms = [selected keys]
function emptyBlock() {
  return {
    caption: "", post_type: "photo", media_url: "",
    posted_at: naiveNowLocal(),
    publish_status: "published",
    platforms: [], dest: {},
    views: 0, likes: 0, comments: 0, shares: 0, reach: 0, viral: 0,
    uploading: false,
  };
}
// Rebuild a block from an existing post (edit) — repopulates every destination
// with its own saved link (§10).
function blockFromEditing(editing) {
  const dest = {};
  const platforms = [];
  for (const d of editing.destinations || []) {
    dest[d.page_id] = { platform: d.platform, link: d.post_link || "" };
    if (d.platform && !platforms.includes(d.platform)) platforms.push(d.platform);
  }
  // Fallback for any legacy post that somehow has no destination rows.
  if (Object.keys(dest).length === 0 && editing.page_id) {
    dest[editing.page_id] = { platform: editing.platform, link: editing.external_url || "" };
    if (editing.platform) platforms.push(editing.platform);
  }
  return {
    caption: editing.caption || "", post_type: editing.post_type || "photo",
    media_url: editing.media_url || "",
    posted_at: toLocalInput(editing.posted_at) || naiveNowLocal(),
    publish_status: editing.publish_status === "scheduled" ? "scheduled" : "published",
    platforms, dest,
    views: editing.views || 0, likes: editing.likes || 0, comments: editing.comments || 0,
    shares: editing.shares || 0, reach: editing.reach || 0, viral: editing.viral || 0,
    uploading: false,
  };
}

// Destination selector for ONE post block: platform multi-select → per-platform
// page checkboxes → Selected Pages list, each with its OWN link + Remove.
function DestinationPicker({ allPages, block, patch }) {
  const { platforms, dest } = block;

  function togglePlatform(k) {
    if (platforms.includes(k)) {
      const nextDest = { ...dest };
      for (const id of Object.keys(nextDest)) if (nextDest[id].platform === k) delete nextDest[id];
      patch({ platforms: platforms.filter((p) => p !== k), dest: nextDest });
    } else {
      patch({ platforms: [...platforms, k] });
    }
  }
  function togglePage(pg) {
    const next = { ...dest };
    if (next[pg.id]) delete next[pg.id];
    else next[pg.id] = { platform: pg.platform, link: "" }; // no duplicate — keyed by id (§9)
    patch({ dest: next });
  }
  function setLink(id, link) { patch({ dest: { ...dest, [id]: { ...dest[id], link } } }); }
  function removePage(id) { const n = { ...dest }; delete n[id]; patch({ dest: n }); }

  const entries = Object.entries(dest);

  return (
    <div className="space-y-3">
      {/* Platform multi-select (only the supported networks) */}
      <div>
        <label className={LBL}>Select Platform * <span className="text-gray-400 font-normal">(multi-select)</span></label>
        <div className="flex flex-wrap gap-2">
          {Object.keys(PLATFORM).map((k) => {
            const on = platforms.includes(k);
            const Icon = PLATFORM[k].icon;
            return (
              <button type="button" key={k} onClick={() => togglePlatform(k)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-semibold border ${on ? "text-white border-transparent" : "bg-white text-gray-600 border-gray-200 hover:border-gray-300"}`}
                style={on ? { background: PLATFORM[k].color } : undefined}>
                <Icon size={14} /> {PLATFORM[k].label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Per-platform page checkboxes — only pages of the selected platforms */}
      {platforms.map((k) => {
        const pagesForK = allPages.filter((p) => p.platform === k);
        const Icon = PLATFORM[k].icon;
        return (
          <div key={k} className="border border-gray-100 rounded-lg p-2.5">
            <div className="flex items-center gap-1.5 mb-1.5 text-sm font-semibold text-gray-700">
              <Icon size={14} style={{ color: PLATFORM[k].color }} /> {PLATFORM[k].label}
            </div>
            {pagesForK.length === 0 ? (
              <div className="text-xs text-gray-400">No {PLATFORM[k].label} pages yet.</div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                {pagesForK.map((pg) => (
                  <label key={pg.id} className="flex items-center gap-2 text-sm text-gray-700 px-1.5 py-1 rounded hover:bg-gray-50 cursor-pointer">
                    <input type="checkbox" checked={!!dest[pg.id]} onChange={() => togglePage(pg)} className="accent-[#164FA3]" />
                    <span className="truncate">{pg.handle}{pg.area_name ? ` · ${pg.area_name}` : ""}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {/* Selected Pages — each with its OWN independent link (§4/§5/§11) */}
      {entries.length > 0 && (
        <div>
          <label className={LBL}>Selected Pages ({entries.length}) — paste each page's post link</label>
          <div className="space-y-2">
            {entries.map(([id, v]) => {
              const pg = allPages.find((p) => String(p.id) === String(id));
              const meta = PLATFORM[v.platform] || {};
              const Icon = meta.icon || Share2;
              const bad = v.link && !isValidUrl(v.link);
              return (
                <div key={id} className="flex items-center gap-2 border border-gray-100 rounded-lg px-2.5 py-2">
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-gray-600 shrink-0 min-w-[8.5rem]">
                    <Icon size={13} style={{ color: meta.color }} /> {meta.label} — <span className="text-gray-900 truncate">{pg?.handle || `#${id}`}</span>
                  </span>
                  <input
                    className={`flex-1 border rounded-lg px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]/30 ${bad ? "border-red-400" : "border-gray-200"}`}
                    placeholder={`Paste ${meta.label || ""} ${pg?.handle || ""} post link`}
                    value={v.link}
                    onChange={(e) => setLink(id, e.target.value)}
                  />
                  <button type="button" onClick={() => removePage(id)} className="text-gray-400 hover:text-red-600 shrink-0" title="Remove this page"><X size={15} /></button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// One editable post (content + fields + destinations). Used once for Single
// Post / Edit, and repeated for Multiple Post.
function PostBlock({ block, patch, allPages, index, total, onRemove }) {
  const fileRef = useRef(null);
  async function uploadFile(e) {
    const f = e.target.files?.[0]; if (!f) return;
    if (e.target) e.target.value = "";
    patch({ uploading: true });
    try {
      const fd = new FormData(); fd.append("file", f);
      const r = await fetch("/api/uploads", { method: "POST", body: fd });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(b.message || "Screenshot upload failed.");
      patch({ media_url: b.url, uploading: false });
    } catch { patch({ uploading: false }); }
  }
  return (
    <div className={total > 1 ? "border border-gray-200 rounded-xl p-4 space-y-3" : "space-y-3"}>
      {total > 1 && (
        <div className="flex items-center justify-between">
          <span className="text-sm font-bold text-gray-800">Post {index + 1}</span>
          <button type="button" onClick={onRemove} className="text-xs text-red-600 hover:text-red-700 inline-flex items-center gap-1"><X size={13} /> Remove post</button>
        </div>
      )}

      <div>
        <label className={LBL}>Content *</label>
        <textarea className={INP} rows={total > 1 ? 4 : 7} placeholder="Write the full post content… (no length limit)" value={block.caption} onChange={(e) => patch({ caption: e.target.value })} />
      </div>

      <DestinationPicker allPages={allPages} block={block} patch={patch} />

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={LBL}>Post Format</label>
          <select className={INP} value={block.post_type} onChange={(e) => patch({ post_type: e.target.value })}>
            {LOG_POST_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div>
          <label className={LBL}>Date &amp; Time *</label>
          <input type="datetime-local" className={INP} value={block.posted_at} onChange={(e) => patch({ posted_at: e.target.value })} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={LBL}>Status</label>
          <select className={INP} value={block.publish_status} onChange={(e) => patch({ publish_status: e.target.value })}>
            <option value="published">Publish (immediate)</option>
            <option value="scheduled">Schedule</option>
          </select>
        </div>
        <div>
          <label className={LBL}>Screenshot</label>
          <div className="flex items-center gap-2 flex-wrap">
            <input ref={fileRef} type="file" accept="image/*,video/*" className="hidden" onChange={uploadFile} />
            <button type="button" onClick={() => fileRef.current?.click()} disabled={block.uploading} className="text-xs px-3 py-1.5 border border-gray-200 rounded-lg hover:bg-gray-50 inline-flex items-center gap-1 disabled:opacity-50">
              {block.uploading ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />} {block.media_url ? "Replace" : "Upload"}
            </button>
            {block.media_url && (
              <span className="inline-flex items-center gap-1">
                <img src={block.media_url} alt="" className="w-8 h-8 rounded object-cover border border-gray-200" />
                <button type="button" onClick={() => patch({ media_url: "" })} className="text-gray-400 hover:text-red-500"><X size={13} /></button>
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// Validate a block and return its API payload, or throw an Error with a message.
function buildPayload(block) {
  if (!block.caption.trim()) throw new Error("Content is required.");
  if (!String(block.posted_at).trim()) throw new Error("Date & time is required.");
  const entries = Object.entries(block.dest);
  if (entries.length === 0) throw new Error("Select at least one platform and page.");
  const destinations = [];
  for (const [id, v] of entries) {
    if (v.link && !isValidUrl(v.link)) throw new Error("One of the page links is not a valid URL (must start with http:// or https://).");
    destinations.push({ page_id: Number(id), platform: v.platform, post_link: v.link.trim() || null });
  }
  return {
    caption: block.caption, post_type: block.post_type, media_url: block.media_url || null,
    posted_at: block.posted_at,
    publish_status: block.publish_status,
    scheduled_at: block.publish_status === "scheduled" ? block.posted_at : null,
    views: Number(block.views) || 0, likes: Number(block.likes) || 0,
    comments: Number(block.comments) || 0, shares: Number(block.shares) || 0,
    reach: Number(block.reach) || 0, viral: block.viral ? 1 : 0,
    destinations,
  };
}

function PostModal({ pages, onClose, onSaved, editing }) {
  const allPages = pages || [];
  const isEdit = !!editing;
  // Single vs Multiple (§1) — Multiple lets you queue several independent posts.
  const [postType, setPostType] = useState("single");
  const [blocks, setBlocks] = useState(() => (isEdit ? [blockFromEditing(editing)] : [emptyBlock()]));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const multiple = !isEdit && postType === "multiple";
  const patchBlock = (i, p) => setBlocks((bs) => bs.map((b, idx) => (idx === i ? { ...b, ...p } : b)));
  const addBlock = () => setBlocks((bs) => [...bs, emptyBlock()]);
  const removeBlock = (i) => setBlocks((bs) => bs.filter((_, idx) => idx !== i));

  function switchType(t) {
    setPostType(t);
    // Single keeps just the first block; Multiple keeps all (start with 1).
    if (t === "single") setBlocks((bs) => [bs[0] || emptyBlock()]);
  }

  async function save() {
    if (saving) return;
    setError("");
    let payloads;
    try {
      payloads = (multiple ? blocks : [blocks[0]]).map(buildPayload);
    } catch (e) { setError(e.message); return; }
    setSaving(true);
    try {
      if (isEdit) {
        const r = await fetch(`/api/social-management/posts/${editing.id}`, {
          method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payloads[0]),
        });
        const b = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(b.message || "Could not save the post.");
      } else {
        // Each block is its own independent post record (§1/§7) — saved in order.
        for (let i = 0; i < payloads.length; i++) {
          // eslint-disable-next-line no-await-in-loop
          const r = await fetch("/api/social-management/posts", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payloads[i]),
          });
          // eslint-disable-next-line no-await-in-loop
          const b = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(`Post ${i + 1}: ${b.message || "could not be saved."}`);
        }
      }
      onSaved();
    } catch (e) { setError(e.message || "Could not save."); setSaving(false); }
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl p-6 space-y-4 max-h-[92vh] overflow-auto">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold text-gray-900">{isEdit ? "Edit Post" : "Log a Post"}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
        </div>

        {/* Post Type (Single / Multiple) — add mode only (§1) */}
        {!isEdit && (
          <div>
            <label className={LBL}>Post Type</label>
            <div className="flex gap-2">
              {[["single", "Single Post"], ["multiple", "Multiple Post"]].map(([v, l]) => (
                <button key={v} type="button" onClick={() => switchType(v)}
                  className={`px-4 py-2 rounded-lg text-sm font-semibold border ${postType === v ? "bg-[#164FA3] text-white border-[#164FA3]" : "bg-white text-gray-600 border-gray-200 hover:border-gray-300"}`}>
                  {l}
                </button>
              ))}
            </div>
            {multiple && <p className="text-[11px] text-gray-400 mt-1">Each post below is saved as its own independent record with its own destinations.</p>}
          </div>
        )}

        {blocks.map((b, i) => (
          <PostBlock key={i} block={b} patch={(p) => patchBlock(i, p)} allPages={allPages}
            index={i} total={blocks.length} onRemove={() => removeBlock(i)} />
        ))}

        {multiple && (
          <button type="button" onClick={addBlock} className="w-full border border-dashed border-gray-300 rounded-lg py-2 text-sm font-semibold text-[#164FA3] hover:bg-blue-50 inline-flex items-center justify-center gap-1">
            <Plus size={15} /> Add another post
          </button>
        )}

        {error && <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</div>}

        <div className="flex justify-end gap-2 pt-1">
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">Cancel</button>
          <button onClick={save} disabled={saving} className="px-4 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white rounded-lg font-semibold inline-flex items-center gap-1.5">
            {saving && <Loader2 size={15} className="animate-spin" />}{isEdit ? "Save" : (multiple ? `Submit ${blocks.length} Post${blocks.length === 1 ? "" : "s"}` : "Submit Post")}
          </button>
        </div>
      </div>
    </div>
  );
}
