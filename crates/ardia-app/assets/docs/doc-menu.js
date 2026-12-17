// Dropdown menus for the overlay (menu bar, toolbar dropdowns, avatar).
// Item shape:
//   { label, icon?, hint?, badge?, checked?, disabled?, onPick?(), items?[] }   // items = submenu
//   { sep: true }
//   { input: { placeholder, value?, onEnter(value) } }                  // text field row
//   { swatches: [[name, color], ...], onPick(color) }                   // color grid
//   item.style: inline CSS for the label (style and font previews)
// Events reach this through content.js (all overlay events are routed there).
(() => {
  const asd = globalThis.__asd;
  let stack = []; // open menus: [{ el, anchor }]

  function h(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function close(depth = 0) {
    while (stack.length > depth) {
      const m = stack.pop();
      m.el.remove();
      if (m.anchor) m.anchor.classList.remove("asd-open");
    }
  }

  function build(items, depth, root) {
    const el = h("div", "asd-pop");
    el.setAttribute("role", "menu");
    // Menus without any checkable item have no check column (icons sit at
    // the left edge, as in the editor's right-click menu).
    const checks = items.some((it) => "checked" in it);
    if (!checks) el.classList.add("asd-pop-nocheck");
    for (const it of items) {
      if (it.sep) {
        el.append(h("div", "asd-pop-sep"));
        continue;
      }
      if (it.swatches) {
        const grid = h("div", "asd-pop-swatches");
        for (const [name, color] of it.swatches) {
          const sw = h("span", "asd-swatch");
          sw.style.background = color;
          sw.setAttribute("data-asd-tip", name);
          sw._asdColor = color;
          sw._asdPick = it.onPick;
          grid.append(sw);
        }
        el.append(grid);
        continue;
      }
      if (it.input) {
        const row = h("div", "asd-pop-input");
        const inp = h("input");
        inp.type = "text";
        inp.placeholder = it.input.placeholder || "";
        inp.value = it.input.value || "";
        inp.setAttribute("data-asd-menu-input", "");
        inp._asdEnter = it.input.onEnter;
        inp._asdFilter = it.input.filter;
        row.append(inp);
        el.append(row);
        continue;
      }
      const row = h("div", "asd-pop-item");
      row.setAttribute("role", "menuitem");
      if (it.disabled) row.classList.add("asd-disabled");
      if (checks) {
        const check = h("span", "asd-pop-check");
        if (it.checked) check.append(asd.icon("check", "asd-ic-s"));
        row.append(check);
      }
      if (it.icon) row.append(asd.icon(it.icon, "asd-ic-s asd-pop-icon"));
      const label = h("span", "asd-pop-label", it.label);
      if (it.style) label.setAttribute("style", it.style);
      row.append(label);
      if (it.badge) row.append(h("span", "asd-pop-badge", it.badge));
      if (it.hint) row.append(h("span", "asd-pop-hint", it.hint));
      if (it.items) row.append(h("span", "asd-pop-arrow", "▶"));
      row._asdItem = it;
      row._asdDepth = depth;
      el.append(row);
    }
    root.append(el);
    return el;
  }

  // Positions in screen px; the menu may be CSS-zoomed (browser-zoom
  // compensation), which also scales its own left/top, so divide by it.
  function place(el, rect, root, side) {
    const r = root.getBoundingClientRect();
    let x = side ? rect.right - 2 : rect.left;
    let y = side ? rect.top - 6 : rect.bottom + 2;
    el.style.left = "0px";
    el.style.top = "0px";
    const b = el.getBoundingClientRect();
    const w = b.width;
    const hgt = b.height;
    const z = el.offsetWidth ? w / el.offsetWidth : 1;
    if (x + w > r.right - 8) x = side ? rect.left - w + 2 : r.right - 8 - w;
    if (y + hgt > r.bottom - 8) y = Math.max(r.top + 8, r.bottom - 8 - hgt);
    el.style.left = `${(x - r.left) / z}px`;
    el.style.top = `${(y - r.top) / z}px`;
  }

  // Opens a menu under `anchor` (or at `rect`). Toggles closed if already open there.
  function open(anchor, items, root) {
    if (stack[0] && stack[0].anchor === anchor) return close();
    close();
    const el = build(items, 0, root);
    place(el, anchor.getBoundingClientRect(), root, false);
    anchor.classList.add("asd-open");
    stack.push({ el, anchor, root });
    const inp = el.querySelector("[data-asd-menu-input]");
    if (inp) setTimeout(() => inp.focus(), 0);
  }

  function openSub(row) {
    const depth = row._asdDepth + 1;
    if (stack[depth] && stack[depth].row === row) return;
    close(depth);
    const root = stack[0].root;
    const el = build(row._asdItem.items, depth, root);
    place(el, row.getBoundingClientRect(), root, true);
    stack.push({ el, row, root });
  }

  // Context menu: opens at the mouse position.
  function openAt(x, y, items, root) {
    close();
    const el = build(items, 0, root);
    place(el, { left: x, right: x, top: y, bottom: y }, root, false);
    stack.push({ el, anchor: null, root });
  }

  const isOpen = () => stack.length > 0;

  // Returns true when the event was handled by a menu.
  function handle(e) {
    if (!stack.length) return false;
    const inMenu = stack.some((m) => m.el.contains(e.target));
    if (e.type === "keydown" && e.key === "Escape") {
      close();
      e.preventDefault();
      return true;
    }
    if (e.type === "keydown" && e.target.hasAttribute && e.target.hasAttribute("data-asd-menu-input")) {
      if (e.key === "Enter") {
        e.preventDefault();
        let fn = e.target._asdEnter;
        const v = e.target.value;
        if (e.target._asdFilter) {
          // Search box: Enter runs the first item still shown.
          const row = [...stack[stack.length - 1].el.querySelectorAll(".asd-pop-item")].find((r) => !r.hidden && !r._asdItem.disabled);
          fn = row && row._asdItem.onPick ? () => row._asdItem.onPick() : null;
        }
        close();
        if (fn) fn(v);
      }
      return true;
    }
    if (e.type === "input" && e.target._asdFilter) {
      const q = e.target.value.trim().toLowerCase();
      for (const row of stack[stack.length - 1].el.querySelectorAll(".asd-pop-item")) {
        row.hidden = !!q && !row.textContent.toLowerCase().includes(q);
      }
      return true;
    }
    if (e.type === "mouseover" && inMenu) {
      const row = e.target.closest(".asd-pop-item");
      if (row && row._asdItem.items && !row._asdItem.disabled) openSub(row);
      else if (row) close(row._asdDepth + 1);
      return true;
    }
    if (e.type === "mousedown") {
      if (inMenu) {
        if (!e.target.closest("[data-asd-menu-input]")) e.preventDefault(); // keep the text selection
        return true;
      }
      if (stack[0].anchor && stack[0].anchor.contains(e.target)) return false; // anchor click toggles
      close();
      return false;
    }
    if (e.type === "click" && inMenu) {
      const sw = e.target.closest(".asd-swatch");
      if (sw) {
        close();
        sw._asdPick(sw._asdColor);
        return true;
      }
      const row = e.target.closest(".asd-pop-item");
      if (!row || row._asdItem.disabled) return true;
      if (row._asdItem.items) {
        openSub(row);
        return true;
      }
      const fn = row._asdItem.onPick;
      close();
      if (fn) fn();
      return true;
    }
    return inMenu;
  }

  asd.menu = { open, openAt, close, handle, isOpen };
})();
