// Zen Theme: applies compiled site styles (styles.json) via tabs.insertCSS, which ignores page CSP and
// can be removed again without a reload. Sites with no style get Dark Reader's dynamic dark mode (dark.js).
// Per-site mode: auto (the user's hand-made style if one exists, else dark mode, leaving sites that are already dark
// alone), dark (dark mode even over a site's own dark mode), theme (the Catppuccin color theme), filter (invert
// filter, for sites the dynamic mode cannot handle), off. override: auto also darkens sites that are already dark.
// theme: the look for every site; siteTheme[host]: changes for one site on top of it. docsPaper: Google Docs page
// color (white | dim | dark).
const LOOK = { brightness: 100, contrast: 100, sepia: 0, grayscale: 0, bg: "#1F1F1F", text: "#ECECEC" };
const DEFAULTS = { enabled: true, override: false, sites: {}, theme: LOOK, siteTheme: {}, docsPaper: "white" };
const lookFor = (c, host) => ({ ...LOOK, ...c.theme, ...(c.siteTheme[host] || {}) });
// Dark Reader's theme object for a look.
const drTheme = (t) => ({ ...BASE, brightness: t.brightness, contrast: t.contrast, sepia: t.sepia, grayscale: t.grayscale,
  darkSchemeBackgroundColor: t.bg, darkSchemeTextColor: t.text, lightSchemeBackgroundColor: t.bg, lightSchemeTextColor: t.text });
// Colors from the user's old Dark Reader settings (a local folder
const BASE = { mode: 1, darkSchemeBackgroundColor: "#1F1F1F", darkSchemeTextColor: "#ECECEC", lightSchemeBackgroundColor: "#1F1F1F", lightSchemeTextColor: "#ECECEC" };
// Filter mode. Media is inverted back once; nested media is left alone so it is not flipped twice.
const MEDIA = 'img,video,canvas,svg image,embed,object,iframe[src*="youtube.com/embed"],iframe[src*="player.vimeo.com"],[style*="url("]';
const filterCss = (t, host) => {
  // Google Docs/Sheets/Slides draw the page on <canvas>, so the canvas must stay inverted there.
  const media = /^(docs|sheets|slides)\.google\.com$/.test(host) ? MEDIA.replace("canvas,", "") : MEDIA;
  return `html{filter:invert(.88) hue-rotate(180deg) brightness(${t.brightness / 100}) contrast(${t.contrast / 100}) sepia(${t.sepia / 100}) grayscale(${(t.grayscale || 0) / 100})!important;background:#fff!important}
:is(${media}){filter:invert(1) hue-rotate(180deg)!important}
:is(${media}) :is(${media}){filter:none!important}
:fullscreen,:fullscreen :is(${media}){filter:none!important}`;
};
// Small helper styles (labels, badges) are not themes: a site matching only these still gets dark mode.
const UTIL = /^(Shinigami Eyes|Indie Wiki Buddy)\b/;
// the user's hand-tuned styles (a local folder apply by default; the Catppuccin recolors are opt-in.
const OWN = /^Cubit /;
// Visited results stay purple on search engines (site themes paint every link the same color).
const VISITED = [
  [/(^|\.)search\.brave\.com$/, ".snippet a:visited, .snippet a:visited *, #results a:visited, #results a:visited *"],
  [/(^|\.)google\.[a-z.]+$/, "#search a:visited, #search a:visited *, #rso a:visited h3"],
  [/(^|\.)duckduckgo\.com$/, "[data-testid=result] a:visited, [data-testid=result] a:visited *"],
  [/(^|\.)bing\.com$/, "#b_results a:visited, #b_results a:visited *"],
];
const visitedCss = (host) => VISITED.filter(([re]) => re.test(host)).map(([, sel]) => `${sel}{color:#c6a0f6!important}`).join("\n");
const cfg = async () => ({ ...DEFAULTS, ...(await browser.storage.local.get(DEFAULTS)) });
const applied = new Map(); // "tab:frame" -> [css strings]
const status = new Map();  // tabId -> what the popup shows
const topUrl = new Map();  // tabId -> url of the top frame (tab.url lags behind onCommitted)
const nativeDark = new Set(); // tabs whose top page has its own dark mode (from dark.js); reset on navigation

