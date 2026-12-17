// mine: Sound EQ logic (assets/audio/eq-logic.js). Never plays audio.
// node --test scripts/mine/sound.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const logic = createRequire(import.meta.url)("../../crates/ardia-app/assets/audio/eq-logic.js");

test("saved settings are clamped and off by default", () => {
  assert.deepEqual(logic.clean(null), { on: false, volume: 1, bass: 0, mid: 0, treble: 0 });
  assert.deepEqual(logic.clean({ on: "yes", volume: 9, bass: -40, treble: "x" }), { on: false, volume: 2, bass: -12, mid: 0, treble: 0 });
});

test("presets turn the EQ on and off means flat", () => {
  const boosted = logic.withPreset(logic.clean({ volume: 1.5, mid: 3 }), "Bass boost");
  assert.deepEqual(boosted, { on: true, volume: 1, bass: 6, mid: 0, treble: 0 });
  assert.deepEqual(logic.effective({ ...boosted, on: false }), { on: false, volume: 1, bass: 0, mid: 0, treble: 0 });
  for (const preset of Object.values(logic.PRESETS)) assert.deepEqual(logic.clean({ ...preset, on: true }), { ...logic.clean({ on: true }), ...preset });
});

test("protected or cross-origin media is never routed, so it can't go silent", () => {
  const origin = "https://www.youtube.com";
  assert.equal(logic.canFilter({ currentSrc: "blob:https://www.youtube.com/x", mediaKeys: null, crossOrigin: null }, origin), true);
  assert.equal(logic.canFilter({ currentSrc: "blob:x", mediaKeys: {}, crossOrigin: null }, origin), false);
  assert.equal(logic.canFilter({ currentSrc: "https://cdn.example/a.mp3", mediaKeys: null, crossOrigin: null }, origin), false);
  assert.equal(logic.canFilter({ currentSrc: "https://cdn.example/a.mp3", mediaKeys: null, crossOrigin: "anonymous" }, origin), true);
  assert.equal(logic.canFilter({ currentSrc: "https://www.youtube.com/a.mp3", mediaKeys: null, crossOrigin: null }, origin), true);
  assert.equal(logic.canFilter({ currentSrc: "", mediaKeys: null, crossOrigin: null }, origin), false);
});
