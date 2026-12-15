"""Beat-match a vocal (or any stem) to the project tempo so it never drifts.

1. Onset envelope (spectral flux) of a reference: the full mix the vocal came
   from when we have it (drums make the beat obvious), else the vocal itself.
2. Dynamic-programming beat tracker (Ellis 2007) with a strong prior at the
   project tempo, so it locks to the song's BPM rather than half/double.
3. Every detected beat is pinned to the exact grid (beat i -> T0 + i * 60/bpm)
   and the audio between beats is time-stretched (WSOLA, pitch unchanged).
   Because each beat is pinned, timing errors can't accumulate: no offset.
"""
import numpy as np
from scipy.signal import stft

import levels


def onset_env(x, sr, hop=512):
    mono = x.mean(axis=1) if x.ndim == 2 else x
    _, _, Z = stft(mono, sr, nperseg=2048, noverlap=2048 - hop, boundary=None, padded=False)
    mag = np.log1p(np.abs(Z) * 100)
    flux = np.maximum(0, np.diff(mag, axis=1)).sum(axis=0)
    flux = flux - np.convolve(flux, np.ones(16) / 16, mode="same")  # local mean removal
    flux = np.maximum(flux, 0)
    return flux / (flux.max() + 1e-9), sr / hop


def track_beats(env, fps, bpm, tightness=120.0):
    """Ellis DP beat tracker: maximise onset strength at beats + penalise deviation from the beat period."""
    period = fps * 60.0 / bpm
    n = len(env)
    score = env.copy(); back = np.full(n, -1)
    lo, hi = int(round(period * 0.5)), int(round(period * 2))
    lags = np.arange(lo, hi + 1)
    pen = -tightness * (np.log(lags / period)) ** 2
    for i in range(hi, n):
        cand = score[i - lags] + pen
        k = int(np.argmax(cand))
        score[i] = env[i] + cand[k]
        back[i] = i - lags[k]
    # end on the best score in the last period, walk back
    i = int(np.argmax(score[-int(period * 2):])) + n - int(period * 2)
    beats = []
    while i >= 0:
        beats.append(i)
        i = back[i]
    return np.array(beats[::-1]) / fps


def wsola(x, sr, src_times, dst_times, win=1024, tol=256):
    """Time-warp x so that src_times[k] lands at dst_times[k] (piecewise linear), keeping pitch."""
    hop = win // 2
    out_len = int(dst_times[-1] * sr) + win
    y = np.zeros((out_len + win, x.shape[1])); wsum = np.zeros(out_len + win)
    w = np.hanning(win)
    mono = x.mean(axis=1)
    prev_end = None
    for o in range(0, out_len, hop):
        t = o / sr
        if t < dst_times[0]:
            continue                                            # silence before the (shifted) start
        src = np.interp(t, dst_times, src_times)               # where in the input this output frame should come from
        c = int(src * sr)
        if prev_end is not None:                                # search near the target for the best continuation
            lo, hi = max(0, c - tol), min(len(x) - win, c + tol)
            if hi > lo and prev_end + win <= len(x):
                ref = mono[prev_end:prev_end + win]
                seg = mono[lo:hi + win]
                if np.abs(ref).max() > 1e-4:
                    corr = np.correlate(seg, ref, mode="valid")
                    c = lo + int(np.argmax(corr))
        if c < 0 or c + win > len(x):
            prev_end = None
            continue
        y[o:o + win] += x[c:c + win] * w[:, None]; wsum[o:o + win] += w
        prev_end = c + hop
    wsum[wsum < 1e-3] = 1
    return (y / wsum[:, None])[:out_len]


def beatmatch(in_path, out_path, bpm, ref_path=None):
    sr, x = levels.read(in_path)
    ref = x
    used_ref = False
    if ref_path:
        try:
            rsr, r = levels.read(ref_path)
            if rsr == sr and abs(len(r) - len(x)) < sr * 2:
                ref, used_ref = r, True
        except Exception:
            pass
    env, fps = onset_env(ref, sr)
    beats = track_beats(env, fps, bpm) + (2048 - 512) / sr  # flux frame index -> the moment the onset happened
    P = 60.0 / bpm
    if len(beats) < 4:
        raise ValueError("couldn't find a steady beat in this audio")
    # how far the audio's beats wander from a perfect grid started at its first beat
    ideal = beats[0] + np.arange(len(beats)) * P
    drift = beats - ideal
    detected_bpm = 60.0 / np.median(np.diff(beats))
    # pin beat i to the grid; keep the first beat where it is relative to the bar grid (nearest grid beat)
    t0 = round(beats[0] / P) * P
    dst = t0 + np.arange(len(beats)) * P
    # audio before the first beat and after the last keeps its natural speed and moves with its neighbour beat
    src_t = np.concatenate([[0.0], beats, [len(x) / sr]])
    dst_t = np.concatenate([[t0 - beats[0]], dst, [dst[-1] + (len(x) / sr - beats[-1])]])
    y = wsola(x, sr, src_t, dst_t)
    peak = np.abs(y).max()
    if peak > 0.999:
        y *= 0.999 / peak
    levels._write_wav(out_path, y, sr, 24)
    return {"beats": int(len(beats)), "detected_bpm": round(float(detected_bpm), 2), "target_bpm": bpm,
            "drift_ms_max": round(float(np.abs(drift).max() * 1000), 1), "drift_ms_end": round(float(drift[-1] * 1000), 1),
            "shift_ms": round(float((t0 - beats[0]) * 1000), 1), "reference": "full mix" if used_ref else "the track itself"}