// ---- style and fix index ----
let byDomain = new Map(), others = [], fixes = [], ready = null;
const json = (f) => fetch(browser.runtime.getURL(f)).then((r) => r.json());
const load = () => ready || (ready = Promise.all([json("styles.json"), json("fixes.json")]).then(([all, fx]) => {
  all.forEach((s, i) => {
    s.i = i;
    for (const [t, v] of s.m) {
      if (t === "domain") { const k = v.toLowerCase(); (byDomain.get(k) || byDomain.set(k, []).get(k)).push(s); }
      else others.push([t, v, s]);
    }
  });
  fixes = [...fx, ...EXTRA_FIXES].map((f) => ({ ...f, re: f.url.map(patternRe) }));
}));

function matching(url) {
  const u = new URL(url), host = u.hostname.toLowerCase(), hit = new Set();
  const parts = host.split(".");
  for (let i = 0; i < parts.length - 1; i++) for (const s of byDomain.get(parts.slice(i).join(".")) || []) hit.add(s);
  for (const [t, v, s] of others) {
    if (t === "url-prefix" ? url.startsWith(v) : t === "url" ? url === v : (() => { try { return new RegExp("^(?:" + v + ")$").test(url); } catch { return false; } })()) hit.add(s);
  }
  return [...hit].sort((a, b) => a.i - b.i);
}

