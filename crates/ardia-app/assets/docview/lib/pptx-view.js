// mine: draws .pptx slides from their own XML with JSZip and the DOM. Text, pictures, fills, tables, groups and
// theme colors; no charts, SmartArt, animations or EMF pictures.
(() => {
  const WIDTH = 960;
  const kids = (node, name) => (node ? [...node.children].filter((c) => !name || c.localName === name) : []);
  const kid = (node, ...path) => path.reduce((at, name) => at && kids(at, name)[0], node);
  const num = (node, name, fallback = 0) => {
    const value = Number(node?.getAttribute(name) ?? NaN);
    return Number.isFinite(value) ? value : fallback;
  };
  const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", webp: "image/webp", svg: "image/svg+xml" };

  function resolvePath(base, target) {
    if (target.startsWith("/")) return target.slice(1);
    const parts = base.split("/").slice(0, -1);
    for (const part of target.split("/")) part === ".." ? parts.pop() : part !== "." && parts.push(part);
    return parts.join("/");
  }

  async function render(buf, out) {
    const zip = await JSZip.loadAsync(buf);
    const parts = new Map();
    const load = (path) => {
      if (!parts.has(path)) parts.set(path, loadPart(path));
      return parts.get(path);
    };
    async function loadPart(path) {
      const file = zip.file(path);
      if (!file) return null;
      const parse = (text) => new DOMParser().parseFromString(text, "application/xml").documentElement;
      const root = parse(await file.async("text"));
      const cut = path.lastIndexOf("/");
      const relFile = zip.file(`${path.slice(0, cut)}/_rels/${path.slice(cut + 1)}.rels`);
      const rels = {};
      for (const rel of relFile ? kids(parse(await relFile.async("text"))) : []) {
        if (rel.getAttribute("TargetMode") === "External") continue;
        rels[rel.getAttribute("Id")] = { type: rel.getAttribute("Type").split("/").pop(), path: resolvePath(path, rel.getAttribute("Target")) };
      }
      return { root, rels };
    }
    const related = (part, type) => Object.values(part?.rels || {}).find((rel) => rel.type === type)?.path;
    const rid = (node, name) => node && [...node.attributes].find((a) => a.localName === name && a.prefix)?.value;

    const deck = await load("ppt/presentation.xml");
    if (!deck) throw new Error("this isn't a PowerPoint file");
    const size = kid(deck.root, "sldSz");
    const cx = num(size, "cx", 12192000), cy = num(size, "cy", 6858000);
    const px = WIDTH / cx;
    const pt = (hundredths) => (hundredths / 100) * 12700 * px;

    for (const id of kids(kid(deck.root, "sldIdLst"))) {
      const slide = await load(deck.rels[rid(id, "id")]?.path);
      if (!slide) continue;
      const layout = await load(related(slide, "slideLayout") || "");
      const master = await load(related(layout, "slideMaster") || "");
      const theme = await load(related(master, "theme") || "");
      const scheme = {};
      for (const c of kids(kid(theme?.root, "themeElements", "clrScheme"))) {
        const value = c.firstElementChild;
        scheme[c.localName] = value?.getAttribute("lastClr") || value?.getAttribute("val") || "000000";
      }
      const map = kid(master?.root, "clrMap");

      const color = (fill) => {
        const c = fill?.firstElementChild;
        if (!c) return null;
        const name = c.getAttribute("val");
        let hex = c.localName === "srgbClr" ? name : c.localName === "sysClr" ? c.getAttribute("lastClr") : scheme[map?.getAttribute(name) || name];
        if (!/^[0-9a-f]{6}$/i.test(hex || "")) return null;
        let rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
        let alpha = 1;
        for (const mod of kids(c)) {
          const v = num(mod, "val") / 100000;
          if (mod.localName === "lumMod" || mod.localName === "shade") rgb = rgb.map((x) => x * v);
          if (mod.localName === "lumOff") rgb = rgb.map((x) => Math.min(1, x + v));
          if (mod.localName === "tint") rgb = rgb.map((x) => x * v + 1 - v);
          if (mod.localName === "alpha") alpha = v;
        }
        return `rgba(${rgb.map((x) => Math.round(x * 255)).join(",")},${alpha})`;
      };
      const paint = (props) => {
        if (kid(props, "noFill")) return "none";
        const solid = kid(props, "solidFill");
        if (solid) return color(solid);
        const stops = kids(kid(props, "gradFill", "gsLst")).map((s) => `${color(s) || "transparent"} ${num(s, "pos") / 1000}%`);
        const angle = num(kid(props, "gradFill", "lin"), "ang") / 60000 + 90;
        return stops.length > 1 ? `linear-gradient(${angle}deg, ${stops.join(", ")})` : null;
      };
      const picture = async (blip, part) => {
        const path = part.rels[rid(blip, "embed")]?.path;
        const mime = MIME[path?.split(".").pop().toLowerCase()];
        const file = mime && zip.file(path);
        return file ? `data:${mime};base64,${await file.async("base64")}` : null;
      };

      const placeholder = (sp) => kid(sp, "nvSpPr", "nvPr", "ph") || kid(sp, "nvPicPr", "nvPr", "ph");
      const twin = (part, ph) => {
        if (!ph || !part) return null;
        const type = ph.getAttribute("type") || "body", idx = ph.getAttribute("idx");
        const same = (a, b) => a === b || (/title/i.test(a) && /title/i.test(b)) || (/^(body|subTitle|obj)$/.test(a) && /^(body|subTitle|obj)$/.test(b));
        const all = kids(kid(part.root, "cSld", "spTree"), "sp").filter((sp) => placeholder(sp));
        return all.find((sp) => idx && placeholder(sp).getAttribute("idx") === idx) || all.find((sp) => same(placeholder(sp).getAttribute("type") || "body", type)) || null;
      };

      function box(xfrm, frame) {
        const off = kid(xfrm, "off"), ext = kid(xfrm, "ext");
        if (!off || !ext) return null;
        const el = document.createElement("div");
        Object.assign(el.style, {
          position: "absolute", boxSizing: "border-box",
          left: `${(frame.x + (num(off, "x") - frame.ox) * frame.sx) * px}px`,
          top: `${(frame.y + (num(off, "y") - frame.oy) * frame.sy) * px}px`,
          width: `${num(ext, "cx") * frame.sx * px}px`,
          height: `${num(ext, "cy") * frame.sy * px}px`,
        });
        const turn = [];
        if (num(xfrm, "rot")) turn.push(`rotate(${num(xfrm, "rot") / 60000}deg)`);
        if (xfrm.getAttribute("flipH") === "1") el.dataset.flip = "1";
        el.style.transform = turn.join(" ");
        return el;
      }

      function text(body, el, chain, style) {
        const props = [body, ...chain.map((sp) => kid(sp, "txBody"))].map((t) => kid(t, "bodyPr")).filter(Boolean);
        const prop = (name) => props.map((p) => p.getAttribute(name)).find((v) => v !== null);
        const inset = (name, fallback) => `${Number(prop(name) ?? fallback) * px}px`;
        const shrink = num(kid(body, "bodyPr", "normAutofit"), "fontScale", 100000) / 100000;
        Object.assign(el.style, {
          display: "flex", flexDirection: "column",
          justifyContent: { ctr: "center", b: "flex-end" }[prop("anchor")] || "flex-start",
          padding: `${inset("tIns", 45720)} ${inset("rIns", 91440)} ${inset("bIns", 45720)} ${inset("lIns", 91440)}`,
        });
        const lists = [body, ...chain.map((sp) => kid(sp, "txBody"))].map((t) => kid(t, "lstStyle")).concat(style).filter(Boolean);
        const counts = {};
        for (const p of kids(body, "p")) {
          const own = kid(p, "pPr"), level = num(own, "lvl");
          const levels = lists.map((l) => kid(l, `lvl${level + 1}pPr`)).filter(Boolean);
          const all = [own, ...levels].filter(Boolean);
          const attr = (name) => all.map((x) => x.getAttribute(name)).find((v) => v !== null);
          const runs = levels.map((l) => kid(l, "defRPr")).filter(Boolean);
          const line = document.createElement("div");
          const size = (r) => pt(Number([r, ...runs].map((x) => x?.getAttribute("sz")).find((v) => v != null) ?? 1800)) * shrink;
          const first = kid(p, "r", "rPr") || kid(p, "endParaRPr");
          Object.assign(line.style, {
            textAlign: { ctr: "center", r: "right", just: "justify" }[attr("algn")] || "left",
            marginLeft: `${Math.max(0, Number(attr("marL") ?? 0)) * px}px`,
            textIndent: `${Number(attr("indent") ?? 0) * px}px`,
            fontSize: `${size(first)}px`, lineHeight: "1.2", minHeight: "1.2em",
            whiteSpace: "pre-wrap", overflowWrap: "break-word",
          });
          const before = all.map((x) => kid(x, "spcBef", "spcPts")).find(Boolean);
          if (before && el.childElementCount) line.style.marginTop = `${pt(num(before, "val")) * shrink}px`;
          const bullet = all.map((x) => kids(x).find((c) => /^bu(None|Char|AutoNum)$/.test(c.localName))).find(Boolean);
          const said = kids(p).some((r) => r.localName === "r" || r.localName === "fld");
          const numbered = bullet?.localName === "buAutoNum";
          if (!numbered) counts[level] = 0;
          if (said && bullet && bullet.localName !== "buNone") {
            const mark = numbered ? `${(counts[level] = (counts[level] || 0) + 1)}.` : bullet.getAttribute("char");
            const dot = document.createElement("span");
            dot.textContent = /[-]/.test(mark) || /^[§Øü]$/.test(mark) ? "•" : mark;
            Object.assign(dot.style, { display: "inline-block", textIndent: "0", minWidth: `${Math.max(0, -Number(attr("indent") ?? 0)) * px}px` });
            line.append(dot);
          }
          for (const r of kids(p)) {
            if (r.localName === "br") line.append(document.createElement("br"));
            if (r.localName !== "r" && r.localName !== "fld") continue;
            const rp = kid(r, "rPr"), from = [rp, ...runs].filter(Boolean);
            const has = (name) => from.map((x) => x.getAttribute(name)).find((v) => v !== null);
            const span = document.createElement("span");
            span.textContent = kid(r, "t")?.textContent || "";
            Object.assign(span.style, {
              fontSize: `${size(rp)}px`,
              fontWeight: has("b") === "1" ? "700" : "400",
              fontStyle: has("i") === "1" ? "italic" : "normal",
              textDecoration: [has("u") && has("u") !== "none" && "underline", has("strike") === "sngStrike" && "line-through"].filter(Boolean).join(" "),
              color: from.map((x) => color(kid(x, "solidFill"))).find(Boolean) || "",
            });
            const face = from.map((x) => kid(x, "latin")?.getAttribute("typeface")).find(Boolean);
            const fonts = kid(theme?.root, "themeElements", "fontScheme");
            const real = face?.startsWith("+") || !face ? kid(fonts, face?.startsWith("+mj") ? "majorFont" : "minorFont", "latin")?.getAttribute("typeface") : face;
            if (real) span.style.fontFamily = `${JSON.stringify(real)}, system-ui, sans-serif`;
            line.append(span);
          }
          el.append(line);
        }
      }

      async function draw(tree, part, frame, into, inherited) {
        for (const sp of kids(tree)) {
          const ph = placeholder(sp);
          if (inherited && ph) continue;
          if (sp.localName === "AlternateContent") {
            await draw(kid(sp, "Fallback") || kid(sp, "Choice"), part, frame, into, inherited);
          } else if (sp.localName === "grpSp") {
            const x = kid(sp, "grpSpPr", "xfrm"), off = kid(x, "off"), ext = kid(x, "ext"), co = kid(x, "chOff"), ce = kid(x, "chExt");
            const inner = off && ext && co && ce ? {
              x: frame.x + (num(off, "x") - frame.ox) * frame.sx, y: frame.y + (num(off, "y") - frame.oy) * frame.sy,
              ox: num(co, "x"), oy: num(co, "y"),
              sx: frame.sx * (num(ext, "cx") / (num(ce, "cx") || 1)), sy: frame.sy * (num(ext, "cy") / (num(ce, "cy") || 1)),
            } : frame;
            await draw(sp, part, inner, into, inherited);
          } else if (/^(sp|pic|cxnSp)$/.test(sp.localName)) {
            const chain = ph ? [twin(layout, ph), twin(master, ph)].filter(Boolean) : [];
            const props = kid(sp, "spPr");
            const el = box([sp, ...chain].map((s) => kid(s, "spPr", "xfrm")).find((x) => kid(x, "off")), frame);
            if (!el) continue;
            const fill = [props, ...chain.map((s) => kid(s, "spPr"))].map(paint).find(Boolean) || color(kid(sp, "style", "fillRef"));
            const shape = kid(props, "prstGeom")?.getAttribute("prst");
            const isLine = sp.localName === "cxnSp" || shape === "line";
            if (fill && fill !== "none" && !isLine) el.style.background = fill;
            if (shape === "ellipse") el.style.borderRadius = "50%";
            if (shape === "roundRect") el.style.borderRadius = `${Math.min(parseFloat(el.style.width), parseFloat(el.style.height)) * 0.167}px`;
            const ln = kid(props, "ln");
            const stroke = ln && !kid(ln, "noFill") ? paint(ln) || (isLine && "currentColor") : color(kid(sp, "style", "lnRef"));
            const thick = Math.max(1, num(ln, "w", 9525) * px);
            if (stroke && stroke !== "none") {
              if (isLine) {
                const w = parseFloat(el.style.width), h = parseFloat(el.style.height);
                const up = el.dataset.flip === "1" ? -1 : 1;
                Object.assign(el.style, { width: `${Math.hypot(w, h)}px`, height: "0", borderTop: `${thick}px solid ${stroke}`, transformOrigin: "0 0", transform: `${up < 0 ? `translateX(${w}px) ` : ""}rotate(${Math.atan2(h, up * w)}rad)` });
              } else el.style.border = `${thick}px solid ${stroke}`;
            }
            const blip = kid(sp, "blipFill") || kid(props, "blipFill");
            if (blip) {
              const src = await picture(kid(blip, "blip"), part);
              if (src) {
                const crop = kid(blip, "srcRect"), side = (n) => num(crop, n) / 100000;
                const w = 1 - side("l") - side("r") || 1, h = 1 - side("t") - side("b") || 1;
                const img = document.createElement("img");
                img.src = src;
                img.alt = kid(sp, "nvPicPr", "cNvPr")?.getAttribute("descr") || "";
                Object.assign(img.style, { position: "absolute", width: `${100 / w}%`, height: `${100 / h}%`, left: `${(-side("l") / w) * 100}%`, top: `${(-side("t") / h) * 100}%` });
                el.style.overflow = "hidden";
                el.append(img);
              }
            }
            const body = kid(sp, "txBody");
            if (body) {
              const kind = ph?.getAttribute("type") || (ph ? "body" : "other");
              const styles = kid(master?.root, "txStyles");
              const style = kid(styles, /title/i.test(kind) ? "titleStyle" : kind === "other" ? "otherStyle" : "bodyStyle");
              const tone = color(kid(sp, "style", "fontRef"));
              if (tone) el.style.color = tone;
              text(body, el, chain, style);
            }
            into.append(el);
          } else if (sp.localName === "graphicFrame") {
            const el = box(kid(sp, "xfrm"), frame), tbl = kid(sp, "graphic", "graphicData", "tbl");
            if (!el) continue;
            if (!tbl) {
              el.textContent = "Chart or diagram (not shown)";
              Object.assign(el.style, { border: "1px dashed #8888", display: "grid", placeItems: "center", opacity: ".6" });
              into.append(el);
              continue;
            }
            el.style.display = "grid";
            el.style.gridTemplateColumns = kids(kid(tbl, "tblGrid")).map((c) => `${num(c, "w") * frame.sx * px}px`).join(" ");
            kids(tbl, "tr").forEach((tr, row) => kids(tr, "tc").forEach((tc, column) => {
              if (tc.getAttribute("hMerge") === "1" || tc.getAttribute("vMerge") === "1") return;
              const cell = document.createElement("div");
              Object.assign(cell.style, { border: "1px solid #8886", minHeight: `${num(tr, "h") * frame.sy * px}px`, boxSizing: "border-box", background: paint(kid(tc, "tcPr")) || "", gridRow: `${row + 1} / span ${num(tc, "rowSpan", 1)}`, gridColumn: `${column + 1} / span ${num(tc, "gridSpan", 1)}` });
              if (kid(tc, "txBody")) text(kid(tc, "txBody"), cell, [], kid(master?.root, "txStyles", "otherStyle"));
              into.contains(cell) || el.append(cell);
            }));
            into.append(el);
          }
        }
      }

      const page = document.createElement("section");
      page.className = "slide";
      Object.assign(page.style, { width: `${WIDTH}px`, height: `${cy * px}px`, color: `#${scheme[map?.getAttribute("tx1") || "dk1"] || "000000"}` });
      const back = [[slide, slide], [layout, layout], [master, master]].map(([part]) => [kid(part?.root, "cSld", "bg"), part]).find(([bg]) => bg);
      const image = back && kid(back[0], "bgPr", "blipFill", "blip");
      const src = image && (await picture(image, back[1]));
      page.style.background = src ? `center / cover url("${src}")` : (back && (paint(kid(back[0], "bgPr")) || color(kid(back[0], "bgRef")))) || "#fff";
      const whole = { x: 0, y: 0, ox: 0, oy: 0, sx: 1, sy: 1 };
      const shows = (part) => part && part.root.getAttribute("showMasterSp") !== "0";
      if (master && shows(slide) && shows(layout)) await draw(kid(master.root, "cSld", "spTree"), master, whole, page, true);
      if (layout && shows(slide)) await draw(kid(layout.root, "cSld", "spTree"), layout, whole, page, true);
      await draw(kid(slide.root, "cSld", "spTree"), slide, whole, page, false);
      out.append(page);
    }
    if (!out.querySelector("section.slide")) throw new Error("it has no slides");
  }

  window.pptxView = { render };
})();
