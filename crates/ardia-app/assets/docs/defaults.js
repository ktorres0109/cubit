// Shared settings defaults. Loaded by content scripts and the popup.
(() => {
  const g = globalThis;
  g.__asd = g.__asd || {};
  g.__asd.DEFAULTS = Object.freeze({
    enabled: true,
    sites: { chatgpt: true, claude: true, gemini: true },
    panicSwitchTab: false,
    prompts: "bold", // "bold" | "plain" | "hidden"
    titleFromChat: true,
    titleOverrides: {}, // per-chat names: "host/path" -> name
    docTitle: "Untitled document",
    docFont: "arial",
    docSize: null, // point size; null = the font's default
    lineSpacing: 1.15,
    zoom: {}, // per site id -> percent; 100 = a real-size page
    compensateZoom: true, // cancel the browser's per-site zoom (e.g. a site left at 110%)
    editMode: "editing", // "editing" | "viewing"
    compact: false, // menus hidden (toolbar ^ button)
    showRuler: true,
    theme: "auto", // "auto" (dark when Dark Reader is on) | "light" | "dark"
    starred: {}, // "host/path" -> true
    avatar: null, // { w, h, data } raw RGBA, base64 (drawn on a canvas, never loaded as an image URL)
  });
  g.__asd.api = g.browser ?? g.chrome;

  g.__asd.loadSettings = async () => {
    const D = g.__asd.DEFAULTS;
    const got = await g.__asd.api.storage.local.get(Object.keys(D));
    return {
      ...D,
      ...got,
      sites: { ...D.sites, ...(got.sites || {}) },
    };
  };
})();
