// mine: runs the page-to-Markdown script on saved pages in headless Chromium (Playwright's cache).
// node --test scripts/mine/markdown.test.mjs
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const app = new URL("../../crates/ardia-app/", import.meta.url);
const read = (path) => readFileSync(new URL(path, app), "utf8");
const [install, readability, turndown, clip] = ["assets/reader/install.js", "assets/reader/readability.js", "assets/markdown/turndown.js", "assets/markdown/clip.js"].map(read);

const cache = join(homedir(), "Library/Caches/ms-playwright");
const shell = process.env.CHROME_HEADLESS_SHELL ??
  (existsSync(cache) ? readdirSync(cache) : [])
    .filter((n) => n.startsWith("chromium_headless_shell-"))
    .map((n) => join(cache, n, "chrome-headless-shell-mac-arm64/chrome-headless-shell"))
    .find(existsSync);

let server, browser, socket, session, base, profile;
let sent = 0;
const waiting = new Map();
const send = (method, params = {}, sessionId = session) =>
  new Promise((resolve) => {
    waiting.set(++sent, resolve);
    socket.send(JSON.stringify({ id: sent, method, params, sessionId }));
  });
const evaluate = async (expression) => {
  const { result } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  assert.ok(!result.exceptionDetails, result.exceptionDetails?.exception?.description);
  return result.result.value;
};

before(async () => {
  assert.ok(shell, "no headless Chromium: set CHROME_HEADLESS_SHELL");
  server = createServer((request, response) => {
    const name = request.url.match(/^\/([a-z]+)\.html/)?.[1];
    response.writeHead(name ? 200 : 404, { "content-type": "text/html" });
    response.end(name ? read(`tests/markdown/${name}.html`) : "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}/`;
  profile = mkdtempSync(join(tmpdir(), "cubit-md-"));
  browser = spawn(shell, ["--mute-audio", "--remote-debugging-port=0", `--user-data-dir=${profile}`]);
  const url = await new Promise((resolve) => browser.stderr.on("data", (d) => {
    const found = String(d).match(/ws:\/\/\S+/);
    if (found) resolve(found[0]);
  }));
  socket = new WebSocket(url);
  await new Promise((resolve) => (socket.onopen = resolve));
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    waiting.get(message.id)?.(message);
  };
  const { result: made } = await send("Target.createTarget", { url: "about:blank" }, undefined);
  session = (await send("Target.attachToTarget", { targetId: made.targetId, flatten: true }, undefined)).result.sessionId;
});

after(() => {
  socket?.close();
  browser?.kill();
  server?.close();
  if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
});

const open = async (name) => {
  await send("Page.navigate", { url: `${base}${name}.html` });
  for (;;) {
    if (await evaluate(`location.href.endsWith("/${name}.html") && document.readyState === "complete"`)) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
const clipped = async (mode = "article", zip = false) =>
  JSON.parse(await evaluate(`(() => {\n${install}\n${turndown}\nreturn JSON.stringify((${clip})(${readability}, TurndownService, "${mode}", ${zip}));\n})()`));
const select = (code) => evaluate(`(() => { const range = document.createRange(); ${code}; getSelection().removeAllRanges(); getSelection().addRange(range); })()`);
const has = (text, ...parts) => parts.forEach((part) => assert.ok(text.includes(part), `missing ${JSON.stringify(part)} in:\n${text}`));
const lacks = (text, ...parts) => parts.forEach((part) => assert.ok(!text.includes(part), `unwanted ${JSON.stringify(part)} in:\n${text}`));

test("article: front matter, cleanup, absolute links and images", async () => {
  await open("article");
  const { markdown, title } = await clipped();
  assert.equal(title, "On Tides - Example Site");
  assert.match(markdown, /^---\ntitle: "On Tides - Example Site"\nsource: "http:\/\/127\.0\.0\.1:\d+\/article\.html"\nsaved: \d{4}-\d\d-\d\d\n---\n/);
  has(markdown, "## Springs", "-   moon", `[sun](${base}sun)`, `![tide](${base}pics/tide.png)`);
  lacks(markdown, "Home menu", "Subscribe now");
});

test("full page keeps what cleanup drops", async () => {
  await open("article");
  has((await clipped("full")).markdown, "Home menu", "Subscribe now", "footer junk", "## Springs");
});

test("docs: code languages, tables, code in tables, heading permalinks", async () => {
  await open("docs");
  const { markdown } = await clipped();
  has(markdown, "## Usage\n", "## Install\n", "```python3\ndef f():\n    return 1\n```", "```rust\nfn main() {\n    let x = 1;\n}\n```",
    "```shell\nls -la\n```", "```js\nlet a = 1;\n```", "| Name | Type |\n| --- | --- |\n| `a\\|b` | int |", "| `line one`<br>`line two` | result |");
  lacks(markdown, "¶");
});

test("lazy, picture and srcset images resolve to the largest real one", async () => {
  await open("lazy");
  const { markdown } = await clipped();
  has(markdown, `![lazy](${base}pics/lazy.png)`, `![pic](${base}pics/big.webp)`, `![dense](${base}pics/xl.png)`,
    `![wide](${base}pics/w1200.png)`, `![parens](${base}pics/a%281%29.png)`);
});

test("a page Readability cannot read falls back to the body", async () => {
  await open("fail");
  const { markdown } = await clipped();
  has(markdown, "# Dashboard", `[Dashboard](${base}inbox)`, "3 unread");
  lacks(markdown, "Go");
});

test("code inside an open shadow root", async () => {
  await open("shadow");
  has((await clipped()).markdown, "```html\n<table>\n  <tr>\n</table>\n```");
});

test("selection inside a code block stays fenced with its lines", async () => {
  await open("docs");
  await select(`const text = document.querySelector("code.language-rust").firstChild; range.setStart(text, 0); range.setEnd(text, text.length)`);
  const { markdown } = await clipped("selection");
  has(markdown, "```rust\nfn main() {\n    let x = 1;\n}\n```");
  lacks(markdown, "Usage", "def f");
});

test("selection of later list items keeps their numbers", async () => {
  await open("syntax");
  await select(`range.selectNodeContents(document.querySelector("ol > li:nth-child(2)"))`);
  has((await clipped("auto")).markdown, "5.  five");
});

test("no selection means no selection export", async () => {
  await open("syntax");
  assert.equal(await clipped("selection"), null);
});

test("escaping, ordered start and nested lists", async () => {
  await open("syntax");
  const { markdown } = await clipped();
  has(markdown, "``a`b``", "1\\*2\\*3", "\\[x\\]", "a \\<table> tag", "4.  four\n    -   nested\n        1.  deeper\n5.  five");
});

test("zip mode lists data, inline SVG and web images once each", async () => {
  await open("syntax");
  const zipped = await clipped("article", true);
  assert.equal(zipped.images.length, 2);
  assert.ok(zipped.images[0].startsWith("data:image/svg+xml"));
  assert.ok(zipped.images[1].startsWith("data:image/png;base64,"));
  has(zipped.markdown, "![dot](cubit-img:0)", "![inline](cubit-img:1)");
  lacks((await clipped()).markdown, "data:image");
});

test("selection inside a shadow root is copied with its lines", async () => {
  await open("shadow");
  await evaluate(`(() => { const text = document.querySelector("x-example").shadowRoot.querySelector("code").firstChild; getSelection().setBaseAndExtent(text, 0, text, text.length); })()`);
  has((await clipped("selection")).markdown, "```html\n<table>\n  <tr>\n</table>\n```");
});
