const $ = (id) => document.getElementById(id);
const SLIDERS = ["brightness", "contrast", "sepia", "grayscale"];
const LOOK = { brightness: 100, contrast: 100, sepia: 0, grayscale: 0, bg: "#1F1F1F", text: "#ECECEC" };
const BGS = [["#1F1F1F", "Dark gray"], ["#000000", "Black"], ["#181A1F", "Blue gray"], ["#22201C", "Warm"], ["#2A2A2E", "Soft gray"]];
const TEXTS = [["#ECECEC", "White"], ["#C8C8C8", "Soft gray"], ["#E6DAC4", "Warm"]];
const MODE = { auto: "Auto", dark: "Dark", theme: "Styled", filter: "Invert", off: "Off" };
const PAPER = { white: "Google's white page with black text.", dim: "A soft gray, slightly warm page. Easier on the eyes at night.", dark: "Dark page with light text. Images in the document are inverted too." };
const send = (m) => browser.runtime.sendMessage(m);
const pretty = (names) => names.map((n) => n.replace(/ \(the user\)$/, "").replace(/^Cubit /, "")).join(", ");
let tab, s, scope = "all";

// One line, plain words: what this page looks like right now.
function status() {
  if (!s.enabled) return ["", "Off everywhere"];
  if (!s.web) return ["", "Websites only"];
  if (s.kind === "none") return ["", "Off here"];
  if (s.kind === "theme") return ["on", (s.set === "theme" ? "Styled: " : "Your style: ") + pretty(s.names)];
  if (s.kind === "filter") return ["on", "Inverted"];
  if (s.wasDark) return ["native", "Already dark"];
  return ["on", "Dark mode on"];
}
function describe(mode) {
  if (mode === "auto") return s.set === "auto" && s.kind === "theme" ? "Uses your own style for this site." : "Dark mode, unless the site is already dark.";
  if (mode === "theme") return s.hasTheme ? "Catppuccin color theme made for this site." : "No color theme exists for this site.";
  return { dark: "Always dark, even over the site's own dark mode.", filter: "Simple color flip. Use it if dark mode breaks the page.", off: "Shows the site exactly as it is." }[mode];
}
const look = () => (scope === "site" ? s.theme : s.global);

function swatches(el, list, key) {
  el.replaceChildren(...list.map(([c, name]) => {
    const b = document.createElement("button");
    b.className = "sw-c"; b.style.background = c; b.title = name; b.setAttribute("aria-label", name); b.dataset.c = c;
    b.addEventListener("click", () => setLook({ [key]: c }));
    return b;
  }));
}
swatches($("bgs"), BGS, "bg");
swatches($("texts"), TEXTS, "text");

function renderLook() {
  const t = { ...LOOK, ...look() };
  for (const k of SLIDERS) { $(k).value = t[k]; $(k).nextElementSibling.value = t[k] + "%"; }
  for (const b of $("bgs").children) b.setAttribute("aria-pressed", String(b.dataset.c.toLowerCase() === t.bg.toLowerCase()));
  for (const b of $("texts").children) b.setAttribute("aria-pressed", String(b.dataset.c.toLowerCase() === t.text.toLowerCase()));
  for (const b of document.querySelectorAll("[data-scope]")) b.setAttribute("aria-checked", String(b.dataset.scope === scope));
  $("scopeNote").textContent = scope === "site" ? "Only this site" : (s.siteLook ? "This site has its own look" : "Every site");
  $("reset").textContent = scope === "site" && s.siteLook ? "Clear" : "Reset";
  $("reset").title = scope === "site" && s.siteLook ? "This site goes back to the all-sites look" : "Back to the default look";
  for (const b of document.querySelectorAll("[data-scope=site]")) b.disabled = !s.web;
}

function render() {
  $("enabled").checked = s.enabled; $("override").checked = s.override;
  const [cls, text] = status();
  $("status").className = "pill " + ({ on: "ok", native: "warn" }[cls] || ""); $("statusText").textContent = text;
  $("host").textContent = s.web ? s.host : "This page";
  $("sitecard").classList.toggle("off", !s.web || !s.enabled);
  $("tune").classList.toggle("off", !s.enabled);
  $("modeDesc").textContent = describe(s.set);
  for (const b of document.querySelectorAll(".opt")) {
    b.setAttribute("aria-checked", b.dataset.mode === s.set);
    b.setAttribute("aria-disabled", b.dataset.mode === "theme" && !s.hasTheme);
  }
  $("paper").hidden = !s.docs;
  for (const b of document.querySelectorAll("[data-paper]")) b.setAttribute("aria-checked", String(b.dataset.paper === s.docsPaper));
  $("paperDesc").textContent = PAPER[s.docsPaper] || PAPER.white;
  renderLook();
  renderSites();
}

