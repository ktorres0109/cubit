// Exports the document (our own rendered, user-editable content, never page
// HTML) as .doc / .html / .md / .txt, and downloads it locally.
(() => {
  const asd = globalThis.__asd;

  // A clean copy of the document: no pagination pushes, no prompt editor.
  function cleanClone(content, forText = false) {
    const c = content.cloneNode(true);
    // Inserted images are canvases; cloneNode drops their pixels.
    const src = [...content.querySelectorAll("canvas.asd-img")];
    [...c.querySelectorAll("canvas.asd-img")].forEach((cv, i) => {
      if (forText) return cv.replaceWith(document.createTextNode("[image]"));
      const img = document.createElement("img");
      img.src = src[i] ? src[i].toDataURL("image/png") : "";
      img.width = src[i] ? src[i].width : 0;
      cv.replaceWith(img);
    });
    for (const el of c.querySelectorAll(".asd-comments, .asd-cmt-card")) el.remove();
    for (const el of c.querySelectorAll(".asd-cmt")) el.replaceWith(...el.childNodes);
    for (const el of c.querySelectorAll("[data-asd-push]")) {
      el.removeAttribute("data-asd-push");
      el.style.marginTop = "";
      if (!el.getAttribute("style")) el.removeAttribute("style");
    }
    for (const el of c.querySelectorAll(".asd-pending")) el.classList.remove("asd-pending");
    return c;
  }

  const escapeHtml = (s) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  function htmlDoc(content, title, font, word) {
    const body = cleanClone(content);
    for (const b of body.querySelectorAll(".asd-block")) b.removeAttribute("class");
    for (const b of body.querySelectorAll("[class]")) b.removeAttribute("class");
    const css =
      `body{font-family:${font.css};font-size:${font.size}pt;line-height:1.15;max-width:6.5in;margin:1in auto;color:#000}` +
      "p{margin:0 0 .6em}pre,code{font-family:'Courier New',monospace}table{border-collapse:collapse}" +
      "td,th{border:1px solid #000;padding:4px 7px}";
    const ns = word
      ? ' xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"'
      : "";
    // body.innerHTML here serializes *our* sanitized DOM (built node by node in
    // adapters/common.js), not strings from the page.
    return (
      `<!doctype html><html${ns}><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
      `<style>${css}</style></head><body>${body.innerHTML}</body></html>`
    );
  }

  function inlineMd(node) {
    let out = "";
    for (const n of node.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) {
        out += n.data;
        continue;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) continue;
      const t = n.localName;
      const inner = inlineMd(n);
      if (t === "strong" || t === "b") out += `**${inner}**`;
      else if (t === "em" || t === "i") out += `*${inner}*`;
      else if (t === "code") out += "`" + n.textContent + "`";
      else if (t === "a") out += `[${inner}](${n.getAttribute("href") || ""})`;
      else if (t === "br") out += "  \n";
      else out += inner;
    }
    return out;
  }

  function blockMd(node, out, depth = 0) {
    for (const n of node.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) {
        if (n.data.trim()) out.push(n.data.trim(), "");
        continue;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) continue;
      const t = n.localName;
      if (/^h[1-6]$/.test(t)) out.push("#".repeat(+t[1]) + " " + inlineMd(n).trim(), "");
      else if (t === "p") out.push(inlineMd(n).trim(), "");
      else if (t === "pre") out.push("```", n.textContent.replace(/\n$/, ""), "```", "");
      else if (t === "blockquote") {
        const inner = [];
        blockMd(n, inner, depth);
        out.push(...inner.map((l) => (l ? "> " + l : ">")), "");
      } else if (t === "ul" || t === "ol") {
        let i = parseInt(n.getAttribute("start") || "1", 10);
        for (const li of n.children) {
          if (li.localName !== "li") continue;
          const marker = t === "ol" ? `${i++}.` : "-";
          const nested = [...li.children].filter((c) => c.localName === "ul" || c.localName === "ol");
          const clone = li.cloneNode(true);
          for (const c of clone.querySelectorAll(":scope > ul, :scope > ol")) c.remove();
          out.push("  ".repeat(depth) + `${marker} ${inlineMd(clone).trim()}`);
          for (const c of nested) {
            const sub = [];
            blockMd({ childNodes: [c] }, sub, depth + 1);
            out.push(...sub.filter(Boolean));
          }
        }
        out.push("");
      } else if (t === "table") {
        const rows = [...n.querySelectorAll("tr")].map((tr) =>
          [...tr.children].map((c) => inlineMd(c).trim().replace(/\|/g, "\\|"))
        );
        if (rows.length) {
          out.push("| " + rows[0].join(" | ") + " |", "|" + rows[0].map(() => " --- |").join(""));
          for (const r of rows.slice(1)) out.push("| " + r.join(" | ") + " |");
          out.push("");
        }
      } else if (t === "hr") out.push("---", "");
      else blockMd(n, out, depth);
    }
  }

  function markdown(content) {
    const out = [];
    blockMd(cleanClone(content, true), out);
    return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
  }

  function plainText(content) {
    // innerText respects layout (line breaks between blocks); content is attached.
    return content.innerText.replace(/\n{3,}/g, "\n\n").trim() + "\n";
  }

  function safeName(name) {
    return (name || "Untitled document").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  }

  function download(text, filename, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.documentElement.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  // format: "doc" | "html" | "md" | "txt"
  asd.exportDocument = (content, title, font, format) => {
    const name = safeName(title);
    if (format === "doc") download(htmlDoc(content, title, font, true), `${name}.doc`, "application/msword");
    else if (format === "html") download(htmlDoc(content, title, font, false), `${name}.html`, "text/html");
    else if (format === "md") download(markdown(content), `${name}.md`, "text/markdown");
    else download(plainText(content), `${name}.txt`, "text/plain");
  };

  asd.wordCount = (content) => {
    const text = content.innerText || "";
    const words = (text.match(/\S+/g) || []).length;
    return { words, chars: text.replace(/\n/g, "").length, charsNoSpaces: text.replace(/\s/g, "").length };
  };
})();
