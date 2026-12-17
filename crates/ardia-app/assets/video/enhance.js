(() => {
  if (window.__cubitVideo || document.documentElement.dataset.cubitVideoReady) return;
  document.documentElement.dataset.cubitVideoReady = "1";
  const logic = window.__cubitVideoLogic;
  const defaults = Object.assign({ enabled: true, upscale: true }, window.__cubitVideoDefaults || {});
  const global = Object.assign({ rev: 0 }, defaults, logic.cleanGlobal(defaults));
  const KEY = "cubit-video-enhance";
  const OUTBOX = "cubit-video-global";
  const MIN_SIDE = 200;
  const MAX_PIXELS = 2560 * 1440;
  const host = location.hostname;
  const saved = () => {
    try {
      return JSON.parse(localStorage.getItem(KEY)) || {};
    } catch {
      return {};
    }
  };
  try {
    const waiting = JSON.parse(localStorage.getItem(OUTBOX));
    if (waiting && waiting.rev > (global.rev || 0)) Object.assign(global, logic.cleanGlobal(waiting), { rev: waiting.rev });
  } catch {}
  const settings = logic.resolve(global, host, saved());
  let comparing = false;
  const VALUE_KEYS = Object.keys(logic.RANGES);
  const remember = () => {
    try {
      const kept = { site: settings.site, auto: settings.auto, upscale: settings.upscale, autoDim: settings.autoDim };
      if (!settings.auto) for (const key of VALUE_KEYS) kept[key] = settings[key];
      localStorage.setItem(KEY, JSON.stringify(kept));
    } catch {}
  };
  const reload = () => Object.assign(settings, logic.resolve(global, host, saved()));
  const publish = () => {
    global.rev = Date.now();
    const shared = { rev: global.rev, ...logic.cleanGlobal(global) };
    Object.assign(global, shared);
    try {
      localStorage.setItem(OUTBOX, JSON.stringify(shared));
    } catch {}
    document.documentElement.dataset.cubitVideoGlobal = String(global.rev);
  };
  const on = () => defaults.enabled && settings.site && logic.allowed(global, host);

  const VERTEX = `#version 300 es
    out vec2 uv;
    uniform float flip;
    void main() {
      vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      uv = vec2(p.x, mix(p.y, 1.0 - p.y, flip));
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
    }`;
  const SCALE = `#version 300 es
    precision highp float;
    in vec2 uv;
    out vec4 color;
    uniform sampler2D image;
    uniform vec2 texel;
    void main() {
      vec2 at = uv / texel;
      vec2 mid = floor(at - 0.5) + 0.5;
      vec2 f = at - mid;
      vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
      vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
      vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
      vec2 w3 = f * f * (-0.5 + 0.5 * f);
      vec2 w12 = w1 + w2;
      vec2 p0 = (mid - 1.0) * texel;
      vec2 p3 = (mid + 2.0) * texel;
      vec2 p12 = (mid + w2 / w12) * texel;
      vec3 sum =
        texture(image, vec2(p12.x, p0.y)).rgb * w12.x * w0.y +
        texture(image, vec2(p0.x, p12.y)).rgb * w0.x * w12.y +
        texture(image, vec2(p12.x, p12.y)).rgb * w12.x * w12.y +
        texture(image, vec2(p3.x, p12.y)).rgb * w3.x * w12.y +
        texture(image, vec2(p12.x, p3.y)).rgb * w12.x * w3.y;
      float weight = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
      color = vec4(clamp(sum / weight, 0.0, 1.0), 1.0);
    }`;
  const SHARPEN = `#version 300 es
    precision highp float;
    in vec2 uv;
    out vec4 color;
    uniform sampler2D image;
    uniform vec2 texel;
    uniform float sharpness;
    uniform float saturation;
    uniform float contrast;
    uniform float lift;
    uniform float denoise;
    uniform float gamma;
    uniform float shadows;
    uniform float highlights;
    uniform float warmth;
    uniform float dim;
    vec3 at(float x, float y) { return texture(image, uv + vec2(x, y) * texel).rgb; }
    void main() {
      vec3 a = at(-1.0, -1.0), b = at(0.0, -1.0), c = at(1.0, -1.0);
      vec3 d = at(-1.0, 0.0), e = at(0.0, 0.0), f = at(1.0, 0.0);
      vec3 g = at(-1.0, 1.0), h = at(0.0, 1.0), i = at(1.0, 1.0);
      vec3 result = e;
      if (denoise > 0.0) {
        float spread = 2.0 * pow(mix(0.02, 0.11, denoise), 2.0);
        vec3 sum = e;
        float total = 1.0;
        vec3 near[8] = vec3[8](b, d, f, h, a, c, g, i);
        for (int k = 0; k < 8; k++) {
          vec3 gap = near[k] - e;
          float weight = exp(-dot(gap, gap) / spread) * (k < 4 ? 0.6 : 0.35);
          sum += near[k] * weight;
          total += weight;
        }
        result = mix(e, sum / total, denoise);
        e = result;
      }
      if (sharpness > 0.0) {
        vec3 low = min(min(min(d, e), min(f, b)), h);
        low += min(low, min(min(a, c), min(g, i)));
        vec3 high = max(max(max(d, e), max(f, b)), h);
        high += max(high, max(max(a, c), max(g, i)));
        vec3 amount = sqrt(clamp(min(low, 2.0 - high) / max(high, vec3(1e-4)), 0.0, 1.0));
        vec3 w = amount * (-1.0 / mix(8.0, 5.0, sharpness));
        vec3 cas = clamp(((b + d + f + h) * w + e) / (1.0 + 4.0 * w), 0.0, 1.0);
        vec3 lumaWeights = vec3(0.2126, 0.7152, 0.0722);
        float lb = dot(b, lumaWeights), ld = dot(d, lumaWeights), le = dot(e, lumaWeights), lf = dot(f, lumaWeights), lh = dot(h, lumaWeights);
        float spread = max(max(max(lb, ld), max(lf, lh)), le) - min(min(min(lb, ld), min(lf, lh)), le);
        float edge = smoothstep(0.04, 0.14, spread);
        result = mix(e, cas, min(1.0, sharpness * 2.0) * edge);
      }
      float grey = dot(result, vec3(0.2126, 0.7152, 0.0722));
      result = mix(vec3(grey), result, saturation);
      result = (result - 0.5) * contrast + 0.5;
      float luma = dot(clamp(result, 0.0, 1.0), vec3(0.2126, 0.7152, 0.0722));
      result += shadows * 0.5 * (1.0 - smoothstep(0.0, 0.5, luma));
      result += highlights * 0.5 * smoothstep(0.5, 1.0, luma);
      result += vec3(warmth * 0.08, warmth * 0.02, -warmth * 0.08);
      result = pow(clamp(result, 0.0, 1.0), vec3(lift / gamma)) * (1.0 - dim);
      color = vec4(result, 1.0);
    }`;

  const program = (gl, fragment) => {
    const made = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(made, shader);
    }
    gl.linkProgram(made);
    if (!gl.getProgramParameter(made, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(made) || "link");
    return made;
  };
  const texture = (gl) => {
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    return made;
  };

  const places = new Map();
  const uniform = (gl, made, name) => {
    let known = places.get(made);
    if (!known) places.set(made, (known = {}));
    return name in known ? known[name] : (known[name] = gl.getUniformLocation(made, name));
  };
  const attached = new Map();
  const refused = new WeakMap();

  const contentBox = (video) => {
    const box = video.getBoundingClientRect();
    const style = getComputedStyle(video);
    let { left, top, width, height } = box;
    if (style.objectFit !== "fill" && video.videoWidth && video.videoHeight) {
      const scale = (style.objectFit === "cover" ? Math.max : Math.min)(width / video.videoWidth, height / video.videoHeight);
      const w = video.videoWidth * scale;
      const h = video.videoHeight * scale;
      left += (width - w) / 2;
      top += (height - h) / 2;
      width = w;
      height = h;
    }
    const hidden = style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0;
    return { left, top, width, height, hidden, box, transform: style.transform };
  };

  const detach = (video, reason) => {
    const state = attached.get(video);
    if (reason) refused.set(video, { reason, source: video.currentSrc });
    if (!state) return;
    attached.delete(video);
    places.delete(state.scale);
    places.delete(state.sharpen);
    state.alive = false;
    state.canvas.remove();
    state.gl.getExtension("WEBGL_lose_context")?.loseContext();
  };

  const place = (video, state) => {
    const at = contentBox(video);
    if (video.nextSibling !== state.canvas) video.after(state.canvas);
    const style = state.canvas.style;
    const hide = at.hidden || at.width < 2;
    style.display = hide ? "none" : "block";
    style.visibility = comparing ? "hidden" : "";
    style.left = `${at.left}px`;
    style.top = `${at.top}px`;
    style.width = `${at.width}px`;
    style.height = `${at.height}px`;
    style.transform = at.transform === "none" ? "" : at.transform;
    const frame = state.canvas.getBoundingClientRect();
    if (!hide && !style.transform && (Math.abs(frame.left - at.left) > 1 || Math.abs(frame.top - at.top) > 1)) {
      style.left = `${at.left * 2 - frame.left}px`;
      style.top = `${at.top * 2 - frame.top}px`;
    }
    const cover = at.box;
    style.clipPath = at.width > cover.width + 1 || at.height > cover.height + 1
      ? `inset(${Math.max(0, cover.top - at.top)}px ${Math.max(0, at.left + at.width - cover.right)}px ${Math.max(0, at.top + at.height - cover.bottom)}px ${Math.max(0, cover.left - at.left)}px)`
      : "";
    const shrink = Math.min(1, Math.sqrt(MAX_PIXELS / Math.max(1, at.width * at.height * devicePixelRatio ** 2)));
    state.width = Math.max(1, Math.round(at.width * devicePixelRatio * shrink));
    state.height = Math.max(1, Math.round(at.height * devicePixelRatio * shrink));
  };

  const draw = (video, state) => {
    const { gl, canvas } = state;
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height || video.readyState < 2) return;
    if (canvas.width !== state.width || canvas.height !== state.height) {
      canvas.width = state.width;
      canvas.height = state.height;
    }
    const started = performance.now();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, state.source);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    const upscale = settings.upscale && state.width > width * 1.15;
    let input = state.source;
    let size = [width, height];
    if (upscale) {
      gl.bindTexture(gl.TEXTURE_2D, state.middle);
      if (state.middleSize !== `${state.width}x${state.height}`) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, state.width, state.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        state.middleSize = `${state.width}x${state.height}`;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, state.target);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, state.middle, 0);
      gl.viewport(0, 0, state.width, state.height);
      gl.useProgram(state.scale);
      gl.bindTexture(gl.TEXTURE_2D, state.source);
      gl.uniform1f(uniform(gl, state.scale, "flip"), 0);
      gl.uniform2f(uniform(gl, state.scale, "texel"), 1 / width, 1 / height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      input = state.middle;
      size = [state.width, state.height];
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(state.sharpen);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1f(uniform(gl, state.sharpen, "flip"), 1);
    gl.uniform2f(uniform(gl, state.sharpen, "texel"), 1 / size[0], 1 / size[1]);
    const boost = settings.auto && height <= 480 ? 0.15 : 0;
    gl.uniform1f(uniform(gl, state.sharpen, "sharpness"), Math.min(1, settings.sharpness * (1 - settings.denoise * 0.5) + boost));
    gl.uniform1f(uniform(gl, state.sharpen, "saturation"), settings.saturation);
    gl.uniform1f(uniform(gl, state.sharpen, "contrast"), settings.contrast);
    gl.uniform1f(uniform(gl, state.sharpen, "lift"), 1);
    for (const name of ["denoise", "gamma", "shadows", "highlights", "warmth"])
      gl.uniform1f(uniform(gl, state.sharpen, name), settings[name]);
    const dimmed = Math.min(0.6, settings.dim + (settings.autoDim ? state.autoDim || 0 : 0));
    gl.uniform1f(uniform(gl, state.sharpen, "dim"), dimmed);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    state.frames += 1;
    if (settings.autoDim && state.frames % 10 === 0) {
      const pixel = new Uint8Array(4);
      let light = 0;
      for (const x of [0.2, 0.5, 0.8]) for (const y of [0.2, 0.5, 0.8]) {
        gl.readPixels(Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        light += (0.2126 * pixel[0] + 0.7152 * pixel[1] + 0.0722 * pixel[2]) / 255;
      }
      const target = logic.dimFor(light / 9 / Math.max(0.4, 1 - dimmed));
      state.autoDim = (state.autoDim || 0) + (target - (state.autoDim || 0)) * 0.35;
    }
    state.spent += performance.now() - started;
    if (state.frames === 3 || state.frames === 30) {
      const pixel = new Uint8Array(4);
      let seen = 0;
      for (const [x, y] of [[0.5, 0.5], [0.25, 0.25], [0.75, 0.75], [0.25, 0.75], [0.75, 0.25]]) {
        gl.readPixels(Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        seen += pixel[0] + pixel[1] + pixel[2];
      }
      state.blank = seen === 0 ? state.blank + 1 : 0;
      if (state.blank === 2) return detach(video, "blank");
    }
    const now = performance.now();
    if (now - state.since >= 1000) {
      const incoming = Math.round((state.presented - state.seen) * 1000 / (now - state.since));
      state.seen = state.presented;
      state.report = {
        incoming: incoming > 0 ? incoming : null,
        fps: Math.round((state.frames - state.counted) * 1000 / (now - state.since)),
        ms: Number((state.spent / Math.max(1, state.frames - state.counted)).toFixed(2)),
        source: `${width}x${height}`,
        output: `${canvas.width}x${canvas.height}`,
        upscaled: upscale,
      };
      state.since = now;
      state.counted = state.frames;
      state.spent = 0;
      canvas.dataset.report = JSON.stringify(state.report);
    }
  };

  const attach = (video) => {
    if (attached.has(video)) return;
    const before = refused.get(video);
    if (before && before.source === video.currentSrc) return;
    refused.delete(video);
    const box = video.getBoundingClientRect();
    if (box.width < MIN_SIDE || box.height < MIN_SIDE / 2 || video.readyState < 2) return;
    if (video.mediaKeys) return void refused.set(video, { reason: "protected", source: video.currentSrc });
    const canvas = document.createElement("canvas");
    canvas.dataset.cubitVideo = "on";
    canvas.setAttribute("aria-hidden", "true");
    canvas.style.cssText = "position:fixed;margin:0;padding:0;border:0;pointer-events:none;max-width:none;max-height:none;";
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, desynchronized: false, powerPreference: "high-performance" });
    if (!gl) return void refused.set(video, { reason: "no-webgl2", source: video.currentSrc });
    let state;
    try {
      state = { alive: true, canvas, gl, scale: program(gl, SCALE), sharpen: program(gl, SHARPEN), source: texture(gl), middle: texture(gl), target: gl.createFramebuffer(), middleSize: "", frames: 0, counted: 0, presented: 0, seen: 0, spent: 0, blank: 0, since: performance.now(), width: 1, height: 1 };
    } catch {
      return void refused.set(video, { reason: "shader", source: video.currentSrc });
    }
    attached.set(video, state);
    canvas.addEventListener("webglcontextlost", () => detach(video));
    place(video, state);
    const frame = (_, metadata) => {
      if (!state.alive) return;
      state.presented = metadata?.presentedFrames ?? 0;
      if (video.mediaKeys) return detach(video, "protected");
      try {
        draw(video, state);
      } catch (error) {
        return detach(video, error && error.name === "SecurityError" ? "cross-origin" : "draw");
      }
      next();
    };
    const next = () => {
      if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(frame);
      else requestAnimationFrame(frame);
    };
    video.addEventListener("encrypted", () => detach(video, "protected"), { once: true });
    try {
      draw(video, state);
    } catch (error) {
      return detach(video, error && error.name === "SecurityError" ? "cross-origin" : "draw");
    }
    next();
  };

  const FX = "cubit-video-fx";
  const filtered = new Map();
  let fxLook = "";
  const fxFilter = () => {
    let svg = document.getElementById(FX + "-svg");
    if (!svg) {
      const NS = "http://www.w3.org/2000/svg";
      svg = document.createElementNS(NS, "svg");
      svg.id = FX + "-svg";
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("style", "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none");
      svg.innerHTML = `<filter id="${FX}" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%">
        <feGaussianBlur in="SourceGraphic" stdDeviation="0.9" edgeMode="duplicate" result="blur"/>
        <feComposite in="SourceGraphic" in2="blur" operator="arithmetic" k1="0" k2="1" k3="0" k4="0" result="sharp"/>
        <feColorMatrix in="sharp" type="saturate" values="1" result="color"/>
        <feComponentTransfer in="color"><feFuncR type="table"/><feFuncG type="table"/><feFuncB type="table"/></feComponentTransfer>
      </filter>`;
      (document.body || document.documentElement).appendChild(svg);
    }
    const look = JSON.stringify(settings);
    if (look !== fxLook) {
      fxLook = look;
      const amount = settings.sharpness * 1.6;
      const composite = svg.querySelector("feComposite");
      composite.setAttribute("k2", String(1 + amount));
      composite.setAttribute("k3", String(-amount));
      svg.querySelector("feColorMatrix").setAttribute("values", String(settings.saturation));
      ["feFuncR", "feFuncG", "feFuncB"].forEach((tag, channel) =>
        svg.querySelector(tag).setAttribute("tableValues", logic.curve(settings, channel).join(" ")));
    }
  };
  const unfilter = (video) => {
    if (!filtered.has(video)) return;
    video.style.filter = filtered.get(video);
    filtered.delete(video);
  };
  const fxFallback = (video) => {
    const box = video.getBoundingClientRect();
    if (box.width < MIN_SIDE || box.height < MIN_SIDE / 2) return unfilter(video);
    fxFilter();
    if (!filtered.has(video)) filtered.set(video, video.style.filter);
    video.style.filter = comparing ? filtered.get(video) : `url(#${FX})`;
  };

  let timer = 0;
  const sweep = () => {
    timer = 0;
    for (const [video, state] of attached) {
      if (!on() || !video.isConnected) {
        detach(video);
        continue;
      }
      place(video, state);
      const look = `${state.width}x${state.height} ${JSON.stringify(settings)}`;
      if (video.paused && look !== state.look) {
        try {
          draw(video, state);
        } catch {
          detach(video, "draw");
        }
      }
      state.look = look;
    }
    if (on()) for (const video of document.querySelectorAll("video")) attach(video);
    for (const video of document.querySelectorAll("video")) {
      const refusal = refused.get(video);
      if (on() && !attached.has(video) && refusal && refusal.source === video.currentSrc) fxFallback(video);
      else unfilter(video);
    }
    for (const video of filtered.keys()) if (!video.isConnected) filtered.delete(video);
  };
  const soon = () => {
    if (!timer) timer = setTimeout(sweep, 60);
  };
  new MutationObserver(soon).observe(document.documentElement, { childList: true, subtree: true });
  for (const name of ["resize", "scroll", "fullscreenchange", "webkitfullscreenchange", "loadeddata", "playing", "emptied"])
    addEventListener(name, soon, true);
  setInterval(sweep, 500);

  const PANEL_STYLE = `
:host { all: initial; }
.p { --bg: rgba(38,38,38,.97); --group: rgba(255,255,255,.045); --line: rgba(255,255,255,.07); --div: rgba(255,255,255,.09);
  --text: #fff; --text2: rgba(255,255,255,.55); --text3: rgba(255,255,255,.35); --control: rgba(255,255,255,.1); --hover: rgba(255,255,255,.14);
  --off: rgba(255,255,255,.14); --accent: #0a84ff; --warn: #ff9f0a;
  width: 300px; max-height: calc(100vh - 24px); overflow: auto; box-sizing: border-box; padding: 12px; display: flex; flex-direction: column; gap: 10px;
  background: var(--bg); color: var(--text); border-radius: 12px; box-shadow: 0 0 0 .5px rgba(255,255,255,.12), 0 12px 40px rgba(0,0,0,.45);
  font: 13px/1.35 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif; -webkit-font-smoothing: antialiased; user-select: none; }
@media (prefers-color-scheme: light) { .p { --bg: rgba(245,245,245,.98); --group: rgba(0,0,0,.028); --line: rgba(0,0,0,.07); --div: rgba(0,0,0,.09);
  --text: #000; --text2: rgba(0,0,0,.55); --text3: rgba(0,0,0,.35); --control: #fff; --hover: #f7f7f7; --off: rgba(0,0,0,.1); --accent: #007aff; --warn: #ff9500;
  box-shadow: 0 0 0 .5px rgba(0,0,0,.14), 0 12px 40px rgba(0,0,0,.2); } }
* { box-sizing: border-box; margin: 0; }
button, input, select, textarea { font: inherit; color: inherit; }
.head { display: flex; align-items: center; gap: 10px; }
.head .t { flex: 1; min-width: 0; }
.head b { display: block; font-weight: 600; }
.head small, .stats, .note { display: block; color: var(--text2); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.note { white-space: normal; }
.warn { color: var(--warn); }
.label { color: var(--text2); font-size: 11px; font-weight: 600; padding: 0 2px; display: flex; justify-content: space-between; align-items: center; }
.group { background: var(--group); border-radius: 10px; box-shadow: inset 0 0 0 .5px var(--line); overflow: hidden; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 34px; padding: 5px 10px; }
.row + .row, .row + details, details + .row, details + details { border-top: .5px solid var(--div); }
.sw { position: relative; width: 26px; height: 15px; flex: none; }
.sw.big { width: 38px; height: 22px; }
.sw input { position: absolute; inset: 0; opacity: 0; margin: 0; z-index: 1; cursor: default; }
.sw i { position: absolute; inset: 0; background: var(--off); border-radius: 99px; transition: background .15s; }
.sw i::after { content: ""; position: absolute; top: 1.5px; left: 1.5px; width: 12px; height: 12px; border-radius: 50%; background: #fff; transition: transform .15s; box-shadow: 0 .5px 1.5px rgba(0,0,0,.35); }
.sw.big i::after { width: 19px; height: 19px; }
.sw input:checked + i { background: var(--accent); }
.sw input:checked + i::after { transform: translateX(11px); }
.sw.big input:checked + i::after { transform: translateX(16px); }
.sw input:focus-visible + i { outline: 2px solid var(--accent); outline-offset: 2px; }
.btn { all: unset; padding: 4px 9px; border-radius: 6px; background: var(--control); box-shadow: inset 0 0 0 .5px var(--line); font-size: 12px; text-align: center; white-space: nowrap; }
.btn:hover { background: var(--hover); }
.btn:focus-visible, .slot:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.btn.accent { background: var(--accent); color: #fff; box-shadow: none; }
.btns { display: flex; gap: 6px; flex-wrap: wrap; }
.btns .btn { flex: 1; }
.slots { display: flex; gap: 4px; padding: 2px; border-radius: 8px; background: var(--group); box-shadow: inset 0 0 0 .5px var(--line); }
.slot { all: unset; flex: 1; text-align: center; padding: 4px 0; border-radius: 6px; font-size: 12px; font-variant-numeric: tabular-nums; }
.slot.empty { color: var(--text3); }
.slot:hover:not([aria-pressed="true"]) { background: var(--control); }
.slot[aria-pressed="true"] { background: var(--accent); color: #fff; }
select, input[type=text], textarea { width: 100%; border: 0; border-radius: 6px; padding: 4px 8px; background: var(--control); box-shadow: inset 0 0 0 .5px var(--line); outline: none; }
select:focus-visible, input[type=text]:focus, textarea:focus { box-shadow: inset 0 0 0 1.5px var(--accent); }
textarea { height: 70px; resize: vertical; font: 11px ui-monospace, monospace; }
.slider { display: grid; grid-template-columns: 78px 1fr 34px 16px; align-items: center; gap: 6px; padding: 4px 10px; }
.slider + .slider { border-top: .5px solid var(--div); }
.slider output { text-align: right; color: var(--text2); font-size: 11px; font-variant-numeric: tabular-nums; }
.slider .undo { all: unset; color: var(--text3); font-size: 12px; text-align: center; visibility: hidden; }
.slider .undo.shown { visibility: visible; }
.slider .undo:hover { color: var(--text); }
input[type=range] { width: 100%; accent-color: var(--accent); margin: 0; height: 16px; }
details > summary { list-style: none; display: flex; align-items: center; justify-content: space-between; min-height: 32px; padding: 5px 10px; }
details > summary::-webkit-details-marker { display: none; }
details > summary::after { content: "›"; color: var(--text3); transition: transform .15s; }
details[open] > summary::after { transform: rotate(90deg); }
.inner { padding: 2px 10px 10px; display: flex; flex-direction: column; gap: 6px; }
.site { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 12px; }
.site button { all: unset; color: var(--text3); padding: 0 4px; }
.site button:hover { color: var(--text); }
.add { display: flex; gap: 6px; }
.count { color: var(--text3); font-variant-numeric: tabular-nums; }
`;
  const LABELS = {
    sharpness: "Sharpness", denoise: "Denoise", saturation: "Saturation", contrast: "Contrast", gamma: "Midtones",
    shadows: "Shadows", highlights: "Highlights", warmth: "Warmth", dim: "Dim",
  };
  const show = (key, value) => (["shadows", "highlights", "warmth"].includes(key) ? (value > 0 ? "+" : "") + value.toFixed(2) : value.toFixed(2));
  const make = (tag, props = {}, ...children) => {
    const made = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
      if (name === "class") made.className = value;
      else if (name.startsWith("on")) made.addEventListener(name.slice(2), value);
      else if (name in made && typeof value !== "string") made[name] = value;
      else made.setAttribute(name, value);
    }
    made.append(...children.filter((child) => child !== null && child !== undefined));
    return made;
  };
  const toggle = (checked, change, big) => make("label", { class: big ? "sw big" : "sw" },
    make("input", { type: "checkbox", checked, onchange: (event) => change(event.target.checked) }), make("i"));

  let panel = null;
  let panelRoot = null;
  let chosen = 0;
  let statsTimer = 0;
  const closePanel = () => {
    clearInterval(statsTimer);
    comparing = false;
    panel?.remove();
    panel = null;
    sweep();
  };
  const changed = () => {
    remember();
    sweep();
    render();
  };
  const presetDefaults = () => logic.resolve(global, host, { site: settings.site, upscale: settings.upscale, autoDim: settings.autoDim });
  const statsText = () => {
    const report = [...attached.values()].find((state) => state.report)?.report;
    if (!on()) return "Off on this site";
    if (!report) {
      const reason = [...document.querySelectorAll("video")].map((video) => refused.get(video)?.reason).find(Boolean);
      if (filtered.size) return reason === "protected" ? "Protected video · basic filter (no upscale)" : "Basic filter (this video can't be read)";
      return "Waiting for a playing video";
    }
    return `${report.source} → ${report.output} · ${report.fps} fps · ${report.ms} ms/frame${report.upscaled ? " · upscaled" : ""}`;
  };
  const render = () => {
    if (!panel) return;
    const root = panelRoot;
    const scroll = root.querySelector(".p")?.scrollTop || 0;
    const open = new Set([...root.querySelectorAll("details[open]")].map((d) => d.dataset.k));
    root.replaceChildren(make("style", {}, PANEL_STYLE), build(open));
    root.querySelector(".p").scrollTop = scroll;
  };
  const siteList = (name, title, open) => {
    const list = global[name] || [];
    const entry = make("input", { type: "text", placeholder: "example.com" });
    const add = (site) => {
      const clean = logic.bare(site);
      if (!clean || list.includes(clean)) return;
      global[name] = [...list, clean];
      publish();
      changed();
    };
    return make("details", { "data-k": name, open: open.has(name) },
      make("summary", {}, make("span", {}, title, " ", make("span", { class: "count" }, String(list.length)))),
      make("div", { class: "inner" },
        ...list.map((site) => make("div", { class: "site" }, site, make("button", {
          "aria-label": `Remove ${site}`,
          onclick: () => {
            global[name] = list.filter((s) => s !== site);
            publish();
            changed();
          },
        }, "×"))),
        make("div", { class: "add" }, entry,
          make("button", { class: "btn", type: "button", onclick: () => add(entry.value || host) }, "Add"),
        ),
        make("button", { class: "btn", type: "button", onclick: () => add(host) }, `Add ${logic.bare(host)}`),
      ));
  };
  const build = (open) => {
    const base = presetDefaults();
    const slots = global.slots || [];
    const assignedName = logic.assigned(global, host) || "";
    const select = make("select", {
      "aria-label": "Preset for this site",
      onchange: (event) => {
        const site = logic.bare(host);
        global.sites = { ...(global.sites || {}) };
        if (event.target.value) global.sites[site] = event.target.value;
        else delete global.sites[site];
        publish();
        try {
          localStorage.setItem(KEY, JSON.stringify({ site: settings.site, auto: true, upscale: settings.upscale, autoDim: settings.autoDim }));
        } catch {}
        reload();
        changed();
      },
    },
      make("option", { value: "" }, logic.AUTO && Object.keys(logic.AUTO).some((s) => logic.matches([s], host)) ? "Auto (tuned for this site)" : "Default"),
      make("optgroup", { label: "Built-in" }, ...Object.keys(logic.BUILT_IN).map((name) => make("option", { value: name }, name))),
      make("optgroup", { label: "My presets" }, ...slots.map((slot, i) => (slot ? make("option", { value: `slot:${i}` }, `${i + 1}. ${slot.name}`) : null))),
    );
    select.value = assignedName;
    const name = make("input", { type: "text", placeholder: `Preset ${chosen + 1}`, value: slots[chosen]?.name || "", maxLength: 40 });
    const io = make("textarea", { placeholder: "Paste exported presets here", hidden: true });
    const compare = make("button", { class: "btn", type: "button", title: "Hold to see the original" }, "Hold to compare");
    const holding = (value) => () => {
      comparing = value;
      for (const [video, state] of attached) place(video, state);
      for (const video of filtered.keys()) fxFallback(video);
    };
    compare.addEventListener("pointerdown", holding(true));
    for (const ending of ["pointerup", "pointerleave", "pointercancel"]) compare.addEventListener(ending, holding(false));
    const stats = make("span", { class: "stats" }, statsText());
    clearInterval(statsTimer);
    statsTimer = setInterval(() => (stats.textContent = statsText()), 1000);
    return make("div", { class: "p", role: "dialog", "aria-label": "Video Enhance" },
      make("div", { class: "head" },
        make("div", { class: "t" }, make("b", {}, "Video Enhance"), make("small", {}, logic.bare(host))),
        toggle(settings.site, (value) => {
          settings.site = value;
          changed();
        }, true),
      ),
      stats,
      !logic.allowed(global, host) ? make("span", { class: "note warn" }, "Blocked by your site lists below.") : null,
      make("div", { class: "label" }, "Preset for this site"),
      select,
      make("div", { class: "label" }, "My presets", make("span", {}, slots[chosen] ? "" : "empty")),
      make("div", { class: "slots", role: "group", "aria-label": "Preset slots" },
        ...Array.from({ length: logic.SLOTS }, (_, i) => make("button", {
          class: slots[i] ? "slot" : "slot empty",
          type: "button",
          title: slots[i] ? `${slots[i].name}: click to load` : "Empty: pick it, then Save",
          "aria-pressed": String(i === chosen),
          onclick: () => {
            chosen = i;
            if (slots[i]) {
              Object.assign(settings, logic.values(slots[i].values), { auto: false });
              remember();
              sweep();
            }
            render();
          },
        }, String(i + 1))),
      ),
      make("div", { class: "add" }, name,
        make("button", { class: "btn accent", type: "button", onclick: () => {
          const next = [...(global.slots || Array(logic.SLOTS).fill(null))];
          next[chosen] = { name: name.value.trim() || `Preset ${chosen + 1}`, values: Object.fromEntries(VALUE_KEYS.map((key) => [key, settings[key]])) };
          global.slots = next;
          publish();
          render();
        } }, "Save"),
        make("button", { class: "btn", type: "button", title: "Empty this slot", onclick: () => {
          const next = [...(global.slots || [])];
          next[chosen] = null;
          global.slots = next;
          publish();
          reload();
          changed();
        } }, "Clear"),
      ),
      make("div", { class: "group" },
        ...VALUE_KEYS.map((key) => {
          const [min, max, step] = logic.RANGES[key];
          const output = make("output", {}, show(key, settings[key]));
          const moved = Math.abs(settings[key] - base[key]) > 1e-6;
          return make("label", { class: "slider" },
            make("span", {}, LABELS[key]),
            make("input", { type: "range", min: String(min), max: String(max), step: String(step), value: String(settings[key]), oninput: (event) => {
              settings[key] = Number(event.target.value);
              settings.auto = false;
              output.textContent = show(key, settings[key]);
              event.target.closest(".slider").querySelector(".undo").classList.add("shown");
              remember();
              sweep();
            } }),
            output,
            make("button", { class: moved ? "undo shown" : "undo", type: "button", title: "Reset to preset", "aria-label": `Reset ${LABELS[key]}`, onclick: (event) => {
              event.preventDefault();
              settings[key] = base[key];
              settings.auto = VALUE_KEYS.every((k) => Math.abs(settings[k] - base[k]) < 1e-6);
              changed();
            } }, "↺"),
          );
        }),
      ),
      make("div", { class: "group" },
        make("div", { class: "row" }, make("span", {}, "Upscale small videos"), toggle(settings.upscale, (value) => {
          settings.upscale = value;
          changed();
        })),
        make("div", { class: "row", title: "Gently dims very bright scenes, like a flashbang or a white slide. Not on protected video." }, make("span", {}, "Auto-Dim bright scenes"), toggle(settings.autoDim, (value) => {
          settings.autoDim = value;
          changed();
        })),
        siteList("never", "Don't run on these sites", open),
        siteList("only", "Only run on these sites", open),
      ),
      make("div", { class: "btns" },
        compare,
        make("button", { class: "btn", type: "button", onclick: () => {
          try {
            localStorage.setItem(KEY, JSON.stringify({ site: settings.site, auto: true, upscale: settings.upscale, autoDim: settings.autoDim }));
          } catch {}
          reload();
          changed();
        } }, "Reset all"),
      ),
      make("div", { class: "btns" },
        make("button", { class: "btn", type: "button", onclick: (event) => {
          const text = JSON.stringify({ cubitVideo: 1, ...logic.cleanGlobal(global) }, null, 1);
          navigator.clipboard?.writeText(text).then(() => (event.target.textContent = "Copied"), () => {
            io.hidden = false;
            io.value = text;
            io.select();
          });
        } }, "Export"),
        make("button", { class: "btn", type: "button", onclick: (event) => {
          if (io.hidden) {
            io.hidden = false;
            io.value = "";
            io.focus();
            event.target.textContent = "Apply import";
            return;
          }
          try {
            const given = JSON.parse(io.value);
            Object.assign(global, logic.cleanGlobal(given));
            publish();
            reload();
            changed();
          } catch {
            event.target.textContent = "Not valid JSON";
          }
        } }, "Import"),
        make("button", { class: "btn", type: "button", onclick: () => {
          const video = [...attached.keys()][0] || document.querySelector("video");
          const now = VALUE_KEYS.map((key) => `${key} ${settings[key]} (${logic.RANGES[key][0]} to ${logic.RANGES[key][1]})`).join(", ");
          const ask = `I watch video on ${location.origin + location.pathname} at ${video?.videoWidth || "?"}x${video?.videoHeight || "?"}. ` +
            `My browser's video filter is set to: ${now}. Suggest better values for this site and say why, briefly.`;
          window.open(`https://claude.ai/new?q=${encodeURIComponent(ask)}`, "_blank", "noopener");
        } }, "Ask Claude to improve"),
      ),
      io,
      make("span", { class: "note" }, "Each filter costs GPU time. Reset the ones you don't need."),
    );
  };
  const openPanel = () => {
    if (panel) return closePanel();
    panel = document.createElement("div");
    panel.dataset.cubitVideoPanel = "";
    panel.style.cssText = "position:fixed;top:12px;right:12px;z-index:2147483647;";
    panelRoot = panel.attachShadow({ mode: "closed" });
    render();
    for (const name of ["keydown", "keyup", "keypress"])
      panel.addEventListener(name, (event) => {
        if (event.key !== "Escape") event.stopPropagation();
      });
    (document.fullscreenElement || document.documentElement).append(panel);
  };
  document.addEventListener("cubit-video-panel", openPanel);
  addEventListener("pointerdown", (event) => {
    if (panel && !event.composedPath().includes(panel)) closePanel();
  }, true);
  addEventListener("keydown", (event) => {
    if (event.altKey && event.shiftKey && event.code === "KeyE") {
      event.preventDefault();
      event.stopImmediatePropagation();
      openPanel();
    } else if (event.altKey && event.shiftKey && event.code === "KeyD") {
      event.preventDefault();
      event.stopImmediatePropagation();
      settings.site = !settings.site;
      remember();
      sweep();
      render();
    } else if (panel && event.key === "Escape") {
      closePanel();
    }
  }, true);

  window.__cubitVideo = {
    settings,
    global,
    sweep,
    status: () => [...document.querySelectorAll("video")].map((video) => ({
      enhanced: attached.has(video),
      refused: refused.get(video)?.reason || null,
      report: attached.get(video)?.report || null,
    })),
  };
  sweep();
})();
