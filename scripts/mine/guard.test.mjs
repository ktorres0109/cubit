import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../../crates/ardia-app/resources/extensions/privacy/guard.js", import.meta.url), "utf8");

function visit(href) {
  const replaced = [];
  const url = new URL(href);
  const context = {
    URL, Element: class {}, replaced,
    addEventListener() {},
    document: { addEventListener() {}, documentElement: {}, querySelector: () => ({}), getElementById: () => ({}) },
    location: { href, hostname: url.hostname, protocol: url.protocol, replace: (to) => replaced.push(to) },
    window: { stop() { replaced.push("stopped"); } },
    localStorage: { getItem: () => null },
  };
  context.window = Object.assign(context.window, context);
  vm.runInNewContext(source, context);
  return replaced;
}

test("tracking wrappers go straight to the real page", () => {
  assert.deepEqual(visit("https://www.google.com/url?sa=t&url=https%3A%2F%2Fexample.org%2Fa%3Fb%3D1&ved=x"), ["https://example.org/a?b=1"]);
  assert.deepEqual(visit("https://l.facebook.com/l.php?u=https%3A%2F%2Fnews.example%2F&h=AT0"), ["https://news.example/"]);
  assert.deepEqual(visit("https://www.facebook.com/flx/warn/?u=https%3A%2F%2Fnews.example%2F&h=AT0"), ["https://news.example/"]);
  assert.deepEqual(visit("https://www.youtube.com/redirect?event=x&q=https%3A%2F%2Fshop.example%2F"), ["https://shop.example/"]);
});

test("AMP copies go to the real article", () => {
  assert.deepEqual(visit("https://www.google.com/amp/s/www.news.example/story.amp"), ["https://www.news.example/story.amp"]);
  assert.deepEqual(visit("https://www-news-example.cdn.ampproject.org/c/s/www.news.example/story"), ["https://www.news.example/story"]);
});

test("normal pages, javascript targets and private http stay put", () => {
  assert.deepEqual(visit("https://www.google.com/search?q=url"), []);
  assert.deepEqual(visit("https://www.google.com/url?q=javascript%3Aalert(1)"), []);
  assert.deepEqual(visit("http://192.168.1.1/"), []);
  assert.deepEqual(visit("http://127.0.0.1:9/data.json"), []);
});

test("a public http page is stopped for the warning", () => {
  assert.deepEqual(visit("http://neverssl.com/"), ["stopped"]);
});
