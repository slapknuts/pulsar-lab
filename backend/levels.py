"""Level doctor: measure an audio file and repair clipping / over-amped audio.

repair(in_path, out_path) does, per channel:
  1. finds clipped runs: 2+ consecutive samples stuck at the file's ceiling (flat tops),
  2. rebuilds each run's lost peak with a cubic spline through the good samples
     around it (classic interpolation declipping; runs longer than MAX_RUN are
     left to the limiter, a spline over that many samples would invent a shape),
  3. brings an over-amped file down: loudness to TARGET_RMS_DB when it is hotter,
  4. soft-limits so the rebuilt peaks land under CEILING_DB without new clipping.
Pure numpy/scipy; writes 16-bit PCM WAV like the rest of Pulsar Lab.
"""
import numpy as np
from scipy.interpolate import CubicSpline
from scipy.io import wavfile

MAX_RUN = 48            # samples (~1 ms at 48 kHz): longer flat tops can't be rebuilt honestly
MAX_OVERSHOOT = 2.0     # a rebuilt peak is at most this many times the clip level (+6 dB)
CONTEXT = 8             # good samples on each side for the spline
TARGET_RMS_DB = -14.0   # only applied when the file is louder than this
CEILING_DB = -1.0


def _db(x):
    return float(20 * np.log10(max(float(x), 1e-9)))


def read(path):
    sr, data = wavfile.read(str(path))
    x = data.astype(np.float64)
    if np.issubdtype(data.dtype, np.integer):
        x /= float(np.iinfo(data.dtype).max)
    if x.ndim == 1:
        x = x[:, None]
    return sr, x


def runs_at_ceiling(ch, ceiling):
    """(start, end) of runs of 2+ samples at or above `ceiling` in magnitude (end exclusive)."""
    hot = np.abs(ch) >= ceiling
    if not hot.any():
        return []
    edges = np.diff(np.concatenate(([0], hot.view(np.int8), [0])))
    starts, ends = np.where(edges == 1)[0], np.where(edges == -1)[0]
    keep = (ends - starts) >= 2
    return list(zip(starts[keep], ends[keep]))


def measure(x, sr=None):
    """Peak / RMS / crest in dB, and how much of it sits clipped at the ceiling."""
    peak = float(np.max(np.abs(x))) if x.size else 0.0
    rms = float(np.sqrt(np.mean(x ** 2))) if x.size else 0.0
    ceiling = peak * 0.999
    clipped_runs = clipped = 0
    if peak > 0.5:  # a file far under full scale can still have flat tops at its own ceiling
        for c in range(x.shape[1]):
            r = runs_at_ceiling(x[:, c], ceiling)
            clipped_runs += len(r)
            clipped += int(sum(e - s for s, e in r))
    return {
        "peak_db": round(_db(peak), 2), "rms_db": round(_db(rms), 2), "crest_db": round(_db(peak) - _db(rms), 2),
        "clipped_runs": clipped_runs, "clipped_samples": clipped,
        "clipped_pct": round(100.0 * clipped / max(1, x.size), 4),
        "dc_offset": round(float(np.mean(x)), 5) if x.size else 0.0,
    }


def declip_channel(ch):
    peak = float(np.max(np.abs(ch)))
    if peak <= 0.5:
        return ch, 0
    out = ch.copy()
    fixed = 0
    for s, e in runs_at_ceiling(ch, peak * 0.999):
        if e - s > MAX_RUN or s < CONTEXT or e + CONTEXT > len(ch):
            continue
        idx = np.r_[s - CONTEXT:s, e:e + CONTEXT]
        spline = CubicSpline(idx, ch[idx])
        fill = spline(np.arange(s, e))
        sign = np.sign(ch[s:e].mean()) or 1.0
        # only ever push the flat top outward: the rebuilt peak can't be smaller than the clipped value
        mag = np.minimum(np.abs(fill), np.abs(ch[s:e]) * MAX_OVERSHOOT)
        out[s:e] = sign * np.maximum(mag, np.abs(ch[s:e]))
        fixed += 1
    return out, fixed


