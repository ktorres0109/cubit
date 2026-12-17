(() => {
  if (window !== top || window.__cubitHud) return;
  window.__cubitHud = true;
  const root = document.documentElement;
  let box = null;
  let video = null;
  let presented = 0;
  let screenFrames = 0;
  let last = null;
  let pings = [];
  let expiry = 0;

  const stop = () => {
    clearTimeout(expiry);
    box?.remove();
    box = video = last = null;
    pings = [];
  };

  const watch = (target) => {
    video = target;
    presented = 0;
    last = null;
    const frame = (_, metadata) => {
      if (video !== target) return;
      presented = metadata.presentedFrames;
      target.requestVideoFrameCallback(frame);
    };
    target?.requestVideoFrameCallback?.(frame);
  };

  const tick = () => {
    if (!box) return;
    screenFrames += 1;
    requestAnimationFrame(tick);
  };

  const render = (net) => {
    if (!box) {
      box = document.createElement("div");
      box.dataset.cubitHud = "";
      box.style.cssText = "position:fixed;left:8px;top:32px;z-index:2147483646;pointer-events:none;white-space:pre;font:11px/1.5 ui-monospace,monospace;color:#fff;background:rgba(0,0,0,.65);padding:5px 8px;border-radius:6px;";
      requestAnimationFrame(tick);
    }
    const parent = document.fullscreenElement || document.webkitFullscreenElement || root;
    if (box.parentNode !== parent) parent.append(box);

    const area = (v) => (v.paused ? 0 : v.clientWidth * v.clientHeight);
    const biggest = [...document.querySelectorAll("video")].sort((a, b) => area(b) - area(a))[0];
    const playing = biggest && area(biggest) ? biggest : null;
    if (playing !== video) watch(playing);

    const now = { at: performance.now(), screen: screenFrames, presented, dropped: video?.getVideoPlaybackQuality?.().droppedVideoFrames ?? 0 };
    const rate = (key) => (last ? Math.max(0, Math.round(((now[key] - last[key]) * 1000) / (now.at - last.at))) : "-");
    const lines = [];
    if (video) {
      lines.push(`Video  ${last?.presented ? rate("presented") : "-"} fps  ${video.videoWidth}x${video.videoHeight}`);
      lines.push(`Drops  ${last ? Math.max(0, now.dropped - last.dropped) : "-"}`);
    }
    const report = document.querySelector("canvas[data-cubit-video]")?.dataset.report;
    if (report) lines.push(`Enhance ${JSON.parse(report).fps} fps`);
    lines.push(`Screen ${rate("screen")} fps`);
    last = now;

    pings = [...pings, net.ping].slice(-30);
    const answered = pings.filter((p) => p !== null);
    const jitter = answered.slice(1).reduce((sum, p, i) => sum + Math.abs(p - answered[i]), 0) / Math.max(1, answered.length - 1);
    lines.push(`Down   ${net.down.toFixed(1)} Mbps`);
    lines.push(`Up     ${net.up.toFixed(1)} Mbps`);
    lines.push(`Ping   ${net.ping === null ? "lost" : `${Math.round(net.ping)} ms`}`);
    lines.push(`Jitter ${Math.round(jitter)} ms  loss ${Math.round((100 * (pings.length - answered.length)) / pings.length)}%`);
    box.textContent = lines.join("\n");
  };

  new MutationObserver(() => {
    const raw = root.dataset.cubitNet;
    if (!raw) return stop();
    let net;
    try {
      net = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof net?.down !== "number" || typeof net?.up !== "number") return;
    render(net);
    // the app stops writing when the tab is left, so a silent HUD removes itself
    clearTimeout(expiry);
    expiry = setTimeout(stop, 4000);
  }).observe(root, { attributes: true, attributeFilter: ["data-cubit-net"] });
})();
