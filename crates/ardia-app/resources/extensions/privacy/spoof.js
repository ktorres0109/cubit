// Pages see the screen and the window as exactly the (letterboxed) page, the way Tor Browser reports them,
// plus generic CPU and memory. Real values never reach page scripts.
// shortcut: workers still read the real navigator.hardwareConcurrency, and CSS device-width media queries see the
// real screen; move this into the engine if that matters.
(() => {
  if (window.__cubitPrivacy) return;
  Object.defineProperty(window, "__cubitPrivacy", { value: true });
  const fakes = new WeakMap();
  const realToString = Function.prototype.toString;
  const toString = {
    toString() {
      return fakes.has(this) ? fakes.get(this) : realToString.call(this);
    },
  }.toString;
  fakes.set(toString, realToString.call(realToString));
  Object.defineProperty(Function.prototype, "toString", { value: toString, writable: true, configurable: true });

  const size = () => {
    try {
      return [top.innerWidth, top.innerHeight];
    } catch {
      return [innerWidth, innerHeight];
    }
  };
  const fake = (owner, name, read) => {
    const real = owner && Object.getOwnPropertyDescriptor(owner, name);
    if (!real || !real.get) return;
    const get = Object.getOwnPropertyDescriptor({ get [name]() { return read(); } }, name).get;
    fakes.set(get, `function get ${name}() { [native code] }`);
    Object.defineProperty(owner, name, { ...real, get });
  };

  const screenProto = window.Screen && Screen.prototype;
  fake(screenProto, "width", () => size()[0]);
  fake(screenProto, "availWidth", () => size()[0]);
  fake(screenProto, "height", () => size()[1]);
  fake(screenProto, "availHeight", () => size()[1]);
  fake(screenProto, "availLeft", () => 0);
  fake(screenProto, "availTop", () => 0);
  fake(screenProto, "colorDepth", () => 24);
  fake(screenProto, "pixelDepth", () => 24);
  fake(screenProto, "isExtended", () => false);

  fake(window, "outerWidth", () => innerWidth);
  fake(window, "outerHeight", () => innerHeight);
  for (const name of ["screenX", "screenY", "screenLeft", "screenTop"]) fake(window, name, () => 0);

  const nav = window.Navigator && Navigator.prototype;
  fake(nav, "hardwareConcurrency", () => 4);
  fake(nav, "deviceMemory", () => 8);
  fake(nav, "maxTouchPoints", () => 0);
  // Brave-style farbling: reads of canvas, WebGL and audio get a tiny change that is the same on one site all day
  // and different on every other site, so a fingerprint can't follow you between sites. Nothing visible changes.
  const seed = (() => {
    let host = location.hostname;
    try { host = top.location.hostname; } catch {}
    const parts = host.split(".");
    const site = parts.slice(-2).join(".");
    const day = new Date().toISOString().slice(0, 10);
    let h = 2166136261;
    for (const ch of site + "|" + day + "|cubit") { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
    return h >>> 0;
  })();
  const wrap = (owner, name, make) => {
    const real = owner && owner[name];
    if (typeof real !== "function") return;
    const replaced = { [name](...args) { return make(real, this, args); } }[name];
    fakes.set(replaced, `function ${name}() { [native code] }`);
    Object.defineProperty(owner, name, { value: replaced, writable: true, configurable: true, enumerable: false });
  };
  const farble = (data) => {
    if (!data || !data.length) return data;
    const step = 61 + (seed % 37);
    for (let i = (seed % step) * 4; i < data.length; i += step * 4) data[i + (i / 4 + seed) % 3] ^= 1;
    return data;
  };
  const MAX_PIXELS = 4000000;
  const ctx2d = window.CanvasRenderingContext2D && CanvasRenderingContext2D.prototype;
  const realGetImageData = ctx2d && ctx2d.getImageData;
  wrap(ctx2d, "getImageData", (real, self, args) => {
    const image = real.apply(self, args);
    if (image.width * image.height <= MAX_PIXELS) farble(image.data);
    return image;
  });
  const farbledCopy = (canvas) => {
    if (!canvas.width || !canvas.height || canvas.width * canvas.height > MAX_PIXELS) return null;
    const copy = document.createElement("canvas");
    copy.width = canvas.width;
    copy.height = canvas.height;
    const ctx = copy.getContext("2d");
    if (!ctx || !realGetImageData) return null;
    ctx.drawImage(canvas, 0, 0);
    const image = realGetImageData.call(ctx, 0, 0, copy.width, copy.height);
    farble(image.data);
    ctx.putImageData(image, 0, 0);
    return copy;
  };
  const canvasProto = window.HTMLCanvasElement && HTMLCanvasElement.prototype;
  wrap(canvasProto, "toDataURL", (real, self, args) => {
    let copy = null;
    try { copy = farbledCopy(self); } catch {}
    return real.apply(copy || self, args);
  });
  wrap(canvasProto, "toBlob", (real, self, args) => {
    let copy = null;
    try { copy = farbledCopy(self); } catch {}
    return real.apply(copy || self, args);
  });
  for (const gl of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    const proto = gl && gl.prototype;
    wrap(proto, "getParameter", (real, self, args) => {
      if (args[0] === 0x9245) return "Apple Inc.";
      if (args[0] === 0x9246) return "Apple GPU";
      return real.apply(self, args);
    });
    wrap(proto, "readPixels", (real, self, args) => {
      const out = real.apply(self, args);
      const pixels = args[6];
      if (pixels && pixels.length && pixels.length <= MAX_PIXELS * 4 && ArrayBuffer.isView(pixels)) farble(pixels);
      return out;
    });
  }
  const farbledBuffers = new WeakSet();
  const audioProto = window.AudioBuffer && AudioBuffer.prototype;
  wrap(audioProto, "getChannelData", (real, self, args) => {
    const data = real.apply(self, args);
    if (!farbledBuffers.has(data)) {
      farbledBuffers.add(data);
      const step = 97 + (seed % 53);
      for (let i = seed % step; i < data.length; i += step) data[i] += ((seed >>> (i % 24)) & 1 ? 1 : -1) * 1e-7;
    }
    return data;
  });
  const analyser = window.AnalyserNode && AnalyserNode.prototype;
  wrap(analyser, "getFloatFrequencyData", (real, self, args) => {
    const out = real.apply(self, args);
    const data = args[0];
    if (data && data.length) for (let i = seed % 7; i < data.length; i += 7) data[i] += (i + seed) % 2 ? 1e-4 : -1e-4;
    return out;
  });

  if (nav && !("globalPrivacyControl" in nav)) {
    const get = Object.getOwnPropertyDescriptor({ get globalPrivacyControl() { return true; } }, "globalPrivacyControl").get;
    fakes.set(get, "function get globalPrivacyControl() { [native code] }");
    Object.defineProperty(nav, "globalPrivacyControl", { get, enumerable: true, configurable: true });
  }
})();
