(() => {
  if (window !== top) return;
  const KEY = "cubit-docs";
  const changed = [];
  const heard = [];
  const read = () => {
    try {
      return JSON.parse(localStorage.getItem(KEY)) || {};
    } catch {
      return {};
    }
  };
  const write = (all) => {
    try {
      localStorage.setItem(KEY, JSON.stringify(all));
    } catch {}
  };
  if (!("enabled" in read())) write({ ...read(), enabled: false });
  const local = {
    get: async (keys) => {
      const all = read();
      const wanted = keys == null ? Object.keys(all) : [].concat(keys);
      return Object.fromEntries(wanted.filter((k) => k in all).map((k) => [k, all[k]]));
    },
    set: async (values) => {
      const all = read();
      const changes = {};
      for (const [k, v] of Object.entries(values)) {
        changes[k] = { oldValue: all[k], newValue: v };
        all[k] = v;
      }
      write(all);
      for (const listen of changed) {
        try {
          listen(changes, "local");
        } catch {}
      }
    },
  };
  globalThis.browser = {
    runtime: {
      id: "cubit-docs",
      getManifest: () => ({ version: "cubit" }),
      onMessage: { addListener: (listen) => heard.push(listen) },
      sendMessage: async (message) => {
        if (message?.type === "asd:shortcuts") return [{ name: "panic", shortcut: "Alt+Shift+X" }];
        if (message?.type === "asd:key" && message.command === "panic") {
          tell("asd:panic");
          return { ok: true };
        }
        return undefined;
      },
    },
    storage: { local, session: local, onChanged: { addListener: (listen) => changed.push(listen) } },
  };
  const tell = (type) => {
    for (const listen of heard) {
      try {
        listen({ type }, {}, () => {});
      } catch {}
    }
  };
  document.addEventListener("cubit-docs-toggle", () => local.set({ enabled: read().enabled === false }));
  document.addEventListener("cubit-docs-panic", () => tell("asd:panic"));
  const style = document.createElement("style");
  style.dataset.cubitDocs = "";
  style.textContent = window.__cubitDocsCss || "";
  (document.head || document.documentElement).append(style);
})();
