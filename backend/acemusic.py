"""ACE Music V1 Flash client (Stage 0: generate a reference track).

Talks to the local ACE Music service (`acemusic service start`), which binds to
loopback on 23765 (or the next free port up to 23784, recorded in its
service.json). Standard library only, so it adds nothing to requirements.txt.

The point for Pulsar Lab: a song generated here is rights-clean source material
you made, so it can go straight into Demucs separation -> focus -> analysis
like any upload. With `abc` on, the model also writes the melody and chords as
an ABC score first, which is kept beside the job for later sequencer use.

Set ACE_URL to override the address (e.g. ACE_URL=http://127.0.0.1:8776).
"""
import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path

DEFAULT_PORTS = range(23765, 23785)
# Where the service records the port it took (address.rs: $XDG_CONFIG_HOME or ~/.config, then acemusic/).
SERVICE_JSON = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "acemusic" / "service.json"


class AceError(RuntimeError):
    """The ACE service refused or couldn't be reached; the message is shown to the user."""


def _get(url, timeout=5):
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return r.read()


def _is_ace(url):
    try:
        return json.loads(_get(f"{url}/api/identity", timeout=0.5)).get("service") == "acemusic"
    except (OSError, ValueError):
        return False


_found = {"url": None, "at": 0.0}


def base_url():
    """ACE_URL / ACEMUSIC_HOST, else the address the service recorded, else the first port answering as acemusic.
    Remembered for 30 s so a poll doesn't probe 20 ports every time."""
    if _found["url"] and time.monotonic() - _found["at"] < 30:
        return _found["url"]
    _found["url"], _found["at"] = _discover(), time.monotonic()
    return _found["url"]


def _discover():
    env = os.environ.get("ACE_URL") or os.environ.get("ACEMUSIC_HOST")
    if env:
        return env.rstrip("/")
    try:
        recorded = json.loads(SERVICE_JSON.read_text()).get("url")
        if recorded and _is_ace(recorded.rstrip("/")):
            return recorded.rstrip("/")
    except (OSError, ValueError):
        pass
    for port in DEFAULT_PORTS:
        if _is_ace(f"http://127.0.0.1:{port}"):
            return f"http://127.0.0.1:{port}"
    return "http://127.0.0.1:23765"


def _call(method, path, body=None, timeout=15):
    url = base_url() + path
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"} if data else {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        try:
            message = json.loads(e.read()).get("error") or e.reason
        except ValueError:
            message = e.reason
        if e.code == 503:
            message = "ACE Music is still loading its models; try again in a moment"
        raise AceError(f"ACE Music: {message}") from None
    except (urllib.error.URLError, OSError):
        _found["url"] = None  # look again next time: it may have restarted on another port
        raise AceError(
            f"ACE Music isn't answering at {url.rsplit('/api', 1)[0]}: start it with `acemusic service start` "
            "(or set ACE_URL)") from None


def info():
    """Readiness (warming / ready / failed), queue and backend, from GET /api/info."""
    return _call("GET", "/api/info")


def start(caption, lyrics="", duration=60, seed=None, bpm=None, keyscale=None, timesignature=None, abc=False, score=None):
    """Start a song; returns its session id. Generation runs in the ACE service, not here."""
    caption = (caption or "").strip()
    if not caption:
        raise ValueError("describe the track first (style, instruments, mood, tempo)")
    body = {
        "caption": caption[:2000],
        "lyrics": (lyrics or "")[:8000],
        "duration": max(5.0, min(float(duration or 60), 600.0)),
        "abc": bool(abc),
    }
    if seed not in (None, ""):
        body["seed"] = int(seed)
    if bpm not in (None, ""):
        body["bpm"] = max(30, min(int(bpm), 300))
    if keyscale:
        body["keyscale"] = str(keyscale)[:20]
    if timesignature not in (None, ""):
        body["timesignature"] = int(timesignature)
    if score:  # an ABC score to follow (a "cover" of it): ACE takes its tempo, key and chords instead of writing its own
        body["score"] = str(score)[:20000]
        body["abc"] = True
    return _call("POST", "/api/sessions", body)["id"]


def progress(sid, since=0):
    """Status plus what happened since event `since`: stage, seconds of audio ready, the score, errors."""
    data = _call("GET", f"/api/sessions/{sid}/events?since={int(since)}")
    events = data.get("events") or []
    out = {"status": data.get("status"), "next": since + len(events)}
    for ev in events:
        kind = ev.get("event")
        if kind == "metadata":
            out["plan"] = ev.get("metadata")
        elif kind in ("lm_progress", "stage_end"):
            out["stage"] = ev.get("stage")
        elif kind == "audio":
            out["audio_seconds"] = round(float(ev.get("end") or 0) / 48000.0, 1)
        elif kind == "abc_final":
            out["abc"] = ev.get("text")
        elif kind in ("warning", "error"):
            out.setdefault("messages", []).append(ev.get("message"))
    return out


def stop(sid):
    """Stop a song that is being generated; ACE keeps what it made so far."""
    return _call("POST", f"/api/sessions/{sid}/stop", {})


def score(sid):
    """The finished ABC score, if the song wrote one (read back through the events)."""
    since, found = 0, None
    while True:
        data = _call("GET", f"/api/sessions/{sid}/events?since={since}")
        events = data.get("events") or []
        for ev in events:
            if ev.get("event") == "abc_final":
                found = ev.get("text")
        if len(events) < 256:
            return found
        since += len(events)


def download_wav(sid, dest):
    """Save the finished song as WAV (48 kHz stereo, -16 LUFS)."""
    url = f"{base_url()}/api/sessions/{sid}/wav"
    try:
        with urllib.request.urlopen(url, timeout=120) as r, open(dest, "wb") as f:
            while chunk := r.read(1 << 20):
                f.write(chunk)
    except urllib.error.HTTPError as e:
        raise AceError(f"ACE Music: couldn't fetch the audio ({e.code})") from None
    except (urllib.error.URLError, OSError):
        raise AceError(f"ACE Music isn't answering at {base_url()}") from None
    return dest
