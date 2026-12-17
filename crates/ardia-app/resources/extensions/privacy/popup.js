const rows = [...document.querySelectorAll(".levels .row")];
let tab = null;
const originOf = (url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch { return null; } };

async function show() {
  const { level = "standard", allowed = [] } = await chrome.storage.local.get(["level", "allowed"]);
  for (const row of rows) row.setAttribute("aria-checked", String(row.dataset.level === level));
  const origin = tab && originOf(tab.url);
  const group = document.getElementById("sitegroup");
  group.hidden = level !== "maximum" || !origin;
  if (origin) {
    document.getElementById("host").textContent = new URL(origin).host;
    document.getElementById("allow").checked = allowed.includes(origin);
  }
}

async function change(update) {
  await chrome.storage.local.set(update);
  await chrome.runtime.sendMessage({ apply: true });
  if (tab) chrome.tabs.reload(tab.id);
  show();
}

for (const row of rows) {
  const pick = () => change({ level: row.dataset.level });
  row.addEventListener("click", pick);
  row.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
}
document.getElementById("allow").addEventListener("change", async (e) => {
  const origin = tab && originOf(tab.url);
  if (!origin) return;
  const { allowed = [] } = await chrome.storage.local.get("allowed");
  const next = e.target.checked ? [...new Set([...allowed, origin])] : allowed.filter((o) => o !== origin);
  change({ allowed: next });
});

chrome.tabs.query({ active: true, currentWindow: true }).then(([active]) => { tab = active || null; show(); });
