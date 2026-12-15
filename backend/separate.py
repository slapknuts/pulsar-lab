"""Demucs wrapper. Runs stem separation, normalizes paths, and rewrites every
stem as 16-bit PCM WAV so browsers (esp. Safari) decode them reliably.
"""
import os
import sys
import shutil
import subprocess
from pathlib import Path

import numpy as np
from scipy.io import wavfile

STEMS = ["vocals", "drums", "bass", "other"]
MODEL = os.environ.get("DEMUCS_MODEL", "htdemucs_ft")  # fine-tuned 4-model bag: best quality demucs ships, ~4x slower than htdemucs


def _device() -> str:
    forced = os.environ.get("DEMUCS_DEVICE")
    if forced:
        return forced
    try:
        import torch
        if torch.backends.mps.is_available():
            return "mps"
        if torch.cuda.is_available():
            return "cuda"
    except Exception:
        pass
    return "cpu"


def _run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True)


def _to_pcm16(path):
    """Rewrite a wav as 16-bit PCM in place. Safari's decodeAudioData rejects
    some float/24-bit wavs that Demucs can emit; this makes them universal."""
    sr, data = wavfile.read(str(path))
    if data.dtype == np.int16:
        return
    x = data.astype(np.float64)
    if np.issubdtype(data.dtype, np.integer):
        x = x / float(np.iinfo(data.dtype).max)
    x = np.clip(x, -1.0, 1.0)
    wavfile.write(str(path), sr, (x * 32767).astype(np.int16))


def separate_stems(in_path, out_dir):
    in_path = Path(in_path)
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    work = out_dir / "_demucs"
    if work.exists():
        shutil.rmtree(work)

    device = _device()
    cmd = [sys.executable, "-m", "demucs", "-n", MODEL,
           "--device", device, "-o", str(work), str(in_path)]
    proc = _run(cmd)
    if proc.returncode != 0 and device != "cpu":
        cmd[cmd.index(device)] = "cpu"
        proc = _run(cmd)
    if proc.returncode != 0:
        tail = (proc.stderr or "").strip()[-600:]
        raise RuntimeError(tail or "demucs returned non-zero")

    model_dir = work / MODEL
    subdirs = [p for p in model_dir.iterdir() if p.is_dir()] if model_dir.exists() else []
    if not subdirs:
        raise RuntimeError("demucs produced no output folder")
    track_dir = subdirs[0]

    produced = {}
    for stem in STEMS:
        src = track_dir / f"{stem}.wav"
        if src.exists():
            dst = out_dir / f"{stem}.wav"
            shutil.move(str(src), str(dst))
            try:
                _to_pcm16(dst)
            except Exception:
                pass  # if normalization fails, keep original file
            produced[stem] = str(dst)

    shutil.rmtree(work, ignore_errors=True)
    if not produced:
        raise RuntimeError("no stems matched expected names")
    return produced
