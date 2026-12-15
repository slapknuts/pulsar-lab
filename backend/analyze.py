"""Analyze a focused region of a stem into a timbre fingerprint.

Pure numpy/scipy DSP - no source audio leaves this stage; only measured
descriptors continue on. That's the 'recipe, not the cake' guarantee.
"""
import numpy as np
from scipy.io import wavfile

NOTE_NAMES = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"]


def _load_mono(path):
    sr, data = wavfile.read(str(path))
    x = data.astype(np.float64)
    if x.ndim > 1:
        x = x.mean(axis=1)
    if np.issubdtype(data.dtype, np.integer):
        x = x / float(np.iinfo(data.dtype).max)
    peak = np.max(np.abs(x)) or 1.0
    return sr, x / peak


def _slice(sr, x, start, end):
    a = max(0, int((start or 0) * sr))
    b = min(len(x), int((end or len(x) / sr) * sr))
    if b - a < int(0.02 * sr):          # too short -> use whole thing
        return x
    return x[a:b]


def _f0_autocorr(x, sr, fmin=40, fmax=1000):
    x = x - np.mean(x)
    if np.max(np.abs(x)) < 1e-4:
        return 0.0
    corr = np.correlate(x, x, mode="full")[len(x) - 1:]
    d = np.diff(corr)
    pos = np.where(d > 0)[0]
    if len(pos) == 0:
        return 0.0
    start = pos[0]
    peak = np.argmax(corr[start:]) + start
    if peak <= 0:
        return 0.0
    f0 = sr / peak
    return float(f0) if fmin <= f0 <= fmax else 0.0


def _note(f0):
    if f0 <= 0:
        return None
    midi = int(round(69 + 12 * np.log2(f0 / 440.0)))
    return f"{NOTE_NAMES[midi % 12]}{midi // 12 - 1}"


def _avg_spectrum(x, sr, frame=2048, hop=1024):
    w = np.hanning(frame)
    if len(x) < frame:
        seg = np.zeros(frame)
        seg[:len(x)] = x
        mags = [np.abs(np.fft.rfft(seg * w))]
    else:
        mags = [np.abs(np.fft.rfft(x[i:i + frame] * w))
                for i in range(0, len(x) - frame, hop)]
    X = np.mean(mags, axis=0)
    freqs = np.fft.rfftfreq(frame, 1 / sr)
    return freqs, X


def _envelope(x, sr, win=0.02):
    n = max(1, int(win * sr))
    sq = np.convolve(x ** 2, np.ones(n) / n, mode="same")
    return np.sqrt(sq)


def _adsr(env, sr):
    if np.max(env) < 1e-6:
        return dict(attack=0.01, decay=0.2, sustain=0.5, release=0.3)
    peak = np.argmax(env)
    pv = env[peak]
    atk = peak / sr
    tail = env[peak:]
    floor = np.median(tail[-max(1, len(tail) // 3):])
    sustain = float(np.clip(floor / pv, 0, 1))
    below = np.where(tail <= max(floor, 0.001) * 1.5)[0]
    decay = (below[0] / sr) if len(below) else (len(tail) / sr) * 0.5
    return dict(
        attack=float(np.clip(atk, 0.001, 2)),
        decay=float(np.clip(decay, 0.01, 2)),
        sustain=sustain,
        release=float(np.clip(decay * 1.5, 0.01, 3)),
    )


def fingerprint(path, start=None, end=None):
    sr, x = _load_mono(path)
    seg = _slice(sr, x, start, end)

    f0 = _f0_autocorr(seg, sr)
    freqs, X = _avg_spectrum(seg, sr)
    Xs = X.sum() + 1e-12

    centroid = float((freqs * X).sum() / Xs)
    cum = np.cumsum(X) / Xs
    rolloff = float(freqs[np.searchsorted(cum, 0.85)]) if X.any() else 0.0
    gmean = np.exp(np.mean(np.log(X + 1e-12)))
    flatness = float(gmean / (np.mean(X) + 1e-12))   # 0 tonal .. 1 noisy

    # harmonic profile at integer multiples of f0
    odd = even = rich = 0.0
    if f0 > 0:
        h = []
        for k in range(1, 13):
            fk = k * f0
            if fk >= freqs[-1]:
                break
            idx = np.searchsorted(freqs, fk)
            h.append(float(X[max(0, min(idx, len(X) - 1))]))
        h = np.array(h) if h else np.array([1.0])
        base = h[0] + 1e-9
        rich = float(h[1:].sum() / base) if len(h) > 1 else 0.0
        odd = float(h[0::2].sum())
        even = float(h[1::2].sum())

    env = _envelope(seg, sr)
    adsr = _adsr(env, sr)
    rms = float(np.sqrt(np.mean(seg ** 2)) + 1e-12)
    crest = float(np.max(np.abs(seg)) / rms)

    return {
        "sr": sr,
        "f0": round(f0, 2),
        "note": _note(f0),
        "centroid": round(centroid, 1),
        "rolloff85": round(rolloff, 1),
        "flatness": round(flatness, 4),
        "harmonic_richness": round(rich, 3),
        "odd_even_ratio": round(odd / (even + 1e-9), 3),
        "crest": round(crest, 3),
        "adsr": {k: round(v, 4) for k, v in adsr.items()},
    }
