// Service worker for jsDelivr/Statically hosting. Lives next to study38.svg; its scope is this folder.
const BASE = new URL("./", self.location.href).href;

const SCRAM = {
  version: "1.1.0",
  all: BASE + "scram/scramjet.all.js",
  sync: BASE + "scram/scramjet.sync.js",
  wasm: BASE + "scram/scramjet.wasm.wasm",
};

const BUNDLE_CACHE = "sw38-bundle-v1";
let scramjet = null;
let bundleReady = null;

const bc = (() => { try { return new BroadcastChannel("sw38log"); } catch (e) { return null; } })();
const log = (...a) => {
  console.log("[sw38]", ...a);
  try { bc && bc.postMessage(a.map((x) => (x && x.message) || String(x)).join(" ")); } catch (e) {}
};
log("worker v4 started, BASE =", BASE);
function fetchT(url, opts = {}, ms = 45000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  return fetch(url, { ...opts, signal: ac.signal }).finally(() => clearTimeout(t));
}

// Fetch + cache the (large) bundle asynchronously, instead of a blocking importScripts()
// in install, which is what was timing out the worker's startup on a slow connection.
async function ensureBundleLoaded() {
  if (bundleReady) return bundleReady;
  log("loading bundle");
  bundleReady = (async () => {
    const cache = await caches.open(BUNDLE_CACHE);
    let res = await cache.match(SCRAM.all);
    if (!res) {
      const fresh = await fetchT(SCRAM.all, { cache: "no-cache" });
      if (!fresh.ok) throw new Error("HTTP " + fresh.status + " fetching scramjet.all.js");
      await cache.put(SCRAM.all, fresh.clone());
      res = fresh;
    }
    const code = await res.text();
    // Runs the bundle's top-level code in this worker, same effect as importScripts,
    // but only once the full text is already in hand (so no mid-download timeout).
    (0, eval)(code);
    log("bundle ready,", code.length, "chars");
  })();
  bundleReady.catch((e) => { log("bundle failed:", e); bundleReady = null; });
  return bundleReady;
}

function getScramjet() {
  if (!scramjet) {
    const { ScramjetServiceWorker } = $scramjetLoadWorker();
    scramjet = new ScramjetServiceWorker({
      files: { wasm: SCRAM.wasm, all: SCRAM.all, sync: SCRAM.sync },
    });
  }
  return scramjet;
}

const BASE_PATH = new URL(BASE).pathname;
const APP_PATH = new URL("app/", BASE).pathname;
const PREFIX_PATH = new URL("scramjet/", BASE).pathname;

// install no longer blocks on the bundle at all - it just finishes immediately.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function errorPage(title, detail, url, status = 502) {
  const body =
    `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title>` +
    `<body style="font:14px system-ui;background:#050505;color:#f5f5f7;padding:2rem">` +
    `<h2 style="color:#00e5ff">${esc(title)}</h2>` +
    `<p>${esc(detail)}</p>` +
    (url ? `<p style="opacity:.6;word-break:break-all">${esc(url)}</p>` : "") +
    `<p style="opacity:.6">Try reloading. If it keeps happening, open the console for "[sw38]" messages.</p></body>`;
  return new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
}

async function handle(event) {
  const req = event.request;
  const u = new URL(req.url);
  if (req.mode === "navigate") log("navigation:", u.pathname, "| APP_PATH =", APP_PATH);
  else if (u.pathname.startsWith(BASE_PATH) && !u.pathname.startsWith(PREFIX_PATH)) log("req:", req.method, u.pathname.slice(BASE_PATH.length) || "/");

  if (req.mode === "navigate" && (u.pathname === APP_PATH || u.pathname === APP_PATH.slice(0, -1))) {
    try {
      await ensureBundleLoaded();
      log("navigate ->", req.url);
      const r = await fetchT(BASE + "app38.html");
      log("app38.html status", r.status);
      if (!r.ok) throw new Error("HTTP " + r.status + " loading app38.html");
      return new Response(await r.text(), { headers: { "content-type": "text/html; charset=utf-8" } });
    } catch (err) {
      console.error("[sw38] hub page failed:", err);
      return errorPage("Could not load the page", String((err && err.message) || err), req.url);
    }
  }

  if (u.pathname.startsWith(PREFIX_PATH)) {
    try {
      await ensureBundleLoaded();
      const sj = getScramjet();
      await sj.loadConfig();
      if (sj.route(event)) return await sj.fetch(event);
    } catch (err) {
      console.error("[sw38] proxy failed for", req.url, err);
      return errorPage("Proxy error", String((err && err.stack) || (err && err.message) || err), req.url);
    }
  }

  return fetch(req).then((r) => { if (!r.ok) log("fetch", r.status, u.pathname.slice(BASE_PATH.length)); return r; }, (e) => { log("fetch FAILED", u.pathname.slice(BASE_PATH.length), e); throw e; });
}

self.addEventListener("fetch", (event) => event.respondWith(handle(event)));
      