function renderSites() {
  const rows = Object.entries(s.sites || {}).sort(([a], [b]) => a.localeCompare(b));
  $("changed").hidden = !rows.length;
  $("changedLabel").textContent = `Sites you changed (${rows.length})`;
  $("list").replaceChildren(...rows.map(([host, mode]) => {
    const row = document.createElement("div"); row.className = "site";
    const name = document.createElement("span"); name.className = "h"; name.textContent = host;
    const m = document.createElement("span"); m.className = "m"; m.textContent = MODE[mode] || mode;
    const reset = document.createElement("button"); reset.className = "link"; reset.textContent = "Reset";
    reset.title = "Back to Auto for " + host;
    reset.addEventListener("click", async () => { await send({ type: "setSite", url: "https://" + host + "/", mode: "auto" }); load(); });
    row.append(name, m, reset); return row;
  }));
}

async function load() {
  [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  s = await send({ type: "state", tabId: tab.id, url: tab.url });
  if (!load.done) { scope = s.web ? "site" : "all"; load.done = true; }
  render();
  loadDocs();
}

const CHAT = /^(chatgpt\.com|chat\.openai\.com|claude\.ai|gemini\.google\.com)$/;
const DOCS_ON = `(() => { try { return (JSON.parse(localStorage.getItem("cubit-docs")) || {}).enabled === true; } catch (_) { return false; } })()`;
const inPage = (code) => new Promise((done) => {
  try { chrome.tabs.executeScript(tab.id, { code }, (r) => done(chrome.runtime.lastError || !r ? null : r[0])); } catch (_) { done(null); }
});
async function loadDocs() {
  let host = "";
  try { const u = new URL(tab.url); if (u.protocol === "https:") host = u.hostname; } catch (_) {}
  if (!CHAT.test(host)) return;
  const on = await inPage(DOCS_ON);
  if (on === null) return;
  $("docsgroup").hidden = false;
  $("docs").checked = on;
}
$("docs").addEventListener("change", async () => {
  await inPage(`document.dispatchEvent(new CustomEvent("cubit-docs-toggle"))`);
  setTimeout(async () => { const on = await inPage(DOCS_ON); if (on !== null) $("docs").checked = on; }, 150);
});

// Sliders preview while dragging (debounced) and save on release.
let timer = 0;
function setLook(patch, now = true) {
  const t = { ...LOOK, ...look(), ...patch };
  if (scope === "site") { s.theme = t; s.siteLook = true; } else { s.global = t; if (!s.siteLook) s.theme = t; }
  renderLook();
  clearTimeout(timer);
  const go = () => send({ type: "setTheme", theme: t, scope, url: tab.url });
  if (now) go(); else timer = setTimeout(go, 250);
}
for (const k of SLIDERS) {
  $(k).addEventListener("input", () => setLook({ [k]: +$(k).value }, false));
  $(k).addEventListener("change", () => setLook({ [k]: +$(k).value }));
}
for (const b of document.querySelectorAll("[data-scope]")) b.addEventListener("click", () => { if (!b.disabled) { scope = b.dataset.scope; renderLook(); } });
$("reset").addEventListener("click", async () => {
  if (scope === "site") { await send({ type: "setTheme", theme: null, scope: "site", url: tab.url }); scope = "all"; return load(); }
  setLook({ ...LOOK });
});

for (const b of document.querySelectorAll(".opt")) {
  b.addEventListener("mouseenter", () => s && ($("modeDesc").textContent = describe(b.dataset.mode)));
  b.addEventListener("mouseleave", () => s && ($("modeDesc").textContent = describe(s.set)));
  b.addEventListener("click", async () => {
    s.set = b.dataset.mode; render();
    await send({ type: "setSite", tabId: tab.id, url: tab.url, mode: b.dataset.mode });
    setTimeout(load, 400); // the status line updates once the page reports back
  });
}
for (const b of document.querySelectorAll("[data-paper]")) b.addEventListener("click", async () => {
  s.docsPaper = b.dataset.paper; render();
  await send({ type: "setDocsPaper", paper: b.dataset.paper });
});
for (const k of ["enabled", "override"]) $(k).addEventListener("change", async (e) => { await send({ type: "setGlobal", key: k, value: e.target.checked }); setTimeout(load, 400); });
load();
addEventListener("keydown", (event) => { if (event.key === "Escape") window.close(); });