// Dark Reader URL pattern: "*" for all, "*.host", "host", "host/path", "*" wildcards anywhere; www. is optional.
function patternRe(p) {
  if (p === "*") return /^/;
  p = p.replace(/^\^?https?:\/\//, "");
  const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  const [h, ...path] = p.split("/");
  const host = h.startsWith("*.") ? "(.*\\.)?" + esc(h.slice(2)) : "(www\\.)?" + esc(h);
  return new RegExp("^" + host + (path.length ? "/" + esc(path.join("/")) : "($|/)"), "i");
}
// Zen Theme's own additions to Dark Reader's fix list (same format; css may use Dark Reader's --darkreader-* vars).
const EXTRA_FIXES = [
  // ServiceNow dashboards: Highcharts paints its background from a CSS var in the fill attribute, which Dark Reader
  // cannot parse, so charts stayed white.
  { url: ["*.service-now.com"], css: `.highcharts-background, .highcharts-plot-background { fill: var(--darkreader-neutral-background) !important; }
.highcharts-axis-labels text, .highcharts-axis-title, .highcharts-title, .highcharts-data-label text { fill: var(--darkreader-neutral-text) !important; }
.highcharts-grid-line { stroke: #404040 !important; }` },
];
// Google Docs page (the document draws on <canvas>), chosen in the popup. Dark Reader's own fix inverts the canvas
// ("dark"); white and dim keep Google's page and black text, so the caret stays black. Dim softens the white page.
const DOCS = /^docs\.google\.com\/document\//;
const isDocs = (url) => { try { const u = new URL(url); return DOCS.test(u.hostname + u.pathname); } catch { return false; } };
const DOCS_PAPER = {
  white: { uninvert: ["#docs-editor canvas"], css: `.kix-cursor-caret { border-color: #000 !important; }
.docs-text-ui-cursor-blink { fill: #000 !important; }` },
  dim: { uninvert: ["#docs-editor canvas"], css: `.kix-page-paginated { filter: brightness(.74) sepia(.18) !important; }
.kix-cursor-caret { border-color: #000 !important; }
.docs-text-ui-cursor-blink { fill: #000 !important; }` },
  dark: { uninvert: [], css: "" },   // not used by Dark Reader: plan() inverts the whole tab instead
};
// Generic "*" fix plus every site fix that matches, merged into one (DarkReader.enable takes a single fix).
function fixFor(url, c) {
  const u = new URL(url), key = u.hostname + u.pathname, out = { invert: [], css: "", ignoreInlineStyle: [], ignoreImageAnalysis: [], ignoreCSSUrl: [], disableStyleSheetsProxy: false };
  for (const f of fixes) {
    if (!f.re.some((re) => re.test(key))) continue;
    for (const k of ["invert", "ignoreInlineStyle", "ignoreImageAnalysis", "ignoreCSSUrl"]) if (f[k]) out[k].push(...f[k]);
    if (f.css) out.css += f.css;
  }
  const drop = new Set(fixes.filter((f) => f.uninvert && f.re.some((re) => re.test(key))).flatMap((f) => f.uninvert));
  if (DOCS.test(key)) {
    const paper = DOCS_PAPER[c.docsPaper] || DOCS_PAPER.white;
    paper.uninvert.forEach((sel) => drop.add(sel));
    out.css += "\n" + paper.css;
  }
  out.invert = out.invert.filter((s) => !drop.has(s));
  return out;
}

const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; } };
// Site setting for host, inherited from a parent domain ("google.com" covers "mail.google.com").
// Built-in site defaults. Sheets/Slides paint on <canvas>, which dynamic mode cannot recolor, so they use the filter.
// Sites with their own dark theme behind a body class: Automatic switches that on instead of repainting the page.
// WaitWell (Ionic): Dark Reader cannot reach its shadow-DOM inputs, so dialogs came out light-gray text on white.
// css: small fixes on top of the site's own dark theme (its brand navy is unreadable on black).
const NATIVE_DARK = {
  "app.waitwell.us": { cls: "dark", css: `
body.dark { --ion-color-primary: #7b82ff !important; --ion-color-primary-rgb: 123,130,255 !important; --ion-color-primary-contrast: #0d0f2e !important;
  --ion-color-primary-contrast-rgb: 13,15,46 !important; --ion-color-primary-shade: #6c72e0 !important; --ion-color-primary-tint: #888fff !important; }
body.dark img.header-logo, body.dark img.logo-prod { background: #f5f5f7 !important; border-radius: 8px !important; padding: 4px 6px !important; }
body.dark app-lang-picker ion-text, body.dark app-lang-picker a { color: #9aa0ff !important; }` },
};
const nativeFor = (host) => { for (let h = host; h; h = h.slice(h.indexOf(".") + 1 || h.length)) if (NATIVE_DARK[h]) return NATIVE_DARK[h]; return null; };
const nativeClass = (host) => (nativeFor(host) || {}).cls || "";
const SITE_DEFAULTS = { "sheets.google.com": "filter", "slides.google.com": "filter" };
const siteMode = (c, host) => { for (let h = host; h; h = h.slice(h.indexOf(".") + 1 || h.length)) if (c.sites[h]) return c.sites[h]; return SITE_DEFAULTS[host] || "auto"; };
const web = (url) => /^https?:/.test(url || "");

// What a frame gets: "theme", "dark", "filter" or "none". The setting is the top site's; the theme is the frame's own.
function plan(c, top, url) {
  const set = siteMode(c, hostOf(top)), all = matching(url), themes = all.filter((s) => !UTIL.test(s.n));
  if (!c.enabled || set === "off") return { kind: "none", set, all, themes: [] };
  if (set === "filter") return { kind: "filter", set, all, themes: [] };
  // Docs "dark page": invert the whole tab. Under Dark Reader Docs draws its text light, so inverting only the page
  // canvas gave dark text on a dark page (checked in his Zen 2026-11-25).
  if (c.docsPaper === "dark" && (set === "auto" || set === "dark") && isDocs(top)) return { kind: "filter", set, all, themes: [] };
  if (set === "dark") return { kind: "dark", set, all, themes: [] };
  if (set === "theme" && themes.length) return { kind: "theme", set, all, themes };
  const own = themes.filter((s) => OWN.test(s.n));
  return own.length ? { kind: "theme", set, all, themes: own } : { kind: "dark", set, all, themes: [] };
}

