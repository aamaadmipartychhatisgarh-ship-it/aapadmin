// Minimal service worker — required so the PWA install prompt can be offered. It never caches anything and never touches API calls or
// other requests, so it cannot trap the app on a stale/broken page. For page loads it only retries the web server's OWN transient
// pages (its 403, and its 502 / 503 / 504 gateway errors while the app restarts - see handleNavigation); every other navigation
// response goes straight through, uncached.

// v6: a new service-worker file so installed copies update (adds the 403 retry + in-app launcher fallback).
// v7: page loads also survive the proxy's own gateway errors (nginx / LiteSpeed 502 / 503 / 504 while the app restarts after a
//     deploy) and dropped connections: retried quietly, then a "restarting" page that retries by itself.
// v8: the web server's own 403 that PERSISTS (LiteSpeed answers 403 for every path while the Node app is down - e.g. for the
//     minutes of a redeploy) no longer ends on a dead "The server is busy" card: it gets the same self-healing page, which checks
//     the app's /api/health every few seconds and reopens the requested page by itself as soon as the app answers.
// v9: the "Reconnecting…" page backs off (4 s → 8 s → … → 30 s between checks, full reload at most every 60 s) instead of
//     checking every 4 s forever — when the host's firewall has refused an IP for too many requests, constant retries from every
//     open window only prolonged the block. Also recognises the LiteSpeed 403 page by its title, not only its sentence.
const CACHE = "aap-v9";

