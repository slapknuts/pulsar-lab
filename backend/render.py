"""Render a short preview WAV from a patch - pure synthesis, zero source audio.

This is the audible proof that the output is a fresh baseline built from the
extracted recipe, not a copy of the reference.
"""
import numpy as np
from scipy.signal import lfilter
from scipy.io import wavfile


def _osc(wave, freq, t):
    ph = 2 * np.pi * freq * t
    if wave == "sine":
        return np.sin(ph)
    if wave == "triangle":
        return 2 / np.pi * np.arcsin(np.sin(ph))
    if wave == "square":
        return np.sign(np.sin(ph))
    # sawtooth
    return 2 * (t * freq - np.floor(0.5 + t * freq))


def _amp_env(p, t, sr):
    a, d, s, r = p["attack"], p["decay"], p["sustain"], p["release"]
    n = len(t)
    env = np.zeros(n)
    ai = max(1, int(a * sr))
    di = max(1, int(d * sr))
    ri = max(1, int(r * sr))
    env[:ai] = np.linspace(0, 1, ai)
    end_d = min(n, ai + di)
    env[ai:end_d] = np.linspace(1, s, end_d - ai)
    env[end_d:] = s
    if ri < n:                       # release tail
        env[-ri:] *= np.linspace(1, 0, ri)
    return env


def _rbj_lowpass(x, sr, fc, Q):
    fc = min(max(fc, 40), sr * 0.45)
    Q = min(max(Q, 0.5), 12)
    w0 = 2 * np.pi * fc / sr
    alpha = np.sin(w0) / (2 * Q)
    cosw = np.cos(w0)
    b0 = (1 - cosw) / 2
    b1 = 1 - cosw
    b2 = b0
    a0 = 1 + alpha
    a1 = -2 * cosw
    a2 = 1 - alpha
    b = np.array([b0, b1, b2]) / a0
    a = np.array([1, a1 / a0, a2 / a0])
    return lfilter(b, a, x)


def render(patch, note_hz, out_path, sr=44100, dur=1.5):
    t = np.arange(int(sr * dur)) / sr
    f = note_hz if note_hz and note_hz > 0 else 130.81  # C3 fallback
    wave = patch["wave"]

    if wave == "fatsawtooth":
        det = patch.get("detune", 10) / 100.0
        sig = sum(_osc("sawtooth", f * (1 + dd), t)
                  for dd in (-det, 0.0, det)) / 3.0
    else:
        sig = _osc(wave, f, t)

    env = _amp_env(patch, t, sr)
    sig = sig * env

    fc = patch["cutoff"] * (1 + patch.get("egInt", 0) * 0.4)
    sig = _rbj_lowpass(sig, sr, fc, patch["reso"])

    drive = patch.get("drive", 0)
    if drive > 0:
        sig = np.tanh(sig * (1 + drive * 6))

    sig = 0.9 * sig / (np.max(np.abs(sig)) + 1e-9)
    wavfile.write(str(out_path), sr, (sig * 32767).astype(np.int16))
    return str(out_path)
