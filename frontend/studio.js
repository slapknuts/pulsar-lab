/* Pulsar Studio UI: Logic-style arrangement + Reason-style rack + groove generator, on top of engine.js. */
(function () {
  "use strict";
  const E = window.PulsarEngine;
  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html != null) n.innerHTML = html; return n; };
  const uid = () => Math.random().toString(36).slice(2, 10);
  const COLORS = ["#ff9e3d", "#9b7bff", "#2fd6c6", "#ff5d8f", "#ffd84a", "#5fb3ff", "#8be36a", "#ff7a59"];
  const STEM_COLORS = { vocals: "#ff5d8f", drums: "#ff9e3d", bass: "#9b7bff", other: "#2fd6c6", mix: "#5fb3ff" };
  const SPB = E.STEPS_PER_BEAT;

  // ---------- state ----------
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  const transport = new E.Transport(ctx);
  const buffers = {}, peaks = {}, loading = {};
  let P = blankProject();
  let sel = { track: null, clip: null };
  let pxPerBeat = 22, trackH = 64;
  let lastGroove = null;
  const clipLatch = {};
  const guard = { on: true, firing: false, rms: -60, quietSince: 0 };
  let lufsBuf = null; const lufsHist = [];

  function blankProject() {
    return { name: "untitled", bpm: 124, key: "A minor", swing: 0.1, humanize: 0.3, master: 0.9, loop: { on: true, start: 0, end: 8 }, tracks: [], masterFx: E.newMaster(), harmony: null, sections: [] };
  }
  function newTrack(kind, name, color) {
    const t = { id: uid(), kind, name: name || { audio: "Audio", drums: "Drums", synth: "PULSAR-16", fx: "FX", guitar: "Guitar" }[kind], color: color || COLORS[P.tracks.length % COLORS.length], devices: E.newDevices(kind), clips: [] };
    if (kind === "drums") { t.devices.comp.on = true; t.devices.comp.threshold = -14; t.devices.comp.ratio = 4; }
    if (kind === "synth") { t.devices.delay.on = true; t.devices.delay.mix = 0.12; t.devices.reverb.on = true; t.devices.reverb.mix = 0.1; }
    if (kind === "guitar") { t.devices.reverb.on = true; t.devices.reverb.mix = 0.08; t.devices.reverb.size = 1.2; t.devices.eq.on = true; t.devices.eq.low = -1.5; }
    if (kind === "fx") { t.devices.reverb.on = true; t.devices.reverb.mix = 0.3; t.devices.reverb.size = 3; t.devices.channel.volume = 0.6; }
    P.tracks.push(t);
    return t;
  }
  const trackOf = (id) => P.tracks.find((t) => t.id === id);
  const clipOf = (t, id) => t && t.clips.find((c) => c.id === id);
  function changed(structural) {
    transport.sync(P, buffers);
    if (structural) render(); else { renderHeads(); }
    autosave();
  }

  // ---------- knob ----------
  function fmt(v, unit) {
    if (unit === "Hz") return v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 0 : 1) + "k" : v < 10 ? v.toFixed(2) : Math.round(v) + "";
    if (unit === "dB") return (v > 0 ? "+" : "") + v.toFixed(1);
    if (unit === "s") return v < 0.1 ? Math.round(v * 1000) + "ms" : v.toFixed(2) + "s";
    if (unit === "beat") return v.toFixed(2) + "b";
    if (unit === ":1") return v.toFixed(1) + ":1";
    if (unit === "ct") return Math.round(v) + "ct";
    if (unit === "%") return Math.round(v * 100) + "%";
    return Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(2);
  }
  /** spec: [key, label, min, max, default, unit, curve]; obj[key] is read and written. */
  function Knob(spec, obj, onChange, size = 34) {
    const [key, label, min, max, def, unit, curve] = spec;
    const isEnum = curve && curve.startsWith("enum:"), opts = isEnum ? curve.slice(5).split(",") : null;
    const log = curve === "log";
    const toN = (v) => (log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min));
    const fromN = (n) => (log ? min * Math.pow(max / min, n) : min + n * (max - min));
    const wrap = el("div", "knob" + (isEnum ? " enum" : ""));
    const r = size / 2, sw = Math.max(2, size / 11);
    wrap.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <circle cx="${r}" cy="${r}" r="${r - sw}" fill="none" stroke="rgba(0,0,0,.45)" stroke-width="${sw}"/>
      <path class="arc" fill="none" stroke="#9fe8ff" stroke-width="${sw}" stroke-linecap="round"/>
      <circle cx="${r}" cy="${r}" r="${r - sw * 2.4}" fill="url(#kg)" stroke="#000" stroke-width="1"/>
      <line class="ind" x1="${r}" y1="${r}" x2="${r}" y2="${sw * 2.6}" stroke="#fff" stroke-width="${Math.max(1.5, size / 18)}" stroke-linecap="round"/>
    </svg><div class="kl">${label}</div><div class="kv"></div>`;
    const arc = wrap.querySelector(".arc"), ind = wrap.querySelector(".ind"), kv = wrap.querySelector(".kv");
    const A0 = -135, A1 = 135;
    const polar = (deg, rad) => [r + rad * Math.sin((deg * Math.PI) / 180), r - rad * Math.cos((deg * Math.PI) / 180)];
    function draw() {
      const v = obj[key], n = Math.min(1, Math.max(0, isEnum ? v / (opts.length - 1) : toN(v)));
      const a = A0 + n * (A1 - A0), rad = r - sw;
      const [x0, y0] = polar(A0, rad), [x1, y1] = polar(a, rad);
      arc.setAttribute("d", n <= 0.001 ? "" : `M${x0},${y0} A${rad},${rad} 0 ${a - A0 > 180 ? 1 : 0} 1 ${x1},${y1}`);
      ind.setAttribute("transform", `rotate(${a} ${r} ${r})`);
      kv.textContent = isEnum ? opts[Math.round(v)] : fmt(v, unit);
    }
    function setN(n) {
      n = Math.min(1, Math.max(0, n));
      let v = isEnum ? Math.round(n * (opts.length - 1)) : fromN(n);
      if (!isEnum && !log && max - min >= 20 && unit !== "Hz") v = Math.round(v * 10) / 10;
      obj[key] = v; draw(); onChange && onChange(v);
    }
    const svg = wrap.querySelector("svg");
    let startY = 0, startN = 0;
    svg.addEventListener("pointerdown", (e) => {
      e.preventDefault(); svg.setPointerCapture(e.pointerId);
      if (isEnum) { obj[key] = (Math.round(obj[key]) + 1) % opts.length; draw(); onChange && onChange(obj[key]); return; }
      startY = e.clientY; startN = toN(obj[key]);
      const move = (ev) => setN(startN + (startY - ev.clientY) / (ev.shiftKey ? 600 : 150));
      const up = () => { svg.removeEventListener("pointermove", move); svg.removeEventListener("pointerup", up); };
      svg.addEventListener("pointermove", move); svg.addEventListener("pointerup", up);
    });
    svg.addEventListener("dblclick", () => { obj[key] = def; draw(); onChange && onChange(def); });
    svg.addEventListener("wheel", (e) => { e.preventDefault(); if (isEnum) return; setN(toN(obj[key]) - Math.sign(e.deltaY) * (e.shiftKey ? 0.005 : 0.03)); }, { passive: false });
    if (obj[key] == null) obj[key] = def;
    draw();
    wrap.redraw = draw;
    return wrap;
  }
  // shared gradient for knob caps
  document.body.insertAdjacentHTML("afterbegin", `<svg width="0" height="0" style="position:absolute"><defs><radialGradient id="kg" cx="40%" cy="35%"><stop offset="0" stop-color="#5b6068"/><stop offset="1" stop-color="#16181b"/></radialGradient></defs></svg>`);

  // ---------- audio loading ----------
  async function loadBuffer(src) {
    if (buffers[src]) return buffers[src];
    if (loading[src]) return loading[src];
    loading[src] = (async () => {
      const r = await fetch(src); if (!r.ok) throw new Error(`${src}: HTTP ${r.status}`);
      const buf = await ctx.decodeAudioData(await r.arrayBuffer());
      buffers[src] = buf;
      const d = buf.getChannelData(0), n = 4000, step = Math.max(1, Math.floor(d.length / n)), pk = new Float32Array(n);
      for (let i = 0; i < n; i++) { let m = 0; for (let j = i * step, e = j + step; j < e && j < d.length; j++) { const v = Math.abs(d[j]); if (v > m) m = v; } pk[i] = m; }
      peaks[src] = pk;
      transport.sync(P, buffers);
      return buf;
    })();
    return loading[src];
  }
  const beatsOfSeconds = (s) => (s * P.bpm) / 60;
  const snapVal = () => +$("#snap").value;
  const snap = (b, force) => { const s = force || snapVal(); return s ? Math.round(b / s) * s : b; };

  /** Add an audio file as a clip on a track (new track unless one is given). */
  /** Every audio file the project needs: audio clips, drum-kit samples, sampler tracks. */
  function allSrcs() {
    const out = [];
    for (const t of P.tracks) {
      if (t.kind === "audio") for (const c of t.clips) out.push(c.src);
      if (t.devices && t.devices.kit && t.devices.kit.samples) for (const v in t.devices.kit.samples) out.push(t.devices.kit.samples[v].url);
      if (t.devices && t.devices.synth && t.devices.synth.instrument === "sampler" && t.devices.synth.sample) out.push(t.devices.synth.sample.url);
    }
    return out;
  }
  window.PulsarSampleBuffers = buffers; // the engine plays kit samples and sampler notes from here
  async function addAudioClip(src, name, color, track, atBeat) {
    const t = track || newTrack("audio", name, color);
    const clip = { id: uid(), name, src, start: atBeat ?? snap(transport.beatNow(), 1), length: 16, offset: 0, gain: 1 };
    t.clips.push(clip); render();
    try {
      const buf = await loadBuffer(src);
      clip.length = beatsOfSeconds(buf.duration);
      changed(true);
    } catch (e) { setStatus("#acestatus", "couldn't load " + name + ": " + e.message, true); }
    return t;
  }

  // ---------- rendering: heads, lanes, clips, ruler ----------
  function render() {
    document.documentElement.style.setProperty("--th", trackH + "px");
    renderHeads(); renderLanes(); renderRuler(); renderRack();
  }
  function renderHeads() {
    const box = $("#heads");
    box.querySelectorAll(".head").forEach((h) => h.remove());
    for (const t of P.tracks) {
      const h = el("div", "head" + (sel.track === t.id ? " sel" : ""));
      h.innerHTML = `<div class="color" style="background:${t.color}"></div><div class="hbody">
        <input class="hname" value="${t.name.replace(/"/g, "&quot;")}" spellcheck="false"/>
        <div class="hkind">${{ audio: "AUDIO", drums: "DRUMS · " + ((E.KITS[t.devices.kit && t.devices.kit.model] || {}).name || "KIT"), synth: (t.devices.synth && window.PulsarInstruments && window.PulsarInstruments.LIST[t.devices.synth.instrument] ? "INSTRUMENT" : "PULSAR-16") + (t.devices.synth && t.devices.synth.role ? " · " + t.devices.synth.role.toUpperCase() : ""), fx: "FX · TRANSITIONS", guitar: "GUITAR · " + (t.devices.guitar ? t.devices.guitar.tuning.toUpperCase() : "") }[t.kind]}</div>
        <div class="hbtns"><button class="m ${t.devices.channel.mute ? "on" : ""}" title="Mute">M</button><button class="s ${t.devices.channel.solo ? "on" : ""}" title="Solo">S</button><div class="vu" style="flex:1"><i></i></div><div class="clip-led ${clipLatch[t.id] ? "on" : ""}" title="Clipped — click to reset"></div><button class="x" title="Delete track">✕</button></div></div>`;
      h.addEventListener("pointerdown", (e) => { if (e.target.tagName !== "INPUT" && e.target.tagName !== "BUTTON") selectTrack(t.id); });
      h.querySelector(".hname").addEventListener("change", (e) => { t.name = e.target.value; changed(false); renderRack(); });
      h.querySelector(".hname").addEventListener("focus", () => selectTrack(t.id, true));
      h.querySelector(".m").addEventListener("click", () => { t.devices.channel.mute = !t.devices.channel.mute; changed(false); });
      h.querySelector(".s").addEventListener("click", () => { t.devices.channel.solo = !t.devices.channel.solo; changed(false); });
      h.querySelector(".x").addEventListener("click", () => { if (!confirmDelete(t)) return; P.tracks = P.tracks.filter((x) => x !== t); if (sel.track === t.id) sel = { track: null, clip: null }; changed(true); });
      h._vu = h.querySelector(".vu i"); h._track = t.id; h._led = h.querySelector(".clip-led");
      h._led.addEventListener("click", () => { clipLatch[t.id] = false; h._led.classList.remove("on"); });
      box.appendChild(h);
    }
  }
  function confirmDelete(t) { return !t.clips.length || window.confirm(`Delete track "${t.name}" and its ${t.clips.length} clip(s)?`); }
  function songEnd() { let e = 16; for (const t of P.tracks) for (const c of t.clips) e = Math.max(e, c.start + c.length); return e; }
  function laneWidth() { return Math.max($("#lanescroll").clientWidth, (Math.ceil(songEnd() / 4) * 4 + 32) * pxPerBeat); }

  function renderLanes() {
    const box = $("#tracklanes"); box.innerHTML = "";
    const W = laneWidth();
    $("#lanes").style.width = W + "px";
    for (const t of P.tracks) {
      const lane = el("div", "lane"); lane.style.width = W + "px"; lane.dataset.track = t.id;
      gridBackground(lane);
      for (const c of t.clips) lane.appendChild(clipEl(t, c));
      lane.addEventListener("pointerdown", (e) => { if (e.target === lane) { sel = { track: t.id, clip: null }; renderHeads(); highlightClips(); renderRack(); } });
      lane.addEventListener("dblclick", (e) => {
        if (e.target !== lane || t.kind === "audio") return;
        const beat = snap(e.offsetX / pxPerBeat, 4);
        if (t.kind === "fx") { const c = { id: uid(), name: "riser", fx: "riser", start: beat, length: 8 }; t.clips.push(c); sel = { track: t.id, clip: c.id }; changed(true); return; }
        if (t.kind === "guitar") { const pat = E.generateRiff({ style: $("#rstyle").value, tuning: t.devices.guitar.tuning, key: P.key, seed: seed(), density: ropts.density, palm: ropts.palm }, drumPattern()); const c = { id: uid(), name: $("#rstyle").value, start: beat, length: pat.steps / SPB, pattern: pat }; t.clips.push(c); sel = { track: t.id, clip: c.id }; changed(true); return; }
        const pat = t.kind === "drums" ? (lastGroove ? lastGroove.drums : emptyDrums(2)) : (lastGroove && lastGroove.bass ? lastGroove.bass : { steps: 32, notes: [] });
        const clip = { id: uid(), name: t.kind === "drums" ? "Beat" : "Line", start: beat, length: pat.steps / SPB, pattern: JSON.parse(JSON.stringify(pat)) };
        t.clips.push(clip); sel = { track: t.id, clip: clip.id }; changed(true);
      });
      box.appendChild(lane);
    }
    if (!P.tracks.length) box.innerHTML = `<div class="empty">No tracks yet. Generate a groove on the left, add a stem from the Library, or use + Audio / + Drums / + PULSAR-16.</div>`;
    positionPlayhead();
  }
  // Beat and bar lines as a CSS background: a canvas as wide as a long song at high zoom passes the browser's
  // canvas size limit (32,767 px), and then draws nothing (Brave shows a broken-image icon instead).
  function gridBackground(lane) {
    const bar = 4 * pxPerBeat, lp = P.loop, imgs = [
      `repeating-linear-gradient(90deg, #2c2f35 0 1px, transparent 1px ${bar}px)`,
      `repeating-linear-gradient(90deg, #202328 0 1px, transparent 1px ${pxPerBeat}px)`,
    ];
    if (lp.on) imgs.push(`linear-gradient(90deg, transparent ${lp.start * pxPerBeat}px, rgba(255,207,74,.04) ${lp.start * pxPerBeat}px ${lp.end * pxPerBeat}px, transparent ${lp.end * pxPerBeat}px)`);
    lane.style.backgroundImage = imgs.join(", ");
  }
  function emptyDrums(bars) { const steps = bars * 16, lanes = {}; for (const v of E.DRUM_VOICES) lanes[v] = new Array(steps).fill(0); return { steps, lanes, ratchet: 0 }; }

  function clipEl(t, c) {
    const d = el("div", "clip" + (sel.clip === c.id ? " sel" : "") + (t.kind === "audio" && !buffers[c.src] ? " loading" : ""));
    d.style.left = c.start * pxPerBeat + "px"; d.style.width = Math.max(6, c.length * pxPerBeat) + "px";
    d.style.background = `linear-gradient(${t.color}, ${shade(t.color, -0.25)})`;
    d.innerHTML = `<div class="cname">${c.name || ""}</div><canvas></canvas><div class="edge l"></div><div class="edge r"></div>`;
    d.dataset.clip = c.id;
    requestAnimationFrame(() => drawClip(d.querySelector("canvas"), t, c));
    d.addEventListener("pointerdown", (e) => startClipDrag(e, t, c, d));
    d.addEventListener("dblclick", () => { const n = prompt("Clip name", c.name || ""); if (n != null) { c.name = n; changed(true); } });
    return d;
  }
  function shade(hex, f) {
    const n = parseInt(hex.slice(1), 16), ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f));
    return `rgb(${ch.join(",")})`;
  }
  function drawClip(cv, t, c) {
    const w = Math.max(6, c.length * pxPerBeat), h = trackH - 6 - 14, dpr = devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr; const g = cv.getContext("2d"); g.scale(dpr, dpr);
    g.fillStyle = "rgba(0,0,0,.55)";
    if (t.kind === "audio") {
      const pk = peaks[c.src], buf = buffers[c.src]; if (!pk || !buf) return;
      const secPerPx = 60 / P.bpm / pxPerBeat, off = (c.offset || 0) * 60 / P.bpm, mid = h / 2;
      for (let x = 0; x < w; x++) {
        const s = off + x * secPerPx; if (s >= buf.duration) break;
        const v = pk[Math.floor((s / buf.duration) * pk.length)] || 0;
        g.fillRect(x, mid - v * mid, 1, Math.max(1, v * h));
      }
    } else if (t.kind === "drums" && c.pattern) {
      const pat = c.pattern, rows = E.DRUM_VOICES.length, rh = h / rows, sw = pxPerBeat / SPB;
      for (let s = 0; s * sw < w; s++) {
        const local = s % pat.steps;
        E.DRUM_VOICES.forEach((v, i) => { const vel = pat.lanes[v][local]; if (vel) { g.globalAlpha = 0.35 + vel * 0.65; g.fillRect(s * sw + 0.5, i * rh + 0.5, Math.max(1, sw - 1.5), Math.max(1, rh - 1)); } });
      }
      g.globalAlpha = 1;
      g.fillStyle = "rgba(0,0,0,.25)"; for (let s = pat.steps; s * sw < w; s += pat.steps) g.fillRect(s * sw, 0, 1, h);
    } else if (t.kind === "fx") {
      g.beginPath();
      if (c.fx === "downlifter") { g.moveTo(0, 0); g.lineTo(w, h); g.lineTo(0, h); }
      else if (c.fx === "impact") { g.moveTo(0, 0); g.lineTo(Math.min(w, 30), h); g.lineTo(0, h); }
      else { g.moveTo(0, h); g.lineTo(w, 0); g.lineTo(w, h); }
      g.closePath(); g.fill();
    } else if ((t.kind === "synth" || t.kind === "guitar") && c.pattern) {
      const pat = c.pattern, sw = pxPerBeat / SPB, notes = pat.notes; if (!notes.length) return;
      const lo = Math.min(...notes.map((n) => n.note)) - 1, hi = Math.max(...notes.map((n) => n.note)) + 1, span = Math.max(6, hi - lo);
      for (let rep = 0; rep * pat.steps * sw < w; rep++)
        for (const n of notes) { const x = (rep * pat.steps + n.step) * sw; if (x > w) break; g.globalAlpha = n.mute ? 0.45 : 1; g.fillRect(x + 0.5, h - ((n.note - lo) / span) * h - (n.power ? 5 : 3), Math.max(2, n.len * sw - 1), n.power ? 5 : 3); }
      g.globalAlpha = 1;
    }
  }
  function highlightClips() { document.querySelectorAll(".clip").forEach((n) => n.classList.toggle("sel", n.dataset.clip === sel.clip)); }

  function startClipDrag(e, t, c, node) {
    e.stopPropagation();
    if (e.button !== 0) return;
    const mode = e.target.classList.contains("l") ? "l" : e.target.classList.contains("r") ? "r" : "move";
    let clip = c, track = t;
    if (mode === "move" && e.altKey) { // Alt-drag: leave a copy behind, drag the new one
      clip = JSON.parse(JSON.stringify(c)); clip.id = uid(); t.clips.push(clip);
      const copy = clipEl(t, c); node.parentNode.appendChild(copy);
      node.dataset.clip = clip.id;
    }
    sel = { track: t.id, clip: clip.id }; renderHeads(); highlightClips(); node.classList.add("sel"); renderRack();
    const x0 = e.clientX, y0 = e.clientY, s0 = clip.start, l0 = clip.length, o0 = clip.offset || 0;
    const fileBeats = () => (track.kind === "audio" && buffers[clip.src] ? beatsOfSeconds(buffers[clip.src].duration) : Infinity);
    const lanes = [...document.querySelectorAll(".lane")];
    let moved = false;
    node.setPointerCapture(e.pointerId);
    const place = () => { node.style.left = clip.start * pxPerBeat + "px"; node.style.width = Math.max(6, clip.length * pxPerBeat) + "px"; };
    const move = (ev) => {
      if (!moved && Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 4) return;
      moved = true;
      const db = (ev.clientX - x0) / pxPerBeat, minLen = snapVal() || 0.25;
      if (mode === "move") {
        clip.start = Math.max(0, snap(s0 + db));
        const over = lanes.find((ln) => { const r = ln.getBoundingClientRect(); return ev.clientY >= r.top && ev.clientY < r.bottom; });
        const target = over && trackOf(over.dataset.track);
        if (target && target !== track && target.kind === track.kind) {
          track.clips = track.clips.filter((x) => x !== clip); target.clips.push(clip); track = target; sel.track = target.id;
          over.appendChild(node); node.style.background = `linear-gradient(${target.color}, ${shade(target.color, -0.25)})`;
        }
      } else if (mode === "r") {
        clip.length = Math.max(minLen, Math.min(fileBeats() - o0, snap(s0 + l0 + db) - s0));
      } else {
        let ns = Math.max(0, snap(s0 + db));
        ns = Math.min(ns, s0 + l0 - minLen);
        if (track.kind === "audio") ns = Math.max(ns, s0 - o0); // can't reveal audio before the file starts
        const shift = ns - s0; clip.start = ns; clip.length = l0 - shift; if (track.kind === "audio") clip.offset = o0 + shift;
      }
      place();
    };
    const up = () => {
      node.removeEventListener("pointermove", move); node.removeEventListener("pointerup", up);
      if (moved || e.altKey) changed(true);
    };
    node.addEventListener("pointermove", move); node.addEventListener("pointerup", up);
  }

  // The ruler canvas is only as wide as the visible area: it sticks to the left edge and is redrawn on scroll.
  // A song-wide canvas (tens of thousands of device pixels on a Retina screen) showed as a broken image in Brave.
  function renderRuler() {
    const c = $("#ruler"), sc = $("#lanescroll"), V = sc.clientWidth, sl = sc.scrollLeft, dpr = devicePixelRatio || 1;
    if (c.width !== Math.round(V * dpr) || c.height !== 38 * dpr) { c.width = Math.round(V * dpr); c.height = 38 * dpr; }
    c.style.width = V + "px"; c.style.height = "38px";
    const g = c.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, V, 38); g.translate(-sl, 0);
    const SEC = { Intro: "#5fb3ff", Verse: "#8be36a", Build: "#ffd84a", Drop: "#ff5d8f", Break: "#9b7bff", Outro: "#5fb3ff" };
    g.font = "bold 9px ui-monospace,Menlo,monospace";
    for (const sec of P.sections || []) {
      const x = sec.start * pxPerBeat, w = sec.length * pxPerBeat, col = SEC[sec.name.split(" ")[0]] || "#aaa";
      if (x + w < sl || x > sl + V) continue;
      g.fillStyle = col + "55"; g.fillRect(x + 1, 10, w - 2, 11); g.fillStyle = col; g.fillRect(x + 1, 10, 2, 11);
      g.fillStyle = "#e9eef5"; g.fillText(sec.name.toUpperCase(), x + 6, 19);
    }
    const lp = P.loop;
    g.fillStyle = lp.on ? "rgba(255,207,74,.55)" : "rgba(255,207,74,.18)";
    g.fillRect(lp.start * pxPerBeat, 0, (lp.end - lp.start) * pxPerBeat, 9);
    g.font = "10px ui-monospace,Menlo,monospace";
    const every = pxPerBeat * 4 < 14 ? 8 : pxPerBeat * 4 < 28 ? 4 : 1; // label fewer bars when zoomed out
    const b1 = Math.ceil((sl + V) / pxPerBeat);
    for (let b = Math.max(0, Math.floor(sl / pxPerBeat) - 4); b <= b1; b++) {   // -4: a bar label can start just off-screen
      const x = Math.round(b * pxPerBeat);
      if (b % 4 === 0) { g.fillStyle = "#8b9099"; g.fillRect(x, (b / 4) % every ? 30 : 22, 1, 16); if ((b / 4) % every === 0) g.fillText(String(b / 4 + 1), x + 3, 34); }
      else if (pxPerBeat > 12) { g.fillStyle = "#4a4e55"; g.fillRect(x, 31, 1, 7); }
    }
  }
  const rulerBeat = (clientX) => ($("#lanescroll").scrollLeft + clientX - $("#ruler").getBoundingClientRect().left) / pxPerBeat;
  // ruler: click sets the playhead; drag in the top strip draws the cycle region
  $("#ruler").addEventListener("pointerdown", (e) => {
    const c = e.currentTarget, b0 = snap(rulerBeat(e.clientX), snapVal() || 1);
    if (e.offsetY > 10) { seek(b0); return; }
    c.setPointerCapture(e.pointerId);
    const move = (ev) => { const b = snap(rulerBeat(ev.clientX), snapVal() || 1); P.loop.start = Math.min(b0, b); P.loop.end = Math.max(b0, b); if (P.loop.end - P.loop.start >= 1) P.loop.on = true; renderRuler(); };
    const up = () => { c.removeEventListener("pointermove", move); c.removeEventListener("pointerup", up); if (P.loop.end - P.loop.start < 1) P.loop.end = P.loop.start + 4; $("#loopbtn").classList.toggle("on", P.loop.on); renderLanes(); autosave(); };
    c.addEventListener("pointermove", move); c.addEventListener("pointerup", up);
  });
  $("#lanescroll").addEventListener("scroll", () => { $("#heads").scrollTop = $("#lanescroll").scrollTop; renderRuler(); });

  // ---------- rack ----------
  function renderRack() {
    const rack = $("#rack"); rack.innerHTML = "";
    if (sel.track === "__master") return masterRack(rack);
    const t = trackOf(sel.track);
    $("#racktitle").textContent = t ? `RACK · ${t.name.toUpperCase()}` : "RACK";
    if (!t) { rack.appendChild(el("div", "empty", "Select a track to see its devices.")); return; }
    if (t.kind === "drums") rack.appendChild(kitDevice(t));
    if (t.kind === "synth") rack.appendChild(synthDevice(t));
    if (t.kind === "audio") rack.appendChild(audioDevice(t));
    if (t.kind === "guitar") rack.appendChild(guitarDevice(t));
    E.ensureDevices(t);
    for (const fx of E.FX_ORDER) rack.appendChild(fxDevice(t, fx));
    rack.appendChild(fxDevice(t, "channel"));
  }
  function device(kind, title, on, onToggle) {
    const d = el("div", `device d-${kind}` + (on === false ? " off" : ""));
    d.innerHTML = `<div class="dname">${title}</div>` + (onToggle ? `<div class="led ${on ? "on" : ""}" title="On / bypass"></div>` : "");
    if (onToggle) d.querySelector(".led").addEventListener("click", (e) => { const now = onToggle(); e.target.classList.toggle("on", now); d.classList.toggle("off", !now); });
    return d;
  }
  function fxDevice(t, fx) {
    const def = E.DEVICES[fx], st = t.devices[fx];
    const d = device(fx, def.title, fx === "channel" ? undefined : st.on, fx === "channel" ? null : () => { st.on = !st.on; changed(false); return st.on; });
    const k = el("div", "knobs");
    for (const p of def.params) k.appendChild(Knob(p, st, () => { if (fx !== "channel" && !st.on) { st.on = true; d.classList.remove("off"); d.querySelector(".led").classList.add("on"); } transport.sync(P, buffers); autosave(); }));
    d.appendChild(k);
    return d;
  }
  function masterRack(rack) {
    $("#racktitle").textContent = "RACK · MASTER";
    const mf = P.masterFx;
    for (const key of Object.keys(E.MASTER_DEVICES)) {
      const def = E.MASTER_DEVICES[key], st = mf[key];
      const d = device(key, def.title, st.on, () => { st.on = !st.on; transport.sync(P, buffers); autosave(); return st.on; });
      const k = el("div", "knobs");
      for (const p of def.params) k.appendChild(Knob(p, st, () => { if (!st.on) { st.on = true; d.classList.remove("off"); d.querySelector(".led").classList.add("on"); } transport.sync(P, buffers); autosave(); }));
      d.appendChild(k); rack.appendChild(d);
    }
    const out = device("master", "MASTER OUT");
    const k = el("div", "knobs");
    k.appendChild(Knob(["master", "VOLUME", 0, 1.2, 0.9, ""], P, () => { masterKnob.redraw(); transport.sync(P, buffers); autosave(); }));
    const meter = el("div", "kl", `<div style="font:10px var(--mono);color:#ccc;line-height:1.6" id="loudread">${P.lastLoudness ? "measured ≈ " + P.lastLoudness.toFixed(1) + " dBFS RMS" : "Auto-master measures the mix"}</div>`);
    k.appendChild(meter); out.appendChild(k); rack.appendChild(out);
  }
  function audioDevice(t) {
    const d = device("audio", "AUDIO CLIP");
    const c = clipOf(t, sel.clip) || t.clips[0];
    const k = el("div", "knobs");
    if (c) {
      k.appendChild(Knob(["gain", "CLIP GAIN", 0, 2, 1, ""], c, () => { autosave(); }));
      k.appendChild(el("div", "kl", `<div style="font:10px var(--mono);color:#ccc;max-width:190px;line-height:1.5">${c.name || ""}<br>${c.length.toFixed(2)} beats · offset ${(c.offset || 0).toFixed(2)}<br><span style="color:#888">${c.src}</span></div>`));
    } else k.appendChild(el("div", "kl", `<span style="color:#aaa">Add a stem from the Library.</span>`));
    d.appendChild(k);
    return d;
  }

  /** Redrum-style kit: per-voice level/tune/decay and a step grid editing the selected (or first) clip. */
  function kitDevice(t) {
    const d = device("kit", "DRUM MACHINE · STEP SEQUENCER");
    const c = clipOf(t, sel.clip) || t.clips[0];
    const kit = t.devices.kit;
    if (!kit.model) kit.model = "pulsar";
    const top = el("div", "kitbar");
    for (const [id, info] of Object.entries(E.KITS)) {
      const b = el("button", "kitbtn" + (kit.model === id ? " on" : "") + " k-" + id, info.name);
      b.title = `${info.name} kit (synthesized)`;
      b.addEventListener("click", () => { kit.model = id; autosave(); renderRack(); E.playDrum(ctx, transport.chains[t.id].input, "kick", ctx.currentTime + 0.01, 0.9, kit); E.playDrum(ctx, transport.chains[t.id].input, "snare", ctx.currentTime + 0.25, 0.9, kit); });
      top.appendChild(b);
    }
    const pr = el("select", "presets"); pr.innerHTML = `<option value="">Patterns…</option>` + Object.keys(E.PRESETS).map((n) => `<option>${n}</option>`).join("");
    pr.addEventListener("change", () => {
      if (!pr.value) return;
      const name = pr.value, preset = E.PRESETS[name], pattern = E.presetPattern(name);
      kit.model = preset.kit;
      if (!P.tracks.some((x) => x.kind === "audio" && x.clips.length)) { P.bpm = preset.bpm; $("#bpm").value = P.bpm; }
      const target = clipOf(t, sel.clip);
      if (target) { target.pattern = pattern; target.length = Math.max(target.length, pattern.steps / SPB); target.name = name; }
      else { const nc = placeClip(t, pattern, name); sel.clip = nc.id; }
      changed(true);
    });
    top.appendChild(pr);
    d.appendChild(top);
    const bar = el("div", "seqbar");
    let page = 0;
    const pages = c && c.pattern ? Math.ceil(c.pattern.steps / 16) : 1;
    bar.innerHTML = `<span class="lbl">${c ? (c.name || "clip").toUpperCase() : "NO CLIP"}</span>` + (pages > 1 ? `<span class="lbl">BAR</span><select class="pg">${[...Array(pages)].map((_, i) => `<option value="${i}">${i + 1}</option>`).join("")}</select>` : "") +
      `<span class="lbl" style="margin-left:8px">click: on/off · shift-click: soft</span>`;
    d.appendChild(bar);
    const seq = el("div", "seq");
    function drawSteps() {
      seq.innerHTML = `<div class="seqrow"><div class="vn"></div><div class="vk kh"><span>LVL</span><span>TUNE</span><span>DEC</span></div><div class="steps">${[...Array(16)].map((_, i) => `<span class="sn">${i % 4 === 0 ? i / 4 + 1 + page * 4 : ""}</span>`).join("")}</div></div>`;
      for (const v of E.DRUM_VOICES) {
        const row = el("div", "seqrow");
        row.appendChild(el("div", "vn", v === "perc" ? E.KITS[kit.model].perc : E.DRUM_LABELS[v]));
        const vk = el("div", "vk");
        vk.appendChild(Knob(["level", "LVL", 0, 1.5, 0.8, ""], kit[v], () => autosave(), 22));
        vk.appendChild(Knob(["tune", "TUNE", -12, 12, 0, "st"], kit[v], () => autosave(), 22));
        vk.appendChild(Knob(["decay", "DEC", 0.2, 3, 1, "", "log"], kit[v], () => autosave(), 22));
        row.appendChild(vk);
        const steps = el("div", "steps");
        for (let s = 0; s < 16; s++) {
          const i = page * 16 + s, b = el("div", "step");
          const vel = c && c.pattern ? c.pattern.lanes[v][i] : 0;
          if (vel) b.classList.add(vel > 0.8 ? "on" : vel > 0.5 ? "mid" : "lo");
          b.dataset.step = s;
          b.addEventListener("pointerdown", (e) => {
            if (!c || !c.pattern) return;
            const cur = c.pattern.lanes[v][i];
            c.pattern.lanes[v][i] = cur ? 0 : e.shiftKey ? 0.45 : 0.95;
            if (!cur) E.playDrum(ctx, transport.chains[t.id].input, v, ctx.currentTime + 0.005, c.pattern.lanes[v][i], kit);
            drawSteps(); refreshClipCanvas(t, c); autosave();
          });
          steps.appendChild(b);
        }
        row.appendChild(steps);
        seq.appendChild(row);
      }
    }
    drawSteps();
    const pg = bar.querySelector(".pg"); if (pg) pg.addEventListener("change", () => { page = +pg.value; drawSteps(); });
    d.appendChild(seq);
    d._seq = seq; d._page = () => page; d._clip = c;
    return d;
  }
  function refreshClipCanvas(t, c) { const n = document.querySelector(`.clip[data-clip="${c.id}"] canvas`); if (n) drawClip(n, t, c); }

  /** PULSAR-16: wave, filter, envelopes, LFO, glide, patch loading from the Lab, and a note roll. */
  function synthDevice(t) {
    const s = t.devices.synth;
    const inst = isInst(s.instrument);
    const d = device("synth", inst ? `${instLabel(s.instrument).toUpperCase()} · INSTRUMENT` : "PULSAR-16 · SYNTH");
    const wrap = el("div"); wrap.style.cssText = "display:flex;gap:14px";
    const left = el("div");
    if (PI) left.appendChild(instrumentPanel(t));
    if (inst) {
      const held = PI.LIST[s.instrument].held, k = el("div", "knobs"); k.style.maxWidth = "336px"; k.style.gap = "6px";
      for (const p of PI.PARAMS) if (held || !["iatk", "ivib"].includes(p[0])) { if (s[p[0]] == null) s[p[0]] = p[4]; k.appendChild(Knob(p, s, () => autosave())); }
      left.appendChild(k);
      const pb = el("div", "patchbtns"); pb.innerHTML = `<button class="au">▶ test</button>`; pb.querySelector(".au").addEventListener("click", () => audition(t)); left.appendChild(pb);
      wrap.appendChild(left); wrap.appendChild(rollEditor(t)); d.appendChild(wrap); return d;
    }
    const ws = el("div", "wavesel");
    for (const w of E.WAVES) {
      const b = el("button", s.wave === w ? "on" : "", { sawtooth: "SAW", square: "SQR", triangle: "TRI", sine: "SIN", fatsawtooth: "SUPER" }[w]);
      b.addEventListener("click", () => { s.wave = w; ws.querySelectorAll("button").forEach((x) => x.classList.remove("on")); b.classList.add("on"); autosave(); audition(t); });
      ws.appendChild(b);
    }
    left.appendChild(ws);
    const k = el("div", "knobs"); k.style.maxWidth = "336px"; k.style.gap = "6px";
    for (const p of E.SYNTH_PARAMS) k.appendChild(Knob(p, s, () => autosave()));
    left.appendChild(k);
    const pb = el("div", "patchbtns");
    pb.innerHTML = `<select class="pl"><option value="">Load patch from the Lab…</option></select><button class="au">▶ test</button>`;
    for (const j of library.filter((x) => x.patch)) pb.querySelector(".pl").insertAdjacentHTML("beforeend", `<option value="${j.id}">${(j.caption || j.id).slice(0, 34)}${j.focus ? " · " + j.focus : ""}</option>`);
    pb.querySelector(".pl").addEventListener("change", async (e) => {
      if (!e.target.value) return;
      const patch = await (await fetch(`/patch/${e.target.value}.json`)).json();
      E.applyPatch(s, patch); renderRack(); autosave(); audition(t);
    });
    pb.querySelector(".au").addEventListener("click", () => audition(t));
    left.appendChild(pb);
    wrap.appendChild(left);
    wrap.appendChild(rollEditor(t));
    d.appendChild(wrap);
    return d;
  }
  function guitarDevice(t) {
    const g = t.devices.guitar;
    const d = device("guitar", "GUITAR · AMP · " + (E.AMPS[g.amp] ? (g.amp === "highgain" ? "HIGH GAIN" : g.amp.toUpperCase()) : "HIGH GAIN"));
    const wrap = el("div"); wrap.style.cssText = "display:flex;gap:14px";
    const left = el("div");
    const tb = el("div", "wavesel");
    for (const tu of Object.keys(E.TUNINGS)) {
      const b = el("button", g.tuning === tu ? "on" : "", tu.toUpperCase());
      b.addEventListener("click", () => {
        const shift = E.TUNINGS[tu] - E.TUNINGS[g.tuning]; g.tuning = tu;
        void shift; // pitches stay; anything below the new lowest string moves up an octave
        for (const c of t.clips) if (c.pattern) c.pattern.notes.forEach((n) => { while (n.note < E.TUNINGS[tu]) n.note += 12; });
        renderRack(); renderHeads(); autosave();
      });
      tb.appendChild(b);
    }
    const ab = el("div", "wavesel");
    for (const a of Object.keys(E.AMPS)) {
      const b = el("button", (g.amp || "highgain") === a ? "on" : "", a === "highgain" ? "HI-GAIN" : a.toUpperCase());
      b.addEventListener("click", () => { Object.assign(g, E.AMPS[a]); g.amp = a; delete g.curve; transport.sync(P, buffers); renderRack(); autosave(); E.playGuitar(ctx, transport.chains[t.id].ampIn, g, E.TUNINGS[g.tuning] + 4, ctx.currentTime + 0.05, 0.6, { shape: a === "acoustic" || a === "clean" ? "major" : "power", accent: true }); });
      ab.appendChild(b);
    }
    const dbl = el("button", g.double ? "on" : "", "DOUBLE L/R"); dbl.title = "Double-track: two takes panned hard left and right";
    dbl.addEventListener("click", () => { g.double = !g.double; dbl.classList.toggle("on", g.double); autosave(); });
    tb.appendChild(dbl);
    left.appendChild(tb); left.appendChild(ab);
    const k = el("div", "knobs"); k.style.maxWidth = "300px"; k.style.gap = "6px";
    for (const p of E.GUITAR_PARAMS) k.appendChild(Knob(p, g, () => { transport.sync(P, buffers); autosave(); }));
    left.appendChild(k);
    const row = el("div", "patchbtns");
    row.innerHTML = `<select class="rs">${E.RIFF_CATEGORIES.map((c) => `<optgroup label="${c}">${E.RIFFS.filter((r) => E.RIFF_LIBRARY[r].cat === c).map((r) => `<option ${r === $("#rstyle").value ? "selected" : ""}>${r}</option>`).join("")}</optgroup>`).join("")}</select><button class="rg">New riff</button><button class="au">▶ test</button>`;
    row.querySelector(".rg").addEventListener("click", () => { genGuitar({ style: row.querySelector(".rs").value, track: t }); changed(true); });
    row.querySelector(".au").addEventListener("click", () => { if (ctx.state === "suspended") ctx.resume(); E.playGuitar(ctx, transport.chains[t.id].ampIn, g, E.TUNINGS[g.tuning] + 4, ctx.currentTime + 0.02, 0.6, { power: true, accent: true }); });
    left.appendChild(row);
    wrap.appendChild(left);
    wrap.appendChild(rollEditor(t));
    d.appendChild(wrap);
    return d;
  }
  function audition(t) {
    if (ctx.state === "suspended") ctx.resume();
    const { root } = E.parseKey(P.key);
    if (isInst(t.devices.synth.instrument)) {
      const base = PI.ROLE[t.devices.synth.instrument] === "bass" ? 36 + root : 57 + root, chord = PI.ROLE[t.devices.synth.instrument] === "chords" ? [0, 4, 7] : [0];
      for (const iv of chord) E.synthNote(ctx, transport.chains[t.id].input, t.devices.synth, base + iv, ctx.currentTime + 0.03, 0.9, true, null, 0.6);
      return;
    }
    E.synthNote(ctx, transport.chains[t.id].input, t.devices.synth, 45 + root, ctx.currentTime + 0.01, 0.35, true, null);
  }
  function rollEditor(t) {
    const c = clipOf(t, sel.clip) || t.clips[0];
    const box = el("div");
    if (!c || !c.pattern) { box.appendChild(el("div", "kl", `<span style="color:#7aa">Double-click the lane to make a clip, or Generate groove.</span>`)); return box; }
    const pat = c.pattern, rows = 25, rh = 7, sw = Math.max(8, Math.min(14, 420 / pat.steps));
    const { root } = E.parseKey(P.key);
    const ns = pat.notes.map((n) => n.note);
    const lo = ns.length ? Math.max(0, Math.min(...ns) - 3) : E.bassRoot(root) - 5; // fit the line, two octaves of room
    const cv = el("canvas", "roll"); const W = pat.steps * sw, H = rows * rh, dpr = devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + "px"; cv.style.height = H + "px";
    const gtr = t.kind === "guitar";
    box.appendChild(el("div", "seqbar", `<span class="lbl">${(c.name || "LINE").toUpperCase()} · click to add/remove · ${gtr ? "plain = palm-muted chug · shift: open · alt: power chord" : "shift: accent · alt: slide"}</span>`));
    box.appendChild(cv);
    const draw = () => {
      const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
      for (let r = 0; r < rows; r++) { const pc = (lo + r - root + 1200) % 12; g.fillStyle = pc === 0 ? "#173238" : [1, 3, 6, 8, 10].includes((lo + r) % 12) ? "#0a1012" : "#0f181b"; g.fillRect(0, H - (r + 1) * rh, W, rh - 1); }
      for (let s = 0; s <= pat.steps; s += 4) { g.fillStyle = s % 16 === 0 ? "#3a5a62" : "#1e3035"; g.fillRect(s * sw, 0, 1, H); }
      for (const n of pat.notes) {
        const r = n.note - lo; if (r < 0 || r >= rows) continue;
        g.fillStyle = n.mute ? "#3f8fa3" : n.power ? "#ff6a3d" : n.accent ? "#ffd84a" : "#6fe3ff"; g.fillRect(n.step * sw + 1, H - (r + 1) * rh, Math.max(3, n.len * sw - 2), rh - 1);
        if (n.slide) { g.fillStyle = "#ff6a3d"; g.fillRect(n.step * sw + 1, H - (r + 1) * rh, 3, rh - 1); }
      }
    };
    cv.addEventListener("pointerdown", (e) => {
      const step = Math.floor(e.offsetX / sw), note = lo + (rows - 1 - Math.floor(e.offsetY / rh));
      const hit = pat.notes.find((n) => n.note === note && step >= n.step && step < n.step + n.len);
      if (hit) pat.notes = pat.notes.filter((n) => n !== hit);
      else {
        if (gtr || !t.devices.synth.poly) pat.notes = pat.notes.filter((n) => !(n.step === step));
        const nn = gtr ? { step, len: e.altKey ? 2 : 1, note, accent: e.shiftKey || e.altKey, mute: !e.shiftKey && !e.altKey, power: e.altKey } : { step, len: 1, note, accent: e.shiftKey, slide: e.altKey };
        pat.notes.push(nn);
        pat.notes.sort((a, b) => a.step - b.step);
        if (gtr) E.playGuitar(ctx, transport.chains[t.id].ampIn, t.devices.guitar, note, ctx.currentTime + 0.01, 0.25, nn);
        else E.synthNote(ctx, transport.chains[t.id].input, t.devices.synth, note, ctx.currentTime + 0.01, 0.2, e.shiftKey, null);
      }
      draw(); refreshClipCanvas(t, c); autosave();
    });
    draw();
    return box;
  }

  function selectTrack(id, keepFocus) {
    if (sel.track === id) return;
    sel = { track: id, clip: null };
    renderHeads(); highlightClips(); renderRack();
  }

  // ---------- transport ----------
  function seek(beat) {
    const was = transport.playing;
    if (was) transport.stop(false);
    transport.position = Math.max(0, beat);
    if (was) transport.play(transport.position);
    positionPlayhead();
  }
  async function togglePlay() {
    if (ctx.state === "suspended") await ctx.resume();
    if (transport.playing) { transport.stop(true); $("#play").classList.remove("on"); $("#play").textContent = "▶"; lufsHist.length = 0; $("#lufsread").textContent = "— LUFS"; $("#lufsread").className = "grread"; return; }
    const pending = allSrcs().filter((s) => !buffers[s]);
    await Promise.allSettled(pending.map(loadBuffer));
    transport.sync(P, buffers);
    let from = transport.position;
    if (P.loop.on && (from < P.loop.start || from >= P.loop.end)) from = P.loop.start;
    transport.play(from);
    $("#play").classList.add("on"); $("#play").textContent = "■";
  }
  function positionPlayhead() {
    const b = transport.beatNow();
    $("#playhead").style.left = b * pxPerBeat + "px";
    const bar = Math.floor(b / 4) + 1, beat = Math.floor(b % 4) + 1, six = Math.floor((b * 4) % 4) + 1;
    $("#pos").textContent = `${bar}.${beat}.${six}`;
    return b;
  }
  function frame() {
    const b = positionPlayhead();
    if (transport.playing) {
      const sc = $("#lanescroll"), x = b * pxPerBeat;
      if (x > sc.scrollLeft + sc.clientWidth - 40 || x < sc.scrollLeft) sc.scrollLeft = Math.max(0, x - 80);
      const kit = document.querySelector(".d-kit");
      if (kit && kit._clip) {
        const c = kit._clip, local = Math.floor((b - c.start) * SPB);
        const inClip = local >= 0 && b < c.start + c.length, step = inClip ? local % c.pattern.steps : -1;
        kit._seq.querySelectorAll(".seqrow").forEach((row) => row.querySelectorAll(".step").forEach((s, i) => s.classList.toggle("cur", step === kit._page() * 16 + i)));
      }
    }
    for (const h of document.querySelectorAll(".head")) {
      const ch = transport.chains[h._track]; if (!ch) continue;
      const lv = transport.level(ch.meter); h._vu.style.width = Math.min(100, lv * 110) + "%";
      if (lv >= 0.99 && !clipLatch[h._track]) { clipLatch[h._track] = true; h._led.classList.add("on"); }
    }
    monitorMaster();
    const mm = $("#mastermeter").getContext("2d"), lv = Math.min(1, transport.level());
    mm.clearRect(0, 0, 14, 44); mm.fillStyle = lv > 0.95 ? "#ff7a7a" : lv > 0.7 ? "#ffcf4a" : "#41e0a3"; mm.fillRect(2, 44 - lv * 44, 10, lv * 44);
    requestAnimationFrame(frame);
  }

  // ---------- live level monitoring + ear guard ----------
  function rmsOf(analyser) {
    const d = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(d);
    let s = 0; for (const v of d) s += v * v; return 10 * Math.log10(s / d.length + 1e-12);
  }
  function monitorMaster() {
    const m = transport.master;
    const pre = transport.level(m.preMeter);
    if (pre > 1.0 || transport.level() >= 0.99) $("#cliplight").classList.add("on");
    if (m.kMeters) { // short-term loudness (3 s window of ≈ 340 ms K-weighted blocks), channels summed per BS.1770
      const d = lufsBuf || (lufsBuf = new Float32Array(16384)); let e = 0;
      for (const an of m.kMeters) { an.getFloatTimeDomainData(d); let s2 = 0; for (let i = 0; i < d.length; i += 2) s2 += d[i] * d[i]; e += (2 * s2) / d.length; }
      const now0 = performance.now(); lufsHist.push([now0, e]); while (lufsHist.length && now0 - lufsHist[0][0] > 3000) lufsHist.shift();
      const st = -0.691 + 10 * Math.log10(lufsHist.reduce((p, x) => p + x[1], 0) / lufsHist.length + 1e-12);
      const lr = $("#lufsread"); if (lr) { lr.textContent = transport.playing && st > -60 ? `${st.toFixed(1)} LUFS` : "— LUFS"; lr.className = "grread" + (st > -7 ? " bad" : st > -10 ? " hot" : ""); }
    }
    const gr = m.limiter.reduction || 0; // negative dB
    const g = $("#grread"); g.textContent = "LIM " + gr.toFixed(1); g.className = "grread" + (gr < -6 ? " bad" : gr < -3 ? " hot" : "");
    // ear guard: short-term loudness of the program (before the guard stage)
    const now = performance.now(), r = rmsOf(m.meter);
    guard.rms = guard.rms * 0.94 + r * 0.06; // ≈ 300 ms average, so single drum hits don't trip it
    if (!guard.on) return;
    if (!guard.firing && (guard.rms > -4.5 || r > -1.5)) {
      guard.firing = true; m.guard.gain.setTargetAtTime(0.28, ctx.currentTime, 0.02); // ≈ −11 dB, fast
      $("#earguard").classList.add("firing"); say("ear guard: the output got painfully loud, so it's turned down 11 dB — run LEVELS → Scan to find why", true);
    } else if (guard.firing) {
      if (guard.rms < -12) { if (!guard.quietSince) guard.quietSince = now; } else guard.quietSince = 0;
      if (guard.quietSince && now - guard.quietSince > 2500) releaseGuard();
    }
  }
  function releaseGuard() {
    guard.firing = false; guard.quietSince = 0; transport.master.guard.gain.setTargetAtTime(1, ctx.currentTime, 0.3);
    $("#earguard").classList.remove("firing");
  }

  // ---------- groove generator ----------
  const gopts = { density: 0.6, complexity: 0.4, humanize: 0.3 };
  const mopts = { density: 0.5 };
  function grooveOpts() {
    return { style: $("#gstyle").value, bars: +$("#gbars").value, fill: $("#gfill").checked, key: P.key, seed: Math.floor(Math.random() * 1e9), ...gopts };
  }
  function findOrMake(kind, name) {
    const s = trackOf(sel.track);
    if (s && s.kind === kind) return s;
    return P.tracks.find((t) => t.kind === kind) || newTrack(kind, name);
  }
  function placeClip(t, pattern, name) {
    const start = P.loop.on ? P.loop.start : snap(transport.beatNow(), 4);
    const length = pattern.steps / SPB;
    const existing = t.clips.find((c) => Math.abs(c.start - start) < 0.01);
    if (existing) { existing.pattern = pattern; existing.length = length; existing.name = name; return existing; }
    const c = { id: uid(), name, start, length, pattern }; t.clips.push(c); return c;
  }
  $("#ggen").addEventListener("click", () => {
    const o = grooveOpts(), st = E.STYLES[o.style];
    const hasAudio = P.tracks.some((t) => t.kind === "audio" && t.clips.length);
    if (!hasAudio) { P.bpm = st.bpm; P.swing = st.swing; $("#bpm").value = P.bpm; swingKnob.redraw(); }
    const { dt, dc, drums } = genDrums(o.style, o.bars);
    if ($("#gbass").checked) genBass({ style: o.style });
    if (!P.loop.on || P.loop.end - P.loop.start < drums.steps / SPB) fitLoop(Math.max(drums.steps / SPB, P.harmony ? P.harmony.steps / SPB : 0));
    sel = { track: dt.id, clip: dc.id };
    changed(true);
    if (!transport.playing) togglePlay();
  });
  $("#gmut").addEventListener("click", () => {
    let t = trackOf(sel.track);
    if (!t || t.kind !== "drums") t = P.tracks.find((x) => x.kind === "drums");
    const c = clipOf(t, sel.clip) || (t && t.clips[0]);
    if (!c) { setStatus("#acestatus", "make a drum clip first (Generate groove)", true); return; }
    c.pattern = E.mutateDrums(c.pattern, 0.8, Math.floor(Math.random() * 1e9));
    changed(true);
  });

  // ---------- ACE Music (audio grooves through the Lab's /generate) ----------
  let aceSid = null, aceSince = 0;
  function setStatus(sel_, text, err) { const n = $(sel_); n.textContent = text; n.className = "status" + (err ? " err" : ""); }
  async function checkAce() {
    try {
      const d = await (await fetch("/ace/status")).json(), p = $("#acestate");
      const ready = d.available && d.readiness === "ready";
      p.className = "pill " + (ready ? "ok" : d.available ? "" : "bad"); p.textContent = !d.available ? "offline" : ready ? (d.busy ? "busy" : "ready") : d.readiness || "loading";
      p.title = d.error || "";
      $("#acegen").disabled = !ready;
      if (d.available && !ready) setTimeout(checkAce, 4000);
    } catch (e) { $("#acestate").className = "pill bad"; $("#acestate").textContent = "offline"; }
  }
  $("#acegen").addEventListener("click", async () => {
    const style = $("#gstyle").value, bars = +$("#acebars").value, extra = $("#acecaption").value.trim();
    const caption = `${style} groove, ${P.bpm} bpm, ${P.key}, drums and bassline loop, steady tempo, instrumental, no vocals${extra ? ". " + extra : ""}`;
    const duration = Math.max(10, (bars * 4 * 60) / P.bpm);
    $("#acegen").disabled = true; setStatus("#acestatus", "starting ACE…");
    try {
      const r = await fetch("/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ caption, instrumental: true, duration, bpm: P.bpm, keyscale: P.key, score: false }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
      aceSid = d.sid; aceSince = 0; pollAce(caption);
    } catch (e) { setStatus("#acestatus", "error: " + e.message, true); $("#acegen").disabled = false; }
  });
  async function pollAce(caption) {
    try {
      const r = await fetch(`/generate/${aceSid}?since=${aceSince}`), d = await r.json();
      if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
      aceSince = d.next;
      setStatus("#acestatus", [d.status, d.stage && "stage " + d.stage, d.audio_seconds && d.audio_seconds + "s ready"].filter(Boolean).join(" · "));
      if (d.status === "complete") return aceDone(caption);
      if (d.status === "failed" || d.status === "stopped") { setStatus("#acestatus", "ACE " + d.status, true); $("#acegen").disabled = false; return; }
    } catch (e) { setStatus("#acestatus", "waiting on ACE (" + e.message + ")"); }
    setTimeout(() => pollAce(caption), 1500);
  }
  async function aceDone(caption) {
    const at = P.loop.on ? P.loop.start : snap(transport.beatNow(), 4), style = $("#gstyle").value;
    try {
      if ($("#acestems").checked) {
        setStatus("#acestatus", "splitting into stems (Demucs)…");
        const r = await fetch(`/generate/${aceSid}/separate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ caption }) });
        const d = await r.json(); if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
        for (const [name, url] of Object.entries(d.stems)) await addAudioClip(url, `ACE ${style} · ${name}`, STEM_COLORS[name], null, at);
        loadLibrary();
      } else await addAudioClip(`/generate/${aceSid}/audio.wav`, `ACE ${style}`, STEM_COLORS.mix, null, at);
      setStatus("#acestatus", "added at bar " + (at / 4 + 1));
    } catch (e) { setStatus("#acestatus", "error: " + e.message, true); }
    $("#acegen").disabled = false;
  }


  // ---------- generators for every stage ----------
  const GENRES = {
    house: { style: "house", mood: "uplifting", rhythm: "stabs", chordSound: "keys", lead: "pluck", density: 0.45 },
    techno: { style: "techno", mood: "dark", rhythm: "pulse", chordSound: "pluck", lead: "lead", density: 0.3 },
    hiphop: { style: "hiphop", mood: "emotional", rhythm: "pad", chordSound: "keys", lead: "pluck", density: 0.35 },
    trap: { style: "trap", mood: "dark", rhythm: "arp", chordSound: "pluck", lead: "lead", density: 0.4 },
    dnb: { style: "dnb", mood: "emotional", rhythm: "pad", chordSound: "pad", lead: "lead", density: 0.5 },
    dubstep: { style: "dubstep", mood: "dark", rhythm: "pad", chordSound: "pad", lead: "lead", density: 0.4 },
    riddim: { style: "riddim", mood: "tense", rhythm: "pad", chordSound: "pad", lead: "pluck", density: 0.3 },
    electro: { style: "electro", mood: "tense", rhythm: "pulse", chordSound: "pluck", lead: "lead", density: 0.45 },
    breakbeat: { style: "breakbeat", mood: "dreamy", rhythm: "pad", chordSound: "pad", lead: "pluck", density: 0.5 },
    industrial: { style: "industrial", mood: "dark", rhythm: "pulse", chordSound: "pad", lead: "lead", density: 0.35, guitar: "industrial" },
    darktechno: { style: "darktechno", mood: "dark", rhythm: "pulse", chordSound: "pluck", lead: "pluck", density: 0.3, guitar: "darktechno" },
  };
  /** Several genres into one recipe: the first leads (mood, bass, kit), the others bend it. */
  function blendGenres(list) {
    const gs = list.map((g) => GENRES[g]).filter(Boolean);
    if (gs.length <= 1) return { ...(gs[0] || GENRES.house), styles: [(gs[0] || GENRES.house).style] };
    return {
      style: gs[0].style, styles: gs.map((g) => g.style), mood: gs[0].mood,
      rhythm: gs[1].rhythm, chordSound: gs[0].chordSound, lead: gs[gs.length - 1].lead,
      density: gs.reduce((a, g) => a + g.density, 0) / gs.length,
      guitar: (gs.find((g) => g.guitar) || {}).guitar,
    };
  }
  const selectedGenres = () => [...document.querySelectorAll("#sgenres .chip.on")].map((c) => c.dataset.g);
  const ropts = { density: 0.6, palm: 0.6 };
  const RIFF_FX = { // space that suits each style (delay/reverb), applied when it's generated
    surf: { reverb: [0.45, 2.2] }, indiearp: { delay: [0.25, 0.75, 0.45], reverb: [0.2, 2.5] }, emotwinkle: { delay: [0.18, 0.5, 0.35], reverb: [0.2, 2] },
    postrock: { delay: [0.3, 0.75, 0.55], reverb: [0.35, 4] }, shoegaze: { reverb: [0.5, 4.5], delay: [0.2, 0.75, 0.5] }, darktechno: { delay: [0.3, 0.75, 0.55], reverb: [0.25, 3] },
    trapguitar: { reverb: [0.25, 2.5] }, melodiclead: { delay: [0.2, 0.75, 0.4], reverb: [0.2, 2.5] }, pentalead: { delay: [0.15, 0.75, 0.3], reverb: [0.15, 2] },
    harmonylead: { delay: [0.12, 0.75, 0.3] }, lofi: { reverb: [0.25, 1.8] }, folk: { reverb: [0.15, 1.6] }, flamenco: { reverb: [0.18, 1.6] }, bossa: { reverb: [0.15, 1.6] },
    doom: { reverb: [0.2, 3] }, reggae: { delay: [0.15, 0.5, 0.3] },
  };
  function genGuitar(o = {}) {
    let t = o.track || P.tracks.find((x) => x.kind === "guitar");
    if (!t) t = newTrack("guitar", "Guitar");
    const g = t.devices.guitar, style = E.RIFF_LIBRARY[o.style] ? o.style : $("#rstyle").value, lib = E.RIFF_LIBRARY[style];
    const auto = o.auto ?? $("#rauto").checked;
    const amp = o.amp || (auto ? lib.amp : $("#ramp").value), tuning = o.tuning || (auto ? lib.tuning : $("#rtuning").value);
    if (E.AMPS[amp]) { Object.assign(g, E.AMPS[amp]); g.amp = amp; delete g.curve; }
    if (E.TUNINGS[tuning] != null) g.tuning = tuning;
    g.double = !["folk", "flamenco", "bossa", "jazzcomp", "walking", "chicken", "funk"].includes(style) || lib.cat === "Metal";
    for (const k of ["gain", "palm", "mids", "presence", "tone", "tight"]) if (o[k] != null) g[k] = o[k];
    $("#ramp").value = g.amp; $("#rtuning").value = g.tuning;
    const fx = RIFF_FX[style] || {}, d = t.devices;
    if (fx.delay) Object.assign(d.delay, { on: true, mix: fx.delay[0], time: fx.delay[1], feedback: fx.delay[2] }); else if (lib.cat === "Metal") d.delay.on = false;
    if (fx.reverb) Object.assign(d.reverb, { on: true, mix: fx.reverb[0], size: fx.reverb[1] }); else Object.assign(d.reverb, { on: true, mix: 0.08, size: 1.2 });
    const follow = o.follow ?? $("#rfollow").checked;
    const pat = E.generateRiff({ style, tuning: g.tuning, key: P.key, seed: seed(), density: o.density ?? ropts.density, palm: o.palm ?? ropts.palm, bars: o.bars || +$("#rbars").value || 2 }, drumPattern(), follow ? P.harmony : null);
    placeClip(t, pat, style);
    say(`${style} riff · ${lib.about} · ${g.amp} amp, ${g.tuning}`);
    return t;
  }

  const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII"];
  const say = (text, err) => setStatus("#acestatus", text, err);
  const seed = () => Math.floor(Math.random() * 1e9);
  const loopStart = () => (P.loop.on ? P.loop.start : snap(transport.beatNow(), 4));
  function roleOf(t) {
    if (t.kind !== "synth") return t.kind; // drums, guitar, fx, audio
    if (t.devices.synth.role) return t.devices.synth.role;
    return /bass|wobble|sub/i.test(t.name) ? "bass" : /chord|pad|keys|stab/i.test(t.name) ? "chords" : "lead";
  }
  function synthFor(role, name, sound) {
    let t = P.tracks.find((x) => x.kind === "synth" && roleOf(x) === role);
    if (!t) {
      t = newTrack("synth", name);
      t.devices.synth.role = role;
      Object.assign(t.devices.synth, E.randomPatch(sound || (role === "chords" ? "pad" : role), seed()) || {});
    }
    t.devices.synth.role = role;
    t.devices.synth.poly = role === "chords";
    return t;
  }
  function fitLoop(beats) {
    const start = loopStart();
    P.loop = { on: true, start, end: start + beats };
    $("#loopbtn").classList.add("on");
  }
  function drumPattern() {
    const t = P.tracks.find((x) => x.kind === "drums"), c = t && (t.clips.find((c) => Math.abs(c.start - loopStart()) < 0.01) || t.clips[0]);
    return c && c.pattern;
  }

  function genChords(o = {}) {
    const mood = o.mood || $("#cmood").value, rhythm = o.rhythm || $("#crhythm").value, sound = o.sound || $("#csound").value;
    const h = E.generateChords({ key: P.key, mood: o.progression ? (E.parseKey(P.key).minor ? "emotional" : "uplifting") : mood, progression: o.progression || undefined, rhythm, barsPerChord: o.barsPerChord || +$("#cbars").value, sevenths: o.sevenths ?? ($("#c7").checked || undefined), seed: seed() });
    P.harmony = { steps: h.steps, chords: h.chords };
    const t = synthFor("chords", "Chords", isInst(sound) ? "keys" : sound);
    setInstrument(t, isInst(sound) ? sound : "synth");
    if (o.newSound && !isInst(sound)) Object.assign(t.devices.synth, E.randomPatch(sound, seed()));
    if (sound === "pad") { t.devices.reverb.on = true; t.devices.reverb.mix = 0.3; t.devices.filter.on = true; t.devices.filter.type = 1; t.devices.filter.cutoff = 180; }
    placeClip(t, { steps: h.steps, notes: h.notes }, mood + " " + rhythm);
    fitLoop(h.steps / SPB);
    $("#chordnames").textContent = h.chords.map((c) => ROMAN[c.degree % 7] + " " + E.NOTE_NAMES[c.root]).join(" · ");
    return t;
  }
  function genMelody(o = {}) {
    if (!P.harmony) genChords({ mood: $("#cmood").value });
    const sound = o.sound || $("#msound").value;
    const m = E.generateMelody({ key: P.key, density: o.density ?? mopts.density, seed: seed() }, P.harmony);
    const t = synthFor("lead", "Lead", isInst(sound) ? "lead" : sound);
    setInstrument(t, isInst(sound) ? sound : "synth");
    if (!isInst(sound) && (sound === "lead" || o.newSound)) { t.devices.delay.on = true; t.devices.delay.mix = 0.18; }
    placeClip(t, m, "melody");
    return t;
  }
  function genBass(o = {}) {
    const style = o.style || $("#bstyle").value;
    const drums = drumPattern() || E.generateDrums({ style, bars: 2, seed: seed() });
    const b = E.generateBass({ style, key: P.key, seed: seed(), density: gopts.density, complexity: gopts.complexity }, drums, P.harmony);
    const t = synthFor("bass", E.STYLES[style].bass === "wobble" ? "Wobble bass" : "Bass", "bass");
    if (E.STYLES[style].bass === "wobble" && (o.newSound || $("#bsound").value === "new" || !t.clips.length))
      Object.assign(t.devices.synth, { wave: "fatsawtooth", cutoff: 320, reso: 8, egInt: 0.6, attack: 0.005, decay: 0.4, sustain: 0.9, release: 0.12, detune: 14, drive: 0.35, rate: (P.bpm / 60) * 2, depth: 0.85, glide: 0.04 });
    else if (o.newSound || $("#bsound").value === "new") Object.assign(t.devices.synth, E.randomPatch("bass", seed()));
    if ($("#bsound").value === "upright") setInstrument(t, "upright"); else if ($("#bsound").value === "synth" || $("#bsound").value === "new") setInstrument(t, "synth");
    placeClip(t, b, style + " bass");
    return t;
  }
  function genDrums(style, bars, blend) {
    const o = { ...grooveOpts(), style: style || $("#gstyle").value, bars: bars || +$("#gbars").value, blend: blend || null };
    const st = E.STYLES[o.style], drums = E.generateDrums(o);
    const dt = findOrMake("drums", "Drums");
    const kitChoice = $("#gkit").value;
    dt.devices.kit.model = kitChoice === "auto" ? st.kit || "pulsar" : kitChoice;
    if (dt.devices.kit.model === "dubstep") { dt.devices.reverb.on = true; dt.devices.reverb.mix = Math.max(dt.devices.reverb.mix, 0.12); dt.devices.reverb.size = 1.6; }
    const dc = placeClip(dt, drums, blend ? blend.join("×") : o.style);
    lastGroove = { drums, bass: null };
    return { dt, dc, drums };
  }
  function newPatch(variation) {
    const t = trackOf(sel.track);
    if (!t || t.kind !== "synth") { say("select a PULSAR-16 track first", true); return; }
    const s_ = t.devices.synth;
    if (variation) {
      for (const p of E.SYNTH_PARAMS) { const [k, , min, max] = p; s_[k] = E.clamp(s_[k] * (0.85 + Math.random() * 0.3), min, max); }
    } else { const role = $("#prole").value; Object.assign(s_, E.randomPatch(role, seed())); if (role === "pad" || role === "keys") s_.poly = true; }
    renderRack(); autosave(); audition(t);
  }

  // Song structure: [name, bars]; which elements play in each part.
  const FORMS = {
    short: [["Intro", 4], ["Build", 4], ["Drop", 8], ["Outro", 4]],
    medium: [["Intro", 8], ["Build", 8], ["Drop", 16], ["Break", 8], ["Build 2", 4], ["Drop 2", 16], ["Outro", 8]],
    long: [["Intro", 8], ["Verse", 16], ["Build", 8], ["Drop", 16], ["Break", 16], ["Build 2", 8], ["Drop 2", 16], ["Outro", 8]],
  };
  const PARTS = {
    Intro: { drums: "light", bass: false, chords: true, lead: false, guitar: false },
    Verse: { drums: "groove", bass: true, chords: true, lead: false, guitar: true },
    Build: { drums: "build", bass: false, chords: true, lead: true, guitar: true },
    Drop: { drums: "full", bass: true, chords: true, lead: true, guitar: true },
    Break: { drums: null, bass: false, chords: true, lead: true, guitar: false },
    Outro: { drums: "light", bass: false, chords: true, lead: false, guitar: false },
  };
  // song-form names map onto the same parts
  Object.assign(PARTS, { Chorus: PARTS.Drop, Hook: PARTS.Drop, Pre: PARTS.Build, Bridge: PARTS.Break });
  function drumVariant(pat, kind, steps) {
    const out = { steps, lanes: {}, ratchet: kind === "full" ? pat.ratchet : 0 };
    for (const v of E.DRUM_VOICES) out.lanes[v] = new Array(steps).fill(0).map((_, i) => pat.lanes[v][i % pat.steps]);
    const keep = { light: ["kick", "chat", "ohat"], groove: ["kick", "snare", "clap", "chat"] }[kind];
    if (keep) for (const v of E.DRUM_VOICES) if (!keep.includes(v)) out.lanes[v].fill(0);
    if (kind === "build") { // kick on quarters, snare roll speeding up: quarters → 8ths → 16ths
      for (const v of E.DRUM_VOICES) out.lanes[v].fill(0);
      for (let i = 0; i < steps; i += 4) out.lanes.kick[i] = 1;
      for (let i = 0; i < steps; i++) {
        const prog = i / steps, every = prog < 0.5 ? 4 : prog < 0.75 ? 2 : 1;
        if (i % every === 0) out.lanes.snare[i] = 0.35 + prog * 0.6;
        if (i % 2 === 0) out.lanes.chat[i] = 0.6;
      }
    }
    return out;
  }
  function arrangeSong(length, withFx, customForm) {
    const form = customForm && customForm.length ? customForm : FORMS[length || $("#alen").value];
    const groove = {}; // role -> pattern of the current loop
    for (const t of P.tracks) {
      if (t.kind === "audio" || t.kind === "fx") continue;
      const c = t.clips.find((c) => Math.abs(c.start - loopStart()) < 0.01) || t.clips[0];
      if (c && c.pattern) groove[t.id] = c.pattern;
    }
    if (!Object.keys(groove).length) { say("make a loop first (chords, drums or a groove)", true); return false; }
    P.sections = [];
    let at = 0;
    for (const [name, bars] of form) { P.sections.push({ name, start: at, length: bars * 4 }); at += bars * 4; }
    for (const t of P.tracks) {
      const pat = groove[t.id]; if (!pat) continue;
      const role = roleOf(t);
      t.clips = [];
      for (const sec of P.sections) {
        const part = PARTS[sec.name.split(" ")[0]] || PARTS.Drop;
        const steps = sec.length * SPB;
        if (t.kind === "drums") {
          if (!part.drums) continue;
          const v = drumVariant(pat, part.drums, part.drums === "full" || part.drums === "light" || part.drums === "groove" ? pat.steps : steps);
          t.clips.push({ id: uid(), name: `${sec.name} · ${part.drums}`, start: sec.start, length: sec.length, pattern: v });
        } else {
          const on = role === "bass" ? part.bass : role === "chords" ? part.chords : role === "guitar" ? part.guitar : part.lead;
          if (on) t.clips.push({ id: uid(), name: sec.name, start: sec.start, length: sec.length, pattern: JSON.parse(JSON.stringify(pat)) });
        }
      }
    }
    if (withFx ?? $("#afx").checked) addTransitions();
    P.loop.on = false; $("#loopbtn").classList.remove("on");
    transport.position = 0;
    // zoom so the whole song fits the arrangement
    pxPerBeat = E.clamp(Math.floor(($("#lanescroll").clientWidth - 30) / at), 3, 22); $("#zoom").value = pxPerBeat;
    changed(true);
    say(`arranged: ${form.map((f) => f[0]).join(" → ")} · ${at / 4} bars`);
    return true;
  }
  function addTransitions() {
    if (!P.sections || !P.sections.length) { say("arrange the song first, or add effects at the playhead", true); return; }
    let t = P.tracks.find((x) => x.kind === "fx") || newTrack("fx", "FX");
    t.clips = [];
    for (const sec of P.sections) {
      const kind = sec.name.split(" ")[0];
      if (kind === "Drop" || kind === "Chorus" || kind === "Hook") {
        if (sec.start >= 8) t.clips.push({ id: uid(), name: "riser", fx: "riser", start: sec.start - 8, length: 8 });
        t.clips.push({ id: uid(), name: "impact", fx: "impact", start: sec.start, length: 4 });
      }
      if (kind === "Break") t.clips.push({ id: uid(), name: "downlifter", fx: "downlifter", start: sec.start, length: 8 });
    }
    changed(true);
  }
  function addFxAtPlayhead() {
    const t = P.tracks.find((x) => x.kind === "fx") || newTrack("fx", "FX"), type = $("#fxtype").value, beats = +$("#fxbars").value * 4;
    t.clips.push({ id: uid(), name: type, fx: type, start: snap(transport.beatNow(), 4), length: type === "impact" ? 4 : beats });
    changed(true);
  }

  // Loop-song tracks: the role is stored when the song is built; older projects are recognised by track name.
  const LOOP_NAMES = { "drums loop": "drums", "bass loop": "bass", "keys loop": "harmony", "lead loop": "lead", "vocal loop": "vocal", "fx loop": "fx" };
  function loopRoleOf(t) { return t.kind === "audio" ? t.loopRole || LOOP_NAMES[t.name.toLowerCase()] || null : null; }
  // A mix for recorded loops by role: rumble and mud out of everything that isn't bass, the bass narrowed and
  // controlled, drums glued, harmony and lead lifted out of the low mids. Width and ducking are set in autoMix.
  function loopMix(t, lr) {
    const d = t.devices, tone = t.loopTone; // tone: the loop's own 63-vs-250 Hz and 8 kHz-vs-pink levels, measured when built
    d.reverb.on = false; d.delay.on = false; d.comp.on = false; d.filter.on = false;
    if (lr === "drums") {
      Object.assign(d.channel, { volume: 0.82, pan: 0 });
      Object.assign(d.filter, { on: true, type: 1, cutoff: 30, reso: 0.7 });
      Object.assign(d.eq, { on: true, low: 0, mid: -2, midf: 400, high: 3 });
      Object.assign(d.comp, { on: true, threshold: -18, ratio: 3, attack: 0.02, release: 0.12, makeup: 2 });
      if (tone) d.eq.high = +E.clamp(3 + (-4 - tone.top) * 0.6, 2, 8).toFixed(1); // hats carry the top: lift dark drum loops more
    } else if (lr === "bass") {
      cleanBassTrack(t); d.channel.volume = 0.62; d.eq.low = -2; d.filter.cutoff = 35; // a recorded bass loop already has its weight
      if (tone && tone.sub > 8) { d.eq.low = +E.clamp(-2 - (tone.sub - 8), -12, -2).toFixed(1); if (tone.sub > 12) d.filter.cutoff = 45; } // sub-heavy loop
    } else if (lr === "harmony") {
      Object.assign(d.channel, { volume: 0.55, pan: 0 });
      Object.assign(d.filter, { on: true, type: 1, cutoff: 120, reso: 0.7 });
      Object.assign(d.eq, { on: true, low: 0, mid: -2.5, midf: 500, high: tone ? +E.clamp(2 + (-8 - tone.top) * 0.4, 1, 5).toFixed(1) : 2 });
      Object.assign(d.reverb, { on: true, type: 2, mix: 0.12, size: 2.8, damp: 0.5, width: 1 });
    } else if (lr === "lead") {
      Object.assign(d.channel, { volume: 0.55, pan: 0.1 });
      Object.assign(d.filter, { on: true, type: 1, cutoff: 180, reso: 0.7 });
      Object.assign(d.eq, { on: true, low: 0, mid: -2, midf: 600, high: tone ? +E.clamp(2 + (-8 - tone.top) * 0.4, 1, 5).toFixed(1) : 2 });
      Object.assign(d.reverb, { on: true, type: 1, mix: 0.1, damp: 0.4, width: 1, predelay: 0.02 });
    } else if (lr === "vocal") {
      Object.assign(d.channel, { volume: 0.8, pan: 0 }); vocalChain(t);
    } else if (lr === "fx") {
      Object.assign(d.channel, { volume: 0.5, pan: 0 });
      Object.assign(d.filter, { on: true, type: 1, cutoff: 200, reso: 0.7 });
      Object.assign(d.reverb, { on: true, type: 2, mix: 0.2, size: 4, damp: 0.3, width: 1 });
    }
  }
  function autoMix() {
    const synths = P.tracks.filter((t) => t.kind === "synth").length;
    for (const t of P.tracks) {
      const d = t.devices, role = roleOf(t), name = t.name.toLowerCase();
      d.eq.on = true; d.eq.low = 0; d.eq.mid = 0; d.eq.high = 0;
      if (role === "drums") { Object.assign(d.channel, { volume: 0.9, pan: 0 }); Object.assign(d.comp, { on: true, threshold: -16, ratio: 4, attack: 0.01, release: 0.15, makeup: 2 }); d.eq.low = 1.5; d.eq.high = 1.5; }
      else if (role === "bass") cleanBassTrack(t);
      else if (role === "chords") { Object.assign(d.channel, { volume: synths > 2 ? 0.38 : 0.45, pan: 0 }); Object.assign(d.filter, { on: true, type: 1, cutoff: 220, reso: 0.7 }); Object.assign(d.reverb, { on: true, mix: 0.28, size: 2.5 }); d.eq.mid = -1.5; d.eq.midf = 600; d.eq.high = -2; }
      else if (role === "lead") { Object.assign(d.channel, { volume: 0.42, pan: 0.12 }); Object.assign(d.filter, { on: true, type: 1, cutoff: 250, reso: 0.7 }); Object.assign(d.delay, { on: true, mix: 0.16, time: 0.75, feedback: 0.3 }); Object.assign(d.reverb, { on: true, mix: 0.18 }); d.eq.high = -2; }
      else if (role === "guitar") { Object.assign(d.channel, { volume: 0.62, pan: 0 }); Object.assign(d.comp, { on: true, threshold: -14, ratio: 2.5, attack: 0.01, release: 0.12, makeup: 1 }); d.eq.low = -1.5; d.eq.mid = 1; d.eq.midf = 1800; Object.assign(d.reverb, { on: true, mix: 0.08, size: 1.2 }); }
      else if (role === "fx") { Object.assign(d.channel, { volume: 0.5, pan: 0 }); Object.assign(d.reverb, { on: true, mix: 0.35 }); }
      else if (role === "audio" && loopRoleOf(t)) loopMix(t, loopRoleOf(t));
      else if (role === "audio") {
        const vocal = /vocal/.test(name), bass = /bass/.test(name), drum = /drum/.test(name);
        Object.assign(d.channel, { volume: vocal ? 0.85 : bass ? 0.75 : drum ? 0.8 : 0.65, pan: 0 });
        if (vocal) vocalChain(t);
        else if (!bass && !drum) Object.assign(d.filter, { on: true, type: 1, cutoff: 150 });
      }
    }
    // stereo width for the second and later melodic tracks
    P.tracks.filter((t) => t.kind === "synth" && roleOf(t) === "lead").forEach((t, i) => { t.devices.channel.pan = i % 2 ? -0.18 : 0.15; });
    // studio space: plate on leads and vocals, hall on pads, room on drums; pads wide with mono lows; pump on four-to-the-floor
    const g0 = ($("#sgenre") && $("#sgenre").value) || "";
    const PUMP = ["house", "techno", "electro", "darktechno", "industrial", "trance", "dubstep", "riddim"];
    const loopSongWords = P.tracks.some(loopRoleOf) ? (P.name || "").toLowerCase().split(/\s+/) : null; // loop songs: their own style words
    const pump = loopSongWords ? PUMP.some((g) => loopSongWords.includes(g))
      : PUMP.includes(g0) || P.tracks.some((t) => t.kind === "drums" && /house|techno/.test(t.name.toLowerCase()));
    for (const t of P.tracks) {
      const d = t.devices, role = roleOf(t), vocal = t.kind === "audio" && /vocal/i.test(t.name);
      E.ensureDevices(t);
      d.width.on = false; d.duck.on = false; d.chorus.on = false;
      if (role === "chords") { Object.assign(d.reverb, { type: 2, damp: 0.55, width: 1, size: 3.2 }); Object.assign(d.width, { on: true, width: 1.4, monobass: 180, haas: 0 }); if (pump) Object.assign(d.duck, { on: true, depth: 0.55, release: 0.2, source: 0 }); }
      else if (role === "lead") { Object.assign(d.reverb, { type: 1, damp: 0.4, width: 1, predelay: 0.025 }); Object.assign(d.delay, { mode: 1, mod: 0.15 }); Object.assign(d.width, { on: true, width: 1.15, monobass: 150, haas: 0 }); if (pump) Object.assign(d.duck, { on: true, depth: 0.3, release: 0.16, source: 0 }); }
      else if (role === "bass") { Object.assign(d.width, { on: true, width: 0, monobass: 300, haas: 0 }); if (pump) Object.assign(d.duck, { on: true, depth: 0.7, release: 0.14, source: 0 }); }
      else if (role === "drums") { Object.assign(d.reverb, { on: true, type: 0, size: 0.6, damp: 0.6, width: 0.8, mix: 0.06, predelay: 0 }); }
      else if (role === "guitar") { Object.assign(d.reverb, { type: 0, damp: 0.5 }); }
      else if (role === "fx") { Object.assign(d.reverb, { type: 2, damp: 0.3, size: 4 }); Object.assign(d.width, { on: true, width: 1.6, monobass: 120, haas: 0 }); }
      if (vocal) { Object.assign(d.reverb, { type: 1, damp: 0.5, width: 0.9 }); Object.assign(d.delay, { mode: 1, mod: 0.1 }); }
      const lr = loopRoleOf(t); // loop tracks: no kick track to key from, so ducking follows the beat
      if (lr === "bass") { Object.assign(d.width, { on: true, width: 0, monobass: 300, haas: 0 }); if (pump) Object.assign(d.duck, { on: true, depth: 0.45, release: 0.14, source: 1 }); }
      else if (lr === "harmony") { Object.assign(d.width, { on: true, width: 1.3, monobass: 200, haas: 0 }); if (pump) Object.assign(d.duck, { on: true, depth: 0.35, release: 0.2, source: 1 }); }
      else if (lr === "lead") Object.assign(d.width, { on: true, width: 1.15, monobass: 150, haas: 0 });
      else if (lr === "fx") Object.assign(d.width, { on: true, width: 1.5, monobass: 150, haas: 0 });
      else if (lr === "drums") Object.assign(d.width, { on: true, width: 1, monobass: 120, haas: 0 });
    }
    changed(true);
    say("mixed: levels, pans, EQ, compression and space set per role");
  }
  function flatMix() {
    for (const t of P.tracks) { const fresh = E.newDevices(t.kind); for (const k of [...E.FX_ORDER, "channel"]) t.devices[k] = Object.assign(fresh[k], { mute: t.devices.channel.mute, solo: t.devices.channel.solo }); }
    changed(true); say("mix reset");
  }
  // loudness targets in LUFS (integrated, BS.1770): club ≈ −9, streaming services normalise to ≈ −14, warm ≈ −11
  // tilt: where 63 Hz should sit against 250 Hz, and 8 kHz against pink noise (dB). Auto-master moves the master
  // shelves toward these, within limits, before it sets loudness.
  const TARGETS = { club: { lufs: -9, low: 1.5, high: 1.5, glue: [-12, 2.5], drive: 0.35, tilt: { low: 2, top: -3 } }, stream: { lufs: -14, low: 0.5, high: 1, glue: [-10, 2], drive: 0.1, tilt: { low: 1, top: -3 } }, warm: { lufs: -11, low: 2, high: -1, glue: [-12, 2], drive: 0.25, tilt: { low: 2, top: -5 } } };
  async function autoMaster(targetName) {
    const tg = TARGETS[targetName || $("#mtarget").value], mf = P.masterFx;
    Object.assign(mf.meq, { on: true, low: tg.low, high: tg.high });
    Object.assign(mf.glue, { on: true, threshold: tg.glue[0], ratio: tg.glue[1], attack: 0.02, makeup: 0 });
    Object.assign(mf.maxim, { on: true, drive: tg.drive, gain: 0, ceiling: -1 });
    // the cycle if it's a real stretch of the song (8 bars or more), otherwise the first drop or chorus: a short
    // default cycle over an intro would set loudness and tone from a part with no bass or drums
    const useCycle = P.loop.on && P.loop.end - P.loop.start >= 32;
    const from = useCycle ? P.loop.start : (P.sections.find((s) => /^(Drop|Chorus|Hook)/.test(s.name)) || { start: 0 }).start;
    const to = useCycle ? P.loop.end : Math.min(songEnd(), from + 32);
    say("measuring the mix…");
    const pending = allSrcs().filter((x) => !buffers[x]);
    await Promise.allSettled(pending.map(loadBuffer));
    // measure with the limiter's gain at 0 dB, then set the gain that reaches the target
    let last = null, bal = null;
    const measure = async (withBands) => { const buf = await E.renderOffline(P, buffers, from, to); last = E.loudness(buf, 2.5); if (withBands) bal = E.octaveBands(buf, 2.5); return isFinite(last.lufs) ? last.lufs : -60; };
    // tonal balance: shelve the lows (100 Hz) and the top (6 kHz) toward the target tilt
    Object.assign(mf.meq, { lowf: 100, highf: 6000 });
    // two passes: a shelf moves its neighbouring bands too, so the second pass corrects what the first left over
    let tone = "";
    for (let pass = 0; pass < 2; pass++) {
      await measure(true);
      const b = bal.bands, lowNow = b[63] - b[250], topNow = bal.relPink[8000], tilt = tg.tilt;
      if (!(isFinite(lowNow) && isFinite(topNow) && b[250] > -150)) break;
      const k = pass ? 1 : 0.8; // the first pass is cautious, the second closes the gap
      mf.meq.low = +E.clamp(mf.meq.low + (tilt.low - lowNow) * k, -8, 3).toFixed(1);
      mf.meq.high = +E.clamp(mf.meq.high + (tilt.top - topNow) * k, -3, 6).toFixed(1);
      tone = `; tone: lows ${mf.meq.low >= 0 ? "+" : ""}${mf.meq.low} dB, top ${mf.meq.high >= 0 ? "+" : ""}${mf.meq.high} dB`;
    }
    let lu = await measure();
    mf.maxim.gain = E.clamp(tg.lufs - lu, -18, 14);
    lu = await measure();
    mf.maxim.gain = E.clamp(mf.maxim.gain + (tg.lufs - lu) * 0.9, -18, 14);
    P.lastLoudness = await measure(true); P.lastTruePeak = last.truePeak; P.lastBalance = bal && { low63_250: +(bal.bands[63] - bal.bands[250]).toFixed(1), top8k: +bal.relPink[8000].toFixed(1) };
    transport.sync(P, buffers); autosave();
    if (sel.track === "__master") renderRack();
    say(`mastered for ${targetName || $("#mtarget").value}: ${P.lastLoudness.toFixed(1)} LUFS (target ${tg.lufs}), true peak ${last.truePeak.toFixed(1)} dBTP${tone} — use Bounce → Studio master for a true-peak-safe file`);
  }

  async function writeLyrics() {
    const theme = $("#ltheme").value.trim() || "a night drive through a city that never sleeps";
    $("#lyrgo").disabled = true; say("writing lyrics (local model)…");
    try {
      const r = await fetch("/ai/lyrics", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ theme, mood: $("#smood").value === "auto" ? (GENRES[$("#sgenre").value] || {}).mood : $("#smood").value, genre: $("#sgenre").value, bpm: P.bpm, key: P.key }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
      $("#lyrics").value = d.lyrics; say(`lyrics by ${d.model}`);
    } catch (e) { say("lyrics failed: " + e.message, true); }
    $("#lyrgo").disabled = false;
  }
  /** The song as an ABC score for ACE to sing over: your tempo, key, chord changes (as chord names) and a singable
   *  melody written over them. Rests in the intro and outro (and anywhere there are no chords). */
  function songScore(totalBars, melIn = null, range = null) {
    const h = P.harmony; if (!h) return null;
    const k = E.parseKey(P.key), keyName = E.NOTE_NAMES[k.root] + (k.minor ? "m" : "");
    let mel = melIn || ($("#lusehum") && $("#lusehum").checked && P.vocalMelody && P.vocalMelody.notes.length ? P.vocalMelody : E.generateMelody({ key: P.key, density: 0.32, seed: seed() }, h)); // yours, or one sparse enough to sing
    const rng = range || P.voiceRange;
    if (mel !== P.vocalMelody && rng) { // a written melody moves by octaves into the singer's range
      const mid = (rng.low + rng.high) / 2, med = mel.notes.map((x) => x.note).sort((a, b) => a - b)[Math.floor(mel.notes.length / 2)] || mid;
      const sh = 12 * Math.round((mid - med) / 12); if (sh) mel = { ...mel, notes: mel.notes.map((x) => ({ ...x, note: x.note + sh })) };
    }
    const abcNote = (m) => {
      const pc = m % 12, oct = Math.floor(m / 12) - 1, nm = E.NOTE_NAMES[pc];
      let base = nm[0], acc = nm.length > 1 ? "^" : "="; // every note spelled out, so the key signature can't change it
      if (oct >= 5) { base = base.toLowerCase(); base += "'".repeat(oct - 5); } else base += ",".repeat(Math.max(0, 4 - oct));
      return acc + base;
    };
    const silentAt = (bar) => { const sec = (P.sections || []).find((x) => bar * 4 >= x.start && bar * 4 < x.start + x.length); return sec && /^(Intro|Outro)/.test(sec.name); };
    const lines = [];
    let lastChord = null, bars = [];
    for (let bar = 0; bar < totalBars; bar++) {
      let out = "", s = 0;
      const sing = !silentAt(bar);
      while (s < 16) {
        const step = bar * 16 + s, ch = E.chordAt(h, step);
        const name = ch ? E.NOTE_NAMES[ch.root] + (((ch.tones[1] - ch.root + 12) % 12) === 3 ? "m" : "") : null;
        const chordMark = name && name !== lastChord ? `"${name}"` : ""; if (name) lastChord = name;
        const loc = (st) => (((st - (mel.start || 0) * SPB) % mel.steps) + mel.steps) % mel.steps; // a hummed line repeats from where you hummed it
        const local = loc(step), n = sing ? mel.notes.find((x) => x.step === local) : null;
        // next event inside this bar: a note start or a chord change
        let len = 1;
        while (s + len < 16) {
          const st = bar * 16 + s + len, c2 = E.chordAt(h, st), nm2 = c2 ? E.NOTE_NAMES[c2.root] + (((c2.tones[1] - c2.root + 12) % 12) === 3 ? "m" : "") : null;
          if (nm2 !== name || (sing && mel.notes.some((x) => x.step === loc(st)))) break;
          if (n && len >= n.len) break; // the note ends; rest after it
          len++;
        }
        out += chordMark + (n ? abcNote(n.note) : "z") + (len > 1 ? len : "") + " ";
        s += len;
      }
      bars.push(out.trim());
      if (bars.length === 4) { lines.push(bars.join(" | ") + " |"); bars = []; }
    }
    if (bars.length) lines.push(bars.join(" | ") + " |");
    return `X:1\nT:Pulsar Studio\nM:4/4\nL:1/16\nQ:1/4=${Math.round(P.bpm)}\nK:${keyName}\n${lines.join("\n")}\n`;
  }
  async function cleanVocal(src, strength = 1) {
    const r = await fetch("/levels/vocal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ src, strength }) });
    const d = await r.json().catch(() => ({ error: "HTTP " + r.status })); if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
    await loadBuffer(d.url);
    return d;
  }
  function vocalChain(t) { // a real vocal chain instead of a top-end boost
    const d = t.devices;
    Object.assign(d.filter, { on: true, type: 1, cutoff: 95, reso: 0.7 });
    Object.assign(d.eq, { on: true, low: 0, mid: -3, midf: 350, high: -1.5 });
    Object.assign(d.comp, { on: true, threshold: -22, ratio: 3, attack: 0.008, release: 0.15, makeup: 4 });
    Object.assign(d.reverb, { on: true, mix: 0.16, size: 1.8, predelay: 0.03 });
    Object.assign(d.delay, { on: true, mix: 0.07, time: 0.75, feedback: 0.22, tone: 3500 });
    d.drive.on = false; Object.assign(d.channel, { volume: 0.8, pan: 0 });
  }
  async function cleanSelectedVocal() {
    const t = trackOf(sel.track) && trackOf(sel.track).kind === "audio" ? trackOf(sel.track) : P.tracks.find((x) => x.kind === "audio" && /vocal/i.test(x.name));
    if (!t || !t.clips.length) { say("select a vocal track first", true); return "no vocal track"; }
    say("cleaning the vocal…");
    const srcs = [...new Set(t.clips.map((c) => c.src))];
    for (const src of srcs) { const d = await cleanVocal(src); for (const c of t.clips) if (c.src === src) c.src = d.url; }
    vocalChain(t); changed(true);
    say(`vocal cleaned: bleed gated, rumble out, sibilance tamed, vocal chain on (${t.name})`);
    return "vocal cleaned";
  }
  async function sing(opts = {}) {
    const lyrics = (opts.lyrics ?? $("#lyrics").value).trim();
    if (!lyrics) { say("write or generate lyrics first", true); return; }
    const voice = VOICES[opts.voice || $("#lvoice").value], btn = opts.button || $("#singgo"), backing = !!opts.backing;
    const g = $("#sgenre").value, mood = $("#smood").value === "auto" ? (GENRES[g] || {}).mood : $("#smood").value;
    const lines = lyrics.split("\n").filter((l) => l.trim() && !l.trim().startsWith("[")).length;
    const caption = `${g} song, ${mood} mood, ${P.bpm} bpm, ${P.key}, ${voice ? voice.caption : "expressive lead vocal"}${backing ? ", backing vocals, harmonies, sits behind the lead" : ""}, polished production`;
    const follow = $("#lfollow").checked && P.harmony;
    const songBars = Math.max(8, Math.ceil(songEnd() / 4));
    const score = follow ? songScore(Math.min(songBars, 160), opts.mel || null, opts.voiceRange || (voice && voice.range) || null) : null;
    const duration = follow ? (Math.min(songBars, 160) * 4 * 60) / P.bpm : E.clamp(lines * 4.5, 40, 240);
    btn.disabled = true; say(`${voice ? voice.name : "ACE"} is singing${backing ? " backing vocals" : ""}${follow ? " over your chords" : ""}…`);
    try {
      const body = { caption, instrumental: false, lyrics, duration, bpm: P.bpm, keyscale: P.key, ...(score ? { score_abc: score } : {}) };
      const r = await fetch("/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
      aceSid = d.sid; aceSince = 0;
      const wait = async () => {
        const pr = await (await fetch(`/generate/${aceSid}?since=${aceSince}`)).json();
        aceSince = pr.next ?? aceSince;
        say([pr.status, pr.stage && "stage " + pr.stage, pr.audio_seconds && pr.audio_seconds + "s"].filter(Boolean).join(" · "));
        if (pr.status === "complete") return true;
        if (pr.status === "failed" || pr.status === "stopped") throw new Error("ACE " + pr.status);
        await new Promise((res) => setTimeout(res, 1500)); return wait();
      };
      await wait();
      say("splitting the vocal (Demucs)…");
      const sr = await fetch(`/generate/${aceSid}/separate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ caption }) });
      const sd = await sr.json(); if (!sr.ok) throw new Error(sd.error || "HTTP " + sr.status);
      // a vocal sung over the song's own score lines up from bar 1; a free one goes in at the first drop
      const at = follow ? 0 : (P.sections.find((s) => s.name.startsWith("Drop")) || { start: 0 }).start;
      for (const [name, url0] of Object.entries(sd.stems)) {
        if ($("#lstems").checked && name !== "vocals") continue;
        let url = url0;
        if (name === "vocals" && $("#lbm").checked) { say("beat-matching the vocal to the grid…"); try { const bm = await beatMatchSrc(url); url = bm.url; } catch (e) { say("beat-match skipped: " + e.message, true); } }
        if (name === "vocals") { say("cleaning the vocal…"); try { url = (await cleanVocal(url)).url; } catch (e) { say("vocal clean-up skipped: " + e.message, true); } }
        const t = await addAudioClip(url, name === "vocals" ? (backing ? `Backing · ${voice ? voice.name : "voices"}` : voice ? `Vocal · ${voice.name}` : "ACE vocals") : `ACE ${name}`, backing && name === "vocals" ? "#c792ea" : STEM_COLORS[name], null, at);
        if (name === "vocals") (backing ? backingChain : vocalChain)(t);
      }
      changed(true); loadLibrary(); say(`vocal added at bar ${at / 4 + 1}${follow ? ", sung over your chords" : ""}, cleaned and on a vocal chain`);
    } catch (e) { say("sing failed: " + e.message, true); }
    btn.disabled = false;
  }
  // ACE voice personas (described to the model in its caption) and the range their melody is written in
  const VOICES = {
    "": null,
    diva: { name: "Diva", caption: "powerful soulful female diva vocals, belting, melismatic runs, gospel-trained, wide vibrato", range: { low: 57, high: 79 } },
    angel: { name: "Angel", caption: "airy breathy female soprano, ethereal, soft head voice", range: { low: 62, high: 81 } },
    dreampop: { name: "Dream-pop", caption: "whispery dreamy female vocals, intimate, reverb-drenched", range: { low: 55, high: 74 } },
    soul: { name: "Soul baritone", caption: "deep warm soulful male baritone, smooth, rich", range: { low: 43, high: 62 } },
    falsetto: { name: "R&B falsetto", caption: "smooth male R&B falsetto, silky, airy", range: { low: 57, high: 74 } },
    dark: { name: "Dark baritone", caption: "dark brooding male baritone, gothic, industrial, deep and menacing", range: { low: 40, high: 60 } },
    rock: { name: "Gritty rock", caption: "gritty raspy male rock vocals, powerful, with an edge", range: { low: 48, high: 67 } },
    gospel: { name: "Gospel choir", caption: "gospel choir, layered group harmonies, call and response", range: { low: 52, high: 74 } },
    opera: { name: "Operatic soprano", caption: "operatic soprano, classical, soaring, controlled vibrato", range: { low: 60, high: 84 } },
  };
  async function beatMatchSrc(src) {
    const r = await fetch("/levels/beatmatch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ src, bpm: P.bpm }) });
    const d = await r.json().catch(() => ({ error: r.status === 404 || r.status === 405 ? "restart the server (old code)" : "HTTP " + r.status })); if (!r.ok) throw new Error(d.error);
    return d;
  }
  async function beatMatchSelected() {
    const t = trackOf(sel.track) && trackOf(sel.track).kind === "audio" ? trackOf(sel.track) : P.tracks.find((x) => x.kind === "audio" && /vocal|backing/i.test(x.name));
    if (!t || !t.clips.length) { say("select a vocal (audio) track first", true); return; }
    say(`beat-matching ${t.name}…`); $("#lbmgo").disabled = true;
    try {
      let n = 0, last;
      for (const c of t.clips) {
        last = await beatMatchSrc(c.src); c.src = last.url; c.offset = 0; c.start = Math.round(c.start); // clip starts on a beat; the file's own grid does the rest
        await loadBuffer(last.url).catch(() => {}); n++;
      }
      changed(true);
      $("#lbmres").textContent = `${t.name}: ${last.beats} beats pinned to ${P.bpm} BPM (it was running at ${last.detected_bpm}, drifting up to ${last.drift_ms_max} ms; beat found from ${last.reference}).`;
      say(`${t.name} locked to the grid (${n} clip${n > 1 ? "s" : ""})`);
    } catch (e) { say("beat-match failed: " + e.message, true); }
    $("#lbmgo").disabled = false;
  }
  function backingChain(t) { // behind the lead: thinner, wider, wetter
    vocalChain(t); const d = E.ensureDevices(t).devices;
    Object.assign(d.filter, { on: true, type: 1, cutoff: 220, reso: 0.7 });
    Object.assign(d.reverb, { on: true, type: 1, mix: 0.3, size: 2.6, damp: 0.5, width: 1 });
    Object.assign(d.chorus, { on: true, rate: 0.4, depth: 0.35, mix: 0.3 });
    Object.assign(d.width, { on: true, width: 1.6, monobass: 200, haas: 8 });
    Object.assign(d.delay, { on: true, mode: 1, mix: 0.1 }); d.channel.volume = 0.45;
  }
  /** Backing vocals: harmony (a third above the lead tune), oohs/aahs on the chord tones, or echoes of each line's last words. */
  async function singBacking() {
    const part = $("#bvpart").value, voice = $("#bvvoice").value, lyr = $("#lyrics").value.trim();
    if (!P.harmony) { say("make some chords first (CHORDS tab) — backing vocals follow them", true); return; }
    const sc = E.scaleOf(P.key), steps = P.harmony.steps;
    const lead = P.vocalMelody && $("#lusehum").checked ? P.vocalMelody : E.generateMelody({ key: P.key, density: 0.32, seed: 4242 }, P.harmony);
    const upThird = (m) => { // two scale steps up, staying in the key
      const pc = (((m - sc.root) % 12) + 12) % 12; let i = sc.steps.indexOf(pc); if (i < 0) i = sc.steps.findIndex((x) => x > pc) - 1;
      const j = i + 2; return m - pc + sc.steps[j % 7] + 12 * Math.floor(j / 7);
    };
    let mel, words;
    if (part === "harmony") { mel = { ...lead, notes: lead.notes.map((n) => ({ ...n, note: upThird(n.note) })) }; words = lyr; }
    else if (part === "oohs") {
      mel = { steps, start: 0, notes: P.harmony.chords.map((c) => ({ step: c.step, len: c.len, note: 60 + ((c.tones[1] % 12) + 12) % 12 })) };
      const secs = (lyr.match(/^\[.*\]$/gm) || ["[verse]", "[chorus]"]);
      words = secs.map((h) => `${h}\nOoh ooh ooh ooh\nAah aah aah aah`).join("\n");
    } else {
      mel = { ...lead, notes: lead.notes.filter((n, i, a) => i === a.length - 1 || a[i + 1].step - n.step > 4).map((n) => ({ ...n, note: upThird(n.note) })) };
      words = lyr.split("\n").map((l) => (/^\[/.test(l.trim()) || !l.trim() ? l : "(" + l.trim().split(/\s+/).slice(-2).join(" ") + ")")).join("\n");
    }
    if (!words) { say("write or open lyrics first", true); return; }
    await sing({ lyrics: words, voice, backing: true, mel, button: $("#bvgo") });
  }

  async function fullSong() {
    if (P.tracks.some((t) => t.clips.length) && !confirm("Start a new song? The current project is replaced (it stays in the autosave until you change something).")) return;
    const genres = selectedGenres().length ? selectedGenres() : [$("#sgenre").value];
    const genre = genres.join(" × "), G = blendGenres(genres), st = E.blendStyles(G.styles);
    const mood = $("#smood").value === "auto" ? G.mood : $("#smood").value;
    const keyPick = $("#skey").value;
    const keys = mood === "uplifting" || mood === "dreamy" ? ["C major", "D major", "F major", "G major", "A major", "E major"] : ["A minor", "C minor", "D minor", "E minor", "F minor", "G minor", "F# minor"];
    if (transport.playing) togglePlay();
    const keep = { masterFx: E.newMaster() };
    setProject({ ...blankProject(), name: `${genres.join("-")} ${new Date().toISOString().slice(5, 10)}`, bpm: st.bpm, swing: st.swing, key: keyPick === "random" ? keys[Math.floor(Math.random() * keys.length)] : keyPick, ...keep });
    $("#songgo").disabled = true;
    try {
      say("chords…"); genChords({ mood, rhythm: G.rhythm, sound: G.chordSound, barsPerChord: genre === "dubstep" || genre === "riddim" ? 2 : 1 });
      say("drums…"); genDrums(G.style, 2, G.styles.length > 1 ? G.styles : null);
      say("bass…"); genBass({ style: G.style, newSound: true });
      say("melody…"); genMelody({ sound: G.lead, density: G.density, newSound: true });
      if (G.guitar) { say("guitar…"); genGuitar({ style: G.guitar }); }
      fitLoop(Math.max(...P.tracks.flatMap((t) => t.clips.map((c) => c.length))));
      say("arranging…"); arrangeSong($("#slen").value, true);
      autoMix();
      const g0 = genres[0];
      await autoMaster(g0 === "hiphop" || g0 === "breakbeat" ? "warm" : ["dnb", "dubstep", "riddim", "techno", "darktechno", "industrial"].includes(g0) ? "club" : "stream");
      sel = { track: P.tracks[0].id, clip: null }; render();
      say(`made a ${genre} song in ${P.key} at ${P.bpm} bpm: ${P.sections.map((x) => x.name).join(" → ")}`);
      seek(0); if (!transport.playing) togglePlay();
    } catch (e) { say("song failed: " + e.message, true); console.error(e); }
    $("#songgo").disabled = false;
  }


  // ---------- level doctor: scan + fix ----------
  let lastScan = null;
  const dbs = (x) => (x > -100 ? x.toFixed(1) : "−∞");
  function scanRange() {
    if (P.loop.on) return [P.loop.start, P.loop.end];
    const end = songEnd();
    return [0, Math.min(end, 128)]; // the first 32 bars; loop a later part to scan it
  }
  async function srcInfo(src) {
    try { const r = await fetch("/levels/measure", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ src }) }); return r.ok ? await r.json() : null; } catch (e) { return null; }
  }
  async function scanLevels() {
    const [from, to] = scanRange();
    const pending = allSrcs().filter((x) => !buffers[x]);
    await Promise.allSettled(pending.map(loadBuffer));
    say(`scanning bars ${from / 4 + 1}–${to / 4} …`);
    const issues = [], tracks = {};
    for (const t of P.tracks) {
      if (!t.clips.length) continue;
      const buf = await E.renderOffline(P, buffers, from, to, 22050, { raw: true, solo: t.id });
      const a = E.analyzeBuffer(buf, 2.5); tracks[t.id] = a;
      const name = `<b>${t.name}</b>`;
      if (a.rmsDb < -70) continue; // silent in this range
      if (a.peakDb > 0.1) issues.push({ sev: "high", track: t.id, kind: "overs", text: `${name} goes ${a.peakDb.toFixed(1)} dB over full scale (${a.oversPct.toFixed(2)}% of samples): it clips before the master.` });
      else if (a.rmsDb > -8) issues.push({ sev: "high", track: t.id, kind: "hot", text: `${name} is very loud on its own (≈ ${dbs(a.rmsDb)} dBFS RMS).` });
      if (a.crestDb < 6 && a.rmsDb > -16) issues.push({ sev: "medium", track: t.id, kind: "squashed", text: `${name} is over-driven / squashed (only ${a.crestDb.toFixed(1)} dB between peaks and body).` });
      if (a.rmsDb < -42) issues.push({ sev: "low", track: t.id, kind: "quiet", text: `${name} is barely audible (≈ ${dbs(a.rmsDb)} dBFS).` });
      if (Math.abs(a.dc) > 0.02) issues.push({ sev: "low", track: t.id, kind: "dc", text: `${name} has DC offset (${a.dc.toFixed(3)}), which wastes headroom.` });
    }
    // audio files that arrived clipped
    const srcs = [...new Set(P.tracks.filter((t) => t.kind === "audio").flatMap((t) => t.clips.map((c) => c.src)))];
    for (const src of srcs) {
      const info = await srcInfo(src); if (!info) continue;
      if (info.clipped_pct > 0.02 || info.rms_db > -7)
        issues.push({ sev: "high", src, kind: "file", text: `Audio file <b>${src.split("/").slice(-2).join("/")}</b> is ${info.clipped_pct > 0.02 ? `clipped (${info.clipped_pct.toFixed(2)}% flat-topped, ${info.clipped_runs} spots)` : ""}${info.rms_db > -7 ? ` over-amped (≈ ${info.rms_db} dBFS RMS)` : ""}.` });
    }
    // master: the sum before the master section, and the finished output
    const raw = E.analyzeBuffer(await E.renderOffline(P, buffers, from, to, 22050, { raw: true }), 2.5);
    const out = E.analyzeBuffer(await E.renderOffline(P, buffers, from, to, 22050), 2.5);
    if (raw.peakDb > 4) issues.push({ sev: "medium", kind: "slammed", text: `The mix hits the master ${raw.peakDb.toFixed(1)} dB over full scale, so the limiter is crushing it: turn tracks down rather than relying on the limiter.` });
    if (out.rmsDb > -7) issues.push({ sev: "high", kind: "loud", text: `The finished output is extremely loud (≈ ${dbs(out.rmsDb)} dBFS RMS): tiring to hear and distorted.` });
    if (out.flatRuns > 20) issues.push({ sev: "high", kind: "outclip", text: `The output itself is clipping (${out.flatRuns} flat-topped spots).` });
    // level jumps between sections
    if (!P.loop.on && P.sections.length > 1) {
      const sec = [];
      for (const x of P.sections) { const b = E.analyzeBuffer(await E.renderOffline(P, buffers, x.start, Math.min(x.start + 16, x.start + x.length), 22050), 2.5); sec.push([x.name, b.rmsDb]); }
      const loudest = Math.max(...sec.map((x) => x[1]));
      for (let i = 1; i < sec.length; i++) if (sec[i][1] - sec[i - 1][1] > 10 && sec[i][1] > -14) issues.push({ sev: "medium", kind: "jump", text: `Level jumps ${(sec[i][1] - sec[i - 1][1]).toFixed(0)} dB into <b>${sec[i][0]}</b>: a blast after the quiet part.` });
      void loudest;
    }
    lastScan = { issues, tracks, raw, out };
    showIssues();
    say(issues.length ? `${issues.length} level issue${issues.length > 1 ? "s" : ""} found` : `levels look healthy: output ≈ ${dbs(out.rmsDb)} dBFS RMS, peak ${dbs(out.peakDb)} dB`);
    return lastScan;
  }
  function showIssues() {
    const box = $("#issues"); box.innerHTML = "";
    if (!lastScan) return;
    if (!lastScan.issues.length) { box.appendChild(el("div", "issue ok", `<div class="it">No clipping, overs or harsh levels. Output ≈ ${dbs(lastScan.out.rmsDb)} dBFS RMS, peak ${dbs(lastScan.out.peakDb)} dB.</div>`)); return; }
    const order = { high: 0, medium: 1, low: 2 };
    for (const is of [...lastScan.issues].sort((a, b) => order[a.sev] - order[b.sev])) {
      const n = el("div", "issue " + is.sev, `<div class="it">${is.text}</div><button>fix</button>`);
      n.querySelector("button").addEventListener("click", async (e) => { e.target.disabled = true; await fixIssue(is); changed(true); await scanLevels(); });
      box.appendChild(n);
    }
  }
  async function repairSrc(src) {
    const r = await fetch("/levels/repair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ src }) });
    const d = await r.json(); if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
    await loadBuffer(d.url);
    for (const t of P.tracks) for (const c of t.clips) if (c.src === src) c.src = d.url;
    say(`repaired ${src.split("/").pop()}: ${d.rebuilt_runs} clipped spots rebuilt, ${d.before.rms_db} → ${d.after.rms_db} dBFS RMS, peak ${d.after.peak_db} dB`);
    return d;
  }
  async function fixIssue(is) {
    const t = trackOf(is.track), a = t && lastScan.tracks[t.id];
    if (is.kind === "file") return repairSrc(is.src);
    if (t && (is.kind === "overs" || is.kind === "hot" || is.kind === "quiet")) {
      const target = t.kind === "drums" ? -4 : -7, gain = Math.pow(10, (target - a.peakDb) / 20);
      t.devices.channel.volume = E.clamp(t.devices.channel.volume * gain, 0.03, 1.5);
    }
    if (t && is.kind === "squashed") {
      const d = t.devices;
      if (t.kind === "synth") { d.synth.drive = Math.min(d.synth.drive, 0.12); d.synth.reso = Math.min(d.synth.reso, 9); }
      if (d.drive.on) d.drive.amount *= 0.4;
      if (d.comp.on) { d.comp.ratio = Math.min(d.comp.ratio, 3); d.comp.makeup = Math.min(d.comp.makeup, 2); d.comp.threshold = Math.max(d.comp.threshold, -14); }
      d.channel.volume *= 0.8;
    }
    if (t && is.kind === "dc") { t.devices.filter.on = true; t.devices.filter.type = 1; t.devices.filter.cutoff = Math.max(30, t.devices.filter.cutoff > 1000 ? 30 : t.devices.filter.cutoff); }
    if (is.kind === "slammed") { const cut = Math.pow(10, -(lastScan.raw.peakDb - 1) / 20); for (const x of P.tracks) x.devices.channel.volume = E.clamp(x.devices.channel.volume * cut, 0.03, 1.5); }
    if (is.kind === "loud" || is.kind === "outclip") await autoMaster("stream");
    if (is.kind === "jump") { P.masterFx.glue.on = true; P.masterFx.glue.threshold = Math.min(P.masterFx.glue.threshold, -14); P.masterFx.glue.ratio = Math.max(P.masterFx.glue.ratio, 2.5); }
  }
  async function fixLevels() {
    const scan = lastScan || (await scanLevels());
    if (!scan.issues.length) return;
    const order = ["file", "squashed", "overs", "hot", "quiet", "dc", "slammed", "jump", "loud", "outclip"];
    for (const k of order) for (const is of scan.issues.filter((x) => x.kind === k)) { try { await fixIssue(is); } catch (e) { say("fix failed: " + e.message, true); } }
    changed(true);
    const after = await scanLevels();
    say(`fixed: ${scan.issues.length} issue(s) → ${after.issues.length} left · output ≈ ${dbs(after.out.rmsDb)} dBFS RMS`);
  }

  // ---------- producer chat (type or talk) ----------
  const chatHistory = [];
  function chatMsg(text, cls) { const n = el("div", "msg " + cls); n.textContent = text; $("#chatlog").appendChild(n); $("#chatlog").scrollTop = 1e9; return n; }
  function studioState() {
    return {
      bpm: P.bpm, key: P.key, swing: +(P.swing || 0).toFixed(2), playing: transport.playing,
      loop: P.loop.on ? [P.loop.start / 4 + 1, P.loop.end / 4 + 1] : null,
      song_bars: Math.round(songEnd() / 4), sections: (P.sections || []).map((x) => `${x.name}@bar${x.start / 4 + 1}x${x.length / 4}`),
      chords: P.harmony ? P.harmony.chords.map((c) => E.NOTE_NAMES[c.root]).join(" ") : null,
      tracks: P.tracks.map((t) => ({ name: t.name, kind: t.kind, role: roleOf(t), clips: t.clips.length, muted: t.devices.channel.mute, kit: t.devices.kit ? t.devices.kit.model : undefined, wave: t.devices.synth ? t.devices.synth.wave : undefined })),
    };
  }
  function trackByRole(role) {
    if (!role) return null;
    const r = String(role).toLowerCase();
    return P.tracks.find((t) => roleOf(t) === r) || P.tracks.find((t) => t.name.toLowerCase() === r) || P.tracks.find((t) => t.name.toLowerCase().includes(r)) || (r === "fx" ? P.tracks.find((t) => t.kind === "fx") : null);
  }
  /** Move every pitched part to a new key (nearest direction) and keep the chord map in step. */
  function transposeTo(key) {
    const from = E.parseKey(P.key).root, to = E.parseKey(key).root;
    let d = (to - from + 12) % 12; if (d > 6) d -= 12;
    if (d) for (const t of P.tracks) if (t.kind === "synth") for (const c of t.clips) if (c.pattern && c.pattern.notes) c.pattern.notes.forEach((n) => (n.note += d));
    if (d && P.harmony) P.harmony.chords.forEach((c) => { c.root = (c.root + d + 12) % 12; c.tones = c.tones.map((x) => (x + d + 12) % 12); });
    P.key = key; $("#key").value = key;
  }
  function applyPreset(t, name) {
    const preset = E.PRESETS[name]; if (!preset) return false;
    t.devices.kit.model = preset.kit;
    const pattern = E.presetPattern(name), c = clipOf(t, sel.clip);
    if (c) { c.pattern = pattern; c.name = name; } else placeClip(t, pattern, name);
    return true;
  }
  function splitOut(t, from, to) { // remove [from,to) from a track's clips, keeping pattern phase on the right-hand part
    const out = [];
    for (const c of t.clips) {
      const cEnd = c.start + c.length;
      if (cEnd <= from || c.start >= to) { out.push(c); continue; }
      if (c.start < from) out.push({ ...c, id: uid(), length: from - c.start });
      if (cEnd > to) {
        const patBeats = c.pattern ? c.pattern.steps / SPB : 0;
        let ns = to; if (patBeats) ns = c.start + Math.ceil((to - c.start) / patBeats - 1e-9) * patBeats;
        if (ns < cEnd) out.push({ ...c, id: uid(), start: ns, length: cEnd - ns, offset: c.offset != null ? c.offset + (ns - c.start) : c.offset });
      }
    }
    t.clips = out;
  }
  const CHARACTER = {
    brighter: (s) => { s.cutoff = Math.min(12000, s.cutoff * 1.7); s.egInt = Math.min(4, s.egInt + 0.4); },
    darker: (s) => { s.cutoff = Math.max(80, s.cutoff * 0.55); },
    softer: (s) => { s.attack = Math.min(1, s.attack + 0.04); s.drive = s.drive * 0.4; s.reso = Math.min(s.reso, 3); s.release = Math.min(2, s.release * 1.5); },
    harder: (s) => { s.drive = Math.min(0.5, s.drive + 0.15); s.attack = 0.002; s.reso = Math.min(18, s.reso + 2); },
    wider: (s) => { s.wave = "fatsawtooth"; s.detune = Math.max(14, s.detune + 8); },
    plucky: (s) => { s.attack = 0.001; s.decay = 0.18; s.sustain = 0; s.release = 0.15; s.egInt = Math.max(2, s.egInt); },
    wobblier: (s) => { s.depth = Math.max(0.6, s.depth); s.rate = (P.bpm / 60) * 2; s.cutoff = Math.min(s.cutoff, 600); },
  };
  async function runAction(a) {
    const n = (x, lo, hi) => (x == null || isNaN(+x) ? undefined : E.clamp(+x, lo, hi));
    switch (a.do) {
      case "song": {
        const want = (Array.isArray(a.genres) ? a.genres : [a.genre]).filter((g) => GENRES[g]);
        if (want.length) { document.querySelectorAll("#sgenres .chip").forEach((c) => c.classList.toggle("on", want.includes(c.dataset.g))); $("#sgenre").value = want[0]; }
        if (a.mood && E.MOODS.includes(a.mood)) $("#smood").value = a.mood;
        if (a.key) { const k = [...$("#skey").options].find((o) => o.value.toLowerCase() === String(a.key).toLowerCase()); if (k) $("#skey").value = k.value; }
        if (a.length && FORMS[a.length]) $("#slen").value = a.length;
        await fullSong();
        if (n(a.bpm, 40, 240)) { P.bpm = n(a.bpm, 40, 240); $("#bpm").value = P.bpm; changed(true); }
        return `song: ${selectedGenres().join(" × ")}`;
      }
      case "set": {
        if (n(a.bpm, 40, 240)) { P.bpm = Math.round(n(a.bpm, 40, 240)); $("#bpm").value = P.bpm; }
        if (a.key) { const k = [...$("#key").options].find((o) => o.value.toLowerCase() === String(a.key).toLowerCase()); if (k) transposeTo(k.value); }
        if (n(a.swing, 0, 0.7) != null) { P.swing = n(a.swing, 0, 0.7); swingKnob.redraw(); }
        changed(true); return `set ${P.bpm} bpm · ${P.key}`;
      }
      case "chords": {
        if (a.mood && E.MOODS.includes(a.mood)) $("#cmood").value = a.mood;
        if (a.rhythm) $("#crhythm").value = a.rhythm;
        if (a.sound) $("#csound").value = a.sound;
        const t = genChords({ mood: $("#cmood").value, rhythm: $("#crhythm").value, sound: $("#csound").value, sevenths: a.sevenths, barsPerChord: n(a.bars_per_chord, 1, 2) });
        changed(true); return "chords: " + $("#chordnames").textContent + " (" + t.name + ")";
      }
      case "drums": {
        if (a.style && E.STYLES[a.style]) $("#gstyle").value = a.style;
        if (a.kit) $("#gkit").value = ["808", "909", "dubstep", "pulsar"].includes(String(a.kit)) ? String(a.kit) : "auto";
        if (n(a.density, 0, 1) != null) gopts.density = n(a.density, 0, 1);
        if (n(a.complexity, 0, 1) != null) gopts.complexity = n(a.complexity, 0, 1);
        if (a.fill != null) $("#gfill").checked = !!a.fill;
        const { dt } = genDrums($("#gstyle").value, n(a.bars, 1, 4) ? [1, 2, 4].reduce((p, c) => (Math.abs(c - a.bars) < Math.abs(p - a.bars) ? c : p)) : undefined);
        changed(true); return `drums: ${$("#gstyle").value} on the ${E.KITS[dt.devices.kit.model].name} kit`;
      }
      case "drum_pattern": {
        const name = Object.keys(E.PRESETS).find((k) => k.toLowerCase() === String(a.name || "").toLowerCase()) || Object.keys(E.PRESETS).find((k) => k.toLowerCase().includes(String(a.name || "").toLowerCase()));
        if (!name) return "no such pattern: " + a.name;
        applyPreset(findOrMake("drums", "Drums"), name); changed(true); return "pattern: " + name;
      }
      case "guitar": {
        const want = E.RIFFS.find((r) => r.toLowerCase() === String(a.style || "").toLowerCase());
        if (n(a.density, 0.1, 1) != null) ropts.density = n(a.density, 0.1, 1);
        if (n(a.palm, 0, 1) != null) ropts.palm = n(a.palm, 0, 1);
        const t = genGuitar({ style: want || $("#rstyle").value, tuning: E.TUNINGS[a.tuning] != null ? a.tuning : undefined, amp: E.AMPS[a.amp] ? a.amp : undefined, gain: n(a.gain, 0, 1), bars: n(a.bars, 1, 4) ? Math.round(a.bars) : undefined });
        changed(true); return `guitar: ${want || $("#rstyle").value} riff, ${t.devices.guitar.amp} amp, ${t.devices.guitar.tuning}`;
      }
      case "bass": { if (a.style && E.STYLES[a.style]) $("#bstyle").value = a.style; genBass({ style: $("#bstyle").value }); changed(true); return "bass: " + $("#bstyle").value; }
      case "melody": { if (a.sound) $("#msound").value = a.sound; if (n(a.density, 0.1, 1) != null) mopts.density = n(a.density, 0.1, 1); genMelody({ sound: $("#msound").value }); changed(true); return "melody"; }
      case "synth": {
        const t = trackByRole(a.role || "lead"); if (!t || t.kind !== "synth") return "no synth track for " + a.role;
        const s_ = t.devices.synth;
        if (E.WAVES.includes(a.wave)) s_.wave = a.wave;
        const map = { cutoff: [60, 12000], reso: [0.5, 18], attack: [0.001, 1], decay: [0.02, 2], sustain: [0, 1], release: [0.01, 2], drive: [0, 0.5], detune: [0, 25], glide: [0, 0.3] };
        for (const k in map) if (n(a[k], ...map[k]) != null) s_[k] = n(a[k], ...map[k]);
        if (n(a.lfo_rate, 0.1, 12) != null) s_.rate = n(a.lfo_rate, 0.1, 12);
        if (n(a.lfo_depth, 0, 1) != null) s_.depth = n(a.lfo_depth, 0, 1);
        if (a.character && CHARACTER[a.character]) CHARACTER[a.character](s_);
        if (n(a.octave, -2, 2)) shiftOctave(t, n(a.octave, -2, 2));
        if (n(a.volume, 0, 1.5) != null) t.devices.channel.volume = n(a.volume, 0, 1.5);
        changed(true);
        autosave(); if (sel.track === t.id) renderRack(); return `${t.name}: ${a.character || "patch changed"}`;
      }
      case "instrument": {
        const inst = String(a.instrument || "").toLowerCase().replace(/[^a-z]/g, ""), alias = { electricpiano: "epiano", rhodes: "epiano", keys: "epiano", grandpiano: "piano", vibraphone: "vibes", glockenspiel: "glock", tubularbells: "bells", steeldrum: "steelpan", steelpan: "steelpan", uprightbass: "upright", doublebass: "upright", acousticbass: "upright", pizzicato: "pizz", violin: "strings", violins: "strings", cello: "strings", orchestra: "strings", trumpet: "brass", horns: "brass", trombone: "brass", sax: "clarinet", saxophone: "clarinet", voices: "choir", vocalpad: "choir", divavoice: "diva", femalevocal: "diva", maleooh: "malevox", malevoice: "malevox", ooh: "malevox", whispers: "whisper", whispervoices: "whisper", hammond: "organ", synth: "synth" };
        const k = alias[inst] || inst;
        if (k !== "synth" && !isInst(k)) return "unknown instrument " + a.instrument;
        const target = a.role ? trackByRole(a.role) : null;
        if (target && target.kind === "synth" && !a.add) { setInstrument(target, k); changed(true); return `${target.name} is now ${k === "synth" ? "the synth" : instLabel(k)}`; }
        if (k === "synth") return "no track to switch back";
        addInstrument(k); return `${instLabel(k)} added`;
      }
      case "new_sound": {
        const role = String(a.role || "lead"), trackRole = role === "bass" ? "bass" : role === "lead" ? "lead" : "chords";
        const t = synthFor(trackRole, trackRole === "chords" ? "Chords" : trackRole === "bass" ? "Bass" : "Lead", role);
        Object.assign(t.devices.synth, E.randomPatch(["bass", "pad", "keys", "pluck", "lead"].includes(role) ? role : "lead", seed()) || {});
        changed(true); return `new ${role} sound on ${t.name}`;
      }
      case "arrange": {
        const form = Array.isArray(a.form) ? a.form.filter((f) => Array.isArray(f) && f.length === 2 && /^(Intro|Verse|Build|Drop|Break|Outro)/.test(f[0]) && +f[1] > 0).map((f) => [String(f[0]), Math.min(64, Math.round(+f[1]))]) : null;
        if (!P.loop.on && P.sections.length) { const first = P.sections.find((x) => x.name.startsWith("Drop")); if (first) P.loop = { on: true, start: first.start, end: first.start + 8 }; }
        arrangeSong(a.length && FORMS[a.length] ? a.length : $("#alen").value, true, form);
        return "arranged: " + P.sections.map((x) => x.name).join(" → ");
      }
      case "breakdown": {
        const at = (Math.max(1, Math.round(+a.at_bar || 1)) - 1) * 4, len = Math.max(1, Math.round(+a.bars || 8)) * 4;
        for (const t of P.tracks) if (t.kind === "drums" || roleOf(t) === "bass") splitOut(t, at, at + len);
        const fx = P.tracks.find((x) => x.kind === "fx") || newTrack("fx", "FX");
        fx.clips.push({ id: uid(), name: "downlifter", fx: "downlifter", start: at, length: Math.min(8, len) });
        if (len >= 8) fx.clips.push({ id: uid(), name: "riser", fx: "riser", start: at + len - 8, length: 8 });
        // trim the sections the break cuts into, keeping what's left of them on either side
        const kept = [];
        for (const x of P.sections || []) {
          const xe = x.start + x.length;
          if (xe <= at || x.start >= at + len) { kept.push(x); continue; }
          if (x.start < at) kept.push({ ...x, length: at - x.start });
          if (xe > at + len) kept.push({ ...x, start: at + len, length: xe - (at + len) });
        }
        kept.push({ name: "Break", start: at, length: len });
        P.sections = kept.sort((x, y) => x.start - y.start);
        changed(true); return `break at bar ${at / 4 + 1} for ${len / 4} bars`;
      }
      case "downbeats": {
        const every = [1, 2, 4, 8, 16].includes(+a.every_bars) ? +a.every_bars : 8, end = songEnd();
        if (a.sound === "kick") {
          const t = P.tracks.find((x) => x.kind === "drums"); if (!t) return "no drums to accent";
          for (const c of t.clips) if (c.pattern) for (let s = 0; s < c.pattern.steps; s += 16) c.pattern.lanes.kick[s] = 1;
        } else {
          const fx = P.tracks.find((x) => x.kind === "fx") || newTrack("fx", "FX");
          fx.clips = fx.clips.filter((c) => c.fx !== "impact");
          for (let b = every * 4; b < end; b += every * 4) fx.clips.push({ id: uid(), name: "impact", fx: "impact", start: b, length: 4 });
        }
        changed(true); return `downbeats: ${a.sound === "kick" ? "accented kicks" : "impacts"} every ${every} bars`;
      }
      case "fx": {
        const fx = P.tracks.find((x) => x.kind === "fx") || newTrack("fx", "FX"), type = ["riser", "downlifter", "impact"].includes(a.type) ? a.type : "riser";
        const at = (Math.max(1, Math.round(+a.at_bar || transport.beatNow() / 4 + 1)) - 1) * 4;
        fx.clips.push({ id: uid(), name: type, fx: type, start: at, length: type === "impact" ? 4 : Math.max(1, Math.round(+a.bars || 2)) * 4 });
        changed(true); return `${type} at bar ${at / 4 + 1}`;
      }
      case "transitions": addTransitions(); return "transitions added";
      case "track": {
        const t = trackByRole(a.role); if (!t) return "no track " + a.role;
        if (a.mute != null) t.devices.channel.mute = !!a.mute;
        if (a.solo != null) t.devices.channel.solo = !!a.solo;
        if (n(a.volume, 0, 1.5) != null) t.devices.channel.volume = n(a.volume, 0, 1.5);
        changed(true); return `${t.name} updated`;
      }
      case "declutter": return declutter();
      case "clean_bass": return cleanBass();
      case "clean_vocals": return cleanSelectedVocal();
      case "sit_back": { // synths that fight the song: down an octave if they're high, darker, softer, quieter
        const ts = P.tracks.filter((t) => t.kind === "synth" && roleOf(t) !== "bass" && (!a.role || roleOf(t) === a.role));
        for (const t of ts) {
          const notes = t.clips.flatMap((c) => (c.pattern ? c.pattern.notes : [])), avg = notes.length ? notes.reduce((x, y) => x + y.note, 0) / notes.length : 0;
          if (avg > 67) shiftOctave(t, -1);
          CHARACTER.darker(t.devices.synth); CHARACTER.softer(t.devices.synth);
          t.devices.channel.volume *= 0.7; t.devices.eq.on = true; t.devices.eq.high = Math.min(t.devices.eq.high, -3);
          t.devices.reverb.on = true; t.devices.reverb.mix = Math.max(t.devices.reverb.mix, 0.2); // further back in the room
        }
        changed(true); return `${ts.length} synth(s) pulled back: lower, darker, softer, quieter`;
      }
      case "space": {
        const t = trackByRole(a.role); if (!t) return "no track " + a.role;
        const d = E.ensureDevices(t).devices, types = { room: 0, plate: 1, hall: 2, chamber: 3 };
        if (a.reverb === "off") d.reverb.on = false;
        else if (a.reverb || a.amount != null || a.decay != null) {
          d.reverb.on = true; if (types[a.reverb] != null) d.reverb.type = types[a.reverb];
          if (n(a.amount, 0, 1) != null) d.reverb.mix = n(a.amount, 0, 1) * 0.6;
          if (n(a.decay, 0.2, 8) != null) d.reverb.size = n(a.decay, 0.2, 8);
        }
        const modes = { mono: 0, pingpong: 1, "ping-pong": 1, tape: 2 };
        if (a.delay === "off") d.delay.on = false; else if (modes[a.delay] != null) Object.assign(d.delay, { on: true, mode: modes[a.delay], mix: d.delay.mix || 0.18, mod: modes[a.delay] === 2 ? 0.3 : d.delay.mod });
        if (a.chorus != null) d.chorus.on = !!a.chorus;
        changed(true); return `${t.name}: space updated`;
      }
      case "width": {
        const t = trackByRole(a.role); if (!t) return "no track " + a.role;
        const d = E.ensureDevices(t).devices; Object.assign(d.width, { on: true, width: n(a.amount, 0, 2) ?? 1.4, monobass: d.width.monobass || 120 });
        changed(true); return `${t.name} width ${d.width.width.toFixed(1)}`;
      }
      case "pump": {
        const list = a.role === "all" ? P.tracks.filter((t) => t.kind !== "drums" && t.kind !== "fx") : [trackByRole(a.role)].filter(Boolean);
        if (!list.length) return "no track " + a.role;
        const depth = n(a.depth, 0, 1) ?? 0.6;
        for (const t of list) Object.assign(E.ensureDevices(t).devices.duck, { on: depth > 0, depth, release: 0.18, source: 0 });
        changed(true); return depth > 0 ? `sidechain pump on ${list.length} track(s)` : "pump off";
      }
      case "backing": { if (VOICES[a.voice]) $("#bvvoice").value = a.voice; if (["harmony", "oohs", "echo"].includes(a.part)) $("#bvpart").value = a.part; singBacking(); return "backing vocals started (ACE takes a minute)"; }
      case "beatmatch": await beatMatchSelected(); return "vocal beat-matched";
      case "loops": { if (a.style) $("#lgwords").value = a.style; if (a.structure && formulaLib && formulaLib.structures[a.structure]) $("#lgstruct").value = a.structure; await loopSongGenerate(true); return "song built from your loops"; }
      case "study_genre": { await studyGenre(String(a.genre || "")); return "studying " + a.genre + " (HITS → Genre lab shows progress)"; }
      case "genre_song": { await genreSong(String(a.genre || "")); return "built from the learned " + a.genre + " profile"; }
      case "formula": {
        if (!formulaLib) await hitsInit();
        if (a.pattern === "dna") { const f = dnaFormula(); if (!f) return "no analysed songs yet (HITS tab)"; await buildFormula(f); return "built from your hits' DNA"; }
        const p = formulaLib.patterns.find((x) => x.id === a.pattern) || formulaLib.patterns[0], st = formulaLib.structures[a.structure] || formulaLib.structures.pop;
        const k = E.parseKey(P.key), key = p.mode === (k.minor ? "minor" : "major") ? P.key : `${E.NOTE_NAMES[p.mode === "minor" ? (k.root + 9) % 12 : (k.root + 3) % 12]} ${p.mode}`;
        await buildFormula({ bpm: P.bpm, key, deg: p.deg, form: st.form, name: p.id }); return `built: ${p.name}, ${st.name}`;
      }
      case "duet": {
        document.querySelector('#tabs button[data-tab="duet"]').click();
        if (["melody", "bass", "drums"].includes(a.target)) $("#dtarget").value = a.target;
        if ([1, 2, 4, 8].includes(+a.bars)) $("#dbars").value = String(+a.bars);
        if (a.along != null) $("#dalong").checked = !!a.along;
        duetRecord(); return "recording after a 1-bar count-in — go";
      }
      case "export": { if ($("#bmode") && ["studio", "stems", "heard"].includes(a.mode)) $("#bmode").value = a.mode; await bounce(); return "bounced"; }
      case "mix": autoMix(); return "mixed";
      case "master": await autoMaster(TARGETS[a.target] ? a.target : "stream"); return "mastered";
      case "clean_levels": await scanLevels(); await fixLevels(); return "levels cleaned";
      case "play": if (!transport.playing) await togglePlay(); return "playing";
      case "stop": if (transport.playing) await togglePlay(); return "stopped";
      default: return "skipped " + a.do;
    }
  }
  /** De-mud the low end: the bass gets the lows to itself, mono and dry, with the 250–400 Hz boxiness cut; everything else gets out of its way. */
  function cleanBassTrack(t) {
    const d = t.devices;
    Object.assign(d.channel, { volume: 0.72, pan: 0 });
    Object.assign(d.filter, { on: true, type: 1, cutoff: 32, reso: 0.7 });           // rumble out
    Object.assign(d.eq, { on: true, low: 1, mid: -5, midf: 320, high: -3 });          // mud out, fizz down
    Object.assign(d.comp, { on: true, threshold: -20, ratio: 4, attack: 0.015, release: 0.18, makeup: 2.5 });
    d.reverb.on = false; d.delay.on = false; d.drive.on = d.drive.on && d.drive.amount < 0.3;
    if (d.synth) { d.synth.reso = Math.min(d.synth.reso, 5); d.synth.cutoff = Math.min(d.synth.cutoff, 900); d.synth.drive = Math.min(d.synth.drive, 0.15); d.synth.detune = Math.min(d.synth.detune, 4); }
  }
  function cleanBass() {
    const bass = P.tracks.filter((t) => roleOf(t) === "bass" || (t.kind === "audio" && /bass/i.test(t.name)));
    if (!bass.length) return "no bass track";
    bass.forEach(cleanBassTrack);
    for (const t of P.tracks) { // high-pass everything else above the bass, so they stop stacking up in the lows
      if (bass.includes(t) || t.kind === "drums" || t.kind === "fx") continue;
      const role = roleOf(t), cut = role === "chords" ? 220 : role === "lead" ? 280 : role === "guitar" ? 110 : 150;
      Object.assign(t.devices.filter, { on: true, type: 1, cutoff: Math.max(t.devices.filter.on && t.devices.filter.type === 1 ? t.devices.filter.cutoff : 0, cut), reso: 0.7 });
    }
    changed(true);
    return `bass cleaned: rumble and 320 Hz mud cut, mono and dry; ${P.tracks.length - bass.length} other tracks high-passed out of its way`;
  }
  function shiftOctave(t, octaves) {
    const n = Math.round(octaves) * 12;
    for (const c of t.clips) if (c.pattern && c.pattern.notes) c.pattern.notes.forEach((x) => (x.note = E.clamp(x.note + n, 24, 96)));
  }

  /** Fewer, clearer parts: drop ghost notes and extra percussion, simplify busy melodies, trim effects. */
  function declutter() {
    let removed = 0;
    for (const t of P.tracks) {
      for (const c of t.clips) {
        if (t.kind === "drums" && c.pattern) {
          for (const v of E.DRUM_VOICES) c.pattern.lanes[v] = c.pattern.lanes[v].map((vel, i) => {
            const ghost = vel > 0 && vel < 0.5, extraPerc = v === "perc" && i % 8 !== 6 && vel > 0;
            if (ghost || extraPerc) { removed++; return 0; } return vel;
          });
          c.pattern.ratchet = 0;
        }
        if (t.kind === "synth" && roleOf(t) === "lead" && c.pattern) {
          const before = c.pattern.notes.length;
          c.pattern.notes = c.pattern.notes.filter((x) => x.step % 2 === 0 || x.len >= 2);
          removed += before - c.pattern.notes.length;
        }
      }
      if (t.kind === "synth" || t.kind === "audio") { t.devices.delay.mix *= 0.6; t.devices.reverb.mix *= 0.7; }
      if (roleOf(t) === "chords") t.devices.channel.volume *= 0.85;
    }
    changed(true);
    return `decluttered: ${removed} notes/hits out, effects trimmed`;
  }
  async function sendChat(textArg) {
    const text = (textArg ?? $("#chatin").value).trim(); if (!text) return;
    $("#chatin").value = ""; chatMsg(text, "me");
    const thinking = chatMsg("…", "bot");
    try {
      const r = await fetch("/ai/produce", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text, history: chatHistory, state: studioState(), presets: Object.keys(E.PRESETS), genres: Object.keys(GENRES), styles: Object.keys(E.STYLES), riffs: E.RIFFS.map((r) => `${r} (${E.RIFF_LIBRARY[r].about})`) }) });
      const d = await r.json().catch(() => null);
      if (!d) throw new Error(r.status === 404 || r.status === 405 ? "the server is running older code — in its Terminal window press Ctrl-C, run  bash ~/Documents/pulsar-lab/scripts/run.sh  and reload this page" : "HTTP " + r.status);
      if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
      thinking.textContent = d.reply;
      chatHistory.push({ role: "user", content: text }, { role: "assistant", content: d.reply });
      for (const a of d.actions) {
        try { const done = await runAction(a); chatMsg("› " + done, "act"); } catch (e) { chatMsg(`› ${a.do} failed: ${e.message}`, "act err"); }
      }
      if (d.actions.length && !transport.playing && !d.actions.some((a) => a.do === "stop")) togglePlay();
    } catch (e) { thinking.textContent = "Couldn't reach the producer: " + e.message; thinking.classList.add("err"); }
  }
  // voice: the browser's speech recognition
  let recog = null, listening = false;
  function setupVoice() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { $("#mic").disabled = true; $("#mictip").textContent = "This browser has no speech recognition: use Safari or Chrome to talk, or type."; return; }
    recog = new SR(); recog.lang = navigator.language || "en-US"; recog.interimResults = true; recog.continuous = true;
    let finalText = "", silence = null;
    recog.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) finalText += r[0].transcript + " "; else interim += r[0].transcript; }
      $("#chatin").value = (finalText + interim).trim();
      clearTimeout(silence);
      if ($("#handsfree").checked && finalText.trim()) silence = setTimeout(() => { const t = finalText.trim(); finalText = ""; $("#chatin").value = ""; sendChat(t); }, 1400);
    };
    recog.onend = () => { if (listening) { try { recog.start(); } catch (e) {} } };
    recog.onerror = (e) => { if (e.error === "not-allowed") { listening = false; $("#mic").classList.remove("on"); chatMsg("Microphone access was refused. Allow it for this page in the browser's settings.", "bot err"); } };
  }
  function toggleMic() {
    if (!recog) return;
    listening = !listening; $("#mic").classList.toggle("on", listening);
    if (listening) { try { recog.start(); } catch (e) {} } else recog.stop();
  }

  // ---------- library ----------
  let library = [];
  async function loadLibrary() {
    try { library = (await (await fetch("/library")).json()).jobs || []; } catch (e) { library = []; }
    const box = $("#library"); box.innerHTML = library.length ? "" : `<div class="status">No separated tracks yet — use the Lab or Generate audio.</div>`;
    for (const j of library) {
      const n = el("div", "libjob");
      n.innerHTML = `<div class="jt" title="${(j.caption || j.id).replace(/"/g, "&quot;")}">${j.caption || "job " + j.id}</div><div class="jm">${new Date(j.mtime * 1000).toLocaleString()}${j.generated ? " · ACE" : ""}${j.patch ? " · patch" : ""}</div>`;
      const items = [...(j.source ? [["mix", j.source]] : []), ...j.stems.map((s) => [s, `/stems/${j.id}/${s}.wav`])];
      for (const [name, url] of items) {
        const it = el("div", "libitem", `<span><i class="dot" style="background:${STEM_COLORS[name] || "#aaa"}"></i>${name}</span><button title="Add as a track at the playhead">+</button>`);
        it.querySelector("button").addEventListener("click", () => addAudioClip(url, `${name} · ${(j.caption || j.id).slice(0, 18)}`, STEM_COLORS[name]));
        n.appendChild(it);
      }
      if (j.patch) {
        const it = el("div", "libitem", `<span><i class="dot" style="background:#6fe3ff"></i>patch${j.focus ? " · " + j.focus : ""}</span><button title="Load into a PULSAR-16 track">→ synth</button>`);
        it.querySelector("button").addEventListener("click", async () => {
          const t = findOrMake("synth", "PULSAR-16"); const patch = await (await fetch(`/patch/${j.id}.json`)).json();
          E.applyPatch(t.devices.synth, patch); sel = { track: t.id, clip: null }; changed(true); audition(t);
        });
        n.appendChild(it);
      }
      box.appendChild(n);
    }
  }
  $("#libreload").addEventListener("click", loadLibrary);

  // ---------- save / load / bounce ----------
  function serial() { return JSON.stringify(P); }
  let saveTimer = null;
  function autosave() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { localStorage.setItem("pulsar-studio-autosave", serial()); } catch (e) {} }, 400); }
  async function saveProject() {
    P.name = ($("#projname").value || "untitled").trim();
    const r = await fetch(`/projects/${encodeURIComponent(P.name)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: serial() });
    const d = await r.json();
    setStatus("#acestatus", r.ok ? `saved "${d.name}"` : "save failed: " + d.error, !r.ok);
    listProjects();
  }
  async function listProjects() {
    try {
      const d = await (await fetch("/projects")).json(), s = $("#load");
      s.innerHTML = `<option value="">Open…</option>` + d.projects.map((n) => `<option>${n}</option>`).join("");
    } catch (e) {}
  }
  async function openProject(name) {
    const r = await fetch(`/projects/${encodeURIComponent(name)}`); if (!r.ok) return;
    setProject(await r.json());
  }
  function setProject(p) {
    if (transport.playing) togglePlay();
    const fresh = Object.assign(blankProject(), p);
    for (const k of Object.keys(P)) delete P[k];
    Object.assign(P, fresh); // same object, so knobs bound to P keep working
    for (const t of P.tracks) { const fresh = E.newDevices(t.kind); for (const k in fresh) t.devices[k] = Object.assign(fresh[k], t.devices[k] || {}); }
    const mfresh = E.newMaster(); for (const k in mfresh) P.masterFx[k] = Object.assign(mfresh[k], (P.masterFx || {})[k] || {});
    sel = { track: P.tracks[0] ? P.tracks[0].id : null, clip: null };
    $("#bpm").value = P.bpm; $("#key").value = P.key; $("#projname").value = P.name; $("#loopbtn").classList.toggle("on", P.loop.on);
    swingKnob.redraw(); masterKnob.redraw();
    changed(true);
    for (const src of allSrcs()) loadBuffer(src).then(() => renderLanes()).catch(() => {});
  }
  /** Bounce: studio master (server LUFS + true-peak limiter + dither), the mix as heard, or every track as a stem. */
  async function bounce() {
    const from = P.loop.on ? P.loop.start : 0, to = P.loop.on ? P.loop.end : songEnd();
    const pending = allSrcs().filter((s) => !buffers[s]);
    await Promise.allSettled(pending.map(loadBuffer));
    const mode = ($("#bmode") || {}).value || "studio", sr = +(($("#bsr") || {}).value || 48000), bits = +(($("#bbits") || {}).value || 24);
    const tg = TARGETS[$("#mtarget").value] || TARGETS.stream, base = `${(P.name || "pulsar").replace(/[^\w .-]+/g, "")}-${P.bpm}bpm`;
    const download = (blob, name) => { const a = el("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };
    $("#export").disabled = true; $("#export").textContent = "Bouncing…";
    try {
      if (mode === "stems") {
        const rendered = [];
        for (const t of P.tracks) {
          if (t.devices.channel.mute) continue;
          say(`rendering stem: ${t.name}…`);
          const buf = await E.renderOffline(P, buffers, from, to, sr, { raw: true, solo: t.id });
          if (E.analyzeBuffer(buf).peakDb < -80) continue; // silent
          rendered.push([t, buf, E.truePeak(buf)]);
        }
        // fixed-point stems can't hold overs: if any stem peaks above −1 dBTP, turn them all down by the same amount (balance kept)
        const top = Math.max(1e-9, ...rendered.map((r) => r[2])), trim = bits < 32 && top > 0.891 ? 0.891 / top : 1;
        const files = [];
        for (const [t, buf] of rendered) {
          if (trim < 1) for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= trim; }
          files.push({ name: `${base}/${String(files.length + 1).padStart(2, "0")} ${t.name.replace(/[^\w .-]+/g, "")}.wav`, data: new Uint8Array(await E.wavBlob(buf, { bits }).arrayBuffer()) });
        }
        download(E.zipBlob(files), `${base}-stems.zip`);
        say(`${files.length} stems (${sr / 1000} kHz, ${bits === 32 ? "32-bit float" : bits + "-bit"}, unmastered, each with its own effects${trim < 1 ? `, all trimmed ${(20 * Math.log10(trim)).toFixed(1)} dB for headroom` : ""}) — import them at bar 1 in any DAW`);
      } else if (mode === "studio") {
        say("rendering the mix in 32-bit float…");
        const buf = await E.renderOffline(P, buffers, from, to, sr, { studio: true });
        say(`mastering to ${tg.lufs} LUFS with a true-peak limiter…`);
        const r = await fetch(`/master?lufs=${tg.lufs}&ceiling=-1&bits=${bits}&sr=${sr}&name=${encodeURIComponent(base)}`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: E.wavBlob(buf, { bits: 32 }) });
        const ct = r.headers.get("content-type") || "";
        if (!ct.includes("json")) throw new Error(r.status === 404 || r.status === 405 ? "the server is running old code — restart it (Ctrl-C, then run.sh) and reload" : "HTTP " + r.status);
        const d = await r.json(); if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
        const a = el("a"); a.href = d.url; a.download = d.file; a.click();
        say(`studio master: ${d.after.lufs.toFixed(1)} LUFS, true peak ${d.after.true_peak_db.toFixed(1)} dBTP, limiter ${d.after.gain_reduction_db.toFixed(1)} dB, ${d.sr / 1000} kHz / ${d.bits === 32 ? "32f" : d.bits + "-bit"}${d.bits < 32 ? " dithered" : ""} → saved in output/_masters too`);
        if (d.after.lufs < tg.lufs - 1) say(`note: stopped at ${d.after.lufs.toFixed(1)} LUFS rather than crush the transients; turn up glue or drive in the master rack if you want it louder`, true);
      } else {
        const buf = await E.renderOffline(P, buffers, from, to, sr);
        const m = E.loudness(buf, 2.5);
        download(E.wavBlob(buf, { bits }), `${base}.wav`);
        say(`bounced as heard: ${m.lufs.toFixed(1)} LUFS, true peak ${m.truePeak.toFixed(1)} dBTP`);
      }
    } catch (e) { setStatus("#acestatus", "bounce failed: " + e.message, true); say("bounce failed: " + e.message, true); }
    $("#export").disabled = false; $("#export").textContent = "Bounce";
  }

  // ---------- instruments (piano, strings, organ, …) on synth tracks ----------
  const PI = window.PulsarInstruments;
  const instLabel = (k) => (PI && PI.LIST[k] ? PI.LIST[k].label.split(" (")[0] : "PULSAR-16");
  const isInst = (k) => !!(PI && PI.LIST[k]);
  /** Switch a synth track to an instrument (or back to the synth with "synth"); sets sensible space for it. */
  function setInstrument(t, inst, rename = true) {
    const s = t.devices.synth, d = E.ensureDevices(t).devices;
    if (!isInst(inst)) { delete s.instrument; if (rename && isInst(t._inst)) t.name = "PULSAR-16"; return t; }
    const was = s.instrument; s.instrument = inst; t._inst = inst;
    for (const [k, , , , def] of PI.PARAMS) if (s[k] == null) s[k] = def;
    if (rename && (!was || t.name === instLabel(was) || /^(PULSAR-16|Chords|Lead|Bass|Instrument)$/i.test(t.name))) t.name = instLabel(inst);
    if (was !== inst) {
      d.drive.on = false; d.filter.on = inst === "upright" ? false : d.filter.on && d.filter.type === 1; // keep a high-pass, drop synth low-pass sweeps
      const space = { piano: [2, 0.18, 2.2], epiano: [1, 0.14, 1.6], organ: [0, 0.12, 1.2], strings: [2, 0.3, 3], choir: [2, 0.32, 3.2], harp: [2, 0.25, 2.6], pizz: [3, 0.18, 1.6],
        flute: [1, 0.22, 2], clarinet: [3, 0.18, 1.8], brass: [3, 0.16, 1.8], vibes: [1, 0.2, 2.2], marimba: [0, 0.14, 1.2], glock: [2, 0.24, 2.4], bells: [2, 0.3, 3.5], kalimba: [3, 0.2, 1.6], steelpan: [0, 0.16, 1.4], upright: [0, 0.06, 0.8] }[inst];
      if (space) Object.assign(d.reverb, { on: true, type: space[0], mix: space[1], size: space[2], damp: 0.5 });
      d.delay.on = false; d.chorus.on = inst === "epiano";
      if (inst === "epiano") Object.assign(d.chorus, { rate: 0.5, depth: 0.5, mix: 0.4 });
      if (inst === "upright") Object.assign(d.width, { on: true, width: 0, monobass: 300 });
    }
    s.poly = PI.ROLE[inst] === "chords" || inst === "piano";
    return t;
  }
  function addInstrument(inst) {
    const role = PI.ROLE[inst] || "lead", t = newTrack("synth", instLabel(inst));
    t.devices.synth.role = role === "chords" ? "chords" : role; setInstrument(t, inst);
    if (!P.harmony) genChords({ mood: $("#cmood").value }); // something to play over
    if (role === "chords") {
      const rhythm = { harp: "arp", pizz: "pulse", piano: "pad", epiano: "stabs", organ: "pad", strings: "pad", choir: "pad" }[inst] || "pad";
      const h = E.generateChords({ key: P.key, mood: $("#cmood").value, rhythm, barsPerChord: +$("#cbars").value, seed: seed() });
      // same harmony as the song: re-voice the existing chords instead of inventing new ones when we can
      placeClip(t, { steps: h.steps, notes: h.notes }, `${instLabel(inst).toLowerCase()} ${rhythm}`);
      if (P.harmony && P.harmony.chords) { const pat = t.clips[t.clips.length - 1].pattern; pat.notes = revoice(P.harmony, rhythm); pat.steps = P.harmony.steps; t.clips[t.clips.length - 1].length = P.harmony.steps / SPB; }
    } else if (role === "bass") {
      const drums = drumPattern() || E.generateDrums({ style: "house", bars: 2, seed: seed() });
      placeClip(t, E.generateBass({ style: $("#bstyle").value, key: P.key, seed: seed(), density: 0.4, complexity: 0.2 }, drums, P.harmony), "walking");
    } else if (inst === "diva") { // backing "ahh": the third of each chord, held, an octave above middle C-ish
      placeClip(t, { steps: P.harmony.steps, notes: P.harmony.chords.map((c) => ({ step: c.step, len: c.len, note: 64 + ((((c.tones[1] ?? c.root + 4) - 64) % 12) + 12) % 12, accent: false })) }, "diva ahh");
    } else placeClip(t, E.generateMelody({ key: P.key, density: 0.45, seed: seed() }, P.harmony), "melody");
    sel = { track: t.id, clip: null }; changed(true);
    say(`${instLabel(inst)} added, playing ${role === "chords" ? "the chords" : role === "bass" ? "a bass line" : "a melody"} — change notes in the roll, or switch instrument in its rack`);
    return t;
  }
  /** Voice the song's chord map for an instrument: close voicing around middle C, in the given rhythm. */
  function revoice(harmony, rhythm) {
    const notes = [];
    for (const c of harmony.chords) {
      const tones = (c.tones || [c.root, c.root + 4, c.root + 7]).map((x) => ((x % 12) + 12) % 12);
      const voiced = tones.map((pc) => { let m = 60 + ((pc - 60) % 12 + 12) % 12; if (m > 67) m -= 12; return m; }).sort((a, b) => a - b);
      const bassN = 48 + ((c.root % 12) + 12) % 12;
      if (rhythm === "arp") { for (let st = 0; st < c.len; st += 2) notes.push({ step: c.step + st, len: 2, note: [bassN, ...voiced, voiced[0] + 12][(st / 2) % (voiced.length + 2)], accent: st % 8 === 0 }); continue; }
      const hits = rhythm === "pulse" ? Array.from({ length: Math.floor(c.len / 2) }, (_, i) => [i * 2, 1]) : rhythm === "stabs" ? Array.from({ length: Math.floor(c.len / 4) }, (_, i) => [i * 4 + 2, 1]) : [[0, c.len]];
      for (const [o, l] of hits) { if (rhythm === "pad") notes.push({ step: c.step + o, len: l, note: bassN, accent: false }); for (const m of voiced) notes.push({ step: c.step + o, len: l, note: m, accent: o === 0 }); }
    }
    return notes;
  }
  function instrumentPanel(t) { // replaces the synth's wave buttons + knobs when an instrument is chosen
    const s = t.devices.synth, box = el("div");
    const row = el("div", "instsel", "INSTRUMENT ");
    const selI = el("select");
    selI.innerHTML = `<option value="synth">PULSAR-16 synth</option>` + Object.entries(PI.LIST).map(([k, v]) => `<option value="${k}"${s.instrument === k ? " selected" : ""}>${v.label}</option>`).join("");
    selI.addEventListener("change", () => { setInstrument(t, selI.value); changed(true); renderRack(); renderLanes && renderLanes(); audition(t); });
    row.appendChild(selI); box.appendChild(row);
    return box;
  }

  // ---------- hits: analyse songs into formulas, summarise, build from them ----------
  let formulaLib = null, lastFormula = null;
  async function hitsInit() {
    try { formulaLib = await (await fetch("/formula/library")).json(); } catch (e) { $("#hprog").textContent = "HITS needs the updated server — restart it."; return; }
    $("#hpat").innerHTML = formulaLib.patterns.map((p) => `<option value="${p.id}">${p.name} — ${p.about}</option>`).join("");
    $("#hstruct").innerHTML = Object.entries(formulaLib.structures).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join("");
    $("#hsrc").innerHTML = `<option value="">A song from the Lab library…</option>` + library.filter((j) => j.source).map((j) => `<option value="${j.source}">${(j.caption || j.id).slice(0, 60).replace(/</g, "&lt;")}</option>`).join("");
    hitsSongs(); hitsDNA();
  }
  function reportText(r) {
    const L = r.loop, yes = (b) => `<span class="${b ? "yes" : "no"}">${b ? "✓" : "✗"}</span>`;
    return `<b>${(r.title || "").replace(/</g, "&lt;")}</b>  ${Math.floor(r.duration / 60)}:${String(Math.round(r.duration % 60)).padStart(2, "0")}\n` +
      `Tempo ${r.bpm} BPM · Key ${r.key} (${r.key_confidence}) · ${r.lufs} LUFS\n` +
      (L ? `Chord loop: ${L.roman.join("–")}  (${L.chords.join(" ")}), ${Math.round(L.coverage * 100)}% of the song\n` + (L.patterns.length ? `  = ${L.patterns.map((p) => `${p.name}: ${p.about}`).join("\n  = ")}\n` : "  (not one of the named patterns)\n") : "Chord loop: none clear\n") +
      `Structure: ${r.form.map(([n, b]) => `${n} ${b}`).join(" → ")}\n` +
      (r.first_chorus_s != null ? `First chorus at ${Math.round(r.first_chorus_s)} s\n` : "") +
      (r.lifts_at_bar && r.lifts_at_bar.length ? `Big lifts at bars ${r.lifts_at_bar.join(", ")}\n` : "") +
      r.conventions.map((c) => `${yes(c.ok)} ${c.name}: ${c.detail}`).join("\n");
  }
  function showReport(r) {
    lastFormula = r; const box = $("#hreport"); box.innerHTML = reportText(r);
    const row = el("div", "btnrow");
    const b1 = el("button", "acc", "Build a song on this formula"); b1.addEventListener("click", () => buildFormula({ bpm: r.bpm, key: r.key, deg: r.loop && r.loop.deg, form: r.form, name: r.title }));
    const b2 = el("button", "", "Use its chords only"); b2.addEventListener("click", () => { if (r.loop && r.loop.deg) { genChords({ progression: r.loop.deg, barsPerChord: r.loop.deg.length <= 2 ? 2 : 1 }); changed(true); say(`chords: ${r.loop.roman.join("–")} in ${P.key}`); } });
    const b3 = el("button", "", "Use its structure only"); b3.addEventListener("click", () => arrangeSong(null, true, r.form.map(([n, b]) => [n, Math.max(2, Math.round(b))])));
    row.append(b1, b2, b3); box.appendChild(row);
  }
  async function analyzeOne(body, isFile) {
    $("#hprog").textContent = "analysing…";
    try {
      const r = await fetch("/formula/analyze", isFile ? { method: "POST", body } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({ error: "restart the server (old code)" })); if (!r.ok) throw new Error(d.error);
      $("#hprog").textContent = ""; showReport(d); hitsSongs(); hitsDNA(); return d;
    } catch (e) { $("#hprog").textContent = "analysis failed: " + e.message; }
  }
  async function analyzeFiles() {
    const files = [...$("#hfile").files];
    for (const [i, f] of files.entries()) { $("#hprog").textContent = `analysing ${i + 1}/${files.length}: ${f.name}…`; const fd = new FormData(); fd.append("file", f); fd.append("genres", $("#hgenre").value); await analyzeOne(fd, true); }
    genresInit();
  }
  async function analyzeFolder() {
    const path = await folderFrom("#hfolder", "Choose a folder of songs to analyse", "#hprog"); if (!path) return;
    const r = await fetch("/formula/folder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, genres: $("#hgenre").value.split(",").map((x) => x.trim()).filter(Boolean) }) });
    const d = await r.json().catch(() => ({ error: "restart the server (old code)" }));
    if (!r.ok) { $("#hprog").textContent = d.error; return; }
    $("#hprog").textContent = `analysing ${d.files} songs in the background…`; setTimeout(pollBatch, 2000);
  }
  async function pollBatch() {
    const d = await (await fetch("/formula/songs")).json(), b = d.batch;
    $("#hprog").textContent = b.running ? `analysing ${b.done}/${b.total}: ${b.current}` : b.total ? `done: ${b.done} songs${b.errors.length ? `, ${b.errors.length} couldn't be read:\n  ` + b.errors.slice(0, 5).join("\n  ") : ""}` : "";
    renderSongs(d.songs); if (b.running) setTimeout(pollBatch, 3000); else hitsDNA();
  }
  async function hitsSongs() { try { renderSongs((await (await fetch("/formula/songs")).json()).songs); } catch (e) {} }
  function renderSongs(songs) {
    const box = $("#hsongs"); box.innerHTML = "";
    for (const s of songs) {
      const row = el("div", "", `<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${(s.title || s.id).replace(/</g, "&lt;")}</span><span>${s.bpm} · ${s.key} · ${(s.loop || []).join("–")}</span>`);
      const tg = el("button", "mini", (s.genres || []).join(", ") || "+ genre"); tg.title = "Genres this song counts toward (comma-separated)";
      tg.addEventListener("click", async (e) => { e.stopPropagation(); const v = prompt("Genres for this song (comma-separated):", (s.genres || []).join(", ")); if (v == null) return;
        await fetch(`/formula/song/${s.id}/genres`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ genres: v.split(",") }) }); hitsSongs(); genresInit(); });
      row.appendChild(tg);
      row.style.cursor = "pointer"; row.addEventListener("click", async () => showReport(await (await fetch(`/formula/song/${s.id}`)).json()));
      const rm = el("button", "mini", "✕"); rm.title = "Forget this analysis (the audio file is untouched)"; rm.addEventListener("click", async (e) => { e.stopPropagation(); await fetch(`/formula/song/${s.id}`, { method: "DELETE" }); hitsSongs(); hitsDNA(); });
      row.appendChild(rm); box.appendChild(row);
    }
  }
  let dna = null;
  async function hitsDNA() {
    try { dna = await (await fetch("/formula/summary")).json(); } catch (e) { return; }
    if (!dna.songs) { $("#hdna").textContent = "Analyse a few songs (or a whole folder of hits) to see what they share."; return; }
    const top = (arr, f = (x) => x) => arr.map(([k, n]) => `${f(k)} (${n})`).join(", ");
    $("#hdna").innerHTML = `<b>${dna.songs} songs</b>\nTempo: median ${dna.bpm_median} BPM; most in ${top(dna.bpm_ranges)}\nMode: ${top(dna.modes)} · keys: ${top(dna.keys)}\n` +
      `Progressions: ${top(dna.patterns) || "mostly unnamed loops"}\nLoops: ${top(dna.loops)}\nShapes: ${dna.forms.map(([k, n]) => `\n  ${k} (${n})`).join("")}\n` +
      `First chorus: median ${dna.first_chorus_median_s ?? "–"} s · length: median ${dna.duration_median_s ? Math.floor(dna.duration_median_s / 60) + ":" + String(Math.round(dna.duration_median_s % 60)).padStart(2, "0") : "–"} · loudness: median ${dna.lufs_median} LUFS\n` +
      `Conventions: ${dna.conventions.map(([n, c]) => `${n} ${c}`).join(" · ")}`;
  }
  function dnaFormula() {
    if (!dna || !dna.songs) return null;
    const pat = dna.patterns.length ? formulaLib.patterns.find((p) => p.name === dna.patterns[0][0]) : null;
    const loopRoman = dna.loops.length ? dna.loops[0][0].split("–") : null;
    const mode = dna.modes[0][0], keys = E.NOTE_NAMES.map((n) => `${n} ${mode}`), key = (dna.keys.find(([k]) => k.endsWith(mode)) || [keys[9]])[0];
    const rom = mode === "major" ? ["I", "ii", "iii", "IV", "V", "vi", "vii°"] : ["i", "ii°", "III", "iv", "v", "VI", "VII"];
    const deg = pat && pat.mode === mode ? pat.deg : loopRoman ? loopRoman.map((r) => rom.indexOf(r)).filter((d) => d >= 0) : [0, 5, 2, 6];
    const shape = dna.forms.length ? dna.forms[0][0].split(" → ") : null;
    const lens = { Intro: 4, Verse: 8, Pre: 4, Chorus: 8, Bridge: 8, Break: 8, Outro: 4 }, seen = {};
    const form = shape ? shape.map((n) => { seen[n] = (seen[n] || 0) + 1; return [seen[n] > 1 ? `${n} ${seen[n]}` : n, lens[n] || 8]; }) : formulaLib.structures.pop.form;
    return { bpm: dna.bpm_median, key, deg: deg.length ? deg : [0, 5, 2, 6], form, name: "hit DNA" };
  }
  async function buildFormula(f) {
    if (P.tracks.some((t) => t.clips.length) && !confirm("Build a new song on this formula? The current project is replaced (it stays in the autosave until you change something).")) return;
    const genres = selectedGenres().length ? selectedGenres() : [$("#sgenre").value], G = f.G || blendGenres(genres);
    if (transport.playing) togglePlay();
    const keyName = f.key && E.NOTE_NAMES.includes(f.key.split(" ")[0]) ? f.key : P.key;
    setProject({ ...blankProject(), name: `${(f.name || "formula").slice(0, 24)} ${new Date().toISOString().slice(5, 10)}`, bpm: Math.round(f.bpm || E.STYLES[G.style].bpm), swing: f.swing ?? E.STYLES[G.style].swing, key: keyName, masterFx: E.newMaster() });
    try {
      const deg = f.deg && f.deg.length ? f.deg : null;
      say("chords…"); genChords({ progression: deg, rhythm: G.rhythm, sound: G.chordSound, barsPerChord: deg && deg.length <= 2 ? 2 : 1 });
      say("drums…"); genDrums(G.style, 2, G.styles.length > 1 ? G.styles : null);
      say("bass…"); genBass({ style: G.style, newSound: true });
      say("melody…"); genMelody({ sound: G.lead, density: G.density, newSound: true });
      if (G.guitar) genGuitar({ style: G.guitar });
      fitLoop(Math.max(...P.tracks.flatMap((t) => t.clips.map((c) => c.length))));
      arrangeSong(null, true, (f.form || formulaLib.structures.pop.form).map(([n, b]) => [n, Math.max(2, Math.round(b))]));
      autoMix();
      const rr = f.rules || {};
      if (rr.width === "wide") for (const t of P.tracks) if (["chords", "lead"].includes(roleOf(t))) Object.assign(E.ensureDevices(t).devices.width, { on: true, width: 1.6, monobass: 150 });
      if (rr.four_on_the_floor === false && rr.halftime) for (const t of P.tracks) if (roleOf(t) === "bass") t.devices.duck.on = false;
      await autoMaster(typeof rr.loudness_lufs === "number" && rr.loudness_lufs > -11 ? "club" : "stream");
      if (rr.brightness) Object.assign(P.masterFx.meq, { on: true, high: rr.brightness === "dark" ? -2 : rr.brightness === "bright" ? 2 : P.masterFx.meq.high });
      transport.sync(P, buffers);
      sel = { track: P.tracks[0].id, clip: null }; render();
      say(`built on the formula: ${P.bpm} BPM, ${P.key}, ${deg ? "chords " + deg.join("-") : "genre chords"}, ${P.sections.map((x) => x.name).join(" → ")}`);
    } catch (e) { say("build failed: " + e.message, true); console.error(e); }
  }

  // ---------- sounds: Apple Loops, Logic library, sample packs ----------
  let soundTimer = null;
  /** The path typed in the box, or (if it's empty) one picked in the Mac's own folder chooser. */
  async function folderFrom(inputSel, prompt, noteSel) {
    const typed = $(inputSel).value.trim(); if (typed) return typed;
    $(noteSel).textContent = "a folder chooser opened on the Mac (it may be behind the browser window)…";
    try {
      const r = await fetch("/pick-folder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt }) });
      const d = await r.json().catch(() => ({ error: "the server is running old code — restart it (double-click Pulsar Studio)" }));
      if (!r.ok) { $(noteSel).textContent = "⚠ " + d.error + " — or type the folder path in the box"; return null; }
      if (!d.path) { $(noteSel).textContent = "cancelled"; return null; }
      $(inputSel).value = d.path; return d.path;
    } catch (e) { $(noteSel).textContent = "⚠ couldn't reach the server — is it running?"; return null; }
  }
  async function soundsInit() {
    try {
      const d = await (await fetch("/sounds/roots")).json();
      const u = d.status.unpack;
      const missing = d.roots.filter((r) => !r.exists && !r.custom).length;
      const offline = d.roots.filter((r) => !r.exists && r.custom && r.count);
      const offN = offline.reduce((a, r) => a + r.count, 0);
      const tilde = (p) => p.replace(/^(\/(Users|home)\/[^/]+|\/root)(?=\/)/, "~");
      // a folder inside another listed folder is shown under it: the scan walks it as part of that folder
      const live = d.roots.filter((r) => r.exists), tops = live.filter((r) => !r.inside);
      $("#sroots").textContent = tops.map((r) => [`✓ ${tilde(r.path)} (${r.count})`].concat(
        live.filter((c) => c.inside === r.path).sort((a, b) => a.path.localeCompare(b.path))
          .map((c) => `   ↳ …${c.path.slice(r.path.length)} (${c.count}, scanned as part of the folder above)`)).join("\n")).join("\n") +
        (offN ? `\n⚠ offline: ${offN} sounds on a drive that isn't mounted (${[...new Set(offline.map((r) => r.path.split("/").slice(0, 3).join("/")))].join(", ")}); loop songs skip them until it's plugged in` : "") +
        (missing ? `\n(${missing} usual Logic/Apple Loops place${missing > 1 ? "s" : ""} not found on this Mac)` : "") +
        (d.status.running ? `\nscanning… ${d.status.found} sounds so far` : `\n${d.total} sounds indexed` + (d.duplicates ? ` (${d.duplicates} duplicate copies hidden from search and loop songs)` : "")) +
        (u ? `\n${d.status.unpacking ? "importing" : "imported"} ${u.done}/${u.total} packs → ${u.dest} (${u.files} audio files)` +
          (u.skipped ? `\n  ${u.skipped} packs were already imported` : "") + (u.loose ? `\n  ${u.loose} loose audio files indexed where they are` : "") +
          (u.unsupported && Object.keys(u.unsupported).length ? `\n  can't read: ${Object.entries(u.unsupported).map(([k, n]) => `${n} ${k}`).join(", ")}` : "") +
          (u.current ? "\n  now: " + u.current : "") + (u.errors.length ? "\n  problems:\n  " + u.errors.join("\n  ") : "") : "");
      const rx = d.status.rex;
      if (d.rex) $("#sroots").textContent += `\nREX loops: ${d.rex.state === "ready" ? "converter ready" : d.rex.state === "missing" ? "can't convert yet — install Reason Studios' free REX Shared Library, then restart Pulsar" : "REX library found but not usable: " + d.rex.detail}`;
      if (rx) $("#sroots").textContent += `\n${rx.running ? "converting" : "converted"} REX ${rx.done}/${rx.total} → ${rx.dest} (${rx.converted} new)${rx.errors.length ? "\n  problems:\n  " + rx.errors.slice(0, 8).join("\n  ") : ""}`;
      if (d.status.unpacking || (rx && rx.running)) { setTimeout(soundsInit, 3000); return; }
      if (!d.total && !d.status.running) { await fetch("/sounds/scan", { method: "POST" }); setTimeout(soundsInit, 2000); return; }
      if (d.status.running) setTimeout(soundsInit, 2500);
      soundSearch();
    } catch (e) { $("#sroots").textContent = "SOUNDS needs the updated server — restart it."; }
  }
  async function soundSearch() {
    const q = new URLSearchParams({ q: $("#sq").value, kind: $("#stype").value, cat: $("#scat").value, ...($("#snear").checked ? { bpm: P.bpm, near: 8 } : {}) });
    const d = await (await fetch("/sounds/search?" + q)).json(), box = $("#slist"); box.innerHTML = "";
    if (!d.items.length) { box.textContent = d.total ? "nothing matches" : "no sounds indexed yet"; return; }
    for (const it of d.items) {
      const url = `/sounds/file/${it.id}.wav`;
      const row = el("div", "srow", `<span class="sn" title="${it.path.replace(/"/g, "&quot;")}">${it.name.replace(/</g, "&lt;")}</span><span class="sm">${it.cat}${it.kind === "loop" ? " · loop" : ""}${it.bpm ? " · " + Math.round(it.bpm) : ""}${it.key ? " · " + it.key.replace(" minor", "m") : ""}${it.dur ? " · " + it.dur + "s" : ""}</span>`);
      const pl = el("button", "mini", "▶"); pl.title = "Preview"; pl.addEventListener("click", () => { if (soundPrev) soundPrev.pause(); soundPrev = new Audio(url); soundPrev.play().catch((e) => say("can't play this file in the browser: " + e.message, true)); });
      const add = el("button", "mini", "+ song"); add.title = it.kind === "loop" ? "Add to the song, stretched to its tempo" : "Add at the playhead";
      add.addEventListener("click", () => addSound(it));
      row.prepend(pl); row.append(add);
      if (it.kind === "oneshot") {
        const kv = el("select", "mini"); kv.innerHTML = `<option value="">→ kit</option>` + E.DRUM_VOICES.map((v) => `<option value="${v}"${guessVoice(it) === v ? " selected" : ""}>${E.DRUM_LABELS[v]}</option>`).join("");
        kv.value = ""; kv.addEventListener("change", () => { if (kv.value) soundToKit(it, kv.value); kv.value = ""; });
        const smp = el("button", "mini", "→ sampler"); smp.title = "Make a playable instrument track from this sound"; smp.addEventListener("click", () => soundToSampler(it));
        row.append(kv, smp);
      }
      box.appendChild(row);
    }
  }
  let soundPrev = null;
  const guessVoice = (it) => ({ kick: "kick", snare: "snare", clap: "clap", hat: /open|oh/i.test(it.name) ? "ohat" : "chat", percussion: "perc" })[it.cat] || "";
  async function addSound(it) {
    try {
      let url = `/sounds/file/${it.id}.wav`, beats = null;
      if (it.kind === "loop" && it.bpm) {
        say(`stretching ${it.name} from ${Math.round(it.bpm)} to ${P.bpm} BPM…`);
        const r = await fetch("/sounds/fit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: it.id, bpm: P.bpm }) });
        const d = await r.json(); if (!r.ok) throw new Error(d.error); url = d.url; beats = d.beats;
      }
      const at = P.loop.on ? P.loop.start : snap(transport.beatNow(), 4);
      const t = await addAudioClip(url, it.name, it.cat === "drums" ? "#a78bfa" : null, null, at), c = t.clips[t.clips.length - 1];
      if (beats) { c.length = beats; // fill the cycle region with repeats so the loop keeps going
        if (P.loop.on) for (let st = at + beats; st < P.loop.end - 0.01 && t.clips.length < 32; st += beats) t.clips.push({ ...c, id: uid(), start: st, length: Math.min(beats, P.loop.end - st) });
      }
      if (it.key && it.kind === "loop" && it.key.split(" ")[0] !== P.key.split(" ")[0]) say(`added ${it.name} — note: it's in ${it.key}, your song is in ${P.key}`, true);
      else say(`added ${it.name}${beats ? ` (${beats / 4} bars, locked to ${P.bpm} BPM)` : ""}`);
      changed(true);
    } catch (e) { say("couldn't add it: " + e.message, true); }
  }
  async function soundToKit(it, voice) {
    let t = P.tracks.find((x) => x.kind === "drums"); if (!t) t = newTrack("drums", "Drums");
    const url = `/sounds/file/${it.id}.wav`;
    try { await loadBuffer(url); } catch (e) { say("couldn't load it: " + e.message, true); return; }
    t.devices.kit.samples = t.devices.kit.samples || {}; t.devices.kit.samples[voice] = { url, name: it.name };
    if (t.devices.kit.model === "pulsar") t.devices.kit.model = "909"; // sample pads need a kit model that reads per-voice settings
    sel = { track: t.id, clip: null }; changed(true);
    E.playDrum(ctx, (transport.chains[t.id] || {}).input || transport.master.bus, voice, ctx.currentTime + 0.02, 1, t.devices.kit);
    say(`${E.DRUM_LABELS[voice]} pad now plays “${it.name}” (its TUNE/DEC/level knobs still work)`);
  }
  async function soundToSampler(it) {
    const url = `/sounds/file/${it.id}.wav`;
    try { await loadBuffer(url); } catch (e) { say("couldn't load it: " + e.message, true); return; }
    const role = it.cat === "bass" ? "bass" : ["pad", "keys", "strings"].includes(it.cat) ? "chords" : "lead";
    const t = newTrack("synth", it.name.slice(0, 24)); t.devices.synth.role = role;
    setInstrument(t, "sampler", false); t.devices.synth.sample = { url, root: it.root && it.root > 0 && it.root < 128 ? it.root : 60, name: it.name };
    t.devices.synth.poly = role === "chords";
    if (P.harmony) placeClip(t, role === "chords" ? { steps: P.harmony.steps, notes: revoice(P.harmony, "pad") } : role === "bass" ? E.generateBass({ style: $("#bstyle").value, key: P.key, seed: seed(), density: 0.4, complexity: 0.2 }, drumPattern() || E.generateDrums({ style: "house", bars: 2, seed: seed() }), P.harmony) : E.generateMelody({ key: P.key, density: 0.4, seed: seed() }, P.harmony), "sampled");
    sel = { track: t.id, clip: null }; changed(true);
    say(`sampler track “${t.name}” (root ${E.NOTE_NAMES[t.devices.synth.sample.root % 12]}) — play it from the roll; if it sounds off-key, the sample's root note may be wrong`);
  }
  // ---------- generate a song from the user's own loops ----------
  const LOOP_PARTS = { // which loop roles play in each kind of section (drums: 0 = main groove, 1 = the bigger one)
    Intro: ["harmony", "fx"], Verse: ["drums0", "bass", "harmony"], Pre: ["drums0", "harmony", "lead", "fx"], Build: ["drums0", "harmony", "lead", "fx"],
    Chorus: ["drums1", "bass", "harmony", "lead", "vocal"], Hook: ["drums1", "bass", "harmony", "lead", "vocal"], Drop: ["drums1", "bass", "harmony", "lead", "vocal"],
    Break: ["harmony", "vocal"], Bridge: ["harmony", "vocal", "lead"], Outro: ["harmony", "drums0"],
  };
  const ROLE_TRACK = { drums: ["Drums loop", "#a78bfa"], bass: ["Bass loop", "#4fd1c5"], harmony: ["Keys loop", "#f6ad55"], lead: ["Lead loop", "#fc8181"], vocal: ["Vocal loop", "#f687b3"], fx: ["FX loop", "#90cdf4"] };
  let loopSong = null;
  async function loopSongInit() {
    if (!formulaLib) { try { formulaLib = await (await fetch("/formula/library")).json(); } catch (e) { return; } }
    if (!$("#lgstruct").options.length) $("#lgstruct").innerHTML = Object.entries(formulaLib.structures).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join("");
    if (!$("#lgwords").value) $("#lgwords").value = (selectedGenres().length ? selectedGenres() : [$("#sgenre").value]).map((g) => ({ darktechno: "techno", dnb: "drum", hiphop: "hip hop", riddim: "dubstep", breakbeat: "breakbeat", electro: "electro" })[g] || g).join(" ");
    const g = selectedGenres()[0] || $("#sgenre").value; $("#lgstruct").value = ["house", "techno", "darktechno", "dubstep", "riddim", "dnb", "electro", "trance"].includes(g) ? "edm" : ["hiphop", "trap"].includes(g) ? "hiphop" : "pop";
  }
  async function loopSongGenerate(again) {
    await loopSongInit();
    if (!again && P.tracks.some((t) => t.clips.length) && !confirm("Build a new song from your loops? The current project is replaced (it stays in the autosave until you change something).")) return;
    const keep = $("#lgkeep").checked, words = $("#lgwords").value.split(/[\s,·]+/).filter((w) => w.length > 1);
    const seedV = Math.floor(Math.random() * 1e9);
    $("#lggo").disabled = $("#lgagain").disabled = true; $("#lgres").textContent = "choosing loops…";
    try {
      const r = await fetch("/sounds/compose", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ genres: words, bpm: keep ? P.bpm : null, key: keep ? P.key : null, seed: seedV }) });
      const d = await r.json().catch(() => ({ error: "the server is running old code — restart it (double-click Pulsar Studio)" })); if (!r.ok) throw new Error(d.error);
      if (transport.playing) togglePlay();
      const keyName = E.NOTE_NAMES.includes(d.key.split(" ")[0]) ? d.key : P.key;
      setProject({ ...blankProject(), name: `loops ${words.join(" ") || "mix"} ${new Date().toISOString().slice(5, 10)}`, bpm: Math.round(d.bpm), key: keyName, masterFx: E.newMaster() });
      // stretch / transpose every chosen loop to the song (in parallel)
      const jobs = [];
      for (const [role, list] of Object.entries(d.loops)) list.forEach((it, k) => jobs.push((async () => {
        $("#lgres").textContent = "fitting loops to " + P.bpm + " BPM / " + P.key + "…";
        const f = await (await fetch("/sounds/fit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: it.id, bpm: P.bpm, semitones: it.semitones }) })).json();
        if (f.error) throw new Error(`${it.name}: ${f.error}`);
        const buf = await loadBuffer(f.url);
        return { role, k, it, url: f.url, buf, beats: Math.max(4, Math.round((buf.duration * P.bpm) / 60 / 4) * 4) };
      })()));
      const fitted = await Promise.all(jobs);
      const form = formulaLib.structures[$("#lgstruct").value].form;
      P.sections = []; let at = 0; for (const [name, bars] of form) { P.sections.push({ name, start: at, length: bars * 4 }); at += bars * 4; }
      const tracks = {};
      for (const f of fitted) {
        if (!tracks[f.role]) {
          const [nm, col] = ROLE_TRACK[f.role]; tracks[f.role] = newTrack("audio", nm, col); tracks[f.role].loopRole = f.role;
          // measure the loop itself, so the mix can fix a sub-heavy bass or a dark drum loop on its own track
          const b = E.octaveBands(f.buf);
          tracks[f.role].loopTone = { sub: +(b.bands[63] - b.bands[250]).toFixed(1), top: +b.relPink[8000].toFixed(1) };
        }
      }
      for (const sec of P.sections) {
        const parts = LOOP_PARTS[sec.name.split(" ")[0]] || LOOP_PARTS.Verse;
        for (const part of parts) {
          const role = part.replace(/\d$/, ""), which = +(part.match(/\d$/) || [0])[0];
          const opts = fitted.filter((f) => f.role === role); if (!opts.length) continue;
          const f = opts[Math.min(which, opts.length - 1)];
          if (role === "fx") { // one fx hit leading into the next section
            const st = Math.max(sec.start, sec.start + sec.length - f.beats); tracks.fx.clips.push({ id: uid(), name: f.it.name, src: f.url, start: st, length: Math.min(f.beats, sec.length), offset: 0, gain: 1 }); continue;
          }
          for (let st = sec.start; st < sec.start + sec.length - 0.01; st += f.beats)
            tracks[role].clips.push({ id: uid(), name: f.it.name, src: f.url, start: st, length: Math.min(f.beats, sec.start + sec.length - st), offset: 0, gain: 1 });
        }
      }
      addTransitions(); autoMix();
      pxPerBeat = E.clamp(Math.floor(($("#lanescroll").clientWidth - 30) / at), 3, 22); $("#zoom").value = pxPerBeat;
      changed(true); await autoMaster("stream");
      sel = { track: P.tracks[0].id, clip: null }; render();
      loopSong = d;
      $("#lgres").innerHTML = `<b>${P.bpm} BPM · ${P.key}</b>${d.anchor_pack ? ` · mostly from “${d.anchor_pack}”` : ""}\n` + fitted.map((f) => `${f.role.padEnd(8)} ${f.it.name}  <span style="opacity:.6">${f.it.pack}${f.it.bpm ? ` · ${Math.round(f.it.bpm)}→${P.bpm}` : ""}${f.it.semitones ? ` · ${f.it.semitones > 0 ? "+" : ""}${f.it.semitones} st` : ""}</span>`).join("\n") +
        `\n${P.sections.map((x) => x.name).join(" → ")}` + (d.offline ? `\n(${d.offline} loops skipped: their drive isn't mounted)` : "") + (Object.keys(d.loops).length < 4 ? `\n(only found loops for: ${Object.keys(d.loops).join(", ")} — add more packs or loosen the style words)` : "");
      say(`song built from your loops: ${fitted.length} loops, ${at / 4} bars`); seek(0);
    } catch (e) { $("#lgres").textContent = "⚠ " + e.message; say("loop song failed: " + e.message, true); console.error(e); }
    $("#lggo").disabled = false; $("#lgagain").disabled = false;
  }
  // ---------- genre lab ----------
  let gTimer = null;
  async function genresInit() {
    let d; try { d = await (await fetch("/genres")).json(); } catch (e) { $("#gchain").textContent = "Genre lab needs the updated server — restart it."; return; }
    const t = d.chain.tiers;
    $("#gchain").textContent = `chain: analyst ${t.strong} → critic ${t.reasoning} → synthesis ${t.longctx}\nvia ${d.chain.router ? "your router (" + d.chain.router + ")" : "Ollama directly (" + d.chain.ollama + ")"} · tiers from ${(d.chain.source || "").replace(/^(\/(Users|home)\/[^/]+|\/root)(?=\/)/, "~")}`;
    const box = $("#glist"); box.innerHTML = ""; let running = false;
    for (const g of d.genres) {
      const j = g.job; if (j && j.running) running = true;
      const state = j && j.running ? `⟳ ${j.step}…` : j && j.step === "failed" ? "⚠ failed" : g.learned ? (g.stale ? "learned · new songs since" : "learned ✓") : "not studied";
      const row = el("div", "", `<span style="flex:1"><b>${g.genre.replace(/</g, "&lt;")}</b> <span style="opacity:.6">${g.songs} songs · ${g.loops} loops</span></span><span>${state}</span>`);
      const st = el("button", "mini", g.learned ? "Re-study" : "Study"); st.addEventListener("click", () => studyGenre(g.genre));
      row.appendChild(st);
      if (g.learned) {
        const v = el("button", "mini", "View"); v.addEventListener("click", () => showGenre(g.genre));
        const mk = el("button", "mini", "Make a song"); mk.addEventListener("click", () => genreSong(g.genre));
        row.append(v, mk);
      }
      if (j && j.step === "failed") row.title = j.log.join("\n");
      box.appendChild(row);
    }
    if (!d.genres.length) box.textContent = "No genres yet: analyse songs above (tag them with a genre), or index loop packs in SOUNDS.";
    clearTimeout(gTimer); if (running) gTimer = setTimeout(genresInit, 4000);
  }
  async function studyGenre(g) {
    const r = await fetch("/genres/study", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ genre: g }) });
    const d = await r.json().catch(() => ({ error: "restart the server" })); if (!r.ok) { say(d.error, true); return; }
    say(`studying ${g}: your models are working through it (analyst → critic → synthesis); this takes a few minutes`); genresInit();
  }
  async function showGenre(g) {
    const d = await (await fetch(`/genres/${encodeURIComponent(g)}`)).json(); if (d.error) { $("#gprof").textContent = d.error; return; }
    const p = d.profile || {}, r = p.producer_rules || {}, li = (a) => (a || []).map((x) => "• " + (typeof x === "string" ? x : JSON.stringify(x))).join("\n");
    const bad = ((d.critic || {}).checked || []).filter((c) => c.verdict === "contradicted");
    const dist = (d.measured || {}).distinctive || [];
    $("#gprof").innerHTML = `<b>${(p.name || g).replace(/</g, "&lt;")}</b> — ${p.one_line || ""}\n` +
      `Evidence: ${d.songs_used} songs, ${(d.measured.library || {}).loops || 0} loops · confidence ${p.confidence || "?"} · learned ${d.updated}\n` +
      (dist.length ? `\nMeasured signature (vs your other songs):\n${dist.map((x) => `• ${x.meaning}: ${x.genre_median} ${x.unit} (others ${x.others_median}; ${x.z > 0 ? "+" : ""}${x.z} sd)`).join("\n")}\n` : "\nMeasured signature: needs songs of other genres to compare against.\n") +
      `\nWhat makes it unique:\n${li(p.what_makes_it_unique)}\n\nNuances:\n${li(p.nuances)}\n` +
      ((p.contrasts || []).length ? `\nVersus neighbours:\n${(p.contrasts || []).map((c) => `• vs ${c.vs}: ${c.difference}`).join("\n")}\n` : "") +
      `\nProduction rules: ${r.bpm ? r.bpm.join("–") + " BPM" : ""} · ${r.mode || ""} · swing ${r.swing ?? "–"} · drums like ${r.drum_style}${r.four_on_the_floor ? " (four-on-the-floor)" : ""}${r.halftime ? " (halftime)" : ""} · ${r.brightness || ""}, ${r.width || ""}, ${r.busyness || ""} · ${r.loudness_lufs ?? "–"} LUFS\n` +
      (r.structure ? `Structure: ${r.structure.map((s) => s.join(" ")).join(" → ")}\n` : "") +
      (r.sounds ? `Sounds: ${r.sounds.join("; ")}\n` : "") + (r.avoid ? `Avoid: ${r.avoid.join("; ")}\n` : "") +
      (bad.length ? `\nThe critic rejected: ${bad.map((c) => c.claim).join("; ")}\n` : "") +
      `\nModels: ${Object.entries(d.models || {}).map(([k, v]) => `${k} ${v}`).join(" · ")}`;
  }
  async function genreSong(g) {
    const d = await (await fetch(`/genres/${encodeURIComponent(g)}`)).json(); if (d.error) { say(d.error, true); return; }
    const r = (d.profile || {}).producer_rules || {}, style = E.STYLES[r.drum_style] ? r.drum_style : "house";
    const bpm = Array.isArray(r.bpm) && r.bpm.length === 2 ? Math.round((r.bpm[0] + r.bpm[1]) / 2) : E.STYLES[style].bpm;
    const mode = r.mode === "major" ? "major" : "minor", root = E.NOTE_NAMES[Math.floor(Math.random() * 12)];
    const deg = Array.isArray(r.progressions) && r.progressions.length ? r.progressions[Math.floor(Math.random() * r.progressions.length)].filter((x) => Number.isInteger(x) && x >= 0 && x <= 6) : null;
    const form = Array.isArray(r.structure) && r.structure.length ? r.structure.filter((x) => Array.isArray(x) && x.length === 2).map(([n, b]) => [String(n).replace(/^(Hook)/, "Chorus"), Math.max(2, Math.min(32, Math.round(+b) || 8))]) : null;
    const G = { style, styles: [style], mood: mode === "minor" ? "dark" : "uplifting", rhythm: r.busyness === "sparse" ? "pad" : r.busyness === "busy" ? "arp" : "stabs",
      chordSound: r.brightness === "bright" ? "pluck" : "pad", lead: "lead", density: r.busyness === "sparse" ? 0.3 : r.busyness === "busy" ? 0.6 : 0.45 };
    await buildFormula({ bpm, key: `${root} ${mode}`, deg, form, name: g, G, swing: typeof r.swing === "number" ? E.clamp(r.swing * 2, 0, 0.6) : null, rules: r });
  }
  // ---------- lyric library ----------
  async function loadLyricList(select) {
    try {
      const d = await (await fetch("/lyrics")).json();
      $("#lsaved").innerHTML = `<option value="">My lyrics… (${d.lyrics.length})</option>` + d.lyrics.map((x) => `<option${x.name === select ? " selected" : ""}>${x.name.replace(/</g, "&lt;")}</option>`).join("");
    } catch (e) { /* older server */ }
  }
  async function saveLyrics() {
    const text = $("#lyrics").value.trim(); if (!text) { say("nothing to save — write or paste lyrics first", true); return; }
    const guess = ($("#lsaved").value || (text.split("\n").find((l) => l.trim() && !/^\[/.test(l)) || "untitled")).replace(/[^\w .,'()&!-]+/g, "").slice(0, 60).trim();
    const name = prompt("Save these lyrics as:", guess); if (!name) return;
    const r = await fetch(`/lyrics/${encodeURIComponent(name.trim())}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
    const d = await r.json().catch(() => ({ error: "restart the server (old code)" })); if (!r.ok) { say("save failed: " + d.error, true); return; }
    await loadLyricList(d.saved); say(`lyrics saved as “${d.saved}”`);
  }
  async function openLyrics(name) {
    if (!name) return;
    const d = await (await fetch(`/lyrics/${encodeURIComponent(name)}`)).json();
    $("#lyrics").value = d.text; say(`lyrics: ${name}`);
  }
  async function removeLyrics() {
    const name = $("#lsaved").value; if (!name) return;
    if (!confirm(`Remove “${name}” from your lyrics? (It's kept in output/_lyrics/_deleted.)`)) return;
    await fetch(`/lyrics/${encodeURIComponent(name)}`, { method: "DELETE" }); await loadLyricList(); say(`removed “${name}”`);
  }

  // ---------- tap drums ----------
  const TAP_KEYS = { a: "kick", s: "snare", d: "clap", f: "chat", g: "ohat", h: "perc" }, tap = { rec: null };
  function tapTrack() {
    let t = P.tracks.find((x) => x.kind === "drums");
    if (!t) { t = newTrack("drums", "Drums"); changed(true); }
    if (!transport.chains[t.id]) transport.sync(P, buffers);
    return t;
  }
  function tapHit(voice, vel = 0.9) {
    if (ctx.state === "suspended") ctx.resume();
    const t = tapTrack(), ch = transport.chains[t.id]; if (!ch) return;
    E.playDrum(ctx, ch.input, voice, ctx.currentTime + 0.005, vel, t.devices.kit);
    if (tap.rec) tap.rec.push({ t: ctx.currentTime, voice, vel });
    const pad = document.querySelector(`.tpad[data-v="${voice}"]`); if (pad) { pad.classList.add("hit"); setTimeout(() => pad.classList.remove("hit"), 90); }
  }
  function buildPads() {
    const box = $("#tpads"); box.innerHTML = "";
    for (const [k, v] of Object.entries(TAP_KEYS)) {
      const b = el("button", "tpad", `${E.DRUM_LABELS[v]}<br><span style="opacity:.6">${k.toUpperCase()}</span>`); b.dataset.v = v;
      b.addEventListener("pointerdown", (e) => { e.preventDefault(); tapHit(v, 0.95); });
      box.appendChild(b);
    }
    document.addEventListener("keydown", (e) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
      const v = TAP_KEYS[e.key.toLowerCase()]; if (!v) return;
      const tabOn = !$('.tab[data-tab="duet"]').hidden; if (!tabOn && !tap.rec) return; // keys only act as pads on the DUET tab
      e.preventDefault(); tapHit(v, e.shiftKey ? 0.6 : 0.95);
    });
  }
  async function tapRecord() {
    if (tap.rec || duet.busy) return;
    if (ctx.state === "suspended") await ctx.resume();
    const t = tapTrack(), btn = $("#trec"), label = btn.textContent; btn.classList.add("rec"); btn.textContent = "■ tap now…";
    let t0 = 0; tap.rec = [];
    const w = await takeWindow({ bars: +$("#tbars").value, along: $("#dalong").checked, countEl: $("#tcount"), onArm: (x) => (t0 = x) });
    const hits = tap.rec; tap.rec = null; btn.classList.remove("rec"); btn.textContent = label;
    const stepDur = 60 / P.bpm / SPB, steps = w.bars * 16, lat = ctx.outputLatency || 0;
    // you tap to what you hear, which reaches you `outputLatency` after it's scheduled
    const pat = H.toDrums(hits.map((h) => ({ ...h, t: h.t - t0 - lat })).filter((h) => h.t > -stepDur / 2), { stepDur, steps, voices: E.DRUM_VOICES });
    let c = t.clips.find((c) => Math.abs(c.start - w.start) < 0.01);
    if (c && $("#tmode").value === "merge" && c.pattern) {
      const old = c.pattern; for (const v of E.DRUM_VOICES) for (let i = 0; i < steps; i++) pat.lanes[v][i] = Math.max(pat.lanes[v][i], (old.lanes[v] || [])[i % old.steps] || 0);
    }
    if (c) { c.pattern = pat; c.length = w.bars * 4; c.name = "tapped"; } else t.clips.push({ id: uid(), name: "tapped", start: w.start, length: w.bars * 4, pattern: pat });
    sel = { track: t.id, clip: null }; changed(true);
    $("#tresult").textContent = `${hits.length} taps\n` + ["kick", "snare", "clap", "chat", "ohat", "perc"].filter((v) => pat.lanes[v].some(Boolean)).map((v) => v.padEnd(6) + pat.lanes[v].map((x, i) => (x ? "x" : i % 4 ? "·" : "|")).join("")).join("\n");
    say(`tapped beat → drum pattern at bar ${w.start / 4 + 1}`);
  }

  // ---------- voice lab ----------
  const prof = () => ($("#vprof").value.trim().replace(/[^A-Za-z0-9_-]/g, "") || "me");
  const READ_LINES = [
    "The quiet harbor woke slowly as the gulls began their argument over yesterday's bread.",
    "Judge the bright fox by its tracks, not by the shadow it throws across the snow.",
    "We drove past the old mill at midnight, windows down, singing every word wrong.",
    "Thick fog rolled over the valley, and the church bell sounded strangely close.",
    "She measured the room twice, then laughed and moved the piano anyway.",
  ];
  let lineIdx = 0;
  const lyricLines = () => $("#lyrics").value.split("\n").map((l) => l.trim()).filter((l) => l && !/^\[.*\]$/.test(l));
  const EXERCISES = {
    sustain: { name: "Long notes", secs: 10, text: () => "Sing a long, steady “ahh” on a comfortable note. Breathe, then do another on a different note. Keep it even: the trainer scores how steady you hold the pitch." },
    siren: { name: "Range siren", secs: 12, text: () => "Slide on “ooo” from your lowest comfortable note up to your highest, and back down. Don't strain — this measures your range." },
    scale: { name: "Pitch trainer (scale)", secs: 0, text: () => `You'll hear a note, then sing it back (“la”). Nine notes up and down the ${P.key} scale. The trainer shows how close each one was.` },
    lyric: { name: "Sing a lyric line", secs: 12, text: () => { const L = lyricLines(); return L.length ? `Sing this line the way you would on a record:\n\n“${L[lineIdx % L.length]}”` : "Write or open some lyrics in the LYRICS tab first, or sing any line you know."; } },
    read: { name: "Read aloud", secs: 10, text: () => `Read this out loud in your normal voice:\n\n“${READ_LINES[lineIdx % READ_LINES.length]}”` },
    free: { name: "Free singing", secs: 30, text: () => "Sing anything for 30 seconds — your style, your songs. Variety (soft, loud, low, high) makes the best voice model." },
  };
  function voiceUI() {
    const ex = EXERCISES[$("#vex").value] || EXERCISES.sustain;
    $("#vprompt").textContent = ex.text(); $("#vplayref").hidden = $("#vex").value !== "scale"; $("#vtarget").textContent = "";
  }
  function scaleNotes() {
    const k = E.parseKey(P.key), sc = E.scaleOf(P.key), mid = P.voiceRange ? (P.voiceRange.low + P.voiceRange.high) / 2 : 50;
    let root = 48 + k.root; while (root + 4 < mid - 6) root += 12; while (root + 4 > mid + 6) root -= 12;
    const deg = [0, 1, 2, 3, 4, 3, 2, 1, 0]; return deg.map((d) => root + sc.steps[d]);
  }
  function refTone(note, at, dur) {
    const o = ctx.createOscillator(), g = ctx.createGain(); o.type = "triangle"; o.frequency.value = 440 * Math.pow(2, (note - 69) / 12);
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.18, at + 0.03); g.gain.setTargetAtTime(0, at + dur - 0.05, 0.03);
    o.connect(g).connect(ctx.destination); o.start(at); o.stop(at + dur + 0.2);
  }
  async function voiceRecord() {
    if (duet.busy) return;
    const key = $("#vex").value, ex = EXERCISES[key], btn = $("#vrec");
    try { if (ctx.state === "suspended") await ctx.resume(); await micOn(); } catch (e) { $("#vres").textContent = "Couldn't open the microphone: " + e.message; return; }
    if (transport.playing) await togglePlay();
    duet.busy = true; btn.classList.add("rec");
    const notes = key === "scale" ? scaleNotes() : null, call = 0.7, resp = 1.1;
    const secs = notes ? notes.length * (call + resp) + 0.5 : ex.secs;
    for (let i = 3; i > 0; i--) { btn.textContent = `starting in ${i}…`; await new Promise((r) => setTimeout(r, 700)); }
    const t0 = ctx.currentTime + 0.1, windows = [];
    if (notes) notes.forEach((n, i) => { const at = t0 + i * (call + resp); refTone(n, at, call); windows.push({ n, from: at + call + 0.15, to: at + call + resp - 0.1 }); });
    duet.rec = { chunks: [] }; const live = [];
    duet.onPitch = (p) => {
      const now = ctx.currentTime; btn.textContent = `■ ${Math.max(0, Math.ceil(t0 + secs - now))} s`;
      if (notes) { const w = windows.find((w) => now >= w.from - 0.9 && now < w.to); if (w) { $("#vtarget").textContent = `→ ${H.noteName(w.n)}`; if (p && now >= w.from) { const c = Math.round((p.midi - w.n) * 100); $("#vnote").style.color = Math.abs(c) < 25 ? "#41e0a3" : Math.abs(c) < 60 ? "#ffcf4a" : "#ff7a7a"; } } }
      if (p) live.push(p.midi);
    };
    await new Promise((r) => setTimeout(r, (t0 + secs - ctx.currentTime) * 1000 + 200));
    duet.onPitch = null; $("#vnote").style.color = ""; $("#vtarget").textContent = "";
    const rec = duet.rec; duet.rec = null; duet.busy = false; btn.classList.remove("rec"); btn.textContent = "● Record take";
    const sr = ctx.sampleRate, n = Math.ceil(secs * sr), x = new Float32Array(n);
    for (const c of rec.chunks) { const o = Math.round((c.t - t0) * sr); for (let i = 0; i < c.d.length; i++) { const j = o + i; if (j >= 0 && j < n) x[j] = c.d[i]; } }
    // coaching
    let coach = "";
    if (notes) {
      const res = windows.map((w) => { const a = Math.round((w.from - t0) * sr), b = Math.round((w.to - t0) * sr); const ns = H.pitchTrack(x.subarray(Math.max(0, a), Math.min(n, b)), sr); const m = ns.length ? ns.sort((p, q) => q.dur - p.dur)[0].midi : null; return { want: w.n, got: m, cents: m == null ? null : Math.round((m - w.n) * 100) }; });
      const hit = res.filter((r) => r.cents != null && Math.abs(r.cents) <= 30).length;
      coach = `Pitch: ${hit}/${res.length} notes within 30 cents\n` + res.map((r) => `${H.noteName(r.want).padEnd(4)} ${r.cents == null ? "not heard" : (r.cents > 0 ? "+" : "") + r.cents + "¢" + (Math.abs(r.cents) <= 30 ? " ✓" : r.cents > 0 ? " (sharp)" : " (flat)")}`).join("\n");
      const avg = res.filter((r) => r.cents != null).reduce((s, r) => s + r.cents, 0) / Math.max(1, res.filter((r) => r.cents != null).length);
      if (Math.abs(avg) > 20) coach += `\nOn average you're ${Math.abs(Math.round(avg))}¢ ${avg > 0 ? "sharp — relax, aim a hair lower" : "flat — more breath support, aim a hair higher"}.`;
    } else if (key === "sustain" && live.length > 20) {
      const ns = H.pitchTrack(x, sr).filter((q) => q.dur > 1);
      if (ns.length) { const m = ns[0].midi; const dev = Math.sqrt(live.filter((v) => Math.abs(v - m) < 1.5).reduce((s, v) => s + (v - m) ** 2, 0) / live.length) * 100; coach = `Held ${H.noteName(m)} · wobble ±${Math.round(dev)}¢ ${dev < 15 ? "(very steady)" : dev < 35 ? "(good)" : "(work on steadiness: slower breath out)"}`; }
    }
    if (key === "lyric" || key === "read") lineIdx++;
    $("#vres").textContent = (coach ? coach + "\n" : "") + "saving take…";
    const buf = { numberOfChannels: 1, length: n, sampleRate: sr, getChannelData: () => x };
    try {
      const r = await fetch(`/voice/${prof()}/take?label=${encodeURIComponent(key)}`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: E.wavBlob(buf, { bits: 32 }) });
      const d = await r.json().catch(() => ({ error: "restart the server (old code)" })); if (!r.ok) throw new Error(d.error);
      $("#vres").textContent = (coach ? coach + "\n" : "") + `saved ${d.seconds}s` + (d.low != null ? ` · ${H.noteName(d.low)}–${H.noteName(d.high)}` : "") + (d.issues.length ? "\n⚠ " + d.issues.join("\n⚠ ") : " · clean take");
    } catch (e) { $("#vres").textContent += "\nsave failed: " + e.message; }
    voiceRefresh(); voiceUI();
  }
  async function voiceRefresh() {
    try {
      const d = await (await fetch(`/voice/${prof()}`)).json(); if (d.error) { $("#vsum").textContent = d.error; return; }
      if (d.range) { P.voiceRange = d.range; autosave(); }
      $("#vsum").textContent = `${d.minutes} min in ${d.takes.length} takes · ${d.advice}` + (d.range ? `\nYour range: ${H.noteName(d.range.low)} – ${H.noteName(d.range.high)} (generated vocal melodies are moved into it)` : "") +
        `\nTrainer: ${d.trainer ? "Applio at " + d.trainer.dir : "Applio not installed (see SETUP.md → Voice Lab)"}` + (d.status.model ? `\nModel: ${d.status.model} ✓` : "");
      const box = $("#vtakes"); box.innerHTML = "";
      for (const t of d.takes.slice().reverse()) {
        const row = el("div", t.issues && t.issues.length ? "bad" : "", `<span>${t.file.slice(9, 40)}</span><span>${t.seconds}s</span><span>${t.issues && t.issues.length ? "⚠ " + t.issues[0].split(":")[0] : "ok"}</span>`);
        const pl = el("button", "mini", "▶"); pl.addEventListener("click", () => new Audio(`/voice/${prof()}/take/${t.file}`).play());
        const rm = el("button", "mini", "✕"); rm.title = "Remove (kept in _deleted)"; rm.addEventListener("click", async () => { await fetch(`/voice/${prof()}/take/${t.file}`, { method: "DELETE" }); voiceRefresh(); });
        row.prepend(pl); row.appendChild(rm); box.appendChild(row);
      }
      $("#vlog").textContent = d.status.log || "";
      if (d.status.running) setTimeout(voiceRefresh, 5000);
    } catch (e) { $("#vsum").textContent = "Voice Lab needs the updated server — restart it."; }
  }
  async function voiceTrain() {
    const r = await fetch(`/voice/${prof()}/train`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ epochs: +$("#vepochs").value }) });
    const d = await r.json().catch(() => ({ error: "HTTP " + r.status }));
    if (!r.ok) { $("#vlog").textContent = d.error; say(d.error, true); return; }
    say(`training started (${d.steps.join(" → ")}) — this takes a while; the log updates below`); setTimeout(voiceRefresh, 2000);
  }
  async function voiceConvert() {
    const t = trackOf(sel.track); const c = t && t.kind === "audio" ? (clipOf(t, sel.clip) || t.clips[0]) : null;
    if (!c) { say("select a vocal audio track first (e.g. ACE vocals)", true); return; }
    say("re-singing in your voice…");
    const r = await fetch(`/voice/${prof()}/convert`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ src: c.src }) });
    const d = await r.json().catch(() => ({ error: "HTTP " + r.status })); if (!r.ok) { say("convert failed: " + d.error, true); return; }
    c.src = d.url; await loadBuffer(d.url).catch(() => {}); changed(true); say("that vocal is now in your voice");
  }

  // ---------- duet: hum a melody / beatbox a beat into the mic ----------
  const H = window.PulsarHum;
  const duet = { stream: null, src: null, proc: null, an: null, rec: null, busy: false, last: null };
  function duetTrack(sound) {
    let t = P.tracks.find((x) => x.kind === "synth" && x.devices.synth.role === "duet") || P.tracks.find((x) => x.kind === "synth" && /^duet/i.test(x.name));
    if (!t) {
      t = newTrack("synth", "Duet", "#ff9de2");
      Object.assign(t.devices.synth, E.randomPatch(sound || "lead", seed()) || {});
      t.devices.synth.role = "duet"; t.devices.synth.poly = false;
      E.ensureDevices(t);
      Object.assign(t.devices.reverb, { on: true, type: 1, mix: 0.16, damp: 0.45 }); Object.assign(t.devices.delay, { on: true, mode: 1, mix: 0.12 });
      t.devices.channel.volume = 0.5;
    }
    return t;
  }
  async function micOn() {
    if (duet.stream) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error("this page can't use the microphone here — open the studio at http://127.0.0.1:8800 on the Mac (or over https)");
    duet.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    duet.src = ctx.createMediaStreamSource(duet.stream);
    duet.an = ctx.createAnalyser(); duet.an.fftSize = 2048; duet.src.connect(duet.an);
    duet.proc = ctx.createScriptProcessor(1024, 1, 1);
    const sink = ctx.createGain(); sink.gain.value = 0;
    duet.src.connect(duet.proc); duet.proc.connect(sink).connect(ctx.destination);
    duet.proc.onaudioprocess = (e) => { if (duet.rec) duet.rec.chunks.push({ t: e.playbackTime - e.inputBuffer.length / ctx.sampleRate, d: new Float32Array(e.inputBuffer.getChannelData(0)) }); };
    const live = new Float32Array(2048), mm = $("#dmeter").getContext("2d");
    const loop = () => {
      if (!duet.an) return;
      duet.an.getFloatTimeDomainData(live);
      const p = H.livePitch(live, ctx.sampleRate);
      let e = 0; for (const v of live) e += v * v; const lv = Math.min(1, Math.sqrt(e / live.length) * 6);
      mm.clearRect(0, 0, 220, 10); mm.fillStyle = lv > 0.9 ? "#ff7a7a" : "#41e0a3"; mm.fillRect(0, 0, lv * 220, 10);
      const txt = p ? `${p.name}${p.cents >= 0 ? "+" : ""}${p.cents}` : "—";
      if ($("#dtarget").value !== "drums") $("#dnote").textContent = txt;
      $("#lnote").textContent = txt; $("#vnote").textContent = txt;
      if (duet.onPitch) duet.onPitch(p, lv);
      requestAnimationFrame(loop);
    };
    loop();
  }
  function click(at, accent) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = accent ? 1600 : 1000; g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.35, at + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.06);
    o.connect(g).connect(transport.master.bus); o.start(at); o.stop(at + 0.08);
  }
  /** Count-in + (optionally) the song playing + a timed window. Returns the take's clock. */
  async function takeWindow({ bars, along, countEl, onArm }) {
    const start = P.loop.on ? P.loop.start : snap(transport.beatNow(), 4);
    if (P.loop.on && along) bars = Math.max(1, Math.min(bars, Math.floor((P.loop.end - P.loop.start) / 4)));
    const beat = 60 / P.bpm, lat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
    if (transport.playing) await togglePlay();
    const t0 = ctx.currentTime + 0.15 + 4 * beat; // downbeat of the take, after a 1-bar count-in
    for (let b = 0; b < 4; b++) click(t0 - (4 - b) * beat, b === 0);
    const countdown = setInterval(() => { const left = Math.ceil((t0 - ctx.currentTime) / beat); if (countEl) countEl.textContent = left > 0 ? `${left}…` : `bar ${Math.floor((ctx.currentTime - t0) / beat / 4) + 1}/${bars}`; }, 50);
    if (onArm) onArm(t0);
    if (along) setTimeout(() => { transport.sync(P, buffers); transport.position = start; transport.play(start, t0); $("#play").classList.add("on"); }, Math.max(0, (t0 - ctx.currentTime - 0.3) * 1000));
    else for (let b = 0; b < bars * 4; b++) click(t0 + b * beat, b % 4 === 0); // metronome when you're on your own
    const end = t0 + bars * 4 * beat + 0.25;
    await new Promise((r) => setTimeout(r, (end - ctx.currentTime) * 1000));
    clearInterval(countdown); if (countEl) countEl.textContent = "";
    if (along && transport.playing) await togglePlay();
    return { start, bars, t0, beat, lat };
  }
  /** Mic take on the song's clock. opts: target (melody|bass|drums|vocal), bars, along, button, countEl, resultEl. */
  async function duetRecord(opts = {}) {
    if (duet.busy) return;
    const target = opts.target || $("#dtarget").value, along = opts.along ?? $("#dalong").checked;
    const btn = opts.button || $("#drec"), resEl = opts.resultEl || $("#dresult"), label = btn.textContent;
    try { if (ctx.state === "suspended") await ctx.resume(); await micOn(); }
    catch (e) { say("mic: " + e.message, true); resEl.textContent = "Couldn't open the microphone: " + e.message; return; }
    duet.busy = true; btn.classList.add("rec"); btn.textContent = "■ recording…";
    duet.rec = { chunks: [] };
    const w = await takeWindow({ bars: opts.bars || +$("#dbars").value, along, countEl: opts.countEl || $("#dcount") });
    const rec = duet.rec; duet.rec = null;
    btn.classList.remove("rec"); btn.textContent = label; duet.busy = false;
    // stitch the take onto the song's clock: sample at t (context time) belongs to song time t − latency − t0
    const sr = ctx.sampleRate, from = w.t0 - 0.12 + w.lat, n = Math.ceil((w.bars * 4 * w.beat + 0.3) * sr), x = new Float32Array(n);
    for (const c of rec.chunks) { const o = Math.round((c.t - from) * sr); for (let i = 0; i < c.d.length; i++) { const j = o + i; if (j >= 0 && j < n) x[j] = c.d[i]; } }
    const tk = { x, sr, offset: 0.12, start: w.start, bars: w.bars, target, forceTarget: opts.target === "vocal" ? "vocal" : null, resEl };
    if (tk.forceTarget) duet.lastVocal = tk; else { duet.last = tk; $("#dagain").disabled = false; }
    applyTake(tk);
  }
  function applyTake(tk) {
    const stepDur = 60 / P.bpm / SPB, steps = tk.bars * 16, target = tk.forceTarget || $("#dtarget").value, nudge = (+$("#dnudge").value || 0) / 1000, resEl = tk.resEl || resEl;
    tk = { ...tk, offset: tk.offset - nudge };
    let peak = 0; for (const v of tk.x) peak = Math.max(peak, Math.abs(v));
    if (peak < 0.01) { say("didn't hear anything — check the mic input (System Settings → Sound → Input) and that the browser has mic permission", true); resEl.textContent = "Silence. Nothing changed."; return; }
    if (target === "drums") {
      const hits = H.beatTrack(tk.x, tk.sr).map((h) => ({ ...h, t: h.t - tk.offset }));
      const pat = H.toDrums(hits, { stepDur, steps, voices: E.DRUM_VOICES });
      let t = P.tracks.find((x) => x.kind === "drums"); if (!t) t = newTrack("drums", "Drums");
      const c = t.clips.find((c) => Math.abs(c.start - tk.start) < 0.01);
      if (c) { c.pattern = pat; c.length = tk.bars * 4; c.name = "beatbox"; } else t.clips.push({ id: uid(), name: "beatbox", start: tk.start, length: tk.bars * 4, pattern: pat });
      sel = { track: t.id, clip: null }; changed(true);
      const count = (v) => pat.lanes[v].filter(Boolean).length;
      resEl.textContent = `${hits.length} hits → kick ${count("kick")} · snare ${count("snare")} · hat ${count("chat")}\n` + ["kick", "snare", "chat"].map((v) => v.padEnd(6) + pat.lanes[v].map((x, i) => (x ? "x" : i % 4 ? "·" : "|")).join("")).join("\n");
      say(`beatbox → drum pattern at bar ${tk.start / 4 + 1} (fix any wrong hits in the kit sequencer)`);
      return;
    }
    const notes = H.pitchTrack(tk.x, tk.sr).map((n) => ({ ...n, t: n.t - tk.offset }));
    if (!notes.length) { resEl.textContent = "Heard sound but no clear pitch. Hum steadily (\"mmm\" or \"doo\") a little louder."; say("no pitch found in that take", true); return; }
    if ($("#dkey").checked) { const k = H.guessKey(notes); if (k && k !== P.key) { P.key = k; $("#key").value = k; } }
    if (target === "vocal") { // the line you'll sing: keep your own octave, store it for the ACE score, and add a quiet guide track
      const pat = H.toPattern(notes, { stepDur, steps, key: P.key, snap: $("#lsnap") ? $("#lsnap").checked : true, octave: "0", target: "melody", scaleOf: E.scaleOf });
      P.vocalMelody = { steps, notes: pat.notes, start: tk.start };
      let g = P.tracks.find((x) => x.kind === "synth" && x.devices.synth.role === "vocalguide");
      if (!g) { g = newTrack("synth", "Vocal guide", "#f6c177"); g.devices.synth.role = "vocalguide"; setInstrument(g, "flute", false); g.devices.channel.volume = 0.35; }
      const gc = g.clips.find((c) => Math.abs(c.start - tk.start) < 0.01);
      if (gc) { gc.pattern = { steps, notes: pat.notes }; gc.length = tk.bars * 4; } else g.clips.push({ id: uid(), name: "hummed vocal", start: tk.start, length: tk.bars * 4, pattern: { steps, notes: pat.notes } });
      if ($("#lusehum")) $("#lusehum").checked = true;
      changed(true);
      resEl.textContent = `${pat.notes.length} notes: ` + pat.notes.map((n) => H.noteName(n.note)).join(" ") + `\nACE will sing your lyrics on this melody (repeating every ${tk.bars} bars). Mute "Vocal guide" if you don't want to hear it.`;
      say("hummed vocal melody saved — press Sing it");
      return;
    }
    const pat = H.toPattern(notes, { stepDur, steps, key: P.key, snap: $("#dsnap").checked, octave: $("#doct").value, target, scaleOf: E.scaleOf });
    const t = target === "bass" ? synthFor("bass", "Bass", "bass") : duetTrack($("#dsound").value);
    const c = t.clips.find((c) => Math.abs(c.start - tk.start) < 0.01);
    const name = target === "bass" ? "hummed bass" : "duet";
    if (c) { c.pattern = pat; c.length = tk.bars * 4; c.name = name; } else t.clips.push({ id: uid(), name, start: tk.start, length: tk.bars * 4, pattern: pat });
    sel = { track: t.id, clip: null }; changed(true);
    resEl.textContent = `${pat.notes.length} notes in ${P.key}: ` + pat.notes.map((n) => H.noteName(n.note)).join(" ");
    say(`${target === "bass" ? "bass line" : "Duet channel"}: ${pat.notes.length} notes at bar ${tk.start / 4 + 1} — edit them in the roll, or Redo to re-read the take with other settings`);
  }

  // ---------- wiring ----------
  let swingKnob, masterKnob;
  function init() {
    const keys = []; for (const n of E.NOTE_NAMES) { keys.push(n + " minor"); keys.push(n + " major"); }
    $("#key").innerHTML = keys.map((k) => `<option>${k}</option>`).join("");
    $("#gstyle").innerHTML = Object.keys(E.STYLES).map((s) => `<option value="${s}">${s} · ${E.STYLES[s].bpm}</option>`).join("");
    swingKnob = Knob(["swing", "SWING", 0, 0.7, 0.1, "%"], P, () => autosave(), 28);
    masterKnob = Knob(["master", "MASTER", 0, 1.2, 0.9, ""], P, () => transport.sync(P, buffers), 28);
    // knobs read the live project object
    const bindKnob = (slot, k, key) => { $(slot).appendChild(k); };
    bindKnob("#swingknob", swingKnob); bindKnob("#masterknob", masterKnob);
    const gk = $("#gknobs");
    gk.appendChild(Knob(["density", "DENSITY", 0, 1, 0.6, "%"], gopts, null, 30));
    gk.appendChild(Knob(["complexity", "COMPLEX", 0, 1, 0.4, "%"], gopts, null, 30));
    gk.appendChild(Knob(["humanize", "HUMAN", 0, 1, 0.3, "%"], gopts, () => { P.humanize = gopts.humanize; }, 30));

    // generator tabs
    $("#tabs").addEventListener("click", (e) => {
      const tab = e.target.dataset.tab; if (!tab) return;
      document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
      document.querySelectorAll(".tab").forEach((d) => (d.hidden = d.dataset.tab !== tab));
    });
    $("#sgenre").innerHTML = Object.keys(GENRES).map((g) => `<option>${g}</option>`).join("");
    const chips = $("#sgenres");
    for (const g of Object.keys(GENRES)) {
      const c = el("button", "chip" + (g === "house" ? " on" : ""), g); c.dataset.g = g;
      c.addEventListener("click", () => {
        c.classList.toggle("on");
        if (!selectedGenres().length) c.classList.add("on"); // at least one
        $("#sgenre").value = selectedGenres()[0];
        const sg = selectedGenres(); $("#blendinfo").textContent = sg.length > 1 ? `bending ${sg.join(" × ")} · ${E.blendStyles(sg.map((x) => GENRES[x].style)).bpm} bpm` : "";
      });
      chips.appendChild(c);
    }
    $("#rcat").innerHTML = E.RIFF_CATEGORIES.map((c) => `<option>${c}</option>`).join("");
    const fillRiffs = () => { const cat = $("#rcat").value; $("#rstyle").innerHTML = E.RIFFS.filter((r) => E.RIFF_LIBRARY[r].cat === cat).map((r) => `<option>${r}</option>`).join(""); showRiff(); };
    const showRiff = () => { const lib = E.RIFF_LIBRARY[$("#rstyle").value]; if (!lib) return; $("#rabout").textContent = `${lib.about} · suits ${lib.amp} amp, ${lib.tuning}`; if ($("#rauto").checked) { $("#ramp").value = lib.amp; $("#rtuning").value = lib.tuning; } };
    $("#rcat").addEventListener("change", fillRiffs); $("#rstyle").addEventListener("change", showRiff);
    $("#riffrand").addEventListener("click", () => { const opts = [...$("#rstyle").options]; $("#rstyle").value = opts[Math.floor(Math.random() * opts.length)].value; showRiff(); $("#riffgo").click(); });
    $("#rtuning").innerHTML = Object.keys(E.TUNINGS).map((t) => `<option ${t === "drop C" ? "selected" : ""}>${t}</option>`).join("");
    fillRiffs();
    $("#rknobs").appendChild(Knob(["density", "DENSITY", 0.1, 1, 0.6, "%"], ropts, null, 30));
    $("#rknobs").appendChild(Knob(["palm", "PALM MUTE", 0, 1, 0.6, "%"], ropts, null, 30));
    $("#riffgo").addEventListener("click", () => { const t = genGuitar({ style: $("#rstyle").value }); sel = { track: t.id, clip: null }; changed(true); if (!transport.playing) togglePlay(); });
    $("#addguitar").addEventListener("click", () => { const t = newTrack("guitar"); sel = { track: t.id, clip: null }; changed(true); });
    $("#addduet").addEventListener("click", () => { const t = duetTrack($("#dsound").value); sel = { track: t.id, clip: null }; changed(true); document.querySelector('#tabs button[data-tab="duet"]').click(); });
    $("#drec").addEventListener("click", () => duetRecord());
    $("#lhum").addEventListener("click", () => duetRecord({ target: "vocal", bars: +$("#lhbars").value, along: $("#lhalong").checked, button: $("#lhum"), countEl: $("#lcount"), resultEl: $("#lhumres") }));
    $("#lsave").addEventListener("click", saveLyrics); $("#ldel").addEventListener("click", removeLyrics);
    $("#lsaved").addEventListener("change", (e) => openLyrics(e.target.value)); loadLyricList();
    buildPads(); $("#trec").addEventListener("click", tapRecord);
    $("#vex").innerHTML = Object.entries(EXERCISES).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join(""); voiceUI();
    $("#vex").addEventListener("change", voiceUI); $("#vrec").addEventListener("click", voiceRecord);
    $("#vplayref").addEventListener("click", () => { const ns = scaleNotes(); ns.forEach((n, i) => refTone(n, ctx.currentTime + 0.1 + i * 0.45, 0.4)); });
    $("#vprof").addEventListener("change", voiceRefresh); $("#vtrain").addEventListener("click", voiceTrain); $("#vconvert").addEventListener("click", voiceConvert);
    document.querySelector('#tabs button[data-tab="voice"]').addEventListener("click", () => { voiceUI(); voiceRefresh(); });
    $("#addinst").addEventListener("change", (e) => { const v = e.target.value; e.target.value = ""; if (v) addInstrument(v); });
    $("#dagain").addEventListener("click", () => duet.last && applyTake(duet.last));
    $("#dtarget").addEventListener("change", () => { $("#dnote").textContent = $("#dtarget").value === "drums" ? "beatbox" : "—"; });
    for (const sel_ of ["#smood", "#cmood"]) $(sel_).insertAdjacentHTML("beforeend", E.MOODS.map((m) => `<option>${m}</option>`).join(""));
    $("#cmood").value = "emotional";
    $("#skey").insertAdjacentHTML("beforeend", keys.map((k) => `<option>${k}</option>`).join(""));
    $("#mknobs").appendChild(Knob(["density", "DENSITY", 0.1, 1, 0.5, "%"], mopts, null, 30));
    $("#songgo").addEventListener("click", fullSong);
    $("#chordgo").addEventListener("click", () => { const t = genChords(); sel = { track: t.id, clip: null }; changed(true); if (!transport.playing) togglePlay(); });
    $("#melgo").addEventListener("click", () => { const t = genMelody(); sel = { track: t.id, clip: null }; changed(true); if (!transport.playing) togglePlay(); });
    $("#bassgo").addEventListener("click", () => { const t = genBass(); sel = { track: t.id, clip: null }; changed(true); if (!transport.playing) togglePlay(); });
    $("#patchgo").addEventListener("click", () => newPatch(false));
    $("#patchvar").addEventListener("click", () => newPatch(true));
    $("#arrgo").addEventListener("click", () => { if (arrangeSong()) { seek(0); if (!transport.playing) togglePlay(); } });
    $("#fxauto").addEventListener("click", addTransitions);
    $("#fxadd").addEventListener("click", addFxAtPlayhead);
    $("#mixgo").addEventListener("click", autoMix);
    $("#mixreset").addEventListener("click", flatMix);
    $("#cleanbass").addEventListener("click", () => say(cleanBass()));
    $("#sitback").addEventListener("click", async () => say(await runAction({ do: "sit_back" })));
    $("#mastergo").addEventListener("click", () => autoMaster());
    $("#masterrack").addEventListener("click", () => { sel = { track: "__master", clip: null }; renderHeads(); renderRack(); });
    $("#mastersel").addEventListener("click", () => { sel = { track: "__master", clip: null }; renderHeads(); renderRack(); });
    $("#addfx").addEventListener("click", () => { const t = newTrack("fx"); sel = { track: t.id, clip: null }; changed(true); });
    $("#lyrgo").addEventListener("click", writeLyrics);
    $("#chatsend").addEventListener("click", () => sendChat());
    $("#chatin").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendChat(); } });
    $("#mic").addEventListener("click", toggleMic);
    setupVoice();
    $("#scango").addEventListener("click", () => scanLevels().catch((e) => say("scan failed: " + e.message, true)));
    $("#fixgo").addEventListener("click", () => fixLevels().catch((e) => say("fix failed: " + e.message, true)));
    $("#cliplight").addEventListener("click", () => $("#cliplight").classList.remove("on"));
    $("#earguard").addEventListener("click", () => { guard.on = !guard.on; $("#earguard").classList.toggle("on", guard.on); if (!guard.on) releaseGuard(); });
    $("#singgo").addEventListener("click", () => sing());
    $("#lbmgo").addEventListener("click", beatMatchSelected);
    document.querySelector('#tabs button[data-tab="hits"]').addEventListener("click", () => { hitsInit(); genresInit(); });
    $("#gstudy").addEventListener("click", () => { const g = $("#gname").value.trim(); if (g) { studyGenre(g); $("#gname").value = ""; } });
    document.querySelector('#tabs button[data-tab="sounds"]').addEventListener("click", () => { soundsInit(); loopSongInit(); });
    $("#lggo").addEventListener("click", () => loopSongGenerate(false)); $("#lgagain").addEventListener("click", () => loopSongGenerate(true));
    $("#sq").addEventListener("input", () => { clearTimeout(soundTimer); soundTimer = setTimeout(soundSearch, 250); });
    for (const id of ["#stype", "#scat", "#snear"]) $(id).addEventListener("change", soundSearch);
    $("#spkgGo").addEventListener("click", async () => {
      const path = await folderFrom("#spkg", "Choose the folder with the Logic .pkg packs", "#snote"); if (!path) return;
      $("#snote").textContent = `checking ${path}…`;
      const r = await fetch("/sounds/unpack", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) });
      const d = await r.json().catch(() => ({ error: "the server is running old code — restart it (double-click Pulsar Studio)" }));
      if (!r.ok) { $("#snote").textContent = "⚠ " + d.error; return; }
      $("#snote").textContent = (d.pkgs ? `importing ${d.pkgs} new packs (${d.size_gb} GB) into ${d.dest} — progress below` : "no new packs to unpack") +
        (d.already ? ` · ${d.already} already imported` : "") + (d.loose_audio ? ` · ${d.loose_audio} loose audio files will be indexed in place` : "") +
        (Object.keys(d.unsupported || {}).length ? ` · can't read ${Object.entries(d.unsupported).map(([k, n]) => `${n} ${k}`).join(", ")}` : ""); soundsInit(); });
    $("#srexGo").addEventListener("click", async () => {
      const path = await folderFrom("#spkg", "Choose the folder with your REX loops", "#snote"); if (!path) return;
      const r = await fetch("/sounds/rex", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) });
      const d = await r.json().catch(() => ({ error: "the server is running old code — restart it (double-click Pulsar Studio)" }));
      $("#snote").textContent = r.ok ? `converting ${d.files} REX loops into ${d.dest} — progress below` : "⚠ " + d.error; soundsInit(); });
    $("#sscan").addEventListener("click", async () => { await fetch("/sounds/scan", { method: "POST" }); soundsInit(); });
    $("#sfolderAdd").addEventListener("click", async () => {
      const path = await folderFrom("#sfolder", "Choose a sample-pack folder", "#snote"); if (!path) return;
      $("#snote").textContent = `adding ${path}…`;
      const r = await fetch("/sounds/roots", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) });
      const d = await r.json().catch(() => ({ error: "the server is running old code — restart it (double-click Pulsar Studio)" }));
      if (!r.ok) { $("#snote").textContent = "⚠ " + d.error; return; }
      $("#sfolder").value = ""; $("#snote").textContent = `added ${d.added} — scanning…`; soundsInit(); });
    $("#hgo").addEventListener("click", () => { const v = $("#hsrc").value; if (v) analyzeOne({ src: v, title: $("#hsrc").selectedOptions[0].textContent }); });
    $("#hfile").addEventListener("change", analyzeFiles); $("#hfolderGo").addEventListener("click", analyzeFolder); $("#hdnaReload").addEventListener("click", hitsDNA);
    $("#hdnaGo").addEventListener("click", () => { const f = dnaFormula(); if (f) buildFormula(f); else say("analyse some songs first", true); });
    $("#hpatGo").addEventListener("click", () => { const p = formulaLib.patterns.find((x) => x.id === $("#hpat").value), st = formulaLib.structures[$("#hstruct").value];
      const k = E.parseKey(P.key), key = p.mode === (k.minor ? "minor" : "major") ? P.key : `${E.NOTE_NAMES[p.mode === "minor" ? (k.root + 9) % 12 : (k.root + 3) % 12]} ${p.mode}`;
      buildFormula({ bpm: P.bpm, key, deg: p.deg, form: st.form, name: p.id }); }); $("#bvgo").addEventListener("click", singBacking);
    $("#vocalclean").addEventListener("click", () => cleanSelectedVocal().catch((e) => say("vocal clean-up failed: " + e.message, true)));

    $("#play").addEventListener("click", togglePlay);
    $("#rewind").addEventListener("click", () => seek(P.loop.on ? P.loop.start : 0));
    $("#loopbtn").addEventListener("click", () => { P.loop.on = !P.loop.on; $("#loopbtn").classList.toggle("on", P.loop.on); renderRuler(); renderLanes(); autosave(); });
    $("#bpm").addEventListener("change", (e) => { P.bpm = E.clamp(+e.target.value || 120, 40, 240); e.target.value = P.bpm; for (const t of P.tracks) if (t.kind === "audio") for (const c of t.clips) if (buffers[c.src]) c.length = Math.min(c.length, beatsOfSeconds(buffers[c.src].duration) - (c.offset || 0)); changed(true); });
    $("#key").addEventListener("change", (e) => { transposeTo(e.target.value); changed(true); });
    $("#snap").addEventListener("change", () => {});
    $("#zoom").addEventListener("input", (e) => { pxPerBeat = +e.target.value; renderLanes(); renderRuler(); });
    $("#addaudio").addEventListener("click", () => { const t = newTrack("audio"); sel = { track: t.id, clip: null }; changed(true); });
    $("#adddrums").addEventListener("click", () => { const t = newTrack("drums"); sel = { track: t.id, clip: null }; changed(true); });
    $("#addsynth").addEventListener("click", () => { const t = newTrack("synth"); sel = { track: t.id, clip: null }; changed(true); });
    $("#save").addEventListener("click", saveProject);
    $("#load").addEventListener("change", (e) => { if (e.target.value) openProject(e.target.value); e.target.value = ""; });
    $("#export").addEventListener("click", bounce);
    $("#bouncego").addEventListener("click", bounce);
    window.addEventListener("resize", () => { renderLanes(); renderRuler(); });
    document.addEventListener("keydown", (e) => {
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
      const t = trackOf(sel.track), c = clipOf(t, sel.clip);
      if (e.code === "Space") { e.preventDefault(); togglePlay(); }
      else if (e.key === "Home" || e.key === "Enter") seek(P.loop.on ? P.loop.start : 0);
      else if (e.key.toLowerCase() === "l" && !e.metaKey && !e.ctrlKey) $("#loopbtn").click();
      else if ((e.key === "Delete" || e.key === "Backspace") && c) { t.clips = t.clips.filter((x) => x !== c); sel.clip = null; changed(true); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d" && c) { e.preventDefault(); const n = JSON.parse(JSON.stringify(c)); n.id = uid(); n.start = c.start + c.length; t.clips.push(n); sel.clip = n.id; changed(true); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); saveProject(); }
    });

    let restored = false;
    try { const s = localStorage.getItem("pulsar-studio-autosave"); if (s) { setProject(JSON.parse(s)); restored = true; } } catch (e) {}
    if (!restored) { $("#key").value = P.key; render(); }
    transport.sync(P, buffers);
    loadLibrary().then(() => { if (trackOf(sel.track) && trackOf(sel.track).kind === "synth") renderRack(); });
    listProjects(); checkAce();
    requestAnimationFrame(frame);
  }
  init();
  window.PulsarStudio = { get project() { return P; }, transport, buffers, setProject };
})();