self.addEventListener("install", () => {
  // Activate immediately on first install / update.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // Drop every old cache (including the previous v1 that cached navigations),
  // then take control of open pages.
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// The web server in front of the app (Hostinger / LiteSpeed) sometimes answers a page load with ITS OWN 403 page - "Access to this
// resource on the server is denied!" - for a moment (an edge/WAF hiccup), although the app itself is fine. The app never produces that
// text. For page loads ONLY, when exactly that server page comes back, try again (twice, short pause); if it persists, show a clear
// page with a Retry button instead of a dead-end error. Every other response (including the app's own 403s, redirects and errors) is
// passed through untouched, and nothing is cached.
const SERVER_403_MARK = /Access to this resource on the server is denied|<title>\s*403 Forbidden\s*<\/title>/i;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function isServer403(res) {
  if (!res || res.status !== 403 || res.type === "opaque" || res.type === "opaqueredirect") return false;
  try { return SERVER_403_MARK.test(await res.clone().text()); } catch (e) { return false; }
}

// The proxy in front of the app (nginx / LiteSpeed) answers with ITS OWN 502 / 503 / 504 page while the app is restarting (e.g.
// for a few minutes after every deploy) or overloaded - "504 Gateway Time-out ... nginx". Such a page (or a dropped connection)
// is retried; if it persists, a page that retries by itself is shown instead of the raw server error. Only the proxy's own
// pages count: a 5xx produced by the app itself is passed through untouched.
const GATEWAY_STATUS = [502, 503, 504];
async function isGatewayError(res) {
  if (!res || !GATEWAY_STATUS.includes(res.status) || res.type === "opaque" || res.type === "opaqueredirect") return false;
  if (res.status === 502 || res.status === 504) return true;               // the app never answers 502 / 504 itself
  try { return /nginx|litespeed|service unavailable|gateway|temporarily unavailable/i.test(await res.clone().text()); } catch (e) { return false; }
}
// Shown while the app cannot be reached (gateway error, dropped connection, or the web server's own 403 that persists). It never
// dead-ends: it checks the app's lightweight liveness probe (/api/health - no session, no database) every 4 s and, the moment the
// app answers, reopens the page that was asked for. A full reload is also tried every 30 s, and "Try now" does it at once.
const RESTART_PAGE = (target) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AAP - Reconnecting</title>
<style>body{font-family:system-ui,sans-serif;background:#f4f7fb;color:#1f2937;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:16px}
.c{background:#fff;border-radius:16px;box-shadow:0 2px 12px rgba(0,0,0,.08);padding:28px;max-width:380px;text-align:center}h1{font-size:20px;margin:0 0 8px;color:#164FA3}p{font-size:14px;color:#4b5563;margin:0 0 18px}
button{display:inline-block;background:#164FA3;color:#fff;border:0;border-radius:10px;padding:10px 18px;font-size:14px;font-weight:600;cursor:pointer}.s{font-size:12px;color:#6b7280;margin-top:12px}
.d{display:inline-block;width:8px;height:8px;border-radius:50%;background:#164FA3;margin-right:6px;animation:b 1s infinite alternate}@keyframes b{from{opacity:.25}to{opacity:1}}</style></head>
<body><div class="c" data-testid="sw-restart"><h1>Reconnecting to the server…</h1><p>The server is not answering right now (it is usually restarting after an update). This page will open by itself as soon as it is back.</p>
<button onclick="go()">Try now</button><div class="s"><span class="d"></span><span id="m">Checking…</span></div></div>
<script>var T=${JSON.stringify(target)},n=0,d=4000,m=document.getElementById("m");function go(){location.replace(T)}
function next(){d=Math.min(30000,d*2);setTimeout(check,d)}
function check(){n++;fetch("/api/health?sw="+Date.now(),{cache:"no-store",credentials:"same-origin"}).then(function(r){if(r.ok){m.textContent="Server is back - opening…";go()}else{m.textContent="Still waiting… (check "+n+", next in "+Math.round(Math.min(30000,d*2)/1000)+" s)";next()}}).catch(function(){m.textContent="Still waiting… (check "+n+")";next()})}
setTimeout(check,1500);setInterval(go,60000);</script></body></html>`;

async function handleNavigation(req) {
  let res;
  try { res = await fetch(req); }
  catch (e) {                                       // dropped connection: one quiet retry, then the self-retrying page
    await wait(1500);
    try { res = await fetch(req); } catch (e2) { return new Response(RESTART_PAGE(req.url), { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }); }
  }
  // The proxy's gateway page: retry quietly (a gateway TIME-OUT already took the proxy's full timeout, so it is retried once).
  for (let i = 0; i < (res.status === 504 ? 1 : 2) && (await isGatewayError(res)); i++) {
    await wait(1500 * (i + 1));
    try { res = await fetch(req); } catch (e) { break; }
  }
  if (await isGatewayError(res)) {
    return new Response(RESTART_PAGE(req.url), { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  for (let i = 0; i < 2 && (await isServer403(res)); i++) {
    await wait(700 * (i + 1));
    try { res = await fetch(req); } catch (e) { break; }
  }
  if (await isServer403(res)) {
    // Still refused: for an app page, load the in-app launcher instead (it opens the same page from inside the app, with no new
    // page request for it); anything else, or a launcher that is refused too, gets the retry page.
    try {
      const u = new URL(req.url);
      if (u.pathname === "/dashboard" || u.pathname.startsWith("/dashboard/")) {
        const alt = await fetch(new Request(u.origin + "/launch?to=" + encodeURIComponent(u.pathname + u.search), { credentials: "same-origin" }));
        if (alt.ok) return alt;
      }
    } catch (e) { /* fall through */ }
    return new Response(RESTART_PAGE(req.url), { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  return res;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.mode === "navigate" && req.method === "GET") { event.respondWith(handleNavigation(req)); return; }
  // NEVER intercept:
  //  - page navigations are handled above ONLY to retry the web server's own transient 403 page; they are never cached;
  //  - non-GET requests;
  //  - API / auth calls.
  // For everything else we simply don't call respondWith, so the request goes to
  // the network exactly as if no service worker were installed. This makes the
  // SW inert for correctness while still satisfying the installability check.
  if (
    req.mode === "navigate" ||
    req.method !== "GET" ||
    req.destination === "document" ||
    req.url.includes("/api/")
  ) {
    return;
  }
  // Pass-through for other GETs — no caching, no fallback, no way to break a page.
});
