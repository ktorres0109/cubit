"use strict";
const $ = (id) => document.getElementById(id);
const TIME_FMT = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const fmtTime = (ms) => TIME_FMT.format(new Date(ms)).replace(":00", "").replace(" ", "").toLowerCase();

// ── Clock & greeting ─────────────────────────────────────
const AR = ["٠","١","٢","٣","٤","٥","٦","٧","٨","٩"];
const toAr = (n) => String(n).padStart(2, "0").replace(/\d/g, (d) => AR[+d]);
const greet = (h) => (h < 5 ? "Up late?" : h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : h < 21 ? "Good evening" : "Good night, the user");
const partOf = (h) => (h < 5 || h >= 21 ? "night" : h < 9 ? "dawn" : h < 17 ? "day" : "dusk");
const DATE_FMT = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });

// True when the data stamped `ts` is older than `ms`; every new tab would otherwise respawn the native helper.
const older = (ts, ms) => !(Date.now() - ts < ms);
const stamp = (k) => Number(localStorage.getItem(k)) || 0;

function tick() {
  if (document.hidden) return;
  const now = new Date();
  $("greeting").textContent = greet(now.getHours());
  document.body.dataset.part = partOf(now.getHours());
  $("date").textContent = DATE_FMT.format(now);
  $("clock").textContent = toAr(now.getHours()) + ":" + toAr(now.getMinutes()) + ":" + toAr(now.getSeconds());
}
tick();
setInterval(tick, 1000);
document.addEventListener("visibilitychange", tick);

