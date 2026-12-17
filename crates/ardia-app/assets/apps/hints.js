const meta = (name) => document.querySelector(`meta[name="${name}"],meta[property="${name}"]`)?.content?.trim() || "";
const biggest = (sizes) => Math.max(0, ...String(sizes || "").split(/\s+/).map((size) => parseInt(size, 10) || 0));
const icons = [...document.querySelectorAll('link[rel~="apple-touch-icon"],link[rel="apple-touch-icon-precomposed"]')]
  .map((link) => ({ url: link.href, size: biggest(link.sizes?.value) || 180 }));
const plain = [...document.querySelectorAll('link[rel~="icon"]')]
  .map((link) => ({ url: link.href, size: biggest(link.sizes?.value) || 32 }));
post("result", JSON.stringify({
  name: meta("apple-mobile-web-app-title") || meta("application-name") || meta("og:site_name") || document.title.split(/ [-|–—·] /).pop(),
  manifest: document.querySelector('link[rel="manifest"]')?.href || "",
  icons,
  plain,
}));
