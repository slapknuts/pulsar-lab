/* Pulsar instruments: synthesized acoustic and electric instruments (no samples).
 * Struck / plucked instruments are rendered once per note into a cached buffer (physical-ish models:
 * inharmonic partials with their own decays, hammer / mallet noise, Karplus-Strong strings);
 * held instruments (organ, strings, brass, winds, choir) are live oscillator graphs.
 * Exposed as window.PulsarInstruments; engine.synthNote() hands notes here when a synth track has `instrument` set. */
(() => {
  "use strict";
  const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ---------- struck / plucked: buffer generators ----------
  /** Add one decaying sine partial into out (oscillator and envelope by recurrence: cheap and stable). */
  function partial(out, sr, f, amp, t60, opts = {}) {
    if (f >= sr * 0.45 || amp < 1e-5) return;
    const n = out.length, w = (2 * Math.PI * f) / sr, c2 = 2 * Math.cos(w);
    let y1 = Math.sin(opts.phase || 0), y2 = Math.sin((opts.phase || 0) - w);
    const d1 = Math.exp(-6.91 / (t60 * sr)), d2 = Math.exp(-6.91 / (t60 * (opts.slow || 3) * sr));
    const mixSlow = opts.mixSlow ?? 0, trem = opts.trem || 0, tw = (2 * Math.PI * (opts.tremHz || 5)) / sr;
    let e1 = amp * (1 - mixSlow), e2 = amp * mixSlow;
    for (let i = 0; i < n; i++) {
      const v = c2 * y1 - y2; y2 = y1; y1 = v;
      const env = e1 + e2; e1 *= d1; e2 *= d2;
      out[i] += v * env * (trem ? 1 - trem * (0.5 + 0.5 * Math.cos(i * tw)) : 1);
      if (env < 1e-6 && i > 2000) break;
    }
  }
  function noiseBurst(out, sr, amp, ms, lpHz, seed) {
    let s = seed || 12345, lp = 0; const k = Math.exp((-2 * Math.PI * lpHz) / sr), n = Math.min(out.length, Math.floor((sr * ms) / 1000));
    for (let i = 0; i < n; i++) { s = (s * 1664525 + 1013904223) >>> 0; const r = s / 4294967296 * 2 - 1; lp = lp * k + r * (1 - k); out[i] += lp * amp * Math.exp((-5 * i) / n); }
  }
  function karplus(out, sr, f, { damp = 0.5, decay = 4, bright = 0.5, pick = 0.15, seed = 7 }) {
    const N = Math.max(2, Math.round(sr / f)), buf = new Float32Array(N);
    let s = seed; for (let i = 0; i < N; i++) { s = (s * 1664525 + 1013904223) >>> 0; buf[i] = s / 4294967296 * 2 - 1; }
    // soften the excitation (darker pluck) and shape by pluck position
    for (let p = 0; p < Math.round((1 - bright) * 6); p++) for (let i = 1; i < N; i++) buf[i] = 0.5 * (buf[i] + buf[i - 1]);
    const off = Math.max(1, Math.round(pick * N)); for (let i = N - 1; i >= off; i--) buf[i] -= buf[i - off] * 0.6;
    const g = Math.pow(10, -3 / (decay * f)); // per period loss for the requested T60
    let idx = 0, prev = 0;
    for (let i = 0; i < out.length; i++) {
      const cur = buf[idx], nxt = buf[(idx + 1) % N];
      const v = g * ((1 - damp * 0.5) * cur + damp * 0.5 * nxt);
      out[i] += cur; buf[idx] = v * 0.999 + prev * 0.001; prev = v; idx = (idx + 1) % N;
    }
    // KS pitch is quantised to whole samples; good enough below ~2 kHz at 44.1 kHz+
  }
  const lenFor = (t, max) => Math.min(max, Math.max(0.4, t));

  const STRUCK = {
    piano: { label: "Grand piano", range: [21, 108], release: 0.09, gen(m, vel, sr, tone) {
      const f0 = hz(m), T1 = clamp(16 * Math.pow(2, -(m - 21) / 15), 1.1, 16), len = lenFor(T1 * 0.55, m < 48 ? 5 : 3.5);
      const out = new Float32Array(Math.floor(len * sr)), B = 0.00006 * Math.pow(2, (m - 21) / 20);
      const bright = 0.75 + 0.55 * (1 - vel) - 0.35 * tone, top = 4000 + 9000 * vel * (0.6 + 0.8 * tone);
      for (let n = 1; n <= 24; n++) {
        const fn = n * f0 * Math.sqrt(1 + B * n * n); if (fn > top) break;
        const a = Math.abs(Math.sin(Math.PI * n / 7.3)) / Math.pow(n, bright) * (n === 1 ? 2 : n === 2 ? 1.3 : 1);  // hammer at ~1/7 of the string; soundboard favours the low partials
        const t60 = T1 / (1 + (n - 1) * 0.35 + fn / 2500);
        const det = 1 + (0.4 + 0.6 * Math.random()) * 0.0006;                  // two strings, slightly apart: beating
        partial(out, sr, fn, a * 0.5, t60, { mixSlow: 0.3, slow: 3.5, phase: n });
        partial(out, sr, fn * det, a * 0.5, t60 * 1.1, { mixSlow: 0.3, slow: 3.5, phase: n * 2.1 });
      }
      noiseBurst(out, sr, 0.12 * vel, 12, clamp(f0 * 6, 600, 5000), m * 31); // hammer thump
      return out;
    } },
    epiano: { label: "Electric piano", range: [28, 103], release: 0.12, gen(m, vel, sr, tone) {
      const f0 = hz(m), T = clamp(7 * Math.pow(2, -(m - 28) / 22), 1.2, 7), len = lenFor(T * 0.6, 4), out = new Float32Array(Math.floor(len * sr));
      const I0 = (0.6 + 2.6 * vel) * (0.6 + 0.8 * tone), w = (2 * Math.PI * f0) / sr, wb = w * 14.3, dI = Math.exp(-1 / (0.18 * sr)), dA = Math.exp(-6.91 / (T * sr)), dB = Math.exp(-1 / (0.03 * sr));
      let I = I0, A = 1, Bk = 0.25 * vel;
      for (let i = 0; i < out.length; i++) {           // tine: FM with a decaying index, plus a short metallic "bark"
        out[i] = A * Math.sin(w * i + I * Math.sin(w * i)) * 0.6 + Bk * Math.sin(wb * i);
        I = I * dI + 0.35 * (1 - dI); A *= dA; Bk *= dB;
      }
      return out;
    } },
    marimba: { label: "Marimba", range: [45, 96], release: 0.25, gen(m, vel, sr, tone) {
      const f0 = hz(m), T = clamp(1.6 * Math.pow(2, -(m - 45) / 18), 0.25, 1.6), out = new Float32Array(Math.floor(lenFor(T, 2) * sr));
      partial(out, sr, f0, 0.8, T); partial(out, sr, f0 * 3.99, 0.25 * (0.5 + tone), T * 0.3); partial(out, sr, f0 * 9.2, 0.08 * vel * (0.5 + tone), T * 0.12);
      noiseBurst(out, sr, 0.08 * vel, 6, 2500, m); return out;
    } },
    vibes: { label: "Vibraphone", range: [53, 89], release: 0.6, gen(m, vel, sr, tone) {
      const f0 = hz(m), T = clamp(5 * Math.pow(2, -(m - 53) / 30), 2, 5), out = new Float32Array(Math.floor(lenFor(T * 0.8, 4) * sr));
      const o = { trem: 0.35, tremHz: 5.5 };
      partial(out, sr, f0, 0.7, T, o); partial(out, sr, f0 * 4, 0.2 * (0.5 + tone), T * 0.35, o); partial(out, sr, f0 * 10, 0.05 * vel, T * 0.1, o);
      noiseBurst(out, sr, 0.05 * vel, 5, 4000, m); return out;
    } },
    glock: { label: "Glockenspiel", range: [72, 108], release: 0.8, gen(m, vel, sr, tone) {
      const f0 = hz(m), out = new Float32Array(Math.floor(2.5 * sr));
      [[1, 0.7, 2.4], [2.76, 0.25, 0.9], [5.4, 0.12 * (0.5 + tone), 0.4], [8.93, 0.05, 0.2]].forEach(([r, a, t]) => partial(out, sr, f0 * r, a, t));
      noiseBurst(out, sr, 0.04 * vel, 3, 8000, m); return out;
    } },
    bells: { label: "Tubular bells", range: [48, 84], release: 1.5, gen(m, vel, sr, tone) {
      const f0 = hz(m), out = new Float32Array(Math.floor(5 * sr));
      [[1, 0.6, 5], [2, 0.3, 3.5], [2.4, 0.12, 2.6], [3, 0.18, 2], [4.2, 0.1 * (0.5 + tone), 1.2], [5.4, 0.06 * (0.5 + tone), 0.7], [0.5, 0.05, 6]]
        .forEach(([r, a, t], k) => partial(out, sr, f0 * r, a, t, { phase: k }));
      noiseBurst(out, sr, 0.05 * vel, 8, 5000, m); return out;
    } },
    kalimba: { label: "Kalimba", range: [55, 96], release: 0.3, gen(m, vel, sr, tone) {
      const f0 = hz(m), out = new Float32Array(Math.floor(2 * sr));
      partial(out, sr, f0, 0.7, 1.6); partial(out, sr, f0 * 5.4, 0.12 * (0.4 + tone), 0.15); partial(out, sr, f0 * 13.1, 0.04 * vel, 0.05);
      noiseBurst(out, sr, 0.1 * vel, 4, 1800, m); return out;
    } },
    steelpan: { label: "Steel pan", range: [55, 89], release: 0.3, gen(m, vel, sr, tone) {
      const f0 = hz(m), out = new Float32Array(Math.floor(2.2 * sr));
      partial(out, sr, f0, 0.55, 1.8); partial(out, sr, f0 * 2.01, 0.35 * (0.5 + tone), 1.2); partial(out, sr, f0 * 3.0, 0.15 * (0.5 + tone), 0.7); partial(out, sr, f0 * 4.03, 0.06, 0.4);
      noiseBurst(out, sr, 0.06 * vel, 5, 3000, m); return out;
    } },
    harp: { label: "Harp", range: [24, 103], release: 1.2, gen(m, vel, sr, tone) {
      const f0 = hz(m), T = clamp(8 * Math.pow(2, -(m - 24) / 20), 1, 8), out = new Float32Array(Math.floor(lenFor(T * 0.6, 5) * sr));
      karplus(out, sr, f0, { damp: 0.35 - 0.25 * tone, decay: T, bright: 0.35 + 0.4 * tone + 0.2 * vel, pick: 0.3, seed: m * 7 + 1 });
      for (let i = 0; i < out.length; i++) out[i] *= 0.6; return out;
    } },
    pizz: { label: "Pizzicato strings", range: [36, 96], release: 0.15, gen(m, vel, sr, tone) {
      const f0 = hz(m), out = new Float32Array(Math.floor(1.2 * sr));
      karplus(out, sr, f0, { damp: 0.8, decay: 0.6, bright: 0.25 + 0.3 * tone, pick: 0.2, seed: m * 3 + 5 });
      karplus(out, sr, f0 * 1.003, { damp: 0.8, decay: 0.55, bright: 0.25 + 0.3 * tone, pick: 0.23, seed: m * 5 + 9 }); // section: two players
      for (let i = 0; i < out.length; i++) out[i] *= 0.4; return out;
    } },
    upright: { label: "Upright bass", range: [28, 67], release: 0.12, gen(m, vel, sr, tone) {
      const f0 = hz(m), out = new Float32Array(Math.floor(2.4 * sr));
      karplus(out, sr, f0, { damp: 0.75 - 0.3 * tone, decay: 2.2, bright: 0.15 + 0.3 * tone + 0.15 * vel, pick: 0.12, seed: m * 11 + 3 });
      noiseBurst(out, sr, 0.15 * vel, 15, 300, m); // finger thump
      for (let i = 0; i < out.length; i++) out[i] *= 0.7; return out;
    } },
  };

  // cache: one AudioBuffer per instrument / note / velocity bucket / tone / rate (AudioBuffers are shareable between contexts)
  const cache = new Map(), MAX = 220;
  function bufferFor(ctx, name, m, vel, tone) {
    const vb = vel < 0.5 ? 0.4 : vel < 0.8 ? 0.65 : 0.95, tq = Math.round(clamp(tone, 0, 1) * 4) / 4, sr = ctx.sampleRate;
    const key = `${name}|${m}|${vb}|${tq}|${sr}`;
    let b = cache.get(key);
    if (b) { cache.delete(key); cache.set(key, b); return b; }
    const data = STRUCK[name].gen(m, vb, sr, tq);
    let pk = 0; for (const v of data) pk = Math.max(pk, Math.abs(v));
    const norm = (0.55 * (0.45 + 0.55 * vb)) / Math.max(1e-6, pk); // level follows velocity, never above ≈ −5 dBFS a note
    for (let i = 0; i < data.length; i++) data[i] *= norm;
    for (let i = 0; i < Math.min(data.length, 64); i++) data[i] *= i / 64; // no click at the start
    b = ctx.createBuffer(1, data.length, sr); b.copyToChannel(data, 0);
    cache.set(key, b); if (cache.size > MAX) cache.delete(cache.keys().next().value);
    return b;
  }

  // ---------- held instruments: live graphs ----------
  let _organWave = null;
  function organWave(ctx, tone) { // drawbars 16' 5⅓' 8' 4' 2⅔' 2' 1⅗' 1⅓' 1' rendered as one periodic wave (harmonics ×2 so 16' fits)
    const key = Math.round(tone * 4); ctx._organ = ctx._organ || {}; if (ctx._organ[key]) return ctx._organ[key];
    const bars = [[1, 0.8], [3, 0.8], [2, 1], [4, 0.5 + 0.3 * tone], [6, 0.2 + 0.5 * tone], [8, 0.2 + 0.5 * tone], [10, 0.4 * tone], [12, 0.4 * tone], [16, 0.5 * tone]];
    const real = new Float32Array(17), imag = new Float32Array(17); for (const [h, a] of bars) imag[h] = a;
    return (ctx._organ[key] = ctx.createPeriodicWave(real, imag));
  }
  function vibrato(ctx, when, oscs, cents, hzv, delay) {
    const l = ctx.createOscillator(), g = ctx.createGain(); l.frequency.value = hzv;
    g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(cents, when + delay + 0.3);
    l.connect(g); for (const o of oscs) g.connect(o.detune); l.start(when); return l;
  }
  function breath(ctx, dest, when, off, f, q, amp) {
    const n = ctx.createBufferSource(), len = ctx.sampleRate; ctx._noise = ctx._noise || (() => { const b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1; return b; })();
    n.buffer = ctx._noise; n.loop = true; const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = f; bp.Q.value = q;
    const g = ctx.createGain(); g.gain.value = amp; n.connect(bp).connect(g).connect(dest); n.start(when); n.stop(off); return g;
  }
  const HELD = {
    organ: { label: "Organ (drawbar + rotary)", range: [24, 96], play(ctx, out, m, when, dur, vel, s) {
      const f = hz(m), o = ctx.createOscillator(), g = ctx.createGain(); o.setPeriodicWave(organWave(ctx, s.itone ?? 0.5)); o.frequency.value = f / 2;
      const rot = ctx.createOscillator(), rg = ctx.createGain(), ag = ctx.createGain(), trem = ctx.createGain(); rot.frequency.value = 6.4; rg.gain.value = 7; ag.gain.value = 0.12; // rotary: pitch + level wobble
      rot.connect(rg).connect(o.detune); rot.connect(ag).connect(trem.gain);
      const amp = 0.18 * (0.8 + 0.2 * vel), off = when + dur;
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(amp, when + 0.006); g.gain.setValueAtTime(amp, off); g.gain.linearRampToValueAtTime(0, off + 0.03 * (s.irel ?? 1));
      o.connect(trem).connect(g).connect(out); const click = breath(ctx, out, when, when + 0.015, 2500, 0.7, 0.06 * vel);
      void click; [o, rot].forEach((x) => { x.start(when); x.stop(off + 0.1); }); return off + 0.1;
    } },
    strings: { label: "String ensemble", range: [28, 100], play(ctx, out, m, when, dur, vel, s) {
      const f = hz(m), lp = ctx.createBiquadFilter(), hp = ctx.createBiquadFilter(), g = ctx.createGain(), tone = s.itone ?? 0.5;
      lp.type = "lowpass"; lp.frequency.value = clamp(f * (3 + 7 * tone) * (0.7 + 0.5 * vel), 600, 12000); lp.Q.value = 0.5; hp.type = "highpass"; hp.frequency.value = f * 0.7;
      const oscs = [-9, -3, 4, 10].map((c) => { const o = ctx.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.value = c; o.connect(lp); return o; });
      lp.connect(hp).connect(g).connect(out);
      const atk = 0.28 * (s.iatk ?? 1), rel = 0.5 * (s.irel ?? 1), amp = 0.11 * (0.6 + 0.4 * vel), off = when + Math.max(dur, 0.05);
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(amp, when + atk); g.gain.setValueAtTime(amp, Math.max(when + atk, off)); g.gain.setTargetAtTime(0, Math.max(when + atk, off), rel / 3);
      const v = vibrato(ctx, when, oscs, 9 * (s.ivib ?? 0.6), 5.3, 0.25), stop = Math.max(when + atk, off) + rel * 2.5;
      oscs.forEach((o) => { o.start(when); o.stop(stop); }); v.stop(stop); return stop;
    } },
    brass: { label: "Brass section", range: [34, 84], play(ctx, out, m, when, dur, vel, s) {
      const f = hz(m), lp = ctx.createBiquadFilter(), g = ctx.createGain(), tone = s.itone ?? 0.5;
      lp.type = "lowpass"; lp.Q.value = 1.2;
      const oscs = [-5, 5].map((c) => { const o = ctx.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.setValueAtTime(c - 35, when); o.detune.linearRampToValueAtTime(c, when + 0.05); o.connect(lp); return o; });
      lp.connect(g).connect(out);
      const top = clamp(f * (3 + 7 * vel) * (0.6 + 0.8 * tone), 500, 10000), off = when + Math.max(dur, 0.06), rel = 0.12 * (s.irel ?? 1);
      lp.frequency.setValueAtTime(f * 1.2, when); lp.frequency.linearRampToValueAtTime(top, when + 0.06 * (s.iatk ?? 1)); lp.frequency.setTargetAtTime(top * 0.7, when + 0.1, 0.3);
      const amp = 0.14 * (0.6 + 0.4 * vel);
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(amp, when + 0.035 * (s.iatk ?? 1)); g.gain.setValueAtTime(amp, off); g.gain.setTargetAtTime(0, off, rel / 3);
      const v = vibrato(ctx, when, oscs, 6 * (s.ivib ?? 0.5), 5.5, 0.35), stop = off + rel * 3;
      oscs.forEach((o) => { o.start(when); o.stop(stop); }); v.stop(stop); return stop;
    } },
    flute: { label: "Flute", range: [60, 98], play(ctx, out, m, when, dur, vel, s) {
      const f = hz(m), g = ctx.createGain(), o1 = ctx.createOscillator(), o2 = ctx.createOscillator(), g2 = ctx.createGain();
      o1.type = "sine"; o1.frequency.value = f; o2.type = "triangle"; o2.frequency.value = f * 2; g2.gain.value = 0.12 + 0.2 * (s.itone ?? 0.5);
      o1.connect(g); o2.connect(g2).connect(g); g.connect(out);
      const atk = 0.07 * (s.iatk ?? 1), off = when + Math.max(dur, 0.05), rel = 0.1 * (s.irel ?? 1), amp = 0.2 * (0.6 + 0.4 * vel);
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(amp, when + atk); g.gain.setValueAtTime(amp, off); g.gain.setTargetAtTime(0, off, rel / 3);
      const br = breath(ctx, out, when, off + rel * 3, f * 2, 3, 0); br.gain.setValueAtTime(0.09 * vel, when); br.gain.setTargetAtTime(0.025, when + 0.05, 0.05); br.gain.setTargetAtTime(0, off, rel / 3);
      const v = vibrato(ctx, when, [o1, o2], 12 * (s.ivib ?? 0.6), 5, 0.3), stop = off + rel * 3;
      [o1, o2].forEach((o) => { o.start(when); o.stop(stop); }); v.stop(stop); return stop;
    } },
    clarinet: { label: "Clarinet", range: [50, 91], play(ctx, out, m, when, dur, vel, s) {
      const f = hz(m), o = ctx.createOscillator(), lp = ctx.createBiquadFilter(), g = ctx.createGain();
      o.type = "square"; o.frequency.value = f; lp.type = "lowpass"; lp.frequency.value = clamp(f * (2.5 + 4 * (s.itone ?? 0.5)) * (0.7 + 0.4 * vel), 400, 8000); lp.Q.value = 0.7;
      o.connect(lp).connect(g).connect(out);
      const atk = 0.04 * (s.iatk ?? 1), off = when + Math.max(dur, 0.05), rel = 0.08 * (s.irel ?? 1), amp = 0.12 * (0.6 + 0.4 * vel);
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(amp, when + atk); g.gain.setValueAtTime(amp, off); g.gain.setTargetAtTime(0, off, rel / 3);
      breath(ctx, out, when, off, f * 3, 2, 0.012 * vel);
      const v = vibrato(ctx, when, [o], 5 * (s.ivib ?? 0.3), 4.8, 0.4), stop = off + rel * 3;
      o.start(when); o.stop(stop); v.stop(stop); return stop;
    } },
    choir: { label: "Choir (aah)", range: [43, 84], play(ctx, out, m, when, dur, vel, s) {
      const f = hz(m), g = ctx.createGain(), src = ctx.createGain(), tone = s.itone ?? 0.5;
      const oscs = [-8, 0, 7].map((c) => { const o = ctx.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.value = c; o.connect(src); return o; });
      const fm = m < 60 ? [[700, 1, 8], [1150, 0.5, 10], [2600, 0.18 + 0.2 * tone, 12]] : [[850, 1, 8], [1250, 0.45, 10], [2900, 0.2 + 0.2 * tone, 12]]; // "a" formants, lower/higher voices
      for (const [fr, a, q] of fm) { const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = fr; bp.Q.value = q; const ga = ctx.createGain(); ga.gain.value = a * 2.2; src.connect(bp).connect(ga).connect(g); }
      g.connect(out);
      const atk = 0.3 * (s.iatk ?? 1), off = when + Math.max(dur, 0.05), rel = 0.4 * (s.irel ?? 1), amp = 0.16 * (0.6 + 0.4 * vel);
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(amp, when + atk); g.gain.setValueAtTime(amp, Math.max(off, when + atk)); g.gain.setTargetAtTime(0, Math.max(off, when + atk), rel / 3);
      const v = vibrato(ctx, when, oscs, 14 * (s.ivib ?? 0.5), 5.1, 0.2), stop = Math.max(off, when + atk) + rel * 2.5;
      oscs.forEach((o) => { o.start(when); o.stop(stop); }); v.stop(stop); return stop;
    } },
    sampler: { label: "Sampler (a sound from SOUNDS)", range: [0, 127], play(ctx, out, m, when, dur, vel, s) {
      const sm = s.sample, b = sm && window.PulsarSampleBuffers && window.PulsarSampleBuffers[sm.url];
      if (!b || !b.getChannelData) return when;
      const src = ctx.createBufferSource(), g = ctx.createGain(); src.buffer = b;
      src.playbackRate.value = Math.pow(2, (m - (sm.root ?? 60)) / 12);
      const atk = 0.004 * (s.iatk ?? 1), rel = 0.15 * (s.irel ?? 1), off = when + Math.max(0.03, dur), amp = 0.5 * vel * (sm.gain || 1);
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(amp, when + atk); g.gain.setValueAtTime(amp, off); g.gain.setTargetAtTime(0, off, rel / 3);
      src.connect(g).connect(out); const stop = Math.min(when + b.duration / src.playbackRate.value, off + rel * 3);
      src.start(when); src.stop(stop + 0.01); return stop;
    } },
    diva: { label: "Diva voice (ahh)", range: [55, 88], play(ctx, out, m, when, dur, vel, s) {
      // solo female "ahh": scoops up into the note, big delayed vibrato, breath — a backing-vocal line, not words
      const f = hz(m), g = ctx.createGain(), src = ctx.createGain(), tone = s.itone ?? 0.5;
      const oscs = [-4, 4].map((c) => { const o = ctx.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.setValueAtTime(c - 90 * (s.iatk ?? 1), when); o.detune.setTargetAtTime(c, when, 0.05); o.connect(src); return o; });
      const fm = m < 67 ? [[800, 1, 9], [1200, 0.55, 11], [2800, 0.25 + 0.25 * tone, 14], [3500, 0.12 * tone, 16]] : [[950, 1, 9], [1400, 0.5, 11], [2950, 0.3 + 0.25 * tone, 14], [3700, 0.15 * tone, 16]];
      for (const [fr, a, q] of fm) { const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = fr; bp.Q.value = q; const ga = ctx.createGain(); ga.gain.value = a * 2.4; src.connect(bp).connect(ga).connect(g); }
      g.connect(out);
      const atk = 0.09 * (s.iatk ?? 1), off = when + Math.max(dur, 0.08), rel = 0.25 * (s.irel ?? 1), amp = 0.2 * (0.6 + 0.4 * vel);
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(amp, when + atk); g.gain.setValueAtTime(amp, Math.max(off, when + atk)); g.gain.setTargetAtTime(0, Math.max(off, when + atk), rel / 3);
      breath(ctx, out, when, off + rel, 3000, 1.2, 0.012 * vel);
      const v = vibrato(ctx, when, oscs, 38 * (s.ivib ?? 0.6) / 0.6, 5.8, 0.35), stop = Math.max(off, when + atk) + rel * 2.5;
      oscs.forEach((o) => { o.start(when); o.stop(stop); }); v.stop(stop); return stop;
    } },
    malevox: { label: "Male ooh", range: [38, 67], play(ctx, out, m, when, dur, vel, s) {
      const f = hz(m), g = ctx.createGain(), src = ctx.createGain(), tone = s.itone ?? 0.5;
      const oscs = [-6, 0, 6].map((c) => { const o = ctx.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.value = c; o.connect(src); return o; });
      for (const [fr, a, q] of [[320, 1, 7], [800, 0.45, 9], [2300, 0.08 + 0.15 * tone, 12]]) { const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = fr; bp.Q.value = q; const ga = ctx.createGain(); ga.gain.value = a * 2.6; src.connect(bp).connect(ga).connect(g); }
      g.connect(out);
      const atk = 0.2 * (s.iatk ?? 1), off = when + Math.max(dur, 0.05), rel = 0.35 * (s.irel ?? 1), amp = 0.2 * (0.6 + 0.4 * vel);
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(amp, when + atk); g.gain.setValueAtTime(amp, Math.max(off, when + atk)); g.gain.setTargetAtTime(0, Math.max(off, when + atk), rel / 3);
      const v = vibrato(ctx, when, oscs, 10 * (s.ivib ?? 0.5), 5, 0.3), stop = Math.max(off, when + atk) + rel * 2.5;
      oscs.forEach((o) => { o.start(when); o.stop(stop); }); v.stop(stop); return stop;
    } },
    whisper: { label: "Whisper voices", range: [48, 84], play(ctx, out, m, when, dur, vel, s) {
      // breath only, shaped by vowel formants and a faint pitched core: an eerie, airy layer
      const f = hz(m), g = ctx.createGain(), off = when + Math.max(dur, 0.05), rel = 0.4 * (s.irel ?? 1), atk = 0.15 * (s.iatk ?? 1);
      for (const [fr, q, a] of [[700, 6, 0.7], [1150, 8, 0.5], [2600, 10, 0.35 + 0.3 * (s.itone ?? 0.5)]]) breath(ctx, g, when, off + rel * 3, fr, q, a);
      const core = ctx.createOscillator(), cg = ctx.createGain(); core.type = "sine"; core.frequency.value = f; cg.gain.value = 0.25; core.connect(cg).connect(g);
      g.connect(out); const amp = 0.5 * (0.6 + 0.4 * vel);
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(amp, when + atk); g.gain.setValueAtTime(amp, Math.max(off, when + atk)); g.gain.setTargetAtTime(0, Math.max(off, when + atk), rel / 3);
      const stop = Math.max(off, when + atk) + rel * 3; core.start(when); core.stop(stop); return stop;
    } },
  };

  const LIST = { ...Object.fromEntries(Object.entries(STRUCK).map(([k, v]) => [k, { label: v.label, range: v.range, held: false }])), ...Object.fromEntries(Object.entries(HELD).map(([k, v]) => [k, { label: v.label, range: v.range, held: true }])) };
  // which part each instrument naturally plays (for generators and "+ Instrument")
  const ROLE = { sampler: "lead", piano: "chords", epiano: "chords", organ: "chords", strings: "chords", choir: "chords", harp: "chords", pizz: "chords",
    upright: "bass", diva: "lead", malevox: "chords", whisper: "chords", flute: "lead", clarinet: "lead", brass: "lead", vibes: "lead", marimba: "lead", glock: "lead", bells: "lead", kalimba: "lead", steelpan: "lead" };

  /** Play one note. Returns the time the voice is silent. */
  function play(ctx, out, s, note, when, dur, accent, voiceGain = 1) {
    const name = s.instrument, vel = clamp((accent ? 0.95 : 0.7) * (s.ivel ?? 1), 0.2, 1);
    const r = LIST[name].range; let m = Math.round(note);
    while (m < r[0]) m += 12; while (m > r[1]) m -= 12; // fold into the instrument's real range
    const LEVEL = { diva: 1.3, malevox: 1.2, whisper: 1.4, piano: 1.8, choir: 1.6, clarinet: 1.5, flute: 1.3, organ: 1.25, brass: 1.2, epiano: 1.25, pizz: 1.1, vibes: 0.8, glock: 0.8, bells: 0.85, kalimba: 0.9 }; // even out loudness between instruments
    const vg = ctx.createGain(); vg.gain.value = voiceGain * (LEVEL[name] || 1);
    const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    if (pan) { pan.pan.value = clamp(((m - 64) / 44) * 0.5 * (s.ispread ?? 1), -0.6, 0.6); vg.connect(pan).connect(out); } else vg.connect(out);
    if (HELD[name]) return HELD[name].play(ctx, vg, m, when, dur, vel, s);
    const def = STRUCK[name], b = bufferFor(ctx, name, m, vel, s.itone ?? 0.5);
    const src = ctx.createBufferSource(), g = ctx.createGain(); src.buffer = b; src.connect(g).connect(vg);
    const off = when + Math.max(0.03, dur), rel = def.release * (s.irel ?? 1) * (name === "piano" && m > 88 ? 8 : 1); // top piano octave has no dampers
    g.gain.setValueAtTime(1, when); g.gain.setValueAtTime(1, off); g.gain.setTargetAtTime(0, off, rel);
    const stop = Math.min(when + b.duration, off + rel * 7);
    src.start(when); src.stop(stop); return stop;
  }
  /** Pre-render the buffers a project will need (spreads the work out so playback doesn't hitch). */
  function warm(ctx, project) {
    const jobs = [];
    for (const t of project.tracks) {
      const s = t.devices && t.devices.synth; if (!s || !STRUCK[s.instrument]) continue;
      const r = LIST[s.instrument].range, seen = new Set();
      for (const c of t.clips) for (const n of (c.pattern && c.pattern.notes) || []) {
        let m = Math.round(n.note); while (m < r[0]) m += 12; while (m > r[1]) m -= 12;
        const vel = clamp((n.accent ? 0.95 : 0.7) * (s.ivel ?? 1), 0.2, 1), k = m + "|" + vel;
        if (!seen.has(k)) { seen.add(k); jobs.push(() => bufferFor(ctx, s.instrument, m, vel, s.itone ?? 0.5)); }
      }
    }
    const step = () => { const t0 = performance.now(); while (jobs.length && performance.now() - t0 < 12) jobs.shift()(); if (jobs.length) setTimeout(step, 0); };
    if (jobs.length) setTimeout(step, 0);
    return jobs.length;
  }
  const PARAMS = [["itone", "TONE", 0, 1, 0.5, ""], ["ivel", "VELOCITY", 0.3, 1.3, 1, ""], ["irel", "RELEASE", 0.2, 4, 1, "", "log"], ["iatk", "ATTACK", 0.2, 4, 1, "", "log"], ["ivib", "VIBRATO", 0, 1.5, 0.5, ""], ["ispread", "SPREAD", 0, 1.5, 1, ""]];

  window.PulsarInstruments = { LIST, ROLE, PARAMS, play, warm, bufferFor };
})();
