"""Voice Lab: record a dataset of your own voice, check it, and train a voice
model on it (RVC, through an Applio install) so ACE vocals can be re-sung in
your voice.

Dataset layout: output/_voice/<profile>/takes/*.wav (mono, 16-bit, 48 kHz),
plus profile.json (range, notes). Training runs Applio's core.py as a
background process; its log is output/_voice/<profile>/train.log.

Flags match the Applio desktop app 1.1.1 CLI (click: --model-name, --dataset-path,
--sample-rate ...), read from the installed bundle; not yet run end to end. If a step fails, train.log shows Applio's own
error and the exact command that was run.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

import numpy as np

import levels

NAME_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")


def root(output: Path, profile: str) -> Path:
    if not NAME_RE.match(profile or ""):
        raise ValueError("profile names are letters, digits, - and _")
    p = output / "_voice" / profile
    (p / "takes").mkdir(parents=True, exist_ok=True)
    return p


def save_take(output, profile, raw: bytes, label: str):
    p = root(output, profile)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    safe = re.sub(r"[^\w-]+", "-", label or "take")[:40].strip("-") or "take"
    tmp = p / f"_in-{stamp}.wav"
    tmp.write_bytes(raw)
    try:
        sr, x = levels.read(tmp)
    finally:
        tmp.unlink(missing_ok=True)
    x = x.mean(axis=1) if x.ndim == 2 else x
    x = x - x.mean()
    rep = take_report(x, sr)
    name = f"{stamp}-{safe}.wav"
    levels._write_wav(p / "takes" / name, x[:, None], sr, 16)
    return {"file": name, **rep}


def _pitch_track(x, sr):
    """Coarse f0 per 20 ms with an autocorrelation estimate (enough for range and stability)."""
    hop, win = int(sr * 0.02), int(sr * 0.04)
    out = []
    for i in range(0, len(x) - win, hop):
        f = x[i:i + win]
        if np.sqrt(np.mean(f ** 2)) < 0.01:
            continue
        f = f - f.mean()
        ac = np.correlate(f, f, "full")[win - 1:]
        lo, hi = int(sr / 1000), int(sr / 70)
        if hi >= len(ac):
            continue
        k = lo + int(np.argmax(ac[lo:hi]))
        if ac[k] / (ac[0] + 1e-12) > 0.5:
            out.append(69 + 12 * np.log2(sr / k / 440))
    return np.array(out)


def take_report(x, sr):
    peak = float(np.abs(x).max()) if len(x) else 0.0
    frames = x[: len(x) // 1024 * 1024].reshape(-1, 1024) if len(x) >= 1024 else x[None, :]
    rms = np.sqrt((frames ** 2).mean(axis=1) + 1e-12)
    db = 20 * np.log10(rms)
    noise = float(np.percentile(db, 10)) if len(db) else -99
    voiced = float((db > noise + 15).mean()) if len(db) else 0
    p = _pitch_track(x, sr)
    issues = []
    if peak > 0.98:
        issues.append("clipped: move back from the mic or turn the input down")
    if peak < 0.1:
        issues.append("very quiet: move closer or turn the input up")
    if noise > -50:
        issues.append(f"noisy room (floor {noise:.0f} dB): turn off fans/AC, record somewhere softer")
    if voiced < 0.3:
        issues.append("mostly silence")
    return {"seconds": round(len(x) / sr, 1), "peak_db": round(20 * np.log10(max(peak, 1e-9)), 1), "noise_db": round(noise, 1),
            "voiced": round(voiced, 2), "low": round(float(np.percentile(p, 5)), 1) if len(p) > 10 else None,
            "high": round(float(np.percentile(p, 95)), 1) if len(p) > 10 else None, "issues": issues}


def dataset(output, profile):
    p = root(output, profile)
    takes, total, lows, highs = [], 0.0, [], []
    for f in sorted((p / "takes").glob("*.wav")):
        try:
            sr, x = levels.read(f)
            r = take_report(x[:, 0], sr)
        except Exception as e:  # unreadable file
            r = {"seconds": 0, "issues": [f"unreadable: {e}"]}
        takes.append({"file": f.name, **r})
        total += r.get("seconds") or 0
        if r.get("low") is not None:
            lows.append(r["low"]); highs.append(r["high"])
    ready = total >= 600
    return {"profile": profile, "takes": takes, "minutes": round(total / 60, 1), "ready": ready,
            "advice": "Ready to train (10+ minutes)." if ready else f"Record about {max(0, (600 - total) / 60):.0f} more minutes; 10–30 minutes of clean singing trains best.",
            "range": {"low": round(min(lows), 1), "high": round(max(highs), 1)} if lows else None,
            "trainer": doctor(), "status": train_status(output, profile)}


def delete_take(output, profile, name):
    if not re.match(r"^[\w.-]{1,120}\.wav$", name):
        raise ValueError("bad take name")
    f = root(output, profile) / "takes" / name
    trash = root(output, profile) / "_deleted"; trash.mkdir(exist_ok=True)
    if f.exists():
        shutil.move(str(f), str(trash / name))  # recoverable, not destroyed


# ---------------------------------------------------------------------------
# Training (RVC through Applio)
# ---------------------------------------------------------------------------
def find_applio():
    """Locate Applio: its code (core.py) and the Python environment it set up.

    The Applio desktop app (1.x) keeps its code read-only inside the app bundle and builds a
    Python env with uv on first launch in ~/Library/Application Support/Applio. A git checkout
    (~/Applio) has both in one folder. Override with APPLIO_DIR (code) / APPLIO_PYTHON."""
    home = Path.home()
    code = None
    for c in [os.environ.get("APPLIO_DIR"), "/Applications/Applio.app/Contents/Resources/app",
              str(home / "Applications" / "Applio.app" / "Contents" / "Resources" / "app"), str(home / "Applio"), str(home / "Documents" / "Applio")]:
        if c and (Path(c) / "core.py").exists():
            code = Path(c); break
    if not code:
        return None
    pys = [os.environ.get("APPLIO_PYTHON")] + [str(code / v / "bin" / "python") for v in (".venv", "env", "venv")]
    store = home / "Library" / "Application Support" / "Applio"
    pys += [str(store / ".venv" / "bin" / "python")]
    if store.exists():
        pys += sorted(str(p) for p in store.glob("*/.venv/bin/python")) + sorted(str(p) for p in store.glob("*/*/.venv/bin/python"))
    py = next((p for p in pys if p and Path(p).exists()), None)
    if not py:
        return {"dir": str(code), "python": None, "ok": False,
                "problem": "Applio is installed but its Python environment isn't set up yet: open Applio once and let it finish installing, then restart Pulsar."}
    data = Path(py).parent.parent.parent  # the folder that holds .venv
    if data == code.parent and (code / ".venv").exists():
        data = code
    return {"dir": str(code), "python": py, "data": str(data), "ok": True}


_doctor = {}


def doctor():
    """One-time check that Applio's Python runs and can see torch / Apple GPU (cached)."""
    app = find_applio()
    if not app or not app.get("ok"):
        return app
    key = app["python"]
    if key not in _doctor:
        try:
            r = subprocess.run([app["python"], "-c", "import torch,sys;print(sys.version.split()[0], torch.__version__, 'mps' if torch.backends.mps.is_available() else 'cpu')"],
                               capture_output=True, text=True, timeout=120, env=_env(app, None))
            _doctor[key] = r.stdout.strip() if r.returncode == 0 else "error: " + (r.stderr or r.stdout)[-300:]
        except Exception as e:
            _doctor[key] = f"error: {e}"
    return {**app, "check": _doctor[key]}


