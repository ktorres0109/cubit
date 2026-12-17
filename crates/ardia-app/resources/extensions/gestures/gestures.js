// Option + drag gestures. macOS opens the context menu on right-button press, so Vivaldi's right-drag cannot work
// from a page script; Option + drag is Vivaldi's own Mac alternative and works on a trackpad too.
(() => {
  if (window.__cubitGestures) return;
  window.__cubitGestures = true;
  const STEP = 30;
  const ARROWS = { L: "←", R: "→", U: "↑", D: "↓" };
  const ACTIONS = {
    L: ["Back", () => history.back()],
    R: ["Forward", () => history.forward()],
    D: ["New Tab", () => chrome.runtime.sendMessage({ gesture: "newTab" })],
    DR: ["Close Tab", () => chrome.runtime.sendMessage({ gesture: "close" })],
    UD: ["Reload", () => location.reload()],
  };
  let last = null, strokes = "", moved = false, pill = null;

  const skips = (target) =>
    !(target instanceof Element) ||
    !!target.closest('input, textarea, select, canvas, [contenteditable=""], [contenteditable="true"], [draggable="true"]');
  const direction = (dx, dy) => (Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "R" : "L") : dy > 0 ? "D" : "U");

  function show(text, x, y) {
    if (!pill) {
      const host = document.createElement("cubit-gesture");
      const root = host.attachShadow({ mode: "closed" });
      pill = document.createElement("div");
      pill.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;padding:6px 12px;border-radius:999px;" +
        "background:rgba(20,20,22,.88);color:#fff;font:600 13px -apple-system,system-ui,sans-serif;" +
        "box-shadow:0 4px 16px rgba(0,0,0,.3);transform:translate(-50%,-140%)";
      root.append(pill);
      document.documentElement.append(host);
    }
    pill.textContent = text;
    pill.style.left = x + "px";
    pill.style.top = y + "px";
  }
  function hide() {
    pill?.getRootNode().host.remove();
    pill = null;
  }
  function swallowNextClick() {
    const stop = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    addEventListener("click", stop, { capture: true, once: true });
    setTimeout(() => removeEventListener("click", stop, true), 0);
  }

  addEventListener("mousedown", (event) => {
    if (event.button !== 0 || !event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (skips(event.target)) return;
    last = { x: event.clientX, y: event.clientY };
    strokes = "";
    moved = false;
    event.preventDefault();
  }, true);

  addEventListener("mousemove", (event) => {
    if (!last) return;
    const dx = event.clientX - last.x, dy = event.clientY - last.y;
    if (Math.hypot(dx, dy) < STEP) return;
    const d = direction(dx, dy);
    if (!strokes.endsWith(d)) strokes += d;
    last = { x: event.clientX, y: event.clientY };
    moved = true;
    const known = ACTIONS[strokes];
    show(known ? known[0] : [...strokes].map((s) => ARROWS[s]).join(" "), event.clientX, event.clientY);
  }, true);

  addEventListener("mouseup", (event) => {
    if (!last || event.button !== 0) return;
    last = null;
    hide();
    if (!moved) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    swallowNextClick();
    ACTIONS[strokes]?.[1]();
  }, true);

  // Safari-style pull to refresh: a fresh two-finger scroll up while the page is already at the top, then let go.
  const PULL = 160, IDLE = 300, LET_GO = 160, MIN_EVENTS = 8;
  let pull = null, lastWheel = -Infinity;
  const atTop = (target) => {
    for (let n = target instanceof Element ? target : null; n; n = n.parentElement) if (n.scrollTop > 0) return false;
    return (window.scrollY || 0) <= 0;
  };
  const letGo = () => {
    const ready = pull && pull.ok && pull.sum >= PULL && pull.events >= MIN_EVENTS;
    if (pull) pull.ok = false;
    hide();
    if (ready) location.reload();
  };
  addEventListener("wheel", (event) => {
    if (event.ctrlKey || event.metaKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || last) return;
    const now = event.timeStamp;
    const fresh = now - lastWheel > IDLE;
    lastWheel = now;
    if (fresh) pull = { sum: 0, events: 0, ok: event.deltaY < 0 && atTop(event.target), timer: 0 };
    if (!pull || !pull.ok) return;
    if (event.deltaY > 0) return letGo();
    pull.sum -= event.deltaY;
    pull.events += 1;
    if (pull.sum > 40) show(pull.sum >= PULL && pull.events >= MIN_EVENTS ? "↻ Release to Refresh" : "↓ Pull to Refresh", innerWidth / 2, 64);
    clearTimeout(pull.timer);
    pull.timer = setTimeout(letGo, LET_GO);
  }, { capture: true, passive: true });

  // Safari-style pinch in at normal size shows all tabs (Search Tabs); a moment's hash on this page is the signal.
  const PINCH = 60;
  let pinch = { sum: 0, at: -Infinity, fired: false };
  addEventListener("wheel", (event) => {
    if (!event.ctrlKey || event.deltaY <= 0) return;
    if ((window.visualViewport?.scale || 1) > 1.01) return;
    const now = event.timeStamp;
    if (now - pinch.at > IDLE) pinch = { sum: 0, at: now, fired: false };
    pinch.at = now;
    pinch.sum += event.deltaY;
    if (pinch.fired || pinch.sum < PINCH) return;
    pinch.fired = true;
    const before = location.href;
    history.replaceState(history.state, "", before.split("#")[0] + "#cubit-gesture-tabs");
    setTimeout(() => history.replaceState(history.state, "", before), 120);
  }, { capture: true, passive: true });

  // Shift + right-click on a link previews it in Peek instead of opening the menu; the hash tells Cubit which link.
  addEventListener("contextmenu", (event) => {
    if (!event.shiftKey || !(event.target instanceof Element)) return;
    const link = event.target.closest("a[href]");
    if (!link || !/^https?:/.test(link.href)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const before = location.href;
    history.replaceState(history.state, "", before.split("#")[0] + "#cubit-peek=" + encodeURIComponent(link.href));
    setTimeout(() => history.replaceState(history.state, "", before), 120);
  }, true);

  addEventListener("blur", () => {
    last = null;
    hide();
  });
})();
