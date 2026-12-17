import { spawn } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { resolve, join } from "node:path";
const playwright = join(homedir(), "Library/Caches/ms-playwright");
const browser = [
  ...(existsSync(playwright) ? readdirSync(playwright) : [])
    .filter((d) => d.startsWith("chromium_headless_shell"))
    .map((d) => join(playwright, d, "chrome-headless-shell-mac-arm64/chrome-headless-shell")),
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((p) => existsSync(p));
if (!browser) throw new Error("no headless Chromium found (npx playwright install chromium-headless-shell)");
const profile = mkdtempSync(join(tmpdir(), "k-icon-"));
const b = spawn(browser, ["--headless=new", "--mute-audio", "--no-first-run", "--disable-gpu", `--user-data-dir=${profile}`, "--remote-debugging-port=9381", "about:blank"], { stdio: "ignore" });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let page;
  for (let i = 0; i < 40 && !page; i++) {
    await wait(500);
    page = await fetch("http://127.0.0.1:9381/json").then((r) => r.json()).then((l) => l.find((t) => t.type === "page")).catch(() => null);
  }
  if (!page) throw new Error("headless browser did not start");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const send = (method, params) => new Promise((r) => {
    const mine = ++id;
    const on = (e) => { const m = JSON.parse(e.data); if (m.id === mine) { ws.removeEventListener("message", on); r(m); } };
    ws.addEventListener("message", on);
    ws.send(JSON.stringify({ id: mine, method, params }));
  });
  await send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 1024, deviceScaleFactor: 1, mobile: false });
  await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
  for (const [svg, png] of process.argv.slice(2).map((a) => a.split(":"))) {
    await send("Page.navigate", { url: `file://${resolve(svg)}` });
    await wait(800);
    const shot = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(png, Buffer.from(shot.result.data, "base64"));
  }
} finally {
  b.kill();
  await wait(500);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
