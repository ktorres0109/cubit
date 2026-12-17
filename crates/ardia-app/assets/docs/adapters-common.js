// Shared adapter helpers. Each site file calls __asd.registerAdapter({...}).
//
// Adapter shape:
//   id, label, newChatPath
//   match(hostname) -> bool
//   sel.input[] / sel.send[] / sel.stop[]      (fallback chains)
//   sel.user[] / sel.assistant[]               (fallback chains, resolved
//                                               independently of each other)
//   content(el, role) -> Node[]   (the parts of a message worth showing)
//   cleanTitle(siteTitle) -> chat title or "" when the page has none
//   junk[]   selectors stripped from rendered content
(() => {
  const asd = globalThis.__asd;
  asd.adapters = [];
  asd.registerAdapter = (a) => asd.adapters.push(a);
  asd.findAdapter = (host) => asd.adapters.find((a) => a.match(host)) || null;

  class AdapterError extends Error {
    constructor(part) {
      super(`${part} not found`);
      this.part = part;
    }
  }
  asd.AdapterError = AdapterError;

  const visible = (el) => !!el && el.isConnected && el.getClientRects().length > 0;
  // Never match our own overlay (its document is a contenteditable and its
  // prompt line a <textarea>, which broad fallbacks would otherwise hit).
  const ours = (el) => !!el.closest("#asd-root");

  // First selector in the chain that matches a visible element.
  asd.first = (selectors, root = document) => {
    for (const s of selectors) {
      for (const el of root.querySelectorAll(s)) if (visible(el) && !ours(el)) return el;
    }
    return null;
  };

  // All matches of the first selector in the chain that matches anything,
  // in document order, with nested duplicates removed.
  asd.all = (selectors, root = document) => {
    for (const s of selectors) {
      const found = [...root.querySelectorAll(s)].filter((el) => !ours(el));
      if (found.length) return found.filter((el) => !found.some((o) => o !== el && o.contains(el)));
    }
    return [];
  };

  // User and assistant messages are found by separate chains, then merged in
  // page order. (One combined chain would stop at the first selector that
  // matches anything, i.e. the user's own messages, and never find replies.)
  asd.messagesOf = (adapter) => {
    const out = [
      ...asd.all(adapter.sel.user).map((el) => ({ el, role: "user" })),
      ...asd.all(adapter.sel.assistant).map((el) => ({ el, role: "assistant" })),
    ].filter((m, _i, arr) => !arr.some((o) => o !== m && o.el.contains(m.el)));
    out.sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    return out;
  };

  // "Chat title - Site" -> "Chat title"; generic site names and interstitial
  // pages (bot checks, login, loading) -> "" so the default name is used.
  const NOT_A_CHAT = /^(just a moment|attention required|verif|checking|security|log ?in|sign ?in|sign ?up|loading|redirect|error|page not found|404)/i;
  asd.titleCleaner = (suffix, generic) => (t) => {
    const s = (t || "").replace(suffix, "").trim();
    return generic.test(s) || NOT_A_CHAT.test(s) ? "" : s;
  };

  asd.isBusy = (adapter) => !!asd.first(adapter.sel.stop);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  asd.waitFor = async (fn, timeout = 2000, step = 40) => {
    const end = Date.now() + timeout;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(step);
    }
  };

  const isEnabledButton = (b) =>
    b && !b.disabled && b.getAttribute("aria-disabled") !== "true";

  function setNativeValue(el, text) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function editorText(el) {
    return ("value" in el && typeof el.value === "string" ? el.value : el.innerText || "").trim();
  }

  // Put text into the site's chat box the way a user would: real focus,
  // replace the selection, let the editor (ProseMirror / Quill / textarea)
  // see a genuine input event.
  function fillInput(el, text) {
    el.focus();
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      setNativeValue(el, text);
      return;
    }
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    let ok = false;
    try {
      ok = document.execCommand("insertText", false, text);
    } catch {
      ok = false;
    }
    if (!ok || !editorText(el)) {
      // Fallback for editors that ignore execCommand: synthetic beforeinput.
      el.dispatchEvent(
        new InputEvent("beforeinput", { inputType: "insertText", data: text, bubbles: true, cancelable: true })
      );
      if (!editorText(el)) {
        el.textContent = text;
        el.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: text, bubbles: true }));
      }
    }
  }

  function pressEnter(el) {
    const init = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent("keydown", init));
    el.dispatchEvent(new KeyboardEvent("keyup", init));
  }

  // Returns once the site has accepted the message (input cleared or a new
  // user message appeared). Throws AdapterError naming the broken part.
  // opts.keep: the box already holds the message (a command chip and text).
  asd.submit = async (adapter, text, opts = {}) => {
    const input = asd.first(adapter.sel.input);
    if (!input) throw new AdapterError("chat input");
    const before = asd.messagesOf(adapter).length;

    if (!opts.keep) fillInput(input, text);
    if (!(await asd.waitFor(() => editorText(input), 800))) throw new AdapterError("text insertion");

    const button = await asd.waitFor(() => {
      const b = asd.first(adapter.sel.send);
      return isEnabledButton(b) ? b : null;
    }, 2500);
    if (button) button.click();
    else pressEnter(input);

    const accepted = await asd.waitFor(
      () => !editorText(input) || asd.messagesOf(adapter).length > before,
      5000
    );
    if (!accepted) throw new AdapterError(button ? "send (message not accepted)" : "send button");
  };

  // The site's own list of chats (sidebar), for File > Open. Only what is
  // already on the page: no requests.
  asd.chatList = (adapter) => {
    const seen = new Set();
    const out = [];
    for (const el of asd.all(adapter.sel.chats || [])) {
      const title = (el.getAttribute("title") || el.textContent || "").replace(/\s+/g, " ").trim();
      const href = el.getAttribute("href") || "";
      const key = href || title;
      if (!title || seen.has(key)) continue;
      seen.add(key);
      out.push({ el, title: title.slice(0, 120), href, current: !!href && location.pathname === href });
      if (out.length >= 60) break;
    }
    return out;
  };

  // Hands files to the site the way a user would: its own upload field if
  // there is one, otherwise a paste (then a drop) on the chat box. Firefox
  // content scripts must build these objects with the page's constructors.
  asd.attachFiles = (adapter, files) => {
    const W = window.wrappedJSObject || window;
    const wrap = (o) => (typeof cloneInto === "function" ? cloneInto(o, window, { wrapReflectors: true }) : o);
    const transfer = () => {
      const dt = new W.DataTransfer();
      for (const f of files) dt.items.add(f);
      return dt;
    };
    const input = asd.first(adapter.sel.fileInput || []) ||
      [...document.querySelectorAll("input[type='file']")].find((i) => !i.closest("#asd-root"));
    if (input) {
      try {
        input.files = transfer().files;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return "upload field";
      } catch (err) {
        console.warn("[AI Screen Disguise] upload field", err);
      }
    }
    const box = asd.first(adapter.sel.input);
    if (!box) throw new AdapterError("chat input (for attachments)");
    box.focus();
    // Exactly one hand-off, so nothing gets attached twice. Chrome keeps the
    // files on a synthetic paste; Firefox strips them (verified), but keeps
    // them on a synthetic drop.
    const paste = new W.ClipboardEvent("paste", wrap({ clipboardData: transfer(), bubbles: true, cancelable: true }));
    if (paste.clipboardData && paste.clipboardData.files.length) {
      box.dispatchEvent(paste);
      return "paste";
    }
    const dt = transfer();
    for (const type of ["dragenter", "dragover", "drop"]) {
      box.dispatchEvent(new W.DragEvent(type, wrap({ dataTransfer: dt, bubbles: true, cancelable: true })));
    }
    return "drop";
  };

  // Removes the idx-th attachment from the site's composer by clicking its
  // own "Remove..." button (searched only near the chat box).
  asd.removeAttachment = (adapter, idx) => {
    const box = asd.first(adapter.sel.input);
    if (!box) return false;
    const LABEL = "button[aria-label^='Remove' i]";
    let scope = box.closest("form, fieldset") || box.parentElement;
    for (let i = 0; i < 6 && scope && !scope.querySelector(LABEL); i++) scope = scope.parentElement;
    if (!scope) return false;
    const btns = [...scope.querySelectorAll(LABEL)].filter((b) => !ours(b));
    const b = btns[idx] || btns[btns.length - 1];
    if (!b) return false;
    b.click();
    return true;
  };

  // ---- Slash commands ("/" menu in the site's composer) ----------------------
  // Read from the site itself: type "/" into its chat box, collect the menu it
  // opens, then clear the box. Nothing is hard-coded, so this lists whatever
  // the account has (skills, modes) and finds nothing on sites without one.
  const OPTION = "[role='option'], [role='menuitem'], [role='menuitemradio'], [cmdk-item]";
  const shownOptions = () =>
    [...document.querySelectorAll(OPTION)].filter((el) => visible(el) && !ours(el));

  // Icon fonts draw glyphs from Private Use characters (Claude's rows start
  // with one) or from ligature words like "attach_file"; neither is a label.
  const PUA = /[\uE000-\uF8FF]|[\u{F0000}-\u{FFFFD}]|[\u{100000}-\u{10FFFD}]/gu;
  const ICON_FONT = /icon|symbol|material|phosphor|lucide/i;
  function textParts(el) {
    const out = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const t = n.data.replace(PUA, "").replace(/\s+/g, " ").trim();
      if (!t) continue;
      const p = n.parentElement;
      if (p && /^[a-z0-9_]+$/.test(t) && ICON_FONT.test(getComputedStyle(p).fontFamily.split(",")[0])) continue;
      out.push(t);
    }
    return out;
  }

  function clearInput(el) {
    el.focus();
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return setNativeValue(el, "");
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    try {
      document.execCommand("delete");
    } catch {
      /* editor ignores it; the site keeps a stray "/" at worst */
    }
  }

  // Short description of an element for the diagnostics report.
  const tagOf = (el) =>
    el.localName + (el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : "") +
    (el.getAttribute("data-testid") ? `[data-testid=${el.getAttribute("data-testid")}]` : "") +
    [...el.classList].slice(0, 3).map((c) => "." + c).join("");

  // No role=option markup: take the newly added element whose children look
  // most like menu rows (several visible children with short text).
  function guessRows(added) {
    let best = [];
    let root = null;
    for (const top of added) {
      if (!top.isConnected) continue;
      for (const c of [top, ...top.querySelectorAll("*")].slice(0, 400)) {
        const rows = [...c.children].filter((k) => {
          const t = (k.textContent || "").trim();
          return t && t.length <= 80 && visible(k);
        });
        if (rows.length >= 2 && rows.length > best.length) {
          best = rows;
          root = c;
        }
      }
    }
    return { rows: best, root };
  }

  const isField = (el) =>
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable;

  // Opens the site's menu for "/" + query: first as a real "/" key press on
  // the empty box (Claude opens a palette with its own filter field), then as
  // typed text. Returns the options shown and a log line for diagnostics.
  async function openSlash(adapter, query, timeout) {
    const input = asd.first(adapter.sel.input);
    if (!input) return { input: null, options: [], log: "no chat input" };
    const before = new Set(shownOptions());
    const added = [];
    const mo = new MutationObserver((recs) => {
      for (const r of recs) for (const n of r.addedNodes) if (n.nodeType === 1 && !ours(n)) added.push(n);
    });
    mo.observe(document.documentElement, { childList: true, subtree: true });
    const find = () => {
      const role = shownOptions().filter((el) => !before.has(el));
      if (role.length) return { els: role, via: "role", root: role[0].parentElement };
      const g = guessRows(added);
      return g.rows.length ? { els: g.rows, via: "rows", root: g.root } : null;
    };
    try {
      input.focus();
      const kd = new KeyboardEvent("keydown", { key: "/", code: "Slash", keyCode: 191, which: 191, bubbles: true, cancelable: true });
      input.dispatchEvent(kd);
      let how = kd.defaultPrevented ? "key (prevented)" : "key";
      let found = await asd.waitFor(find, 400);
      let filter = null;
      if (found) {
        const a = document.activeElement;
        filter = a && a !== input && !ours(a) && isField(a) ? a : null;
        if (!filter) {
          for (const top of added) {
            if (!top.isConnected) continue;
            filter = [top, ...top.querySelectorAll("input, textarea, [contenteditable='true']")]
              .find((el) => isField(el) && el !== input && visible(el));
            if (filter) break;
          }
        }
        if (query) {
          if (filter) fillInput(filter, query);
          else fillInput(input, (editorText(input).startsWith("/") ? "" : "/") + query);
        }
      } else {
        how = `text (key ${kd.defaultPrevented ? "prevented" : "ignored"})`;
        fillInput(input, "/" + query);
        found = await asd.waitFor(find, timeout);
      }
      if (found) {
        await sleep(150); // let the list finish rendering / filtering
        found = find() || found;
      }
      const options = (found ? found.els : []).map((el) => {
        const [label = "", ...rest] = textParts(el);
        return { el, label, desc: rest.join(" "), group: el.parentElement };
      }).filter((o) => o.label);
      const log = `${how}; ${options.length} options` +
        (found ? ` via ${found.via} in ${tagOf(found.root)} > ${tagOf(found.els[0])}` : "") +
        `; filter field: ${filter ? tagOf(filter) : "none"}; added: ${added.slice(0, 6).map(tagOf).join(", ")}`;
      return { input, options, filter, log };
    } finally {
      mo.disconnect();
    }
  }

  function closeSlash(input, filter) {
    const esc = { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true };
    for (const el of new Set([filter, document.activeElement, input].filter(Boolean))) {
      el.dispatchEvent(new KeyboardEvent("keydown", esc));
    }
    if (editorText(input)) clearInput(input);
  }

  asd.slashList = async (adapter) => {
    const { input, options, filter, log } = await openSlash(adapter, "", 1200);
    asd.slashLog = `${new Date().toISOString().slice(11, 19)} ${log}`;
    if (input) closeSlash(input, filter);
    let g = null;
    return options.map((o) => {
      const first = g !== null && o.group !== g;
      g = o.group;
      return { label: o.label, desc: o.desc.slice(0, 120), newGroup: first };
    });
  };

  function press(el) {
    const W = window.wrappedJSObject || window;
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      const C = type.startsWith("pointer") && W.PointerEvent ? W.PointerEvent : W.MouseEvent;
      el.dispatchEvent(new C(type, { bubbles: true, cancelable: true, button: 0 }));
    }
    el.click();
  }

  // Sends "/command rest": picks the command from the site's own menu (so the
  // site turns it into its chip), then types the rest and sends. If the menu
  // or the option isn't found, the text goes out as typed.
  asd.submitCommand = async (adapter, command, rest) => {
    const { input, options, filter } = await openSlash(adapter, command, 1500);
    const want = command.toLowerCase();
    const opt = options.find((o) => o.label.toLowerCase() === want);
    if (!input || !opt) {
      if (input) closeSlash(input, filter);
      return asd.submit(adapter, `/${command} ${rest}`.trim());
    }
    press(opt.el);
    const picked = await asd.waitFor(() => {
      const t = editorText(input);
      return t && !t.startsWith("/" + command);
    }, 1000);
    // Not picked: send it as typed (Claude also accepts a typed "/skill").
    if (!picked) {
      closeSlash(input, filter);
      return asd.submit(adapter, `/${command} ${rest}`.trim());
    }
    if (!rest) return asd.submit(adapter, "", { keep: true });
    input.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(input);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    let ok = false;
    try {
      ok = document.execCommand("insertText", false, (editorText(input) ? " " : "") + rest);
    } catch {
      ok = false;
    }
    if (!ok) throw new AdapterError("text insertion after command");
    return asd.submit(adapter, "", { keep: true });
  };

  // The site's own chat box as a draft store, so a half-written prompt
  // follows you between the disguise and the real page.
  asd.readDraft = (adapter) => {
    const input = asd.first(adapter.sel.input);
    if (!input) return "";
    // Rich editors (ProseMirror, Quill) keep one <p> per line; innerText of the
    // whole box would put a blank line between paragraphs in Firefox.
    const blocks = "value" in input && typeof input.value === "string" ? [] : input.querySelectorAll(":scope > p, :scope > div");
    if (blocks.length) return [...blocks].map((b) => b.innerText.replace(/\n$/, "")).join("\n").trim();
    return editorText(input);
  };
  asd.writeDraft = (adapter, text) => {
    const input = asd.first(adapter.sel.input);
    if (!input) return false;
    if (text) fillInput(input, text);
    else if (editorText(input)) clearInput(input);
    return true;
  };

  asd.stop = (adapter) => {
    const b = asd.first(adapter.sel.stop);
    if (b) b.click();
    return !!b;
  };

  // ---- Safe rendering -------------------------------------------------------
  // Page content is rebuilt node by node from an allow-list. No innerHTML, no
  // attributes copied except safe hrefs, so nothing from the page can run or
  // load in our overlay.

  const KEEP = new Set(
    ("p h1 h2 h3 h4 h5 h6 ul ol li blockquote table thead tbody tfoot tr th td " +
      "strong b em i u s del sup sub br hr code pre a div span section article " +
      "dl dt dd mark kbd caption").split(" ")
  );
  const MATH = new Set(
    ("math semantics mrow mi mo mn ms mtext mspace msub msup msubsup mfrac msqrt mroot " +
      "mover munder munderover mtable mtr mtd mstyle mpadded mphantom menclose").split(" ")
  );
  const DROP = new Set(
    ("button svg img picture video audio canvas iframe object embed script style noscript " +
      "template input textarea select option form link meta").split(" ")
  );
  const MATHML_NS = "http://www.w3.org/1998/Math/MathML";
  const HIDDEN_CLASS = /(^|\s)(sr-only|visually-hidden|cdk-visually-hidden|screen-reader-only)(\s|$)/;

  function safeHref(href) {
    try {
      const u = new URL(href, location.href);
      return u.protocol === "https:" || u.protocol === "http:" || u.protocol === "mailto:" ? u.href : null;
    } catch {
      return null;
    }
  }

  function buildMath(src) {
    const tag = src.localName;
    if (!MATH.has(tag)) return document.createTextNode(src.textContent || "");
    const out = document.createElementNS(MATHML_NS, tag);
    for (const name of ["display", "mathvariant", "stretchy", "fence", "separator", "accent"]) {
      if (src.hasAttribute(name)) out.setAttribute(name, src.getAttribute(name));
    }
    for (const c of src.childNodes) {
      if (c.nodeType === Node.TEXT_NODE) out.appendChild(document.createTextNode(c.data));
      else if (c.nodeType === Node.ELEMENT_NODE && c.localName !== "annotation") out.appendChild(buildMath(c));
    }
    return out;
  }

  function build(src, junk) {
    if (src.nodeType === Node.TEXT_NODE) return document.createTextNode(src.data);
    if (src.nodeType !== Node.ELEMENT_NODE) return null;

    const tag = src.localName;
    if (DROP.has(tag)) return null;
    if (src.getAttribute("aria-hidden") === "true" && !src.classList.contains("katex-html")) return null;
    if (HIDDEN_CLASS.test(src.getAttribute("class") || "")) return null;
    if (junk.length && src.matches(junk.join(","))) return null;

    // KaTeX: keep only its MathML twin, which renders natively.
    if (src.classList.contains("katex")) {
      const m = src.querySelector("math");
      return m ? buildMath(m) : document.createTextNode(src.textContent || "");
    }
    if (src.classList.contains("katex-html")) return null;
    if (tag === "math") return buildMath(src);

    // Code blocks: sites wrap <pre> with headers and copy buttons; keep text only.
    if (tag === "pre") {
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.textContent = (src.querySelector("code") || src).textContent;
      pre.appendChild(code);
      return pre;
    }

    let out;
    if (KEEP.has(tag)) {
      out = document.createElement(tag);
      if (tag === "a") {
        const href = safeHref(src.getAttribute("href") || "");
        if (href) {
          out.setAttribute("href", href);
          out.setAttribute("target", "_blank");
          out.setAttribute("rel", "noopener noreferrer");
        }
      }
      if ((tag === "td" || tag === "th") && src.getAttribute("colspan")) {
        out.setAttribute("colspan", String(parseInt(src.getAttribute("colspan"), 10) || 1));
      }
      if (tag === "ol" && src.getAttribute("start")) {
        out.setAttribute("start", String(parseInt(src.getAttribute("start"), 10) || 1));
      }
    } else {
      // Unknown/custom elements (e.g. Angular components) become plain containers.
      out = document.createElement("div");
    }
    for (const c of src.childNodes) {
      const b = build(c, junk);
      if (b) out.appendChild(b);
    }
    return out;
  }

  // Code blocks on these sites carry a header with the language name
  // ("python") right before the code; in a document that's a stray line.
  const LANG_LABEL = /^[A-Za-z][\w+#.\- ]{0,18}$/;
  function dropCodeLabels(root) {
    for (const pre of root.querySelectorAll("pre")) {
      let node = pre;
      for (let i = 0; i < 3 && node && node !== root; i++, node = node.parentElement) {
        const prev = node.previousElementSibling;
        if (
          prev &&
          (prev.localName === "div" || prev.localName === "span") &&
          !prev.querySelector("p, pre, li, h1, h2, h3, h4, h5, h6, table") &&
          LANG_LABEL.test(prev.textContent.trim())
        ) {
          prev.remove();
          break;
        }
      }
    }
  }

  asd.renderNodes = (nodes, junk = []) => {
    const wrap = document.createElement("div");
    for (const n of nodes) {
      const b = build(n, junk);
      if (b) wrap.appendChild(b);
    }
    dropCodeLabels(wrap);
    // Sites wrap streamed words in spans; with attributes stripped they mean
    // nothing, so unwrap them and merge the text into normal runs (cleaner to
    // select, edit and export).
    for (const sp of [...wrap.querySelectorAll("span")]) sp.replaceWith(...sp.childNodes);
    wrap.normalize();
    const frag = document.createDocumentFragment();
    while (wrap.firstChild) frag.appendChild(wrap.firstChild);
    return frag;
  };

  // Cheap change detector for a message: re-render only when this changes.
  asd.signature = (nodes) => {
    let len = 0;
    let count = 0;
    for (const n of nodes) {
      len += (n.textContent || "").length;
      count += n.getElementsByTagName ? n.getElementsByTagName("*").length : 0;
    }
    return `${nodes.length}:${len}:${count}`;
  };
})();
