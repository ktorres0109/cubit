
const KEY = Symbol.for("ardia.reader");
if (!window[KEY]) {
  const SIZES = [16,18,20,23,26];
  const FONTS = {"serif":"ui-serif, \"New York\", Charter, \"Iowan Old Style\", Georgia, serif","sans":"-apple-system, BlinkMacSystemFont, system-ui, \"Helvetica Neue\", sans-serif"};
  const SHEET = ":host{all:initial !important;display:block !important;position:fixed !important;inset:0 !important;width:auto !important;height:auto !important;max-width:none !important;max-height:none !important;margin:0 !important;padding:0 !important;border:0 !important;overflow:hidden !important;z-index:2147483647 !important;background:none !important;contain:strict !important;visibility:visible !important;opacity:1 !important;}.scroller{position:absolute;inset:0;overflow-x:hidden;overflow-y:auto;outline:none;background:var(--ground);color:var(--ink);color-scheme:light;--ground:#FFFFFF;--ink:#1F1F1F;--quiet:#8A8A8E;--aside:#545458;--rule:#E6E6E6;--code:#F4F4F5;--wash:rgba(0, 0, 0, 0.06);--bar:rgba(255, 255, 255, 0.92);--picture:none;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;}.scroller[data-theme=dark]{color-scheme:dark;--ground:#1C1C1E;--ink:#E2E2E4;--quiet:#8E8E93;--aside:#ABABB0;--rule:#3A3A3C;--code:#2C2C2E;--wash:rgba(255, 255, 255, 0.08);--bar:rgba(44, 44, 46, 0.92);--picture:brightness(0.92);}.column{box-sizing:content-box;max-width:65ch;margin:0 auto;padding:72px 28px 160px;font-family:var(--font);font-size:var(--size);line-height:1.65;overflow-wrap:break-word;}.masthead{margin:0 0 2.2em;}.headline{font-family:var(--font);font-size:1.8em;font-weight:700;line-height:1.18;letter-spacing:-0.01em;margin:0 0 12px;}.credit{font:400 14px/1.5 -apple-system, BlinkMacSystemFont, system-ui, \"Helvetica Neue\", sans-serif;color:var(--aside);margin:0;}.body p{margin:0 0 1.2em;}.body h1,.body h2,.body h3,.body h4,.body h5,.body h6{font-family:var(--font);line-height:1.3;margin:1.8em 0 .6em;}.body h1{font-size:1.45em;}.body h2{font-size:1.3em;}.body h3{font-size:1.15em;}.body h4,.body h5,.body h6{font-size:1em;}.body a{color:inherit;text-decoration:underline;text-decoration-color:var(--quiet);text-underline-offset:3px;}.body a:hover{text-decoration-color:var(--ink);}.body img,.body video,.body iframe,.body svg{max-width:100%;}.body img,.body video{height:auto;display:block;margin:1.5em auto;border-radius:6px;filter:var(--picture);}.body iframe{display:block;width:100%;aspect-ratio:16/9;height:auto;border:0;margin:1.5em 0;}.body figure{margin:1.8em 0;}.body figure img,.body figure video{margin:0 auto;}.body figcaption{font:400 13px/1.5 -apple-system, BlinkMacSystemFont, system-ui, \"Helvetica Neue\", sans-serif;color:var(--quiet);margin-top:.6em;}.body blockquote{margin:1.5em 0;padding:0 0 0 1.1em;border-left:3px solid var(--rule);color:var(--aside);}.body ul,.body ol{margin:0 0 1.2em;padding-left:1.4em;}.body ul{list-style:disc outside;}.body ol{list-style:decimal outside;}.body li{margin:.3em 0;}.body li>ul,.body li>ol{margin-bottom:0;}.body pre,.body code,.body kbd,.body samp{font-family:ui-monospace, \"SF Mono\", Menlo, monospace;font-size:.82em;}.body pre{background:var(--code);padding:14px 16px;border-radius:8px;overflow:auto;line-height:1.5;}.body :not(pre)>code{background:var(--code);padding:.1em .35em;border-radius:4px;}.body hr{border:0;border-top:1px solid var(--rule);margin:2.4em 0;}.body table{border-collapse:collapse;display:block;overflow-x:auto;max-width:100%;font:400 15px/1.5 -apple-system, BlinkMacSystemFont, system-ui, \"Helvetica Neue\", sans-serif;margin:0 0 1.2em;}.body th,.body td{border-bottom:1px solid var(--rule);padding:8px 12px 8px 0;text-align:left;vertical-align:top;}.body th{font-weight:600;}.body sup,.body sub{line-height:0;}.body details{margin:0 0 1.2em;}.body summary{cursor:pointer;}.bar{position:absolute;top:12px;right:18px;z-index:1;display:flex;gap:2px;padding:3px;border-radius:999px;background:var(--bar);border:1px solid var(--rule);opacity:.55;transition:opacity 0.15s ease;font:500 12px/1 -apple-system, BlinkMacSystemFont, system-ui, \"Helvetica Neue\", sans-serif;--ground:#FFFFFF;--ink:#1F1F1F;--quiet:#8A8A8E;--aside:#545458;--rule:#E6E6E6;--code:#F4F4F5;--wash:rgba(0, 0, 0, 0.06);--bar:rgba(255, 255, 255, 0.92);--picture:none;color-scheme:light;}.bar[data-theme=dark]{--ground:#1C1C1E;--ink:#E2E2E4;--quiet:#8E8E93;--aside:#ABABB0;--rule:#3A3A3C;--code:#2C2C2E;--wash:rgba(255, 255, 255, 0.08);--bar:rgba(44, 44, 46, 0.92);--picture:brightness(0.92);color-scheme:dark;}.bar:hover,.bar:focus-within{opacity:1;}.bar button{all:unset;box-sizing:border-box;min-width:28px;height:24px;padding:0 7px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;color:var(--aside);cursor:default;}.bar button:hover{background:var(--wash);color:var(--ink);}.bar button:focus-visible{outline:2px solid var(--quiet);outline-offset:-2px;}";
  const EXTRA_SHEET = ".scroller{background:var(--backdrop);--backdrop:#F0F0F2;--link:#0066CC;}.scroller[data-theme=dark]{--backdrop:#000;--link:#5EB0F0;}.scroller[data-theme=dark] .summarize{background:var(--wash);}.scroller[data-theme=sepia]{--backdrop:#EDE4D2;--link:#2A6496;}.scroller[data-theme=gray]{--backdrop:#323233;--link:#7AC4F5;}.column{max-width:648px;min-height:100%;margin:21px auto 0;padding:56px min(70px,6vw) 160px;background:var(--ground);box-shadow:0 0 18px rgba(0,0,0,.18);line-height:1.6;}.masthead{margin:0 0 1.6em;}.headline{font-size:2em;}.body p{margin:0 0 1em;}.body a,.body a:hover{color:var(--link);text-decoration:none;}.body a:hover{text-decoration:underline;}.summarize{all:unset;box-sizing:border-box;display:block;width:100%;margin-top:20px;padding:18px;border-radius:24px;background:rgba(0,0,0,.07);font:600 18px/1.2 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;cursor:default;}.summarize:focus-visible{outline:2px solid var(--quiet);}.scroller[data-theme=sepia]{color-scheme:light;--ground:#F4ECDD;--ink:#43362A;--quiet:#8A7A68;--aside:#6B5B4B;--rule:#E2D6C0;--code:#EBE1CF;--wash:rgba(67,54,42,.08);--bar:rgba(244,236,221,.94);}.scroller[data-theme=gray]{color-scheme:dark;--ground:#4A4A4D;--ink:#E8E8EA;--quiet:#B4B4B8;--aside:#CFCFD2;--rule:#66666A;--code:#3C3C3F;--wash:rgba(255,255,255,.1);--bar:rgba(74,74,77,.94);--picture:brightness(.92);}::highlight(cubit-line){background-color:rgba(110,168,255,.26)}::highlight(cubit-word){background-color:#ffd54a;color:#111}.column.wide{max-width:860px;}.progress{position:absolute;top:0;left:0;height:3px;width:0;background:#0F52C8;z-index:2;}.panel{position:absolute;top:50px;right:18px;z-index:2;width:280px;max-height:70vh;overflow:auto;padding:8px;border-radius:12px;background:var(--bar);border:1px solid var(--rule);display:flex;flex-direction:column;gap:6px;font:500 13px/1.35 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;}.panel{--ink:#1F1F1F;--aside:#545458;--rule:#D8D8DC;--wash:rgba(0,0,0,.06);--bar:rgba(255,255,255,.97);}.panel[data-theme=dark]{--ink:#E2E2E4;--aside:#ABABB0;--rule:#4A4A4E;--wash:rgba(255,255,255,.09);--bar:rgba(44,44,46,.97);}.panel[hidden]{display:none;}.panel .row{display:flex;gap:4px;}.panel button{all:unset;box-sizing:border-box;flex:1;padding:6px 8px;border-radius:8px;border:1px solid var(--rule);color:var(--ink);text-align:center;cursor:default;}.panel button[aria-pressed=true]{border-color:#0F52C8;box-shadow:0 0 0 1px #0F52C8;}.panel button.toc{text-align:left;border:0;flex:none;}.panel button.toc.sub{padding-left:22px;color:var(--aside);}.panel button:hover{background:var(--wash);}.panel button:focus-visible{outline:2px solid var(--quiet);}.column{font-size:calc(var(--size) * var(--zoom,1));}.panel.menu{width:300px;max-height:min(80vh,720px);padding:10px;gap:0;border-radius:16px;box-shadow:0 18px 50px rgba(0,0,0,.28);}.menu .hide{flex:none;display:flex;justify-content:center;gap:8px;padding:9px;border:0;border-radius:10px;background:#0A84FF;color:#fff;font-weight:600;font-size:15px;}.menu .hide:hover{background:#0077ED;}.menu .item{flex:none;display:flex;align-items:center;gap:10px;text-align:left;border:0;padding:8px 6px;font-size:14px;}.menu hr{border:0;border-top:1px solid var(--rule);margin:6px 0;}.menu .label{color:var(--aside);opacity:.8;font-size:12px;font-weight:600;padding:6px 6px 8px;}.menu .swatches{display:flex;justify-content:space-between;padding:0 6px 6px;}.menu .swatch{flex:none;width:52px;height:52px;padding:0;border-radius:50%;border:1px solid rgba(128,128,128,.45);display:grid;place-items:center;font-size:20px;color:#888;}.menu .swatch[aria-pressed=true]{box-shadow:none;border-color:#0A84FF;border-width:2px;}.menu .face{flex:none;border:0;text-align:left;padding:5px 6px 5px 30px;position:relative;font-size:16px;}.menu .face[aria-pressed=true]{box-shadow:none;}.menu .face[aria-pressed=true]::before{content:'\u2713';position:absolute;left:10px;font-family:-apple-system,system-ui,sans-serif;}.menu .zoom{display:flex;align-items:center;gap:8px;padding:6px;font-size:14px;}.menu .zoom span{flex:1;}.menu .zoom button{flex:none;width:28px;padding:3px 0;border-radius:7px;}.menu .seg{display:flex;gap:4px;padding:0 6px 4px;}.menu .find{display:flex;gap:6px;padding:4px 6px;}.menu .find input{all:unset;flex:1;padding:6px 8px;border-radius:8px;border:1px solid var(--rule);color:var(--ink);font-size:13px;}::highlight(cubit-find){background-color:#ffd54a;color:#111}";
  const THEMES = ["auto", "light", "sepia", "gray", "dark"];
  const FACES = {
    Athelas: "Athelas, Georgia, serif",
    Charter: "Charter, Georgia, serif",
    Georgia: "Georgia, serif",
    Iowan: "\"Iowan Old Style\", Georgia, serif",
    "New York": "ui-serif, \"New York\", Georgia, serif",
    Palatino: "Palatino, \"Palatino Linotype\", serif",
    "San Francisco": "-apple-system, BlinkMacSystemFont, system-ui, sans-serif",
    Seravek: "Seravek, \"Gill Sans\", sans-serif",
    "Times New Roman": "\"Times New Roman\", Times, serif",
  };
  const ZOOMS = [0.75, 0.85, 1, 1.15, 1.3, 1.5, 1.75, 2];
  const SWATCHES = { light: "#FFFFFF", sepia: "#F4ECDD", gray: "#4A4A4D", dark: "#111111" };
  const EXTRAS_KEY = "ardia.reader.extras";
  const loadExtras = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(EXTRAS_KEY)) || {};
      return {
        theme: THEMES.includes(saved.theme) ? saved.theme : "auto",
        wide: saved.wide === true,
        face: FACES[saved.face] ? saved.face : "",
        zoom: ZOOMS.includes(saved.zoom) ? saved.zoom : 1,
      };
    } catch (e) {
      return { theme: "auto", wide: false, face: "", zoom: 1 };
    }
  };
  const MAX_MARKED = 40000;
  const ICON_MAX = 48;
  const LAZY = ["data-src", "data-srcset", "data-lazy-src", "data-original", "data-lazy", "data-url"];
  const isIcon = (img) => img.complete && img.naturalWidth > 0 && img.naturalWidth < ICON_MAX && img.naturalHeight < ICON_MAX && !LAZY.some((name) => img.hasAttribute(name)) && !(img.parentElement?.textContent || "").trim();
  const UNMARKED = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SOURCE|TRACK|PARAM|BR|WBR|META|LINK)$/;
  const SCREEN_READER_ONLY = /(^|[\s_-])(sr-only|visually-?hidden|screen-reader-text|a11y-hidden|offscreen)($|[\s_-])/i;
  const CLUTTER = "script,style,link,meta,noscript,template,button,input,select,textarea,nav,aside,dialog,[hidden],[aria-hidden=true]";
  const make = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  };
  const same = (a, b) => (a || "").replace(/\s+/g, " ").trim().toLowerCase() === (b || "").replace(/\s+/g, " ").trim().toLowerCase();
  const r = (window[KEY] = {
    host: null,
    scroller: null,
    bar: null,
    url: "",
    shown: false,
    saved: null,
    readTop: 0,
    look: { dark: false, size: 1, font: "serif" },
    styled: false,
    report(extra) {
      return Object.assign({ active: this.shown, look: this.styled ? Object.assign({}, this.look) : undefined }, extra || {});
    },
    check(isProbablyReaderable) {
      let readerable = false;
      try {
        readerable = !!document.body && isProbablyReaderable(document);
      } catch (e) {}
      return this.report({ readerable: readerable || this.shown });
    },
    state() {
      if (this.shown && !this.host.isConnected) this.hide();
      return this.report();
    },
    mark(clone) {
      const live = document.body ? Array.from(document.body.getElementsByTagName("*")) : [];
      const copy = clone.body ? Array.from(clone.body.getElementsByTagName("*")) : [];
      if (live.length !== copy.length || live.length > MAX_MARKED) return;
      let hiddenRoot = null;
      const gone = [];
      for (let i = 0; i < live.length; i++) {
        const el = live[i], twin = copy[i];
        if (hiddenRoot && hiddenRoot.contains(el)) continue;
        if (el.tagName === "IMG") {
          if (isIcon(el)) {
            gone.push(twin);
            continue;
          }
          const src = el.currentSrc;
          if (src && !src.startsWith("data:") && el.naturalWidth > 2) {
            twin.setAttribute("src", src);
            twin.removeAttribute("srcset");
            twin.removeAttribute("sizes");
            twin.removeAttribute("loading");
            const picture = twin.parentElement;
            if (picture && picture.tagName === "PICTURE") for (const source of Array.from(picture.querySelectorAll("source"))) source.remove();
          }
        }
        if (UNMARKED.test(el.tagName) || el.closest("details:not([open])")) continue;
        const cls = el.getAttribute("class") || "";
        const hidden = SCREEN_READER_ONLY.test(cls) || (typeof el.checkVisibility === "function" && !el.checkVisibility() && !el.querySelector("p"));
        if (hidden) {
          hiddenRoot = el;
          gone.push(twin);
        }
      }
      for (const twin of gone) twin.remove();
    },
    extract(Readability) {
      try {
        const clone = document.cloneNode(true);
        this.mark(clone);
        for (const wrap of Array.from(clone.querySelectorAll(".mw-heading"))) {
          const heading = wrap.querySelector("h1, h2, h3, h4, h5, h6");
          if (heading) wrap.replaceWith(heading);
        }
        const article = new Readability(clone, { serializer: (el) => el, charThreshold: 400 }).parse();
        return article && article.content && (article.length || 0) >= 200 ? article : null;
      } catch (e) {
        return null;
      }
    },
    headline(article) {
      const title = (article.title || document.title || "").trim();
      const tail = title.match(/^(.*\S)\s+[-|\u2013\u2014\u00b7]\s+([^-|\u2013\u2014\u00b7]+)$/);
      const site = [article.siteName, location.hostname.split(".").slice(-2)[0]];
      return tail && site.some((name) => name && same(name, tail[2])) ? tail[1] : title;
    },
    tidy(body, title, author) {
      for (const el of Array.from(body.querySelectorAll(CLUTTER))) el.remove();
      for (const form of Array.from(body.querySelectorAll("form"))) if (!form.querySelector("p")) form.remove();
      for (const img of Array.from(body.querySelectorAll("img"))) {
        const src = img.getAttribute("src") || "";
        if (!src || (src.startsWith("data:") && src.length < 200)) img.remove();
        else {
          img.removeAttribute("loading");
          img.setAttribute("decoding", "async");
        }
      }
      for (const video of Array.from(body.querySelectorAll("video"))) {
        video.removeAttribute("autoplay");
        video.setAttribute("controls", "");
        video.setAttribute("preload", "metadata");
      }
      for (const frame of Array.from(body.querySelectorAll("iframe"))) {
        frame.removeAttribute("width");
        frame.removeAttribute("height");
        frame.setAttribute("loading", "lazy");
      }
      const first = body.querySelector("h1, h2");
      if (first && same(first.textContent, title)) first.remove();
      if (author) {
        const leading = Array.from(body.querySelectorAll("p, div, span, address")).slice(0, 8);
        const credit = leading.find((el) => same(el.textContent.replace(/^\s*by\s+/i, ""), author));
        if (credit) credit.remove();
      }
      const boxes = body.querySelectorAll("figure, picture, div, section, p");
      for (let i = boxes.length - 1; i >= 0; i--) {
        const box = boxes[i];
        if (!box.textContent.trim() && !box.querySelector("img, video, audio, iframe, svg, canvas, table, hr, math")) box.remove();
      }
    },
    button(cls, text, title, run) {
      const b = make("button", cls, text);
      b.type = "button";
      b.title = title;
      b.setAttribute("aria-label", title);
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        run();
      });
      return b;
    },
    build(article) {
      const host = document.createElement("ardia-reader");
      const shadow = host.attachShadow({ mode: "closed" });
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(SHEET + EXTRA_SHEET);
      shadow.adoptedStyleSheets = [sheet];
      const scroller = make("div", "scroller");
      scroller.tabIndex = -1;
      const page = make("article", "column");
      if (article.lang) page.lang = article.lang;
      if (article.dir) page.dir = article.dir;
      const title = this.headline(article);
      const words = (article.textContent || "").trim().split(/\s+/).length;
      const minutes = Math.max(1, Math.round(words / 230));
      const author = (article.byline || "").replace(/\s+/g, " ").trim();
      const head = make("header", "masthead");
      if (title) head.append(make("h1", "headline", title));
      if (author) head.append(make("p", "credit", author + " · " + minutes + " min read"));
      const body = make("div", "body");
      body.append(document.importNode(article.content, true));
      this.tidy(body, title, author);
      page.append(head, body);
      scroller.append(page);
      const bar = make("div", "bar");
      bar.append(this.button("close", "✕", "Close Reader (Esc)", () => this.hide()));
      this.extras = loadExtras();
      this.page = page;
      const progress = make("div", "progress");
      scroller.addEventListener("scroll", () => {
        const span = scroller.scrollHeight - scroller.clientHeight;
        progress.style.width = (span > 0 ? Math.min(100, (scroller.scrollTop / span) * 100) : 0) + "%";
      }, { passive: true });
      const looks = this.looksPanel();
      const contents = this.contentsPanel(body);
      const open = (panel) => {
        for (const other of [looks, contents]) if (other) other.hidden = other !== panel || !other.hidden;
      };
      const ask = this.button("summarize", "\u2726  Summarize with Claude", "Summarize with Claude", () => {
        const page = encodeURIComponent("Summarize this page: " + location.origin + location.pathname);
        window.open("https://claude.ai/new?q=" + page, "_blank", "noopener");
      });
      head.append(ask);
      bar.prepend(this.button("looks", "Aa", "Reader Settings", () => { looks.refresh(); open(looks); }));
      if (contents) bar.prepend(this.button("contents", "\u2630", "Table of Contents", () => open(contents)));
      shadow.append(scroller, bar, progress, looks);
      if (contents) shadow.append(contents);
      this.panels = contents ? [looks, contents] : [looks];
      shadow.addEventListener("click", (e) => {
        const link = e.target && e.target.closest ? e.target.closest("a[href]") : null;
        const href = link ? link.getAttribute("href") || "" : "";
        if (!href.startsWith("#") || href.length < 2) return;
        const id = decodeURIComponent(href.slice(1));
        const target = shadow.getElementById(id) || shadow.querySelector('[name="' + CSS.escape(id) + '"]');
        if (!target) return;
        e.preventDefault();
        target.scrollIntoView({ block: "start" });
      });
      this.host = host;
      this.scroller = scroller;
      this.bar = bar;
      this.readTop = 0;
      this.url = location.href;
    },
    shownTheme() {
      const picked = this.extras.theme;
      return picked === "auto" ? (this.look.dark ? "gray" : "light") : picked;
    },
    paint() {
      if (!this.scroller) return;
      const theme = this.shownTheme();
      this.scroller.setAttribute("data-theme", theme);
      this.bar.setAttribute("data-theme", theme === "dark" || theme === "gray" ? "dark" : "light");
      this.page.classList.toggle("wide", this.extras.wide);
      this.scroller.style.setProperty("--zoom", String(this.extras.zoom || 1));
      if (this.extras.face) this.scroller.style.setProperty("--font", FACES[this.extras.face]);
      for (const panel of this.panels) panel.setAttribute("data-theme", this.bar.getAttribute("data-theme"));
    },
    remember(change) {
      Object.assign(this.extras, change);
      try {
        localStorage.setItem(EXTRAS_KEY, JSON.stringify(this.extras));
      } catch (e) {}
      this.paint();
    },
    looksPanel() {
      const panel = make("div", "panel menu");
      panel.hidden = true;
      const choices = [];
      const mark = () => {
        for (const [b, on] of choices) {
          b.setAttribute("aria-pressed", String(on()));
          if (b.classList.contains("swatch")) b.textContent = on() ? "\u2713" : "";
        }
      };
      const choice = (row, cls, label, title, change, on) => {
        const b = this.button(cls, label, title, () => {
          this.remember(change());
          mark();
        });
        choices.push([b, on]);
        row.append(b);
        return b;
      };
      const hideReader = this.button("hide", "Hide Reader", "Hide Reader (Esc)", () => this.hide());
      const summarize = this.button("item", "\u2726  Summarize with Claude", "Summarize with Claude", () => {
        panel.hidden = true;
        window.open("https://claude.ai/new?q=" + encodeURIComponent("Summarize this page: " + location.origin + location.pathname), "_blank", "noopener");
      });
      const swatches = make("div", "swatches");
      for (const name of ["light", "sepia", "gray", "dark"]) {
        const b = choice(swatches, "swatch", "", name[0].toUpperCase() + name.slice(1), () => ({ theme: name }), () => this.shownTheme() === name);
        b.style.background = SWATCHES[name];
        b.style.color = name === "light" || name === "sepia" ? "#555" : "#ddd";
      }
      const width = make("div", "seg");
      choice(width, "", "Narrow", "Narrow", () => ({ wide: false }), () => !this.extras.wide);
      choice(width, "", "Wide", "Wide", () => ({ wide: true }), () => this.extras.wide);
      const faces = make("div", "faces");
      faces.style.display = "flex";
      faces.style.flexDirection = "column";
      for (const name of Object.keys(FACES)) {
        const b = choice(faces, "face", name, name, () => ({ face: name }), () => (this.extras.face || (this.look.font === "sans" ? "San Francisco" : "New York")) === name);
        b.style.fontFamily = FACES[name];
      }
      const zoom = make("div", "zoom");
      const shown = make("span", "", "");
      const step = (by) => {
        const at = Math.max(0, ZOOMS.indexOf(this.extras.zoom));
        this.remember({ zoom: ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, at + by))] });
        shown.textContent = "Zoom  " + Math.round(this.extras.zoom * 100) + "%";
      };
      zoom.append(shown, this.button("", "\u2212", "Smaller", () => step(-1)), this.button("", "+", "Bigger", () => step(1)));
      step(0);
      const find = make("div", "find");
      const field = document.createElement("input");
      field.placeholder = "Find on Page\u2026";
      field.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        this.find(field.value);
      });
      find.append(field);
      panel.append(hideReader, summarize, make("hr"), make("div", "label", "Theme"), swatches, width, make("hr"), make("div", "label", "Font"), faces, make("hr"), zoom, find);
      mark();
      panel.refresh = mark;
      return panel;
    },
    find(text) {
      const needle = (text || "").trim().toLowerCase();
      if (!needle || !this.page || typeof Highlight === "undefined") return;
      const walker = document.createTreeWalker(this.page, NodeFilter.SHOW_TEXT);
      const hits = [];
      for (let node = walker.nextNode(); node && hits.length < 500; node = walker.nextNode()) {
        const hay = node.data.toLowerCase();
        for (let at = hay.indexOf(needle); at >= 0 && hits.length < 500; at = hay.indexOf(needle, at + needle.length)) {
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + needle.length);
          hits.push(range);
        }
      }
      CSS.highlights.set("cubit-find", new Highlight(...hits));
      if (!hits.length) return;
      this.findAt = this.findText === needle ? (this.findAt + 1) % hits.length : 0;
      this.findText = needle;
      hits[this.findAt].startContainer.parentElement.scrollIntoView({ block: "center" });
    },
    contentsPanel(body) {
      const headings = Array.from(body.querySelectorAll("h1, h2, h3")).filter((h) => h.textContent.trim()).slice(0, 80);
      if (headings.length < 2) return null;
      const panel = make("div", "panel");
      panel.hidden = true;
      for (const h of headings) {
        const label = h.textContent.trim();
        panel.append(this.button(h.tagName === "H3" ? "toc sub" : "toc", label, label, () => {
          panel.hidden = true;
          h.scrollIntoView({ block: "start" });
        }));
      }
      return panel;
    },
    setLook(look) {
      const next = Object.assign({}, this.look, look || {});
      next.size = Math.max(0, Math.min(SIZES.length - 1, Math.round(Number(next.size) || 0)));
      next.font = next.font === "sans" ? "sans" : "serif";
      next.dark = !!next.dark;
      this.look = next;
      this.styled = true;
      if (this.scroller) {
        this.paint();
        this.scroller.style.setProperty("--size", SIZES[next.size] + "px");
        this.scroller.style.setProperty("--font", FACES[this.extras.face] || FONTS[next.font]);
      }
      return this.report();
    },
    onKey(e) {
      if (!r.shown) return;
      if (e.type === "keydown" && e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        e.stopImmediatePropagation();
        r.hide();
        return;
      }
      if (e.composedPath().includes(r.host)) e.stopImmediatePropagation();
    },
    show() {
      const root = document.documentElement;
      this.saved = {
        overflow: root.style.getPropertyValue("overflow"),
        priority: root.style.getPropertyPriority("overflow"),
        inert: document.body ? document.body.inert : false,
        focus: document.activeElement,
      };
      root.style.setProperty("overflow", "hidden", "important");
      if (document.body) document.body.inert = true;
      root.appendChild(this.host);
      try {
        this.host.popover = "manual";
        this.host.showPopover();
      } catch (e) {}
      this.scroller.scrollTop = this.readTop;
      this.scroller.focus({ preventScroll: true });
      window.addEventListener("keydown", this.onKey, true);
      window.addEventListener("keypress", this.onKey, true);
      this.shown = true;
    },
    hide() {
      if (!this.shown) return this.report();
      this.shown = false;
      window.removeEventListener("keydown", this.onKey, true);
      window.removeEventListener("keypress", this.onKey, true);
      this.readTop = this.scroller.scrollTop;
      try {
        this.host.hidePopover();
      } catch (e) {}
      this.host.remove();
      const root = document.documentElement;
      const saved = this.saved || {};
      if (saved.overflow) root.style.setProperty("overflow", saved.overflow, saved.priority);
      else root.style.removeProperty("overflow");
      if (document.body) document.body.inert = !!saved.inert;
      if (saved.focus && saved.focus.isConnected && saved.focus.focus) saved.focus.focus({ preventScroll: true });
      this.saved = null;
      return this.report();
    },
    open(Readability, look) {
      if (this.shown) return this.setLook(look);
      if (!this.host || this.url !== location.href) {
        const article = this.extract(Readability);
        if (!article) return this.report({ noArticle: true });
        this.build(article);
      }
      this.setLook(look);
      this.show();
      return this.report();
    },
    toggle(Readability, look) {
      return this.shown ? this.hide() : this.open(Readability, look);
    },
  });
}

