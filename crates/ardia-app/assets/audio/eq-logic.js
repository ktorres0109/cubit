(() => {
  const RANGES = {
    volume: [0, 2, 0.05, 1],
    bass: [-12, 12, 1, 0],
    mid: [-12, 12, 1, 0],
    treble: [-12, 12, 1, 0],
  };
  const PRESETS = {
    Flat: { volume: 1, bass: 0, mid: 0, treble: 0 },
    "Bass boost": { bass: 6, mid: 0, treble: 0 },
    "Bass + treble": { bass: 5, mid: -2, treble: 4 },
    Vocal: { bass: -2, mid: 4, treble: 2 },
    "Soft treble": { bass: 1, mid: 0, treble: -5 },
    "Late night": { volume: 0.7, bass: -3, mid: 2, treble: -3 },
  };
  const clamp = (key, value) => {
    const [min, max, , fallback] = RANGES[key];
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
  };
  const clean = (given) => {
    const source = given && typeof given === "object" ? given : {};
    const out = { on: source.on === true };
    for (const key of Object.keys(RANGES)) out[key] = clamp(key, key in source ? source[key] : RANGES[key][3]);
    return out;
  };
  const withPreset = (settings, name) => clean({ ...settings, ...PRESETS.Flat, ...(PRESETS[name] || {}), on: true });
  const effective = (settings) =>
    settings.on ? settings : { ...settings, volume: 1, bass: 0, mid: 0, treble: 0 };
  const sameOrigin = (src, origin) => {
    try {
      return new URL(src, origin).origin === origin;
    } catch {
      return false;
    }
  };
  const canFilter = (media, origin) =>
    Boolean(media.currentSrc) &&
    !media.mediaKeys &&
    (media.currentSrc.startsWith("blob:") || media.crossOrigin !== null || sameOrigin(media.currentSrc, origin));

  const logic = { RANGES, PRESETS, clean, withPreset, effective, canFilter };
  if (typeof module === "object" && module.exports) module.exports = logic;
  else window.__cubitSoundLogic = logic;
})();