def soft_limit(x, ceiling_db=CEILING_DB):
    """Gentle tanh knee above 3 dB under the ceiling; nothing reaches the ceiling."""
    c = 10 ** (ceiling_db / 20)
    knee = c * 0.7
    a = np.abs(x)
    over = a > knee
    y = x.copy()
    y[over] = np.sign(x[over]) * (knee + (c - knee) * np.tanh((a[over] - knee) / (c - knee)))
    return y


def repair(in_path, out_path):
    sr, x = read(in_path)
    before = measure(x)
    runs = 0
    x = x - np.mean(x, axis=0)  # DC offset eats headroom
    for c in range(x.shape[1]):
        x[:, c], n = declip_channel(x[:, c])
        runs += n
    rms_db = _db(np.sqrt(np.mean(x ** 2)))
    gain_db = min(0.0, TARGET_RMS_DB - rms_db)  # turn down an over-amped file, never up
    x *= 10 ** (gain_db / 20)
    peak = float(np.max(np.abs(x)))
    ceiling = 10 ** (CEILING_DB / 20)
    if peak > ceiling * 1.4:  # rebuilt peaks far over: scale first, then limit the rest
        x *= (ceiling * 1.4) / peak
    x = soft_limit(x)
    after = measure(x)
    data = (np.clip(x, -1, 1) * 32767).astype(np.int16)
    wavfile.write(str(out_path), sr, data if data.shape[1] > 1 else data[:, 0])
    return {"before": before, "after": after, "rebuilt_runs": runs, "gain_db": round(gain_db, 2)}


# ---------------- vocal clean-up (for vocals pulled out of a mix by Demucs) ----------------
from scipy.signal import stft, istft
from scipy.ndimage import median_filter, uniform_filter1d