// ── Weather (open-meteo, no key) ─────────────────────────
const LAT = 51.4779, LON = 0.0;
const WMO = {
  0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Cloudy", 45: "Fog", 48: "Fog",
  51: "Drizzle", 53: "Drizzle", 55: "Drizzle", 56: "Freezing drizzle", 57: "Freezing drizzle",
  61: "Rain", 63: "Rain", 65: "Heavy rain", 66: "Freezing rain", 67: "Freezing rain",
  71: "Snow", 73: "Snow", 75: "Heavy snow", 77: "Snow", 80: "Showers", 81: "Showers", 82: "Heavy showers",
  85: "Snow showers", 86: "Snow showers", 95: "Thunderstorm", 96: "Thunderstorm", 99: "Thunderstorm",
};
async function fetchWeather() {
  const el = $("weather");
  try {
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&current=temperature_2m,weathercode&temperature_unit=fahrenheit&timezone=auto`);
    const d = await r.json();
    const text = `${WMO[d.current.weathercode] || "Clear"} ${Math.round(d.current.temperature_2m)}°`;
    el.textContent = text;
    localStorage.setItem("wthr_cache", JSON.stringify({ text, ts: Date.now() }));
  } catch {
    if (!el.textContent) el.textContent = "Weather unavailable";
  }
}
function initWeather() {
  let wc = null;
  try { wc = JSON.parse(localStorage.getItem("wthr_cache")); } catch {}
  if (wc && Date.now() - wc.ts < 1800000) $("weather").textContent = wc.text;
  else fetchWeather();
}
initWeather();
$("weather").addEventListener("click", () => { localStorage.removeItem("wthr_cache"); fetchWeather(); });

let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2200);
}

// ── Notes ────────────────────────────────────────────────
const SK = "stickies_v3";
let notes = [];
const saveNotes = () => localStorage.setItem(SK, JSON.stringify(notes));

const ALLOWED = new Set(["B","STRONG","I","EM","U","UL","OL","LI","BR","DIV","P","SPAN","A"]);
function cleanHtml(html) {
  const doc = new DOMParser().parseFromString("<body>" + String(html || "") + "</body>", "text/html");
  const walk = (node) => {
    [...node.children].forEach((el) => {
      if (/^(SCRIPT|STYLE|IFRAME|OBJECT|EMBED|TEMPLATE|NOSCRIPT)$/.test(el.tagName)) { el.remove(); return; }
      if (!ALLOWED.has(el.tagName)) { el.replaceWith(...el.childNodes); return; }
      [...el.attributes].forEach((a) => {
        if (!(el.tagName === "A" && a.name === "href" && /^https?:/i.test(a.value)) && !(a.name === "style" && /^text-align:\s*center;?$/i.test(a.value))) el.removeAttribute(a.name);
      });
      walk(el);
    });
  };
  // unwrap disallowed elements repeatedly until stable
  for (let i = 0; i < 5; i++) walk(doc.body);
  return doc.body.innerHTML;
}

function loadNotes() {
  const old = localStorage.getItem("stickies_v2");
  if (old && !localStorage.getItem(SK)) localStorage.setItem(SK, old);
  try { notes = JSON.parse(localStorage.getItem(SK)) || []; } catch { notes = []; }
  if (!Array.isArray(notes)) notes = [];
  notes.forEach(renderNote);
}
function createNote(x, y) {
  const n = { id: Date.now().toString(), x, y, html: "", minimized: false };
  notes.push(n); saveNotes(); renderNote(n);
}
const byId = (id) => notes.find((n) => n.id === id);

function renderNote(note) {
  const el = document.createElement("div");
  el.className = "sticky" + (note.minimized ? " minimized" : "");
  el.style.left = Math.max(0, Math.min(window.innerWidth - 80, note.x)) + "px";
  el.style.top = Math.max(0, Math.min(window.innerHeight - 40, note.y)) + "px";

  const header = document.createElement("div");
  header.className = "sticky-header";
  const title = document.createElement("span");
  title.className = "sticky-title"; title.textContent = "Note";
  const min = document.createElement("button");
  min.type = "button"; min.className = "sticky-btn"; min.textContent = "–"; min.title = "Minimize"; min.setAttribute("aria-label", "Minimize note");
  const del = document.createElement("button");
  del.type = "button"; del.className = "sticky-btn danger"; del.textContent = "✕"; del.title = "Delete"; del.setAttribute("aria-label", "Delete note");
  header.append(title, min, del);

  min.addEventListener("click", () => {
    el.classList.toggle("minimized");
    const n = byId(note.id);
    if (n) { n.minimized = el.classList.contains("minimized"); saveNotes(); }
  });
  let armed = null;
  del.addEventListener("click", () => {
    if (!armed) {
      del.classList.add("confirm"); del.textContent = "Delete?";
      armed = setTimeout(() => { armed = null; del.classList.remove("confirm"); del.textContent = "✕"; }, 2500);
      return;
    }
    clearTimeout(armed);
    notes = notes.filter((n) => n.id !== note.id); saveNotes(); el.remove();
  });

  const body = document.createElement("div");
  body.className = "sticky-body";
  const ed = document.createElement("div");
  ed.className = "sticky-ta"; ed.contentEditable = "true";
  ed.setAttribute("data-placeholder", "Write anything…");
  ed.setAttribute("role", "textbox"); ed.setAttribute("aria-label", "Note");
  ed.innerHTML = cleanHtml(note.html);
  ed.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey)) return;
    const k = e.key.toLowerCase();
    let cmd = null;
    if (e.shiftKey && e.key === "7") cmd = "insertOrderedList";
    else if (e.shiftKey && e.key === "8") cmd = "insertUnorderedList";
    else if (e.shiftKey && k === "e") cmd = "justifyCenter";
    else if (!e.shiftKey && k === "b") cmd = "bold";
    else if (!e.shiftKey && k === "i") cmd = "italic";
    else if (!e.shiftKey && k === "u") cmd = "underline";
    if (cmd) { e.preventDefault(); document.execCommand(cmd); }
  });
  ed.addEventListener("input", () => { const n = byId(note.id); if (n) { n.html = ed.innerHTML; saveNotes(); } });
  ed.addEventListener("paste", (e) => {
    e.preventDefault();
    document.execCommand("insertText", false, (e.clipboardData || window.clipboardData).getData("text/plain"));
  });
  body.appendChild(ed);
  el.append(header, body);
  document.body.appendChild(el);
  if (!note.html) setTimeout(() => ed.focus(), 50);

  header.addEventListener("mousedown", (e) => {
    if (e.target.closest("button")) return;
    e.preventDefault();
    const sl = parseInt(el.style.left) || 0, st = parseInt(el.style.top) || 0, sx = e.clientX, sy = e.clientY;
    el.style.zIndex = 999;
    const mm = (m) => {
      el.style.left = Math.max(0, Math.min(window.innerWidth - 80, sl + m.clientX - sx)) + "px";
      el.style.top = Math.max(0, Math.min(window.innerHeight - 40, st + m.clientY - sy)) + "px";
    };
    const mu = () => {
      el.style.zIndex = 50;
      const n = byId(note.id);
      if (n) { n.x = parseInt(el.style.left); n.y = parseInt(el.style.top); saveNotes(); }
      document.removeEventListener("mousemove", mm); document.removeEventListener("mouseup", mu);
    };
    document.addEventListener("mousemove", mm); document.addEventListener("mouseup", mu);
  });
}
$("add-note-btn").addEventListener("click", () => {
  const off = (notes.length % 8) * 22;
  createNote(Math.round(window.innerWidth * 0.62) + off, Math.round(window.innerHeight * 0.26) + off);
});
loadNotes();


// ── Today (tasks) ────────────────────────────────────────
// Synced with Apple Reminders (your default list) through the native helper in a local folder
// Shows open reminders due today, overdue, or with no date. Without the helper it falls back to local tasks.
// Enter adds a task, clicking the circle checks it off.
const TK = "tasks_v1", RK = "rem_cache_v1", HOST = "com.cubit.reminders";
let tasks = [], synced = false;
const today = () => new Date().toDateString();
const saveTasks = () => { if (!synced) localStorage.setItem(TK, JSON.stringify(tasks)); };
const ask = (msg) => new Promise((res) => {
  try { chrome.runtime.sendNativeMessage(HOST, msg, (r) => res(chrome.runtime.lastError ? { ok: false, error: chrome.runtime.lastError.message } : r || { ok: false })); }
  catch (e) { res({ ok: false, error: String(e) }); }
});
function loadLocal() {
  try { tasks = JSON.parse(localStorage.getItem(TK)) || []; } catch { tasks = []; }
  if (!Array.isArray(tasks)) tasks = [];
  const before = tasks.length;
  tasks = tasks.filter((t) => t && t.text && !(t.done && t.doneOn !== today()));
  if (tasks.length !== before) saveTasks();
}
const endOfDay = () => { const d = new Date(); d.setHours(23, 59, 59, 999); return d.getTime(); };
function fromReminders(r) {
  const eod = endOfDay();
  const items = r.items.filter((i) => i.due === null || i.due <= eod)
    .sort((x, y) => (x.due ?? Infinity) - (y.due ?? Infinity));
  return items.map((i) => ({ id: i.id, text: i.name, done: false, due: i.due, overdue: i.due !== null && i.due < new Date().setHours(0, 0, 0, 0) }));
}
async function syncReminders() {
  const r = await ask({ op: "list" });
  if (!r.ok) { if (!synced) { $("today-title").textContent = "Today"; } return false; }
  if (!synced) { // first sync: move any local tasks into Reminders once
    synced = true;
    const local = (() => { try { return JSON.parse(localStorage.getItem(TK)) || []; } catch { return []; } })().filter((t) => t && t.text && !t.done);
    if (local.length) { for (const t of local) await ask({ op: "add", name: t.text }); localStorage.removeItem(TK); return syncReminders(); }
  }
  const doneHere = new Set(tasks.filter((t) => t.done).map((t) => t.id));
  localStorage.setItem("rem_ts", Date.now());
  tasks = fromReminders(r).concat(tasks.filter((t) => t.done && doneHere.has(t.id)));
  localStorage.setItem(RK, JSON.stringify({ list: r.list, tasks: tasks.filter((t) => !t.done) }));
  $("today-title").textContent = r.list;
  renderTasks();
  return true;
}
function renderTasks() {
  const ul = $("task-list");
  ul.textContent = "";
  tasks.forEach((t) => {
    const li = document.createElement("li");
    li.className = "task" + (t.done ? " done" : "") + (t.overdue ? " overdue" : "");
    const chk = document.createElement("button");
    chk.type = "button"; chk.className = "task-check"; chk.setAttribute("aria-label", t.done ? "Mark not done" : "Mark done");
    chk.addEventListener("click", async () => {
      t.done = !t.done; t.doneOn = t.done ? today() : null; saveTasks(); renderTasks();
      if (synced) { const r = await ask({ op: "complete", id: t.id, done: t.done }); if (!r.ok) { t.done = !t.done; renderTasks(); toast("Couldn't update Reminders"); } else syncReminders(); }
    });
    const txt = document.createElement("span");
    txt.className = "task-text"; txt.textContent = t.text;
    li.append(chk, txt);
    if (t.due) { const d = new Date(t.due); if (d.getHours() || d.getMinutes()) { const w = document.createElement("span"); w.className = "task-when"; w.textContent = t.overdue ? "overdue" : fmtTime(t.due); li.append(w); } else if (t.overdue) { const w = document.createElement("span"); w.className = "task-when"; w.textContent = "overdue"; li.append(w); } }
    if (!synced) {
      const del = document.createElement("button");
      del.type = "button"; del.className = "task-del"; del.textContent = "✕"; del.setAttribute("aria-label", "Remove task");
      del.addEventListener("click", () => { tasks = tasks.filter((x) => x !== t); saveTasks(); renderTasks(); });
      li.append(del);
    }
    ul.appendChild(li);
  });
}
$("task-input").addEventListener("keydown", async (e) => {
  if (e.key !== "Enter") return;
  const input = e.target, text = input.value.trim();
  if (!text) return;
  input.value = "";
  if (synced) {
    tasks.push({ id: "pending-" + Date.now(), text, done: false }); renderTasks();
    const r = await ask({ op: "add", name: text });
    if (!r.ok) toast("Couldn't add to Reminders");
    syncReminders();
  } else { tasks.push({ id: Date.now().toString(), text, done: false }); saveTasks(); renderTasks(); }
});
(function initTasks() {
  let cache = null;
  try { cache = JSON.parse(localStorage.getItem(RK)); } catch {}
  if (cache && Array.isArray(cache.tasks)) { synced = true; tasks = cache.tasks; $("today-title").textContent = cache.list; }
  else loadLocal();
  renderTasks();
  const refresh = () => { if (!document.hidden && (!cache || older(stamp("rem_ts"), 60000))) syncReminders(); };
  refresh();
  document.addEventListener("visibilitychange", refresh);
})();

// ── Schedule (Calendar via the same helper) ──────────────
const EK = "events_cache_v1";
let events = [];
const mins = (ms) => Math.round((ms - Date.now()) / 60000);
const inLabel = (m) => (m < 60 ? `in ${m} min` : `in ${Math.floor(m / 60)} h${m % 60 ? " " + (m % 60) + " min" : ""}`);
const gcalDay = (ms) => { const d = new Date(ms); return `https://calendar.google.com/calendar/u/0/r/day/${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; };
function renderTomorrow() {
  const box = $("tomorrow"); box.textContent = "";
  const timed = tomorrow.filter((e) => !e.allDay).slice(0, 3);
  box.hidden = !timed.length;
  if (!timed.length) return;
  const h = document.createElement("h3"); h.textContent = "Tomorrow"; box.append(h);
  timed.forEach((e) => {
    const a = document.createElement("a"); a.className = "event small"; a.href = gcalDay(e.start);
    const dot = document.createElement("span"); dot.className = "event-dot"; dot.style.background = e.color;
    const time = document.createElement("span"); time.className = "event-time"; time.textContent = fmtTime(e.start);
    const title = document.createElement("span"); title.className = "event-title"; title.textContent = e.title;
    a.append(dot, time, title); box.append(a);
  });
}
function renderEvents() {
  renderTomorrow();
  const ul = $("event-list"); ul.textContent = "";
  $("schedule").hidden = !events.length && !tomorrow.length;
  const now = Date.now();
  const next = events.find((e) => !e.allDay && e.start > now);
  const current = events.find((e) => !e.allDay && e.start <= now && e.end > now);
  events.forEach((e) => {
    const li = document.createElement("li");
    const past = !e.allDay && e.end <= now;
    li.className = "event" + (past ? " past" : "") + (e === current ? " now" : "");
    li.title = [e.calendar, e.location].filter(Boolean).join(" · ");
    const dot = document.createElement("span"); dot.className = "event-dot"; dot.style.background = e.color;
    const time = document.createElement("span"); time.className = "event-time";
    time.textContent = e.allDay ? "all day" : fmtTime(e.start);
    const title = document.createElement("span"); title.className = "event-title"; title.textContent = e.title;
    li.append(dot, time, title);
    li.addEventListener("click", (ev) => { if (!ev.target.closest("a")) location.href = gcalDay(e.start); });
    if (e === current) { const t = document.createElement("span"); t.className = "event-tag"; t.textContent = "now"; li.append(t); }
    else if (e === next && mins(e.start) <= 90) { const t = document.createElement("span"); t.className = "event-tag"; t.textContent = inLabel(mins(e.start)); li.append(t); }
    if (e.link && !past) { const a = document.createElement("a"); a.className = "event-join"; a.href = e.link; a.textContent = "Join"; li.append(a); }
    ul.appendChild(li);
  });
  const up = $("next-up");
  if (current) { up.textContent = `${current.title} · until ${fmtTime(current.end)}`; up.hidden = false; }
  else if (next) { const m = mins(next.start); up.textContent = `Next: ${next.title} ${m <= 120 ? inLabel(m) : "at " + fmtTime(next.start)}`; up.hidden = false; }
  else up.hidden = true;
  const soon = current || (next && mins(next.start) <= 15 ? next : null);
  if (soon && soon.link && /^https:\/\//.test(soon.link)) { const a = document.createElement("a"); a.className = "next-join"; a.href = soon.link; a.textContent = "Join"; up.append(" ", a); }
}
let tomorrow = [];
async function syncEvents() {
  const r = await ask({ op: "events", days: 2 });
  if (!r.ok) return;
  const mid = new Date(); mid.setHours(24, 0, 0, 0);
  events = r.items.filter((e) => e.start < mid.getTime() && !(e.allDay && e.start >= mid.getTime()));
  tomorrow = r.items.filter((e) => e.start >= mid.getTime());
  localStorage.setItem("events_ts", Date.now());
  localStorage.setItem("events_tomorrow_v1", JSON.stringify({ day: today(), tomorrow }));
  localStorage.setItem(EK, JSON.stringify({ day: today(), events }));
  renderEvents();
}
(function initEvents() {
  try { const c = JSON.parse(localStorage.getItem(EK)); if (c && c.day === today()) events = c.events; } catch {}
  try { const c = JSON.parse(localStorage.getItem("events_tomorrow_v1")); if (c && c.day === today()) tomorrow = c.tomorrow; } catch {}
  renderEvents();
  let cached = false;
  try { cached = JSON.parse(localStorage.getItem(EK)).day === today(); } catch {}
  const refresh = () => { if (!document.hidden && (!cached || older(stamp("events_ts"), 60000))) { cached = true; syncEvents(); } };
  refresh();
  setInterval(() => { if (!document.hidden) renderEvents(); }, 30000); // keep "now"/"in N min" fresh
  setInterval(refresh, 5 * 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) renderEvents(); refresh(); });
})();

// ── Recently closed (chrome.sessions) ────────────────────
async function renderRecent() {
  const box = $("recent-list");
  box.textContent = "";
  let items = [];
  try { items = (await browser.sessions.getRecentlyClosed({ maxResults: 10 })) || []; } catch {}
  const shown = [];
  for (const it of items) {
    if (it.tab && /^https?:/.test(it.tab.url || "")) shown.push({ id: it.tab.sessionId, title: it.tab.title || it.tab.url, url: it.tab.url, icon: it.tab.favIconUrl });
    else if (it.window) shown.push({ id: it.window.sessionId, title: `Window (${it.window.tabs.length} tabs)`, url: null });
    if (shown.length === 5) break;
  }
  $("recent").hidden = !shown.length;
  shown.forEach((s) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "recent-item"; b.title = s.url || s.title;
    if (s.icon) { const img = document.createElement("img"); img.alt = ""; img.src = s.icon; b.appendChild(img); }
    const span = document.createElement("span"); span.textContent = s.title;
    b.appendChild(span);
    b.addEventListener("click", () => browser.sessions.restore(s.id));
    box.appendChild(b);
  });
}
renderRecent();
browser.sessions.onChanged.addListener(renderRecent);