def _env(app, logs_dir):
    env = dict(os.environ)
    env.update({"APPLIO_ROOT": app.get("data") or app["dir"], "APPLIO_CODE_ROOT": app["dir"], "PYTHONUNBUFFERED": "1",
                "PYTORCH_ENABLE_MPS_FALLBACK": "1"})
    if logs_dir:
        env["APPLIO_LOGS_DIR"] = str(logs_dir)
    return env


_jobs = {}


def train_status(output, profile):
    p = output / "_voice" / profile
    log = p / "train.log"
    job = _jobs.get(profile)
    tail = log.read_text(errors="replace")[-3000:] if log.exists() else ""
    model = next(iter(sorted((p / "model").glob("*.pth"))), None) if (p / "model").exists() else None
    return {"running": bool(job and job.is_alive()), "log": tail, "model": model.name if model else None}


def train(output, profile, epochs=200, sr_model=40000):
    app = find_applio()
    if not app:
        raise RuntimeError("Applio isn't installed (looked in /Applications/Applio.app and ~/Applio). Set APPLIO_DIR if it's elsewhere.")
    if not app.get("ok"):
        raise RuntimeError(app["problem"])
    if _jobs.get(profile) and _jobs[profile].is_alive():
        raise RuntimeError("training is already running")
    p = root(output, profile)
    takes = list((p / "takes").glob("*.wav"))
    if not takes:
        raise RuntimeError("record some takes first")
    name = f"pulsar-{profile}"
    logs = p / "applio-logs"; logs.mkdir(exist_ok=True)
    sr = str(sr_model)
    steps = [
        ["preprocess", "--model-name", name, "--dataset-path", str(p / "takes"), "--sample-rate", sr, "--cut-preprocess", "Automatic"],
        ["extract", "--model-name", name, "--f0-method", "rmvpe", "--sample-rate", sr],
        ["train", "--model-name", name, "--sample-rate", sr, "--total-epoch", str(int(epochs)), "--save-every-epoch", "25",
         "--batch-size", "8", "--pretrained", "--save-only-latest"],
        ["index", "--model-name", name],
    ]

    def run():
        log = open(p / "train.log", "w")
        try:
            log.write(f"Applio code: {app['dir']}\nPython: {app['python']}\nData: {app.get('data')}\nModels go to: {logs}\n"); log.flush()
            for st in steps:
                cmd = [app["python"], str(Path(app["dir"]) / "core.py"), *st]
                log.write(f"\n$ {' '.join(cmd)}\n"); log.flush()
                r = subprocess.run(cmd, cwd=app.get("data") or app["dir"], stdout=log, stderr=subprocess.STDOUT, env=_env(app, logs))
                if r.returncode != 0:
                    log.write(f"\n!! step '{st[0]}' failed (exit {r.returncode}); Applio's message is above\n"); return
            out = p / "model"; out.mkdir(exist_ok=True)
            mdir = logs / name
            pths = sorted([f for f in mdir.rglob("*.pth") if not f.name.startswith(("G_", "D_"))], key=lambda f: f.stat().st_mtime)
            idx = sorted(mdir.rglob("*.index"), key=lambda f: f.stat().st_mtime)
            if pths:
                shutil.copy2(pths[-1], out / f"{name}.pth")
            if idx:
                shutil.copy2(idx[-1], out / f"{name}.index")
            log.write(f"\n== done: {'model saved to ' + str(out) if pths else 'no model .pth found in ' + str(mdir)}\n")
        finally:
            log.close()

    t = threading.Thread(target=run, daemon=True); t.start(); _jobs[profile] = t
    return {"started": True, "steps": [s[0] for s in steps], "applio": app["dir"]}


def convert(output, profile, in_path: Path, out_path: Path, pitch=0):
    app = find_applio()
    if not app or not app.get("ok"):
        raise RuntimeError((app or {}).get("problem") or "Applio isn't installed")
    m = root(output, profile) / "model"
    pth = next(iter(m.glob("*.pth")), None) if m.exists() else None
    idx = next(iter(m.glob("*.index")), None) if m.exists() else None
    if not pth or not idx:
        raise RuntimeError("no trained model yet for this profile (needs the .pth and .index from Train)")
    cmd = [app["python"], str(Path(app["dir"]) / "core.py"), "infer", "--input-path", str(in_path), "--output-path", str(out_path),
           "--pth-path", str(pth), "--index-path", str(idx), "--pitch", str(int(pitch)), "--f0-method", "rmvpe"]
    r = subprocess.run(cmd, cwd=app.get("data") or app["dir"], capture_output=True, text=True, timeout=1800, env=_env(app, root(output, profile) / "applio-logs"))
    if r.returncode != 0 or not out_path.exists():
        raise RuntimeError((r.stderr or r.stdout or "infer failed")[-800:])
    return {"cmd": " ".join(cmd[1:])}
