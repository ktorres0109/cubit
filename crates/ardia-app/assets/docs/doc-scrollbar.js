// Always-visible scrollbar for the document area, with a "Page x of N" bubble
// while scrolling, like a desktop word processor. (macOS overlay scrollbars
// hide themselves, so the native one is turned off in CSS.)
(() => {
  const asd = globalThis.__asd;

  asd.makeScrollbar = (scroller, pageInfo) => {
    const track = document.createElement("div");
    track.className = "asd-vscroll";
    const thumb = document.createElement("div");
    thumb.className = "asd-vthumb";
    const bubble = document.createElement("div");
    bubble.className = "asd-pagebubble";
    bubble.hidden = true;
    track.append(thumb);

    let hideTimer = null;
    let drag = null;

    function update() {
      const { scrollTop, scrollHeight, clientHeight } = scroller;
      const th = track.clientHeight;
      if (scrollHeight <= clientHeight + 1 || !th) {
        thumb.style.display = "none";
        return;
      }
      thumb.style.display = "block";
      const h = Math.max(32, (clientHeight / scrollHeight) * th);
      const top = (scrollTop / (scrollHeight - clientHeight)) * (th - h);
      thumb.style.height = `${h}px`;
      thumb.style.transform = `translateY(${top}px)`;
    }

    function showBubble() {
      const { page, pages } = pageInfo();
      bubble.textContent = `${page} of ${pages}`;
      const th = track.clientHeight;
      const tr = thumb.getBoundingClientRect();
      const r = track.getBoundingClientRect();
      bubble.style.top = `${Math.min(th - 28, Math.max(0, tr.top - r.top + tr.height / 2 - 14))}px`;
      bubble.hidden = false;
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => (bubble.hidden = true), 900);
    }

    scroller.addEventListener("scroll", () => {
      update();
      showBubble();
    }, { passive: true });
    new ResizeObserver(update).observe(scroller);

    // Called by content.js for overlay pointer events on the track.
    function handle(e) {
      if (e.type === "mousedown" && e.button === 0) {
        e.preventDefault();
        if (e.target === thumb) {
          drag = { y: e.clientY, top: scroller.scrollTop };
        } else {
          const tr = thumb.getBoundingClientRect();
          scroller.scrollTop += (e.clientY < tr.top ? -1 : 1) * scroller.clientHeight * 0.9;
        }
        return true;
      }
      return false;
    }
    window.addEventListener("mousemove", (e) => {
      if (!drag) return;
      const th = track.clientHeight;
      const h = thumb.offsetHeight;
      const ratio = (scroller.scrollHeight - scroller.clientHeight) / Math.max(1, th - h);
      scroller.scrollTop = drag.top + (e.clientY - drag.y) * ratio;
    });
    window.addEventListener("mouseup", () => (drag = null));

    return { track, bubble, update, handle };
  };
})();