// ── Export / import (notes + tasks) ──────────────────────
$("export-btn").addEventListener("click", () => {
  const data = { app: "cubit-newtab", version: 3, notes, tasks };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  a.download = "newtab-backup.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast("Backup downloaded");
});
$("import-btn").addEventListener("click", () => $("import-file").click());
$("import-file").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (Array.isArray(d.notes)) {
      document.querySelectorAll(".sticky").forEach((n) => n.remove());
      notes = d.notes.filter((n) => n && n.id).map((n) => ({ id: String(n.id), x: +n.x || 100, y: +n.y || 100, html: cleanHtml(n.html), minimized: !!n.minimized }));
      saveNotes(); notes.forEach(renderNote);
    }
    if (Array.isArray(d.tasks) && !synced) {
      tasks = d.tasks.filter((t) => t && t.text).map((t) => ({ id: String(t.id || Date.now()), text: String(t.text), done: !!t.done, doneOn: t.doneOn || null }));
      saveTasks(); renderTasks();
    }
    toast("Imported");
  } catch { toast("That file isn't a valid backup"); }
});

// ── Centered search: URLs open directly, anything else goes to Zen's default search engine ──
$("search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $("search").value.trim();
  if (!q) return;
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(q) || /^https?:\/\//.test(q)) browser.tabs.update({ url: /^https?:/.test(q) ? q : "https://" + q });
  else browser.search.search({ query: q, disposition: "CURRENT_TAB" });
});

