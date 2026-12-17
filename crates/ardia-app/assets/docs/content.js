// Orchestrator: settings -> overlay mount/unmount, tab disguise, panic,
// input mapping, response rendering, and the document editor UI.
// Runs at document_start in the top frame.
(() => {
  if (window.top !== window) return;
  const asd = globalThis.__asd;
  const api = asd.api;
  const adapter = asd.findAdapter(location.hostname);
  if (!adapter) return;

  const html = document.documentElement;

  // Only one copy of this script may own the page. After an extension reload
  // the browser injects the new version while the old one can stay alive in
  // the tab, still swallowing the shortcut keys and showing its old overlay.
  // Each new copy tells older ones to retire; a copy that has lost its
  // extension (reloaded or removed) retires itself.
  let dead = false;
  const TAKEOVER = "asd-takeover";
  document.dispatchEvent(new CustomEvent(TAKEOVER)); // before listening, so we don't hear ourselves
  document.addEventListener(TAKEOVER, () => retire());
  for (const stale of document.querySelectorAll("#asd-root")) stale.remove(); // left by an older version
  function alive() {
    if (dead) return false;
    try {
      if (api.runtime && api.runtime.id) return true;
    } catch {
      /* "dead object" / invalidated context */
    }
    retire();
    return false;
  }
  function retire() {
    if (dead) return;
    dead = true;
    try {
      unmount();
    } catch {
      /* already gone */
    }
  }
  // Blue document mark drawn in ui-icons.js (not a product logo).
  const FAVICON = "data:image/svg+xml," + encodeURIComponent(asd.docMarkSvg());

  let settings = { ...asd.DEFAULTS };
  let panic = false;
  let forceDisguise = false; // set when the toggle key lifts a panic while disguise is off
  let host = null; // #asd-root
  let els = {};
  let submitting = false;
  let scrollbar = null;
  let lastFocus = null; // last focused element inside the overlay

  // ---- Preload: hide the site until we know whether to cover it -----------
  html.setAttribute("data-asd-preload", "");
  const clearPreload = () => html.removeAttribute("data-asd-preload");
  setTimeout(clearPreload, 2000); // never leave the page hidden if something fails

  const wantsDisguise = () => forceDisguise || (settings.enabled && settings.sites[adapter.id] !== false);
  const wantsOverlay = () => panic || wantsDisguise();
  const chatKey = () => location.host + location.pathname;

  // ---- Shortcuts, caught in the page -------------------------------------------
  // On macOS Option+Shift+D types "Î" into a focused text box and some
  // browsers (e.g. Zen) never fire the extension command. Match the user's
  // actual bindings by physical key (e.code) and forward them to background.
  const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
  const GLYPHS = { "⌥": "Alt", "⇧": "Shift", "⌃": "MacCtrl", "⌘": "Command" };
  const KEY_CODES = { Comma: "Comma", Period: "Period", Space: "Space", Home: "Home", End: "End",
    PageUp: "PageUp", PageDown: "PageDown", Insert: "Insert", Delete: "Delete",
    Up: "ArrowUp", Down: "ArrowDown", Left: "ArrowLeft", Right: "ArrowRight" };

  function parseShortcut(str) {
    if (!str) return null;
    let parts;
    if (str.includes("+")) {
      parts = str.split("+");
    } else {
      // Chrome on macOS reports glyphs, e.g. "⌥⇧D".
      parts = [];
      let i = 0;
      const chars = [...str];
      while (i < chars.length && GLYPHS[chars[i]]) parts.push(GLYPHS[chars[i++]]);
      parts.push(chars.slice(i).join(""));
    }
    const key = parts.pop();
    const m = { alt: false, shift: false, ctrl: false, meta: false };
    for (const p of parts) {
      if (p === "Alt") m.alt = true;
      else if (p === "Shift") m.shift = true;
      else if (p === "MacCtrl") m.ctrl = true;
      else if (p === "Command") m.meta = true;
      else if (p === "Ctrl") IS_MAC ? (m.meta = true) : (m.ctrl = true);
    }
    let code = null;
    if (/^[A-Z]$/i.test(key)) code = `Key${key.toUpperCase()}`;
    else if (/^[0-9]$/.test(key)) code = `Digit${key}`;
    else if (/^F([1-9]|1[0-2])$/.test(key)) code = key;
    else code = KEY_CODES[key] || null;
    return code ? { code, ...m } : null;
  }

  const keyLog = [];
  let shortcutsFrom = "defaults (background didn't answer)";
  let shortcuts = [
    { command: "toggle-disguise", label: "Alt+Shift+D", ...parseShortcut("Alt+Shift+D") },
    { command: "panic", label: "Alt+Shift+X", ...parseShortcut("Alt+Shift+X") },
  ];
  api.runtime
    .sendMessage({ type: "asd:shortcuts" })
    .then((list) => {
      if (!Array.isArray(list) || !list.length) return;
      shortcutsFrom = "browser: " + list.map((c) => `${c.name}=${c.shortcut || "(none)"}`).join(", ");
      shortcuts = list
        .filter((c) => c.name === "toggle-disguise" || c.name === "panic")
        .map((c) => ({ command: c.name, label: c.shortcut, ...parseShortcut(c.shortcut) }))
        .filter((c) => c.code);
    })
    .catch(() => {});

  // Registered first, so it runs before the isolation listener below.
  window.addEventListener(
    "keydown",
    (e) => {
      if (!alive()) return;
      // Cmd/Ctrl + = - 0 step the document zoom shown in the toolbar (the
      // browser's own zoom would just be cancelled out for the page).
      if (host && !panic && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        const c = e.code;
        const dir = c === "Equal" || c === "NumpadAdd" ? 1 : c === "Minus" || c === "NumpadSubtract" ? -1 : c === "Digit0" || c === "Numpad0" ? 0 : null;
        if (dir !== null) {
          e.preventDefault();
          e.stopImmediatePropagation();
          stepZoom(dir);
          return;
        }
      }
      if (e.repeat) return;
      // Diagnostics: the last few modifier combos the page saw.
      if ((e.altKey || e.ctrlKey || e.metaKey) && !/^(Alt|Shift|Control|Meta|OS)(Left|Right)?$/.test(e.code)) {
        keyLog.push({ t: new Date().toISOString().slice(11, 19), code: e.code, key: e.key, alt: e.altKey, shift: e.shiftKey, ctrl: e.ctrlKey, meta: e.metaKey, hit: null });
        if (keyLog.length > 6) keyLog.shift();
      }
      const hit = shortcuts.find(
        (s) => s.code === e.code && s.alt === e.altKey && s.shift === e.shiftKey &&
          s.ctrl === e.ctrlKey && s.meta === e.metaKey
      );
      if (!hit) return;
      e.preventDefault(); // don't type "Î" into the editor
      e.stopImmediatePropagation();
      const entry = keyLog[keyLog.length - 1];
      if (entry) entry.hit = `${hit.command}: sent`;
      api.runtime
        .sendMessage({ type: "asd:key", command: hit.command })
        .then((r) => entry && (entry.hit = `${hit.command}: ${r && r.ok ? "background ran it" : "no reply from background"}`))
        .catch((err) => entry && (entry.hit = `${hit.command}: send failed (${err && err.message})`));
    },
    { capture: true }
  );

  // While the "/" menu is read from the site, its chat box has focus for a
  // moment; keys typed then belong to our prompt line, not the site.
  let slashKeys = "";
  window.addEventListener(
    "keydown",
    (e) => {
      if (!slashBusy || !e.isTrusted || (host && e.target instanceof Node && host.contains(e.target))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.length === 1) slashKeys += e.key;
      else if (e.key === "Backspace") slashKeys = slashKeys ? slashKeys.slice(0, -1) : "\b";
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    { capture: true }
  );

  // ---- Event isolation -----------------------------------------------------
  // Registered before any page script, in the capture phase on window, so the
  // site never sees keys/clicks aimed at our overlay (ChatGPT and Claude both
  // grab "type anywhere" keystrokes and would pull focus into their composer).
  const ISOLATE = [
    "keydown", "keyup", "keypress", "beforeinput", "input", "paste", "cut", "copy",
    "compositionstart", "compositionupdate", "compositionend",
    "drop", "dragover", "dragenter", "mousedown", "mouseup", "click", "dblclick", "mouseover",
    "pointerdown", "pointerup", "contextmenu", "wheel", "focusin", "focusout", "mouseout",
  ];
  // Editing events for the contenteditable document must keep travelling:
  // Firefox's editor listens at the window root, so stopping them here would
  // make the document impossible to type into. Sites ignore keys whose target
  // is an editable element, so these don't trigger their shortcuts.
  const EDITING = new Set([
    "keydown", "keyup", "keypress", "beforeinput", "input", "paste", "cut", "copy",
    "compositionstart", "compositionupdate", "compositionend", "drop", "dragover", "dragenter",
  ]);
  for (const type of ISOLATE) {
    window.addEventListener(
      type,
      (e) => {
        if (dead || !host || !(e.target instanceof Node) || !host.contains(e.target)) return;
        onOverlayEvent(e);
        // ...unless we handled it ourselves (e.g. a pasted image), which the
        // site must not also act on.
        if (EDITING.has(type) && !e.defaultPrevented && els.content && els.content.isContentEditable && els.content.contains(e.target)) return;
        e.stopImmediatePropagation();
      },
      { capture: true }
    );
  }

  // Keep focus in the overlay if the site tries to grab it.
  document.addEventListener(
    "focusin",
    (e) => {
      if (dead || !host || submitting || slashBusy || panic || !els.editor) return;
      if (e.target instanceof Node && host.contains(e.target)) return;
      setTimeout(() => {
        if (!host || submitting || slashBusy || panic) return;
        const back = lastFocus && host.contains(lastFocus) ? lastFocus : els.editor;
        back.focus({ preventScroll: true });
      }, 0);
    },
    true
  );

  // ---- DOM helper ------------------------------------------------------------
  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids) if (k) el.append(k);
    return el;
  }

  // ---- Overlay -------------------------------------------------------------
  const ZOOMS = [50, 75, 90, 100, 125, 150, 200];
  const STYLES = [
    ["p", "Normal text"],
    ["h1", "Heading 1"],
    ["h2", "Heading 2"],
    ["h3", "Heading 3"],
    ["h4", "Heading 4"],
  ];
  const SIZES = [8, 9, 10, 11, 12, 14, 18, 24, 30, 36];
  // The classic word-processor palette: grays, bright colors, then tints/shades.
  const PALETTE = [
    "#000000", "#434343", "#666666", "#999999", "#b7b7b7", "#cccccc", "#d9d9d9", "#efefef", "#f3f3f3", "#ffffff",
    "#980000", "#ff0000", "#ff9900", "#ffff00", "#00ff00", "#00ffff", "#4a86e8", "#0000ff", "#9900ff", "#ff00ff",
    "#e6b8af", "#f4cccc", "#fce5cd", "#fff2cc", "#d9ead3", "#d0e0e3", "#c9daf8", "#cfe2f3", "#d9d2e9", "#ead1dc",
    "#cc4125", "#e06666", "#f6b26b", "#ffd966", "#93c47d", "#76a5af", "#6d9eeb", "#6fa8dc", "#8e7cc3", "#c27ba0",
    "#85200c", "#990000", "#b45f06", "#bf9000", "#38761d", "#134f5c", "#1155cc", "#0b5394", "#351c75", "#741b47",
  ].map((c) => [c, c]);
  const STYLE_PREVIEW = {
    p: "font: 11pt Arial, sans-serif",
    h1: "font: 20pt Arial, sans-serif",
    h2: "font: 16pt Arial, sans-serif",
    h3: "font: 14pt Arial, sans-serif; color: #434343",
    h4: "font: 12pt Arial, sans-serif; color: #666",
  };

  function buildOverlay() {
    const ic = asd.icon;
    const tip = (label) => ({ "data-asd-tip": label, "aria-label": label });
    const btn = (cmd, kid, label, extra = "") =>
      h("span", { class: `asd-btn ${extra}`.trim(), "data-asd-cmd": cmd, ...tip(label) }, kid);
    const dd = (cmd, label, kids, extra = "") =>
      h("span", { class: `asd-btn asd-dd ${extra}`.trim(), "data-asd-cmd": cmd, ...tip(label) }, ...kids, ic("drop", "asd-ic-s"));
    const sep = (extra = "") => h("span", { class: `asd-sep ${extra}`.trim() });

    const menus = ["File", "Edit", "View", "Insert", "Format", "Tools", "Extensions", "Help"].map((m) =>
      h("span", { class: "asd-menu", "data-asd-menu": m, text: m })
    );

    // A plain <input>, like the prompt <textarea>: no contenteditable needed.
    els.title = h("input", {
      class: "asd-doctitle",
      type: "text",
      spellcheck: "false",
      autocomplete: "off",
      maxlength: "80",
      "aria-label": "Rename",
      "data-asd-tip": "Rename",
    });
    els.saved = h("span", { class: "asd-saved" });
    els.star = btn("star", ic("star"), "Star");
    els.avatar = h("span", { class: "asd-avatar", "data-asd-cmd": "avatar", ...tip("Account") }, ic("person"));
    els.avatarInput = h("input", { type: "file", accept: "image/*", hidden: true });
    els.avatarInput.addEventListener("change", onAvatarFile);

    const head = h(
      "div",
      { class: "asd-head" },
      h("span", { class: "asd-docicon", "data-asd-cmd": "noop" }, ic("docMark")),
      h(
        "div",
        { class: "asd-headmain" },
        h(
          "div",
          { class: "asd-titlerow" },
          els.title,
          els.star,
          btn("noop", ic("move"), "Move"),
          (els.cloud = btn("noop", ic("cloudDone"), "All changes saved", "asd-cloud")),
          els.saved
        ),
        h("nav", { class: "asd-menubar" }, ...menus)
      ),
      h(
        "div",
        { class: "asd-headright" },
        btn("noop", ic("history"), "Last edit was seconds ago", "asd-round"),
        btn("noop", ic("comments"), "Open comment history", "asd-round"),
        h(
          "span",
          { class: "asd-share", "data-asd-cmd": "noop" },
          h("span", { class: "asd-share-main" }, ic("lock", "asd-ic-s"), h("span", { text: "Share" })),
          h("span", { class: "asd-share-drop" }, ic("drop", "asd-ic-s"))
        ),
        h("span", { class: "asd-sparkle", "data-asd-cmd": "noop" }, ic("sparkle")),
        els.avatar,
        els.avatarInput
      )
    );

    els.zoomLabel = h("span", { text: "100%" });
    els.styleLabel = h("span", { text: "Normal text" });
    els.fontLabel = h("span", { class: "asd-ell", text: "Arial" });
    els.sizeInput = h("input", {
      class: "asd-sizebox",
      type: "text",
      inputmode: "decimal",
      maxlength: "4",
      spellcheck: "false",
      autocomplete: "off",
      "aria-label": "Font size",
      "data-asd-tip": "Font size",
    });
    els.modeLabel = h("span", { text: "Editing" });
    els.modeIcon = h("span", { class: "asd-modeicon" }, ic("pencil", "asd-ic-s"));

    const toolbar = h(
      "div",
      { class: "asd-toolbar" },
      btn("menus-search", ic("search"), "Search the menus (\u2325/)"),
      btn("undo", ic("undo"), "Undo"),
      btn("redo", ic("redo"), "Redo"),
      btn("print", ic("print"), "Print"),
      btn("spellcheck", ic("spellcheck"), "Spelling and grammar check", "asd-opt"),
      btn("noop", ic("paint"), "Paint format", "asd-opt"),
      dd("zoom", "Zoom", [els.zoomLabel], "asd-zoom"), sep(),
      dd("style", "Styles", [els.styleLabel], "asd-style"), sep(),
      dd("font", "Font", [els.fontLabel], "asd-font"), sep(),
      btn("size-dec", ic("remove"), "Decrease font size"),
      els.sizeInput,
      btn("size-inc", ic("add"), "Increase font size"), sep(),
      (els.bBold = btn("bold", ic("bold"), "Bold")),
      (els.bItalic = btn("italic", ic("italic"), "Italic")),
      (els.bUnderline = btn("underline", ic("underline"), "Underline")),
      h("span", { class: "asd-btn asd-colorbtn", "data-asd-cmd": "color", ...tip("Text color") },
        ic("textColor"), (els.colorBar = h("span", { class: "asd-colorbar" }))),
      btn("highlight-menu", ic("highlight"), "Highlight color"), sep(),
      btn("link", ic("link"), "Insert link", "asd-opt2"),
      btn("comment", ic("addComment"), "Add comment", "asd-opt2"),
      btn("image", ic("image"), "Insert image", "asd-opt2"), sep("asd-opt2"),
      dd("align", "Align & indent", [ic("alignLeft")]),
      btn("spacing", ic("lineSpacing"), "Line & paragraph spacing"),
      dd("bullets", "Checklist", [ic("checklist")], "asd-opt"),
      dd("bullets", "Bulleted list", [ic("bullets")]),
      dd("numbered", "Numbered list", [ic("numbered")]),
      btn("outdent", ic("indentLess"), "Decrease indent", "asd-opt"),
      btn("indent", ic("indentMore"), "Increase indent", "asd-opt"),
      btn("clear", ic("clear"), "Clear formatting", "asd-opt"),
      (els.moreBtn = btn("more", ic("moreVert"), "More", "asd-more")),
      h("span", { class: "asd-spacer" }),
      h("span", { class: "asd-btn asd-dd asd-mode", "data-asd-cmd": "mode", ...tip("Editing mode") },
        els.modeIcon, els.modeLabel, ic("drop", "asd-ic-s")),
      sep(),
      (els.compactBtn = btn("compact", ic("collapse"), "Hide the menus"))
    );

    els.toolbar = toolbar;
    els.tbItems = [...toolbar.children];

    // Ruler: labels count inches from the left margin, like a word processor.
    const marks = [h("span", { class: "asd-rnum", style: "left:0px", text: "1" })];
    for (let n = 1; n <= 7; n++) {
      marks.push(h("span", { class: "asd-rnum", style: `left:${96 + n * 96}px`, text: String(n) }));
    }
    els.rulerIn = h(
      "div",
      { class: "asd-ruler-in" },
      ...marks,
      h("span", { class: "asd-rmark asd-rmark-l" }),
      h("span", { class: "asd-rmark asd-rmark-r" })
    );
    els.ruler = h("div", { class: "asd-ruler", "aria-hidden": "true" }, els.rulerIn);

    els.notice = h("div", { class: "asd-notice", hidden: true });
    // Opt-out attributes writing-assistant extensions honor, so no floating
    // badge appears over the document or the prompt line.
    const NO_ASSIST = { "data-gramm": "false", "data-gramm_editor": "false", "data-enable-grammarly": "false" };
    els.content = h("div", { class: "asd-content", spellcheck: "true", ...NO_ASSIST });
    els.editor = h("textarea", {
      class: "asd-editor",
      rows: "1",
      spellcheck: "true",
      "aria-label": "Document body",
      ...NO_ASSIST,
    });
    els.sheets = h("div", { class: "asd-sheets", "aria-hidden": "true" }, h("div", { class: "asd-sheet" }));
    els.comments = h("div", { class: "asd-comments" });
    els.chips = h("div", { class: "asd-chips", hidden: true });
    els.hl = h("div", { class: "asd-hl", "aria-hidden": "true" });
    els.page = h("div", { class: "asd-page" }, els.sheets, els.content, els.chips, els.hl, els.editor, els.comments);
    els.imageInput = h("input", { type: "file", accept: "image/*", hidden: true });
    els.attachInput = h("input", { type: "file", multiple: true, hidden: true });
    els.imageInput.addEventListener("change", () => {
      for (const f of els.imageInput.files) insertImage(f);
      els.imageInput.value = "";
    });
    els.attachInput.addEventListener("change", () => {
      attach([...els.attachInput.files]);
      els.attachInput.value = "";
    });
    els.outlineBtn = h("span", { class: "asd-outline", "data-asd-cmd": "outline", ...tip("Show tabs & outlines") }, ic("outline"));
    els.outlinePanel = h("div", { class: "asd-outlinepanel", hidden: true });
    els.scroll = h("main", { class: "asd-scroll" }, els.page);
    scrollbar = asd.makeScrollbar(els.scroll, pageInfo);
    els.vrulerIn = h("div", { class: "asd-vruler-in" });

    host = h(
      "div",
      { id: "asd-root", class: "asd-root", translate: "no" },
      (els.top = h("header", { class: "asd-top" }, head, toolbar, els.ruler,
        (els.overbar = h("div", { class: "asd-overbar", hidden: true })))),
      els.notice,
      h(
        "div",
        { class: "asd-body" },
        (els.vruler = h("span", { class: "asd-vruler", "aria-hidden": "true" }, els.vrulerIn)),
        els.scroll,
        els.outlineBtn,
        els.outlinePanel,
        scrollbar.track,
        scrollbar.bubble,
        els.imageInput,
        els.attachInput,
        (els.toast = h("div", { class: "asd-toast", hidden: true })),
        h("span", { class: "asd-sidetab", "data-asd-cmd": "noop", ...tip("Show side panel") }, ic("chevronLeft"))
      )
    );
    els.scroll.addEventListener("scroll", onPageScroll, { passive: true });
    // Any height change (streaming, fonts, edits, pictures) re-paginates.
    new ResizeObserver(() => schedulePaginate()).observe(els.content);
    new ResizeObserver(() => fitToolbar()).observe(els.toolbar);
    setTitleText(docName());
    buildVRuler(1);
    applyAll();
    return host;
  }

  // Everything driven by settings, applied in one place.
  function applyAll() {
    if (!host) return;
    const f = asd.FONTS[settings.docFont] || asd.FONTS.arial;
    const size = settings.docSize || f.size;
    els.page.style.fontFamily = f.css;
    els.page.style.fontSize = `${size}pt`;
    els.page.style.lineHeight = String(settings.lineSpacing || 1.15);
    els.fontLabel.textContent = f.label;
    if (document.activeElement !== els.sizeInput) els.sizeInput.value = String(shownSize());
    const z = zoom();
    els.zoomLabel.textContent = `${zoomPct()}%`;
    // "Real page size" also undoes browser zoom for the toolbars and menus,
    // so they match the editor at 100% whatever the site's zoom is.
    const cz = chromeZoom();
    host.style.setProperty("--asd-cz", String(cz));
    els.page.style.zoom = String(z);
    els.rulerIn.style.zoom = String(z / cz); // inside the zoomed header
    els.vrulerIn.style.zoom = String(z);
    const editing = settings.editMode !== "viewing";
    els.content.contentEditable = editing ? "true" : "false";
    els.modeLabel.textContent = editing ? "Editing" : "Viewing";
    els.modeIcon.replaceChildren(asd.icon(editing ? "pencil" : "eye", "asd-ic-s"));
    host.classList.toggle("asd-dark", darkActive());
    host.classList.toggle("asd-compact", !!settings.compact);
    els.compactBtn.replaceChildren(asd.icon(settings.compact ? "expand" : "collapse"));
    els.compactBtn.setAttribute("data-asd-tip", settings.compact ? "Show the menus" : "Hide the menus");
    host.classList.toggle("asd-noruler", settings.showRuler === false);
    const starred = !!(settings.starred || {})[chatKey()];
    els.star.replaceChildren(asd.icon(starred ? "starFilled" : "star"));
    els.star.classList.toggle("asd-on", starred);
    renderAvatar();
    schedulePaginate();
    fitToolbar(); // labels (zoom, font) change the toolbar's width
  }

  // The chosen zoom (100% = a real 8.5in page) divided by the browser's own
  // zoom for this site, so a site left at 110% doesn't blow the document up.
  // Dark theme: on request, or automatically when Dark Reader darkens the page
  // (it marks <html data-darkreader-scheme="dark">; it can't restyle our
  // extension stylesheet itself).
  const darkReaderOn = () => html.getAttribute("data-darkreader-scheme") === "dark";
  const darkActive = () => settings.theme === "dark" || (settings.theme !== "light" && darkReaderOn());
  new MutationObserver(() => host && host.classList.toggle("asd-dark", darkActive())).observe(html, {
    attributes: true,
    attributeFilter: ["data-darkreader-scheme", "data-darkreader-mode"],
  });

  const zoomPct = () => (settings.zoom || {})[adapter.id] || 100;
  const zoom = () => zoomPct() / 100 / (settings.compensateZoom === false ? 1 : browserZoom);
  const chromeZoom = () => (settings.compensateZoom === false ? 1 : 1 / browserZoom);

  // Browser zoom isn't exposed to pages; derive it from devicePixelRatio
  // (= screen density x zoom). Screen densities: Macs 2 (Retina) or 1;
  // elsewhere common OS scale factors. Pick the density that leaves a
  // standard browser zoom level, preferring no zoom.
  const STD_ZOOMS = [0.3, 0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.2, 1.25, 1.33, 1.5, 1.7, 1.75, 2, 2.4, 2.5, 3];
  function detectBrowserZoom() {
    const dpr = window.devicePixelRatio || 1;
    const bases = IS_MAC ? [dpr >= 1.4 ? 2 : 1] : [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3];
    let best = null;
    for (const b of bases) {
      const z = dpr / b;
      const snapped = STD_ZOOMS.find((s) => Math.abs(s - z) < 0.02);
      if (snapped && (best === null || Math.abs(snapped - 1) < Math.abs(best - 1))) best = snapped;
    }
    return best || (IS_MAC ? dpr / bases[0] : 1);
  }
  let browserZoom = detectBrowserZoom();
  (function watchZoom() {
    const mq = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mq.addEventListener("change", () => {
      browserZoom = detectBrowserZoom();
      if (host) applyAll();
      watchZoom();
    }, { once: true });
  })();

  // ---- Pages and rulers ------------------------------------------------------
  // Content flows over separate 8.5x11 sheets: any block that would cross a
  // sheet's bottom margin is pushed to the top margin of the next sheet.
  // Geometry is in unzoomed CSS px; measured rects are divided by the zoom.
  const SHEET = 1056; // 11in
  const GAP = 12;
  const PITCH = SHEET + GAP;
  const MARGIN = 96; // 1in
  const LEAF = "p, li, h1, h2, h3, h4, h5, h6, pre, table, blockquote, hr, .asd-pb, .asd-editor";
  let paginateTimer = null;
  let sheetCount = 1;

  function schedulePaginate() {
    if (paginateTimer) return;
    paginateTimer = setTimeout(() => {
      paginateTimer = null;
      paginate();
    }, 120);
  }

  function paginate() {
    if (!host || !els.page) return;
    const z = zoom();
    for (const el of els.page.querySelectorAll("[data-asd-push]")) {
      el.style.marginTop = "";
      el.removeAttribute("data-asd-push");
    }
    const top0 = els.page.getBoundingClientRect().top;
    const leaves = [...els.page.querySelectorAll(LEAF)].filter((el) => !el.querySelector(LEAF));
    let forceBreak = false;
    for (const el of leaves) {
      if (el.classList.contains("asd-pb")) {
        forceBreak = true;
        continue;
      }
      const r = el.getBoundingClientRect();
      const hgt = r.height / z;
      if (forceBreak && hgt) {
        forceBreak = false;
        const y0 = (r.top - top0) / z;
        const target0 = (Math.floor(y0 / PITCH) + 1) * PITCH + MARGIN;
        const mt0 = parseFloat(getComputedStyle(el).marginTop) || 0;
        el.style.marginTop = `${mt0 + target0 - y0}px`;
        el.setAttribute("data-asd-push", "");
        const off0 = target0 - (el.getBoundingClientRect().top - top0) / z; // collapsing margins
        if (Math.abs(off0) > 0.5) el.style.marginTop = `${mt0 + target0 - y0 + off0}px`;
        continue;
      }
      if (!hgt || hgt > SHEET - 2 * MARGIN) continue; // can't fit on any sheet; let it cross
      const y = (r.top - top0) / z;
      const k = Math.floor(y / PITCH);
      if (y + hgt <= k * PITCH + SHEET - MARGIN) continue;
      const target = (k + 1) * PITCH + MARGIN;
      const mt = parseFloat(getComputedStyle(el).marginTop) || 0;
      el.style.marginTop = `${mt + target - y}px`;
      el.setAttribute("data-asd-push", "");
      // Collapsing margins can swallow part of the push; correct once.
      const off = target - (el.getBoundingClientRect().top - top0) / z;
      if (Math.abs(off) > 0.5) el.style.marginTop = `${mt + target - y + off}px`;
    }
    const lastBottom = Math.max(els.editor.getBoundingClientRect().bottom, els.content.getBoundingClientRect().bottom);
    const bottom = (lastBottom - top0) / z + MARGIN;
    const n = Math.max(1, Math.ceil(bottom / PITCH));
    if (n !== sheetCount || els.sheets.childElementCount !== n) {
      sheetCount = n;
      els.sheets.replaceChildren(...Array.from({ length: n }, () => h("div", { class: "asd-sheet" })));
      buildVRuler(n);
    }
    els.page.style.minHeight = `${n * PITCH - GAP}px`;
    layoutRulers();
    positionComments();
    renderHighlight();
    if (scrollbar) scrollbar.update();
  }

  function pageInfo() {
    const z = zoom();
    const pad = parseFloat(getComputedStyle(els.scroll).paddingTop) || 0;
    const y = (els.scroll.scrollTop + els.scroll.clientHeight / 3 - pad) / z;
    return { page: Math.min(sheetCount, Math.max(1, Math.floor(y / PITCH) + 1)), pages: sheetCount };
  }

  function buildVRuler(n) {
    if (!els.vrulerIn) return;
    const labels = [];
    for (let k = 0; k < n; k++) {
      labels.push(h("span", { class: "asd-vnum", style: `top:${k * PITCH}px`, text: "1" }));
      for (let i = 1; i <= 9; i++) {
        labels.push(h("span", { class: "asd-vnum", style: `top:${k * PITCH + MARGIN + i * 96}px`, text: String(i) }));
      }
    }
    els.vrulerIn.replaceChildren(...labels);
    els.vrulerIn.style.height = `${n * PITCH}px`;
    onPageScroll();
  }

  function onPageScroll() {
    if (!els.vrulerIn || !els.scroll) return;
    const pad = parseFloat(getComputedStyle(els.scroll).paddingTop) || 0;
    els.vrulerIn.style.transform = `translateY(${(pad - els.scroll.scrollTop) / zoom()}px)`;
  }

  // Keep the horizontal ruler over the page, not the window.
  function layoutRulers() {
    if (!els.rulerIn || !els.page) return;
    const pr = els.page.getBoundingClientRect();
    const rr = els.ruler.getBoundingClientRect();
    els.rulerIn.style.marginLeft = `${Math.round((pr.left - rr.left) / zoom())}px`;
  }

  // ---- Toolbar overflow --------------------------------------------------------
  // Tools that don't fit move, rightmost first, into the row "⋮" opens; they
  // move back when there's room. Measured, so it works at any width or zoom.
  function fitToolbar() {
    const tb = els.toolbar;
    if (!tb || !tb.isConnected || !tb.clientWidth) return;
    const items = els.tbItems;
    const more = items.indexOf(els.moreBtn);
    tb.replaceChildren(...items);
    els.moreBtn.hidden = true;
    // Whole groups move (the ones between separators), so e.g. − 11 + stay together.
    const groups = [[]];
    for (const el of items.slice(0, more)) {
      if (el.classList.contains("asd-sep")) groups.push([el]);
      else groups[groups.length - 1].push(el);
    }
    const fits = () => tb.scrollWidth <= tb.clientWidth + 1;
    if (!fits()) els.moreBtn.hidden = false;
    const moved = [];
    while (!fits() && groups.length > 1) {
      const g = groups.pop();
      for (const el of g) el.remove();
      moved.unshift(...g);
    }
    while (moved[0] && moved[0].classList.contains("asd-sep")) moved.shift(); // row starts with a tool
    els.overbar.replaceChildren(...moved);
    if (!moved.length) {
      els.overbar.hidden = true;
      els.moreBtn.classList.remove("asd-open");
    } else if (!els.overbar.hidden) {
      placeOverbar();
    }
  }

  function placeOverbar() {
    const tb = els.toolbar;
    els.overbar.style.top = `${tb.offsetTop + tb.offsetHeight + 4}px`;
  }

  window.addEventListener("resize", () => {
    if (!host) return;
    fitToolbar();
    layoutRulers();
    schedulePaginate();
  });

  function setSaving(on) {
    if (!els.saved) return;
    els.saved.textContent = on ? "Saving…" : "";
    host.classList.toggle("asd-saving", on);
  }

  // ---- Mount / unmount ----------------------------------------------------------
  function mount() {
    if (!host) {
      buildOverlay();
      rendered.clear();
      draftKey = chatKey();
      els.editor.value = drafts.get(draftKey) || "";
      pullDraft();
    }
    if (!host.isConnected) html.appendChild(host);
    html.setAttribute("data-asd-on", "");
    host.classList.toggle("asd-panic", panic);
    setTitleText(docName());
    sizeTitle();
    clearPreload();
    startTabDisguise();
    startSync();
    schedulePaginate();
    if (!panic) els.editor.focus({ preventScroll: true });
  }

  function unmount() {
    if (els.editor) {
      // Hand the draft to the site's own chat box; keep it here only if that fails.
      const v = els.editor.value;
      if (v.trim() && asd.writeDraft(adapter, v)) drafts.delete(chatKey());
      else drafts.set(chatKey(), v);
    }
    closeSlash();
    stopSync();
    stopTabDisguise();
    asd.menu.close();
    if (host) host.remove();
    host = null;
    els = {};
    scrollbar = null;
    lastFocus = null;
    pending = null;
    rendered.clear();
    html.removeAttribute("data-asd-on");
    clearPreload();
  }

  // Our node lives on <html>, outside <body>; re-attach if a framework drops it.
  new MutationObserver(() => {
    if (host && !host.isConnected && wantsOverlay()) html.appendChild(host);
  }).observe(html, { childList: true });

  function apply() {
    if (dead) return;
    if (!wantsOverlay()) return unmount();
    if (document.readyState === "loading") {
      // Wait for the parser so our node never sits between <head> and <body>
      // during hydration. Body stays hidden by the preload rule meanwhile.
      document.addEventListener("DOMContentLoaded", apply, { once: true });
      return;
    }
    mount();
  }

  function setPanic(on) {
    if (dead) return;
    panic = on;
    if (on) {
      mount();
      asd.menu.close();
      if (document.activeElement && host.contains(document.activeElement)) document.activeElement.blur();
    } else {
      apply();
    }
    if (host) host.classList.toggle("asd-panic", panic);
  }

  // ---- Tab disguise ---------------------------------------------------------
  let originalTitle = null;
  let headObserver = null;
  let addedIcon = null;

  const iconLinks = () =>
    [...document.querySelectorAll("link[rel~='icon'], link[rel='shortcut icon']")].filter((l) => l !== addedIcon);

  // Document name: per-chat rename > the site's chat title > default title.
  let lastSetTitle = null;
  function docName() {
    const o = (settings.titleOverrides || {})[chatKey()];
    if (o) return o;
    if (settings.titleFromChat) {
      const t = adapter.cleanTitle(originalTitle ?? document.title);
      if (t) return t;
    }
    return settings.docTitle;
  }

  function enforceTab() {
    // Anything other than the title we set last came from the site (it
    // names the chat, or navigated): that is the real title to restore later.
    if (document.title !== lastSetTitle) originalTitle = document.title;
    const want = docName();
    if (document.title !== want) document.title = want;
    lastSetTitle = want;
    setTitleText(want);
    for (const l of iconLinks()) {
      if (!l.hasAttribute("data-asd-href")) l.setAttribute("data-asd-href", l.getAttribute("href") || "");
      if (l.getAttribute("href") !== FAVICON) l.setAttribute("href", FAVICON);
    }
    if (!addedIcon) addedIcon = h("link", { rel: "icon", href: FAVICON, "data-asd-own": "" });
    if (!addedIcon.isConnected) document.head.appendChild(addedIcon);
  }

  function startTabDisguise() {
    if (!document.head) {
      document.addEventListener("DOMContentLoaded", () => host && startTabDisguise(), { once: true });
      return;
    }
    if (headObserver) return enforceTab();
    for (const l of document.querySelectorAll("link[data-asd-restored]")) l.remove();
    if (originalTitle === null) originalTitle = document.title;
    enforceTab();
    headObserver = new MutationObserver(() => enforceTab());
    headObserver.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["href"],
    });
  }

  function stopTabDisguise() {
    if (!headObserver) return;
    headObserver.disconnect();
    headObserver = null;
    // Our icon goes first: Firefox re-picks the tab icon only when a link is
    // added or changed, never when one is removed.
    if (addedIcon) addedIcon.remove();
    addedIcon = null;
    let restore = null;
    for (const l of document.querySelectorAll("link[data-asd-href]")) {
      l.setAttribute("href", l.getAttribute("data-asd-href"));
      l.removeAttribute("data-asd-href");
      if (!restore && /\bicon\b/i.test(l.rel) && !/apple/i.test(l.rel)) restore = l;
    }
    // ...and then a newly added copy of the site's icon, so Firefox switches
    // back even if it ignored the href changes. Removed on the next start.
    if (restore && document.head) {
      const c = restore.cloneNode(false);
      c.setAttribute("data-asd-restored", "");
      document.head.appendChild(c);
    }
    if (originalTitle !== null) document.title = originalTitle;
    originalTitle = null;
    lastSetTitle = null;
  }

  // ---- Rendering the conversation --------------------------------------------
  const rendered = new Map(); // site message element -> { node, sig }
  let bodyObserver = null;
  let syncTimer = null;
  let healthTimer = null;
  let pending = null; // { node, users } prompt shown before the site echoes it

  function scheduleSync() {
    if (syncTimer) return;
    syncTimer = setTimeout(() => {
      syncTimer = null;
      sync();
    }, 60);
  }

  let observed = null;
  function observeBody() {
    const target = document.body || html; // panic can fire before <body> exists
    if (observed === target) return;
    if (bodyObserver) bodyObserver.disconnect();
    bodyObserver = new MutationObserver(scheduleSync);
    bodyObserver.observe(target, { childList: true, subtree: true, characterData: true });
    observed = target;
  }

  function startSync() {
    observeBody();
    if (!healthTimer) healthTimer = setInterval(sync, 1000); // safety net if body gets swapped
    scheduleSync();
  }

  function stopSync() {
    if (bodyObserver) bodyObserver.disconnect();
    bodyObserver = null;
    observed = null;
    clearInterval(healthTimer);
    healthTimer = null;
    clearTimeout(syncTimer);
    syncTimer = null;
  }

  function promptBlock(text) {
    const block = h("div", { class: `asd-block asd-user asd-prompt-${settings.prompts}` });
    for (const line of text.split(/\n+/)) block.append(h("p", { text: line }));
    return block;
  }

  let lastHref = location.href;
  function sync() {
    if (!host || !els.content) return;
    observeBody();
    const sc = els.scroll;
    const nearBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 160;

    const msgs = asd.messagesOf(adapter);
    const seen = new Set();
    let prev = null;
    let changed = false;
    if (location.href !== lastHref) {
      lastHref = location.href;
      if (headObserver) enforceTab(); // new chat: per-chat name may differ
      applyAll(); // per-chat star
      switchDraft();
    }
    if (!els.editor.value) pullDraft(true);
    const users = msgs.filter((m) => m.role === "user").length;
    if (pending && (users > pending.users || Date.now() - pending.at > 20000)) {
      pending.node.remove();
      pending = null;
      changed = true;
    }
    for (const { el: m, role } of msgs) {
      if (role === "user" && settings.prompts === "hidden") continue;
      const parts = adapter.content(m, role);
      const sig = role + settings.prompts + asd.signature(parts);
      let r = rendered.get(m);
      if (!r || r.sig !== sig) {
        let block;
        if (role === "user") {
          block = promptBlock(parts.map((p) => p.innerText || p.textContent || "").join("\n").trim());
        } else {
          block = h("div", { class: "asd-block asd-assistant" });
          block.append(asd.renderNodes(parts, adapter.junk));
        }
        if (r && r.node.isConnected) r.node.replaceWith(block);
        r = { node: block, sig };
        changed = true;
        rendered.set(m, r);
      }
      seen.add(m);
      const expected = prev ? prev.nextSibling : els.content.firstChild;
      if (r.node !== expected) {
        els.content.insertBefore(r.node, expected);
        changed = true;
      }
      prev = r.node;
    }
    for (const [m, r] of rendered) {
      if (!seen.has(m)) {
        r.node.remove();
        rendered.delete(m);
        changed = true;
      }
    }
    if (changed) {
      schedulePaginate();
      if (!els.outlinePanel.hidden) renderOutline();
    }

    const busy = asd.isBusy(adapter);
    setSaving(busy || submitting);
    if (nearBottom && changed) sc.scrollTop = sc.scrollHeight;

    // Visible failure instead of silent breakage.
    if (!busy && !msgs.length && !asd.first(adapter.sel.input) && document.readyState === "complete") {
      missingSince = missingSince || Date.now();
      if (Date.now() - missingSince > 8000) showNotice("chat input not found");
    } else if (missingSince) {
      missingSince = 0;
      if (noticeKind === "health") hideNotice();
    }
  }
  let missingSince = 0;
  let noticeKind = null;

  function showNotice(part, kind = "health") {
    if (!els.notice) return;
    noticeKind = kind;
    els.notice.textContent =
      `Adapter broken for ${location.hostname}: ${part}. ` +
      `Turn the disguise off to use the site directly, or the page may not be a chat.`;
    els.notice.hidden = false;
  }
  function hideNotice() {
    if (els.notice) els.notice.hidden = true;
    noticeKind = null;
  }

  // ---- Prompt editor ---------------------------------------------------------
  function autosize() {
    const e = els.editor;
    e.style.height = "auto";
    e.style.height = e.scrollHeight + "px";
    schedulePaginate();
  }

  async function submit() {
    const text = els.editor.value.trim();
    if (!text || submitting) return;
    if (asd.isBusy(adapter)) return; // site is still answering
    submitting = true;
    setSaving(true);
    // Your prompt stays in the document right away, until the site echoes it.
    const users = asd.messagesOf(adapter).filter((m) => m.role === "user").length;
    if (settings.prompts !== "hidden") {
      const node = promptBlock(text);
      node.classList.add("asd-pending");
      els.content.append(node);
      pending = { node, users, at: Date.now() };
    }
    els.editor.value = "";
    autosize();
    closeSlash();
    renderHighlight();
    lastSent = { text, at: Date.now() };
    const cmd = commandOf(text);
    try {
      if (cmd) await asd.submitCommand(adapter, cmd.label, cmd.rest);
      else await asd.submit(adapter, text);
      if (noticeKind === "submit") hideNotice();
      els.chips.replaceChildren();
      els.chips.hidden = true;
    } catch (err) {
      if (pending) {
        pending.node.remove();
        pending = null;
      }
      if (els.editor) {
        els.editor.value = text; // give the prompt back
        autosize();
        renderHighlight();
      }
      showNotice(err instanceof asd.AdapterError ? err.part : String(err), "submit");
      console.warn("[AI Screen Disguise]", adapter.id, err);
    } finally {
      submitting = false;
      if (els.editor && !panic) els.editor.focus({ preventScroll: true });
      scheduleSync();
    }
  }

  // ---- Per-chat drafts --------------------------------------------------------
  // A half-written prompt belongs to its chat, like the sites' own drafts.
  const drafts = new Map();
  let draftKey = null;

  // Text in the site's chat box (typed there with the disguise off, or a draft
  // the site restored) moves into the prompt line; the box is then emptied so
  // it isn't sent twice.
  let lastSent = { text: "", at: 0 };
  function pullDraft(fromSync = false) {
    if (!els.editor || els.editor.value || submitting || slashBusy || panic) return;
    // While a message is going out the box can still hold it for a moment.
    if (fromSync && (asd.isBusy(adapter) || Date.now() - lastSent.at < 8000)) return;
    const t = asd.readDraft(adapter);
    if (!t || t === "/" || t === lastSent.text) return;
    els.editor.value = t;
    asd.writeDraft(adapter, "");
    autosize();
    renderHighlight();
  }

  function switchDraft() {
    if (!els.editor) return;
    const k = chatKey();
    if (k === draftKey) return;
    const from = draftKey ? draftKey.slice(location.host.length) : "";
    // A new chat gets its own address once the first reply starts; whatever
    // is typed by then stays.
    if (from !== adapter.newChatPath && from !== "/") {
      drafts.set(draftKey, els.editor.value);
      els.editor.value = drafts.get(k) || "";
      autosize();
    }
    drafts.delete(k);
    draftKey = k;
    closeSlash();
    renderHighlight();
  }

  // ---- "/" commands ---------------------------------------------------------
  // The list comes from the site's own "/" menu (Claude: files, Doc, Slides,
  // skills...). Picking one writes "/name " and highlights it; sending picks
  // it in the site's menu so the site gets its real command.
  let slashBusy = false;
  let slashCache = null; // { at, items: [{ label, desc, newGroup }] }
  let slash = null; // { el, shown: [item], idx }

  function commandOf(text) {
    if (!text.startsWith("/") || !slashCache) return null;
    const low = text.toLowerCase();
    let best = null;
    for (const it of slashCache.items) {
      const l = it.label.toLowerCase();
      if (!low.startsWith("/" + l)) continue;
      const next = text.charAt(l.length + 1);
      if (next && !/\s/.test(next)) continue;
      if (!best || it.label.length > best.label.length) best = it;
    }
    return best && { label: best.label, rest: text.slice(best.label.length + 1).trim() };
  }

  function renderHighlight() {
    if (!els.hl || !els.editor) return;
    const v = els.editor.value;
    const cmd = commandOf(v);
    if (!cmd) {
      els.hl.hidden = true;
      return;
    }
    const n = cmd.label.length + 1;
    els.hl.replaceChildren(h("mark", { text: v.slice(0, n) }), document.createTextNode(v.slice(n)));
    const e = els.editor;
    els.hl.style.top = `${e.offsetTop}px`;
    els.hl.style.left = `${e.offsetLeft}px`;
    els.hl.style.width = `${e.offsetWidth}px`;
    els.hl.hidden = false;
  }

  async function loadSlash() {
    if (slashBusy) return null;
    // A list is kept 5 minutes; an empty result is retried sooner.
    if (slashCache && Date.now() - slashCache.at < (slashCache.items.length ? 5 * 60e3 : 15e3)) return slashCache.items;
    const input = asd.first(adapter.sel.input);
    const siteText = input ? (input.value ?? input.innerText ?? "").trim() : "";
    if (!input || (siteText && siteText !== "/")) {
      asd.slashLog = input ? "skipped: the site's chat box has its own draft" : "skipped: chat input not found";
      return slashCache ? slashCache.items : null; // keep the site's own draft
    }
    slashBusy = true;
    slashKeys = "";
    let items = [];
    try {
      items = await asd.slashList(adapter);
    } catch (err) {
      console.warn("[AI Screen Disguise] slash menu", err);
    } finally {
      slashBusy = false;
    }
    slashCache = { at: Date.now(), items };
    if (els.editor && !panic) {
      if (slashKeys) {
        els.editor.value = slashKeys === "\b" ? els.editor.value.slice(0, -1) : els.editor.value + slashKeys.replace(/^\b/, "");
        slashKeys = "";
        autosize();
      }
      els.editor.focus({ preventScroll: true });
      els.editor.setSelectionRange(els.editor.value.length, els.editor.value.length);
    }
    return items;
  }

  async function updateSlash() {
    const m = /^\/(\S*)$/.exec(els.editor.value);
    if (!m || els.editor.selectionEnd !== els.editor.value.length) return closeSlash();
    const items = await loadSlash();
    if (!items || !els.editor) return;
    const m2 = /^\/(\S*)$/.exec(els.editor.value); // typing went on meanwhile
    if (!m2) return closeSlash();
    renderHighlight();
    const q = m2[1].toLowerCase();
    const shown = items
      .filter((it) => it.label.toLowerCase().replace(/\s+/g, "-").includes(q))
      .sort((a, b) => (q ? +!a.label.toLowerCase().startsWith(q) - +!b.label.toLowerCase().startsWith(q) : 0));
    if (!shown.length) return closeSlash();
    showSlash(shown);
  }

  const slashIcon = (label) =>
    /add files|upload|attach/i.test(label) ? "attach" : /^(doc|document)s?$/i.test(label) ? "docMark"
      : /^slides?$/i.test(label) ? "image" : /^design$/i.test(label) ? "paint" : /^dashboard$/i.test(label) ? "chart" : "pencil";

  function showSlash(shown) {
    if (!slash) {
      slash = { el: h("div", { class: "asd-pop asd-slash", role: "listbox" }), shown: [], idx: 0 };
      els.page.append(slash.el);
    }
    slash.shown = shown;
    slash.idx = Math.min(slash.idx, shown.length - 1);
    const rows = [];
    shown.forEach((it, i) => {
      if (i && it.newGroup && !shown[i - 1].newGroup) rows.push(h("div", { class: "asd-pop-sep" }));
      const row = h("div", { class: "asd-pop-item", role: "option", "data-i": String(i) },
        asd.icon(slashIcon(it.label), "asd-ic-s asd-pop-icon"),
        h("span", { class: "asd-pop-label", text: it.label }));
      if (it.desc) row.setAttribute("data-asd-tip", it.desc);
      rows.push(row);
    });
    slash.el.replaceChildren(h("div", { class: "asd-slash-head", text: "Commands" }), ...rows);
    const e = els.editor;
    const own = chromeZoom() / zoom(); // effective size = the menus' size
    slash.el.style.zoom = String(own);
    slash.el.style.left = `${e.offsetLeft / own}px`;
    slash.el.style.top = `${(e.offsetTop + e.offsetHeight + 4) / own}px`;
    setSlashIdx(slash.idx);
  }

  function setSlashIdx(i) {
    if (!slash) return;
    slash.idx = i;
    for (const r of slash.el.querySelectorAll(".asd-pop-item")) {
      const on = +r.dataset.i === i;
      r.classList.toggle("asd-active", on);
      if (on) r.scrollIntoView({ block: "nearest" });
    }
  }

  function closeSlash() {
    if (slash) slash.el.remove();
    slash = null;
  }

  function pickSlash(i) {
    const it = slash && slash.shown[i];
    closeSlash();
    if (!it) return;
    if (slashIcon(it.label) === "attach") {
      els.editor.value = "";
      els.attachInput.click(); // our own picker; files go to the site as before
    } else {
      els.editor.value = `/${it.label} `;
    }
    autosize();
    renderHighlight();
    els.editor.focus({ preventScroll: true });
    els.editor.setSelectionRange(els.editor.value.length, els.editor.value.length);
  }

  // Returns true when the key was for the "/" menu.
  function slashKey(e) {
    const n = slash.shown.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      setSlashIdx((slash.idx + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
    } else if ((e.key === "Enter" && !e.isComposing) || e.key === "Tab") {
      pickSlash(slash.idx);
    } else if (e.key === "Escape") {
      closeSlash();
    } else {
      return false;
    }
    e.preventDefault();
    return true;
  }

  // ---- Title ---------------------------------------------------------------
  const editingTitle = () => !!els.title && document.activeElement === els.title;

  // Width follows the text, like a document name field.
  function sizeTitle() {
    if (!els.title) return;
    if (!els.title.isConnected) return; // measured again on mount
    const ctx = (sizeTitle.c ||= document.createElement("canvas").getContext("2d"));
    // Longhands: Firefox doesn't serialize the computed `font` shorthand.
    const cs = getComputedStyle(els.title);
    ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    els.title.style.width = `${Math.ceil(ctx.measureText(els.title.value || " ").width) + 16}px`;
  }

  function setTitleText(v) {
    if (!els.title || editingTitle() || els.title.value === v) return;
    els.title.value = v;
    sizeTitle();
  }

  function commitTitle() {
    if (!els.title) return;
    const v = els.title.value.replace(/\s+/g, " ").trim().slice(0, 80);
    const overrides = { ...(settings.titleOverrides || {}) };
    delete overrides[chatKey()];
    settings.titleOverrides = overrides;
    const auto = docName();
    if (v && v !== auto) overrides[chatKey()] = v;
    // Keep the map small: newest 300 names.
    const keys = Object.keys(overrides);
    for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete overrides[k];
    els.title.value = docName();
    sizeTitle();
    if (headObserver) enforceTab();
    api.storage.local.set({ titleOverrides: overrides });
  }

  // ---- Document commands -------------------------------------------------------
  const save = (obj) => api.storage.local.set(obj);

  function selectionInContent() {
    const sel = window.getSelection();
    return !!(sel && sel.rangeCount && els.content && els.content.contains(sel.anchorNode));
  }

  // Runs an editing command on the document selection (local edits only).
  const execDoc = (cmd, value) => exec(cmd, value);
  function exec(cmd, value = null) {
    if (!selectionInContent() || !els.content.isContentEditable) return false;
    try {
      document.execCommand("styleWithCSS", false, cmd === "hiliteColor" || cmd === "foreColor");
      return document.execCommand(cmd, false, value);
    } catch {
      return false;
    } finally {
      updateToolbarState();
      schedulePaginate();
    }
  }

  function blockTag() {
    const sel = window.getSelection();
    let n = sel && sel.anchorNode;
    while (n && n !== els.content) {
      if (n.nodeType === 1 && /^(p|h[1-6]|li|pre|blockquote)$/.test(n.localName)) return n.localName;
      n = n.parentNode;
    }
    return "p";
  }

  function updateToolbarState() {
    if (!host || !selectionInContent()) return;
    const q = (c) => {
      try {
        return document.queryCommandState(c);
      } catch {
        return false;
      }
    };
    if (document.activeElement !== els.sizeInput) els.sizeInput.value = String(shownSize());
    els.bBold.classList.toggle("asd-on", q("bold"));
    els.bItalic.classList.toggle("asd-on", q("italic"));
    els.bUnderline.classList.toggle("asd-on", q("underline"));
    const tag = blockTag();
    const st = STYLES.find(([t]) => t === tag);
    els.styleLabel.textContent = st ? st[1] : "Normal text";
  }
  document.addEventListener("selectionchange", () => host && updateToolbarState());

  const ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
  function stepZoom(dir) {
    const cur = zoomPct();
    const next = dir === 0 ? 100
      : dir > 0 ? ZOOM_STEPS.find((z) => z > cur) ?? cur
      : [...ZOOM_STEPS].reverse().find((z) => z < cur) ?? cur;
    setZoom(next);
    toast(`Zoom ${next}%`);
  }

  function setZoom(pct) {
    save({ zoom: { ...(settings.zoom || {}), [adapter.id]: pct } });
  }

  function setSize(pt) {
    save({ docSize: Math.max(6, Math.min(96, pt)) });
  }

  // The size box shows the size where the cursor is, like an editor. -, +, a
  // picked or typed size apply to the selected text, or to the whole
  // document when nothing is selected.
  let sizeRange = null;
  function caretSize() {
    const sel = window.getSelection();
    let n = sel && sel.rangeCount ? sel.anchorNode : null;
    if (n && n.nodeType === 3) n = n.parentElement;
    if (!n || !els.content || !els.content.contains(n)) return null;
    const px = parseFloat(getComputedStyle(n).fontSize);
    return px ? Math.round(px * 0.75 * 2) / 2 : null; // CSS px -> pt, nearest 0.5
  }
  function shownSize() {
    return caretSize() ?? currentSize();
  }
  function applySize(pt) {
    pt = Math.max(1, Math.min(400, Math.round(pt * 2) / 2));
    if (!Number.isFinite(pt)) return;
    const sel = window.getSelection();
    const r = sizeRange || (selectionInContent() ? sel.getRangeAt(0) : null);
    sizeRange = null;
    if (r && !r.collapsed && els.content.isContentEditable) {
      sel.removeAllRanges();
      sel.addRange(r);
      exec("fontSize", "7"); // marks the selection with <font size=7>...
      for (const f of els.content.querySelectorAll('font[size="7"]')) {
        const span = document.createElement("span");
        span.style.fontSize = `${pt}pt`; // ...which becomes an exact point size
        span.append(...f.childNodes);
        f.replaceWith(span);
      }
      els.sizeInput.value = String(pt);
      schedulePaginate();
    } else {
      setSize(pt);
    }
  }

  function currentSize() {
    const f = asd.FONTS[settings.docFont] || asd.FONTS.arial;
    return settings.docSize || f.size;
  }

  function dialog(title, rows, { cls = "", ok = "OK" } = {}) {
    asd.menu.close();
    const box = h(
      "div",
      { class: `asd-dialog ${cls}`.trim(), role: "dialog", "data-asd-cmd": "noop" },
      h("div", { class: "asd-dialog-title", text: title }),
      ...rows,
      h("div", { class: "asd-dialog-actions" }, h("span", { class: "asd-dialog-ok", "data-asd-cmd": "dialog-close", text: ok }))
    );
    const veil = h("div", { class: "asd-veil", "data-asd-cmd": "dialog-close" }, box);
    host.append(veil);
  }

  let openList = [];
  function openDialog() {
    openList = asd.chatList(adapter);
    const rows = openList.length
      ? openList.map((c, i) =>
          h("div", { class: `asd-open-row${c.current ? " asd-current" : ""}`, "data-asd-cmd": "open-chat", "data-i": String(i) },
            asd.icon("docMark", "asd-open-ic"), h("span", { class: "asd-open-title", text: c.title }))
        )
      : [h("div", { class: "asd-ol-empty", text: "No recent documents yet. If you have chats, the site's list may still be loading; try again in a moment." })];
    dialog("Open a file", [h("div", { class: "asd-open-list" }, ...rows)], { cls: "asd-open", ok: "Cancel" });
  }

  function newChat() {
    const el = asd.all(adapter.sel.newChat || [])[0];
    if (el) el.click();
    else location.assign(adapter.newChatPath);
  }

  function fitZoom() {
    const avail = els.scroll.clientWidth - 48;
    const comp = settings.compensateZoom === false ? 1 : browserZoom;
    setZoom(Math.max(50, Math.min(200, Math.floor((avail / 816) * comp * 100))));
  }

  let toastTimer = null;
  function toast(msg) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast && (els.toast.hidden = true), 2600);
  }

  // Comments: local margin cards anchored to highlighted text.
  let cmtSeq = 0;
  function avatarMini() {
    const box = h("span", { class: "asd-cmt-avatar" });
    const src = els.avatar && els.avatar.querySelector("canvas");
    if (src) {
      const c = document.createElement("canvas");
      c.width = src.width;
      c.height = src.height;
      c.getContext("2d").drawImage(src, 0, 0);
      box.append(c);
    } else box.append(asd.icon("person"));
    return box;
  }

  function addComment() {
    const sel = window.getSelection();
    if (!selectionInContent() || sel.isCollapsed) return toast("Select some text to comment on.");
    const id = String(++cmtSeq);
    const range = sel.getRangeAt(0);
    const mark = h("span", { class: "asd-cmt", "data-cid": id });
    mark.append(range.extractContents());
    range.insertNode(mark);
    sel.removeAllRanges();
    const card = h(
      "div",
      { class: "asd-cmt-card asd-cmt-editing", "data-cid": id },
      h("div", { class: "asd-cmt-head" }, avatarMini(), h("span", { class: "asd-cmt-name", text: "You" })),
      h("textarea", { class: "asd-cmt-input", rows: "2", placeholder: "Comment or add others with @", "data-gramm": "false", "data-gramm_editor": "false", "data-enable-grammarly": "false" }),
      h("div", { class: "asd-cmt-actions" },
        h("span", { class: "asd-cmt-cancel", "data-asd-cmd": "comment-cancel", "data-cid": id, text: "Cancel" }),
        h("span", { class: "asd-cmt-post", "data-asd-cmd": "comment-post", "data-cid": id, text: "Comment" }))
    );
    els.comments.append(card);
    positionComments();
    card.querySelector("textarea").focus();
  }

  function postComment(id) {
    const card = els.comments.querySelector(`.asd-cmt-card[data-cid="${id}"]`);
    if (!card) return;
    const text = card.querySelector("textarea").value.trim();
    if (!text) return removeComment(id);
    card.classList.remove("asd-cmt-editing");
    const time = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    card.replaceChildren(
      h("div", { class: "asd-cmt-head" }, avatarMini(),
        h("span", { class: "asd-cmt-who" }, h("span", { class: "asd-cmt-name", text: "You" }), h("span", { class: "asd-cmt-time", text: `${time} Today` })),
        h("span", { class: "asd-btn asd-cmt-resolve", "data-asd-cmd": "comment-resolve", "data-cid": id, "data-asd-tip": "Mark as done and hide discussion" }, asd.icon("resolve"))),
      h("div", { class: "asd-cmt-text", text })
    );
    positionComments();
    els.editor.focus({ preventScroll: true });
  }

  function removeComment(id) {
    const card = els.comments.querySelector(`.asd-cmt-card[data-cid="${id}"]`);
    if (card) card.remove();
    const mark = els.content.querySelector(`.asd-cmt[data-cid="${id}"]`);
    if (mark) mark.replaceWith(...mark.childNodes);
    positionComments();
  }

  function positionComments() {
    if (!els.comments) return;
    const z = zoom();
    const top0 = els.page.getBoundingClientRect().top;
    let floor = 0;
    const cards = [...els.comments.children]
      .map((card) => ({ card, mark: els.content.querySelector(`.asd-cmt[data-cid="${card.getAttribute("data-cid")}"]`) }))
      .filter(({ card, mark }) => mark || (card.remove(), false))
      .map((o) => ({ ...o, y: (o.mark.getBoundingClientRect().top - top0) / z }))
      .sort((a, b) => a.y - b.y);
    for (const { card, y } of cards) {
      const top = Math.max(y - 8, floor);
      card.style.top = `${top}px`;
      floor = top + card.offsetHeight + 8;
    }
    if (host.classList.contains("asd-has-comments") !== cards.length > 0) {
      host.classList.toggle("asd-has-comments", cards.length > 0);
      requestAnimationFrame(() => (layoutRulers(), positionComments()));
    }
  }

  // Pictures in the document are canvases: no image URL for a page CSP to block.
  async function insertImage(file) {
    if (!file || !/^image\//.test(file.type)) return;
    try {
      const bmp = await createImageBitmap(file);
      const w = Math.min(624, bmp.width); // 6.5in text width
      const hgt = Math.round((bmp.height * w) / bmp.width);
      const c = document.createElement("canvas");
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      c.width = Math.round(w * dpr);
      c.height = Math.round(hgt * dpr);
      c.style.width = `${w}px`;
      c.style.height = `${hgt}px`;
      c.className = "asd-img";
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      const sel = window.getSelection();
      if (selectionInContent() && els.content.isContentEditable) {
        const r = sel.getRangeAt(0);
        r.deleteContents();
        r.insertNode(c);
        r.setStartAfter(c);
        r.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r);
      } else {
        els.content.append(h("p", {}, c));
      }
      schedulePaginate();
    } catch (err) {
      console.warn("[AI Screen Disguise] image", err);
      toast("That image couldn't be inserted.");
    }
  }

  // Files for the AI: handed to the site (its own attach flow), shown as chips.
  function attach(files) {
    files = [...files].filter(Boolean);
    if (!files.length) return;
    try {
      asd.attachFiles(adapter, files);
      for (const f of files) {
        els.chips.append(h("span", { class: "asd-chip", "data-asd-tip": "Will be sent with your next message" },
          asd.icon(/^image\//.test(f.type) ? "image" : "attach", "asd-ic-s"), h("span", { text: f.name || "pasted image" }),
          h("span", { class: "asd-chip-x", "data-asd-cmd": "chip-remove", "data-asd-tip": "Remove" }, asd.icon("close", "asd-ic-s"))));
      }
      els.chips.hidden = false;
      schedulePaginate();
    } catch (err) {
      showNotice(err instanceof asd.AdapterError ? err.part : String(err), "submit");
    } finally {
      setTimeout(() => els.editor && !panic && els.editor.focus({ preventScroll: true }), 50);
    }
  }

  function filesOf(dt) {
    if (!dt) return [];
    const out = [...(dt.files || [])];
    if (!out.length && dt.items) for (const it of dt.items) if (it.kind === "file") out.push(it.getAsFile());
    return out.filter(Boolean);
  }

  function wordCountDialog() {
    const c = asd.wordCount(els.content);
    const row = (k, v) => h("div", { class: "asd-dialog-row" }, h("span", { text: k }), h("span", { text: String(v) }));
    dialog("Word count", [
      row("Pages", sheetCount),
      row("Words", c.words.toLocaleString()),
      row("Characters", c.chars.toLocaleString()),
      row("Characters excluding spaces", c.charsNoSpaces.toLocaleString()),
    ]);
  }

  function shortcutsDialog() {
    const row = (k, v) => h("div", { class: "asd-dialog-row" }, h("span", { text: k }), h("span", { class: "asd-kbd", text: v }));
    const label = (cmd) => (shortcuts.find((s) => s.command === cmd) || {}).label || "not set";
    dialog("Keyboard shortcuts", [
      row("Send (from the last line)", "Enter"),
      row("New line", "Shift+Enter"),
      row("Stop the reply", "Esc"),
      row("Toggle disguise", label("toggle-disguise")),
      row("Panic (blank page)", label("panic")),
    ]);
  }

  function renderOutline() {
    const heads = [...els.content.querySelectorAll("h1, h2, h3")];
    const kids = heads.length
      ? heads.map((hd, i) =>
          h("div", { class: `asd-ol-item asd-ol-${hd.localName}`, "data-asd-cmd": "outline-go", "data-i": String(i), text: hd.textContent.trim() || "Untitled heading" })
        )
      : [h("div", { class: "asd-ol-empty", text: "Headings you add to the document will appear here." })];
    // Laid out like an editor's "Document tabs" sidebar: header, the one tab
    // (this document), its headings nested underneath.
    els.outlinePanel.replaceChildren(
      h("div", { class: "asd-ol-head" },
        h("span", { class: "asd-btn asd-round asd-ol-back", "data-asd-cmd": "outline", "data-asd-tip": "Hide tabs & outlines" }, asd.icon("chevronLeft")),
        h("span", { class: "asd-ol-title", text: "Document tabs" }),
        h("span", { class: "asd-btn asd-round", "data-asd-cmd": "noop", "data-asd-tip": "Add tab" }, asd.icon("add"))),
      h("div", { class: "asd-ol-tab" }, asd.icon("tab", "asd-ic-s"), h("span", { text: "Tab 1" })),
      h("div", { class: "asd-ol-items" }, ...kids)
    );
  }

  function exportAs(format) {
    const f = asd.FONTS[settings.docFont] || asd.FONTS.arial;
    asd.exportDocument(els.content, docName(), { ...f, size: currentSize() }, format);
  }

  // Keyboard hint for menus: Mac glyphs or Ctrl+ text.
  const K = (mac, other) => (IS_MAC ? mac : other);
  const off = (label, icon, hint) => ({ label, icon, hint, disabled: true }); // not available here, greyed like an editor does

  function menuItems(name) {
    const m = {
      File: [
        { label: "New", icon: "docMark", items: [
          { label: "Document", icon: "docMark", onPick: newChat },
          off("From a template"),
        ] },
        { label: "Open", icon: "folderOpen", hint: K("⌘O", "Ctrl+O"), onPick: openDialog },
        { label: "Make a copy", icon: "copy", onPick: () => exportAs("doc") },
        { sep: true },
        off("Share", "share"),
        off("Email", "mail"),
        { label: "Download", icon: "download", items: [
          { label: "Microsoft Word (.doc)", onPick: () => exportAs("doc") },
          { label: "Web page (.html)", onPick: () => exportAs("html") },
          { label: "Markdown (.md)", onPick: () => exportAs("md") },
          { label: "Plain text (.txt)", onPick: () => exportAs("txt") },
        ] },
        { sep: true },
        { label: "Rename", icon: "pencil", onPick: () => els.title.focus() },
        off("Move", "move"),
        off("Move to trash", "trash"),
        { sep: true },
        off("Version history", "versions"),
        off("Make available offline", "offline"),
        { sep: true },
        { label: "Details", icon: "info", onPick: wordCountDialog },
        { label: "Language", icon: "language", items: [{ label: "English (United States)", checked: true, disabled: true }] },
        { sep: true },
        off("Page setup", "pageSetup"),
        { label: "Print", icon: "print", hint: K("⌘P", "Ctrl+P"), onPick: () => window.print() },
        { sep: true },
        { label: "Close (exit disguise)", onPick: () => save({ enabled: false }) },
      ],
      Edit: [
        { label: "Undo", icon: "undo", hint: K("⌘Z", "Ctrl+Z"), onPick: () => exec("undo") },
        { label: "Redo", icon: "redo", hint: K("⌘⇧Z", "Ctrl+Y"), onPick: () => exec("redo") },
        { sep: true },
        { label: "Cut", icon: "cut", hint: K("⌘X", "Ctrl+X"), onPick: () => exec("cut") },
        { label: "Copy", icon: "copy", hint: K("⌘C", "Ctrl+C"), onPick: () => exec("copy") },
        { label: "Paste", icon: "paste", hint: K("⌘V", "Ctrl+V"), onPick: () => toast(`Use ${K("⌘V", "Ctrl+V")} to paste.`) },
        { label: "Paste without formatting", hint: K("⌘⇧V", "Ctrl+Shift+V"), onPick: () => toast(`Use ${K("⌘⇧V", "Ctrl+Shift+V")} to paste without formatting.`) },
        { sep: true },
        { label: "Select all", hint: K("⌘A", "Ctrl+A"), onPick: selectAll },
        { label: "Delete", onPick: () => exec("delete") },
        { sep: true },
        { label: "Find and replace", icon: "find", hint: K("⌘⇧H", "Ctrl+H"), onPick: () => toast(`Use ${K("⌘F", "Ctrl+F")} to find in the document.`) },
      ],
      View: [
        { label: "Mode", icon: "pencil", items: [
          { label: "Editing", icon: "pencil", hint: "Edit document directly", checked: settings.editMode !== "viewing", onPick: () => save({ editMode: "editing" }) },
          { label: "Viewing", icon: "eye", hint: "Read or print final document", checked: settings.editMode === "viewing", onPick: () => save({ editMode: "viewing" }) },
        ] },
        { sep: true },
        { label: "Show print layout", checked: true, disabled: true },
        { label: "Show ruler", checked: settings.showRuler !== false, onPick: () => save({ showRuler: settings.showRuler === false }) },
        { label: "Show outline", checked: !els.outlinePanel.hidden, hint: K("⌘⌥A ⌘⌥H", "Ctrl+Alt+A Ctrl+Alt+H"), onPick: toggleOutline },
        off("Show equation toolbar"),
        off("Show non-printing characters", null, K("⌘⇧P", "Ctrl+Shift+P")),
        { sep: true },
        { label: "Full screen", icon: "fullscreen", checked: !!settings.compact, onPick: () => save({ compact: !settings.compact }) },
        { label: "Zoom", items: [
          { label: "Fit", onPick: fitZoom },
          ...ZOOMS.map((p) => ({ label: `${p}%`, checked: zoomPct() === p, onPick: () => setZoom(p) })),
        ] },
        { label: "Theme", items: [
          { label: "Automatic (dark with Dark Reader)", checked: !settings.theme || settings.theme === "auto", onPick: () => save({ theme: "auto" }) },
          { label: "Light", checked: settings.theme === "light", onPick: () => save({ theme: "light" }) },
          { label: "Dark", checked: settings.theme === "dark", onPick: () => save({ theme: "dark" }) },
        ] },
      ],
      Insert: [
        { label: "Image", icon: "image", items: [
          { label: "Upload from computer", onPick: () => els.imageInput.click() },
          { label: "Send to the chat with your next message", icon: "attach", onPick: () => els.attachInput.click() },
        ] },
        { label: "Table", icon: "table", items: [
          { label: "2 x 2", onPick: () => insertTable(2, 2) },
          { label: "3 x 3", onPick: () => insertTable(3, 3) },
          { label: "4 x 4", onPick: () => insertTable(4, 4) },
        ] },
        off("Building blocks"),
        off("Smart chips", "smartChips"),
        off("Drawing", "draw"),
        off("Chart", "chart"),
        { label: "Horizontal line", icon: "hr", onPick: () => exec("insertHorizontalRule") },
        off("Emoji", "emoji"),
        off("Footnote", null, K("⌘⌥F", "Ctrl+Alt+F")),
        off("Special characters"),
        off("Equation"),
        { sep: true },
        off("Watermark"),
        off("Headers & footers"),
        off("Page numbers"),
        { label: "Break", icon: "pagebreak", items: [{ label: "Page break", hint: K("⌘↵", "Ctrl+Enter"), onPick: insertPageBreak }] },
        { sep: true },
        { label: "Link", icon: "link", hint: K("⌘K", "Ctrl+K"), onPick: () => openLinkMenu(els.top.querySelector("[data-asd-cmd='link']")) },
        { label: "Comment", icon: "addComment", hint: K("⌘⌥M", "Ctrl+Alt+M"), onPick: addComment },
        { sep: true },
        { label: "Date", icon: "calendar", onPick: () => exec("insertText", new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })) },
      ],
      Format: [
        { label: "Text", items: [
          { label: "Bold", icon: "bold", hint: K("⌘B", "Ctrl+B"), onPick: () => exec("bold") },
          { label: "Italic", icon: "italic", hint: K("⌘I", "Ctrl+I"), onPick: () => exec("italic") },
          { label: "Underline", icon: "underline", hint: K("⌘U", "Ctrl+U"), onPick: () => exec("underline") },
          { label: "Strikethrough", hint: K("⌘⇧X", "Alt+Shift+5"), onPick: () => exec("strikeThrough") },
          { label: "Superscript", hint: K("⌘.", "Ctrl+."), onPick: () => exec("superscript") },
          { label: "Subscript", hint: K("⌘,", "Ctrl+,"), onPick: () => exec("subscript") },
        ] },
        { label: "Paragraph styles", items: STYLES.map(([t, l]) => ({ label: l, style: STYLE_PREVIEW[t], onPick: () => exec("formatBlock", t) })) },
        { label: "Align & indent", items: alignItems() },
        { label: "Line & paragraph spacing", items: spacingItems() },
        off("Columns"),
        { label: "Bullets & numbering", items: [
          { label: "Bulleted list", icon: "bullets", hint: K("⌘⇧8", "Ctrl+Shift+8"), onPick: () => exec("insertUnorderedList") },
          { label: "Numbered list", icon: "numbered", hint: K("⌘⇧7", "Ctrl+Shift+7"), onPick: () => exec("insertOrderedList") },
        ] },
        { sep: true },
        off("Headers & footers"),
        off("Page numbers"),
        off("Page orientation"),
        { sep: true },
        off("Table"),
        off("Image"),
        off("Borders & lines"),
        { sep: true },
        { label: "Clear formatting", icon: "clear", hint: K("\u2318\\", "Ctrl+\\"), onPick: () => exec("removeFormat") },
      ],
      Tools: [
        { label: "Spelling and grammar", icon: "spellcheck", items: [
          { label: "Show spelling suggestions", checked: els.content.spellcheck, onPick: toggleSpell },
        ] },
        { label: "Word count", icon: "wordCount", hint: K("⌘⇧C", "Ctrl+Shift+C"), onPick: wordCountDialog },
        off("Review suggested edits"),
        off("Compare documents"),
        off("Citations"),
        off("Line numbers"),
        off("Linked objects"),
        off("Dictionary", null, K("⌘⇧Y", "Ctrl+Shift+Y")),
        { sep: true },
        off("Translate document", "translate"),
        off("Voice typing", "mic", K("⌘⇧S", "Ctrl+Shift+S")),
        { sep: true },
        off("Notification settings"),
        off("Preferences", "settings"),
        off("Accessibility", "accessibility"),
      ],
      Extensions: [
        { label: "Add-ons", icon: "extension", items: [off("Get add-ons"), off("Manage add-ons")] },
      ],
      Help: [
        off("Help", "help"),
        off("Training"),
        off("Updates"),
        { sep: true },
        off("Report a problem"),
        { sep: true },
        { label: "Keyboard shortcuts", icon: "keyboard", hint: K("⌘/", "Ctrl+/"), onPick: shortcutsDialog },
      ],
    };
    return m[name] || [];
  }

  // Inserts after the block holding the caret (or at the end of the document).
  function insertBlock(node) {
    const sel = window.getSelection();
    let n = selectionInContent() ? sel.anchorNode : null;
    while (n && n.parentNode && n.parentNode !== els.content && !(n.parentNode.classList && n.parentNode.classList.contains("asd-block"))) n = n.parentNode;
    if (n && n.parentNode && n !== els.content) n.parentNode.insertBefore(node, n.nextSibling);
    else els.content.append(node);
    const after = h("p", {}, h("br"));
    node.after(after);
    const r = document.createRange();
    r.setStart(after, 0);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    schedulePaginate();
  }
  function insertTable(rows, cols) {
    const t = h("table", { style: "width:100%" });
    const body = h("tbody");
    for (let i = 0; i < rows; i++) {
      const tr = h("tr");
      for (let j = 0; j < cols; j++) tr.append(h("td", {}, h("br")));
      body.append(tr);
    }
    t.append(body);
    insertBlock(t);
  }
  function insertPageBreak() {
    insertBlock(h("div", { class: "asd-pb", contenteditable: "false" }));
  }

  function alignItems() {
    return [
      { label: "Left", icon: "alignLeft", onPick: () => exec("justifyLeft") },
      { label: "Center", icon: "alignCenter", onPick: () => exec("justifyCenter") },
      { label: "Right", icon: "alignRight", onPick: () => exec("justifyRight") },
      { label: "Justified", icon: "alignJustify", onPick: () => exec("justifyFull") },
      { sep: true },
      { label: "Increase indent", icon: "indentMore", onPick: () => exec("indent") },
      { label: "Decrease indent", icon: "indentLess", onPick: () => exec("outdent") },
    ];
  }

  function spacingItems() {
    return [1, 1.15, 1.5, 2].map((v) => ({
      label: v === 1 ? "Single" : v === 2 ? "Double" : String(v),
      checked: (settings.lineSpacing || 1.15) === v,
      onPick: () => save({ lineSpacing: v }),
    }));
  }

  function selectAll() {
    const r = document.createRange();
    r.selectNodeContents(els.content);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function toggleSpell() {
    const on = !els.content.spellcheck;
    els.content.spellcheck = on;
    els.editor.spellcheck = on;
  }

  function toggleOutline() {
    els.outlinePanel.hidden = !els.outlinePanel.hidden;
    host.classList.toggle("asd-outline-open", !els.outlinePanel.hidden);
    if (!els.outlinePanel.hidden) renderOutline();
    requestAnimationFrame(() => (layoutRulers(), positionComments()));
  }

  // The link field opens in a menu; the document selection is kept and
  // restored before applying.
  let savedRange = null;
  function openLinkMenu(anchor) {
    const sel = window.getSelection();
    savedRange = selectionInContent() && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    asd.menu.open(anchor, [{ input: { placeholder: "Paste a link (https://…)", onEnter: applyLink } }], host);
  }
  function applyLink(url) {
    if (!savedRange || !/^(https?:\/\/|mailto:)/i.test(url.trim())) return;
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(savedRange);
    if (savedRange.collapsed) exec("insertText", url.trim());
    else exec("createLink", url.trim());
  }

  function runCmd(cmd, anchor) {
    switch (cmd) {
      case "undo": return exec("undo");
      case "redo": return exec("redo");
      case "print": return window.print();
      case "spellcheck": return toggleSpell();
      case "bold":
      case "italic":
      case "underline": return exec(cmd);
      case "highlight": return exec("hiliteColor", "#ffff00");
      case "outdent":
      case "indent": return exec(cmd);
      case "clear": return exec("removeFormat");
      case "bullets": return exec("insertUnorderedList");
      case "numbered": return exec("insertOrderedList");
      case "size-dec": return applySize(shownSize() - 1);
      case "size-inc": return applySize(shownSize() + 1);
      case "compact": return save({ compact: !settings.compact });
      case "outline": return toggleOutline();
      case "star": {
        const starred = { ...(settings.starred || {}) };
        if (starred[chatKey()]) delete starred[chatKey()];
        else starred[chatKey()] = true;
        return save({ starred });
      }
      case "link": return openLinkMenu(anchor);
      case "dialog-close": {
        const veil = host.querySelector(".asd-veil");
        if (veil) veil.remove();
        return;
      }
      case "zoom":
        return asd.menu.open(anchor, [
          { label: "Fit", onPick: fitZoom },
          { sep: true },
          ...ZOOMS.map((p) => ({ label: `${p}%`, checked: zoomPct() === p, onPick: () => setZoom(p) })),
        ], host);
      case "style":
        return asd.menu.open(anchor, STYLES.map(([t, l]) => ({
          label: l, style: STYLE_PREVIEW[t], checked: blockTag() === t, onPick: () => exec("formatBlock", t),
        })), host);
      case "font":
        return asd.menu.open(anchor, Object.entries(asd.FONTS).map(([k, f]) => ({
          label: f.label, style: `font-family:${f.css}`, checked: settings.docFont === k, onPick: () => save({ docFont: k, docSize: null }),
        })), host);
      case "highlight-menu":
        return asd.menu.open(anchor, [
          { label: "None", onPick: () => exec("hiliteColor", "transparent") },
          { swatches: PALETTE, onPick: (c) => exec("hiliteColor", c) },
        ], host);
      case "comment": return addComment();
      case "chip-remove": {
        const chip = anchor.closest(".asd-chip");
        const idx = [...els.chips.children].indexOf(chip);
        const done = asd.removeAttachment(adapter, idx);
        chip.remove();
        if (!els.chips.children.length) els.chips.hidden = true;
        schedulePaginate();
        if (!done) toast("Removed here. If the site still shows the file, remove it there.");
        return;
      }
      case "image":
        // From the typing line it's an attachment for the AI; in the document, a picture.
        return lastFocus === els.editor ? els.attachInput.click() : els.imageInput.click();
      case "open-chat": {
        const item = openList[+anchor.getAttribute("data-i")];
        runCmd("dialog-close");
        if (!item) return;
        if (item.el.isConnected) item.el.click();
        else if (item.href) location.assign(item.href);
        return;
      }
      case "comment-post": return postComment(anchor.getAttribute("data-cid"));
      case "comment-cancel":
      case "comment-resolve": return removeComment(anchor.getAttribute("data-cid"));
      case "size":
        return asd.menu.open(anchor, SIZES.map((s) => ({ label: String(s), checked: shownSize() === s, onPick: () => applySize(s) })), host);
      case "color":
        return asd.menu.open(anchor, [{ swatches: PALETTE, onPick: (c) => { exec("foreColor", c); els.colorBar.style.background = c; } }], host);
      case "align":
        return asd.menu.open(anchor, alignItems(), host);
      case "spacing":
        return asd.menu.open(anchor, spacingItems(), host);
      case "mode":
        return asd.menu.open(anchor, [
          { label: "Editing", icon: "pencil", hint: "Edit the document directly", checked: settings.editMode !== "viewing", onPick: () => save({ editMode: "editing" }) },
          { label: "Viewing", icon: "eye", hint: "Read only", checked: settings.editMode === "viewing", onPick: () => save({ editMode: "viewing" }) },
        ], host);
      case "menus-search": {
        const all = [];
        for (const n of ["File", "Edit", "View", "Insert", "Format", "Tools", "Help"]) {
          for (const it of menuItems(n)) {
            if (it.sep || it.disabled) continue;
            if (it.items) all.push(...it.items.filter((x) => !x.sep && x.onPick).map((x) => ({ ...x, label: `${it.label}: ${x.label}` })));
            else if (it.onPick) all.push(it);
          }
        }
        return asd.menu.open(anchor, [{ input: { placeholder: "Search the menus", filter: true } }, ...all], host);
      }
      case "more": // the tools that didn't fit, as a second row (like the editor's)
        els.overbar.hidden = !els.overbar.hidden;
        anchor.classList.toggle("asd-open", !els.overbar.hidden);
        if (!els.overbar.hidden) placeOverbar();
        return;
      case "avatar":
        return asd.menu.open(anchor, [
          { label: "Change picture…", icon: "photo", onPick: () => els.avatarInput.click() },
          { label: "Remove picture", disabled: !settings.avatar, onPick: () => save({ avatar: null }) },
        ], host);
      case "outline-go": {
        const heads = [...els.content.querySelectorAll("h1, h2, h3")];
        const t = heads[+anchor.getAttribute("data-i")];
        if (t) t.scrollIntoView({ block: "start", behavior: "smooth" });
        return;
      }
      default:
        return; // decorative control
    }
  }

  // ---- Avatar -----------------------------------------------------------------
  // Stored as raw pixels and painted onto a <canvas>, so it never loads as an
  // image URL (page CSPs can block data: images).
  async function onAvatarFile() {
    const file = els.avatarInput && els.avatarInput.files && els.avatarInput.files[0];
    if (!file) return;
    try {
      const bmp = await createImageBitmap(file);
      const N = 96;
      const c = document.createElement("canvas");
      c.width = N;
      c.height = N;
      const ctx = c.getContext("2d");
      const s = Math.min(bmp.width, bmp.height); // center square crop
      ctx.drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, N, N);
      const px = ctx.getImageData(0, 0, N, N).data;
      let bin = "";
      for (let i = 0; i < px.length; i += 0x8000) bin += String.fromCharCode.apply(null, px.subarray(i, i + 0x8000));
      await save({ avatar: { w: N, h: N, data: btoa(bin) } });
    } catch (err) {
      console.warn("[AI Screen Disguise] avatar", err);
    } finally {
      els.avatarInput.value = "";
    }
  }

  function renderAvatar() {
    if (!els.avatar) return;
    const a = settings.avatar;
    if (!a || !a.data) {
      els.avatar.replaceChildren(asd.icon("person"));
      els.avatar.classList.remove("asd-has-photo");
      return;
    }
    try {
      const c = document.createElement("canvas");
      c.width = a.w;
      c.height = a.h;
      const ctx = c.getContext("2d");
      // createImageData: a buffer owned by the canvas (Firefox content scripts
      // can't pass their own ImageData to a page canvas).
      const img = ctx.createImageData(a.w, a.h);
      const bin = atob(a.data);
      const d = img.data;
      for (let i = 0; i < bin.length; i++) d[i] = bin.charCodeAt(i);
      ctx.putImageData(img, 0, 0);
      els.avatar.replaceChildren(c);
      els.avatar.classList.add("asd-has-photo");
    } catch (err) {
      console.warn("[AI Screen Disguise] avatar render", err);
    }
  }

  // ---- Tooltips (dark, like an editor's; native title tooltips look like the OS) ----
  let tipTimer = null;
  function showTip(el) {
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => {
      if (!host || !el.isConnected) return;
      const t = els.tip || (els.tip = h("div", { class: "asd-tip" }));
      t.textContent = el.getAttribute("data-asd-tip");
      host.append(t);
      const r = el.getBoundingClientRect();
      const hr = host.getBoundingClientRect();
      const cz = chromeZoom(); // the tip is zoomed, so are its offsets
      const tw = t.getBoundingClientRect().width;
      const x = Math.min(hr.width - tw - 4, Math.max(4, r.left + r.width / 2 - tw / 2));
      t.style.left = `${x / cz}px`;
      t.style.top = `${(r.bottom - hr.top + 6) / cz}px`;
      t.hidden = false;
    }, 450);
  }
  function hideTip() {
    clearTimeout(tipTimer);
    if (els.tip) els.tip.hidden = true;
  }

  // ---- Overlay events ----------------------------------------------------------
  let selectedImg = null;
  function selectImage(img) {
    if (selectedImg && selectedImg !== img) selectedImg.classList.remove("asd-img-sel");
    selectedImg = img;
    img.classList.add("asd-img-sel");
    const r = document.createRange();
    r.selectNode(img);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }
  function deselectImage() {
    if (selectedImg) selectedImg.classList.remove("asd-img-sel");
    selectedImg = null;
  }

  let titleFreshFocus = false;
  function onOverlayEvent(e) {
    if (e.type === "focusin") lastFocus = e.target;
    if (e.type === "mousedown" && e.button === 0) {
      const img = e.target.closest && e.target.closest("canvas.asd-img");
      if (img && els.content.isContentEditable) {
        e.preventDefault();
        selectImage(img);
        return;
      }
      deselectImage();
    }
    if (e.type === "keydown" && selectedImg) {
      if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        const p = selectedImg.parentElement;
        selectedImg.remove();
        if (p && p !== els.content && !p.textContent.trim() && !p.querySelector("canvas")) p.remove();
        selectedImg = null;
        schedulePaginate();
        return;
      }
      if (e.key === "Escape" || e.key.startsWith("Arrow")) deselectImage();
    }
    if (e.type === "mouseover") {
      const t = e.target.closest && e.target.closest("[data-asd-tip]");
      if (t && !asd.menu.isOpen()) showTip(t);
    } else if (e.type === "mouseout" || e.type === "mousedown" || e.type === "keydown") {
      hideTip();
    }
    if (e.type === "mousedown" && els.overbar && !els.overbar.hidden && !e.target.closest(".asd-overbar, .asd-more, .asd-pop")) {
      els.overbar.hidden = true;
      els.moreBtn.classList.remove("asd-open");
    }
    if (asd.menu.handle(e)) return;

    // Keep the document selection when clicking chrome (toolbar, menus).
    if (e.type === "mousedown") {
      if (scrollbar && scrollbar.track.contains(e.target)) return void scrollbar.handle(e);
      if (e.target === els.sizeInput) {
        const sel = window.getSelection();
        sizeRange = selectionInContent() && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
      } else if (e.target.closest(".asd-toolbar, .asd-overbar, .asd-menubar, .asd-headright, .asd-titlerow .asd-btn, .asd-outline")) {
        e.preventDefault();
      }
    }

    // Files: on the typing line they go to the AI; in the document they're pictures.
    if (e.type === "dragover" || e.type === "dragenter") {
      e.preventDefault(); // otherwise the browser would open a dropped file
      return;
    }
    if (e.type === "drop" || e.type === "paste") {
      const files = filesOf(e.type === "drop" ? e.dataTransfer : e.clipboardData);
      if (files.length) {
        e.preventDefault();
        if (els.content.contains(e.target) && els.content.isContentEditable) files.forEach(insertImage);
        else attach(files);
        return;
      }
      if (e.type === "drop" && !els.content.contains(e.target)) e.preventDefault();
    }
    if (e.type === "keydown" && e.target.classList && e.target.classList.contains("asd-cmt-input")) {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        postComment(e.target.closest(".asd-cmt-card").getAttribute("data-cid"));
      } else if (e.key === "Escape") {
        removeComment(e.target.closest(".asd-cmt-card").getAttribute("data-cid"));
      }
      return;
    }
    if (e.type === "keydown" && (e.metaKey || e.ctrlKey) && !e.shiftKey) {
      const k = e.key.toLowerCase();
      if (e.altKey && e.code === "KeyM") {
        e.preventDefault();
        return addComment();
      }
      if (!e.altKey && k === "o") {
        e.preventDefault();
        return openDialog();
      }
    }
    // Editor keyboard shortcuts (in the document).
    if (e.type === "keydown" && (e.metaKey || e.ctrlKey) && (els.content.contains(e.target) || e.target === els.editor)) {
      const c = e.code;
      const inDoc = els.content.contains(e.target);
      const run = (fn) => (e.preventDefault(), fn(), true);
      if (!e.altKey && !e.shiftKey && c === "KeyK" && inDoc && run(() => openLinkMenu(els.top.querySelector("[data-asd-cmd='link']")))) return;
      if (!e.altKey && !e.shiftKey && c === "Backslash" && inDoc && run(() => exec("removeFormat"))) return;
      if (!e.altKey && !e.shiftKey && c === "Slash" && run(shortcutsDialog)) return;
      if (!e.altKey && !e.shiftKey && (c === "Enter" || c === "NumpadEnter") && inDoc && run(insertPageBreak)) return;
      if (!e.altKey && e.shiftKey && c === "KeyC" && run(wordCountDialog)) return;
      if (inDoc && !e.altKey && e.shiftKey) {
        const map = { Digit7: () => exec("insertOrderedList"), Digit8: () => exec("insertUnorderedList"),
          KeyL: () => exec("justifyLeft"), KeyE: () => exec("justifyCenter"), KeyR: () => exec("justifyRight"), KeyJ: () => exec("justifyFull") };
        if (map[c] && run(map[c])) return;
      }
      if (inDoc && e.altKey && !e.shiftKey) {
        const lvl = { Digit0: "p", Digit1: "h1", Digit2: "h2", Digit3: "h3", Digit4: "h4" }[c];
        if (lvl && run(() => exec("formatBlock", lvl))) return;
      }
    }
    // Right-click in the document: the editor's own menu, not the browser's.
    // Anywhere on the page (document, prompt line, margins), as in an editor.
    // Comment boxes keep the browser's menu.
    if (e.type === "contextmenu" && els.scroll.contains(e.target) && !e.target.closest(".asd-comments, .asd-pop")) {
      e.preventDefault();
      const inPrompt = e.target === els.editor;
      const ed = els.editor;
      const hasSel = inPrompt ? ed.selectionStart !== ed.selectionEnd : !window.getSelection().isCollapsed && selectionInContent();
      // Cut/copy/delete act on the prompt line when that's what was clicked.
      const exec = (cmd, v) => (inPrompt ? document.execCommand(cmd, false, v) : execDoc(cmd, v));
      const pastePlain = K("\u2318+Shift+V", "Ctrl+Shift+V");
      asd.menu.openAt(e.clientX, e.clientY, [
        { label: "Cut", icon: "cut", hint: K("\u2318X", "Ctrl+X"), disabled: !hasSel, onPick: () => exec("cut") },
        { label: "Copy", icon: "copy", hint: K("\u2318C", "Ctrl+C"), disabled: !hasSel, onPick: () => exec("copy") },
        { label: "Paste", icon: "paste", hint: K("\u2318V", "Ctrl+V"), onPick: () => toast(`Use ${K("\u2318V", "Ctrl+V")} to paste.`) },
        { label: "Paste without formatting", icon: "pastePlain", hint: pastePlain, onPick: () => toast(`Use ${pastePlain} to paste without formatting.`) },
        { label: "Delete", icon: "trash", disabled: !hasSel, onPick: () => exec("delete") },
        { sep: true },
        ...(hasSel ? [{ label: "Comment", icon: "addComment", hint: K("\u2318\u2325M", "Ctrl+Alt+M"), onPick: addComment }] : []),
        off("Suggest edits", "suggest"),
        { sep: true },
        { label: "Insert link", icon: "link", hint: K("\u2318K", "Ctrl+K"), onPick: () => openLinkMenu(els.top.querySelector("[data-asd-cmd='link']")) },
        { sep: true },
        { label: "Save as custom building block", icon: "blocks", badge: "New", disabled: true },
        { sep: true },
        off("Change page to landscape", "rotate"),
        { label: "Format options", icon: "textFormat", items: [
          { label: "Bold", icon: "bold", hint: K("\u2318B", "Ctrl+B"), onPick: () => exec("bold") },
          { label: "Italic", icon: "italic", hint: K("\u2318I", "Ctrl+I"), onPick: () => exec("italic") },
          { label: "Underline", icon: "underline", hint: K("\u2318U", "Ctrl+U"), onPick: () => exec("underline") },
          { label: "Strikethrough", hint: K("\u2318\u21e7X", "Alt+Shift+5"), onPick: () => exec("strikeThrough") },
          { sep: true },
          { label: "Align & indent", items: alignItems() },
          { label: "Line & paragraph spacing", items: spacingItems() },
        ] },
        { label: "Clear formatting", icon: "clear", hint: K("\u2318\\", "Ctrl+\\"), onPick: () => exec("removeFormat") },
      ], host);
      return;
    }

    // Alt+/ (Option+/): search the menus, as in a real editor.
    if (e.type === "keydown" && e.altKey && !e.metaKey && !e.ctrlKey && e.code === "Slash") {
      e.preventDefault();
      return runCmd("menus-search", els.top.querySelector("[data-asd-cmd='menus-search']"));
    }

    if (els.sizeInput && e.target === els.sizeInput) {
      if (e.type === "focusin") {
        setTimeout(() => els.sizeInput && els.sizeInput.select(), 0);
      } else if (e.type === "click") {
        runCmd("size", els.sizeInput);
      } else if (e.type === "keydown" && e.key === "Enter") {
        e.preventDefault();
        asd.menu.close();
        applySize(parseFloat(els.sizeInput.value));
        els.content.focus({ preventScroll: true });
      } else if (e.type === "keydown" && e.key === "Escape") {
        els.sizeInput.value = String(shownSize());
        els.content.focus({ preventScroll: true });
      }
      return;
    }

    if (els.title && e.target === els.title) {
      // First click selects the whole name (mouseup would otherwise drop a
      // selection made on focus); later clicks place the caret normally.
      if (e.type === "focusin") {
        titleFreshFocus = true;
        setTimeout(() => els.title && els.title.select(), 0);
      } else if (e.type === "click" && titleFreshFocus) {
        titleFreshFocus = false;
        els.title.select();
      } else if (e.type === "input") {
        sizeTitle();
      } else if (e.type === "keydown" && (e.key === "Enter" || e.key === "Escape")) {
        e.preventDefault();
        if (e.key === "Escape") els.title.value = docName();
        els.editor.focus({ preventScroll: true }); // focusout commits
      } else if (e.type === "focusout") {
        commitTitle();
      }
      return;
    }

    if (e.type === "keydown" && e.target === els.editor) {
      if (slash && slashKey(e)) return;
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        submit();
      } else if (e.key === "Escape") {
        asd.stop(adapter);
      } else if (e.key === "Backspace" && !els.editor.value && els.content.isContentEditable) {
        // Backspace on an empty prompt line moves into the document, like one text.
        e.preventDefault();
        const r = document.createRange();
        r.selectNodeContents(els.content);
        r.collapse(false);
        els.content.focus({ preventScroll: true });
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      }
      return;
    }
    if (e.type === "input" && e.target === els.editor) {
      autosize();
      renderHighlight();
      updateSlash();
      return;
    }
    if (slash && slash.el.contains(e.target)) {
      if (e.type === "mousedown") e.preventDefault(); // keep the caret in the prompt
      const row = e.target.closest(".asd-pop-item");
      if (row && e.type === "mouseover") setSlashIdx(+row.dataset.i);
      if (row && e.type === "click") pickSlash(+row.dataset.i);
      return;
    }
    if (slash && e.type === "mousedown") closeSlash();
    if (e.type === "input" && els.content.contains(e.target)) return schedulePaginate();

    if (e.type === "keydown" && (e.metaKey || e.ctrlKey) && !e.altKey && els.content.contains(e.target)) {
      if (e.key.toLowerCase() === "p") {
        e.preventDefault();
        window.print();
      }
      return;
    }

    if (e.type === "click") {
      const menu = e.target.closest("[data-asd-menu]");
      if (menu) return asd.menu.open(menu, menuItems(menu.getAttribute("data-asd-menu")), host);
      const c = e.target.closest("[data-asd-cmd]");
      if (c) return runCmd(c.getAttribute("data-asd-cmd"), c);
      // Clicking empty page area below the text goes to the prompt line.
      if (!panic && e.target.closest(".asd-scroll") && !els.content.contains(e.target) && e.target !== els.editor) {
        els.editor.focus({ preventScroll: true });
      }
    }
  }

  // ---- Diagnostics -------------------------------------------------------------
  // Structure only (tags, classes, data-testids, short button labels): no
  // message text, so users can paste it into a bug report.
  function describe(el) {
    const mask = (v) => v.replace(/[0-9a-f]{8}-[0-9a-f-]{20,}/gi, ":uuid").replace(/\d{4,}/g, ":n");
    let d = el.localName;
    if (el.id) d += "#" + mask(el.id).slice(0, 30);
    const cls = (el.getAttribute("class") || "").split(/\s+/).filter((c) => c && c.length < 40).slice(0, 4);
    if (cls.length) d += "." + cls.map(mask).join(".");
    for (const a of el.attributes) {
      if (a.name === "data-testid") d += `[data-testid=${mask(a.value)}]`;
      else if (a.name.startsWith("data-")) d += `[${a.name}]`;
      else if (a.name === "role" || a.name === "contenteditable") d += `[${a.name}=${a.value}]`;
      else if (a.name === "aria-label" && (el.localName === "button" || el.getAttribute("role") === "button") && a.value.length <= 24)
        d += `[aria-label=${a.value}]`;
    }
    return d;
  }

  function dumpTree(el, depth, maxDepth, out, limit) {
    if (out.length >= limit) return;
    out.push("  ".repeat(depth) + describe(el));
    if (depth >= maxDepth) return;
    for (const c of el.children) {
      if (["svg", "path", "script", "style"].includes(c.localName)) continue;
      dumpTree(c, depth + 1, maxDepth, out, limit);
    }
  }

  function diagnose() {
    const out = [];
    out.push(`AI Screen Disguise ${api.runtime.getManifest().version} | ${adapter.id} | ${navigator.userAgent.match(/(Firefox|Chrome)\/[\d.]+/)?.[0] || ""}`);
    out.push(`path: ${location.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{20,}/gi, ":uuid")}`);
    for (const [k, chain] of Object.entries(adapter.sel)) {
      out.push(`${k}: ` + chain.map((sel) => `${sel} => ${document.querySelectorAll(sel).length}`).join(" | "));
    }
    const msgs = asd.messagesOf(adapter);
    out.push(`shortcuts: ${shortcutsFrom} | page listens for: ${shortcuts.map((s) => `${s.command}=${s.label}`).join(", ") || "none"}`);
    out.push(`script alive: ${alive()} | focus: ${document.activeElement ? describe(document.activeElement) : "none"} | zoom: dpr ${devicePixelRatio}, browser ${browserZoom}`);
    out.push("keys seen (modifier combos, newest last): " + (keyLog.length ? keyLog.map((k) =>
      `[${k.t} ${k.ctrl ? "Ctrl+" : ""}${k.meta ? "Cmd+" : ""}${k.alt ? "Alt+" : ""}${k.shift ? "Shift+" : ""}${k.code} → ${k.hit || "not a shortcut"}]`).join(" ") : "none yet"));
    out.push(`slash menu: ${asd.slashLog || "not tried yet (type / in the document first)"}`);
    out.push(`found: user=${msgs.filter((m) => m.role === "user").length} assistant=${msgs.filter((m) => m.role === "assistant").length}`);
    // The transcript: climb from the last user message to the first ancestor
    // that holds several turns, then dump its structure.
    const u = asd.all(adapter.sel.user).at(-1);
    if (u) {
      let c = u;
      for (let i = 0; i < 14 && c.parentElement && c.parentElement !== document.body; i++) {
        c = c.parentElement;
        if (c.children.length >= 3) break;
      }
      out.push("--- transcript");
      dumpTree(c, 0, 6, out, 260);
    }
    const ids = {};
    for (const el of document.querySelectorAll("[data-testid]")) {
      const k = describe(el);
      ids[k] = (ids[k] || 0) + 1;
    }
    out.push("--- data-testid elements");
    for (const [k, n] of Object.entries(ids).slice(0, 120)) out.push(`${n}x ${k}`);
    return out.join("\n");
  }

  // ---- Messages from background ----------------------------------------------
  api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (dead || !msg || typeof msg.type !== "string") return;
    if (msg.type === "asd:panic") {
      setPanic(msg.force ? true : !panic);
      if (msg.at) console.debug(`[AI Screen Disguise] panic=${panic} applied ${Date.now() - msg.at} ms after keypress`);
      sendResponse({ panic });
    } else if (msg.type === "asd:diagnose") {
      sendResponse({ report: diagnose() });
    } else if (msg.type === "asd:unpanic") {
      const was = panic;
      if (was) {
        if (!wantsDisguise()) forceDisguise = true;
        setPanic(false);
      }
      sendResponse({ wasPanicked: was });
    }
  });

  // ---- Settings ---------------------------------------------------------------
  api.storage.onChanged.addListener((changes, area) => {
    if (dead || area !== "local") return;
    for (const [k, { newValue }] of Object.entries(changes)) {
      if (k in asd.DEFAULTS) settings[k] = newValue === undefined ? asd.DEFAULTS[k] : newValue;
    }
    settings.sites = { ...asd.DEFAULTS.sites, ...(settings.sites || {}) };
    if ("enabled" in changes || "sites" in changes) {
      forceDisguise = false;
      // Toggling off is also the way out of panic.
      if (panic && !wantsDisguise()) panic = false;
    }
    if (host && ("docTitle" in changes || "titleFromChat" in changes || "titleOverrides" in changes)) {
      setTitleText(docName());
      if (headObserver) enforceTab();
    }
    if (host && "prompts" in changes) {
      rendered.forEach((r) => r.node.remove());
      rendered.clear();
      scheduleSync();
    }
    if (host) applyAll();
    apply();
  });

  asd
    .loadSettings()
    .then((s) => {
      settings = s;
      apply();
    })
    .catch((err) => {
      console.warn("[AI Screen Disguise] settings load failed", err);
      clearPreload();
    });
})();
