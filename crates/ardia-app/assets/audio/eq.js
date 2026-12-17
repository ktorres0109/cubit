(() => {
  if (window !== top || window.__cubitSound) return;
  const logic = window.__cubitSoundLogic;
  const KEY = "cubit-sound";
  const load = () => {
    try {
      return JSON.parse(localStorage.getItem(KEY));
    } catch {
      return null;
    }
  };
  let settings = logic.clean(load());
  const save = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(settings));
    } catch {}
  };
  let context = null;
  const graphs = new Map();
  const skipped = new WeakSet();
  const apply = () => {
    const now = logic.effective(settings);
    for (const graph of graphs.values()) {
      const at = graph.gain.context.currentTime;
      graph.bass.gain.setTargetAtTime(now.bass, at, 0.03);
      graph.mid.gain.setTargetAtTime(now.mid, at, 0.03);
      graph.treble.gain.setTargetAtTime(now.treble, at, 0.03);
      graph.gain.gain.setTargetAtTime(now.volume, at, 0.03);
    }
  };
  const connect = (media) => {
    if (graphs.has(media) || skipped.has(media) || !settings.on || !context || context.state !== "running") return;
    if (!logic.canFilter(media, location.origin)) return void skipped.add(media);
    try {
      const source = context.createMediaElementSource(media);
      const filter = (type, frequency) => {
        const made = context.createBiquadFilter();
        made.type = type;
        made.frequency.value = frequency;
        made.Q.value = 0.8;
        return made;
      };
      const bass = filter("lowshelf", 110);
      const mid = filter("peaking", 1200);
      const treble = filter("highshelf", 7000);
      const gain = context.createGain();
      source.connect(bass).connect(mid).connect(treble).connect(gain).connect(context.destination);
      graphs.set(media, { bass, mid, treble, gain });
      apply();
    } catch {
      skipped.add(media);
    }
  };
  const sweep = () => {
    for (const media of document.querySelectorAll("video, audio")) connect(media);
  };
  const wake = () => {
    if (!settings.on) return;
    try {
      context ||= new AudioContext({ latencyHint: "playback" });
    } catch {
      return;
    }
    context.resume().then(sweep, () => {});
  };
  for (const name of ["pointerdown", "keydown"]) addEventListener(name, wake, true);
  addEventListener("play", () => context?.state === "running" && sweep(), true);
  setInterval(() => context?.state === "running" && sweep(), 2000);

  const STYLE = `
:host { all: initial; }
.p { --bg: rgba(38,38,38,.97); --group: rgba(255,255,255,.045); --line: rgba(255,255,255,.07); --div: rgba(255,255,255,.09);
  --text: #fff; --text2: rgba(255,255,255,.55); --text3: rgba(255,255,255,.35); --control: rgba(255,255,255,.1); --hover: rgba(255,255,255,.14);
  --off: rgba(255,255,255,.14); --accent: #0a84ff; --warn: #ff9f0a;
  width: 280px; box-sizing: border-box; padding: 12px; display: flex; flex-direction: column; gap: 10px; background: var(--bg); color: var(--text);
  border-radius: 12px; box-shadow: 0 0 0 .5px rgba(255,255,255,.12), 0 12px 40px rgba(0,0,0,.45);
  font: 13px/1.35 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif; -webkit-font-smoothing: antialiased; user-select: none;
  animation: in .16s cubic-bezier(.2,.8,.2,1); transform-origin: top right; }
@keyframes in { from { opacity: 0; transform: scale(.96) translateY(-4px); } }
@media (prefers-color-scheme: light) { .p { --bg: rgba(245,245,245,.98); --group: rgba(0,0,0,.028); --line: rgba(0,0,0,.07); --div: rgba(0,0,0,.09);
  --text: #000; --text2: rgba(0,0,0,.55); --text3: rgba(0,0,0,.35); --control: #fff; --hover: #f7f7f7; --off: rgba(0,0,0,.1); --accent: #007aff; --warn: #ff9500;
  box-shadow: 0 0 0 .5px rgba(0,0,0,.14), 0 12px 40px rgba(0,0,0,.2); } }
* { box-sizing: border-box; margin: 0; }
button, select { font: inherit; color: inherit; }
.head { display: flex; align-items: center; gap: 10px; }
.head .t { flex: 1; min-width: 0; }
.head b { display: block; font-weight: 600; }
.head small, .note { display: block; color: var(--text2); font-size: 11px; }
.warn { color: var(--warn); }
.sw { position: relative; width: 38px; height: 22px; flex: none; }
.sw input { position: absolute; inset: 0; opacity: 0; margin: 0; z-index: 1; }
.sw i { position: absolute; inset: 0; background: var(--off); border-radius: 99px; transition: background .15s; }
.sw i::after { content: ""; position: absolute; top: 1.5px; left: 1.5px; width: 19px; height: 19px; border-radius: 50%; background: #fff; transition: transform .15s cubic-bezier(.2,.8,.2,1); box-shadow: 0 .5px 1.5px rgba(0,0,0,.35); }
.sw input:checked + i { background: var(--accent); }
.sw input:checked + i::after { transform: translateX(16px); }
.sw input:focus-visible + i { outline: 2px solid var(--accent); outline-offset: 2px; }
.group { background: var(--group); border-radius: 10px; box-shadow: inset 0 0 0 .5px var(--line); }
.slider { display: grid; grid-template-columns: 58px 1fr 48px; align-items: center; gap: 8px; padding: 6px 10px; }
.slider + .slider { border-top: .5px solid var(--div); }
.slider output { text-align: right; color: var(--text2); font-size: 11px; font-variant-numeric: tabular-nums; }
input[type=range] { width: 100%; accent-color: var(--accent); margin: 0; height: 16px; }
.chips { display: flex; flex-wrap: wrap; gap: 4px; }
.chip { all: unset; padding: 3px 8px; border-radius: 6px; background: var(--control); box-shadow: inset 0 0 0 .5px var(--line); font-size: 12px; transition: background .1s; }
.chip:hover { background: var(--hover); }
.chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
`;
  const LABELS = { volume: "Volume", bass: "Bass", mid: "Mids", treble: "Treble" };
  const shown = (key, value) => (key === "volume" ? `${Math.round(value * 100)}%` : `${value > 0 ? "+" : ""}${value} dB`);
  let panel = null;
  let panelRoot = null;
  const close = () => {
    panel?.remove();
    panel = null;
  };
  const status = () => {
    const media = [...document.querySelectorAll("video, audio")];
    if (media.some((m) => m.mediaKeys)) return ["Protected audio (DRM) can't be equalized here.", true];
    if (settings.on && media.some((m) => graphs.has(m))) return ["Playing through your EQ.", false];
    if (settings.on) return ["Starts with the next click or play.", false];
    return ["Off for this site.", false];
  };
  const render = () => {
    if (!panel) return;
    const root = panelRoot;
    const make = (tag, props = {}, ...kids) => {
      const el = document.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === "class") el.className = v;
        else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
        else if (k in el && typeof v !== "string") el[k] = v;
        else el.setAttribute(k, v);
      }
      el.append(...kids.filter((kid) => kid != null));
      return el;
    };
    const [note, warn] = status();
    const changed = () => {
      save();
      if (settings.on) wake();
      apply();
      render();
    };
    root.replaceChildren(
      make("style", {}, STYLE),
      make("div", { class: "p", role: "dialog", "aria-label": "Sound" },
        make("div", { class: "head" },
          make("div", { class: "t" }, make("b", {}, "Sound"), make("small", {}, location.hostname.replace(/^www\./, ""))),
          make("label", { class: "sw" }, make("input", { type: "checkbox", checked: settings.on, "aria-label": "EQ on for this site", onchange: (e) => {
            settings.on = e.target.checked;
            changed();
          } }), make("i")),
        ),
        make("span", { class: warn ? "note warn" : "note" }, note),
        make("div", { class: "chips" }, ...Object.keys(logic.PRESETS).map((name) => make("button", { class: "chip", type: "button", onclick: () => {
          settings = logic.withPreset(settings, name);
          changed();
        } }, name))),
        make("div", { class: "group" }, ...Object.keys(logic.RANGES).map((key) => {
          const [min, max, step] = logic.RANGES[key];
          const out = make("output", {}, shown(key, settings[key]));
          return make("label", { class: "slider" }, make("span", {}, LABELS[key]),
            make("input", { type: "range", min: String(min), max: String(max), step: String(step), value: String(settings[key]), oninput: (e) => {
              settings[key] = Number(e.target.value);
              settings.on = true;
              out.textContent = shown(key, settings[key]);
              save();
              wake();
              apply();
            } }), out);
        })),
      ),
    );
  };
  const open = () => {
    if (panel) return close();
    panel = document.createElement("div");
    panel.dataset.cubitSoundPanel = "";
    panel.style.cssText = "position:fixed;top:12px;right:12px;z-index:2147483647;";
    panelRoot = panel.attachShadow({ mode: "closed" });
    for (const name of ["keydown", "keyup", "keypress"])
      panel.addEventListener(name, (event) => event.key !== "Escape" && event.stopPropagation());
    render();
    (document.fullscreenElement || document.documentElement).append(panel);
  };
  document.addEventListener("cubit-sound-panel", open);
  addEventListener("pointerdown", (event) => {
    if (panel && !event.composedPath().includes(panel)) close();
  }, true);
  addEventListener("keydown", (event) => {
    if (panel && event.key === "Escape") close();
  }, true);
  window.__cubitSound = { settings: () => settings, graphs: () => graphs.size };
})();