// ── Insights: health + Spotify from the a local dashboard (Tailscale only; hidden when unreachable) ──
(function insights() {
  const IK = "insights_cache_v1", URL_ = "http://127.0.0.1:9/data.json";
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const med = (rows, k) => { const v = rows.map((r) => r[k]).filter((x) => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
  const HEART = "M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z";
  const MUSIC = "M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zm10-2a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z";
  function heading(text, path) {
    const NS = "http://www.w3.org/2000/svg", h = el("h2");
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", "13"); svg.setAttribute("height", "13");
    const p = document.createElementNS(NS, "path");
    p.setAttribute("d", path); p.setAttribute("fill", "none"); p.setAttribute("stroke", "currentColor");
    p.setAttribute("stroke-width", "2"); p.setAttribute("stroke-linecap", "round"); p.setAttribute("stroke-linejoin", "round");
    svg.appendChild(p); h.append(svg, text);
    return h;
  }
  function spark(rows, k) {
    const NS = "http://www.w3.org/2000/svg", W = 100, H = 22, n = rows.length;
    const pts = rows.map((r, i) => [i, r[k]]).filter((p) => p[1] != null);
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("preserveAspectRatio", "none");
    if (pts.length < 2) return svg;
    const lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1])), span = hi - lo || 1;
    const line = document.createElementNS(NS, "polyline");
    line.setAttribute("points", pts.map((p) => `${(p[0] * W / (n - 1)).toFixed(1)},${(H - 3 - (H - 6) * (p[1] - lo) / span).toFixed(1)}`).join(" "));
    line.setAttribute("fill", "none"); line.setAttribute("stroke", "#0A84FF"); line.setAttribute("stroke-width", "1.6");
    line.setAttribute("stroke-linejoin", "round"); line.setAttribute("vector-effect", "non-scaling-stroke");
    svg.appendChild(line);
    return svg;
  }
  const METRICS = [["steps", "Steps", (v) => (v >= 1000 ? (v / 1000).toFixed(1) + "k" : String(Math.round(v)))],
    ["sleep", "Sleep", (v) => v.toFixed(1) + "h"], ["resting_hr", "Resting HR", (v) => String(Math.round(v))], ["hrv", "HRV", (v) => String(Math.round(v))]];
  const CLOCK = "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z";
  let screen = null, last = {};
  // Last pushed data is kept so the next New Tab paints it at once; the fresh push replaces it a moment later.
  const cached = (key, raw) => {
    try {
      if (raw) { localStorage.setItem(key, raw); return JSON.parse(raw); }
      return JSON.parse(localStorage.getItem(key) || "null");
    } catch { return null; }
  };
  const readScreen = () => { screen = cached("cubit-screen-cache", document.documentElement.dataset.cubitScreenTime); };
  const spent = (s) => { const m = Math.floor(s / 60); return m < 1 ? "<1m" : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`; };
  function screenBlock() {
    if (!screen || !Array.isArray(screen.sites) || !screen.sites.length) return null;
    const b = el("div", "ins-block card"); b.appendChild(heading(`Screen Time · ${spent(screen.total || 0)}`, CLOCK));
    const top = Math.max(1, ...screen.sites.map((s) => s[1]));
    for (const [site, seconds] of screen.sites.slice(0, 5)) {
      if (typeof site !== "string" || typeof seconds !== "number") continue;
      const r = el("a", "ins-row st-row"); r.href = `https://${site}/`; r.title = `${site}: ${spent(seconds)} today`;
      const bar = el("span", "st-bar"); const fill = el("i"); fill.style.width = `${Math.max(4, Math.round(100 * seconds / top))}%`; bar.appendChild(fill);
      r.append(el("span", "ins-label", site), bar, el("span", "ins-val", spent(seconds)));
      b.appendChild(r);
    }
    return b;
  }
  const SHIELD = "M12 3 19 6v5c0 4.6-3 8.3-7 10-4-1.7-7-5.4-7-10V6z";
  function privacyBlock() {
    const report = cards && cards.privacy;
    if (!report || !(report.total > 0)) return null;
    const b = el("div", "ins-block card");
    b.appendChild(heading(`Privacy Report · ${report.days > 1 ? "this week" : "today"}`, SHIELD));
    const big = el("p", "ins-text"); big.append(el("b", "", report.total.toLocaleString()), " trackers kept from profiling you");
    b.appendChild(big);
    const top = Math.max(1, ...(report.companies || []).map((c) => c[1]));
    for (const [name, n] of (report.companies || []).slice(0, 5)) {
      if (typeof name !== "string" || typeof n !== "number") continue;
      const r = el("div", "ins-row st-row"); r.title = `${name}: ${n} blocked`;
      const bar = el("span", "st-bar"); const fill = el("i"); fill.style.width = `${Math.max(4, Math.round(100 * n / top))}%`; bar.appendChild(fill);
      r.append(el("span", "ins-label", name), bar, el("span", "ins-val", String(n)));
      b.appendChild(r);
    }
    return b;
  }
  document.addEventListener("cubit-screentime", () => { readScreen(); render(last); });
  readScreen();
  let cards = null;
  const readCards = () => { cards = cached("cubit-cards-cache", document.documentElement.dataset.cubitCards); };
  const act = (verb, id) => history.replaceState(null, "", "#cubit-do?" + new URLSearchParams({ do: verb, id: String(id), n: String(Date.now()) }));
  const PLAY = "M8 5v14l11-7z", PAUSE = "M7 5h4v14H7zM13 5h4v14h-4z", SKIP = "M6 5v14l9-7zM17 5h2v14h-2z";
  const BOOK = "M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 21V5", DOWN = "M12 4v11m0 0l-4-4m4 4l4-4M5 20h14";
  const NOTE = "M9 18V6l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zm10-2a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z";
  function iconButton(path, label, onClick, filled) {
    const NS = "http://www.w3.org/2000/svg", b = el("button", "card-btn"); b.type = "button"; b.title = label; b.setAttribute("aria-label", label);
    const svg = document.createElementNS(NS, "svg"); svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", "13"); svg.setAttribute("height", "13");
    const p = document.createElementNS(NS, "path"); p.setAttribute("d", path);
    if (filled) p.setAttribute("fill", "currentColor"); else { p.setAttribute("fill", "none"); p.setAttribute("stroke", "currentColor"); p.setAttribute("stroke-width", "2"); p.setAttribute("stroke-linecap", "round"); p.setAttribute("stroke-linejoin", "round"); }
    svg.appendChild(p); b.appendChild(svg);
    b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); onClick(b); });
    return b;
  }
  function mediaBlock() {
    const list = (cards && Array.isArray(cards.media)) ? cards.media : [];
    if (!list.length) return null;
    const b = el("div", "ins-block card"); b.appendChild(heading("Now Playing", NOTE));
    for (const m of list) {
      const r = el("div", "ins-row card-row"); r.title = `Go to ${m.site}`;
      if (m.icon) { const img = el("img", "card-icon"); img.alt = ""; img.src = m.icon; r.appendChild(img); }
      const text = el("span", "card-text"); text.append(el("span", "card-title", m.title || m.site), el("span", "card-sub", m.site));
      r.appendChild(text);
      let playing = !!m.playing;
      const toggle = iconButton(playing ? PAUSE : PLAY, playing ? "Pause" : "Play", (btn) => {
        act("play", m.id); playing = !playing;
        btn.querySelector("path").setAttribute("d", playing ? PAUSE : PLAY);
        btn.title = playing ? "Pause" : "Play"; btn.setAttribute("aria-label", btn.title);
      }, true);
      r.appendChild(toggle);
      if (m.skip) r.appendChild(iconButton(SKIP, "Next", () => act("skip", m.id), true));
      r.addEventListener("click", () => act("tab", m.id));
      b.appendChild(r);
    }
    return b;
  }
  function readingBlock() {
    const list = (cards && Array.isArray(cards.reading)) ? cards.reading : [];
    if (!list.length) return null;
    const b = el("div", "ins-block card"); b.appendChild(heading("Continue Reading", BOOK));
    for (const item of list) {
      if (!/^https?:\/\//.test(item.url || "")) continue;
      const r = el("a", "ins-row card-row"); r.href = item.url; r.title = item.url;
      const text = el("span", "card-text"); text.append(el("span", "card-title", item.title || item.url), el("span", "card-sub", `${item.kind || "page"} · ${new URL(item.url).hostname.replace(/^www\./, "")}`));
      r.appendChild(text); b.appendChild(r);
    }
    const all = el("a", "card-more", "Open Library"); all.href = "#"; all.addEventListener("click", (e) => { e.preventDefault(); act("library", "all"); });
    b.appendChild(all);
    return b;
  }
  function downloadsBlock() {
    const list = (cards && Array.isArray(cards.downloads)) ? cards.downloads : [];
    if (!list.length) return null;
    const b = el("div", "ins-block card"); b.appendChild(heading("Downloads", DOWN));
    for (const d of list) {
      const r = el("div", "ins-row card-row"); r.title = `Open ${d.name}`;
      const text = el("span", "card-text"); text.append(el("span", "card-title", d.name));
      r.appendChild(text);
      r.appendChild(iconButton("M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z", "Show in Finder", () => act("reveal", d.id)));
      r.addEventListener("click", () => act("open", d.id));
      b.appendChild(r);
    }
    return b;
  }
  function renderLinks() {
    const nav = $("links"); nav.replaceChildren();
    const sites = (cards && Array.isArray(cards.links)) ? cards.links.filter((x) => typeof x === "string" && /^[\w.-]+$/.test(x) && !/^(auth|login|accounts?|sso|signin|oauth|id|search)\./.test(x)) : [];
    for (const site of sites) {
      const a = el("a", "link-tile"); a.href = `https://${site}/`; a.title = site;
      const face = el("span", "link-face", (site.split(".").find((part) => !/^(www|open|app|m)$/.test(part)) || site)[0].toUpperCase());
      const img = el("img"); img.alt = ""; img.src = `https://${site}/favicon.ico`;
      img.addEventListener("load", () => { face.textContent = ""; face.appendChild(img); });
      a.append(face, el("span", "link-name", site.split(".").find((part) => !/^(www|open|app|m)$/.test(part)) || site));
      nav.appendChild(a);
    }
    nav.hidden = !sites.length;
  }
  document.addEventListener("cubit-cards", () => { readCards(); renderLinks(); render(last); });
  readCards();
  renderLinks();
  function render(d) {
    last = d || {};
    const left = $("insights-left"); left.replaceChildren();
    for (const block of [mediaBlock(), readingBlock(), downloadsBlock()]) if (block) left.appendChild(block);
    left.hidden = !left.childNodes.length;
    const box = $("insights"); box.replaceChildren();
    for (const block of [privacyBlock(), screenBlock()]) if (block) box.appendChild(block);
    const rows = last.days || [];
    if (rows.length) {
      const b = el("div", "ins-block card"); b.appendChild(heading("Health", HEART));
      for (const [k, label, fmt] of METRICS) {
        const m = med(rows, k); if (m == null) continue;
        const r = el("div", "ins-row"); r.title = `${label}: median of the last ${rows.length} days with data`;
        r.append(el("span", "ins-label", label), spark(rows, k), el("span", "ins-val", fmt(m)));
        b.appendChild(r);
      }
      const age = Math.round((new Date(last.today) - new Date(last.latest)) / 864e5);
      if (age > 2) b.appendChild(el("p", "ins-note", `Phone last synced ${last.latest}`));
      box.appendChild(b);
    }
    const sp = last.spotify;
    if (sp) {
      const b = el("div", "ins-block card"); b.appendChild(heading("Spotify", MUSIC));
      if (sp.personality) b.appendChild(el("p", "ins-text", sp.personality));
      if (sp.top_artists && sp.top_artists.length) { const l = el("div", "chips"); for (const name of sp.top_artists.slice(0, 5)) l.appendChild(el("span", "chip", name)); b.appendChild(l); }
      if (sp.new_artist && sp.new_artist.name) {
        const l = el("p", "ins-line"); l.appendChild(el("b", "", "Try"));
        if (/^https:\/\/open\.spotify\.com\//.test(sp.new_artist.url || "")) { const a = el("a", "", sp.new_artist.name); a.href = sp.new_artist.url; l.appendChild(a); }
        else l.append(sp.new_artist.name);
        b.appendChild(l);
      }
      for (const rel of (sp.releases || []).slice(0, 2)) { const l = el("p", "ins-line"); l.append(el("b", "", "New"), rel); b.appendChild(l); }
      box.appendChild(b);
    }
    box.hidden = !box.childNodes.length;
  }
  async function sync() {
    try {
      const r = await fetch(URL_, { cache: "no-store", signal: AbortSignal.timeout(4000) });
      const d = await r.json();
      localStorage.setItem(IK, JSON.stringify({ d, ts: Date.now() }));
      render(d);
    } catch {
      try { const c = JSON.parse(localStorage.getItem(IK)); if (c) render(c.d); } catch {}
    }
  }
  let ts = 0;
  try { const c = JSON.parse(localStorage.getItem(IK)); if (c) { render(c.d); ts = c.ts; } } catch {}
  const refresh = () => { if (!document.hidden && older(ts, 5 * 60000)) { ts = Date.now(); sync(); } };
  refresh();
  document.addEventListener("visibilitychange", refresh);
})();



// The native command bar is drawn over this page at the native New Tab spot (ui ntp::geometry_with_heading);
// everything else is placed around that same rectangle.
(function placeAroundNativeBar() {
  const place = () => {
    const W = innerWidth, H = innerHeight;
    const content = W < 708 ? (W <= 636 ? W - 20 : 616) : W < 1700 ? 652 : 774;
    const width = Math.min(content, W - 28);
    const left = Math.max(W / 2 - width / 2, 14) + 1;
    const top = Math.max((H - 41) / 2 - 158, 100) + 39 + 41;
    const root = document.documentElement.style;
    root.setProperty("--bar-top", top + "px");
    root.setProperty("--bar-left", left + "px");
    root.setProperty("--bar-w", width + "px");
  };
  document.documentElement.classList.add("native-bar");
  place();
  addEventListener("resize", place);
})();
