/* Pulsar Hum: turn a hummed line into notes, or a beatboxed rhythm into drum hits.
 * Pure analysis, no UI. Exposed as window.PulsarHum. */
(() => {
  "use strict";

  /** Box-filter decimation to ≈16 kHz (humming lives well under 1.2 kHz). */
  function decimate(x, sr, target = 16000) {
    const f = Math.max(1, Math.floor(sr / target));
    if (f === 1) return { y: x, sr };
    const y = new Float32Array(Math.floor(x.length / f));
    for (let i = 0; i < y.length; i++) { let s = 0; for (let k = 0; k < f; k++) s += x[i * f + k]; y[i] = s / f; }
    return { y, sr: sr / f };
  }

  /** YIN pitch estimate for one frame. Returns { f0, ap } (ap = aperiodicity, lower is more tonal). */
  function yin(buf, off, W, sr, fmin = 65, fmax = 1100) {
    const tauMin = Math.floor(sr / fmax), tauMax = Math.min(W - 1, Math.ceil(sr / fmin));
    const d = new Float32Array(tauMax + 1);
    for (let tau = 1; tau <= tauMax; tau++) { let s = 0; for (let i = 0; i < W; i++) { const v = buf[off + i] - buf[off + i + tau]; s += v * v; } d[tau] = s; }
    let run = 0, best = -1; d[0] = 1;
    for (let tau = 1; tau <= tauMax; tau++) { run += d[tau]; d[tau] = run ? (d[tau] * tau) / run : 1; }
    for (let tau = tauMin; tau <= tauMax; tau++) if (d[tau] < 0.2) { while (tau + 1 <= tauMax && d[tau + 1] < d[tau]) tau++; best = tau; break; }
    if (best < 0) { best = tauMin; for (let tau = tauMin; tau <= tauMax; tau++) if (d[tau] < d[best]) best = tau; }
    const a = d[best - 1] ?? d[best], b = d[best], c = d[best + 1] ?? d[best], den = a - 2 * b + c;
    const t = den ? best + (0.5 * (a - c)) / den : best; // parabolic refinement
    return { f0: sr / t, ap: b };
  }

  const median = (arr) => { const s = arr.slice().sort((p, q) => p - q); return s[Math.floor(s.length / 2)]; };
  const midiOf = (f) => 69 + 12 * Math.log2(f / 440);
  const NOTE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const noteName = (m) => NOTE[((Math.round(m) % 12) + 12) % 12] + (Math.floor(Math.round(m) / 12) - 1);

  /** Live readout for a short buffer (an AnalyserNode frame). */
  function livePitch(frame, sr) {
    let e = 0; for (const v of frame) e += v * v; const rms = Math.sqrt(e / frame.length);
    if (rms < 0.01) return null;
    const { y, sr: s2 } = decimate(frame, sr), W = Math.floor(y.length / 2);
    const p = yin(y, 0, W, s2);
    if (p.ap > 0.3 || !isFinite(p.f0)) return null;
    const m = midiOf(p.f0);
    return { f0: p.f0, midi: m, name: noteName(m), cents: Math.round((m - Math.round(m)) * 100), rms };
  }

  /** Hummed audio → note events in seconds: [{ t, dur, midi (float), vel }]. */
  function pitchTrack(samples, sampleRate) {
    const { y, sr } = decimate(samples, sampleRate), W = Math.round(sr * 0.032), hop = Math.round(sr * 0.008);
    const frames = [];
    let peak = 0;
    for (let off = 0; off + 2 * W < y.length; off += hop) {
      let e = 0; for (let i = 0; i < W; i++) e += y[off + i] * y[off + i];
      const db = 10 * Math.log10(e / W + 1e-12); if (db > peak || !frames.length) peak = Math.max(peak, db);
      frames.push({ t: (off + W / 2) / sr, db });
    }
    if (!frames.length) return [];
    peak = Math.max(...frames.map((f) => f.db));
    const gate = Math.max(-55, peak - 30);
    frames.forEach((f, i) => {
      if (f.db < gate) return;
      const p = yin(y, i * hop, W, sr);
      if (p.ap < 0.28 && p.f0 > 65 && p.f0 < 1100) f.midi = midiOf(p.f0);
    });
    // octave-jump repair + 5-frame median smoothing over voiced runs
    for (let i = 1; i < frames.length; i++) { const a = frames[i - 1].midi, b = frames[i].midi; if (a != null && b != null) { if (b - a > 10) frames[i].midi -= 12; else if (a - b > 10) frames[i].midi += 12; } }
    const sm = frames.map((f, i) => { if (f.midi == null) return null; const w = []; for (let k = -2; k <= 2; k++) { const g = frames[i + k]; if (g && g.midi != null) w.push(g.midi); } return median(w); });
    // group into notes: split on silence, on a pitch move > 0.8 st, or on a re-articulation (level jumps back up after a dip)
    const notes = []; let cur = null, gap = 0;
    const close = () => { if (cur && cur.ms.length >= 8) { const m = median(cur.ms); notes.push({ t: cur.t, dur: cur.end - cur.t, midi: m, db: Math.max(...cur.dbs) }); } cur = null; };
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i], m = sm[i];
      if (m == null) { if (cur && ++gap > 3) close(); continue; }
      gap = 0;
      const dipBack = i > 4 && frames[i - 4].db < f.db - 7 && cur && f.t - cur.t > 0.08;
      if (!cur || Math.abs(m - median(cur.ms.slice(-12))) > 0.8 || dipBack) { close(); cur = { t: f.t, end: f.t, ms: [], dbs: [] }; }
      cur.ms.push(m); cur.dbs.push(f.db); cur.end = f.t + hop / sr;
    }
    close();
    const top = Math.max(...notes.map((n) => n.db), -60);
    return notes.map((n) => ({ t: n.t, dur: n.dur, midi: n.midi, vel: Math.max(0.35, Math.min(1, 1 + (n.db - top) / 24)) }));
  }

  /** Beatboxed audio → hits in seconds: [{ t, voice: kick|snare|chat, vel }]. */
  function beatTrack(x, sr) {
    const hop = Math.round(sr * 0.004), n = Math.floor(x.length / hop);
    const kL = Math.exp((-2 * Math.PI * 180) / sr), kH = Math.exp((-2 * Math.PI * 4000) / sr);
    const low = new Float32Array(n), high = new Float32Array(n), all = new Float32Array(n);
    let lp = 0, lpH = 0;
    for (let f = 0; f < n; f++) {
      let el = 0, eh = 0, ea = 0;
      for (let i = f * hop; i < (f + 1) * hop; i++) { const v = x[i]; lp = lp * kL + v * (1 - kL); lpH = lpH * kH + v * (1 - kH); const h = v - lpH; el += lp * lp; eh += h * h; ea += v * v; }
      low[f] = el; high[f] = eh; all[f] = ea;
    }
    const db = (v) => 10 * Math.log10(v / hop + 1e-12);
    const peak = Math.max(...Array.from(all, db)), gate = Math.max(-50, peak - 28), hits = [];
    let last = -1e9;
    for (let f = 8; f < n - 10; f++) {
      const now = db(all[f]); if (now < gate) continue;
      let floor = Infinity; for (let k = 2; k <= 8; k++) floor = Math.min(floor, db(all[f - k]));
      if (now - floor < 9 || f - last < 0.07 * sr / hop) continue;
      let pk = f; for (let k = 1; k < 6; k++) if (all[f + k] > all[pk]) pk = f + k; // settle on the local peak
      let L = 0, H = 0, A = 0; for (let k = 0; k < 10; k++) { L += low[pk + k]; H += high[pk + k]; A += all[pk + k]; }
      const lowR = L / (A + 1e-12), highR = H / (A + 1e-12), midR = Math.max(0, 1 - lowR - highR);
      let len = 0; while (pk + len < n && db(all[pk + len]) > db(all[pk]) - 15) len++; // ring time
      const ring = (len * hop) / sr;
      // kick: low thump · hat: bright and short ("ts") · snare: the rest ("pf", "kh", longer noisy hits)
      const voice = lowR > 0.45 ? "kick" : highR > 0.9 * midR && lowR < 0.15 && ring < 0.09 ? "chat" : "snare";
      hits.push({ t: (f * hop) / sr, voice, vel: Math.max(0.4, Math.min(1, 1 + (db(all[pk]) - peak) / 20)) });
      last = f;
    }
    return hits;
  }

  /** Notes in seconds → a synth pattern on a 16th grid. */
  function toPattern(notes, { stepDur, steps, key, snap = true, octave = "auto", target = "melody", scaleOf }) {
    let ns = notes.filter((n) => n.t >= -stepDur / 2).map((n) => ({ ...n }));
    if (!ns.length) return { steps, notes: [] };
    // register: move whole octaves so the line sits where that part lives
    if (octave === "auto") {
      const mid = median(ns.map((n) => n.midi)), want = target === "bass" ? 40 : 64;
      const shift = 12 * Math.round((want - mid) / 12); ns.forEach((n) => (n.midi += shift));
    } else ns.forEach((n) => (n.midi += 12 * (+octave || 0)));
    const sc = key && scaleOf ? scaleOf(key) : null;
    const toScale = (m) => {
      const r = Math.round(m); if (!snap || !sc) return r;
      let best = r, bd = 99;
      for (let c = r - 2; c <= r + 2; c++) { const pc = (((c - sc.root) % 12) + 12) % 12; if (sc.steps.includes(pc) && Math.abs(c - m) < bd) { bd = Math.abs(c - m); best = c; } }
      return best;
    };
    let out = ns.map((n) => ({ step: Math.round(n.t / stepDur), len: Math.max(1, Math.round(n.dur / stepDur)), note: toScale(n.midi), accent: n.vel > 0.85, vel: n.vel }))
      .filter((n) => n.step >= 0 && n.step < steps);
    out.sort((a, b) => a.step - b.step || b.len - a.len);
    out = out.filter((n, i) => i === 0 || n.step !== out[i - 1].step); // mono line: one note per step
    for (let i = 0; i < out.length; i++) { const nx = out[i + 1]; if (nx) out[i].len = Math.max(1, Math.min(out[i].len, nx.step - out[i].step)); out[i].len = Math.min(out[i].len, steps - out[i].step); }
    return { steps, notes: out.map(({ step, len, note, accent }) => ({ step, len, note, accent })) };
  }

  /** Hits in seconds → a drum pattern on a 16th grid. */
  function toDrums(hits, { stepDur, steps, voices }) {
    const lanes = {}; for (const v of voices) lanes[v] = new Array(steps).fill(0);
    for (const h of hits) { let s = Math.round(h.t / stepDur); if (s === steps) s = 0; /* a hit a hair early on the next downbeat */ if (s >= 0 && s < steps && lanes[h.voice]) lanes[h.voice][s] = Math.max(lanes[h.voice][s], Math.round(h.vel * 100) / 100); }
    return { steps, lanes, ratchet: 0 };
  }

  /** Best-fitting key for a set of notes (Krumhansl–Schmuckler). */
  function guessKey(notes) {
    const maj = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], min = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
    const h = new Array(12).fill(0); for (const n of notes) h[((Math.round(n.midi) % 12) + 12) % 12] += n.dur;
    let best = null;
    for (let r = 0; r < 12; r++) for (const [prof, q] of [[maj, "major"], [min, "minor"]]) {
      let s = 0; for (let i = 0; i < 12; i++) s += h[(i + r) % 12] * prof[i];
      if (!best || s > best.s) best = { s, key: `${NOTE[r]} ${q}` };
    }
    return best ? best.key : null;
  }

  window.PulsarHum = { yin, livePitch, pitchTrack, beatTrack, toPattern, toDrums, guessKey, noteName };
})();