async function clear(tabId) {
  for (const [k, codes] of applied) {
    if (!k.startsWith(tabId + ":")) continue;
    const frameId = +k.split(":")[1];
    for (const code of codes) await browser.tabs.removeCSS(tabId, { code, frameId, cssOrigin: "author" }).catch(() => {});
    applied.delete(k);
  }
  status.delete(tabId);
}

async function apply(tabId, frameId, url) {
  if (!web(url)) return;
  await load();
  const c = await cfg(), top = frameId === 0 ? url : topUrl.get(tabId) || url, host = hostOf(url);
  const p = plan(c, top, url), codes = [];
  const utils = p.kind === "none" ? [] : p.all.filter((s) => UTIL.test(s.n));
  if (p.themes.length || utils.length) codes.push([...p.themes, ...utils].sort((a, b) => a.i - b.i).map((s) => s.c).join("\n"));
  if (p.kind === "filter" && frameId === 0) codes.push(filterCss(lookFor(c, hostOf(top)), host));
  if (p.kind === "dark" && p.set === "auto" && nativeFor(host)?.css) codes.push(nativeFor(host).css);
  if (p.kind === "theme" && visitedCss(host)) codes.push(visitedCss(host));
  if (frameId === 0) mark(tabId, p.kind);
  if (frameId === 0) status.set(tabId, { kind: p.kind, set: p.set, names: [...new Set(p.themes.map((s) => s.n))], hasTheme: p.all.some((s) => !UTIL.test(s.n) && !OWN.test(s.n)) });
  applied.set(tabId + ":" + frameId, codes);
  for (const code of codes) await browser.tabs.insertCSS(tabId, { code, frameId, runAt: "document_start", cssOrigin: "author" }).catch(() => {});
}

const mark = (tabId, kind) => browser.tabs.executeScript(tabId, { code: `document.documentElement && (document.documentElement.dataset.cubitTheme = ${JSON.stringify(kind)})`, runAt: "document_start" }).catch(() => {});

async function refresh(tabId) {
  await clear(tabId);
  const tab = await browser.tabs.get(tabId);
  topUrl.set(tabId, tab.url);
  const frames = (await browser.webNavigation.getAllFrames({ tabId }).catch(() => [])) || [];
  for (const f of frames.sort((a, b) => a.frameId - b.frameId)) await apply(tabId, f.frameId, f.url);
  if (!frames.length) await apply(tabId, 0, tab.url);
  browser.tabs.sendMessage(tabId, { type: "zt-refresh" }).catch(() => {}); // every frame's dark.js asks for its config again
}
const refreshAll = async (only) => { for (const t of await browser.tabs.query({})) if (web(t.url) && (!only || only(t))) refresh(t.id); };

browser.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId === 0) { topUrl.set(d.tabId, d.url); nativeDark.delete(d.tabId); clear(d.tabId).then(() => apply(d.tabId, 0, d.url)); }
  else apply(d.tabId, d.frameId, d.url);
});
browser.tabs.onRemoved.addListener((id) => { topUrl.delete(id); nativeDark.delete(id); clear(id); });

async function setSite(host, mode) {
  const c = await cfg(), sites = { ...c.sites };
  // Clear the setting on this host and any parent domain that would otherwise still apply.
  for (let h = host; h; h = h.slice(h.indexOf(".") + 1 || h.length)) delete sites[h];
  if (mode !== "auto" || SITE_DEFAULTS[host]) sites[host] = mode; // "auto" is stored only where it overrides a default
  await browser.storage.local.set({ sites });
  await refreshAll((t) => { const h = hostOf(t.url); return h === host || h.endsWith("." + host) || host.endsWith("." + h); });
}