def clean_vocal(in_path, out_path, strength=1.0):
    """Take the separation residue out of an isolated vocal and tame it for a mix:
      - spectral gate: each frequency's floor (the bleed and 'watery' residue that's there all the time) is
        estimated from its quiet frames and subtracted with a smoothed soft mask, so between phrases the
        instruments' ghosts drop away and the voice keeps its body;
      - phrase gate: frames far below the voice's level are pulled down further;
      - rumble out below 80 Hz;
      - de-esser: when 5-10 kHz dominates a frame (an 's' or 't'), that band comes down by up to 7 dB.
    The level of the voice itself is kept (RMS of the loud part matched to the original)."""
    sr, x = read(in_path)
    before = measure(x)
    out = np.zeros_like(x)
    nper, hop = 2048, 512
    for c in range(x.shape[1]):
        f, t, Z = stft(x[:, c], fs=sr, nperseg=nper, noverlap=nper - hop, boundary="even")
        mag = np.abs(Z) + 1e-12
        floor = np.percentile(mag, 25, axis=1, keepdims=True)                # per-bin floor: what's always there
        gain = np.clip((mag - 1.8 * strength * floor) / mag, 0.06, 1.0)       # soft spectral subtraction
        gain = median_filter(gain, size=(3, 5))                              # no 'musical noise' twinkles
        frame_db = 10 * np.log10(np.mean(mag ** 2, axis=0) + 1e-20)
        loud = np.percentile(frame_db, 90)
        quiet = frame_db < loud - 38                                          # between phrases
        gain[:, quiet] *= 0.25
        gain[f < 80, :] = 0.0                                                 # rumble
        band = (f >= 5000) & (f <= 10000)
        if band.any():
            ratio = np.sum(mag[band] ** 2, axis=0) / (np.sum(mag ** 2, axis=0) + 1e-20)
            duck = np.clip((ratio - 0.04) / 0.12, 0, 1) * (1 - 10 ** (-12 / 20))  # up to −12 dB when the 5–10 kHz band takes over
            gain[band, :] *= 1 - uniform_filter1d(duck, 3)[None, :]  # applied after the median smoothing so it bites
        _, y = istft(Z * gain, fs=sr, nperseg=nper, noverlap=nper - hop, boundary=True)
        out[:, c] = y[: len(x)] if len(y) >= len(x) else np.pad(y, (0, len(x) - len(y)))
    def loud_rms(a):
        frames = a[: len(a) // 1024 * 1024].reshape(-1, 1024, a.shape[1])
        e = np.sqrt(np.mean(frames ** 2, axis=(1, 2)))
        top = e[e >= np.percentile(e, 70)] if e.size else e
        return float(np.mean(top)) if top.size else 0.0
    g = loud_rms(x) / max(loud_rms(out), 1e-9)
    out *= min(g, 4.0)
    out = soft_limit(out)
    after = measure(out)
    data = (np.clip(out, -1, 1) * 32767).astype(np.int16)
    wavfile.write(str(out_path), sr, data if data.shape[1] > 1 else data[:, 0])
    return {"before": before, "after": after}


# ---------------------------------------------------------------------------
# Studio master: BS.1770 loudness normalisation + oversampled look-ahead
# true-peak limiter + TPDF dither. Takes the browser's float render (no
# limiter in it), returns a release-ready WAV.
# ---------------------------------------------------------------------------
from scipy.signal import lfilter, resample_poly
from scipy.ndimage import minimum_filter1d


def _k_coeffs(sr):
    # derivation and constants from libebur128 (MIT, Jan Kokemueller): see THIRD_PARTY.md
    f0, G, Q = 1681.974450955533, 3.999843853973347, 0.7071752369554196
    K = np.tan(np.pi * f0 / sr); Vh = 10 ** (G / 20); Vb = Vh ** 0.4996667741545416
    a0 = 1 + K / Q + K * K
    shelf = ([(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0],
             [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0])
    f0, Q = 38.13547087602444, 0.5003270373238773
    K = np.tan(np.pi * f0 / sr); a0 = 1 + K / Q + K * K
    hp = ([1, -2, 1], [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0])
    return shelf, hp


def lufs(x, sr):
    """Integrated loudness (ITU-R BS.1770-4, gated)."""
    (b1, a1), (b2, a2) = _k_coeffs(sr)
    y = lfilter(b2, a2, lfilter(b1, a1, x, axis=0), axis=0)
    e = np.concatenate([[0.0], np.cumsum((y ** 2).sum(axis=1))])
    blk, hop = int(0.4 * sr), int(0.1 * sr)
    if len(y) < blk:
        return float(-0.691 + 10 * np.log10(e[-1] / max(1, len(y)) + 1e-15))
    starts = np.arange(0, len(y) - blk + 1, hop)
    z = (e[starts + blk] - e[starts]) / blk
    L = -0.691 + 10 * np.log10(z + 1e-15)
    z = z[L > -70]
    if not len(z):
        return float("-inf")
    rel = -0.691 + 10 * np.log10(z.mean()) - 10
    z = z[-0.691 + 10 * np.log10(z) > rel]
    return float(-0.691 + 10 * np.log10(z.mean()))


def true_peak(x, os=4):
    up = resample_poly(x, os, 1, axis=0)
    return float(max(np.abs(x).max(), np.abs(up).max()))


def tp_limit(x, sr, ceiling_db=-1.0, lookahead_ms=1.5, release_ms=80.0, os=4):
    """Look-ahead brickwall limiter driven by the 4x-oversampled signal, so
    inter-sample peaks are caught too. Gain is computed at a control rate of
    `hop` samples, smoothed (attack = look-ahead, exponential release) and
    interpolated back up; the audio is delayed by the look-ahead."""
    ceil = 10 ** (ceiling_db / 20)
    n = len(x)
    up = np.abs(resample_poly(x, os, 1, axis=0)).max(axis=1)[: n * os]
    peak = up.reshape(-1, os).max(axis=1) if len(up) == n * os else np.pad(up, (0, n * os - len(up))).reshape(-1, os).max(axis=1)
    peak = np.maximum(peak, np.abs(x).max(axis=1))
    need = np.minimum(1.0, ceil / np.maximum(peak, 1e-12))          # gain each sample needs
    la = max(1, int(sr * lookahead_ms / 1000))
    # look-ahead: every sample takes the smallest gain needed within the next `la` samples
    g = minimum_filter1d(need, size=2 * la + 1, origin=0, mode="nearest")
    hop = 16
    m = int(np.ceil(n / hop))
    gc = np.pad(g, (0, m * hop - n), constant_values=1.0).reshape(m, hop).min(axis=1)
    rel = np.exp(-hop / (sr * release_ms / 1000))
    out = np.empty_like(gc)
    s = 1.0
    for i in range(m):                                               # instant attack, smooth release
        v = gc[i]
        s = v if v < s else v + (s - v) * rel
        out[i] = s
    # interpolate the control signal and smooth its corners with a short moving minimum + average
    t = (np.arange(m) + 0.5) * hop
    gain = np.interp(np.arange(n), t, out)
    gain = np.minimum(gain, g)                                       # never exceed what's needed
    k = np.ones(la) / la
    gain = np.minimum(gain, np.convolve(np.pad(gain, (la // 2, la - 1 - la // 2), mode="edge"), k, mode="valid"))
    y = x * gain[:, None]
    return y, float(20 * np.log10(max(gain.min(), 1e-9)))


def _write_wav(path, y, sr, bits):
    import struct
    ch = y.shape[1]
    if bits == 32:
        data = y.astype("<f4").tobytes(); fmt = 3
    else:
        full = 2 ** (bits - 1) - 1
        rng = np.random.default_rng(1770)
        q = y * full + (rng.random(y.shape) - rng.random(y.shape))  # TPDF ±1 LSB
        q = np.clip(np.round(q), -full - 1, full).astype(np.int32)
        fmt = 1
        if bits == 16:
            data = q.astype("<i2").tobytes()
        else:
            b = q.astype("<i4").view(np.uint8).reshape(-1, 4)[:, :3]
            data = b.tobytes()
    bps = bits // 8
    hdr = b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt " + struct.pack(
        "<IHHIIHH", 16, fmt, ch, sr, sr * ch * bps, ch * bps, bits) + b"data" + struct.pack("<I", len(data))
    if hasattr(path, "write"):  # a file-like object (e.g. BytesIO)
        path.write(hdr); path.write(data); return
    with open(path, "wb") as f:
        f.write(hdr); f.write(data)


def studio_master(in_path, out_path, target_lufs=-14.0, ceiling_db=-1.0, bits=24, sr_out=None):
    sr, x = read(in_path)
    if x.shape[1] == 1:
        x = np.repeat(x, 2, axis=1)
    x = x - x.mean(axis=0)
    if sr_out and int(sr_out) != sr:
        from math import gcd
        g = gcd(int(sr_out), sr)
        x = resample_poly(x, int(sr_out) // g, sr // g, axis=0); sr = int(sr_out)
    before = {"lufs": lufs(x, sr), "true_peak_db": _db(true_peak(x))}
    if not np.isfinite(before["lufs"]):
        raise ValueError("the render is silent")
    y = x * 10 ** ((target_lufs - before["lufs"]) / 20)
    gr = 0.0
    for _ in range(3):  # limiting lowers loudness a little; nudge up and limit again
        lim, gr = tp_limit(y, sr, ceiling_db)
        miss = target_lufs - lufs(lim, sr)
        if abs(miss) < 0.2 or miss < 0 or gr < -8:
            break
        y = y * 10 ** (min(miss, 3) / 20)
    y = lim
    tp = true_peak(y)
    if tp > 10 ** (ceiling_db / 20):  # belt and braces
        y = y * (10 ** (ceiling_db / 20) / tp) * 0.999
    _write_wav(out_path, y, sr, int(bits))
    after = {"lufs": lufs(y, sr), "true_peak_db": _db(true_peak(y)), "gain_reduction_db": gr}
    return {"sr": sr, "bits": int(bits), "target_lufs": target_lufs, "ceiling_db": ceiling_db, "before": before, "after": after,
            "seconds": round(len(y) / sr, 2)}
