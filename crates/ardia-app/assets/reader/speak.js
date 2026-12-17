// mine: the Listen player. The app makes Kokoro audio and hands it here; this plays it and highlights each word.
(() => {
  const KEY = Symbol.for("cubit.listen");
  if (window[KEY]) return window[KEY];
  const SPEEDS = [0.8, 1, 1.25, 1.5, 1.75, 2];
  const BLOCKS = "h1,h2,h3,h4,h5,h6,p,li,blockquote,figcaption,td,dd,dt,pre";
  const SKIP = "nav,footer,aside,[aria-hidden=true],script,style,noscript,button,select,textarea,sup";
  const MARKS = "::highlight(cubit-line){background-color:rgba(110,168,255,.26)}::highlight(cubit-word){background-color:#ffd54a;color:#111}";
  const LONGEST = 280;

  const wordsIn = (block, within) => {
    const words = [];
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const skipped = node.parentElement.closest(SKIP);
      if (skipped && block.contains(skipped)) continue;
      if (within && !within.intersectsNode(node)) continue;
      const from = within && node === within.startContainer ? within.startOffset : 0;
      const to = within && node === within.endContainer ? within.endOffset : node.length;
      for (const found of node.data.slice(from, to).matchAll(/\S+/g))
        words.push({ node, start: from + found.index, end: from + found.index + found[0].length, text: found[0] });
    }
    return words;
  };

  const sentences = (words, block, out) => {
    let line = [];
    let length = 0;
    const flush = (end) => {
      if (!line.length) return;
      let text = line.map((w) => w.text).join(" ");
      if (end && !/[.!?:;,]["'”’)\]]*$/.test(text)) text += ".";
      if (/[\p{L}\p{N}]/u.test(text)) out.push({ words: line, text, block });
      line = [];
      length = 0;
    };
    for (const word of words) {
      if (length + word.text.length > LONGEST) flush(false);
      line.push(word);
      length += word.text.length + 1;
      if (/[.!?]["'”’)\]]*$/.test(word.text) && !/^(?:[A-Z]|Mr|Mrs|Ms|Dr|St|vs|e\.g|i\.e)\.$/.test(word.text)) flush(false);
    }
    flush(true);
  };

  const collect = (reader) => {
    const out = [];
    const picked = window.getSelection();
    if (!reader && picked && !picked.isCollapsed && picked.toString().trim().length > 1) {
      const range = picked.getRangeAt(0);
      const top = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
      sentences(wordsIn(top, range), top, out);
      return { chunks: out, from: 0 };
    }
    const article = document.querySelector("article");
    const root = reader || (article && article.innerText.length > 500 ? article : document.querySelector("main, [role=main]")) || document.body;
    let blocks = Array.from(root.querySelectorAll(BLOCKS)).filter((el) => {
      const skipped = el.closest(SKIP);
      return !(skipped && root.contains(skipped)) && !el.querySelector(BLOCKS) && el.getClientRects().length;
    });
    if (!blocks.length) blocks = [root];
    for (const block of blocks) sentences(wordsIn(block), block, out);
    const from = out.findIndex((c) => c.block.getBoundingClientRect().bottom > 80);
    return { chunks: out, from: Math.max(0, from) };
  };

  const rangeOf = (first, last) => {
    const range = document.createRange();
    range.setStart(first.node, first.start);
    range.setEnd(last.node, last.end);
    return range;
  };

  // Where speech starts and ends inside a clip, so the silence around it does not drift the highlight.
  const voiced = (buffer) => {
    const data = buffer.getChannelData(0);
    let a = 0;
    let b = data.length - 1;
    while (a < b && Math.abs(data[a]) < 0.012) a += 1;
    while (b > a && Math.abs(data[b]) < 0.012) b -= 1;
    return [a / buffer.sampleRate, b / buffer.sampleRate];
  };

  const weights = (words) => {
    let total = 0;
    return words.map((w) => {
      total += w.text.replace(/[^\p{L}\p{N}]/gu, "").length + 1.5 + (/[,;:]$/.test(w.text) ? 4 : 0) + (/\d/.test(w.text) ? 3 : 0);
      return total;
    });
  };

  const listen = {
    open: false,
    toggle(reader) {
      if (this.open) {
        this.close();
        return { open: false };
      }
      const { chunks, from } = collect(reader);
      if (!chunks.length) return { open: false, empty: true };
      Object.assign(this, { open: true, chunks, at: from, speed: this.speed || 1, buffers: new Map(), asked: new Set(), source: null, paused: false, save: false });
      this.context = new AudioContext();
      this.context.resume();
      this.sheet = new CSSStyleSheet();
      this.sheet.replaceSync(MARKS);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.sheet];
      this.draw();
      this.timer = setInterval(() => this.tick(), 50);
      return { open: true, count: chunks.length };
    },
    button(label, title, act) {
      const b = document.createElement("button");
      b.textContent = label;
      b.title = title;
      b.setAttribute("aria-label", title);
      b.addEventListener("click", act);
      return b;
    },
    draw() {
      const host = document.createElement("div");
      host.popover = "manual";
      host.style.cssText = "position:fixed;inset:auto 0 18px 0;margin:0 auto;width:max-content;padding:0;border:0;background:none;z-index:2147483647;overflow:visible";
      const shadow = host.attachShadow({ mode: "closed" });
      const style = new CSSStyleSheet();
      style.replaceSync("div{display:flex;align-items:center;gap:4px;padding:6px 10px;border-radius:999px;background:rgba(28,28,30,.94);color:#f2f2f4;box-shadow:0 8px 28px rgba(0,0,0,.4),inset 0 0 0 1px rgba(255,255,255,.14);font:600 13px -apple-system,system-ui,sans-serif}button{all:unset;min-width:30px;height:28px;border-radius:999px;text-align:center;cursor:default}button:hover{background:rgba(255,255,255,.14)}button:focus-visible{outline:2px solid #8ab4f8}span{min-width:64px;text-align:center;font-weight:400;color:#a1a1a6}");
      shadow.adoptedStyleSheets = [style];
      const bar = document.createElement("div");
      this.playing = this.button("❚❚", "Pause", () => this.pause());
      this.rate = this.button(this.speed + "x", "Speed", () => this.faster());
      this.place = document.createElement("span");
      bar.append(
        this.button("⏮", "Previous sentence", () => this.jump(-1)),
        this.playing,
        this.button("⏭", "Next sentence", () => this.jump(1)),
        this.rate,
        this.place,
        this.button("⤓", "Save as MP3", () => this.askToSave()),
        this.button("✕", "Stop listening", () => this.close()),
      );
      shadow.append(bar);
      document.documentElement.append(host);
      host.showPopover();
      this.host = host;
      this.place.textContent = "Loading…";
    },
    key(index) {
      return index + ":" + this.speed;
    },
    // The app polls this for the next sentence to voice. No page timers: hidden tabs throttle them.
    need() {
      if (!this.open) return null;
      if (this.save) {
        this.save = false;
        return { save: this.chunks.map((c) => c.text), speed: this.speed };
      }
      for (let i = this.at; i < Math.min(this.chunks.length, this.at + 3); i += 1) {
        if (this.asked.has(this.key(i))) continue;
        this.asked.add(this.key(i));
        return { index: i, speed: this.speed, text: this.chunks[i].text };
      }
      return {};
    },
    async deliver(index, speed, base64) {
      if (!this.open) return false;
      if (!base64) {
        this.place.textContent = "Voice failed";
        return true;
      }
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const buffer = await this.context.decodeAudioData(bytes.buffer);
      if (!this.open) return false;
      this.buffers.set(index + ":" + speed, buffer);
      if (!this.source && index === this.at && speed === this.speed) this.play();
      return true;
    },
    silence() {
      const source = this.source;
      this.source = null;
      if (source) {
        source.onended = null;
        source.stop();
      }
    },
    play() {
      this.silence();
      const buffer = this.buffers.get(this.key(this.at));
      this.show();
      if (!buffer) {
        this.place.textContent = "Loading…";
        return;
      }
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.context.destination);
      source.onended = () => {
        this.source = null;
        if (this.at + 1 >= this.chunks.length) return this.close();
        this.at += 1;
        this.play();
      };
      this.source = source;
      this.startedAt = this.context.currentTime;
      this.span = voiced(buffer);
      this.marks = weights(this.chunks[this.at].words);
      source.start();
      this.tick();
    },
    show() {
      const chunk = this.chunks[this.at];
      this.place.textContent = this.at + 1 + " / " + this.chunks.length;
      const range = rangeOf(chunk.words[0], chunk.words[chunk.words.length - 1]);
      CSS.highlights.set("cubit-line", new Highlight(range));
      CSS.highlights.delete("cubit-word");
      const box = range.getBoundingClientRect();
      if (box.top < 60 || box.bottom > innerHeight - 90) chunk.words[0].node.parentElement.scrollIntoView({ block: "center", behavior: "smooth" });
    },
    wordAt(seconds) {
      const [a, b] = this.span;
      const target = Math.max(0, Math.min(1, (seconds - a) / Math.max(0.05, b - a))) * this.marks[this.marks.length - 1];
      const found = this.marks.findIndex((m) => m > target);
      return found < 0 ? this.marks.length - 1 : found;
    },
    tick() {
      if (!this.source) return;
      const word = this.chunks[this.at].words[this.wordAt(this.context.currentTime - this.startedAt)];
      if (word.node.isConnected) CSS.highlights.set("cubit-word", new Highlight(rangeOf(word, word)));
    },
    pause() {
      this.paused = !this.paused;
      this.paused ? this.context.suspend() : this.context.resume();
      this.playing.textContent = this.paused ? "▶" : "❚❚";
      this.playing.title = this.paused ? "Play" : "Pause";
    },
    jump(by) {
      if (this.paused) this.pause();
      this.at = Math.max(0, Math.min(this.chunks.length - 1, this.at + by));
      this.play();
    },
    faster() {
      this.speed = SPEEDS[(SPEEDS.indexOf(this.speed) + 1) % SPEEDS.length];
      this.rate.textContent = this.speed + "x";
      this.jump(0);
    },
    askToSave() {
      this.save = true;
    },
    close() {
      if (!this.open) return;
      this.open = false;
      this.silence();
      clearInterval(this.timer);
      this.context.close();
      CSS.highlights.delete("cubit-word");
      CSS.highlights.delete("cubit-line");
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== this.sheet);
      this.host.remove();
    },
  };
  window[KEY] = listen;
  return listen;
})()