// Chromium messages are JSON: an ArrayBuffer arrives as {}, so stylesheets and images travel as base64.
function base64(buffer) {
  const bytes = new Uint8Array(buffer);
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

browser.runtime.onMessage.addListener(async (m, sender) => {
  if (m.type === "config" && sender.tab) {
    await load();
    const c = await cfg(), top = topUrl.get(sender.tab.id) || sender.tab.url;
    const p = plan(c, top, m.url);
    if (p.kind !== "dark" || !web(m.url)) return { dynamic: false };
    const cls = p.set === "auto" && nativeClass(hostOf(m.url));
    if (cls) return { dynamic: false, bodyClass: cls };
    // Auto mode leaves already-dark pages (and their frames) alone unless override is on; Dark always applies.
    const detect = p.set === "auto" && !c.override;
    if (detect && nativeDark.has(sender.tab.id)) return { dynamic: false };
    return { dynamic: true, detect, theme: drTheme(lookFor(c, hostOf(top))), fix: fixFor(m.url, c) };
  }
  if (m.type === "fetch") {
    if (!web(m.url)) return null;
    const r = await fetch(m.url, { credentials: "omit" }).catch(() => null);
    return r && r.ok ? { body: base64(await r.arrayBuffer()), type: r.headers.get("content-type") || "" } : null;
  }
  if (m.type === "pageDark" && sender.tab) {
    nativeDark.add(sender.tab.id);
    mark(sender.tab.id, "native");
    browser.tabs.sendMessage(sender.tab.id, { type: "zt-refresh" }).catch(() => {}); // frames follow the top page
    return;
  }
  if (m.type === "state") {
    const c = await cfg();
    const host = hostOf(m.url);
    return { host, web: web(m.url), enabled: c.enabled, override: c.override, theme: lookFor(c, host), global: { ...LOOK, ...c.theme },
      siteLook: !!c.siteTheme[host], sites: c.sites, ...(status.get(m.tabId) || {}), wasDark: nativeDark.has(m.tabId), set: siteMode(c, host),
      docs: web(m.url) && DOCS.test(new URL(m.url).hostname + new URL(m.url).pathname), docsPaper: c.docsPaper };
  }
  if (m.type === "setSite") return setSite(hostOf(m.url), m.mode);
  if (m.type === "setGlobal") { await browser.storage.local.set({ [m.key]: m.value }); return refreshAll(); }
  // scope "site": the look for this host only (null clears it); otherwise the look for every site.
  if (m.type === "setTheme") {
    const c = await cfg(), host = hostOf(m.url || "");
    if (m.scope === "site" && host) {
      const siteTheme = { ...c.siteTheme };
      if (m.theme) siteTheme[host] = m.theme; else delete siteTheme[host];
      await browser.storage.local.set({ siteTheme });
      return refreshAll((t) => hostOf(t.url) === host && ["dark", "filter"].includes(status.get(t.id)?.kind));
    }
    await browser.storage.local.set({ theme: m.theme });
    return refreshAll((t) => ["dark", "filter"].includes(status.get(t.id)?.kind));
  }
  if (m.type === "setDocsPaper") {
    await browser.storage.local.set({ docsPaper: m.paper });
    return refreshAll((t) => DOCS.test(hostOf(t.url) + new URL(t.url).pathname));
  }
});

browser.commands.onCommand.addListener(async (c) => {
  if (c !== "toggle_site") return;
  const [t] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!t || !web(t.url)) return;
  setSite(hostOf(t.url), siteMode(await cfg(), hostOf(t.url)) === "off" ? "auto" : "off");
});

// One-time move from the old lists: off -> "off", simple (plain dark on a themed site) -> "dark".
browser.storage.local.get(["off", "simple", "sites"]).then(async ({ off = [], simple = [], sites = {} }) => {
  if (!off.length && !simple.length) return;
  for (const h of simple) sites[h] = "dark";
  for (const h of off) sites[h] = "off";
  await browser.storage.local.set({ sites });
  await browser.storage.local.remove(["off", "simple"]);
}).then(() => browser.storage.local.get({ sites: {}, offReset: false })).then(async ({ sites, offReset }) => {
  // One time (0.2.1): every site switched off so far was a workaround for the old invert dark mode, which
  // Dark Reader's engine replaced. Turn them back to auto; the old list stays in sitesBackup.
  if (offReset) return;
  const kept = Object.fromEntries(Object.entries(sites).filter(([, m]) => m !== "off"));
  await browser.storage.local.set({ sites: kept, sitesBackup: sites, offReset: true });
  refreshAll();
});
load();
