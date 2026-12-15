// VoiceCraft landing page. No dependencies, no build step.
(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

  /* ------------------------------------------------ nav + download label */
  const nav = $("#nav");
  const onScroll = () => {
    const max = document.documentElement.scrollHeight - innerHeight;
    nav.classList.toggle("is-stuck", scrollY > 8);
    nav.style.setProperty("--p", max > 0 ? (scrollY / max).toFixed(4) : 0);
  };
  addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  const ua = navigator.userAgent;
  const os = /Android|iPhone|iPad/.test(ua) ? null
    : /Windows/.test(ua) ? "win"
    : /Macintosh/.test(ua) ? "mac"
    : /Linux/.test(ua) ? "linux" : null;
  if (os) {
    const name = { win: "Windows", mac: "macOS", linux: "Linux" }[os];
    $$("[data-download]").forEach((a) => (a.textContent = `Download for ${name}`));
    $(`[data-os="${os}"]`)?.classList.add("is-yours");
  }

  const navLinks = $$(".nav nav a");
  const spy = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      navLinks.forEach((a) => a.classList.toggle("is-on", a.hash === `#${e.target.id}`));
    });
  }, { rootMargin: "-40% 0px -55% 0px" });
  $$("main section").forEach((s) => spy.observe(s));

  /* ------------------------------------------------ one-off / looping reveals */
  const seen = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      // the loops pause while off screen; the one-off reveals stay revealed
      const loops = e.target.matches(".flow, .closer-wave");
      if (e.isIntersecting) e.target.classList.add("in");
      else if (loops) e.target.classList.remove("in");
    });
  }, { threshold: 0.2 });
  $$("[data-inview]").forEach((el) => seen.observe(el));
  $$(".chips li").forEach((li, i) => li.style.setProperty("--i", i));

  const closer = $("#closerWave");
  for (let i = 0; i < 72; i++) {
    const b = document.createElement("b");
    const shape = Math.sin((i / 71) * Math.PI);
    b.style.setProperty("--h", `${Math.round(8 + shape * 58 * (0.55 + 0.45 * Math.abs(Math.sin(i * 1.7))))}px`);
    b.style.setProperty("--d", `${-((i % 13) * 0.13 + (i % 5) * 0.21).toFixed(2)}s`);
    closer.appendChild(b);
  }
  seen.observe(closer);

  /* ------------------------------------------------ pointer spotlight */
  $$(".spot > *").forEach((cell) => {
    cell.addEventListener("pointermove", (e) => {
      const r = cell.getBoundingClientRect();
      cell.style.setProperty("--mx", `${e.clientX - r.left}px`);
      cell.style.setProperty("--my", `${e.clientY - r.top}px`);
    });
  });

  /* ------------------------------------------------ hero timeline */
  const LENGTH = 24; // seconds on the drawn timeline
  const clips = {
    voice: [
      { start: 2.4, end: 8.6, label: "Welcome", text: "Welcome back to the show." },
      { start: 10, end: 17.4, label: "Today’s topic", text: "Today we make a podcast without the cloud." },
      { start: 18.8, end: 22.2, label: "Sign-off", text: "Let us get started." },
    ],
    music: [{ start: 0.3, end: 23.7, label: "warm lo-fi intro, soft Rhodes, 85 bpm" }],
    sfx: [
      { start: 0.8, end: 2.2, label: "whoosh" },
      { start: 8.8, end: 9.9, label: "door" },
      { start: 22.4, end: 23.6, label: "whoosh" },
    ],
  };

  const studio = $("#studio");
  const playBtn = $("#play");
  const timecode = $("#timecode");
  const script = $("#script");
  const playhead = $("#playhead");
  const scrub = $("#scrub");
  const duckBtn = $("#duck");

  // deterministic noise so the waveforms look the same on every visit
  const noise = (n) => {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  };

  const tracks = $$(".track", studio).map((el) => {
    const name = el.dataset.track;
    const lane = $(".lane", el);
    const canvas = $("canvas", lane);
    const boxes = clips[name].map((c, i) => {
      const box = document.createElement("div");
      box.className = "clip";
      box.style.left = `${(c.start / LENGTH) * 100}%`;
      box.style.width = `${((c.end - c.start) / LENGTH) * 100}%`;
      box.style.animationDelay = `${0.35 + c.start * 0.035 + i * 0.05}s`;
      const label = document.createElement("span");
      label.textContent = c.label;
      box.appendChild(label);
      lane.insertBefore(box, canvas);
      return box;
    });
    return { el, name, lane, canvas, ctx: canvas.getContext("2d"), boxes, muted: false, solo: false, level: 1, w: 0, h: 0 };
  });

  const ruler = $("#ruler");
  for (let s = 0; s < LENGTH; s += 4) {
    const tick = document.createElement("span");
    tick.style.left = `${(s / LENGTH) * 100}%`;
    tick.textContent = `0:${String(s).padStart(2, "0")}`;
    ruler.appendChild(tick);
  }

  // How much a voice clip is sounding around time t, with soft attack and release.
  const voiceAt = (t) => clips.voice.reduce((m, c) => {
    const v = Math.min((t - (c.start - 0.6)) / 0.6, ((c.end + 0.8) - t) / 0.8);
    return Math.max(m, Math.max(0, Math.min(1, v)));
  }, 0);

  const amplitude = (name, t, i, clip) => {
    const local = t - clip.start;
    if (name === "voice") {
      const syllable = Math.abs(Math.sin(t * 7.3) * Math.sin(t * 2.9 + 1));
      return 0.12 + 0.88 * syllable * (0.45 + 0.55 * noise(i));
    }
    if (name === "music") {
      const beat = Math.pow(1 - ((t * 1.42) % 1), 3);
      const fade = Math.min(1, local / 1.5, (clip.end - t) / 2);
      return (0.38 + 0.34 * beat + 0.28 * noise(i + 99)) * Math.max(0, fade);
    }
    return Math.exp(-local * 2.4) * (0.45 + 0.55 * noise(i + 7)) + 0.06;
  };

  let time = reduced.matches ? 12.4 : 0;
  let duckTarget = 1;
  let duckMix = 1;
  let intro = reduced.matches ? 1 : 0;
  let playing = !reduced.matches;
  let visible = true;
  let frame = 0;
  let last = 0;
  let spoken = -1;
  let words = [];

  const size = () => {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    tracks.forEach((tr) => {
      tr.w = tr.lane.clientWidth;
      tr.h = tr.lane.clientHeight;
      tr.canvas.width = Math.round(tr.w * dpr);
      tr.canvas.height = Math.round(tr.h * dpr);
      tr.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      tr.color = getComputedStyle(tr.el).getPropertyValue("--c").trim();
    });
    draw();
  };

  const audible = (tr) => !tr.muted && (tracks.some((o) => o.solo) ? tr.solo : true);

  function draw() {
    const pct = (time / LENGTH) * 100;
    tracks.forEach((tr) => {
      const { ctx, w, h, name } = tr;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = tr.color;
      const step = 4;
      const mid = h / 2 + 4;
      const max = h / 2 - 14;
      clips[name].forEach((clip, ci) => {
        const x0 = (clip.start / LENGTH) * w;
        const x1 = (clip.end / LENGTH) * w;
        const live = audible(tr) && time >= clip.start && time <= clip.end;
        tr.boxes[ci].classList.toggle("is-live", live);
        for (let x = x0 + 3; x < x1 - 2; x += step) {
          const t = (x / w) * LENGTH;
          let a = amplitude(name, t, Math.round(x / step), clip);
          if (name === "music") a *= 1 - 0.74 * duckMix * voiceAt(t);
          const grow = Math.max(0, Math.min(1, intro * 2.2 - (x / w) * 1.2));
          const near = live ? Math.max(0, 1 - Math.abs(t - time) / 0.7) : 0;
          const half = Math.max(1, a * max * grow * (0.12 + 0.88 * tr.level) * (1 + near * 0.35));
          ctx.globalAlpha = (t <= time ? 0.95 : 0.36) * (0.3 + 0.7 * tr.level);
          ctx.fillRect(x, mid - half, 2, half * 2);
        }
      });
    });
    playhead.style.left = `${pct}%`;
    timecode.textContent = `0:${time.toFixed(1).padStart(4, "0")}`;
    updateScript();
  }

  // The line above the timeline: the voice clip under the playhead, word by word.
  function updateScript() {
    let idx = clips.voice.findIndex((c) => time < c.end + 0.8);
    if (idx < 0) idx = clips.voice.length - 1;
    const clip = clips.voice[idx];
    if (idx !== spoken) {
      spoken = idx;
      script.replaceChildren();
      words = clip.text.split(" ").map((word) => {
        const span = document.createElement("span");
        span.textContent = word;
        script.append(span, " ");
        return span;
      });
    }
    const progress = ((time - clip.start) / (clip.end - clip.start)) * words.length;
    words.forEach((span, i) => {
      span.classList.toggle("said", progress > i + 1);
      span.classList.toggle("now", progress > i && progress <= i + 1);
    });
  }

  // ease mutes, solos and ducking toward their targets
  function settle(dt) {
    const k = reduced.matches ? 1 : 1 - Math.exp(-dt * 9);
    let moving = false;
    tracks.forEach((tr) => {
      const target = audible(tr) ? 1 : 0;
      tr.level += (target - tr.level) * k;
      if (Math.abs(target - tr.level) > 0.004) moving = true;
      else tr.level = target;
    });
    duckMix += (duckTarget - duckMix) * k;
    if (Math.abs(duckTarget - duckMix) > 0.004) moving = true;
    else duckMix = duckTarget;
    return moving;
  }

  function tick(now) {
    frame = 0;
    const dt = last ? Math.min((now - last) / 1000, 0.05) : 0.016;
    last = now;
    if (playing) time = (time + dt * 1.6) % LENGTH;
    if (intro < 1) intro = Math.min(1, intro + dt / 1.5);
    const moving = settle(dt);
    draw();
    if (visible && (playing || moving || intro < 1)) frame = requestAnimationFrame(tick);
    else last = 0;
  }
  const wake = () => { if (!frame && visible) frame = requestAnimationFrame(tick); };

  const setPlaying = (on) => {
    playing = on;
    playBtn.classList.toggle("is-playing", on);
    playBtn.setAttribute("aria-label", `${on ? "Pause" : "Play"} the timeline animation`);
    wake();
  };
  playBtn.addEventListener("click", () => setPlaying(!playing));

  tracks.forEach((tr) => {
    $$("[data-act]", tr.el).forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.act === "mute" ? "muted" : "solo";
        tr[key] = !tr[key];
        btn.setAttribute("aria-pressed", String(tr[key]));
        tracks.forEach((o) => o.el.classList.toggle("is-off", !audible(o)));
        wake();
      });
    });
  });

  duckBtn.addEventListener("click", () => {
    duckTarget = duckTarget ? 0 : 1;
    duckBtn.setAttribute("aria-checked", String(Boolean(duckTarget)));
    wake();
  });

  const seek = (e) => {
    const r = scrub.getBoundingClientRect();
    time = Math.max(0, Math.min(0.999, (e.clientX - r.left) / r.width)) * LENGTH;
    draw();
  };
  let resume = false;
  scrub.addEventListener("pointerdown", (e) => {
    scrub.setPointerCapture(e.pointerId);
    resume = playing;
    setPlaying(false);
    seek(e);
  });
  scrub.addEventListener("pointermove", (e) => { if (scrub.hasPointerCapture(e.pointerId)) seek(e); });
  ["pointerup", "pointercancel"].forEach((type) =>
    scrub.addEventListener(type, () => { if (resume) setPlaying(true); resume = false; }),
  );

  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible) wake();
  }).observe(studio);
  new ResizeObserver(size).observe($(".timeline", studio));
  setPlaying(playing);
  size();

  /* ------------------------------------------------ voice / music / sfx tabs */
  const tabs = $$('[role="tab"]');
  const thumb = $(".seg-thumb");
  const placeThumb = () => {
    const on = tabs.find((t) => t.getAttribute("aria-selected") === "true");
    thumb.style.width = `${on.offsetWidth}px`;
    thumb.style.transform = `translateX(${on.offsetLeft}px)`;
    thumb.style.setProperty("--seg", `var(--${on.dataset.kind})`);
  };
  const select = (tab, focus) => {
    tabs.forEach((t) => {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute("aria-controls"));
      panel.hidden = !on;
      panel.classList.toggle("is-active", on);
    });
    placeThumb();
    if (focus) tab.focus();
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => select(tab));
    tab.addEventListener("keydown", (e) => {
      const dir = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!dir) return;
      e.preventDefault();
      select(tabs[(i + dir + tabs.length) % tabs.length], true);
    });
  });
  new ResizeObserver(placeThumb).observe($(".segmented"));

  /* ------------------------------------------------ workflow scroll story */
  const steps = $$(".step");
  const stageImgs = $$(".stage-frame img");
  const stageFrame = $(".stage-frame");
  const show = (n) => {
    steps.forEach((s, i) => s.classList.toggle("is-on", i === n));
    stageImgs.forEach((img, i) => img.classList.toggle("is-on", i === n));
    stageFrame.dataset.zoom = stageImgs[n].getAttribute("src");
  };
  const stepWatch = new IntersectionObserver((entries) => {
    entries.forEach((e) => { if (e.isIntersecting) show(Number(e.target.dataset.step)); });
  }, { rootMargin: "-45% 0px -50% 0px" });
  steps.forEach((s) => stepWatch.observe(s));

  /* ------------------------------------------------ colour scheme preview */
  // name, background, card, sidebar, border, text, muted, primary, on-primary, voice, music, sfx, radius, mono?
  const themes = [
    ["Phosphor Lab", "#090b0d", "#101317", "#0c0e11", "#222831", "#d8dee6", "#828d9b", "#9be858", "#091104", "#9be858", "#38d2c6", "#9f95ff", "0.2rem"],
    ["Amber Console", "#0d0c0b", "#141311", "#100f0d", "#282420", "#e6e1d9", "#968e82", "#e89b3c", "#120d06", "#e89b3c", "#49b8b0", "#b49be8", "0.45rem"],
    ["Nocturne Tape", "#0b0d14", "#121520", "#0e111a", "#252b3f", "#dfe3ef", "#8b93ab", "#ff6b4a", "#140805", "#ff6b4a", "#2dd4bf", "#a78bfa", "0.625rem"],
    ["Blueprint", "#071426", "#0a1b30", "#061220", "#1b3a58", "#cfe2f6", "#7f9bb8", "#4cc9f0", "#041018", "#4cc9f0", "#59e0d6", "#9aa8ff", "0.15rem"],
    ["Moss", "#0b1210", "#101917", "#0a100e", "#223028", "#ece7db", "#93a096", "#a3c585", "#101a12", "#a3c585", "#6fc4b4", "#b7abdc", "0.35rem"],
    ["Terminal", "#050805", "#09110a", "#040704", "#205c35", "#c7f8cd", "#7fc08c", "#3dff7a", "#03140a", "#3dff7a", "#3ff0d0", "#9d8cff", "0.05rem", true],
    ["Mono Light", "#ffffff", "#ffffff", "#fafafa", "#e7e7e8", "#171717", "#737373", "#000000", "#ffffff", "#2563eb", "#0e7490", "#6d28d9", "0.5rem"],
    ["Paper Light", "#ffffff", "#ffffff", "#f6f8fa", "#d1d9e0", "#1f2328", "#59636e", "#0969da", "#ffffff", "#0969da", "#1b7c83", "#8250df", "0.375rem"],
    ["Tape Deck", "#f4efe6", "#fbf7f0", "#efe9de", "#d9cfbe", "#2a231c", "#6e6155", "#c1440e", "#fff7ef", "#c1440e", "#1f7a7a", "#7b5ea7", "0.55rem"],
    ["High Contrast", "#ffffff", "#ffffff", "#f2f2f2", "#000000", "#000000", "#262626", "#000000", "#ffffff", "#0033ff", "#00702a", "#9000c4", "0.1rem"],
  ];
  const vars = ["bg", "card", "side", "border", "fg", "muted", "primary", "pfg", "voice", "music", "sfx", "r"];
  const mock = $("#mock");
  const group = $("#swatches");
  const swatches = themes.map((theme, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "swatch";
    btn.setAttribute("role", "radio");
    const chip = document.createElement("i");
    chip.style.setProperty("--sb", theme[1]);
    chip.style.setProperty("--sp", theme[7]);
    btn.append(chip, theme[0]);
    btn.addEventListener("click", () => pick(i));
    btn.addEventListener("keydown", (e) => {
      const dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!dir) return;
      e.preventDefault();
      const n = (i + dir + themes.length) % themes.length;
      pick(n);
      swatches[n].focus();
    });
    group.appendChild(btn);
    return btn;
  });
  function pick(i) {
    const theme = themes[i];
    vars.forEach((v, n) => mock.style.setProperty(`--m-${v}`, theme[n + 1]));
    mock.style.setProperty("--m-font", theme[13] ? "var(--mono)" : "var(--sans)");
    swatches.forEach((s, n) => {
      s.setAttribute("aria-checked", String(n === i));
      s.tabIndex = n === i ? 0 : -1;
    });
  }
  pick(0);

  $$(".mock-wave").forEach((wave, w) => {
    for (let i = 0; i < 56; i++) {
      const b = document.createElement("b");
      b.style.height = `${Math.round(10 + noise(i + w * 80) * 80 * (w === 2 ? Math.exp(-i / 18) + 0.08 : 1))}%`;
      wave.appendChild(b);
    }
  });

  /* ------------------------------------------------ screenshot lightbox */
  const box = $("#lightbox");
  const boxImg = box.appendChild(document.createElement("img"));
  $$("[data-zoom]").forEach((btn) => {
    btn.addEventListener("click", () => {
      boxImg.src = btn.dataset.zoom;
      boxImg.alt = $("img.is-on, img", btn).alt || "VoiceCraft screenshot";
      box.showModal();
    });
  });
  box.addEventListener("click", (e) => {
    if (e.target === box || e.target.closest("[data-close]")) box.close();
  });
})();
