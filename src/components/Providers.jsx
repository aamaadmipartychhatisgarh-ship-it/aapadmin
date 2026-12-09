"use client";

import { useEffect, useState } from "react";
import { SessionProvider } from "next-auth/react";
import FileShareCenter from "@/components/pdfShare/FileShareCenter";

// After a deploy the server has a new build, so pages still open in a browser
// reference old chunk filenames that now 404 (ChunkLoadError). Reload once to
// pull the fresh build. A short cooldown guarantees this can never loop if a
// reload doesn't resolve it (e.g. a stale CDN copy).
function useChunkErrorRecovery() {
  useEffect(() => {
    const KEY = "__chunk_reload_at";
    const isChunkError = (val) => {
      const name = val?.name || "";
      const msg = val?.message || String(val || "");
      return name === "ChunkLoadError" ||
        /Loading (chunk|CSS chunk)|Failed to load chunk|dynamically imported module/i.test(msg);
    };
    const recover = () => {
      let last = 0;
      try { last = Number(sessionStorage.getItem(KEY)) || 0; } catch {}
      if (Date.now() - last < 15000) return; // already tried very recently
      try { sessionStorage.setItem(KEY, String(Date.now())); } catch {}
      window.location.reload();
    };
    const onError = (e) => { if (isChunkError(e?.error || e)) recover(); };
    const onRejection = (e) => { if (isChunkError(e?.reason)) recover(); };
    window.addEventListener("error", onError, true);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError, true);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);
}

// The service worker (public/sw.js) is what turns the web server's own "403 Forbidden" / gateway error pages into a self-healing
// "Reconnecting…" screen. It is registered on EVERY page of the app (not only on the login / dashboard screens), so an installed
// app window is protected whichever page it opens on, and a copy that lost its worker gets it back on the next visit. The worker
// script itself is never served from the HTTP cache (updateViaCache: "none"), so a fix to it reaches every installed copy.
function useServiceWorker() {
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then((reg) => reg.update?.().catch(() => {}))
      .catch(() => {});
  }, []);
}

// NEW VERSION — a tab left open across a deploy keeps running the OLD code (old filters, old counts) until it is reloaded, so
// two laptops could show different results for the same filters. The tab compares its own version with the server's
// (/api/health) when it regains focus and every 5 minutes, and offers a one-click Reload when they differ. Never reloads by
// itself, so nothing being typed is lost.
function NewVersionBar() {
  const mine = process.env.NEXT_PUBLIC_APP_VERSION || "";
  const [server, setServer] = useState("");
  useEffect(() => {
    if (!mine) return undefined;
    let alive = true;
    const check = () => fetch(`/api/health?v=${Date.now()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).then((d) => { if (alive && d?.version) setServer(d.version); }).catch(() => {});
    const onFocus = () => { if (document.visibilityState === "visible") check(); };
    check();
    const t = setInterval(check, 5 * 60 * 1000);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => { alive = false; clearInterval(t); window.removeEventListener("focus", onFocus); document.removeEventListener("visibilitychange", onFocus); };
  }, [mine]);
  if (!mine || !server || server === mine) return null;
  return (
    <div data-testid="new-version-bar" role="status"
      style={{ position: "fixed", left: "50%", bottom: 16, transform: "translateX(-50%)", zIndex: 9999, maxWidth: "calc(100vw - 32px)" }}
      className="flex items-center gap-3 rounded-xl bg-[#164FA3] text-white shadow-lg px-4 py-2.5 text-sm">
      <span>A new version of the portal is available (v{server}). Reload to get the latest data rules and fixes.</span>
      <button type="button" onClick={() => window.location.reload()} className="shrink-0 rounded-lg bg-white text-[#164FA3] font-semibold px-3 py-1">Reload</button>
    </div>
  );
}

export default function Providers({ children }) {
  useChunkErrorRecovery();
  useServiceWorker();
  return (
    <SessionProvider>
      {children}
      <NewVersionBar />
      {/* Common sharing for every PDF / Excel / CSV export and PDF print in the app (see components/pdfShare/fileShare). */}
      <FileShareCenter />
    </SessionProvider>
  );
}
