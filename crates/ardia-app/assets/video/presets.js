(() => {
  const RANGES = {
    sharpness: [0, 1, 0.05, 0.3],
    denoise: [0, 1, 0.05, 0],
    saturation: [0.5, 1.5, 0.05, 1],
    contrast: [0.8, 1.3, 0.02, 1],
    gamma: [0.6, 1.4, 0.02, 1],
    shadows: [-0.5, 0.5, 0.05, 0],
    highlights: [-0.5, 0.5, 0.05, 0],
    warmth: [-0.5, 0.5, 0.05, 0],
    dim: [0, 0.6, 0.05, 0],
  };
  const SLOTS = 5;
  const BUILT_IN = {
    Natural: { sharpness: 0.25 },
    Crisp: { sharpness: 0.6, saturation: 1.1, contrast: 1.04 },
    Film: { sharpness: 0.2, saturation: 0.95, contrast: 1.06, gamma: 1.03, shadows: -0.05, highlights: -0.1, warmth: 0.05 },
    "Low light": { sharpness: 0.2, denoise: 0.3, saturation: 1.05, gamma: 0.85, shadows: 0.25 },
    "Old video": { sharpness: 0.5, denoise: 0.45, saturation: 1.08, contrast: 1.04 },
    "Lecture slides": { sharpness: 0.7, denoise: 0.2, contrast: 1.12, gamma: 0.95 },
    Sports: { sharpness: 0.45, saturation: 1.12, contrast: 1.05 },
    "Washed out": { saturation: 1.15, contrast: 1.12, gamma: 1.08, shadows: -0.05, highlights: -0.1 },
    Night: { sharpness: 0.2, highlights: -0.15, warmth: 0.25, dim: 0.3 },
  };
  const AUTO = {
    "youtube.com": { sharpness: 0.4, saturation: 1.05, contrast: 1.02 },
    "twitch.tv": { sharpness: 0.55, saturation: 1.05, contrast: 1.02 },
    "xbox.com": { sharpness: 0.5, saturation: 1.1, contrast: 1.04 },
    "instagram.com": { sharpness: 0.45 },
    "tiktok.com": { sharpness: 0.45 },
  };

  const bare = (host) => String(host || "").trim().toLowerCase().replace(/^www\./, "");
  const matches = (list, host) => {
    const h = bare(host);
    return (list || []).some((entry) => {
      const site = bare(entry);
      return site && (h === site || h.endsWith(`.${site}`));
    });
  };
  const allowed = (global, host) =>
    !matches(global.never, host) && (!(global.only || []).length || matches(global.only, host));
  const clampValue = (key, value) => {
    const [min, max, , fallback] = RANGES[key];
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
  };
  const values = (given = {}) => {
    const out = {};
    for (const key of Object.keys(RANGES)) out[key] = clampValue(key, key in given ? given[key] : RANGES[key][3]);
    return out;
  };
  const autoFor = (host) => {
    const key = Object.keys(AUTO).find((site) => matches([site], host));
    return key ? AUTO[key] : null;
  };
  const presetValues = (global, name) => {
    if (!name) return null;
    if (name.startsWith("slot:")) {
      const slot = (global.slots || [])[Number(name.slice(5))];
      return slot && slot.values ? slot.values : null;
    }
    return BUILT_IN[name.replace(/^built-in:/, "")] || null;
  };
  const assigned = (global, host) => {
    const sites = global.sites || {};
    const key = Object.keys(sites).find((site) => matches([site], host));
    return key ? sites[key] : null;
  };
  const resolve = (global, host, local = {}) => {
    const base = { sharpness: global.sharpness, saturation: global.saturation, contrast: global.contrast };
    for (const key of Object.keys(base)) if (base[key] === undefined) delete base[key];
    const preset = assigned(global, host);
    const picked = presetValues(global, preset) || autoFor(host) || {};
    const auto = local.auto !== false;
    return {
      ...values({ ...base, ...picked, ...(auto ? {} : local) }),
      site: local.site !== false && allowed(global, host),
      auto,
      upscale: local.upscale ?? global.upscale ?? true,
      autoDim: local.autoDim === true,
      preset: preset || (autoFor(host) ? "auto" : "default"),
    };
  };
  const cleanGlobal = (given = {}) => {
    const list = (value) =>
      [...new Set((Array.isArray(value) ? value : []).map(bare).filter((s) => s && s.length <= 253))].slice(0, 500);
    const slots = Array.from({ length: SLOTS }, (_, i) => {
      const slot = (given.slots || [])[i];
      if (!slot || typeof slot !== "object") return null;
      return { name: String(slot.name || `Preset ${i + 1}`).slice(0, 40), values: values(slot.values) };
    });
    const sites = {};
    for (const [site, name] of Object.entries(given.sites || {}).slice(0, 500)) {
      const key = bare(site);
      if (key && typeof name === "string" && name.length <= 40) sites[key] = name;
    }
    return { slots, sites, never: list(given.never), only: list(given.only) };
  };

  const curve = (v, channel) => {
    const warm = [v.warmth * 0.08, v.warmth * 0.02, -v.warmth * 0.08][channel];
    const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    return Array.from({ length: 33 }, (_, i) => {
      let x = (i / 32 - 0.5) * v.contrast + 0.5;
      const luma = Math.min(1, Math.max(0, x));
      x += v.shadows * 0.5 * (1 - smooth(0, 0.5, luma)) + v.highlights * 0.5 * smooth(0.5, 1, luma) + warm;
      x = Math.pow(Math.min(1, Math.max(0, x)), 1 / v.gamma) * (1 - v.dim);
      return Number(x.toFixed(4));
    });
  };
  const dimFor = (luma) => Math.min(0.3, Math.max(0, (luma - 0.55) * 0.7));

  const logic = { curve, dimFor, RANGES, SLOTS, BUILT_IN, AUTO, bare, matches, allowed, values, resolve, presetValues, assigned, cleanGlobal };
  if (typeof module === "object" && module.exports) module.exports = logic;
  else window.__cubitVideoLogic = logic;
})();
