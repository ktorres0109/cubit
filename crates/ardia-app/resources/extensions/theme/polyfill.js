// Firefox-style `browser.*` (promises) on top of Chrome's callback `chrome.*`, so the local add-ons run unchanged in
// Ardia (Chromium, Manifest V2). Added by tools/chromeify.mjs as the first script everywhere. No-op in Firefox.
(() => {
  if (globalThis.browser && globalThis.browser.runtime && globalThis.browser.runtime.getBrowserInfo) return;
  const C = globalThis.chrome;
  if (!C || !C.runtime) return;

  // Functions that return a value directly; wrapping them in a promise would break callers.
  const SYNC = new Set(["runtime.getURL", "runtime.getManifest", "runtime.connect", "runtime.connectNative", "tabs.connect",
    "extension.getURL", "extension.getBackgroundPage", "extension.getViews", "contextMenus.create", "i18n.getMessage",
    "i18n.getUILanguage", "dom.openOrClosedShadowRoot"]);
  const MSG_EVENTS = new Set(["runtime.onMessage", "runtime.onMessageExternal"]);

  const lastErr = () => C.runtime.lastError && new Error(C.runtime.lastError.message);
  const promisify = (fn, ctx) => (...args) => {
    if (typeof args[args.length - 1] === "function") return fn.apply(ctx, args);
    return new Promise((resolve, reject) => {
      fn.call(ctx, ...args, (...r) => { const e = lastErr(); e ? reject(e) : resolve(r.length > 1 ? r : r[0]); });
    });
  };

  // Firefox lets onMessage listeners return a promise; Chrome needs sendResponse + `return true`.
  const wrapped = new WeakMap();
  const msgEvent = (ev) => ({
    addListener(fn) {
      const w = (msg, sender, sendResponse) => {
        const r = fn(msg, sender);
        if (r && typeof r.then === "function") { r.then(sendResponse, () => sendResponse(undefined)); return true; }
        return false;
      };
      wrapped.set(fn, w); ev.addListener(w);
    },
    removeListener(fn) { const w = wrapped.get(fn); if (w) ev.removeListener(w); },
    hasListener(fn) { const w = wrapped.get(fn); return !!w && ev.hasListener(w); },
  });

  const reloadSoon = new Map(); // tabId -> timer
  const OVERRIDES = {
    // Firefox: search.search({query, disposition}); Chrome: search.query({text, disposition}).
    "search.search": ({ query, disposition, tabId }) => promisify(C.search.query, C.search)({ text: query, disposition: disposition === "NEW_TAB" ? "NEW_TAB" : disposition === "NEW_WINDOW" ? "NEW_WINDOW" : "CURRENT_TAB", ...(tabId ? { tabId } : {}) }),
    // Files run by executeScript need the polyfill too; content scripts declared in the manifest already get it.
    "tabs.executeScript": async (...args) => {
      const [tabId, details] = args.length > 1 ? args : [undefined, args[0]];
      const run = promisify(C.tabs.executeScript, C.tabs);
      if (details && details.file) await run(tabId, { file: "polyfill.js", allFrames: details.allFrames, frameId: details.frameId, runAt: details.runAt }).catch(() => {});
      return run(tabId, details);
    },
    // Chrome MV2 has no tabs.removeCSS: reload the tab once instead (only used when a site style is switched off).
    "tabs.removeCSS": C.tabs && C.tabs.removeCSS ? null : (tabId) => {
      clearTimeout(reloadSoon.get(tabId));
      reloadSoon.set(tabId, setTimeout(() => { reloadSoon.delete(tabId); C.tabs.reload(tabId); }, 50));
      return Promise.resolve();
    },
  };

  const cache = new Map();
  function ns(obj, path) {
    if (cache.has(path)) return cache.get(path);
    const p = new Proxy(obj, {
      get(t, k) {
        if (typeof k !== "string") return t[k];
        const full = path ? `${path}.${k}` : k;
        if (OVERRIDES[full]) return OVERRIDES[full];
        if (full === "menus") return C.contextMenus && ns(C.contextMenus, "contextMenus");
        const v = t[k];
        if (typeof v === "function") return SYNC.has(full) ? v.bind(t) : promisify(v, t);
        if (v && typeof v.addListener === "function") return MSG_EVENTS.has(full) ? msgEvent(v) : v;
        if (v && typeof v === "object") return ns(v, full);
        return v;
      },
    });
    cache.set(path, p);
    return p;
  }
  globalThis.browser = ns(C, "");

  // Background page only (MV2 page or MV3 service worker).
  const isBackground = typeof window === "undefined" || (C.extension && C.extension.getBackgroundPage && C.extension.getBackgroundPage() === window);
  if (!isBackground) return;
  const url = (f) => C.runtime.getURL(f);
  // 1) One-time import of this add-on's Zen settings (zen-import.json, written by tools/chromeify.mjs). Keys already
  //    set in Ardia are kept, so a later rebuild never overwrites changes made here.
  fetch(url("zen-import.json")).then((r) => r.ok ? r.json() : null).then(async (d) => {
    if (!d) return;
    const done = await browser.storage.local.get("__zenImported");
    if (done.__zenImported) return;
    for (const area of ["local", "sync"]) {
      const want = d[area] || {}, have = await browser.storage[area].get(Object.keys(want));
      const add = Object.fromEntries(Object.entries(want).filter(([k]) => !(k in have)));
      if (Object.keys(add).length) await browser.storage[area].set(add);
    }
    await browser.storage.local.set({ __zenImported: Date.now() });
  }).catch(() => {});
  // 2) Auto-update: unpacked files are read live from disk, so when chromeify writes a new build.json the add-on
  //    reloads itself, in every Ardia profile, within 30 s. No reinstalling.
  let stamp = null;
  setInterval(() => fetch(url("build.json"), { cache: "no-store" }).then((r) => r.json()).then((b) => {
    if (stamp === null) stamp = b.stamp; else if (b.stamp !== stamp) C.runtime.reload();
  }).catch(() => {}), 30000);
})();
