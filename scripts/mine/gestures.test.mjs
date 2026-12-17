import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../../crates/ardia-app/resources/extensions/gestures/gestures.js", import.meta.url), "utf8");

function page() {
  const target = new EventTarget();
  const done = [];
  class Element { closest() { return null; } }
  const shadow = { append() {}, };
  const node = () => ({ style: {}, append() {}, attachShadow: () => shadow, remove() {}, getRootNode: () => ({ host: { remove() {} } }) });
  const context = {
    Element, setTimeout, clearTimeout, done, innerWidth: 800, scrollY: 0,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    document: { createElement: node, documentElement: { append() {} } },
    history: { back: () => done.push("back"), forward: () => done.push("forward"), state: null, replaceState: (_, __, url) => { if (url.endsWith("#cubit-gesture-tabs")) done.push("tabs"); } },
    location: { reload: () => done.push("reload"), href: "https://a.example/x" },
    chrome: { runtime: { sendMessage: (m) => done.push(m.gesture) } },
  };
  context.window = context;
  vm.runInNewContext(source, context);
  const fire = (type, x, y, extra = {}) => {
    const event = new Event(type, { cancelable: true });
    Object.assign(event, { button: 0, clientX: x, clientY: y, altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, ...extra });
    Object.defineProperty(event, "target", { value: new Element() });
    if ("stamp" in extra) Object.defineProperty(event, "timeStamp", { value: extra.stamp });
    target.dispatchEvent(event);
    return event;
  };
  const drag = (points, extra = { altKey: true }) => {
    const [x0, y0] = points[0];
    fire("mousedown", x0, y0, extra);
    for (const [x, y] of points.slice(1)) fire("mousemove", x, y);
    const [x1, y1] = points.at(-1);
    return fire("mouseup", x1, y1);
  };
  return { done, drag, fire };
}

test("strokes map to actions", () => {
  const p = page();
  p.drag([[200, 200], [150, 200], [100, 200]]);
  p.drag([[200, 200], [260, 200]]);
  p.drag([[200, 200], [200, 260], [260, 260]]);
  p.drag([[200, 200], [200, 140], [200, 220]]);
  p.drag([[200, 200], [200, 250]]);
  assert.deepEqual(p.done, ["back", "forward", "close", "reload", "newTab"]);
});

test("no Option, a short wiggle or an unknown shape does nothing", () => {
  const p = page();
  p.drag([[200, 200], [100, 200]], {});
  p.drag([[200, 200], [210, 205]]);
  p.drag([[200, 200], [200, 140]]);
  assert.deepEqual(p.done, []);
});

test("a finished gesture eats the mouseup", () => {
  const p = page();
  assert.equal(p.drag([[200, 200], [100, 200]]).defaultPrevented, true);
  assert.equal(p.drag([[200, 200], [205, 200]]).defaultPrevented, false);
});

test("a fresh scroll up at the top, then letting go, reloads", async () => {
  const p = page();
  for (let i = 0; i < 10; i++) p.fire("wheel", 0, 0, { deltaY: -20, deltaX: 0, stamp: 1000 + i * 10 });
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(p.done, ["reload"]);
});

test("a short tug, a mouse notch or scrolling into the top does not reload", async () => {
  const p = page();
  for (let i = 0; i < 3; i++) p.fire("wheel", 0, 0, { deltaY: -20, deltaX: 0, stamp: 1000 + i * 10 });
  await new Promise((r) => setTimeout(r, 200));
  p.fire("wheel", 0, 0, { deltaY: -400, deltaX: 0, stamp: 5000 });
  await new Promise((r) => setTimeout(r, 200));
  p.fire("wheel", 0, 0, { deltaY: 30, deltaX: 0, stamp: 9000 });
  for (let i = 1; i < 12; i++) p.fire("wheel", 0, 0, { deltaY: -30, deltaX: 0, stamp: 9000 + i * 10 });
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(p.done, []);
});

test("pinching in at normal size asks for the tab overview once per pinch", () => {
  const p = page();
  for (let i = 0; i < 8; i++) p.fire("wheel", 0, 0, { ctrlKey: true, deltaY: 12, deltaX: 0, stamp: 1000 + i * 10 });
  for (let i = 0; i < 3; i++) p.fire("wheel", 0, 0, { ctrlKey: true, deltaY: -12, deltaX: 0, stamp: 3000 + i * 10 });
  assert.deepEqual(p.done, ["tabs"]);
});
