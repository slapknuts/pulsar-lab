/* Pulsar Studio audio engine: track chains (Reason-style device racks), drum and PULSAR-16 synth voices,
 * a look-ahead transport, groove generation, and offline mixdown. Plain script; exposes window.PulsarEngine.
 * Every scheduling function takes the AudioContext it should build into, so the same code drives live
 * playback and OfflineAudioContext export. Time inside the arrangement is in beats (quarter notes). */
(function () {
  "use strict";
  const STEPS_PER_BEAT = 4; // 16th-note grid

  // ---------- small helpers ----------
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
  function rng(seed) {
    // mulberry32: same seed, same groove
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  function parseKey(key) {
    // "A minor" / "F# major" / "B♭ minor"
    const m = /^([A-G])([#♯b♭]?)\s*(major|minor)?/i.exec(String(key || "A minor").trim());
    if (!m) return { root: 9, minor: true };
    let root = NOTE_NAMES.indexOf(m[1].toUpperCase());
    if (m[2] === "#" || m[2] === "♯") root += 1;
    if (m[2] === "b" || m[2] === "♭") root -= 1;
    return { root: (root + 12) % 12, minor: !m[3] || m[3].toLowerCase() === "minor" };
  }

  // ---------- device definitions: what each rack unit's knobs are ----------
  // [key, label, min, max, default, unit, curve]  curve "log" for frequencies
  const DEVICES = {
    channel: { title: "CHANNEL", params: [["volume", "VOLUME", 0, 1.5, 0.8, ""], ["pan", "PAN", -1, 1, 0, ""]] },
    drive: { title: "SCREAM · DRIVE", params: [["amount", "DRIVE", 0, 1, 0, ""], ["tone", "TONE", 500, 12000, 6000, "Hz", "log"], ["mix", "MIX", 0, 1, 1, ""]] },
    filter: { title: "FILTER", params: [["cutoff", "CUTOFF", 40, 20000, 20000, "Hz", "log"], ["reso", "RESO", 0.1, 18, 0.7, ""], ["type", "TYPE", 0, 2, 0, "", "enum:LP,HP,BP"]] },
    eq: { title: "EQ · 3 BAND", params: [["low", "LOW", -15, 15, 0, "dB"], ["mid", "MID", -15, 15, 0, "dB"], ["midf", "MID F", 200, 5000, 1000, "Hz", "log"], ["high", "HIGH", -15, 15, 0, "dB"]] },
    comp: { title: "COMP · MCLASS", params: [["threshold", "THRESH", -60, 0, -12, "dB"], ["ratio", "RATIO", 1, 20, 3, ":1"], ["attack", "ATTACK", 0.001, 0.3, 0.01, "s", "log"], ["release", "RELEASE", 0.02, 1, 0.2, "s", "log"], ["makeup", "MAKEUP", 0, 18, 0, "dB"]] },
    chorus: { title: "CHORUS · ENSEMBLE", params: [["rate", "RATE", 0.05, 5, 0.6, "Hz", "log"], ["depth", "DEPTH", 0, 1, 0.45, ""], ["mix", "MIX", 0, 1, 0.5, ""]] },
    delay: { title: "DDL · DELAY", params: [["time", "TIME", 0, 2, 0.75, "beat"], ["feedback", "FEEDBK", 0, 0.92, 0.35, ""], ["tone", "TONE", 500, 12000, 4500, "Hz", "log"], ["mode", "MODE", 0, 2, 0, "", "enum:MONO,PING-PONG,TAPE"], ["mod", "WOBBLE", 0, 1, 0, ""], ["mix", "MIX", 0, 1, 0, ""]] },
    reverb: { title: "RV · REVERB", params: [["type", "TYPE", 0, 3, 1, "", "enum:ROOM,PLATE,HALL,CHAMBER"], ["size", "DECAY", 0.2, 8, 2, "s", "log"], ["predelay", "PRE", 0, 0.12, 0.01, "s"], ["damp", "DAMP", 0, 1, 0.5, ""], ["width", "WIDTH", 0, 1, 1, ""], ["mix", "MIX", 0, 1, 0, ""]] },
    width: { title: "STEREO · WIDTH", params: [["width", "WIDTH", 0, 2, 1.3, ""], ["monobass", "MONO <", 0, 300, 120, "Hz"], ["haas", "HAAS", 0, 25, 0, "ms"]] },
    duck: { title: "SIDECHAIN · DUCK", params: [["depth", "DEPTH", 0, 1, 0.6, ""], ["release", "RELEASE", 0.04, 0.6, 0.18, "s", "log"], ["source", "FROM", 0, 1, 0, "", "enum:KICK,BEAT"]] },
  };
  const FX_ORDER = ["drive", "filter", "eq", "comp", "chorus", "delay", "reverb", "width", "duck"];
  const DRUM_VOICES = ["kick", "snare", "clap", "chat", "ohat", "perc"];
  const DRUM_LABELS = { kick: "KICK", snare: "SNARE", clap: "CLAP", chat: "CL HAT", ohat: "OP HAT", perc: "PERC" };
  const SYNTH_PARAMS = [
    ["cutoff", "CUTOFF", 60, 12000, 900, "Hz", "log"], ["reso", "RESO", 0.5, 18, 6, ""], ["egInt", "ENV AMT", 0, 4, 2, ""],
    ["attack", "ATTACK", 0.001, 1, 0.003, "s", "log"], ["decay", "DECAY", 0.02, 2, 0.22, "s", "log"], ["sustain", "SUSTAIN", 0, 1, 0.2, ""], ["release", "RELEASE", 0.01, 2, 0.08, "s", "log"],
    ["detune", "DETUNE", 0, 25, 0, "ct"], ["drive", "DRIVE", 0, 0.5, 0.08, ""], ["rate", "LFO RATE", 0.1, 12, 5, "Hz", "log"], ["depth", "LFO DEPTH", 0, 1, 0, ""], ["glide", "GLIDE", 0, 0.3, 0.06, "s"],
  ];
  const WAVES = ["sawtooth", "square", "triangle", "sine", "fatsawtooth"];
  const GUITAR_PARAMS = [
    ["gain", "GAIN", 0, 1, 0.8, ""], ["tight", "TIGHT", 40, 400, 130, "Hz", "log"], ["mids", "SCOOP", 0, 1, 0.5, ""], ["presence", "PRESENCE", -6, 9, 3, "dB"],
    ["tone", "TONE", 1500, 9000, 4800, "Hz", "log"], ["palm", "PALM", 0, 1, 0.6, ""], ["level", "LEVEL", 0, 1.5, 0.8, ""],
  ];
  const TUNINGS = { "drop B": 35, "drop C": 36, "drop D": 38, standard: 40 }; // lowest string (MIDI)

  function defaults(list) {
    const o = {};
    for (const p of list) o[p[0]] = p[4];
    return o;
  }
  function newDevices(kind) {
    const dev = { channel: defaults(DEVICES.channel.params) };
    for (const fx of FX_ORDER) dev[fx] = { on: false, ...defaults(DEVICES[fx].params) };
    dev.channel.mute = false;
    dev.channel.solo = false;
    if (kind === "drums") {
      dev.kit = {};
      dev.kit.model = "909";
      for (const v of DRUM_VOICES) dev.kit[v] = { level: v === "kick" ? 1 : 0.8, tune: 0, decay: 1 };
    }
    if (kind === "synth") dev.synth = { wave: "sawtooth", ...defaults(SYNTH_PARAMS) };
    if (kind === "guitar") dev.guitar = { tuning: "drop C", double: true, amp: "highgain", ...defaults(GUITAR_PARAMS) };
    return dev;
  }
  /** Projects saved before a device or knob existed get its defaults filled in (in place). */
  function ensureDevices(track) {
    const d = track.devices || (track.devices = newDevices(track.kind));
    for (const fx of [...FX_ORDER, "channel"]) {
      const defs = defaults(DEVICES[fx].params);
      if (!d[fx]) d[fx] = fx === "channel" ? { ...defs, mute: false, solo: false } : { on: false, ...defs };
      else for (const k in defs) if (d[fx][k] === undefined) d[fx][k] = defs[k];
    }
    return track;
  }
  // ---------- harmony / melody / sound design ----------
  const SCALES = { minor: [0, 2, 3, 5, 7, 8, 10], major: [0, 2, 4, 5, 7, 9, 11] };
  // progressions as scale-degree indexes (0 = I/i)
  const PROGRESSIONS = {
    uplifting: { minor: false, sets: [[0, 4, 5, 3], [0, 3, 5, 4], [5, 3, 0, 4], [0, 5, 3, 4]] },
    emotional: { minor: true, sets: [[0, 5, 2, 6], [0, 6, 5, 6], [5, 6, 0, 0], [0, 3, 5, 6]] },
    dark: { minor: true, sets: [[0, 5, 3, 4], [0, 0, 5, 6], [0, 3, 0, 6], [0, 1, 4, 0]] },
    dreamy: { minor: false, sets: [[0, 2, 3, 3], [3, 4, 2, 5], [0, 5, 1, 4], [3, 0, 4, 5]] },
    tense: { minor: true, sets: [[0, 1, 4, 0], [0, 6, 5, 4], [0, 4, 5, 1], [0, 3, 1, 4]] },
  };
  const MOODS = Object.keys(PROGRESSIONS);
  const scaleOf = (key) => { const k = parseKey(key); return { root: k.root, minor: k.minor, steps: SCALES[k.minor ? "minor" : "major"] }; };
  const pcOf = (key, degree) => { const sc = scaleOf(key); return (sc.root + sc.steps[((degree % 7) + 7) % 7]) % 12; };

  /** Chord progression in the key: { steps, chords: [{step, len, degree, root, tones}], notes: voiced pattern }.
   *  rhythm: pad (held), stabs (off-beat), pulse (8ths), arp (16th arpeggio). */
  function generateChords(opts) {
    const r = rng(opts.seed || 1), mood = PROGRESSIONS[opts.mood] || PROGRESSIONS.emotional;
    // a minor-mood progression in a major key (or the reverse) is played from the relative minor/major
    const keyMinor = parseKey(opts.key).minor, shift = mood.minor && !keyMinor ? 5 : !mood.minor && keyMinor ? 2 : 0;
    const prog = (opts.progression || mood.sets[Math.floor(r() * mood.sets.length)]).map((d) => (d + shift) % 7);
    const barsPer = opts.barsPerChord || 1, steps = prog.length * barsPer * 16, sevenths = opts.sevenths ?? (opts.mood === "dreamy" || opts.mood === "emotional");
    const chords = [], notes = [];
    let prev = null;
    prog.forEach((deg, i) => {
      const tonesDeg = [0, 2, 4].concat(sevenths ? [6] : []).map((x) => deg + x);
      const tones = tonesDeg.map((d) => pcOf(opts.key, d));
      // voicing: the inversion near the previous chord (voice leading), within C3..C5
      let best = null;
      for (let inv = 0; inv < tones.length; inv++) for (const base of [48, 52, 55, 57]) {
        const v = []; let last = -1;
        for (let j = 0; j < tones.length; j++) { const pc = tones[(j + inv) % tones.length]; let n = base - (base % 12) + pc; while (n <= last || n < base) n += 12; v.push(n); last = n; }
        if (v[v.length - 1] > 76) continue;
        const cost = prev ? v.reduce((a, n, j) => a + Math.abs(n - (prev[j] ?? prev[prev.length - 1])), 0) : Math.abs(v[0] - 55);
        if (!best || cost < best.cost) best = { v, cost };
      }
      prev = best.v;
      const step = i * barsPer * 16, len = barsPer * 16;
      chords.push({ step, len, degree: deg, root: tones[0], tones });
      const rh = opts.rhythm || "pad";
      if (rh === "pad") for (const n of best.v) notes.push({ step, len: len - 1, note: n, accent: false, slide: false });
      else if (rh === "stabs") for (let s = 2; s < len; s += 4) for (const n of best.v) notes.push({ step: step + s, len: 1, note: n, accent: s % 8 === 2, slide: false });
      else if (rh === "pulse") for (let s = 0; s < len; s += 2) for (const n of best.v) notes.push({ step: step + s, len: 1, note: n, accent: s % 4 === 0, slide: false });
      else { // arp: up the voicing, one octave up on the way back
        const seq = best.v.concat(best.v.slice(1, -1).map((n) => n + 12).reverse());
        for (let s = 0; s < len; s++) notes.push({ step: step + s, len: 1, note: seq[s % seq.length], accent: s % 4 === 0, slide: false });
      }
    });
    return { steps, chords, notes };
  }
  const chordAt = (harmony, step) => {
    if (!harmony || !harmony.chords.length) return null;
    const s = ((step % harmony.steps) + harmony.steps) % harmony.steps;
    return harmony.chords.find((c) => s >= c.step && s < c.step + c.len) || harmony.chords[0];
  };

  /** A lead melody over the chords: a 2-bar motif, varied, chord tones on strong beats. */
  function generateMelody(opts, harmony) {
    const r = rng((opts.seed || 1) * 13 + 5), sc = scaleOf(opts.key), steps = harmony ? harmony.steps : 64;
    // the key root between E3 and D#4, up a tenth: a lead that sits with the chords instead of screaming over them
    const density = opts.density ?? 0.5, lo = 52 + ((sc.root - 4 + 12) % 12), hi = lo + 16;
    const inScale = (n) => sc.steps.includes(((n - sc.root) % 12 + 12) % 12);
    const nearest = (target, pcs) => { let best = null; for (let n = lo; n <= hi; n++) if (pcs.includes(n % 12) && (best == null || Math.abs(n - target) < Math.abs(best - target))) best = n; return best ?? target; };
    const stepScale = (n, dir) => { let m = n + dir; while (!inScale(m)) m += dir; return Math.min(hi, Math.max(lo, m)); };
    // motif rhythm over 32 steps
    const motif = [];
    for (let s = 0; s < 32; s++) {
      const strong = s % 8 === 0 ? 0.85 : s % 4 === 0 ? 0.6 : s % 2 === 0 ? 0.35 : 0.12;
      if (r() < strong * (0.5 + density)) motif.push(s);
    }
    if (!motif.includes(0)) motif.unshift(0);
    const notes = [];
    let cur = nearest(lo + 7, chordAt(harmony, 0) ? chordAt(harmony, 0).tones : [sc.root]);
    for (let rep = 0; rep * 32 < steps; rep++) {
      const varied = rep % 2 === 1;
      motif.forEach((s, i) => {
        const step = rep * 32 + s; if (step >= steps) return;
        const ch = chordAt(harmony, step), strong = s % 4 === 0;
        if (strong && ch) cur = nearest(cur + (r() < 0.5 ? 2 : -2), ch.tones);
        else cur = stepScale(cur, r() < 0.55 ? (cur > lo + 12 ? -1 : 1) : r() < 0.5 ? 2 : -2);
        if (varied && i === motif.length - 1 && ch) cur = nearest(cur, [ch.root]); // resolve the answer phrase
        const next = motif[i + 1] != null ? motif[i + 1] : 32;
        notes.push({ step, len: Math.max(1, Math.min(next - s, r() < 0.3 ? 4 : 2)), note: cur, accent: strong, slide: !strong && r() < 0.15 });
      });
    }
    return { steps, notes };
  }

  /** A musical random patch for a role: bass, pad, keys, pluck, lead. */
  function randomPatch(role, seed) {
    const r = rng(seed || Math.floor(Math.random() * 1e9)), pick = (a) => a[Math.floor(r() * a.length)], between = (a, b) => a + (b - a) * r();
    const base = {
      bass: { wave: pick(["sawtooth", "square", "sawtooth"]), cutoff: between(300, 1200), reso: between(2, 9), egInt: between(1, 3), attack: 0.003, decay: between(0.15, 0.4), sustain: between(0.1, 0.5), release: between(0.05, 0.15), detune: between(0, 6), drive: between(0.05, 0.3), rate: 5, depth: 0, glide: between(0.03, 0.08) },
      pad: { wave: pick(["fatsawtooth", "triangle", "fatsawtooth"]), cutoff: between(700, 2000), reso: between(0.7, 3), egInt: between(0.2, 1), attack: between(0.3, 0.9), decay: between(1, 2), sustain: between(0.7, 0.9), release: between(0.6, 1.5), detune: between(10, 22), drive: 0, rate: between(0.2, 0.9), depth: between(0.1, 0.3), glide: 0 },
      keys: { wave: pick(["triangle", "square", "triangle"]), cutoff: between(1000, 2800), reso: between(0.7, 3), egInt: between(1, 2), attack: 0.004, decay: between(0.4, 0.9), sustain: between(0.2, 0.5), release: between(0.3, 0.6), detune: between(0, 8), drive: 0, rate: 5, depth: 0, glide: 0 },
      pluck: { wave: pick(["sawtooth", "square", "triangle"]), cutoff: between(500, 1500), reso: between(1, 4), egInt: between(1.5, 3), attack: 0.001, decay: between(0.1, 0.3), sustain: between(0, 0.08), release: between(0.1, 0.3), detune: between(0, 10), drive: between(0, 0.1), rate: 5, depth: 0, glide: 0 },
      lead: { wave: pick(["sawtooth", "square", "triangle"]), cutoff: between(900, 2600), reso: between(0.8, 4), egInt: between(0.3, 1.2), attack: between(0.005, 0.03), decay: between(0.2, 0.6), sustain: between(0.5, 0.8), release: between(0.1, 0.3), detune: between(0, 12), drive: between(0, 0.15), rate: between(4, 6), depth: between(0, 0.12), glide: between(0.02, 0.08) },
    }[role] || null;
    return base;
  }

  /** A PULSAR-16 patch.json (from Stage 2 analysis) onto the synth device. */
  function applyPatch(synth, patch) {
    if (!patch) return synth;
    if (WAVES.includes(patch.wave)) synth.wave = patch.wave;
    for (const k of ["cutoff", "reso", "egInt", "attack", "decay", "sustain", "release", "detune", "drive", "rate", "depth"])
      if (typeof patch[k] === "number") synth[k] = patch[k];
    return synth;
  }

  // ---------- shared resources per context ----------
  function noiseBuffer(ctx) {
    if (ctx._noise) return ctx._noise;
    const b = ctx.createBuffer(1, ctx.sampleRate * 1.5, ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return (ctx._noise = b);
  }
  /** Reverb impulse response: early reflections + a decorrelated stereo tail whose highs decay faster than its lows.
   *  type 0 room, 1 plate, 2 hall, 3 chamber; damp = how much faster the top end dies; width 0 mono .. 1 wide. */
  function impulse(ctx, seconds, type = 1, damp = 0.5, width = 1) {
    const key = [Math.round(seconds * 10), type, Math.round(damp * 10), Math.round(width * 10)].join("|");
    ctx._irs = ctx._irs || {};
    if (ctx._irs[key]) return ctx._irs[key];
    const sr = ctx.sampleRate, len = Math.max(1, Math.floor(sr * Math.min(10, seconds * 1.15)));
    const b = ctx.createBuffer(2, len, sr), r = rng(0x5eed + type * 101 + Math.round(seconds * 13));
    const cfg = [
      { er: 18, erSpan: 0.035, erGain: 0.55, build: 0.004, lowMul: 1.15, dens: 1 },   // room: close, dense early bounces
      { er: 0, erSpan: 0, erGain: 0, build: 0.001, lowMul: 1.0, dens: 1 },            // plate: instant, bright, smooth
      { er: 14, erSpan: 0.09, erGain: 0.35, build: 0.03, lowMul: 1.35, dens: 1 },     // hall: late build, warm long lows
      { er: 22, erSpan: 0.06, erGain: 0.45, build: 0.012, lowMul: 1.2, dens: 1 },     // chamber: in between
    ][Math.round(type)] || { er: 0, erSpan: 0, erGain: 0, build: 0.001, lowMul: 1, dens: 1 };
    const T = Math.max(0.1, seconds), tHigh = T * (1 - 0.75 * damp), tLow = T * cfg.lowMul;
    const kLow = Math.exp(-2 * Math.PI * 450 / sr), kHigh = Math.exp(-2 * Math.PI * 3500 / sr);
    const chans = [];
    for (let c = 0; c < 2; c++) {
      const d = new Float32Array(len);
      let lp = 0, lp2 = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr, n = r() * 2 - 1;
        lp = lp * kLow + n * (1 - kLow);                 // < 450 Hz
        lp2 = lp2 * kHigh + n * (1 - kHigh);             // < 3.5 kHz
        const low = lp, mid = lp2 - lp, high = n - lp2;  // three bands, each with its own decay
        const env = (x) => Math.exp((-6.91 * t) / x);   // −60 dB at x seconds
        const build = cfg.build > 0.002 ? Math.min(1, t / cfg.build) : 1;
        d[i] = build * (low * env(tLow) + mid * env(T) + high * env(tHigh));
      }
      for (let k = 0; k < cfg.er; k++) { // early reflections: sparse taps, alternating sign, falling level
        const at = Math.floor(sr * (0.004 + cfg.erSpan * Math.pow(r(), 0.8) + (c ? 0.0013 : 0)));
        if (at < len) d[at] += (r() < 0.5 ? -1 : 1) * cfg.erGain * (1 - k / (cfg.er + 1)) * (0.6 + 0.4 * r());
      }
      chans.push(d);
    }
    const [L, R] = chans, w = Math.max(0, Math.min(1, width));
    let e = 0;
    for (let i = 0; i < len; i++) { const l = L[i], rr = R[i]; L[i] = l * (1 + w) / 2 + rr * (1 - w) / 2; R[i] = rr * (1 + w) / 2 + l * (1 - w) / 2; e += L[i] * L[i] + R[i] * R[i]; }
    const norm = 1 / Math.sqrt(e / 2 + 1e-12) * 0.6;
    for (let i = 0; i < len; i++) { L[i] *= norm; R[i] *= norm; }
    b.copyToChannel(L, 0); b.copyToChannel(R, 1);
    return (ctx._irs[key] = b);
  }
  function driveCurve(amount) {
    const n = 1024, c = new Float32Array(n), k = amount * 60 + 1;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      c[i] = Math.tanh(k * x) / Math.tanh(k);
    }
    return c;
  }
  let _tape = null;
  function tapeCurve() { // unity gain for quiet signals, soft-rounds loud repeats (keeps the feedback loop stable)
    if (_tape) return _tape;
    const n = 1024; _tape = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; _tape[i] = Math.tanh(x * 1.2) / 1.2; }
    return _tape;
  }
  const dbGain = (db) => Math.pow(10, db / 20);
  function set(param, value, ctx) {
    if (!param) return;
    if (ctx.state === "running" && !(ctx instanceof (window.OfflineAudioContext || Object))) param.setTargetAtTime(value, ctx.currentTime, 0.015);
    else param.value = value;
  }

  // ---------- track chain: drive → filter → EQ → comp → delay → reverb → pan → volume → mute ----------
  function buildChain(ctx, track, dest, bpm) {
    const n = {};
    n.input = ctx.createGain();
    // drive (dry/wet so "off" and mix 0 are clean)
    n.driveDry = ctx.createGain(); n.driveWet = ctx.createGain(); n.shaper = ctx.createWaveShaper(); n.driveTone = ctx.createBiquadFilter(); n.driveOut = ctx.createGain();
    n.shaper.oversample = "4x"; n.driveTone.type = "lowpass";
    n.input.connect(n.driveDry).connect(n.driveOut);
    n.input.connect(n.shaper).connect(n.driveTone).connect(n.driveWet).connect(n.driveOut);
    // filter
    n.filter = ctx.createBiquadFilter();
    n.driveOut.connect(n.filter);
    // eq
    n.low = ctx.createBiquadFilter(); n.low.type = "lowshelf"; n.low.frequency.value = 180;
    n.mid = ctx.createBiquadFilter(); n.mid.type = "peaking"; n.mid.Q.value = 0.9;
    n.high = ctx.createBiquadFilter(); n.high.type = "highshelf"; n.high.frequency.value = 6000;
    n.filter.connect(n.low).connect(n.mid).connect(n.high);
    // comp
    n.comp = ctx.createDynamicsCompressor(); n.makeup = ctx.createGain(); n.compBypass = ctx.createGain(); n.compOut = ctx.createGain();
    n.high.connect(n.comp).connect(n.makeup).connect(n.compOut);
    n.high.connect(n.compBypass).connect(n.compOut);
    // chorus: two modulated short delays, one per side (quadrature LFOs), blended with the dry signal
    n.chorusOut = ctx.createGain(); n.chDry = ctx.createGain(); n.chWet = ctx.createGain();
    n.chSplit = ctx.createChannelSplitter(2); n.chMerge = ctx.createChannelMerger(2);
    n.chL = ctx.createDelay(0.05); n.chR = ctx.createDelay(0.05); n.chL.delayTime.value = 0.012; n.chR.delayTime.value = 0.017;
    n.chLfoL = ctx.createOscillator(); n.chLfoR = ctx.createOscillator(); n.chDepL = ctx.createGain(); n.chDepR = ctx.createGain();
    n.chLfoL.connect(n.chDepL).connect(n.chL.delayTime); n.chLfoR.connect(n.chDepR).connect(n.chR.delayTime);
    n.compOut.connect(n.chDry).connect(n.chorusOut);
    n.compOut.connect(n.chSplit); n.chSplit.connect(n.chL, 0); n.chSplit.connect(n.chR, 1);
    n.chL.connect(n.chMerge, 0, 0); n.chR.connect(n.chMerge, 0, 1); n.chMerge.connect(n.chWet).connect(n.chorusOut);
    n.chLfoL.start(); n.chLfoR.start(ctx.currentTime + 0.25); // offset start ≈ a quarter cycle apart
    // delay: mono (with tone and a little saturation in TAPE mode) or ping-pong between the sides; WOBBLE modulates the time
    n.delayOut = ctx.createGain(); n.chorusOut.connect(n.delayOut);
    n.delay = ctx.createDelay(4); n.fb = ctx.createGain(); n.delayTone = ctx.createBiquadFilter(); n.delayTone.type = "lowpass";
    n.tapeSat = ctx.createWaveShaper(); n.tapeSat.oversample = "2x"; n.delayWet = ctx.createGain();
    n.chorusOut.connect(n.delay); n.delay.connect(n.delayTone).connect(n.tapeSat).connect(n.fb).connect(n.delay); n.tapeSat.connect(n.delayWet).connect(n.delayOut);
    n.ppIn = ctx.createGain(); n.ppIn.channelCount = 1; n.ppIn.channelCountMode = "explicit"; // sums to mono
    n.ppL = ctx.createDelay(4); n.ppR = ctx.createDelay(4); n.ppToneL = ctx.createBiquadFilter(); n.ppToneR = ctx.createBiquadFilter(); n.ppToneL.type = n.ppToneR.type = "lowpass";
    n.ppFbL = ctx.createGain(); n.ppFbR = ctx.createGain(); n.ppMerge = ctx.createChannelMerger(2); n.ppWet = ctx.createGain();
    n.chorusOut.connect(n.ppIn).connect(n.ppL);
    n.ppL.connect(n.ppToneL).connect(n.ppFbL).connect(n.ppR); n.ppR.connect(n.ppToneR).connect(n.ppFbR).connect(n.ppL);
    n.ppToneL.connect(n.ppMerge, 0, 0); n.ppToneR.connect(n.ppMerge, 0, 1); n.ppMerge.connect(n.ppWet).connect(n.delayOut);
    n.wow = ctx.createOscillator(); n.wowAmt = ctx.createGain(); n.wow.frequency.value = 0.7;
    n.wow.connect(n.wowAmt); n.wowAmt.connect(n.delay.delayTime); n.wowAmt.connect(n.ppL.delayTime); n.wowAmt.connect(n.ppR.delayTime); n.wow.start();
    // reverb
    n.pre = ctx.createDelay(0.5); n.conv = ctx.createConvolver(); n.revWet = ctx.createGain(); n.revOut = ctx.createGain();
    n.delayOut.connect(n.revOut);
    n.delayOut.connect(n.pre).connect(n.conv).connect(n.revWet).connect(n.revOut);
    // stereo width: mid/side, sides high-passed below MONO < (bass in mono), optional Haas delay on the right
    n.widthOut = ctx.createGain(); n.wDry = ctx.createGain(); n.wWet = ctx.createGain();
    n.wSplit = ctx.createChannelSplitter(2); n.wMid = ctx.createGain(); n.wSide = ctx.createGain(); n.wSideHp = ctx.createBiquadFilter(); n.wSideHp.type = "highpass";
    n.wSideAmt = ctx.createGain(); n.wSideNeg = ctx.createGain(); n.wSideNeg.gain.value = -1; n.wMerge = ctx.createChannelMerger(2); n.wHaas = ctx.createDelay(0.05);
    const lToMid = ctx.createGain(), rToMid = ctx.createGain(), lToSide = ctx.createGain(), rToSide = ctx.createGain();
    lToMid.gain.value = rToMid.gain.value = 0.5; lToSide.gain.value = 0.5; rToSide.gain.value = -0.5;
    n.revOut.connect(n.wDry).connect(n.widthOut);
    n.revOut.connect(n.wSplit); n.wSplit.connect(lToMid, 0); n.wSplit.connect(rToMid, 1); n.wSplit.connect(lToSide, 0); n.wSplit.connect(rToSide, 1);
    lToMid.connect(n.wMid); rToMid.connect(n.wMid); lToSide.connect(n.wSide); rToSide.connect(n.wSide);
    n.wSide.connect(n.wSideHp).connect(n.wSideAmt);
    n.wMid.connect(n.wMerge, 0, 0); n.wSideAmt.connect(n.wMerge, 0, 0);                  // L = M + S
    n.wMid.connect(n.wHaas); n.wSideAmt.connect(n.wSideNeg).connect(n.wHaas);           // R = M − S (Haas-delayable)
    n.wHaas.connect(n.wMerge, 0, 1); n.wMerge.connect(n.wWet).connect(n.widthOut);
    // sidechain duck (automated from the kick in scheduleRange), then channel
    n.duck = ctx.createGain();
    n.pan = ctx.createStereoPanner(); n.vol = ctx.createGain(); n.mute = ctx.createGain();
    n.widthOut.connect(n.duck).connect(n.pan).connect(n.vol).connect(n.mute).connect(dest);
    n.meter = ctx.createAnalyser(); n.meter.fftSize = 512; n.vol.connect(n.meter);
    n._revSize = null;
    if (track.kind === "guitar") { // amp: tighten → high-gain asymmetric clipping → cab (scoop, presence, top roll-off)
      n.ampIn = ctx.createGain(); n.tight = ctx.createBiquadFilter(); n.tight.type = "highpass"; n.pre = ctx.createGain();
      n.amp = ctx.createWaveShaper(); n.amp.oversample = "4x"; n.scoop = ctx.createBiquadFilter(); n.scoop.type = "peaking"; n.scoop.frequency.value = 650; n.scoop.Q.value = 0.8;
      n.pres = ctx.createBiquadFilter(); n.pres.type = "peaking"; n.pres.frequency.value = 2900; n.pres.Q.value = 1.1;
      n.cab = ctx.createBiquadFilter(); n.cab.type = "lowpass"; n.cab.Q.value = 0.7; n.cabLow = ctx.createBiquadFilter(); n.cabLow.type = "highpass"; n.cabLow.frequency.value = 75;
      n.ampOut = ctx.createGain();
      n.ampIn.connect(n.tight).connect(n.pre).connect(n.amp).connect(n.scoop).connect(n.pres).connect(n.cab).connect(n.cabLow).connect(n.ampOut).connect(n.input);
      n._ampGain = null;
    }
    updateChain(ctx, n, track, bpm, false);
    return n;
  }
  function updateChain(ctx, n, track, bpm, audible) {
    const d = track.devices, s = (p, v) => set(p, v, ctx);
    const dr = d.drive, drOn = dr.on && dr.amount > 0;
    n.shaper.curve = driveCurve(dr.amount);
    s(n.driveTone.frequency, dr.tone);
    s(n.driveWet.gain, drOn ? dr.mix : 0); s(n.driveDry.gain, drOn ? 1 - dr.mix : 1);
    const f = d.filter;
    n.filter.type = f.on ? ["lowpass", "highpass", "bandpass"][Math.round(f.type)] : "allpass";
    s(n.filter.frequency, f.on ? f.cutoff : 20000); s(n.filter.Q, f.on ? f.reso : 0.0001);
    const e = d.eq;
    s(n.low.gain, e.on ? e.low : 0); s(n.mid.gain, e.on ? e.mid : 0); s(n.mid.frequency, e.midf); s(n.high.gain, e.on ? e.high : 0);
    const c = d.comp;
    s(n.comp.threshold, c.threshold); s(n.comp.ratio, c.ratio); s(n.comp.attack, c.attack); s(n.comp.release, c.release);
    s(n.makeup.gain, c.on ? dbGain(c.makeup) : 0); s(n.compBypass.gain, c.on ? 0 : 1);
    const ch = d.chorus || { on: false, rate: 0.6, depth: 0.45, mix: 0.5 };
    n.chLfoL.frequency.value = ch.rate; n.chLfoR.frequency.value = ch.rate * 1.07;
    s(n.chDepL.gain, ch.depth * 0.004); s(n.chDepR.gain, ch.depth * 0.004);
    s(n.chWet.gain, ch.on ? ch.mix : 0); s(n.chDry.gain, ch.on ? 1 - ch.mix * 0.5 : 1);
    const dl = d.delay, mode = Math.round(dl.mode || 0), dt = clamp((dl.time * 60) / bpm, 0.001, 3.9);
    s(n.delay.delayTime, dt); s(n.ppL.delayTime, dt); s(n.ppR.delayTime, dt);
    s(n.fb.gain, dl.feedback); s(n.ppFbL.gain, dl.feedback); s(n.ppFbR.gain, 1); // ping-pong: one feedback per round trip
    s(n.delayTone.frequency, mode === 2 ? Math.min(dl.tone, 3200) : dl.tone); s(n.ppToneL.frequency, dl.tone); s(n.ppToneR.frequency, dl.tone);
    n.tapeSat.curve = mode === 2 ? tapeCurve() : null;
    s(n.wowAmt.gain, (dl.mod || 0) * 0.004 + (mode === 2 ? 0.0012 : 0));
    s(n.delayWet.gain, dl.on && mode !== 1 ? dl.mix : 0); s(n.ppWet.gain, dl.on && mode === 1 ? dl.mix : 0);
    const rv = d.reverb, rkey = [Math.round(rv.size * 10), Math.round(rv.type ?? 1), Math.round((rv.damp ?? 0.5) * 10), Math.round((rv.width ?? 1) * 10)].join("|");
    if (n._revSize !== rkey) { n.conv.buffer = impulse(ctx, rv.size, rv.type ?? 1, rv.damp ?? 0.5, rv.width ?? 1); n._revSize = rkey; }
    s(n.pre.delayTime, rv.predelay); s(n.revWet.gain, rv.on ? rv.mix : 0);
    const wd = d.width || { on: false, width: 1, monobass: 0, haas: 0 };
    s(n.wDry.gain, wd.on ? 0 : 1); s(n.wWet.gain, wd.on ? 1 : 0);
    s(n.wSideAmt.gain, wd.width); s(n.wSideHp.frequency, Math.max(10, wd.monobass || 10)); s(n.wHaas.delayTime, (wd.haas || 0) / 1000);
    s(n.pan.pan, d.channel.pan); s(n.vol.gain, d.channel.volume);
    s(n.mute.gain, audible === false ? 0 : 1);
    if (n.ampIn && d.guitar) {
      const g = d.guitar;
      const ckey = g.gain + "|" + (g.amp || "highgain");
      if (n._ampGain !== ckey) { n.amp.curve = ampCurve(g.gain, (AMPS[g.amp] || AMPS.highgain).curve); n._ampGain = ckey; }
      s(n.tight.frequency, g.tight); s(n.pre.gain, g.amp === "acoustic" ? 2.2 : 1 + g.gain * 60); // no amp to drive, so the acoustic gets its level here
      s(n.scoop.gain, -g.mids * 9); s(n.pres.gain, g.presence); s(n.cab.frequency, g.tone);
      s(n.ampOut.gain, 0.32 * g.level);
    }
  }
  /** A standalone guitar/bass amp + cab (the same stage a guitar track uses), for rendering outside a project.
   *  g: { amp, gain, tight, mids, presence, tone, level }. Returns the node to play strings into. */
  function guitarRig(ctx, dest, g) {
    const inp = ctx.createGain(), tight = ctx.createBiquadFilter(), pre = ctx.createGain(), amp = ctx.createWaveShaper();
    const scoop = ctx.createBiquadFilter(), pres = ctx.createBiquadFilter(), cab = ctx.createBiquadFilter(), cabLow = ctx.createBiquadFilter(), out = ctx.createGain();
    tight.type = "highpass"; tight.frequency.value = g.tight ?? 90;
    amp.oversample = "4x"; amp.curve = ampCurve(g.gain ?? 0.4, (AMPS[g.amp] || AMPS.crunch).curve);
    pre.gain.value = g.amp === "acoustic" ? 2.2 : 1 + (g.gain ?? 0.4) * 60;
    scoop.type = "peaking"; scoop.frequency.value = g.scoopHz ?? 650; scoop.Q.value = 0.8; scoop.gain.value = -(g.mids ?? 0.3) * 9;
    pres.type = "peaking"; pres.frequency.value = g.presHz ?? 2900; pres.Q.value = 1.1; pres.gain.value = g.presence ?? 2;
    cab.type = "lowpass"; cab.Q.value = 0.7; cab.frequency.value = g.tone ?? 5000;
    cabLow.type = "highpass"; cabLow.frequency.value = g.lowCut ?? 75;
    out.gain.value = 0.32 * (g.level ?? 1);
    inp.connect(tight).connect(pre).connect(amp).connect(scoop).connect(pres).connect(cab).connect(cabLow).connect(out).connect(dest);
    return inp;
  }
  /** Asymmetric soft clipping: tube-ish even harmonics on top of the high-gain fuzz. */
  function ampCurve(gain, type = "soft") {
    const n = 2048, c = new Float32Array(n), k = 1 + gain * 4;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      if (type === "none") c[i] = x; // acoustic: no amp
      else if (type === "hard") c[i] = Math.max(-0.7, Math.min(0.9, x * (1 + gain * 8))) / 0.9; // fuzz: hard, lopsided clipping
      else c[i] = x >= 0 ? Math.tanh(k * x) : Math.tanh(k * 0.8 * x) * 0.92;
    }
    return c;
  }

  // ---------- instruments ----------
  function playPulsar(ctx, out, voice, when, vel, kit) {
    const k = kit[voice] || { level: 0.8, tune: 0, decay: 1 };
    const g = ctx.createGain(), level = vel * k.level, dec = k.decay, tune = Math.pow(2, k.tune / 12);
    g.connect(out);
    const env = (peak, len, attack = 0.001) => {
      g.gain.setValueAtTime(0.0001, when);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), when + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, when + len);
      return when + len + 0.05;
    };
    const noise = (filterType, freq, q) => {
      const src = ctx.createBufferSource(); src.buffer = noiseBuffer(ctx);
      const fl = ctx.createBiquadFilter(); fl.type = filterType; fl.frequency.value = freq; fl.Q.value = q || 0.7;
      src.connect(fl).connect(g); return src;
    };
    let end;
    if (voice === "kick") {
      const o = ctx.createOscillator(); o.type = "sine";
      o.frequency.setValueAtTime(150 * tune, when); o.frequency.exponentialRampToValueAtTime(48 * tune, when + 0.12 * dec);
      o.connect(g); end = env(level * 1.1, 0.45 * dec); o.start(when); o.stop(end);
      const click = noise("highpass", 3000); const cg = ctx.createGain(); click.disconnect(); click.connect(cg).connect(out);
      cg.gain.setValueAtTime(level * 0.25, when); cg.gain.exponentialRampToValueAtTime(0.0001, when + 0.012); click.start(when); click.stop(when + 0.03);
    } else if (voice === "snare") {
      const o = ctx.createOscillator(); o.type = "triangle"; o.frequency.setValueAtTime(220 * tune, when); o.frequency.exponentialRampToValueAtTime(140 * tune, when + 0.08);
      const og = ctx.createGain(); o.connect(og).connect(g); og.gain.value = 0.5;
      const ns = noise("highpass", 1400 * tune); end = env(level * 0.8, 0.22 * dec); o.start(when); o.stop(end); ns.start(when); ns.stop(end);
    } else if (voice === "clap") {
      const ns = noise("bandpass", 1300 * tune, 1.2);
      g.gain.setValueAtTime(0.0001, when);
      for (const t of [0, 0.011, 0.022]) { g.gain.setValueAtTime(level * 0.9, when + t); g.gain.exponentialRampToValueAtTime(level * 0.25, when + t + 0.009); }
      g.gain.exponentialRampToValueAtTime(0.0001, when + 0.25 * dec); end = when + 0.3 * dec; ns.start(when); ns.stop(end);
    } else if (voice === "chat" || voice === "ohat") {
      const ns = noise("highpass", 7500 * tune); const bp = noise("bandpass", 10000 * tune, 0.8);
      end = env(level * (voice === "chat" ? 0.45 : 0.4), (voice === "chat" ? 0.05 : 0.38) * dec); ns.start(when); ns.stop(end); bp.start(when); bp.stop(end);
    } else {
      const o = ctx.createOscillator(); o.type = "sine"; o.frequency.setValueAtTime(330 * tune, when); o.frequency.exponentialRampToValueAtTime(210 * tune, when + 0.1);
      o.connect(g); end = env(level * 0.6, 0.18 * dec); o.start(when); o.stop(end);
    }
    return end;
  }
  // ---------- guitar: Karplus-Strong strings into the track's amp ----------
  function ksBuffer(ctx, freq, seconds, muted, take) {
    const key = `${Math.round(freq * 100)}|${Math.round(seconds * 20)}|${muted ? 1 : 0}|${take}`;
    ctx._ks = ctx._ks || new Map();
    if (ctx._ks.has(key)) return ctx._ks.get(key);
    const sr = ctx.sampleRate, N = Math.max(2, Math.round(sr / freq)), len = Math.floor(sr * seconds);
    const b = ctx.createBuffer(1, len, sr), out = b.getChannelData(0), line = new Float32Array(N);
    const r = rng(Math.round(freq * 1000) + take * 7919);
    let prev = 0;
    for (let i = 0; i < N; i++) { const x = r() * 2 - 1; prev = prev * (muted ? 0.6 : 0.25) + x * (muted ? 0.4 : 0.75); line[i] = prev; } // pick: darker when muted
    const decay = muted ? 0.982 : 0.9965, damp = muted ? 0.35 : 0.5; // palm mute: fast decay, more damping
    for (let i = 0; i < len; i++) {
      const j = i % N, nxt = line[(j + 1) % N];
      out[i] = line[j];
      line[j] = decay * ((1 - damp) * line[j] + damp * nxt);
    }
    if (ctx._ks.size > 600) ctx._ks.clear();
    ctx._ks.set(key, { buffer: b, rate: (freq * N) / sr });
    return ctx._ks.get(key);
  }
  // Chord shapes as intervals above the played note (guitar voicings, low to high).
  const SHAPES = {
    single: [0], power: [0, 7, 12], power5: [0, 7], octave: [0, 12], fifthOct: [0, 7, 12, 19],
    major: [0, 7, 12, 16, 19, 24], minor: [0, 7, 12, 15, 19, 24], sus2: [0, 7, 12, 14, 19], sus4: [0, 7, 12, 17, 19],
    dom7: [0, 7, 10, 16, 19], min7: [0, 7, 10, 15, 19], maj7: [0, 7, 11, 16, 19], min9: [0, 10, 15, 19, 26], dom9: [0, 4, 10, 14],
    add9: [0, 7, 12, 14, 16, 19], dyadM3: [0, 4], dyadm3: [0, 3], tritone: [0, 6], dim: [0, 6, 12, 15],
    triadHi: [0, 4, 7], triadHim: [0, 3, 7], sixth: [0, 9], dyad4: [0, 5],
  };
  /** One guitar event: a note or chord shape, with technique: palm mute, dead note, bend, vibrato, slide-in, pinch harmonic,
   *  tremolo picking, legato (hammer-on, no pick attack), strum direction. Double-tracked left/right when g.double. */
  function playGuitar(ctx, out, g, note, when, dur, o = {}) {
    const shape = SHAPES[o.shape] || (o.power ? SHAPES.power : SHAPES.single);
    const notes = shape.map((iv) => note + iv);
    const muted = !!o.mute, dead = !!o.dead, ring = !!o.ring;
    const len = dead ? 0.06 : Math.max(0.08, dur + (muted ? 0.05 : ring ? 1.4 : 0.25));
    const takes = g.double ? [[-0.85, 0, -4], [0.85, 0.012, 5]] : [[0, 0, 0]];
    const vel = (o.accent ? 1 : 0.78) * (muted ? 0.9 : 1) * (o.legato ? 0.6 : 1) * (dead ? 0.7 : 1) * (o.vel ?? 1);
    const strumGap = notes.length > 2 ? (o.strum === "up" ? -0.007 : 0.007) : 0.003;
    // tremolo picking: re-pick the same note every 32nd (or 16th) for the length
    const repicks = o.trem ? Math.max(1, Math.round(dur / (o.trem === 16 ? 0.0625 * (o.spb || 0.5) * 4 : 0.03125 * (o.spb || 0.5) * 4))) : 1;
    takes.forEach(([pan, delay, cents], ti) => {
      const p = ctx.createStereoPanner(); p.pan.value = pan; p.connect(out);
      for (let rp = 0; rp < repicks; rp++) {
        const t0 = when + delay + (ti ? Math.random() * 0.004 : 0) + (rp * dur) / repicks, ldur = dur / repicks;
        const vca = ctx.createGain(); vca.connect(p);
        vca.gain.setValueAtTime((vel * (rp % 2 ? 0.85 : 1)) / Math.sqrt(notes.length), t0);
        if (!ring) vca.gain.setTargetAtTime(0.0001, t0 + (o.trem ? ldur : dur), muted || dead ? 0.012 : 0.05);
        notes.forEach((m, si) => {
          const order = strumGap < 0 ? notes.length - 1 - si : si;
          const ks = ksBuffer(ctx, midiHz(m), o.trem ? ldur + 0.06 : len, muted || dead, ti * 7 + si + (dead ? 50 : 0));
          const src = ctx.createBufferSource(); src.buffer = ks.buffer;
          const rate = ks.rate * Math.pow(2, cents / 1200), ts = t0 + order * Math.abs(strumGap);
          if (o.slideFrom != null && si === 0) { // slide into the note from another fret
            src.playbackRate.setValueAtTime(rate * Math.pow(2, (o.slideFrom - note) / 12), ts);
            src.playbackRate.exponentialRampToValueAtTime(rate, ts + Math.min(0.12, dur * 0.5));
          } else src.playbackRate.setValueAtTime(rate, ts);
          if (o.bend) { // bend up (semitones) and hold, optionally release
            const up = rate * Math.pow(2, o.bend / 12), tb = ts + Math.min(0.06, dur * 0.2);
            src.playbackRate.setValueAtTime(rate, tb); src.playbackRate.linearRampToValueAtTime(up, tb + Math.min(0.18, dur * 0.4));
            if (o.release) src.playbackRate.linearRampToValueAtTime(rate, ts + dur * 0.95);
          }
          if (o.vib) { // finger vibrato after the attack
            const lfo = ctx.createOscillator(), lg = ctx.createGain(); lfo.frequency.value = 5.5; lg.gain.value = rate * 0.012 * o.vib;
            lfo.connect(lg).connect(src.playbackRate); lfo.start(ts + Math.min(0.15, dur * 0.3)); lfo.stop(ts + len);
          }
          src.connect(vca); src.start(ts); src.stop(ts + (o.trem ? ldur + 0.06 : len));
        });
        if (o.harm && rp === 0) { // pinch harmonic: a squealing upper partial over the note
          const h = ctx.createOscillator(), hg = ctx.createGain(); h.type = "sine"; h.frequency.setValueAtTime(midiHz(note + 31), t0);
          if (o.vib || o.bend) h.frequency.linearRampToValueAtTime(midiHz(note + 31 + (o.bend || 0)), t0 + Math.min(0.24, dur * 0.5));
          hg.gain.setValueAtTime(0.0001, t0); hg.gain.exponentialRampToValueAtTime(0.35 * vel, t0 + 0.01); hg.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(0.2, dur));
          h.connect(hg).connect(p); h.start(t0); h.stop(t0 + Math.max(0.25, dur) + 0.05);
        }
      }
    });
    return when + len;
  }

  // ---------- amp models ----------
  const AMPS = {
    clean: { gain: 0.08, tight: 70, mids: 0.1, presence: 2, tone: 7000, level: 1.1, curve: "soft" },
    crunch: { gain: 0.38, tight: 90, mids: 0.25, presence: 3, tone: 5500, level: 0.9, curve: "soft" },
    highgain: { gain: 0.82, tight: 130, mids: 0.5, presence: 3, tone: 4800, level: 0.8, curve: "soft" },
    fuzz: { gain: 0.95, tight: 60, mids: 0.65, presence: 0, tone: 3800, level: 0.75, curve: "hard" },
    acoustic: { gain: 0, tight: 60, mids: -0.3, presence: 4, tone: 11000, level: 1.5, curve: "none" },
  };

  // ---------- riff library: every common guitar idiom, grouped ----------
  // Each riff: (h) => notes, with h.add(step, len, interval|{note}, opts) relative to the chord/key root of that bar.
  const RIFF_LIBRARY = {
    // Metal
    industrial: { cat: "Metal", amp: "highgain", tuning: "drop C", about: "machine chugs locked to the kick, open power chord on the one, a dark stab" },
    gallop: { cat: "Metal", amp: "highgain", tuning: "standard", about: "8th + two 16ths (Maiden gallop)" },
    reversegallop: { cat: "Metal", amp: "highgain", tuning: "standard", about: "two 16ths + an 8th" },
    thrash: { cat: "Metal", amp: "highgain", tuning: "standard", about: "fast alternate-picked 16ths with chromatic power-chord stabs" },
    djent: { cat: "Metal", amp: "highgain", tuning: "drop B", about: "syncopated off-grid chugs, octave pings" },
    breakdown: { cat: "Metal", amp: "highgain", tuning: "drop B", about: "half-time chugs with stops and pinch harmonics (metalcore)" },
    groove: { cat: "Metal", amp: "highgain", tuning: "drop D", about: "chugs answered by bent, squealing licks (groove metal)" },
    numetal: { cat: "Metal", amp: "highgain", tuning: "drop B", about: "bouncy drop-tuned syncopation, harmonics, dead-note scratches" },
    deathtrem: { cat: "Metal", amp: "highgain", tuning: "drop C", about: "tremolo-picked chromatic lines (death metal)" },
    blacktrem: { cat: "Metal", amp: "highgain", tuning: "standard", about: "tremolo-picked minor chords ringing over open strings (black metal)" },
    doom: { cat: "Metal", amp: "fuzz", tuning: "drop C", about: "slow, heavy power chords with bends (doom / sludge)" },
    stoner: { cat: "Metal", amp: "fuzz", tuning: "drop C", about: "fuzzed pentatonic riff with slides and bends" },
    // Rock
    rock8ths: { cat: "Rock", amp: "crunch", tuning: "standard", about: "driving 8th-note power chords" },
    punk: { cat: "Rock", amp: "crunch", tuning: "standard", about: "all-downstroke power chords, fast changes" },
    grunge: { cat: "Rock", amp: "fuzz", tuning: "drop D", about: "drop-D chugs and chromatic slides" },
    hardrock: { cat: "Rock", amp: "crunch", tuning: "standard", about: "riff with open power chords and a pentatonic answer" },
    surf: { cat: "Rock", amp: "clean", tuning: "standard", about: "tremolo-picked melody, drenched in reverb" },
    rockabilly: { cat: "Rock", amp: "crunch", tuning: "standard", about: "slapback boogie on the low strings" },
    // Blues & Country
    shuffle: { cat: "Blues & Country", amp: "crunch", tuning: "standard", about: "5–6 boogie shuffle on the low strings" },
    bluesLick: { cat: "Blues & Country", amp: "crunch", tuning: "standard", about: "pentatonic licks with bends and vibrato" },
    chicken: { cat: "Blues & Country", amp: "clean", tuning: "standard", about: "chicken pickin': snappy muted pops and double stops" },
    country: { cat: "Blues & Country", amp: "clean", tuning: "standard", about: "boom-chick bass note and strum" },
    // Funk, Soul & Pop
    funk: { cat: "Funk, Soul & Pop", amp: "clean", tuning: "standard", about: "16th chicken-scratch with 9th-chord stabs" },
    disco: { cat: "Funk, Soul & Pop", amp: "clean", tuning: "standard", about: "octave chucks on the off-beats" },
    neosoul: { cat: "Funk, Soul & Pop", amp: "clean", tuning: "standard", about: "maj7 / min9 chords with slides and hammer-ons" },
    popstrum: { cat: "Funk, Soul & Pop", amp: "acoustic", tuning: "standard", about: "D–D–U–U–D–U strum" },
    reggae: { cat: "Funk, Soul & Pop", amp: "clean", tuning: "standard", about: "off-beat upstroke skanks" },
    ska: { cat: "Funk, Soul & Pop", amp: "clean", tuning: "standard", about: "every off-beat, short and bright" },
    // Indie & Ambient
    indiearp: { cat: "Indie & Ambient", amp: "clean", tuning: "standard", about: "ringing arpeggios with delay" },
    emotwinkle: { cat: "Indie & Ambient", amp: "clean", tuning: "standard", about: "fast twinkly tapped arpeggios, hammer-ons" },
    postrock: { cat: "Indie & Ambient", amp: "crunch", tuning: "standard", about: "tremolo-picked swells building over the chords" },
    shoegaze: { cat: "Indie & Ambient", amp: "fuzz", tuning: "standard", about: "big ringing open chords with vibrato wash" },
    lofi: { cat: "Indie & Ambient", amp: "clean", tuning: "standard", about: "lazy jazzy chord plucks, off the grid" },
    // Acoustic & World
    folk: { cat: "Acoustic & World", amp: "acoustic", tuning: "standard", about: "Travis picking: alternating bass and melody" },
    flamenco: { cat: "Acoustic & World", amp: "acoustic", tuning: "standard", about: "rasgueado strums and Phrygian runs" },
    bossa: { cat: "Acoustic & World", amp: "acoustic", tuning: "standard", about: "bossa nova comping: bass on 1 and 3, chords syncopated" },
    desert: { cat: "Acoustic & World", amp: "clean", tuning: "standard", about: "hypnotic hammer-on drone riff (desert blues)" },
    // Jazz
    jazzcomp: { cat: "Jazz", amp: "clean", tuning: "standard", about: "Charleston-rhythm 7th-chord comping" },
    walking: { cat: "Jazz", amp: "clean", tuning: "standard", about: "walking chord-tone lines" },
    // Electronic
    darktechno: { cat: "Electronic", amp: "highgain", tuning: "drop C", about: "a drone and sparse octave stabs with long delay" },
    synthwave: { cat: "Electronic", amp: "crunch", tuning: "standard", about: "palm-muted 8ths on the root, 80s style" },
    trapguitar: { cat: "Electronic", amp: "clean", tuning: "standard", about: "dark clean minor arpeggio loop (trap / drill)" },
    // Lead
    pentalead: { cat: "Lead", amp: "highgain", tuning: "standard", about: "pentatonic lead phrases with bends and vibrato" },
    shred: { cat: "Lead", amp: "highgain", tuning: "standard", about: "fast four-note scale sequences" },
    melodiclead: { cat: "Lead", amp: "crunch", tuning: "standard", about: "singing melody on chord tones, long vibrato" },
    harmonylead: { cat: "Lead", amp: "highgain", tuning: "standard", about: "twin-guitar harmonized thirds" },
  };
  const RIFFS = Object.keys(RIFF_LIBRARY);
  const RIFF_CATEGORIES = [...new Set(RIFFS.map((k) => RIFF_LIBRARY[k].cat))];

  function generateRiff(opts, drums, harmony) {
    const r = rng((opts.seed || 1) * 31 + 7), bars = opts.bars || 2, steps = bars * 16, style = RIFF_LIBRARY[opts.style] ? opts.style : "industrial";
    const low = TUNINGS[opts.tuning] ?? 36, sc = scaleOf(opts.key), density = opts.density ?? 0.6, palm = opts.palm ?? 0.6, notes = [];
    const pick = (a) => a[Math.floor(r() * a.length)];
    const lowRoot = (pc) => { let b = low + ((pc - (low % 12) + 12) % 12); if (b - low > 6) b -= 12; if (b < low) b += 12; return b; };
    const rootPc = (step) => { const ch = chordAt(harmony, step); return ch ? ch.root : sc.root; };
    const minorAt = (step) => { const ch = chordAt(harmony, step); return ch ? ((ch.tones[1] - ch.root + 12) % 12) === 3 : sc.minor; };
    const kick = (s) => drums && drums.lanes.kick[s % drums.steps] > 0;
    const penta = sc.minor ? [0, 3, 5, 7, 10] : [0, 2, 4, 7, 9];
    const scale = sc.steps, dark = [0, 0, 1, 6, 3, 7, 12];
    // add(step, len, interval from this bar's root (low register unless hi), opts)
    const add = (step, len, iv, o = {}) => {
      const base = o.hi ? lowRoot(rootPc(step)) + 12 * o.hi : lowRoot(rootPc(step));
      notes.push({ step, len: Math.max(1, len), note: base + iv, ...o, hi: undefined });
    };
    const chordShape = (step, ext) => { const m = minorAt(step); return ext === "7" ? (m ? "min7" : "dom7") : ext === "9" ? (m ? "min9" : "dom9") : ext === "maj7" ? (m ? "min7" : "maj7") : m ? "minor" : "major"; };
    const pentaNote = (deg, oct = 1) => penta[((deg % 5) + 5) % 5] + 12 * (oct + Math.floor(deg / 5));
    const scaleNote = (deg, oct = 1) => scale[((deg % 7) + 7) % 7] + 12 * (oct + Math.floor(deg / 7));
    for (let bar = 0; bar < bars; bar++) {
      const o = bar * 16, turn = bar === bars - 1;
      switch (style) {
        case "industrial":
          add(o, 3, 0, { accent: true, shape: "power" });
          for (let s = 3; s < 16; s++) if (kick(o + s) || r() < density * 0.55) add(o + s, 1, 0, { mute: r() < palm + 0.25 });
          if (turn) add(o + 12, 4, pick([1, 6]), { accent: true, shape: "power" });
          break;
        case "gallop":
          for (let s = 0; s < 16; s += 4) { add(o + s, 2, 0, { mute: true, accent: s === 0 }); add(o + s + 2, 1, 0, { mute: true }); add(o + s + 3, 1, 0, { mute: true }); }
          if (turn) { notes.splice(-4); add(o + 12, 2, pick([3, 5]), { shape: "power", accent: true }); add(o + 14, 2, pick([1, 6, 7]), { shape: "power" }); }
          break;
        case "reversegallop":
          for (let s = 0; s < 16; s += 4) { add(o + s, 1, 0, { mute: true, accent: s === 0 }); add(o + s + 1, 1, 0, { mute: true }); add(o + s + 2, 2, s === 12 && turn ? 5 : 0, { mute: s !== 12 || !turn, shape: s === 12 && turn ? "power" : undefined }); }
          break;
        case "thrash":
          for (let s = 0; s < 16; s++) {
            if (s === 0 || s === 8) add(o + s, 2, s === 8 ? pick([3, 5, 6, 1]) : 0, { shape: "power", accent: true }), s++;
            else add(o + s, 1, 0, { mute: true, vel: s % 2 ? 0.85 : 1 });
          }
          break;
        case "djent": {
          const grid = [0, 3, 6, 8, 10, 11, 14].filter(() => r() < 0.55 + density * 0.4); if (!grid.includes(0)) grid.unshift(0);
          grid.forEach((s, i) => add(o + s, (grid[i + 1] ?? 16) - s - 1, 0, { mute: r() < palm + 0.15, accent: s === 0, shape: s === 0 ? "power" : undefined }));
          if (turn && r() < 0.7) add(o + 15, 1, 0, { hi: 1, accent: true, harm: true });
          break;
        }
        case "breakdown": // half-time: big hits on 1 and the "and" of 2, stops, a pinch harmonic
          add(o, 3, 0, { shape: "power", accent: true }); add(o + 6, 2, 0, { mute: true, accent: true });
          if (r() < 0.6) add(o + 10, 1, 0, { mute: true }); add(o + 11, 2, 0, { mute: true, accent: true });
          if (turn) add(o + 14, 2, pick([1, 6]), { harm: true, vib: 1, accent: true });
          break;
        case "groove":
          for (const s of [0, 2, 3, 6, 7]) add(o + s, 1, 0, { mute: s !== 0, accent: s === 0, shape: s === 0 ? "power" : undefined });
          add(o + 8, 4, pick([3, 5, 7]), { hi: 1, bend: 2, vib: 1, harm: r() < 0.5, accent: true });
          add(o + 12, 2, 0, { mute: true }); add(o + 14, 2, pick([1, 6]), { shape: "power" });
          break;
        case "numetal":
          add(o, 2, 0, { mute: true, accent: true }); add(o + 3, 1, 0, { mute: true }); add(o + 4, 1, 0, { dead: true });
          add(o + 6, 2, 0, { mute: true, accent: true }); add(o + 9, 1, 0, { mute: true }); add(o + 10, 2, 0, { hi: 1, harm: true, accent: true });
          add(o + 13, 1, 0, { dead: true }); add(o + 14, 2, pick([1, 3]), { shape: "power" });
          break;
        case "deathtrem": {
          let iv = 0;
          for (let s = 0; s < 16; s += 4) { add(o + s, 4, iv, { trem: 32, accent: s === 0 }); iv = (iv + pick([1, -1, 1, 6, 3])) % 12; if (iv < 0) iv += 12; }
          break;
        }
        case "blacktrem":
          add(o, 8, 0, { shape: minorAt(o) ? "minor" : "major", trem: 32, hi: 0, accent: true });
          add(o + 8, 8, pick([3, 5, 8, 10]), { shape: "triadHim", trem: 32, hi: 1 });
          break;
        case "doom":
          add(o, 8, bar % 2 ? pick(dark) : 0, { shape: "power", accent: true, vib: 0.6, ring: true });
          add(o + 8, 6, pick([0, 1, 3, 6]), { shape: "power", bend: r() < 0.4 ? 1 : 0 });
          break;
        case "stoner": {
          const lick = [0, 3, 0, 5, 7, 5, 3, 0].map((x) => penta.includes(x) ? x : x);
          lick.forEach((iv, i) => add(o + i * 2, 2, iv, { accent: i === 0, slideFrom: i === 4 ? lowRoot(rootPc(o)) + 3 : undefined, bend: i === 6 ? 1 : 0, mute: i % 2 === 1 && r() < 0.3 }));
          break;
        }
        case "rock8ths":
          for (let s = 0; s < 16; s += 2) add(o + s, 2, s >= 12 && turn ? 5 : s >= 8 && r() < 0.3 ? 7 : 0, { shape: "power", mute: s % 4 !== 0 && r() < palm * 0.6, accent: s % 8 === 0 });
          break;
        case "punk":
          for (let s = 0; s < 16; s += 2) add(o + s, 2, s < 8 ? 0 : bar % 2 ? 5 : 7, { shape: "power", accent: s % 4 === 0 });
          break;
        case "grunge":
          add(o, 3, 0, { shape: "power", accent: true }); add(o + 3, 1, 0, { mute: true }); add(o + 4, 2, 3, { shape: "power", slideFrom: lowRoot(rootPc(o)) + 1 });
          add(o + 8, 3, 0, { shape: "power" }); add(o + 11, 2, 1, { shape: "power" }); add(o + 13, 3, 6, { shape: "power", vib: 0.5 });
          break;
        case "hardrock":
          add(o, 2, 0, { shape: "power", accent: true }); add(o + 3, 1, 0, { shape: "power5" }); add(o + 4, 2, 5, { shape: "power" }); add(o + 6, 2, 7, { shape: "power" });
          if (turn) { add(o + 10, 2, pentaNote(2, 1)); add(o + 12, 2, pentaNote(3, 1), { bend: 2, vib: 1 }); add(o + 14, 2, pentaNote(1, 1)); }
          else add(o + 10, 4, 0, { shape: "power", ring: true });
          break;
        case "surf":
          for (let s = 0; s < 16; s += 4) add(o + s, 4, scaleNote(pick([0, 2, 4, 3, 1]), 1), { trem: 32, accent: s === 0 });
          break;
        case "rockabilly":
        case "shuffle":
          for (let s = 0; s < 16; s += 4) { const up = (s / 4) % 2 === 1; add(o + s, 3, 0, { shape: up ? "sixth" : "power5", mute: style === "rockabilly", accent: s === 0 }); add(o + s + 3, 1, 0, { shape: up ? "sixth" : "power5", mute: true }); }
          break;
        case "bluesLick":
          add(o, 4, pentaNote(3, 1), { bend: 2, release: true, vib: 1, accent: true }); add(o + 4, 2, pentaNote(2, 1)); add(o + 6, 2, pentaNote(1, 1), { legato: true });
          add(o + 8, 6, pentaNote(0, 1), { vib: 1 }); if (turn) add(o + 14, 2, pentaNote(4, 0), { slideFrom: lowRoot(rootPc(o)) + 12 + 5 });
          break;
        case "chicken":
          for (let s = 0; s < 16; s += 2) add(o + s, 1, s % 4 === 0 ? 0 : pentaNote(pick([1, 2, 3]), 1), { mute: s % 4 === 0, shape: s % 4 === 2 ? pick(["dyadM3", "sixth", "dyad4"]) : undefined, accent: s % 4 === 2 });
          break;
        case "country":
          for (let s = 0; s < 16; s += 4) { add(o + s, 2, s % 8 === 0 ? 0 : 7, { accent: true }); add(o + s + 2, 2, 12, { shape: chordShape(o + s).replace("major", "triadHi").replace("minor", "triadHim"), strum: "down" }); }
          break;
        case "funk":
          for (let s = 0; s < 16; s++) {
            const stab = s === 0 || (s === 6 && r() < 0.8) || (s === 10 && r() < 0.6) || (s === 14 && r() < 0.5);
            if (stab) add(o + s, 1, 10, { hi: 0, shape: "dom9", accent: true, strum: s % 2 ? "up" : "down" });
            else if (r() < 0.55 + density * 0.4) add(o + s, 1, 10, { hi: 0, shape: "dom9", dead: true, strum: s % 2 ? "up" : "down" });
          }
          break;
        case "disco":
          for (let s = 2; s < 16; s += 4) { add(o + s, 1, 12, { shape: "octave", accent: true }); if (r() < 0.6) add(o + s + 1, 1, 12, { shape: "octave", dead: true }); }
          break;
        case "neosoul":
          add(o, 6, 12, { shape: chordShape(o, "maj7"), slideFrom: lowRoot(rootPc(o)) + 11, accent: true, strum: "up" });
          add(o + 7, 2, 12 + pentaNote(2, 0), { legato: true }); add(o + 10, 6, 12, { shape: chordShape(o, "9"), vib: 0.4 });
          break;
        case "popstrum":
          [[0, "down"], [4, "down"], [6, "up"], [10, "up"], [12, "down"], [14, "up"]].forEach(([s, dir]) => add(o + s, 2, 0, { shape: chordShape(o + s), strum: dir, accent: dir === "down", vel: dir === "up" ? 0.75 : 1 }));
          break;
        case "reggae":
          for (const s of [4, 12]) { add(o + s, 1, 12, { shape: minorAt(o + s) ? "triadHim" : "triadHi", strum: "up", accent: true }); }
          break;
        case "ska":
          for (let s = 2; s < 16; s += 4) add(o + s, 1, 12, { shape: minorAt(o + s) ? "triadHim" : "triadHi", strum: "up", accent: true });
          break;
        case "indiearp": {
          const tones = minorAt(o) ? [0, 7, 15, 19, 12, 15] : [0, 7, 16, 19, 12, 16];
          for (let s = 0; s < 16; s += 2) add(o + s, 4, 12 + tones[(s / 2) % tones.length], { ring: true, accent: s === 0 });
          break;
        }
        case "emotwinkle": {
          const tones = minorAt(o) ? [12, 15, 19, 22, 24, 22, 19, 15] : [12, 16, 19, 23, 24, 23, 19, 16];
          for (let s = 0; s < 16; s++) add(o + s, 2, 12 + tones[s % tones.length], { legato: s % 2 === 1, ring: true, accent: s % 8 === 0 });
          break;
        }
        case "postrock":
          add(o, 16, 12 + scaleNote(pick([0, 2, 4]), 0), { trem: 32, accent: true, vel: 0.6 + 0.4 * (bar / Math.max(1, bars - 1)) });
          break;
        case "shoegaze":
          add(o, 8, 0, { shape: pick(["add9", "sus2", "major"]) === "major" ? chordShape(o) : pick(["add9", "sus2"]), ring: true, vib: 1.2, strum: "down", accent: true });
          add(o + 8, 8, pick([5, 7, 3]), { shape: "sus2", ring: true, vib: 1.2 });
          break;
        case "lofi":
          add(o, 3, 12, { shape: chordShape(o, "maj7"), strum: "up", vel: 0.8 }); add(o + 7, 2, 12, { shape: chordShape(o, "9"), vel: 0.7 }); if (r() < 0.6) add(o + 11, 4, 12 + pentaNote(1, 0), { vib: 0.5, vel: 0.6 });
          break;
        case "folk": // Travis picking: thumb alternates root/fifth, fingers fill in
          for (let s = 0; s < 16; s += 2) { add(o + s, 2, s % 4 === 0 ? 0 : 7, { ring: true, accent: s % 4 === 0 }); if (s % 4 === 2 || r() < 0.4) add(o + s + 1, 2, 12 + (minorAt(o) ? pick([15, 19, 24]) : pick([16, 19, 24])) - 12, { ring: true, vel: 0.7 }); }
          break;
        case "flamenco":
          if (bar % 2 === 0) { for (let s = 0; s < 8; s++) add(o + s, 1, 0, { shape: "major", strum: s % 2 ? "up" : "down", accent: s === 0, vel: 0.8 }); add(o + 8, 8, 1, { shape: "major", strum: "down", ring: true, accent: true }); }
          else { const run = [12, 13, 16, 17, 19, 17, 16, 13]; run.forEach((iv, i) => add(o + i * 2, 2, iv, { legato: i % 2 === 1 })); }
          break;
        case "bossa":
          add(o, 3, 0, { accent: true }); add(o + 8, 3, 7);
          for (const s of [0, 3, 6, 10, 13]) add(o + s, 2, 12, { shape: chordShape(o + s, "7"), vel: 0.7 });
          break;
        case "desert":
          for (let s = 0; s < 16; s += 2) add(o + s, 2, s % 8 === 0 ? 0 : 12 + pentaNote(pick([0, 1, 2]), 0), { legato: s % 4 === 2, ring: s % 8 === 0, accent: s % 8 === 0 });
          break;
        case "jazzcomp":
          add(o, 2, 12, { shape: chordShape(o, "7"), accent: true, vel: 0.8 }); add(o + 6, 4, 12, { shape: chordShape(o, "9"), vel: 0.75 });
          if (r() < 0.5) add(o + 12, 2, 12, { shape: chordShape(o, "7"), vel: 0.7 });
          break;
        case "walking":
          for (let s = 0; s < 16; s += 4) add(o + s, 4, [0, 7, 12, 10][s / 4] + (r() < 0.3 ? 1 : 0), { accent: s === 0, vel: 0.85 });
          break;
        case "darktechno":
          if (bar % 2 === 0) add(o, 16, 0, { ring: true });
          for (const s of [6, 14]) if (r() < 0.4 + density * 0.4) add(o + s, 1, pick([12, 12, 13]), { accent: true });
          break;
        case "synthwave":
          for (let s = 0; s < 16; s += 2) add(o + s, 2, 0, { mute: true, accent: s % 8 === 0, shape: s === 0 ? "power5" : undefined });
          break;
        case "trapguitar": {
          const tones = [12, 15, 19, 24, 19, 15, 22, 19];
          for (let s = 0; s < 16; s += 2) add(o + s, 3, tones[(s / 2) % tones.length], { ring: true, vel: 0.75, accent: s === 0 });
          break;
        }
        case "pentalead": {
          const phrase = [[0, 2, 3], [2, 2, 2], [4, 4, 1], [8, 4, 3], [12, 2, 2], [14, 2, 0]];
          phrase.forEach(([s, l, deg], i) => add(o + s, l, pentaNote(deg + (bar % 2) * 1, 1), { bend: i === 3 ? 2 : 0, release: i === 3 && r() < 0.5, vib: l >= 4 ? 1 : 0, legato: i === 1, accent: s === 0 }));
          break;
        }
        case "shred":
          for (let s = 0; s < 16; s++) { const g4 = Math.floor(s / 4), k = s % 4; add(o + s, 1, scaleNote(g4 + k + bar * 2, 1), { legato: k !== 0, accent: k === 0 }); }
          break;
        case "melodiclead": {
          const ch = chordAt(harmony, o), tones = ch ? ch.tones.map((t) => (t - rootPc(o) + 12) % 12) : [0, 3, 7];
          add(o, 6, 12 + tones[Math.min(2, tones.length - 1)], { vib: 1, accent: true }); add(o + 6, 2, 12 + tones[1]); add(o + 8, 8, 12 + (r() < 0.5 ? tones[0] + 12 : tones[1]), { vib: 1.2, bend: r() < 0.3 ? 1 : 0 });
          break;
        }
        case "harmonylead": {
          const line = [0, 2, 4, 2, 5, 4, 2, 0];
          line.forEach((deg, i) => add(o + i * 2, 2, scaleNote(deg + bar, 1), { shape: sc.minor ? "dyadm3" : "dyadM3", vib: i % 4 === 3 ? 1 : 0, accent: i % 4 === 0 }));
          break;
        }
      }
    }
    notes.sort((a, b) => a.step - b.step);
    return { steps, notes, style };
  }

  // ---------- drum machine models: 808-style, 909-style, dubstep (all synthesized, no samples) ----------
  const KITS = {
    pulsar: { name: "PULSAR", perc: "PERC" },
    "808": { name: "808", perc: "COWBELL" },
    "909": { name: "909", perc: "RIM" },
    dubstep: { name: "DUBSTEP", perc: "ZAP" },
  };
  /** One voice of the kit's model; returns when it ends. kit = track.devices.kit ({ model, kick: {level,tune,decay}, … }). */
  const DRUM_HEADROOM = 0.5; // −6 dB on every voice, so a full kit doesn't run into the master limiter
  function playDrum(ctx, out, voice, when, vel, kit) {
    vel *= DRUM_HEADROOM;
    // a sample loaded onto this pad (from SOUNDS) plays instead of the synthesized voice
    const sm = kit.samples && kit.samples[voice], sb = sm && typeof window !== "undefined" && window.PulsarSampleBuffers && window.PulsarSampleBuffers[sm.url];
    if (sb && sb.getChannelData) {
      const k = kit[voice] || { level: 0.8, tune: 0, decay: 1 };
      const src = ctx.createBufferSource(), g = ctx.createGain(); src.buffer = sb; src.playbackRate.value = Math.pow(2, (k.tune || 0) / 12);
      const peak = vel * k.level * 1.6 * (sm.gain || 1), len = Math.min(sb.duration, 0.15 + 1.6 * (k.decay || 1));
      g.gain.setValueAtTime(peak, when); g.gain.setValueAtTime(peak, when + len * 0.7); g.gain.linearRampToValueAtTime(0, when + len);
      src.connect(g).connect(out); src.start(when); src.stop(when + len + 0.01);
      return;
    }
    const model = kit.model || "pulsar";
    if (model === "pulsar") return playPulsar(ctx, out, voice, when, vel, kit);
    const k = kit[voice] || { level: 0.8, tune: 0, decay: 1 };
    const level = vel * k.level, dec = k.decay, tune = Math.pow(2, k.tune / 12);
    const vca = (peak, len, attack = 0.001, dest = out) => {
      const g = ctx.createGain(); g.connect(dest);
      g.gain.setValueAtTime(0.0001, when); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), when + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, when + attack + len); return g;
    };
    const osc = (type, f, dest, t0 = when, t1 = when + 2) => { const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t0); o.connect(dest); o.start(t0); o.stop(t1); return o; };
    const noise = (dest, t1, type, f, q) => {
      const src = ctx.createBufferSource(); src.buffer = noiseBuffer(ctx);
      let node = src;
      if (type) { const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q || 0.7; src.connect(fl); node = fl; }
      node.connect(dest); src.start(when); src.stop(t1); return src;
    };
    const shaper = (amount, dest) => { const w = ctx.createWaveShaper(); w.curve = driveCurve(amount); w.connect(dest); return w; };
    // metallic hats: six detuned square waves through a bandpass (the 808/909 circuit idea)
    const metal = (dest, t1, base) => {
      const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 10000; bp.Q.value = 0.6;
      const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 7000;
      bp.connect(hp).connect(dest);
      for (const r of [2, 3, 4.16, 5.43, 6.79, 8.21]) osc("square", base * r * tune, bp, when, t1);
    };

    if (model === "808") {
      if (voice === "kick") { // long, round boom with a slow pitch fall
        const len = 0.9 * dec, g = vca(level * 1.2, len, 0.002), o = osc("sine", 120 * tune, shaper(0.08, g), when, when + len + 0.1);
        o.frequency.exponentialRampToValueAtTime(48 * tune, when + 0.09); return when + len;
      }
      if (voice === "snare") { // two tuned bodies + snappy noise
        const len = 0.18 * dec, g = vca(level * 0.55, len);
        osc("triangle", 238 * tune, g, when, when + len + 0.05); osc("triangle", 476 * tune, g, when, when + len + 0.05);
        noise(vca(level * 0.7, len * 1.2), when + len * 1.3, "highpass", 1800 * tune); return when + len;
      }
      if (voice === "clap") { // four bursts, then a band-passed tail
        const g = ctx.createGain(); g.connect(out); const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 1100 * tune; bp.Q.value = 1.4; bp.connect(g);
        g.gain.setValueAtTime(0.0001, when);
        for (const t of [0, 0.01, 0.02, 0.031]) { g.gain.setValueAtTime(level, when + t); g.gain.exponentialRampToValueAtTime(level * 0.2, when + t + 0.009); }
        g.gain.exponentialRampToValueAtTime(0.0001, when + 0.3 * dec);
        noise(bp, when + 0.35 * dec); return when + 0.35 * dec;
      }
      if (voice === "chat" || voice === "ohat") { const len = (voice === "chat" ? 0.045 : 0.45) * dec; metal(vca(level * 0.35, len), when + len + 0.05, 40); return when + len; }
      // cowbell: two squares a fifth-ish apart through a bandpass
      const len = 0.28 * dec, bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 2640 * tune; bp.Q.value = 1;
      bp.connect(vca(level * 0.45, len)); osc("square", 540 * tune, bp, when, when + len + 0.05); osc("square", 800 * tune, bp, when, when + len + 0.05);
      return when + len;
    }
    if (model === "909") {
      if (voice === "kick") { // punchy: fast pitch drop, click, a little drive
        const len = 0.42 * dec, g = vca(level * 1.15, len, 0.001), o = osc("sine", 260 * tune, shaper(0.22, g), when, when + len + 0.1);
        o.frequency.exponentialRampToValueAtTime(110 * tune, when + 0.012); o.frequency.exponentialRampToValueAtTime(52 * tune, when + 0.07);
        noise(vca(level * 0.35, 0.008), when + 0.02, "highpass", 2500); return when + len;
      }
      if (voice === "snare") { // noise-forward, bright
        const len = 0.2 * dec, g = vca(level * 0.4, len * 0.6);
        const o = osc("triangle", 330 * tune, g, when, when + len); o.frequency.exponentialRampToValueAtTime(185 * tune, when + 0.05);
        noise(vca(level * 0.85, len), when + len + 0.05, "highpass", 1000 * tune); noise(vca(level * 0.3, len * 0.8), when + len, "bandpass", 5000, 0.8); return when + len;
      }
      if (voice === "clap") {
        const g = ctx.createGain(); g.connect(out); const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 1500 * tune; bp.Q.value = 1; bp.connect(g);
        g.gain.setValueAtTime(0.0001, when);
        for (const t of [0, 0.008, 0.016]) { g.gain.setValueAtTime(level, when + t); g.gain.exponentialRampToValueAtTime(level * 0.3, when + t + 0.007); }
        g.gain.exponentialRampToValueAtTime(0.0001, when + 0.22 * dec); noise(bp, when + 0.25 * dec); return when + 0.25 * dec;
      }
      if (voice === "chat" || voice === "ohat") { // brighter, noisier than the 808
        const len = (voice === "chat" ? 0.06 : 0.55) * dec, g = vca(level * 0.32, len);
        metal(g, when + len + 0.05, 52); noise(vca(level * 0.18, len), when + len + 0.05, "highpass", 9000); return when + len;
      }
      // rimshot: short square click through a bandpass
      const len = 0.035 * dec, bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 1700 * tune; bp.Q.value = 3;
      bp.connect(vca(level * 0.9, len)); osc("square", 500 * tune, bp, when, when + 0.08); noise(bp, when + 0.02);
      return when + len;
    }
    // dubstep: sub-heavy kick, huge layered snare, crisp hats, laser zap
    if (voice === "kick") {
      const len = 0.55 * dec, g = vca(level * 1.3, len, 0.001);
      const o = osc("sine", 180 * tune, shaper(0.35, g), when, when + len + 0.1);
      o.frequency.exponentialRampToValueAtTime(42 * tune, when + 0.05);
      noise(vca(level * 0.5, 0.006), when + 0.015, "bandpass", 4000, 1.2); return when + len;
    }
    if (voice === "snare" || voice === "clap") { // body + noise + clap layer, long tail; clap is a tighter version
      const big = voice === "snare", len = (big ? 0.45 : 0.25) * dec;
      const body = vca(level * 0.7, 0.12), o = osc("triangle", (big ? 200 : 260) * tune, shaper(0.3, body), when, when + 0.2);
      o.frequency.exponentialRampToValueAtTime((big ? 150 : 180) * tune, when + 0.06);
      noise(vca(level * 0.9, len), when + len + 0.05, "highpass", 1200 * tune);
      noise(vca(level * 0.5, len * 0.7), when + len, "bandpass", 2400 * tune, 0.9);
      const cg = ctx.createGain(); cg.connect(out); cg.gain.setValueAtTime(0.0001, when);
      for (const t of [0, 0.012, 0.024]) { cg.gain.setValueAtTime(level * 0.5, when + t); cg.gain.exponentialRampToValueAtTime(level * 0.1, when + t + 0.01); }
      cg.gain.exponentialRampToValueAtTime(0.0001, when + 0.2); noise(cg, when + 0.22, "bandpass", 1400, 1.5);
      return when + len;
    }
    if (voice === "chat" || voice === "ohat") {
      const len = (voice === "chat" ? 0.035 : 0.3) * dec; noise(vca(level * 0.4, len), when + len + 0.05, "highpass", 8500 * tune);
      metal(vca(level * 0.15, len), when + len + 0.05, 60); return when + len;
    }
    // zap: fast downward laser sweep
    const len = 0.22 * dec, g = vca(level * 0.5, len, 0.001), o = osc("sawtooth", 3200 * tune, shaper(0.2, g), when, when + len + 0.05);
    o.frequency.exponentialRampToValueAtTime(90 * tune, when + len);
    return when + len;
  }

  /** Transition effects for "fx" tracks: riser, downlifter, impact. */
  function playFx(ctx, out, type, when, dur) {
    const g = ctx.createGain(); g.connect(out);
    const src = ctx.createBufferSource(); src.buffer = noiseBuffer(ctx); src.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 1.2;
    if (type === "impact") {
      const o = ctx.createOscillator(); o.type = "sine"; o.frequency.setValueAtTime(90, when); o.frequency.exponentialRampToValueAtTime(28, when + 1.6);
      const og = ctx.createGain(); o.connect(og).connect(out);
      og.gain.setValueAtTime(0.0001, when); og.gain.exponentialRampToValueAtTime(0.9, when + 0.005); og.gain.exponentialRampToValueAtTime(0.0001, when + 1.8);
      bp.frequency.setValueAtTime(3000, when); bp.frequency.exponentialRampToValueAtTime(300, when + 1.2);
      g.gain.setValueAtTime(0.0001, when); g.gain.exponentialRampToValueAtTime(0.6, when + 0.003); g.gain.exponentialRampToValueAtTime(0.0001, when + 1.4);
      src.connect(bp).connect(g); src.start(when); src.stop(when + 1.5); o.start(when); o.stop(when + 1.9);
      return when + 1.9;
    }
    const up = type !== "downlifter", f0 = up ? 250 : 9000, f1 = up ? 9000 : 250;
    bp.frequency.setValueAtTime(f0, when); bp.frequency.exponentialRampToValueAtTime(f1, when + dur);
    g.gain.setValueAtTime(up ? 0.02 : 0.5, when); g.gain.exponentialRampToValueAtTime(up ? 0.55 : 0.0005, when + dur);
    src.connect(bp).connect(g); src.start(when); src.stop(when + dur + 0.02);
    if (up) { // a rising saw under the noise
      const o = ctx.createOscillator(), og = ctx.createGain(); o.type = "sawtooth"; o.frequency.setValueAtTime(110, when); o.frequency.exponentialRampToValueAtTime(880, when + dur);
      og.gain.setValueAtTime(0.0001, when); og.gain.exponentialRampToValueAtTime(0.12, when + dur); o.connect(og).connect(out); o.start(when); o.stop(when + dur + 0.02);
    }
    return when + dur;
  }

  // Hand-programmed drum machine patterns: 16 steps per bar, "x" accent, "o" normal, "." soft, "-" rest.
  const PRESETS = {
    "808 · Electro": { kit: "808", bpm: 122, bars: 1, kick: "x-----x---x-----", snare: "----x-------x---", clap: "----x-------x---", chat: "o-o-o-o-o-o-o-oo", ohat: "--------------x-", perc: "---o------o-----" },
    "808 · Miami bass": { kit: "808", bpm: 128, bars: 1, kick: "x--x--x---x--x--", snare: "----x-------x---", clap: "----------------", chat: "o.o.o.o.o.o.o.o.", ohat: "------o-------o-", perc: "--o-----o--o----" },
    "808 · Trap": { kit: "808", bpm: 140, bars: 2, kick: "x------o--x-----x--o-----x---o--", snare: "--------x---------------x-------", clap: "--------x---------------x-------", chat: "o-o-o-o-o-oooo-oo-o-o-o-o-o-oooo", ohat: "------------------------------o-", perc: "--------------------------------" },
    "808 · Boom bap": { kit: "808", bpm: 90, bars: 1, kick: "x------o--x-----", snare: "----x-------x---", clap: "----------------", chat: "o-o-o-o-o-o-o-o-", ohat: "--------------o-", perc: "----------------" },
    "909 · Four on the floor": { kit: "909", bpm: 124, bars: 1, kick: "x---x---x---x---", snare: "----------------", clap: "----x-------x---", chat: "o-o-o-o-o-o-o-o-", ohat: "--x---x---x---x-", perc: "----------------" },
    "909 · Rolling techno": { kit: "909", bpm: 132, bars: 1, kick: "x---x---x---x---", snare: "-------.-------o", clap: "----x-------x---", chat: "oooooooooooooooo", ohat: "--x---x---x---x-", perc: "---o--o-----o---" },
    "909 · Garage shuffle": { kit: "909", bpm: 132, bars: 1, kick: "x-----x---x-----", snare: "----x-------x---", clap: "----------------", chat: "o-oo-oo-oo-oo-oo", ohat: "--------------x-", perc: "-------o------o-" },
    "Dubstep · Halftime": { kit: "dubstep", bpm: 140, bars: 2, kick: "x---------x-----x---------------", snare: "--------x---------------x-------", clap: "--------------------------------", chat: "o-o-o-o-o-o-o-o-o-o-o-o-o-o-o-o-", ohat: "--------------x---------------x-", perc: "-----------------------------o--" },
    "Dubstep · Riddim": { kit: "dubstep", bpm: 140, bars: 2, kick: "x-----x---x-----x-------x-x-----", snare: "--------x---------------x-------", clap: "--------x---------------x-------", chat: "o.o.o.o.o.o.o.o.o.o.o.o.o.o.o.o.", ohat: "----------------------x---------", perc: "--------------o---------------o-" },
    "Dubstep · Broken": { kit: "dubstep", bpm: 140, bars: 2, kick: "x--x------x--x--x-----x---x-----", snare: "--------x-----.-----------x-----", clap: "--------x-----------------------", chat: "--o---o---o---o---o---o---o-ooo-", ohat: "------x---------------x---------", perc: "------------o-------------------" },
  };
  function presetPattern(name) {
    const pr = PRESETS[name]; if (!pr) return null;
    const steps = pr.bars * 16, lanes = {};
    for (const v of DRUM_VOICES) lanes[v] = [...(pr[v] || "").padEnd(steps, "-").slice(0, steps)].map((ch) => (ch === "x" ? 1 : ch === "o" ? 0.8 : ch === "." ? 0.45 : 0));
    return { steps, lanes, ratchet: name.includes("Trap") ? 0.3 : 0 };
  }

  function synthNote(ctx, out, s, note, when, dur, accent, slideFrom, voiceGain = 1) {
    const PI = typeof window !== "undefined" && window.PulsarInstruments;
    if (s.instrument && s.instrument !== "synth" && PI && PI.LIST[s.instrument]) return PI.play(ctx, out, s, note, when, dur, accent, voiceGain);
    const f0 = midiHz(note), g = ctx.createGain(), fl = ctx.createBiquadFilter(), sh = ctx.createWaveShaper();
    fl.type = "lowpass"; fl.Q.value = s.reso;
    sh.curve = driveCurve(s.drive * 2);
    fl.connect(sh).connect(g).connect(out);
    const oscs = [];
    const mk = (type, cents) => {
      const o = ctx.createOscillator(); o.type = type; o.detune.value = cents;
      if (slideFrom != null) { o.frequency.setValueAtTime(midiHz(slideFrom), when); o.frequency.setTargetAtTime(f0, when, Math.max(0.005, s.glide / 3)); }
      else o.frequency.setValueAtTime(f0, when);
      o.connect(fl); oscs.push(o);
    };
    if (s.wave === "fatsawtooth") { const d = Math.max(6, s.detune); for (const c of [-d, 0, d]) mk("sawtooth", c); }
    else { mk(s.wave, 0); if (s.detune > 0.5) mk(s.wave, s.detune); }
    // headroom: ~-6 dB per voice, detuned stacks and chords scaled so their sum stays under full scale
    const amp = ((accent ? 0.5 : 0.36) / Math.sqrt(oscs.length)) * voiceGain, a = s.attack, d = s.decay, rel = s.release;
    const off = when + Math.max(0.02, dur);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.linearRampToValueAtTime(amp, when + a);
    g.gain.setTargetAtTime(amp * s.sustain + 0.0001, when + a, d / 3);
    g.gain.setTargetAtTime(0.0001, off, rel / 3);
    const peak = clamp(s.cutoff * (1 + s.egInt * (accent ? 1.6 : 1)), 60, 18000);
    fl.frequency.setValueAtTime(peak, when);
    fl.frequency.setTargetAtTime(s.cutoff, when + 0.002, Math.max(0.01, d / 2.5));
    if (s.depth > 0) {
      const lfo = ctx.createOscillator(), lg = ctx.createGain(); lfo.frequency.value = s.rate; lg.gain.value = s.cutoff * s.depth;
      lfo.connect(lg).connect(fl.frequency); lfo.start(when); lfo.stop(off + rel * 2 + 0.1);
    }
    const stopAt = off + rel * 2 + 0.1;
    for (const o of oscs) { o.start(when); o.stop(stopAt); }
    return stopAt;
  }

  /** The bass register's root for a key: E1 (28) up to D#2 (39). */
  const bassRoot = (root) => 24 + root + (root < 4 ? 12 : 0);

  // ---------- groove generator ----------
  // Per-style probability of a hit on each of 16 steps (1 = always). Density scales the rest.
  const P = (s) => s.split(" ").map(Number);
  const STYLES = {
    house: { bpm: 124, swing: 0.12, bass: "offbeat", kit: "909",
      kick: P("1 0 0 0 1 0 0 0 1 0 0 0 1 0 0 0"), clap: P("0 0 0 0 1 0 0 0 0 0 0 0 1 0 0 0"), snare: P("0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .15"),
      chat: P(".2 .3 1 .3 .2 .3 1 .3 .2 .3 1 .3 .2 .3 1 .5"), ohat: P("0 0 .35 0 0 0 .35 0 0 0 .35 0 0 0 .35 0"), perc: P("0 .1 0 .2 0 0 .15 0 0 .2 0 0 .1 0 .25 0") },
    techno: { bpm: 130, swing: 0.04, bass: "rolling", kit: "909",
      kick: P("1 0 0 0 1 0 0 0 1 0 0 0 1 0 0 0"), clap: P("0 0 0 0 .8 0 0 0 0 0 0 0 .8 0 0 0"), snare: P("0 0 0 0 0 0 0 .1 0 0 0 0 0 0 0 .2"),
      chat: P(".7 .5 .9 .5 .7 .5 .9 .5 .7 .5 .9 .5 .7 .5 .9 .6"), ohat: P("0 0 .55 0 0 0 .55 0 0 0 .55 0 0 0 .55 0"), perc: P("0 0 0 .3 0 .2 0 0 0 0 .25 0 0 .3 0 0") },
    hiphop: { bpm: 90, swing: 0.5, bass: "follow", kit: "808",
      kick: P("1 0 0 0 0 0 0 .4 0 0 1 0 0 .3 0 0"), clap: P("0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0"), snare: P("0 0 0 0 1 0 0 0 0 0 0 0 1 0 0 .2"),
      chat: P("1 0 .9 0 1 0 .9 0 1 0 .9 0 1 0 .9 .3"), ohat: P("0 0 0 0 0 0 0 0 0 0 0 0 0 0 .3 0"), perc: P("0 0 0 .15 0 0 0 0 0 .15 0 0 0 0 0 0") },
    trap: { bpm: 140, swing: 0.0, bass: "808", ratchet: 0.35, kit: "808",
      kick: P("1 0 0 0 0 0 0 .6 0 0 .9 0 0 0 .3 0"), clap: P("0 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0"), snare: P("0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .15"),
      chat: P("1 .7 1 .7 1 .7 1 .7 1 .7 1 .7 1 .7 1 .7"), ohat: P("0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .25"), perc: P("0 0 0 0 0 .2 0 0 0 0 0 0 0 .2 0 0") },
    dnb: { bpm: 172, swing: 0.08, bass: "follow", kit: "pulsar",
      kick: P("1 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0"), clap: P("0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0"), snare: P("0 0 0 0 1 0 0 .2 0 .15 0 0 1 0 0 .25"),
      chat: P("1 .4 1 .4 1 .4 1 .4 1 .4 1 .4 1 .4 1 .5"), ohat: P("0 0 0 0 0 0 .3 0 0 0 0 0 0 0 .3 0"), perc: P("0 0 0 .2 0 0 0 0 0 0 0 .2 0 0 0 0") },
    dubstep: { bpm: 140, swing: 0.0, bass: "wobble", kit: "dubstep",
      kick: P("1 0 0 0 0 0 0 0 0 0 .7 0 0 0 0 0"), clap: P("0 0 0 0 0 0 0 0 .6 0 0 0 0 0 0 0"), snare: P("0 0 0 0 0 0 0 0 1 0 0 0 0 0 .15 0"),
      chat: P(".9 0 .8 0 .9 0 .8 0 .9 0 .8 0 .9 0 .8 .3"), ohat: P("0 0 0 0 0 0 .25 0 0 0 0 0 0 0 .4 0"), perc: P("0 0 0 0 0 0 0 0 0 0 0 0 0 .2 0 0") },
    riddim: { bpm: 140, swing: 0.0, bass: "wobble", kit: "dubstep",
      kick: P("1 0 0 0 0 0 .8 0 0 0 .8 0 0 0 0 0"), clap: P("0 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0"), snare: P("0 0 0 0 0 0 0 0 1 0 0 0 0 0 0 .2"),
      chat: P("1 .5 1 .5 1 .5 1 .5 1 .5 1 .5 1 .5 1 .5"), ohat: P("0 0 0 0 0 0 0 0 0 0 0 0 0 0 .3 0"), perc: P("0 0 0 0 0 0 0 0 0 0 0 0 0 0 .3 0") },
    electro: { bpm: 122, swing: 0.05, bass: "follow", kit: "808",
      kick: P("1 0 0 0 0 0 1 0 0 0 1 0 0 0 0 .3"), clap: P("0 0 0 0 1 0 0 0 0 0 0 0 1 0 0 0"), snare: P("0 0 0 0 .8 0 0 0 0 0 0 0 .8 0 0 0"),
      chat: P("1 .3 1 .3 1 .3 1 .3 1 .3 1 .3 1 .3 1 .6"), ohat: P("0 0 0 0 0 0 0 0 0 0 0 0 0 0 .5 0"), perc: P("0 0 0 .4 0 0 0 0 0 0 .4 0 0 0 0 0") },
    industrial: { bpm: 124, swing: 0.0, bass: "follow", kit: "909", riff: "industrial",
      kick: P("1 0 0 .5 1 0 .3 0 1 0 0 .5 1 0 .3 0"), clap: P("0 0 0 0 .5 0 0 0 0 0 0 0 .5 0 0 0"), snare: P("0 0 0 0 1 0 0 0 0 0 0 0 1 0 0 .2"),
      chat: P("1 0 1 0 1 0 1 0 1 0 1 0 1 0 1 0"), ohat: P("0 0 0 0 0 0 0 0 0 0 0 0 0 0 .4 0"), perc: P("0 0 .3 0 0 0 0 .3 0 0 .3 0 0 0 0 0") },
    darktechno: { bpm: 132, swing: 0.0, bass: "rolling", kit: "909", riff: "darktechno",
      kick: P("1 0 0 0 1 0 0 0 1 0 0 0 1 0 0 0"), clap: P("0 0 0 0 .5 0 0 0 0 0 0 0 .5 0 0 0"), snare: P("0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .1"),
      chat: P(".3 .3 .8 .3 .3 .3 .8 .3 .3 .3 .8 .3 .3 .3 .8 .3"), ohat: P("0 0 .7 0 0 0 .7 0 0 0 .7 0 0 0 .7 0"), perc: P("0 .4 0 0 0 .3 0 .2 0 .4 0 0 0 .3 0 .2") },
    breakbeat: { bpm: 128, swing: 0.15, bass: "follow",
      kick: P("1 0 0 0 0 0 0 0 0 0 1 0 0 .4 0 0"), clap: P("0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0"), snare: P("0 0 0 0 1 0 0 .3 0 .3 0 0 1 0 0 .3"),
      chat: P("1 0 1 0 1 0 1 0 1 0 1 0 1 0 1 .4"), ohat: P("0 0 0 0 0 0 .3 0 0 0 0 0 0 0 .3 0"), perc: P("0 0 0 0 0 .2 0 0 0 0 0 0 0 .2 0 0") },
  };

  /** A blended style from several (genre bending): averaged hit probabilities, tempo, swing; bass, kit and riff from the first. */
  function blendStyles(names) {
    const list = names.map((n) => STYLES[n]).filter(Boolean);
    if (!list.length) return STYLES.house;
    if (list.length === 1) return list[0];
    const out = { ...list[0], bpm: Math.round(list.reduce((a, s) => a + s.bpm, 0) / list.length), swing: list.reduce((a, s) => a + s.swing, 0) / list.length };
    for (const v of DRUM_VOICES) out[v] = list[0][v].map((_, i) => Math.min(1, Math.max(...list.map((s) => s[v][i])) * 0.5 + (list.reduce((a, s) => a + s[v][i], 0) / list.length) * 0.5));
    out.ratchet = Math.max(...list.map((s) => s.ratchet || 0));
    return out;
  }

  /** Drum pattern: { steps, lanes: { voice: [velocity 0..1 per step] } }. */
  function generateDrums(opts) {
    const st = opts.blend ? blendStyles(opts.blend) : STYLES[opts.style] || STYLES.house, bars = opts.bars || 2, steps = bars * 16, r = rng(opts.seed);
    const density = opts.density ?? 0.6, complexity = opts.complexity ?? 0.4, humanize = opts.humanize ?? 0.3;
    const lanes = {};
    for (const v of DRUM_VOICES) {
      lanes[v] = new Array(steps).fill(0);
      for (let bar = 0; bar < bars; bar++) {
        for (let s = 0; s < 16; s++) {
          const base = st[v][s];
          let p = base >= 1 ? 1 : base * (0.4 + density * 1.2);
          if (base === 0 && (v === "snare" || v === "perc" || v === "chat")) p = complexity * 0.06; // ghost notes
          if (r() < p) {
            const accent = s % 4 === 0 ? 1 : s % 2 === 0 ? 0.85 : 0.7;
            lanes[v][bar * 16 + s] = clamp(accent * (base >= 1 ? 1 : 0.75) * (1 - humanize * 0.35 * r()), 0.15, 1);
          }
        }
      }
    }
    // fill: last half-bar of the pattern
    if (opts.fill && bars >= 2) {
      for (let s = steps - 4; s < steps; s++) if (r() < 0.55 + complexity * 0.3) lanes[r() < 0.6 ? "snare" : "perc"][s] = 0.5 + 0.4 * r();
    }
    return { steps, lanes, ratchet: st.ratchet ? st.ratchet * (0.5 + complexity) : 0 };
  }

  /** Bassline over the drums, in key: notes [{ step, len (steps), note (midi), accent, slide }]. */
  function generateBass(opts, drums, harmony) {
    const st = STYLES[opts.style] || STYLES.house, r = rng(opts.seed * 7 + 3);
    const steps = harmony ? Math.max(drums.steps, harmony.steps) : drums.steps;
    const { root, minor } = parseKey(opts.key);
    const keyBase = bassRoot(root); // E1..D#2
    const degrees = minor ? [0, 0, 0, 7, 3, 10, 12, 5] : [0, 0, 0, 7, 4, 9, 12, 5];
    let cursor = 0; // the step being written, so notes follow the chord under them
    const baseAt = () => { const ch = chordAt(harmony, cursor); return ch ? bassRoot(ch.root) : keyBase; };
    const pick = () => { const b = baseAt(), ch = chordAt(harmony, cursor); const opts2 = ch ? [0, 0, 0, 7, 12, (ch.tones[1] - ch.root + 12) % 12] : degrees; return b + opts2[Math.floor(r() * Math.min(opts2.length, 2 + (opts.complexity ?? 0.4) * 6))]; };
    const drumsAt = (s) => drums.lanes.kick[s % drums.steps];
    const notes = [];
    const kicks = drums.lanes.kick.map((v, i) => (v > 0 ? i : -1)).filter((i) => i >= 0);
    if (st.bass === "offbeat") {
      for (let s = 2; s < steps; s += 4) { cursor = s; notes.push({ step: s, len: 2, note: r() < 0.75 ? baseAt() : pick(), accent: r() < 0.3, slide: false }); }
      for (let s = 0; s < steps; s++) if (s % 4 === 3 && r() < (opts.density ?? 0.6) * 0.25) { cursor = s; notes.push({ step: s, len: 1, note: pick(), accent: false, slide: false }); }
    } else if (st.bass === "rolling") {
      let prev = null;
      for (let s = 0; s < steps; s++) {
        cursor = s;
        if (drumsAt(s) > 0 && r() < 0.7) { prev = null; continue; }
        if (r() < 0.45 + (opts.density ?? 0.6) * 0.45) {
          const n = r() < 0.55 ? baseAt() : pick() + (r() < 0.15 ? 12 : 0);
          notes.push({ step: s, len: 1, note: n, accent: r() < 0.3, slide: prev != null && r() < 0.22 });
          prev = n;
        } else prev = null;
      }
    } else if (st.bass === "wobble") {
      // dubstep: long half-bar notes, sometimes split, meant for the synth's LFO wobble
      for (let s = 0; s < steps; s += 8) {
        cursor = s;
        if (r() < 0.3) { notes.push({ step: s, len: 4, note: pick(), accent: true, slide: false }); notes.push({ step: s + 4, len: 4, note: pick(), accent: false, slide: r() < 0.5 }); }
        else notes.push({ step: s, len: r() < 0.25 ? 6 : 8, note: s % 16 === 0 ? baseAt() : pick(), accent: s % 16 === 0, slide: r() < 0.25 });
      }
    } else {
      // follow the kick; 808 holds longer and glides
      const k0 = kicks.length ? kicks : [0, 8], k = [];
      for (let off = 0; off < steps; off += drums.steps) for (const s of k0) if (off + s < steps) k.push(off + s);
      k.forEach((s, i) => {
        cursor = s;
        const next = i + 1 < k.length ? k[i + 1] : steps;
        const len = st.bass === "808" ? next - s : Math.max(1, Math.min(next - s, 2 + Math.floor(r() * 4)));
        notes.push({ step: s, len, note: i === 0 || s % 16 === 0 ? baseAt() : pick(), accent: s % 16 === 0, slide: st.bass === "808" && r() < 0.35 });
      });
    }
    notes.sort((a, b) => a.step - b.step);
    return { steps, notes };
  }
  /** Change a share of a drum pattern's steps, keeping its character. */
  function mutateDrums(pat, amount, seed) {
    const r = rng(seed), out = { ...pat, lanes: {} };
    for (const v of DRUM_VOICES) out.lanes[v] = pat.lanes[v].map((vel, i) => {
      if (v === "kick" && i % 4 === 0) return vel; // keep the downbeats
      if (r() < amount * 0.25) return vel > 0 ? 0 : 0.4 + 0.5 * r();
      return vel;
    });
    return out;
  }

  // ---------- scheduling ----------
  const swingOffset = (step, swing, stepDur) => (step % 2 === 1 ? swing * stepDur * 0.66 : 0);
  // Human timing: HUMAN 0..1 spreads hits up to ±20 ms (±6 ms at the default 0.3), on a triangular curve so most hits
  // land near the grid. A drummer keeps the kick tightest and lets hats and percussion float the most.
  const HUMAN_SPREAD = { kick: 0.4, snare: 0.75, clap: 0.75, chat: 1, ohat: 1, perc: 1 };
  const humanOffset = (human, voice) => (Math.random() - Math.random()) * 0.02 * human * (HUMAN_SPREAD[voice] ?? 1);

  /** Everything that starts in [fromBeat, toBeat): audio clips (from their offset), drum hits and synth notes.
   *  `timeOf(beat)` maps arrangement beats to context time. Returns the started audio sources. */
  function scheduleRange(ctx, project, chains, buffers, fromBeat, toBeat, timeOf, startedAt, opts = {}) {
    const bpm = project.bpm, stepDur = 60 / bpm / STEPS_PER_BEAT, sources = [], kicks = [];
    const swing = project.swing ?? 0, human = project.humanize ?? 0;
    for (const track of project.tracks) {
      const chain = chains[track.id];
      if (!chain) { // not rendered (e.g. a solo stem bounce) but its kicks still drive sidechain ducking
        if (track.kind === "drums" && audibleTrack(project, track)) for (const clip of track.clips) {
          const pat = clip.pattern, cStart = clip.start, cEnd = clip.start + clip.length;
          if (!pat || cEnd <= fromBeat || cStart >= toBeat) continue;
          for (let g = Math.ceil(Math.max(fromBeat, cStart) * STEPS_PER_BEAT - 1e-6); g < toBeat * STEPS_PER_BEAT && g < cEnd * STEPS_PER_BEAT - 1e-6; g++) {
            const local = (g - Math.round(cStart * STEPS_PER_BEAT)) % pat.steps;
            if (local >= 0 && pat.lanes.kick[local]) kicks.push(Math.max(ctx.currentTime, timeOf(g / STEPS_PER_BEAT) + swingOffset(local, swing, stepDur)));
          }
        }
        continue;
      }
      for (const clip of track.clips) {
        const cStart = clip.start, cEnd = clip.start + clip.length;
        if (cEnd <= fromBeat || cStart >= toBeat) continue;
        if (track.kind === "fx") {
          if (cStart >= fromBeat && cStart < toBeat) playFx(ctx, chain.input, clip.fx || "riser", Math.max(ctx.currentTime, timeOf(cStart)), (clip.length * 60) / bpm);
          continue;
        }
        if (track.kind === "audio") {
          const buf = buffers[clip.src];
          if (!buf) continue;
          let beginBeat = null;
          if (cStart >= fromBeat && cStart < toBeat) beginBeat = cStart;
          else if (startedAt != null && cStart < startedAt && cEnd > startedAt && fromBeat === startedAt) beginBeat = startedAt; // started mid-clip
          if (beginBeat == null) continue;
          const offsetSec = ((clip.offset || 0) + (beginBeat - cStart)) * 60 / bpm;
          const playSec = (cEnd - beginBeat) * 60 / bpm;
          if (offsetSec >= buf.duration) continue;
          const src = ctx.createBufferSource(); src.buffer = buf;
          const g = ctx.createGain(); g.gain.value = clip.gain ?? 1;
          src.connect(g).connect(chain.input);
          const when = timeOf(beginBeat);
          src.onended = () => (src._done = true);
          src.start(Math.max(when, ctx.currentTime), offsetSec, Math.min(playSec, buf.duration - offsetSec));
          if (opts.loopEnd != null) src.stop(Math.max(when, timeOf(Math.min(cEnd, opts.loopEnd))));
          sources.push(src);
        } else {
          const pat = clip.pattern;
          if (!pat) continue;
          const firstStep = Math.ceil(Math.max(fromBeat, cStart) * STEPS_PER_BEAT - 1e-6);
          for (let g = firstStep; g < toBeat * STEPS_PER_BEAT && g < cEnd * STEPS_PER_BEAT - 1e-6; g++) {
            const local = (g - Math.round(cStart * STEPS_PER_BEAT)) % pat.steps; // pattern loops inside the clip
            if (local < 0) continue;
            let when = timeOf(g / STEPS_PER_BEAT) + swingOffset(local, swing, stepDur);
            if (track.kind === "drums") {
              for (const v of DRUM_VOICES) {
                const vel = pat.lanes[v][local];
                if (!vel) continue;
                const jitter = human ? humanOffset(human, v) : 0;
                const t = Math.max(ctx.currentTime, when + jitter);
                playDrum(ctx, chain.input, v, t, vel, track.devices.kit);
                if (v === "kick" && audibleTrack(project, track)) kicks.push(t);
                if (v === "chat" && pat.ratchet && Math.random() < pat.ratchet) { // trap hat rolls
                  const n = Math.random() < 0.5 ? 2 : 3;
                  for (let i = 1; i < n; i++) playDrum(ctx, chain.input, v, t + (stepDur / n) * i, vel * 0.7, track.devices.kit);
                }
              }
            } else if (track.kind === "guitar") {
              for (const note of pat.notes) if (note.step === local)
                playGuitar(ctx, chain.ampIn, track.devices.guitar, note.note, Math.max(ctx.currentTime, when), note.len * stepDur, { ...note, spb: stepDur * 4 });
            } else if (track.kind === "synth") {
              const starting = pat.notes.filter((x) => x.step === local), vg = 1 / Math.sqrt(Math.max(1, starting.length));
              for (const note of starting) {
                const prev = note.slide ? pat.notes.filter((x) => x.step < note.step).pop() : null;
                synthNote(ctx, chain.input, track.devices.synth, note.note, Math.max(ctx.currentTime, when), note.len * stepDur * 0.92, note.accent, prev ? prev.note : null, vg);
              }
            }
          }
        }
      }
    }
    // sidechain: every ducking track dips on each kick (or on every beat) and recovers over its release
    const duckers = project.tracks.filter((t) => t.devices.duck && t.devices.duck.on && chains[t.id]);
    if (duckers.length) {
      const beatTimes = [];
      for (let b = Math.ceil(fromBeat - 1e-6); b < toBeat; b++) beatTimes.push(Math.max(ctx.currentTime, timeOf(b)));
      for (const t of duckers) {
        const dk = t.devices.duck, g = chains[t.id].duck.gain, hits = (Math.round(dk.source) === 1 ? beatTimes : kicks).slice().sort((a, b) => a - b);
        for (const at of hits) { g.setTargetAtTime(1 - dk.depth, at, 0.003); g.setTargetAtTime(1, at + 0.012, dk.release / 3); }
      }
    }
    return sources;
  }
  const audibleTrack = (project, t) => !t.devices.channel.mute && (!project.tracks.some((x) => x.devices.channel.solo) || t.devices.channel.solo);

  function audibleMap(project) {
    const anySolo = project.tracks.some((t) => t.devices.channel.solo);
    const m = {};
    for (const t of project.tracks) m[t.id] = !t.devices.channel.mute && (!anySolo || t.devices.channel.solo);
    return m;
  }
  // Master section: EQ → glue compressor → makeup → saturation → limiter (ceiling) → master volume → safety clip.
  const MASTER_DEVICES = {
    meq: { title: "MASTER EQ", params: [["low", "LOW", -8, 8, 0, "dB"], ["lowf", "LOW F", 40, 300, 100, "Hz", "log"], ["high", "HIGH", -8, 8, 0, "dB"], ["highf", "HIGH F", 3000, 14000, 9000, "Hz", "log"]] },
    glue: { title: "GLUE COMP", params: [["threshold", "THRESH", -30, 0, -10, "dB"], ["ratio", "RATIO", 1, 8, 2, ":1"], ["attack", "ATTACK", 0.001, 0.1, 0.02, "s", "log"], ["makeup", "MAKEUP", 0, 12, 0, "dB"]] },
    maxim: { title: "MAXIMIZER", params: [["drive", "SATURATE", 0, 1, 0, ""], ["gain", "GAIN", -18, 14, 0, "dB"], ["ceiling", "CEILING", -6, 0, -1, "dB"]] },
  };
  function newMaster() {
    const m = {};
    for (const k in MASTER_DEVICES) m[k] = { on: k !== "maxim" ? false : true, ...defaults(MASTER_DEVICES[k].params) };
    return m;
  }
  function updateMaster(ctx, m, fx) {
    fx = fx || newMaster();
    const s = (p, v) => set(p, v, ctx);
    s(m.lowShelf.gain, fx.meq.on ? fx.meq.low : 0); s(m.lowShelf.frequency, fx.meq.lowf);
    s(m.highShelf.gain, fx.meq.on ? fx.meq.high : 0); s(m.highShelf.frequency, fx.meq.highf);
    s(m.glue.threshold, fx.glue.on ? fx.glue.threshold : 0); s(m.glue.ratio, fx.glue.on ? fx.glue.ratio : 1); s(m.glue.attack, fx.glue.attack);
    s(m.glueMakeup.gain, dbGain(fx.glue.on ? fx.glue.makeup : 0));
    const mx = fx.maxim, on = mx.on;
    m.sat.curve = driveCurve(on ? mx.drive * 0.5 : 0);
    s(m.satWet.gain, on && mx.drive > 0 ? 1 : 0); s(m.satDry.gain, on && mx.drive > 0 ? 0 : 1);
    s(m.preLimit.gain, dbGain(on ? mx.gain : 0));
    s(m.limiter.threshold, on ? mx.ceiling - 0.5 : -1.5);
  }
  function buildMaster(ctx) {
    const m = {};
    m.bus = ctx.createGain(); m.limiter = ctx.createDynamicsCompressor(); m.out = ctx.createGain(); m.meter = ctx.createAnalyser();
    m.limiter.threshold.value = -1.5; m.limiter.ratio.value = 20; m.limiter.attack.value = 0.002; m.limiter.release.value = 0.12;
    m.meter.fftSize = 1024;
    m.lowShelf = ctx.createBiquadFilter(); m.lowShelf.type = "lowshelf";
    m.highShelf = ctx.createBiquadFilter(); m.highShelf.type = "highshelf";
    m.glue = ctx.createDynamicsCompressor(); m.glue.knee.value = 6; m.glue.release.value = 0.25; m.glueMakeup = ctx.createGain();
    m.sat = ctx.createWaveShaper(); m.sat.oversample = "4x"; m.satWet = ctx.createGain(); m.satDry = ctx.createGain(); m.satOut = ctx.createGain(); m.preLimit = ctx.createGain();
    m.bus.connect(m.lowShelf).connect(m.highShelf).connect(m.glue).connect(m.glueMakeup);
    m.glueMakeup.connect(m.sat).connect(m.satWet).connect(m.satOut); m.glueMakeup.connect(m.satDry).connect(m.satOut);
    m.satOut.connect(m.preLimit);
    // limiter, then a gentle tanh ceiling so a bounce never clips past full scale
    m.clip = ctx.createWaveShaper(); const n = 2048, c = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.abs(x) < 0.7 ? x : Math.sign(x) * (0.7 + 0.29 * Math.tanh((Math.abs(x) - 0.7) / 0.29)); }
    m.clip.curve = c; m.clip.oversample = "4x";
    // ear guard: a gain stage after everything, pulled down when the output gets painfully loud
    m.guard = ctx.createGain(); m.preMeter = ctx.createAnalyser(); m.preMeter.fftSize = 1024;
    m.preLimit.connect(m.preMeter);
    m.preLimit.connect(m.limiter).connect(m.out).connect(m.clip).connect(m.guard).connect(ctx.destination); m.clip.connect(m.meter);
    // K-weighted branch for a live LUFS readout (BS.1770 pre-filter: +4 dB shelf ≈ 1.7 kHz, high-pass ≈ 38 Hz)
    m.kShelf = ctx.createBiquadFilter(); m.kShelf.type = "highshelf"; m.kShelf.frequency.value = 1681; m.kShelf.gain.value = 4;
    m.kHp = ctx.createBiquadFilter(); m.kHp.type = "highpass"; m.kHp.frequency.value = 38; m.kHp.Q.value = 0.5;
    m.kSplit = ctx.createChannelSplitter(2); m.kMeters = [ctx.createAnalyser(), ctx.createAnalyser()];
    m.clip.connect(m.kShelf).connect(m.kHp).connect(m.kSplit);
    m.kMeters.forEach((a, c) => { a.fftSize = 16384; m.kSplit.connect(a, c); });
    updateMaster(ctx, m, null);
    return m;
  }

  /** Live transport with a 25 ms look-ahead scheduler. */
  class Transport {
    constructor(ctx) {
      this.ctx = ctx; this.master = buildMaster(ctx); this.chains = {}; this.playing = false; this.sources = [];
      this.anchorTime = 0; this.anchorBeat = 0; this.cursor = 0; this.timer = null; this.lookahead = 0.12; this.position = 0;
    }
    sync(project, buffers) {
      this.project = project; this.buffers = buffers;
      const audible = audibleMap(project);
      if (window.PulsarInstruments) window.PulsarInstruments.warm(this.ctx, project);
      for (const t of project.tracks) {
        ensureDevices(t);
        if (!this.chains[t.id]) this.chains[t.id] = buildChain(this.ctx, t, this.master.bus, project.bpm);
        updateChain(this.ctx, this.chains[t.id], t, project.bpm, audible[t.id]);
      }
      for (const id of Object.keys(this.chains)) if (!project.tracks.find((t) => t.id === id)) {
        try { this.chains[id].mute.disconnect(); } catch (e) {}
        delete this.chains[id];
      }
      set(this.master.out.gain, project.master ?? 0.9, this.ctx);
      updateMaster(this.ctx, this.master, project.masterFx);
    }
    beatNow() { return this.playing ? this.anchorBeat + (this.ctx.currentTime - this.anchorTime) * this.project.bpm / 60 : this.position; }
    timeOf(beat) { return this.anchorTime + (beat - this.anchorBeat) * 60 / this.project.bpm; }
    play(fromBeat, atTime) {
      if (this.playing) this.stop(true);
      this.playing = true; this.anchorTime = Math.max(this.ctx.currentTime + 0.02, atTime ?? this.ctx.currentTime + 0.05); this.anchorBeat = fromBeat; this.cursor = fromBeat; this.segmentStart = fromBeat;
      this.tick(); this.timer = setInterval(() => this.tick(), 25);
    }
    tick() {
      const p = this.project, loop = p.loop && p.loop.on && p.loop.end > p.loop.start ? p.loop : null;
      const horizon = this.anchorBeat + (this.ctx.currentTime + this.lookahead - this.anchorTime) * p.bpm / 60;
      while (this.cursor < horizon) {
        let to = horizon;
        if (loop && this.cursor < loop.end && to >= loop.end) to = loop.end;
        const started = scheduleRange(this.ctx, p, this.chains, this.buffers, this.cursor, to, (b) => this.timeOf(b), this.segmentStart, { loopEnd: loop ? loop.end : null });
        this.sources.push(...started);
        this.segmentStart = null;
        this.cursor = to;
        if (loop && this.cursor >= loop.end) { // wrap: the loop start plays at the loop end's time
          const wrapTime = this.timeOf(loop.end);
          this.anchorTime = wrapTime; this.anchorBeat = loop.start; this.cursor = loop.start; this.segmentStart = loop.start;
          break;
        }
      }
      this.sources = this.sources.filter((s) => !s._done);
    }
    stop(keep) {
      this.position = keep ? this.beatNow() : this.position;
      this.playing = false; clearInterval(this.timer); this.timer = null;
      for (const s of this.sources) { try { s.stop(); } catch (e) {} }
      this.sources = [];
      for (const id in this.chains) { const g = this.chains[id].duck.gain; g.cancelScheduledValues(this.ctx.currentTime); g.setValueAtTime(1, this.ctx.currentTime); }
      this.sync(this.project, this.buffers);
    }
    level(analyser) {
      const a = analyser || this.master.meter, d = new Float32Array(a.fftSize); a.getFloatTimeDomainData(d);
      let peak = 0; for (const v of d) peak = Math.max(peak, Math.abs(v)); return peak;
    }
  }

  /** Render [fromBeat, toBeat) of the project to an AudioBuffer (OfflineAudioContext). */
  /** opts.raw: no master section (to measure true track levels, overs included); opts.solo: only that track. */
  async function renderOffline(project, buffers, fromBeat, toBeat, sampleRate = 44100, opts = {}) {
    const seconds = (toBeat - fromBeat) * 60 / project.bpm + 2.5; // + tails
    const ctx = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);
    let dest;
    if (opts.raw) dest = ctx.destination;
    else {
      const master = buildMaster(ctx); master.out.gain.value = project.master ?? 0.9; updateMaster(ctx, master, project.masterFx); dest = master.bus;
      if (opts.studio) { // studio master: keep EQ / glue / saturation, leave the limiting to the server's true-peak limiter
        master.preLimit.disconnect(); master.guard.disconnect();
        master.preLimit.connect(master.out); master.out.disconnect(); master.out.connect(ctx.destination);
      }
    }
    const chains = {}, audible = audibleMap(project);
    for (const t of project.tracks) {
      if (opts.solo && t.id !== opts.solo) continue;
      ensureDevices(t);
      chains[t.id] = buildChain(ctx, t, dest, project.bpm); updateChain(ctx, chains[t.id], t, project.bpm, opts.solo ? true : audible[t.id]);
    }
    const timeOf = (b) => 0.05 + (b - fromBeat) * 60 / project.bpm;
    // exports keep the HUMAN feel: a bounce or master should sound like playback, not a quantized grid
    scheduleRange(ctx, project, chains, buffers, fromBeat, toBeat, timeOf, fromBeat, { loopEnd: toBeat });
    return ctx.startRendering();
  }
  /** Peak / RMS / crest in dB, overs (samples past full scale), flat-top clipping, DC offset. skipTail: seconds of render tail to ignore. */
  function analyzeBuffer(buffer, skipTail = 0) {
    const n = Math.max(1, buffer.length - Math.floor(skipTail * buffer.sampleRate));
    let peak = 0, sum = 0, overs = 0, flat = 0, dc = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      let run = 0;
      for (let i = 0; i < n; i++) {
        const v = d[i], a = Math.abs(v);
        if (a > peak) peak = a;
        sum += v * v; dc += v;
        if (a > 1) overs++;
        if (a >= 0.985 && i && Math.abs(d[i - 1]) >= 0.985 && Math.sign(d[i - 1]) === Math.sign(v)) { run++; if (run === 2) flat++; } else run = 0;
      }
    }
    const count = n * buffer.numberOfChannels, rms = Math.sqrt(sum / count), db = (x) => 20 * Math.log10(Math.max(x, 1e-9));
    return { peakDb: db(peak), rmsDb: db(rms), crestDb: db(peak) - db(rms), overs, oversPct: (100 * overs) / count, flatRuns: flat, dc: dc / count };
  }
  // ---------- studio metering: BS.1770-4 loudness and true peak ----------
  function biquadK(sr) { // exact K-weighting coefficients for any sample rate (derivation and constants from libebur128, MIT: see THIRD_PARTY.md)
    let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
    let K = Math.tan(Math.PI * f0 / sr), Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
    let a0 = 1 + K / Q + K * K;
    const shelf = { b: [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0], a: [2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0] };
    f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan(Math.PI * f0 / sr);
    a0 = 1 + K / Q + K * K;
    const hp = { b: [1, -2, 1], a: [2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0] };
    return [shelf, hp];
  }
  function filt(x, { b, a }) {
    const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) { const v = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; }
    return y;
  }
  /** Integrated loudness (LUFS, gated), max short-term (3 s) and momentary (400 ms) loudness, loudness range, sample and true peak (dBTP, 4× oversampled). */
  // Octave-band levels (dB, power-averaged over Hann-windowed 8192-point frames, mono sum) for tonal-balance checks.
  // Returns { bands: {63: dB, ...}, relPink: {63: dB, ...} } where relPink is relative to the 250 Hz–2 kHz average,
  // so a pink-noise balance reads 0 in every band.
  const OCTAVES = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  function octaveBands(buffer, skipTail = 0) {
    const N = 8192, sr = buffer.sampleRate, L = buffer.getChannelData(0), R = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : L;
    const end = Math.max(0, L.length - Math.round(skipTail * sr));
    const re = new Float64Array(N), im = new Float64Array(N), pw = new Float64Array(N / 2), win = new Float64Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
    let frames = 0;
    const step = Math.max(N / 2, Math.floor((end - N) / 120)); // at most ~120 frames, so long songs stay quick
    for (let off = 0; off + N <= end; off += step) {
      for (let i = 0; i < N; i++) { re[i] = 0.5 * (L[off + i] + R[off + i]) * win[i]; im[i] = 0; }
      for (let i = 1, j = 0; i < N; i++) { let bit = N >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for (let len = 2; len <= N; len <<= 1) {
        const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang), h = len / 2;
        for (let i = 0; i < N; i += len) {
          let cr = 1, ci = 0;
          for (let k = 0; k < h; k++) {
            const a = i + k, b = a + h, vr = re[b] * cr - im[b] * ci, vi = re[b] * ci + im[b] * cr;
            re[b] = re[a] - vr; im[b] = im[a] - vi; re[a] += vr; im[a] += vi;
            const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
          }
        }
      }
      for (let k = 0; k < N / 2; k++) pw[k] += re[k] * re[k] + im[k] * im[k];
      frames++;
    }
    const bands = {}, relPink = {};
    for (const fc of OCTAVES) {
      let e = 0;
      for (let k = Math.ceil((fc / Math.SQRT2) * N / sr); k <= Math.min(N / 2 - 1, Math.floor((fc * Math.SQRT2) * N / sr)); k++) e += pw[k];
      bands[fc] = 10 * Math.log10(e / Math.max(1, frames) + 1e-20);
    }
    const ref = (bands[250] + bands[500] + bands[1000] + bands[2000]) / 4;
    for (const fc of OCTAVES) relPink[fc] = bands[fc] - ref;
    return { bands, relPink };
  }
  function loudness(buffer, skipTail = 0) {
    const sr = buffer.sampleRate, n = Math.max(1, buffer.length - Math.floor(skipTail * sr)), [sh, hp] = biquadK(sr);
    const chans = []; for (let c = 0; c < buffer.numberOfChannels; c++) chans.push(filt(filt(buffer.getChannelData(c).subarray(0, n), sh), hp));
    // cumulative sum of channel-summed squares makes any block mean O(1)
    const cum = new Float64Array(n + 1); for (let i = 0; i < n; i++) { let e = 0; for (const d of chans) e += d[i] * d[i]; cum[i + 1] = cum[i] + e; }
    const L = (ms) => -0.691 + 10 * Math.log10(ms + 1e-15);
    const blocks = (len, hop) => { const out = []; for (let s0 = 0; s0 + len <= n; s0 += hop) out.push((cum[s0 + len] - cum[s0]) / len); return out; };
    const mom = blocks(Math.round(0.4 * sr), Math.round(0.1 * sr));
    const gated = (arr, rel) => { const abs = arr.filter((z) => L(z) > -70); if (!abs.length) return [];
      const thr = L(abs.reduce((p, z) => p + z, 0) / abs.length) + rel; return abs.filter((z) => L(z) > thr); };
    const g = gated(mom, -10), lufs = g.length ? L(g.reduce((p, z) => p + z, 0) / g.length) : -Infinity;
    const st = blocks(Math.round(3 * sr), Math.round(0.1 * sr));
    const stg = gated(st, -20).map(L).sort((a, b) => a - b);
    const lra = stg.length > 1 ? stg[Math.min(stg.length - 1, Math.floor(stg.length * 0.95))] - stg[Math.floor(stg.length * 0.1)] : 0;
    let peak = 0; for (let c = 0; c < buffer.numberOfChannels; c++) { const d = buffer.getChannelData(c); for (let i = 0; i < n; i++) { const v = Math.abs(d[i]); if (v > peak) peak = v; } }
    const db = (x) => 20 * Math.log10(Math.max(x, 1e-9));
    return { lufs, shortMax: st.length ? Math.max(...st.map(L)) : L(cum[n] / n), momentaryMax: mom.length ? Math.max(...mom.map(L)) : -Infinity, lra, samplePeak: db(peak), truePeak: db(truePeak(buffer, n)) };
  }
  let _tpTaps = null;
  function truePeak(buffer, n = buffer.length) { // polyphase 4× upsampler, 48-tap windowed-sinc per phase
    const P = 4, T = 12;
    if (!_tpTaps) { _tpTaps = []; for (let ph = 0; ph < P; ph++) { const t = []; for (let k = -T; k < T; k++) { const x = k - ph / P, w = 0.5 + 0.5 * Math.cos(Math.PI * x / T); t.push((x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * w); } _tpTaps.push(t); } }
    let pk = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < n; i++) {
        const v0 = Math.abs(d[i]); if (v0 > pk) pk = v0;
        if (v0 < pk * 0.5) continue; // inter-sample overs only happen next to loud samples
        for (let ph = 1; ph < P; ph++) { const t = _tpTaps[ph]; let s = 0; for (let k = -T; k < T; k++) { const j = i + k + 1; if (j >= 0 && j < n) s += d[j] * t[k + T]; } const a = Math.abs(s); if (a > pk) pk = a; }
      }
    }
    return pk;
  }

  /** WAV writer: 16-bit (TPDF-dithered by default), 24-bit, or 32-bit float. */
  function wavBlob(buffer, opts = {}) {
    const bits = opts.bits || 16, fmt = bits === 32 ? 3 : 1, Bps = bits / 8, dither = opts.dither !== false && bits < 32;
    const ch = buffer.numberOfChannels, len = buffer.length, sr = buffer.sampleRate, dataBytes = len * ch * Bps;
    const v = new DataView(new ArrayBuffer(44 + dataBytes));
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); v.setUint32(4, 36 + dataBytes, true); w(8, "WAVE"); w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, fmt, true);
    v.setUint16(22, ch, true); v.setUint32(24, sr, true); v.setUint32(28, sr * ch * Bps, true); v.setUint16(32, ch * Bps, true); v.setUint16(34, bits, true);
    w(36, "data"); v.setUint32(40, dataBytes, true);
    const data = []; for (let c = 0; c < ch; c++) data.push(buffer.getChannelData(c));
    const full = bits === 24 ? 8388607 : 32767, r = rng(0xd17e);
    let o = 44;
    for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) {
      let s = data[c][i];
      if (bits === 32) { v.setFloat32(o, s, true); o += 4; continue; }
      let q = s * full + (dither ? r() - r() : 0); // TPDF: ±1 LSB triangular
      q = Math.round(Math.max(-full - 1, Math.min(full, q)));
      if (bits === 16) v.setInt16(o, q, true); else { v.setUint8(o, q & 255); v.setUint8(o + 1, (q >> 8) & 255); v.setUint8(o + 2, (q >> 16) & 255); }
      o += Bps;
    }
    return new Blob([v], { type: "audio/wav" });
  }

  /** Minimal store-only ZIP (for stems). files: [{name, data: Uint8Array}] */
  let _crcT = null;
  function crc32(u8) {
    if (!_crcT) { _crcT = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; _crcT[i] = c >>> 0; } }
    let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = _crcT[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0;
  }
  function zipBlob(files) {
    const enc = new TextEncoder(), parts = [], central = []; let off = 0;
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint32(14, crc, true); h.setUint32(18, size, true); h.setUint32(22, size, true); h.setUint16(26, name.length, true);
      parts.push(h, name, f.data);
      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
      cd.setUint32(16, crc, true); cd.setUint32(20, size, true); cd.setUint32(24, size, true); cd.setUint16(28, name.length, true); cd.setUint32(42, off, true);
      central.push(cd, name);
      off += 30 + name.length + size;
    }
    const cdSize = central.reduce((p, x) => p + x.byteLength, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, off, true);
    return new Blob([...parts, ...central, end], { type: "application/zip" });
  }

  window.PulsarEngine = {
    STEPS_PER_BEAT, DEVICES, FX_ORDER, ensureDevices, DRUM_VOICES, DRUM_LABELS, SYNTH_PARAMS, WAVES, STYLES, NOTE_NAMES,
    newDevices, applyPatch, bassRoot, generateDrums, generateBass, mutateDrums, parseKey, midiHz, rng,
    Transport, renderOffline, wavBlob, loudness, octaveBands, truePeak, zipBlob, playDrum, synthNote, clamp, KITS, PRESETS, presetPattern,
    MASTER_DEVICES, newMaster, analyzeBuffer, GUITAR_PARAMS, TUNINGS, RIFFS, RIFF_LIBRARY, RIFF_CATEGORIES, AMPS, SHAPES, generateRiff, playGuitar, guitarRig, blendStyles, generateChords, generateMelody, randomPatch, MOODS, PROGRESSIONS, chordAt, playFx, scaleOf,
  };
})();
