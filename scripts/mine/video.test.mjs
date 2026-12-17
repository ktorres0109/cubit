// mine: preset logic of Video Enhance (assets/video/presets.js).
// node --test scripts/mine/video.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const logic = createRequire(import.meta.url)("../../crates/ardia-app/assets/video/presets.js");

test("site lists match subdomains and only-lists win when set", () => {
  assert.equal(logic.matches(["youtube.com"], "www.youtube.com"), true);
  assert.equal(logic.matches(["youtube.com"], "m.youtube.com"), true);
  assert.equal(logic.matches(["youtube.com"], "notyoutube.com"), false);
  assert.equal(logic.allowed({ never: ["twitch.tv"] }, "www.twitch.tv"), false);
  assert.equal(logic.allowed({ only: ["youtube.com"] }, "twitch.tv"), false);
  assert.equal(logic.allowed({ only: ["youtube.com"] }, "www.youtube.com"), true);
  assert.equal(logic.allowed({}, "example.com"), true);
});

test("saved values are clamped and missing ones fall back", () => {
  const v = logic.values({ sharpness: 9, contrast: "x", dim: -1 });
  assert.equal(v.sharpness, 1);
  assert.equal(v.contrast, 1);
  assert.equal(v.dim, 0);
  assert.equal(v.gamma, 1);
});

test("a site preset beats auto, manual tweaks beat both until reset", () => {
  const global = { sharpness: 0.3, slots: [{ name: "Anime", values: { sharpness: 0.8 } }], sites: { "youtube.com": "slot:0" } };
  assert.equal(logic.resolve({}, "www.youtube.com").sharpness, 0.4);
  assert.equal(logic.resolve({}, "www.youtube.com").preset, "auto");
  assert.equal(logic.resolve(global, "www.youtube.com").sharpness, 0.8);
  assert.equal(logic.resolve(global, "www.youtube.com", { auto: false, sharpness: 0.1 }).sharpness, 0.1);
  assert.equal(logic.resolve({ sites: { "a.com": "Night" } }, "a.com").dim, 0.3);
  assert.equal(logic.resolve({ sites: { "a.com": "slot:3" } }, "a.com").sharpness, 0.3);
  assert.equal(logic.resolve({ never: ["a.com"] }, "a.com").site, false);
  assert.equal(logic.resolve({}, "a.com", { site: false }).site, false);
});

test("every built-in preset stays inside the slider ranges", () => {
  for (const [name, preset] of Object.entries(logic.BUILT_IN))
    assert.deepEqual(logic.values(preset), { ...logic.values({}), ...preset }, name);
});

test("imported presets are cleaned", () => {
  const clean = logic.cleanGlobal({
    slots: [{ name: "x".repeat(99), values: { sharpness: 5 } }, "junk"],
    sites: { "WWW.A.com": "Film", "b.com": 3 },
    never: ["www.b.com", "www.b.com", ""],
  });
  assert.equal(clean.slots.length, logic.SLOTS);
  assert.equal(clean.slots[0].name.length, 40);
  assert.equal(clean.slots[0].values.sharpness, 1);
  assert.equal(clean.slots[1], null);
  assert.deepEqual(clean.sites, { "a.com": "Film" });
  assert.deepEqual(clean.never, ["b.com"]);
  assert.deepEqual(clean.only, []);
});

test("the protected-video curve matches the shader and auto-dim only touches bright scenes", () => {
  const plain = logic.values({});
  for (const channel of [0, 1, 2]) {
    const table = logic.curve(plain, channel);
    assert.equal(table.length, 33);
    assert.equal(table[0], 0);
    assert.equal(table[32], 1);
    assert.equal(table[16], 0.5);
  }
  const night = logic.values({ dim: 0.3, warmth: 0.5 });
  assert.ok(logic.curve(night, 0)[32] <= 0.7 + 1e-9);
  assert.ok(logic.curve(night, 0)[16] > logic.curve(night, 2)[16], "warm lifts red over blue");
  assert.equal(logic.dimFor(0.3), 0);
  assert.ok(logic.dimFor(0.9) > 0.2 && logic.dimFor(1) <= 0.3);
  assert.equal(logic.resolve({}, "a.com", {}).autoDim, false);
  assert.equal(logic.resolve({}, "a.com", { autoDim: true }).autoDim, true);
});
