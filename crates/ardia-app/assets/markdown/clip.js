// mine: the loaded page as Markdown. mode: "auto" | "article" | "selection" | "full".
// With zip, images become "cubit-img:N" and are listed in `images` for the app to save.
((Readability, TurndownService, mode, zip) => {
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|LINK|META)$/;
  const CLUTTER = "button,input,select,textarea,nav,aside,dialog,[hidden],[aria-hidden=true]";
  const SR_ONLY = /(^|[\s_-])(sr-only|visually-?hidden|screen-reader-text|a11y-hidden|offscreen)($|[\s_-])/i;
  const LAZY = ["data-src", "data-lazy-src", "data-original", "data-lazy"];
  const ICON = 48;

  const selection = window.getSelection();
  const picked = selection && !selection.isCollapsed && selection.toString().trim() ? selection : null;
  if (mode === "auto") mode = picked ? "selection" : "article";
  if (mode === "selection" && !picked) return null;

  const absolute = (url) => {
    try {
      return new URL(url.trim(), document.baseURI).href;
    } catch (e) {
      return "";
    }
  };

  const candidates = (set) =>
    Array.from((set || "").matchAll(/([^\s,](?:\S*[^\s,])?)(?:\s+([\d.]+)([wx]))?\s*(?:,|$|\s)/g), (m) => ({
      url: m[1],
      unit: m[3] || "x",
      size: Number(m[2] || 1),
    })).filter((c) => !c.url.startsWith("data:"));

  const imageSource = (img) => {
    const picture = img.parentElement && img.parentElement.tagName === "PICTURE" ? img.parentElement : null;
    const holders = [img, ...(picture ? picture.querySelectorAll("source") : [])];
    const sets = holders.flatMap((el) => [...candidates(el.getAttribute("srcset")), ...candidates(el.getAttribute("data-srcset"))]);
    const wide = sets.filter((c) => c.unit === "w");
    const best = (wide.length ? wide : sets).sort((a, b) => b.size - a.size)[0];
    const plain = [...LAZY.map((name) => img.getAttribute(name)), img.currentSrc, img.getAttribute("src")].filter(Boolean);
    const url = (best && (wide.length || best.size > 1) && best.url) || plain.find((u) => !u.startsWith("data:")) || (best && best.url) || plain[0];
    return url ? absolute(url) : "";
  };

  const language = (pre) => {
    const nodes = [pre.querySelector("code"), pre, pre.parentElement, pre.parentElement && pre.parentElement.parentElement];
    for (const el of nodes) {
      if (!el) continue;
      const named = el.getAttribute("data-lang") || el.getAttribute("data-language") || el.getAttribute("syntax");
      const cls = el.getAttribute("class") || "";
      const found =
        named ||
        (cls.match(/(?:^|\s)(?:language|lang)-([\w+#-]+)/) ||
          cls.match(/highlight-(?:source|text)-([a-z0-9+#]+)/) ||
          cls.match(/brush:\s*([\w+#-]+)/) ||
          cls.match(/(?:^|\s)highlight-(?!source|text)([a-z0-9+#]+)/) ||
          [])[1];
      if (found) return /^(default|none|plain|text)$/i.test(found) ? "" : found.toLowerCase();
    }
    return "";
  };

  const codeText = (node, range) => {
    if (range && !range.intersectsNode(node)) return "";
    if (node.nodeType === 3) {
      const from = range && range.startContainer === node ? range.startOffset : 0;
      const to = range && range.endContainer === node ? range.endOffset : node.data.length;
      return node.data.slice(from, to);
    }
    if (node.nodeType !== 1 || SKIP.test(node.tagName) || node.tagName === "BUTTON") return "";
    if (node.tagName === "BR") return "\n";
    let text = "";
    for (const child of node.childNodes) {
      const part = codeText(child, range);
      if (part && child.nodeName === "DIV" && text && !text.endsWith("\n")) text += "\n";
      text += part;
    }
    return text;
  };

  const out = document.implementation.createHTMLDocument("");

  const svgImage = (svg) => {
    const box = svg.getBoundingClientRect();
    if (!zip || box.width < ICON || box.height < ICON || !svg.querySelector("path,rect,circle,ellipse,line,polyline,polygon,text,image")) return null;
    const copy = svg.cloneNode(true);
    copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    copy.setAttribute("width", Math.round(box.width));
    copy.setAttribute("height", Math.round(box.height));
    const img = out.createElement("img");
    img.setAttribute("src", "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(copy)));
    img.setAttribute("alt", svg.getAttribute("aria-label") || svg.querySelector("title")?.textContent || "");
    return img;
  };

  const copy = (node, range, clean) => {
    if (range && !range.intersectsNode(node)) return null;
    if (node.nodeType === 3) return out.createTextNode(range ? codeText(node, range) : node.data);
    if (node.nodeType !== 1 || SKIP.test(node.tagName) || node.tagName === "ARDIA-READER") return null;
    const tag = node.tagName;
    if (clean && !/^(BR|WBR|SOURCE|TRACK|COL|COLGROUP|OPTION)$/.test(tag)) {
      const style = getComputedStyle(node);
      const invisible = style.display !== "contents" && !node.checkVisibility() && !node.querySelector("p") && !node.closest("details");
      if (invisible || SR_ONLY.test(node.getAttribute("class") || "")) return null;
    }
    if (tag === "svg") return svgImage(node);
    if (tag === "PRE") {
      const pre = out.createElement("pre");
      pre.setAttribute("data-cubit-lang", language(node));
      const code = out.createElement("code");
      code.textContent = codeText(node, range);
      pre.append(code);
      return pre;
    }
    if (tag === "IMG") {
      const loadedIcon = node.complete && node.naturalWidth > 0 && node.naturalWidth < ICON && node.naturalHeight < ICON;
      if (clean && loadedIcon && !LAZY.some((name) => node.hasAttribute(name))) return null;
      const src = imageSource(node);
      if (!src) return null;
      const img = out.createElement("img");
      img.setAttribute("src", src);
      img.setAttribute("alt", node.getAttribute("alt") || "");
      return img;
    }
    const el = out.importNode(node, false);
    if (tag === "A" && node.hasAttribute("href")) el.setAttribute("href", absolute(node.getAttribute("href")));
    let children = node.childNodes;
    let inside = range;
    if (node.shadowRoot) {
      children = node.shadowRoot.childNodes;
      inside = null;
    } else if (tag === "SLOT" && node.assignedNodes().length) children = node.assignedNodes();
    for (const child of children) {
      const made = copy(child, inside, clean);
      if (made) el.append(made);
    }
    if (tag === "OL" && range) {
      const first = Array.from(node.children).findIndex((li) => li.tagName === "LI" && range.intersectsNode(li));
      if (first > 0) el.setAttribute("start", String((node.start || 1) + first));
    }
    return el;
  };

  const title = (document.title || "").trim();
  let headline = title || location.hostname;
  let body;
  if (mode === "selection") {
    const range = picked.getRangeAt(0);
    let top = document.body;
    if (range.commonAncestorContainer.getRootNode() !== document) {
      const at = range.commonAncestorContainer;
      const element = at.nodeType === 1 ? at : at.parentNode;
      top = element.closest?.("pre") || element;
    }
    let made = range.collapsed || top.nodeType !== 1 ? null : copy(top, range, false);
    if (!made) {
      made = out.createElement("pre");
      made.append(out.createElement("code"));
      made.firstChild.textContent = picked.toString();
    }
    body = out.createElement("div");
    body.append(made);
  } else {
    if (mode === "article") {
      try {
        const page = copy(document.body, null, true);
        for (const wrap of Array.from(page.querySelectorAll(".mw-heading, .markdown-heading"))) {
          const heading = wrap.querySelector("h1, h2, h3, h4, h5, h6");
          if (heading) wrap.replaceWith(heading);
        }
        out.head.replaceChildren(...Array.from(document.head.querySelectorAll("title, meta"), (el) => out.importNode(el, true)));
        out.body.replaceWith(page);
        const article = new Readability(out, { serializer: (el) => el, charThreshold: 400 }).parse();
        if (article && article.content && (article.length || 0) >= 200) {
          body = article.content;
          headline = window[Symbol.for("ardia.reader")].headline(article) || headline;
        }
      } catch (e) {}
    }
    if (!body) body = copy(document.body, null, mode === "article") || out.createElement("div");
    if (mode === "article") for (const el of Array.from(body.querySelectorAll(CLUTTER))) el.remove();
    const first = body.querySelector("h1");
    const flat = (text) => text.replace(/\s+/g, " ").trim().toLowerCase();
    if (first && flat(first.textContent) === flat(headline)) first.remove();
  }

  const images = [];
  const target = (url) => url.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
  const page = location.href.split("#")[0];
  const service = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", hr: "---" });
  const escape = service.escape.bind(service);
  service.escape = (text) => escape(text).replace(/<(?=[a-zA-Z/!])/g, "\\<");

  service.addRule("code", {
    filter: (node) => node.nodeName === "PRE",
    replacement: (_, node) => {
      const code = node.textContent.replace(/\n+$/, "");
      const longest = Math.max(2, ...(code.match(/`+/g) || []).map((run) => run.length));
      const fence = "`".repeat(longest + 1);
      return "\n\n" + fence + (node.getAttribute("data-cubit-lang") || "") + "\n" + code + "\n" + fence + "\n\n";
    },
  });
  service.addRule("image", {
    filter: "img",
    replacement: (_, node) => {
      let src = node.getAttribute("src") || "";
      const alt = (node.getAttribute("alt") || "").replace(/\s+/g, " ").replace(/[\[\]\\]/g, "\\$&");
      if (zip && /^(https?|data):/i.test(src)) {
        let at = images.indexOf(src);
        if (at < 0) at = images.push(src) - 1;
        return `![${alt}](cubit-img:${at})`;
      }
      return !src || src.startsWith("data:") ? "" : `![${alt}](${target(src)})`;
    },
  });
  service.addRule("link", {
    filter: (node) => node.nodeName === "A" && node.getAttribute("href"),
    replacement: (content, node) => {
      const href = node.getAttribute("href");
      const permalink = href.startsWith(page + "#") && (node.closest("h1,h2,h3,h4,h5,h6") || /^[¶#§]$/.test(content.trim()));
      if (permalink) return /^[¶#§]$/.test(content.trim()) ? "" : content;
      if (!content.trim() || !/^(https?|mailto|file):/i.test(href)) return content;
      return `[${content.replace(/\n+/g, " ").trim()}](${target(href)})`;
    },
  });
  service.addRule("strikethrough", { filter: ["del", "s", "strike"], replacement: (content) => "~~" + content + "~~" });
  service.addRule("table", {
    filter: "table",
    replacement: (content, table) => {
      if (table.getAttribute("role") === "presentation" || table.querySelector("table")) return "\n\n" + content + "\n\n";
      const cell = (node) => {
        const holder = node.ownerDocument.createElement("div");
        for (const child of node.childNodes) holder.append(child.cloneNode(true));
        for (const pre of Array.from(holder.querySelectorAll("pre"))) {
          const lines = pre.textContent.replace(/\n+$/, "").split("\n");
          const box = node.ownerDocument.createElement("p");
          lines.forEach((line, i) => {
            if (i) box.append(node.ownerDocument.createElement("br"));
            const code = node.ownerDocument.createElement("code");
            code.textContent = line;
            box.append(code);
          });
          pre.replaceWith(box);
        }
        return service.turndown(holder).trim().replace(/[ \t]*\\?\n\s*/g, "<br>").replace(/\|/g, "\\|");
      };
      const rows = Array.from(table.rows, (row) =>
        Array.from(row.cells).flatMap((c) => [cell(c), ...Array(Math.max(0, (c.colSpan || 1) - 1)).fill("")]),
      ).filter((row) => row.some(Boolean));
      if (!rows.length) return "";
      const width = Math.max(...rows.map((row) => row.length));
      const line = (row) => "| " + Array.from({ length: width }, (_, i) => row[i] || "").join(" | ") + " |";
      const caption = table.caption ? table.caption.textContent.trim() + "\n\n" : "";
      return "\n\n" + caption + [line(rows[0]), "|" + " --- |".repeat(width), ...rows.slice(1).map(line)].join("\n") + "\n\n";
    },
  });

  const text = service.turndown(body).trim();
  if (!text) return null;
  const now = new Date();
  const two = (n) => String(n).padStart(2, "0");
  const saved = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  const front = `---\ntitle: ${JSON.stringify(headline)}\nsource: ${JSON.stringify(location.href)}\nsaved: ${saved}\n---\n\n`;
  const heading = mode === "selection" ? "" : "# " + service.escape(headline) + "\n\n";
  return { title: headline, markdown: front + heading + text + "\n", images };
})
