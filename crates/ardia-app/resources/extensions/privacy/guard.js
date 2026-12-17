// Link guard, main frame only: skips tracking redirect wrappers (Brave's debounce), sends AMP copies to the real
// article (De-AMP), and puts a warning in front of plain http pages (HTTPS-Only), with Continue remembered per host.
(() => {
  if (window.__cubitGuard) return;
  window.__cubitGuard = true;

  const WRAPPERS = [
    [/^(www\.)?google\.[a-z.]+$/, /^\/url$/, ["q", "url"]],
    [/^(l|lm)\.facebook\.com$/, /^\/l\.php$/, ["u"]],
    [/^(www\.|m\.)?facebook\.com$/, /^\/flx\/warn\/?$/, ["u"]],
    [/^l\.instagram\.com$/, /^\/$/, ["u"]],
    [/^l\.messenger\.com$/, /^\/l\.php$/, ["u"]],
    [/^out\.reddit\.com$/, /./, ["url"]],
    [/^(www\.)?youtube\.com$/, /^\/redirect$/, ["q"]],
    [/^t\.umblr\.com$/, /^\/redirect$/, ["z"]],
    [/^slack-redir\.net$/, /^\/link$/, ["url"]],
    [/^steamcommunity\.com$/, /^\/linkfilter\/?$/, ["url", "u"]],
    [/^disq\.us$/, /^\/url$/, ["url"]],
    [/^away\.vk\.com$/, /^\/away\.php$/, ["to"]],
    [/^(www\.)?linkedin\.com$/, /^\/redir\/redirect\/?$/, ["url"]],
    [/^click\.redditmail\.com$/, /./, ["url"]],
  ];

  const unwrap = (href, depth = 0) => {
    let url;
    try { url = new URL(href, location.href); } catch { return null; }
    if (depth > 3 || !/^https?:$/.test(url.protocol)) return null;
    for (const [host, path, keys] of WRAPPERS) {
      if (!host.test(url.hostname) || !path.test(url.pathname)) continue;
      for (const key of keys) {
        const target = url.searchParams.get(key);
        if (target && /^https?:\/\//i.test(target)) return unwrap(target, depth + 1) || target;
      }
    }
    const amp = deAmp(url);
    return amp && depth === 0 ? amp : depth > 0 ? url.href : null;
  };

  function deAmp(url) {
    const google = /^(www\.)?google\.[a-z.]+$/.test(url.hostname) && url.pathname.match(/^\/amp\/s\/(.+)$/);
    if (google) return "https://" + google[1] + url.search;
    const cache = /\.cdn\.ampproject\.org$/.test(url.hostname) && url.pathname.match(/^\/[a-z]+\/s\/(.+)$/);
    if (cache) return "https://" + cache[1] + url.search;
    return null;
  }

  addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button > 1) return;
    const link = event.target instanceof Element && event.target.closest("a[href]");
    if (!link) return;
    const target = unwrap(link.href);
    if (target && target !== link.href) link.href = target;
  }, true);
  addEventListener("auxclick", (event) => {
    const link = event.target instanceof Element && event.target.closest("a[href]");
    const target = link && unwrap(link.href);
    if (target && target !== link.href) link.href = target;
  }, true);

  const here = unwrap(location.href);
  if (here && here !== location.href) {
    location.replace(here);
    return;
  }

  document.addEventListener("DOMContentLoaded", () => {
    const root = document.documentElement;
    if (!root || !(root.hasAttribute("amp") || root.hasAttribute("⚡"))) return;
    const canonical = document.querySelector('link[rel="canonical"]')?.href;
    if (!canonical || canonical === location.href || !/^https:\/\//.test(canonical)) return;
    const key = "cubit-deamp:" + location.href;
    try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, "1"); } catch {}
    location.replace(canonical);
  });

  const host = location.hostname;
  const privateHost = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|\[)/.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
    || /\.(local|lan|home\.arpa|internal|ts\.net|test|localhost)$/.test(host)
    || !host.includes(".");
  if (location.protocol !== "http:" || privateHost) return;
  let allowed = false;
  try { allowed = localStorage.getItem("cubit-http-ok") === "1"; } catch {}
  if (allowed) return;
  window.stop();
  {
    const page = `<head><meta charset="utf-8"><title>Not secure</title><style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#1c1c1e;color:#f2f2f7;font:15px/1.45 -apple-system,system-ui,sans-serif}
@media (prefers-color-scheme:light){body{background:#f2f2f7;color:#1c1c1e}}
main{max-width:460px;padding:24px;text-align:center}h1{font-size:22px;margin:14px 0 8px}p{opacity:.7;margin:0 0 22px}
.mark{font-size:40px}.row{display:flex;gap:10px;justify-content:center}
button{font:inherit;border:0;border-radius:10px;padding:9px 18px;cursor:pointer}#back{background:#0a84ff;color:#fff}#go{background:rgba(127,127,127,.2);color:inherit}</style></head><body><main><div class="mark">⚠️</div><h1>This site isn't secure</h1>
<p><b></b> has no HTTPS, so anyone on this network can read or change what you send and see. Don't type passwords or card numbers here.</p>
<div class="row"><button id="back">Go Back</button><button id="go">Continue to Site</button></div></main></body>`;
    const root = document.documentElement || document.appendChild(document.createElement("html"));
    root.innerHTML = page;
    document.querySelector("b").textContent = host;
    document.getElementById("back").onclick = () => (history.length > 1 ? history.back() : location.replace("about:blank"));
    document.getElementById("go").onclick = () => {
      try { localStorage.setItem("cubit-http-ok", "1"); } catch {}
      location.reload();
    };
  }
})();
