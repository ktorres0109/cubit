(() => {
  if (!/(^|\.)xbox\.com$/.test(location.hostname) || window.__cubitAwake) return;
  window.__cubitAwake = true;
  // Xbox pauses the stream when it hears it lost focus, so it never hears that.
  const swallow = (event) => {
    if (event.target === window || event.target === document || !document.hasFocus()) {
      event.stopImmediatePropagation();
    }
  };
  for (const type of ["blur", "focusout", "visibilitychange", "webkitvisibilitychange"]) {
    window.addEventListener(type, swallow, true);
  }
})();
