/* Pulsar Lab · Hum → Sound
 * Record (or load) a hummed sample, follow its exact pitch and loudness, and re-perform it
 * with a tone of your choosing: continuous tones keep every slide and vibrato; struck/plucked
 * instruments and Lab patches play it as notes. Renders offline to a WAV you can keep. */
(() => {
  "use strict";
  const H = window.PulsarHum, PI = window.PulsarInstruments, E = window.PulsarEngine;
  const $ = (s) => document.querySelector(s);
  const NOTE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const SR = 44100;
  let lastDetect = null;
  let ctx = null, raw = null, out = null, rec = null, previewSrc = null, contourCache = null;
  const ac = () => ctx || (ctx = new (window.AudioContext || window.webkitAudioContext)());

  // ---------- tones ----------
  // continuous: follow the pitch curve exactly. center = natural register (MIDI) for "auto" octave.
  const CONT = {
    lead: { name: "Analog lead (saw + square)", center: 67 }, supersaw: { name: "Supersaw", center: 67 }, acid: { name: "Acid 303 line", center: 52 },
    sub: { name: "Sub bass", center: 38 }, reese: { name: "Reese bass (detuned saws)", center: 40 }, theremin: { name: "Theremin / whistle", center: 74 },
    strings: { name: "String section", center: 62 }, cello: { name: "Cello", center: 50 }, brass: { name: "Brass", center: 60 }, flute: { name: "Flute", center: 74 },
    clarinet: { name: "Clarinet", center: 64 }, choir: { name: "Choir aah", center: 60 }, diva: { name: "Diva voice", center: 70 }, malevox: { name: "Male ooh", center: 50 },
    organ: { name: "Drawbar organ", center: 62 }, guitar: { name: "Distorted guitar", center: 52 }, bell: { name: "Glass pad (FM)", center: 72 },
  };
  const NOTE_TONES = ["piano", "epiano", "marimba", "vibes", "bells", "glock", "kalimba", "steelpan", "harp", "pizz", "upright"];
  let patches = []; // Lab patches from the library

  function toneOptions() {
    const sel = $("#hstone");
    sel.innerHTML = `<optgroup label="your own voice"><option value="v:me">My voice (as sung, cleaned up${+$("#hscorr").value ? ", tuned" : ""})</option></optgroup>` +
      `<optgroup label="follows every slide & vibrato">` + Object.entries(CONT).map(([k, v]) => `<option value="c:${k}">${v.name}</option>`).join("") + `</optgroup>` +
      `<optgroup label="guitar riff (chugs, ringing notes, accents)">` + ["clean", "crunch", "highgain", "fuzz", "acoustic"].map((k) => `<option value="g:${k}">Guitar · ${{ clean: "clean", crunch: "crunch", highgain: "high-gain metal", fuzz: "fuzz", acoustic: "acoustic" }[k]}</option>`).join("") + `</optgroup>` +
      `<optgroup label="bass guitar">` + [["finger", "fingered"], ["pick", "picked"], ["drive", "overdriven"]].map(([k, n]) => `<option value="b:${k}">Bass guitar · ${n}</option>`).join("") + `</optgroup>` +
      `<optgroup label="plays it as notes">` + NOTE_TONES.filter((k) => PI && PI.LIST[k]).map((k) => `<option value="n:${k}">${PI.LIST[k].label}</option>`).join("") + `</optgroup>` +
      (patches.length ? `<optgroup label="your Lab patches (as notes)">` + patches.map((p) => `<option value="p:${p.id}">${(p.caption || p.id).slice(0, 40).replace(/</g, "&lt;")}${p.focus ? " · " + p.focus : ""}</option>`).join("") + `</optgroup>` : "");
  }
  async function loadPatches() {
    try { patches = ((await (await fetch("/library")).json()).jobs || []).filter((j) => j.patch); } catch (e) { patches = []; }
    toneOptions();
  }

  // ---------- analysis: a continuous pitch + loudness curve ----------
  function contour(x, sr) {
    // decimate to 16 kHz for YIN, 5 ms hop, 32 ms window
    const f = Math.max(1, Math.floor(sr / 16000)), y = new Float32Array(Math.floor(x.length / f));
    for (let i = 0; i < y.length; i++) { let s = 0; for (let k = 0; k < f; k++) s += x[i * f + k]; y[i] = s / f; }
    const ds = sr / f, W = Math.round(ds * 0.032), hop = Math.round(ds * 0.005), frames = [];
    let peak = 1e-9;
    for (let off = 0; off + 2 * W < y.length; off += hop) {
      let e = 0; for (let i = 0; i < W; i++) e += y[off + i] * y[off + i];
      const rms = Math.sqrt(e / W); peak = Math.max(peak, rms);
      frames.push({ t: (off + W / 2) / ds, rms, midi: null });
    }
    const gate = peak * Math.pow(10, (+$("#hsgate").value || -40) / 20);
    frames.forEach((fr, i) => {
      if (fr.rms < gate) return;
      const p = H.yin(y, i * hop, W, ds, 60, 1200);
      if (p.ap < 0.3 && p.f0 > 60 && p.f0 < 1200) fr.midi = 69 + 12 * Math.log2(p.f0 / 440);
    });
    // octave-jump repair, 5-frame median, fill short gaps (< 70 ms) so legato stays legato
    for (let i = 1; i < frames.length; i++) { const a = frames[i - 1].midi, b = frames[i].midi; if (a != null && b != null) { if (b - a > 9) frames[i].midi -= 12; else if (a - b > 9) frames[i].midi += 12; } }
    const med = frames.map((fr, i) => { if (fr.midi == null) return null; const w = []; for (let k = -2; k <= 2; k++) { const g = frames[i + k]; if (g && g.midi != null) w.push(g.midi); } w.sort((p, q) => p - q); return w[w.length >> 1]; });
    for (let i = 0; i < med.length; i++) if (med[i] == null) {
      let j = i; while (j < med.length && med[j] == null) j++;
      if (i > 0 && j < med.length && (j - i) * 0.005 < 0.07) for (let k = i; k < j; k++) med[k] = med[i - 1] + (med[j] - med[i - 1]) * ((k - i + 1) / (j - i + 1));
      i = j;
    }
    frames.forEach((fr, i) => (fr.midi = med[i]));
    return { frames, peak, hop: 0.005, gate };
  }

  function shapePitch(frames, toneCenter, isNotes = false) {
    const corr = +$("#hscorr").value, vib = $("#hsvib").checked, key = $("#hskey").value, oct = $("#hsoct").value;
    const voiced = frames.filter((f) => f.midi != null).map((f) => f.midi).sort((a, b) => a - b);
    if (!voiced.length) return null;
    const median = voiced[voiced.length >> 1];
    const shift = oct === "auto" ? 12 * Math.round((toneCenter - median) / 12) : 12 * +oct;
    const scale = key === "chromatic" ? null : E.scaleOf(key);
    const snap = (m) => { const r = Math.round(m); if (!scale) return r; let best = r, bd = 9; for (let c = r - 2; c <= r + 2; c++) { if (scale.steps.includes(((c - scale.root) % 12 + 12) % 12) && Math.abs(c - m) < bd) { bd = Math.abs(c - m); best = c; } } return best; };
    // a slow version of the line (~150 ms) carries the notes; the difference is vibrato and slides
    const m = frames.map((f) => f.midi), slow = isNotes ? m.slice() : m.map((v, i) => { if (v == null) return null; let s = 0, n = 0; for (let k = -15; k <= 15; k++) { const w = m[i + k]; if (w != null) { s += w; n++; } } return s / n; });
    return m.map((v, i) => v == null ? null : slow[i] + corr * (snap(slow[i]) - slow[i]) + (v - slow[i]) * (vib ? 1 : 0.15) + shift);
  }

  // ---------- humming or singing? ----------
  // Humming ("mmm") is closed-mouth: almost all energy in the low harmonics, one steady vowel colour, no consonants.
  // Singing words opens the mouth: brighter vowels whose colour keeps changing, and consonant bursts between them.
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
    for (let len = 2; len <= n; len <<= 1) { const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) { const a = i + k, b = a + len / 2, tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti; const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr; } } }
  }
  function detectSinging(buf, c) {
    const x = buf.getChannelData(0), sr = buf.sampleRate, N = 1024, hop = 512, bin = sr / N;
    const band = (P, lo, hi) => { let e = 0; for (let k = Math.ceil(lo / bin); k < Math.min(N / 2, hi / bin); k++) e += P[k]; return e; };
    const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    let bright = [], colour = [], consonant = 0, prevCons = false, frames = 0, peak = 0;
    const stats = [];
    for (let off = 0; off + N < x.length; off += hop) {
      const re = new Float32Array(N), im = new Float32Array(N); let e = 0;
      for (let i = 0; i < N; i++) { re[i] = x[off + i] * win[i]; e += x[off + i] * x[off + i]; }
      fft(re, im); const P = new Float32Array(N / 2); for (let k = 0; k < N / 2; k++) P[k] = re[k] * re[k] + im[k] * im[k];
      const t = (off + N / 2) / sr, fi = Math.min(c.frames.length - 1, Math.round(t / c.hop)), voiced = c.frames[fi] && c.frames[fi].midi != null;
      stats.push({ e: Math.sqrt(e / N), P, voiced }); peak = Math.max(peak, Math.sqrt(e / N));
    }
    for (const f of stats) {
      if (f.e < peak * 0.05) { prevCons = false; continue; }
      frames++;
      const tot = band(f.P, 80, 8000) + 1e-12;
      if (f.voiced) { bright.push(band(f.P, 1500, 8000) / tot); colour.push(10 * Math.log10((band(f.P, 300, 900) + 1e-12) / (band(f.P, 900, 2500) + 1e-12))); }
      const cons = !f.voiced && band(f.P, 3000, 10000) / (band(f.P, 80, 10000) + 1e-12) > 0.35;
      if (cons && !prevCons) consonant++; prevCons = cons;
    }
    const med = (a) => { const s2 = a.slice().sort((p, q) => p - q); return s2.length ? s2[s2.length >> 1] : 0; };
    const sd = (a) => { if (a.length < 3) return 0; const m = a.reduce((p, q) => p + q, 0) / a.length; return Math.sqrt(a.reduce((p, q) => p + (q - m) ** 2, 0) / a.length); };
    const secs = (frames * hop) / sr || 1;
    const b = med(bright), cv = sd(colour), cr = consonant / secs;
    // humming can swell and breathe ("HHHhmm"), so vowel colour only counts beyond ~6 dB of change
    const score = Math.min(1, b / 0.03) * 0.35 + Math.min(1, Math.max(0, cv - 6) / 6) * 0.3 + Math.min(1, cr / 1.0) * 0.35;
    return { singing: score >= 0.5, score: Math.round(score * 100) / 100, brightness: Math.round(b * 1000) / 1000, vowelChange: Math.round(cv * 10) / 10, consonantsPerSec: Math.round(cr * 10) / 10 };
  }

  // ---------- harmonies ----------
  const HARMS = {
    none: [], third_up: [{ deg: 2 }], third_down: [{ deg: -2 }], fifth: [{ deg: 4 }], triad: [{ deg: 2 }, { deg: 4 }],
    sixth: [{ deg: 5 }], octave_up: [{ semi: 12 }], octave_down: [{ semi: -12 }], power: [{ semi: 7 }, { semi: 12 }], stack: [{ deg: 2 }, { deg: 4 }, { semi: -12 }],
  };
  let keyCache = null;
  function harmKey() {
    const k = $("#hskey").value; if (k !== "chromatic") return k;
    if (!keyCache) keyCache = H.guessKey(H.pitchTrack(raw.getChannelData(0), raw.sampleRate)) || "A minor";
    return keyCache;
  }
  function snapIn(m, sc) { const r = Math.round(m); let best = r, bd = 9; for (let k = r - 2; k <= r + 2; k++) if (sc.steps.includes(((k - sc.root) % 12 + 12) % 12) && Math.abs(k - m) < bd) { bd = Math.abs(k - m); best = k; } return best; }
  /** The note k scale steps above (or below) an in-key note: a third, fifth... that stays in the key. */
  function degShift(note, k, sc) {
    const pcs = sc.steps.map((x) => (x + sc.root) % 12), pc = ((note % 12) + 12) % 12;
    let i = pcs.indexOf(pc); if (i < 0) return note + (k >= 0 ? 4 : -3);
    let m = note; const dir = Math.sign(k);
    for (let s2 = 0; s2 < Math.abs(k); s2++) { const ni = (i + dir + 7) % 7; m += dir > 0 ? ((pcs[ni] - pcs[i] + 12) % 12) : -((pcs[i] - pcs[ni] + 12) % 12); i = ni; }
    return m;
  }
  /** Interval (semitones) a harmony voice sits from a given note. */
  function harmInterval(note, v, sc) { return v.semi != null ? v.semi : degShift(snapIn(note, sc), v.deg, sc) - snapIn(note, sc); }
  function harmonyList() { return HARMS[$("#hsharm").value] || []; }
  function harmName() { return $("#hsharm").value === "none" ? "" : ` + ${$("#hsharm").selectedOptions[0].textContent} in ${harmKey()}`; }
  /** Continuous pitch curves for each harmony voice: the interval is decided per (slow) note, the wobble rides along. */
  function harmonyCurves(base) {
    const sc = E.scaleOf(harmKey());
    const slow = base.map((v, i) => { if (v == null) return null; let s2 = 0, n = 0; for (let k = -15; k <= 15; k++) { const w = base[i + k]; if (w != null) { s2 += w; n++; } } return s2 / n; });
    return harmonyList().map((v) => base.map((p, i) => (p == null ? null : p + harmInterval(slow[i], v, sc))));
  }
  const HPAN = [-0.45, 0.45, 0];

  // ---------- my own voice: keep the take, clean it, optionally tune it ----------
  async function renderMyVoice() {
    let src = raw;
    const corr = +$("#hscorr").value, key = $("#hskey").value;
    let tuned = "";
    if (corr > 0) { // note-by-note correction on the server: each sung note moves toward the nearest note in the key
      const notes = H.pitchTrack(raw.getChannelData(0), raw.sampleRate), scale = key === "chromatic" ? null : E.scaleOf(key);
      const snap = (m) => { const r = Math.round(m); if (!scale) return r; let best = r, bd = 9; for (let k = r - 2; k <= r + 2; k++) if (scale.steps.includes(((k - scale.root) % 12 + 12) % 12) && Math.abs(k - m) < bd) { bd = Math.abs(k - m); best = k; } return best; };
      const segs = notes.map((n) => [n.t, n.t + n.dur, (snap(n.midi) - n.midi) * 100 * corr]);
      const fd = new FormData(); fd.append("file", E.wavBlob(raw, { bits: 24 }), "take.wav"); fd.append("segments", JSON.stringify(segs));
      const r = await fetch("/voice-tune", { method: "POST", body: fd });
      if (r.ok) { src = await ac().decodeAudioData(await r.arrayBuffer()); tuned = `, ${segs.filter((s2) => Math.abs(s2[2]) >= 3).length} of ${segs.length} notes tuned`; }
      else tuned = " (tuning unavailable: " + ((await r.json().catch(() => ({}))).error || "restart the server") + ")";
    }
    // harmony voices: copies of the take shifted note by note (on the server), panned and tucked under
    const harmBufs = [];
    const harms = harmonyList();
    if (harms.length) {
      const notes = H.pitchTrack(raw.getChannelData(0), raw.sampleRate), sc = E.scaleOf(harmKey());
      for (const v of harms) {
        const segs = notes.map((n) => { const base = snapIn(n.midi, sc); return [n.t, n.t + n.dur, ((base - n.midi) * corr + harmInterval(base, v, sc)) * 100]; });
        const fd = new FormData(); fd.append("file", E.wavBlob(raw, { bits: 24 }), "take.wav"); fd.append("segments", JSON.stringify(segs));
        const r = await fetch("/voice-tune", { method: "POST", body: fd });
        if (r.ok) harmBufs.push(await ac().decodeAudioData(await r.arrayBuffer()));
      }
      tuned += harmBufs.length ? `${harmName()} (${harmBufs.length} harmony voice${harmBufs.length > 1 ? "s" : ""})` : " (harmonies unavailable: restart the server)";
    }
    const dur = src.duration + 2, oc = new OfflineAudioContext(2, Math.ceil(dur * SR), SR);
    const s = oc.createBufferSource(); s.buffer = src;
    const hp = oc.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 90; hp.Q.value = 0.7;
    const mud = oc.createBiquadFilter(); mud.type = "peaking"; mud.frequency.value = 320; mud.Q.value = 1; mud.gain.value = -3;
    const pres = oc.createBiquadFilter(); pres.type = "peaking"; pres.frequency.value = 3500; pres.Q.value = 0.8; pres.gain.value = 2.5;
    const ess = oc.createBiquadFilter(); ess.type = "highshelf"; ess.frequency.value = 7500; ess.gain.value = -3;
    const comp = oc.createDynamicsCompressor(); comp.threshold.value = -20; comp.ratio.value = 3.5; comp.attack.value = 0.006; comp.release.value = 0.12; comp.knee.value = 6;
    const dry = oc.createGain(), wet = oc.createGain(), conv = oc.createConvolver();
    const irLen = Math.floor(SR * 1.6), ir = oc.createBuffer(2, irLen, SR);
    for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < irLen; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / irLen, 3) * (i < SR * 0.012 ? 0 : 1); }
    conv.buffer = ir; dry.gain.value = 1; wet.gain.value = 0.12 * (+$("#hsexpr").value + 0.3);
    s.connect(hp).connect(mud).connect(pres).connect(ess).connect(comp); comp.connect(dry).connect(oc.destination); comp.connect(conv).connect(wet).connect(oc.destination);
    s.start(0.02);
    harmBufs.forEach((b, k) => { const hs = oc.createBufferSource(), g = oc.createGain(), pan = oc.createStereoPanner(); hs.buffer = b; g.gain.value = 0.5; pan.pan.value = HPAN[k % 3];
      hs.connect(g).connect(pan).connect(hp); hs.start(0.02); });
    out = await oc.startRendering();
    return `your voice, cleaned (rumble and mud out, presence up, de-essed, compressed, a little plate)${tuned}`;
  }

  // ---------- rendering ----------
  async function render() {
    if (!raw) { status("record or load a hum first", true); return; }
    const tone = $("#hstone").value, [kind, id] = tone.split(":");
    if (kind === "v") {
      const msg = await renderMyVoice();
      let pk0 = 0; for (let ch = 0; ch < 2; ch++) for (const v of out.getChannelData(ch)) pk0 = Math.max(pk0, Math.abs(v));
      if (pk0 > 0) for (let ch = 0; ch < 2; ch++) { const d = out.getChannelData(ch); for (let i = 0; i < d.length; i++) d[i] *= 0.89 / pk0; }
      $("#hsresult").hidden = false; drawWave($("#hsout"), out, "#f687b3"); status(msg); play(out); return;
    }
    const c = contourCache || (contourCache = contour(raw.getChannelData(0), raw.sampleRate));
    const dur = raw.duration + 2, oc = new OfflineAudioContext(2, Math.ceil(dur * SR), SR);
    const master = oc.createGain(); master.gain.value = 0.9;
    const comp = oc.createDynamicsCompressor(); comp.threshold.value = -12; comp.ratio.value = 3; comp.attack.value = 0.005; comp.release.value = 0.15;
    master.connect(comp).connect(oc.destination);
    let used;
    if (kind === "c") used = renderContinuous(oc, master, c, id);
    else used = await renderNotes(oc, master, c, kind, id);
    if (!used) { status("no clear pitch in the hum — hum steadily, a bit louder, or lower the gate", true); return; }
    out = await oc.startRendering();
    // normalise to −1 dBFS peak
    let pk = 0; for (let ch = 0; ch < 2; ch++) for (const v of out.getChannelData(ch)) pk = Math.max(pk, Math.abs(v));
    if (pk > 0) for (let ch = 0; ch < 2; ch++) { const d = out.getChannelData(ch); for (let i = 0; i < d.length; i++) d[i] *= 0.89 / pk; }
    trimTail(out);
    $("#hsresult").hidden = false; // visible first: a hidden canvas has no width to draw into
    drawWave($("#hsout"), out, "#41e0a3");
    status(`${$("#hstone").selectedOptions[0].textContent}: ${used}`);
    play(out);
  }

  function renderContinuous(oc, dest, c, id) {
    const base = shapePitch(c.frames, CONT[id].center); if (!base) return null;
    buildVoice(oc, dest, c, id, base);
    harmonyCurves(base).forEach((curve, k) => {
      const g = oc.createGain(), pan = oc.createStereoPanner(); g.gain.value = 0.55; pan.pan.value = HPAN[k % 3]; g.connect(pan).connect(dest);
      buildVoice(oc, g, c, id, curve);
    });
    const v = base.filter((p) => p != null), nm = (m) => NOTE[((Math.round(m) % 12) + 12) % 12] + (Math.floor(Math.round(m) / 12) - 1);
    return `${(v.length * c.hop).toFixed(1)} s of pitch followed, ${nm(Math.min(...v))}–${nm(Math.max(...v))}${harmName()}`;
  }
  function buildVoice(oc, dest, c, id, pitch) {
    const n = c.frames.length, hop = c.hop, T = n * hop;
    // frequency curve (unvoiced frames hold the last pitch so releases don't swoop) + loudness curve
    // Loudness follows the WHOLE hum, voiced or not: a breathy "HHH" before the "mmm" is an accent, so it
    // drives the attack. An unvoiced frame takes the pitch that's about to come (within 300 ms), else the last one.
    const freq = new Float32Array(n), amp = new Float32Array(n), gate = c.gate || 0;
    let last = pitch.find((v) => v != null);
    const nextVoiced = new Array(n).fill(null); for (let i = n - 1, nv = null, at = 0; i >= 0; i--) { if (pitch[i] != null) { nv = pitch[i]; at = i; } nextVoiced[i] = nv != null && at - i <= 60 ? nv : null; }
    for (let i = 0; i < n; i++) {
      const p = pitch[i] ?? nextVoiced[i]; if (p != null) last = p;
      freq[i] = 440 * Math.pow(2, (last - 69) / 12);
      const r = c.frames[i].rms, voiced = pitch[i] != null;
      amp[i] = r <= gate ? 0 : Math.pow(Math.min(1, r / c.peak), 0.75) * (voiced ? 1 : nextVoiced[i] != null ? 1.1 : 0);
    }
    // smooth the loudness so it doesn't click (~15 ms attack, ~60 ms release)
    for (let i = 1; i < n; i++) amp[i] = amp[i] > amp[i - 1] ? amp[i - 1] + (amp[i] - amp[i - 1]) * 0.35 : amp[i - 1] + (amp[i] - amp[i - 1]) * 0.08;
    const t0 = 0.02;
    const vca = oc.createGain(); vca.gain.setValueAtTime(0, 0); vca.gain.setValueCurveAtTime(amp, t0, T);
    // expression: pushing harder ("HHHHHHhmm") opens the tone up, soft "mmm" stays darker
    const expr = oc.createBiquadFilter(); expr.type = "lowpass"; expr.Q.value = 0.6;
    const exc = new Float32Array(n); const amt = +$("#hsexpr").value;
    for (let i = 0; i < n; i++) exc[i] = Math.min(18000, 1200 + 16000 * Math.pow(amp[i], 1.5) * amt + 16000 * (1 - amt));
    expr.frequency.setValueAtTime(18000, 0); expr.frequency.setValueCurveAtTime(exc, t0, T);
    vca.connect(expr).connect(dest);
    const oscs = [];
    const osc = (type, detune = 0, mult = 1, gain = 1, to) => {
      const o = oc.createOscillator(); if (typeof type === "string") o.type = type; else o.setPeriodicWave(type);
      o.frequency.setValueCurveAtTime(mult === 1 ? freq : freq.map((f) => f * mult), t0, T); o.detune.value = detune;
      const g = oc.createGain(); g.gain.value = gain; o.connect(g).connect(to); o.start(0); o.stop(T + 0.5); oscs.push(o); return o;
    };
    const lp = (fc, q = 0.7, to = vca) => { const f = oc.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = fc; f.Q.value = q; f.connect(to); return f; };
    const formants = (fm, to = vca) => { const s = oc.createGain(); for (const [fr, a, q] of fm) { const b = oc.createBiquadFilter(); b.type = "bandpass"; b.frequency.value = fr; b.Q.value = q; const g = oc.createGain(); g.gain.value = a * 2.5; s.connect(b).connect(g).connect(to); } return s; };
    const trackFilter = (mult, depth, q) => { // a filter that follows the pitch and opens with loudness
      const f = oc.createBiquadFilter(); f.type = "lowpass"; f.Q.value = q;
      const curve = new Float32Array(n); for (let i = 0; i < n; i++) curve[i] = Math.min(16000, freq[i] * mult * (1 + depth * amp[i]));
      f.frequency.setValueCurveAtTime(curve, t0, T); f.connect(vca); return f;
    };
    const noise = (fc, q, gain, to = vca) => { const b = oc.createBuffer(1, SR * 2, SR), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      const s = oc.createBufferSource(); s.buffer = b; s.loop = true; const f = oc.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = fc; f.Q.value = q; const g = oc.createGain(); g.gain.value = gain; s.connect(f).connect(g).connect(to); s.start(0); s.stop(T + 0.5); };
    const shaper = (k, to) => { const w = oc.createWaveShaper(), cv = new Float32Array(2048); for (let i = 0; i < 2048; i++) { const x = i / 1023.5 - 1; cv[i] = Math.tanh(k * x) / Math.tanh(k); } w.curve = cv; w.oversample = "4x"; w.connect(to); return w; };
    switch (id) {
      case "lead": { const f = trackFilter(6, 2, 2); osc("sawtooth", -6, 1, 0.5, f); osc("square", 6, 1, 0.35, f); break; }
      case "supersaw": { const f = lp(9000); for (const d of [-25, -15, -6, 0, 6, 15, 25]) osc("sawtooth", d, 1, 0.22, f); break; }
      case "acid": { const f = trackFilter(2.5, 8, 14); osc("sawtooth", 0, 1, 0.6, shaper(2, f)); break; }
      case "sub": { const s = shaper(1.5, lp(400)); osc("sine", 0, 1, 0.9, s); osc("sine", 0, 2, 0.12, s); break; }
      case "reese": { const f = lp(700, 1.2); osc("sawtooth", -18, 1, 0.45, f); osc("sawtooth", 18, 1, 0.45, f); osc("sine", 0, 0.5, 0.4, f); break; }
      case "theremin": { osc("sine", 0, 1, 0.8, vca); osc("sine", 0, 2, 0.05, vca); break; }
      case "strings": { const f = lp(5000, 0.5); for (const d of [-10, -3, 4, 11]) osc("sawtooth", d, 1, 0.25, f); break; }
      case "cello": { const f = formants([[300, 1, 3], [1100, 0.5, 4], [2500, 0.2, 6]]); osc("sawtooth", 0, 1, 0.7, f); osc("sawtooth", 7, 1, 0.3, f); break; }
      case "brass": { const f = trackFilter(3, 5, 1.2); osc("sawtooth", -5, 1, 0.5, f); osc("sawtooth", 5, 1, 0.5, f); break; }
      case "flute": { osc("sine", 0, 1, 0.7, vca); osc("triangle", 0, 2, 0.15, vca); noise(1800, 2, 0.04); break; }
      case "clarinet": { const f = trackFilter(4, 1.5, 0.8); osc("square", 0, 1, 0.6, f); break; }
      case "choir": { const f = formants([[730, 1, 8], [1090, 0.5, 10], [2440, 0.25, 12]]); for (const d of [-9, 0, 8]) osc("sawtooth", d, 1, 0.35, f); noise(3000, 1, 0.01); break; }
      case "diva": { const f = formants([[900, 1, 9], [1350, 0.5, 11], [2900, 0.35, 14], [3600, 0.15, 16]]); osc("sawtooth", -4, 1, 0.5, f); osc("sawtooth", 4, 1, 0.5, f); noise(3000, 1.2, 0.012); break; }
      case "malevox": { const f = formants([[320, 1, 7], [800, 0.45, 9], [2300, 0.12, 12]]); for (const d of [-6, 0, 6]) osc("sawtooth", d, 1, 0.35, f); break; }
      case "organ": { const real = new Float32Array(17), imag = new Float32Array(17); [[1, 0.8], [2, 1], [3, 0.8], [4, 0.6], [6, 0.4], [8, 0.4]].forEach(([h, a]) => (imag[h] = a));
        const w = oc.createPeriodicWave(real, imag); const trem = oc.createGain(); trem.connect(vca); const lfo = oc.createOscillator(), lg = oc.createGain(); lfo.frequency.value = 6.4; lg.gain.value = 0.1; lfo.connect(lg).connect(trem.gain); lfo.start(0); lfo.stop(T + 0.5);
        osc(w, 0, 0.5, 0.5, trem); break; }
      case "guitar": { const cab = lp(4200, 0.8), hp = oc.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 90; hp.connect(cab); const sh = shaper(12, hp); osc("sawtooth", -4, 1, 0.5, sh); osc("sawtooth", 4, 1, 0.5, sh); osc("sawtooth", 0, 0.5, 0.3, sh); break; }
      case "bell": { // two-operator FM pad following the pitch
        const car = oc.createOscillator(), mod = oc.createOscillator(), mg = oc.createGain();
        car.frequency.setValueCurveAtTime(freq, t0, T); mod.frequency.setValueCurveAtTime(freq.map((f) => f * 3.5), t0, T);
        const idx = new Float32Array(n); for (let i = 0; i < n; i++) idx[i] = freq[i] * (0.4 + 1.2 * amp[i]);
        mg.gain.setValueCurveAtTime(idx, t0, T); mod.connect(mg).connect(car.frequency); const g = oc.createGain(); g.gain.value = 0.6; car.connect(g).connect(vca);
        car.start(0); mod.start(0); car.stop(T + 0.5); mod.stop(T + 0.5); break; }
    }
  }

  // guitar / bass rigs (same amp + cab model as the Studio's guitar tracks)
  const BASS_RIGS = {
    finger: { amp: "clean", gain: 0.05, tight: 30, mids: -0.2, presence: 0, tone: 1800, level: 1.5, lowCut: 32, scoopHz: 500 },
    pick: { amp: "crunch", gain: 0.12, tight: 35, mids: 0.1, presence: 4, presHz: 2500, tone: 3800, level: 1.3, lowCut: 32 },
    drive: { amp: "highgain", gain: 0.45, tight: 45, mids: 0.3, presence: 3, tone: 2800, level: 1.0, lowCut: 35 },
  };
  function riffFeel(n, i, notes) {
    // how a riff hums: short "dun"s are chugs (palm-muted), long held notes ring, loud ones are accents
    const gap = i + 1 < notes.length ? notes[i + 1].t - (n.t + n.dur) : 1;
    return { mute: n.dur < 0.2 && gap < 0.25, ring: n.dur > 0.65, accent: n.vel > 0.82 };
  }
  async function renderRiff(oc, dest, kind, id, notes) {
    const guitar = kind === "g", lowest = guitar ? 36 : 28, center = guitar ? 50 : 35;
    const rigSet = guitar ? { ...(E.AMPS[id] || E.AMPS.crunch), amp: id } : BASS_RIGS[id] || BASS_RIGS.finger;
    const shaped = shapePitch(notes.map((n) => ({ midi: n.midi })), center, true);
    const power = guitar && $("#hspower").checked, dbl = guitar && $("#hsdouble").checked;
    const sc = E.scaleOf(harmKey()), harms = harmonyList();
    const voices = [{ iv: null, pan: 0, gain: 1 }].concat(harms.map((v, k) => ({ iv: v, pan: HPAN[k % 3] * 1.6, gain: 0.7 })));
    let count = 0;
    for (const [vi, voice] of voices.entries()) {
      const pan = oc.createStereoPanner(); pan.pan.value = Math.max(-1, Math.min(1, voice.pan)); const g = oc.createGain(); g.gain.value = voice.gain; g.connect(pan).connect(dest);
      const rig = E.guitarRig(oc, g, rigSet), dev = { double: dbl && vi === 0 };
      notes.forEach((n, i) => {
        let m = Math.round(shaped[i]); if (voice.iv) m += harmInterval(m, voice.iv, sc);
        while (m < lowest) m += 12;
        const f = riffFeel(n, i, notes), when = 0.02 + n.t, d = Math.max(0.07, n.dur);
        E.playGuitar(oc, rig, dev, m, when, d, { ...f, power: power && vi === 0, vel: 0.7 + 0.3 * n.vel, spb: 0.5 });
        if (vi === 0) count++;
      });
    }
    const chugs = notes.filter((n, i) => riffFeel(n, i, notes).mute).length;
    return `${count} notes${chugs ? `, ${chugs} palm-muted` : ""}${power ? ", power chords" : ""}${harmName()}`;
  }

  async function renderNotes(oc, dest, c, kind, id) {
    const notes = H.pitchTrack(raw.getChannelData(0), raw.sampleRate);
    if (!notes.length) return null;
    if (kind === "g" || kind === "b") return renderRiff(oc, dest, kind, id, notes);
    let s;
    if (kind === "p") {
      const patch = await (await fetch(`/patch/${id}.json`)).json();
      s = E.newDevices("synth").synth; E.applyPatch(s, patch);
    } else s = { instrument: id, itone: 0.55, irel: 1 };
    const center = kind === "p" ? 60 : (PI.LIST[id].range[0] + PI.LIST[id].range[1]) / 2;
    const fake = notes.map((n) => ({ midi: n.midi })), shaped = shapePitch(fake, center, true);
    const sc = E.scaleOf(harmKey()), harms = harmonyList();
    let count = 0;
    notes.forEach((n, i) => {
      const m0 = Math.round(shaped[i]), when = 0.02 + n.t, d = Math.max(0.08, n.dur), acc = n.vel > 0.8;
      for (const m of [m0, ...harms.map((v) => m0 + harmInterval(m0, v, sc))]) {
        const gainK = m === m0 ? 0.8 : 0.5;
        if (kind === "p") E.synthNote(oc, dest, s, m, when, d, acc, null, gainK); else PI.play(oc, dest, s, m, when, d, acc, gainK);
      }
      count++;
    });
    return `${count} notes${harmName()}`;
  }

  function trimTail(buf) { /* leave it: the WAV keeps the natural tail (up to 2 s) */ }

  // ---------- recording / loading ----------
  async function toggleRecord() {
    if (rec) { rec.stop(); return; }
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error("the microphone only works on this Mac (http://127.0.0.1:8800) or over https");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const chunks = []; rec = new MediaRecorder(stream);
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop()); rec = null; $("#hsrec").textContent = "● Record hum"; $("#hsrec").classList.remove("rec"); clearInterval(timer);
        try { setRaw(await ac().decodeAudioData(await new Blob(chunks).arrayBuffer())); } catch (e) { status("couldn't read the recording: " + e.message, true); }
      };
      rec.start(); const t0 = Date.now(); $("#hsrec").classList.add("rec");
      const timer = setInterval(() => { const s = (Date.now() - t0) / 1000; $("#hsrec").textContent = `■ Stop (${s.toFixed(0)} s)`; if (s > 30) rec && rec.stop(); }, 200);
    } catch (e) { status("mic: " + e.message, true); rec = null; }
  }
  function setRaw(buf) {
    // trim leading/trailing silence, keep a 50 ms pad
    const d = buf.getChannelData(0); let a = 0, b = d.length - 1; const thr = 0.01;
    while (a < d.length && Math.abs(d[a]) < thr) a++; while (b > a && Math.abs(d[b]) < thr) b--;
    a = Math.max(0, a - Math.round(buf.sampleRate * 0.05)); b = Math.min(d.length, b + Math.round(buf.sampleRate * 0.05));
    if (b - a < buf.sampleRate * 0.2) { status("that's silent or too short — check the input level", true); return; }
    raw = ac().createBuffer(1, b - a, buf.sampleRate); raw.copyToChannel(d.slice(a, b), 0);
    contourCache = null; keyCache = null; drawWave($("#hsin"), raw, "#f6c177");
    const c = contourCache = contour(raw.getChannelData(0), raw.sampleRate), v = c.frames.filter((f) => f.midi != null);
    const det = detectSinging(raw, c);
    lastDetect = det;
    if (det.singing) { $("#hstone").value = "v:me"; }
    else if ($("#hstone").value === "v:me") $("#hstone").selectedIndex = 1;
    $("#hsdetect").textContent = det.singing
      ? `🎤 Sounds like you're SINGING (open vowels, consonants: score ${det.score}). Keeping your own voice — or pick a tone to turn it into one.`
      : `〰 Sounds like HUMMING (closed "mmm": score ${det.score}). Pick the tone to turn it into${v.length ? "" : "."}`;
    $("#hsdetect").title = `brightness ${det.brightness} · vowel change ${det.vowelChange} dB · consonants ${det.consonantsPerSec}/s`;
    status(v.length ? `${det.singing ? "take" : "hum"}: ${raw.duration.toFixed(1)} s, pitch found in ${Math.round((v.length / c.frames.length) * 100)}% of it — press Convert` : "no clear pitch found — hum steadily (\"mmm\" or \"ooo\") and a little louder", !v.length && !det.singing);
    $("#hsgo").disabled = false; $("#hsplayin").disabled = false;
  }
  async function loadFile(f) { try { setRaw(await ac().decodeAudioData(await f.arrayBuffer())); } catch (e) { status("can't read that file: " + e.message, true); } }

  // ---------- output ----------
  function play(buf) { stop(); const s = ac().createBufferSource(); s.buffer = buf; s.connect(ac().destination); s.start(); previewSrc = s; }
  function stop() { if (previewSrc) { try { previewSrc.stop(); } catch (e) {} previewSrc = null; } }
  function fileName() { const t = $("#hstone").value === "v:me" ? "my voice" : $("#hstone").selectedOptions[0].textContent.split(" (")[0].replace(/[^\w ]+/g, "").trim(); return `hummed ${t} ${new Date().toISOString().slice(5, 16).replace(/[-T:]/g, "")}`; }
  function download() { if (!out) return; const a = document.createElement("a"); a.href = URL.createObjectURL(E.wavBlob(out, { bits: 24 })); a.download = fileName() + ".wav"; a.click(); }
  async function save() {
    if (!out) return;
    const r = await fetch(`/hummed?name=${encodeURIComponent(fileName())}`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: E.wavBlob(out, { bits: 24 }) });
    const d = await r.json().catch(() => ({ error: "the server is running old code — restart it" }));
    status(r.ok ? `saved “${d.name}” — it's in the Studio's SOUNDS library (search “hummed”), ready for → sampler, → kit or + song` : "save failed: " + d.error, !r.ok);
  }
  function status(t, err) { const s = $("#hsstatus"); s.textContent = t; s.className = "status" + (err ? " err" : ""); }
  function drawWave(cv, buf, color) {
    const g = cv.getContext("2d"), w = cv.width = cv.clientWidth * devicePixelRatio, h = cv.height = cv.clientHeight * devicePixelRatio, d = buf.getChannelData(0);
    g.clearRect(0, 0, w, h); g.fillStyle = color; const step = Math.max(1, Math.floor(d.length / w));
    for (let x = 0; x < w; x++) { let mx = 0; for (let i = x * step; i < (x + 1) * step && i < d.length; i++) mx = Math.max(mx, Math.abs(d[i])); const bh = Math.max(1, mx * h * 0.95); g.fillRect(x, (h - bh) / 2, 1, bh); }
  }

  function init() {
    if (!$("#hsrec")) return;
    $("#hskey").innerHTML = `<option value="chromatic">any note (chromatic)</option>` + NOTE.flatMap((n) => [`<option>${n} minor</option>`, `<option>${n} major</option>`]).join("");
    toneOptions(); loadPatches();
    $("#hsrec").addEventListener("click", toggleRecord);
    $("#hsfile").addEventListener("change", (e) => e.target.files[0] && loadFile(e.target.files[0]));
    $("#hsgo").addEventListener("click", () => render().catch((e) => status("convert failed: " + e.message, true)));
    $("#hsplayin").addEventListener("click", () => raw && play(raw));
    $("#hsplay").addEventListener("click", () => out && play(out));
    $("#hsstop").addEventListener("click", stop);
    $("#hsdl").addEventListener("click", download);
    $("#hssave").addEventListener("click", save);
    $("#hsgate").addEventListener("change", () => { contourCache = null; });
    const corr = $("#hscorr"); corr.addEventListener("input", () => { $("#hscorrv").textContent = corr.value === "0" ? "off" : corr.value === "1" ? "hard" : Math.round(corr.value * 100) + "%";
      const keep = $("#hstone").value; toneOptions(); $("#hstone").value = keep; });
  }
  window.PulsarHummer = { contour, shapePitch };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
