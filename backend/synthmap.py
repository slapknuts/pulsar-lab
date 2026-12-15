"""Map a timbre fingerprint to a PULSAR-16 engine patch (the 'recipe').

Output keys match the engine's param schema so the patch loads directly as a
tone. No audio is referenced - only the measured descriptors.
"""
import numpy as np


def _clip(v, lo, hi):
    return float(min(hi, max(lo, v)))


def to_patch(fp):
    rich = fp["harmonic_richness"]
    flat = fp["flatness"]
    oer = fp["odd_even_ratio"]
    centroid = fp["centroid"]
    rolloff = fp["rolloff85"]
    adsr = fp["adsr"]

    # oscillator choice from harmonic character
    if fp["f0"] <= 0 or rich < 0.08:
        wave = "sine"
    elif rich < 0.25:
        wave = "triangle"
    elif oer > 1.6 and rich >= 0.25:
        wave = "square"          # strong odd harmonics
    elif rich > 1.2:
        wave = "fatsawtooth"     # very rich/broad
    else:
        wave = "sawtooth"

    detune = 10.0 if wave == "fatsawtooth" else _clip((1 - flat) * 6, 0, 8)

    cutoff = _clip(max(rolloff, centroid * 1.4), 200, 9000)
    reso = _clip(1 + (1 - flat) * 4.5, 0.5, 8)
    # percussive (fast decay, high crest) -> more filter movement
    percussive = (adsr["decay"] < 0.25) and (fp["crest"] > 4)
    eg_int = _clip((3.0 if percussive else 1.2) * (1 - flat), 0, 4)

    drive = _clip((rich - 0.5) * 0.15, 0, 0.25) if rich > 0.5 else 0.0

    return {
        "wave": wave,
        "detune": round(detune, 1),
        "ftype": "lowpass",
        "cutoff": round(cutoff, 1),
        "reso": round(reso, 2),
        "egInt": round(eg_int, 2),
        "attack": adsr["attack"],
        "decay": adsr["decay"],
        "sustain": adsr["sustain"],
        "release": adsr["release"],
        "rate": 5.0,
        "depth": 0.0,
        "drive": round(drive, 3),
        "dly": 0.0,
        "rev": 0.08,
    }
