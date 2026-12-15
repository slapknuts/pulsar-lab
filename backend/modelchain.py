"""Pulsar's link to Chad's own model stack (OllamaRemote).

The tier models (fast, strong, reasoning, creative, long-context) are read from
OllamaRemote's router.py every few minutes, so when the router is re-pointed at a
new model, Pulsar follows. Calls go through OllamaRemote's chat_server (port 8080,
tagged source_app="pulsar") when it's running, and straight to Ollama otherwise.

  call("strong", messages, json_mode=True)  -> text

Override: OLLAMA_REMOTE_DIR (router.py location), PULSAR_ROUTER_URL, OLLAMA_URL,
PULSAR_TIER_<NAME>=model to pin one tier.
"""
import json
import os
import re
import time
import urllib.error
import urllib.request
from pathlib import Path

REMOTE_DIR = Path(os.path.expanduser(os.environ.get("OLLAMA_REMOTE_DIR", "~/Projects/OllamaRemote")))
ROUTER_URL = os.environ.get("PULSAR_ROUTER_URL", "http://127.0.0.1:8080")
OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434")
DEFAULTS = {"fast": "bonsai-2:9b", "strong": "qwen4:35b-a3b", "reasoning": "qwen3.8:27b-mlx", "creative": "mistral-small3.2:latest",
            "longctx": "flint-1.1:40b-a2b-nvfp4", "vision": "qwen3.8:27b"}
VARS = {"fast": "FAST_MODEL", "strong": "STRONG_MODEL", "reasoning": "REASONING_MODEL", "creative": "CREATIVE_MODEL",
        "longctx": "LONG_CONTEXT_MODEL", "vision": "VISION_MODEL"}
_cache = {"t": 0, "tiers": None, "extra": {}}


def tiers():
    """{tier: model} from router.py (cached 5 min), with env pins on top."""
    if not _cache["tiers"] or time.time() - _cache["t"] > 300:
        found, extra = dict(DEFAULTS), {}
        src = REMOTE_DIR / "router.py"
        try:
            text = src.read_text()
            for tier, var in VARS.items():
                m = re.search(rf'^{var}\s*=\s*"([^"]+)"', text, re.M)
                if m:
                    found[tier] = m.group(1)
            m = re.search(r'^STRONG_THINK\s*=\s*"([^"]+)"', text, re.M)
            extra["strong_think"] = m.group(1) if m else None
            m = re.search(r"^LONG_CONTEXT_NUM_CTX\s*=\s*(\d+)", text, re.M)
            extra["longctx_ctx"] = int(m.group(1)) if m else 65536
            extra["source"] = str(src)
        except OSError:
            extra["source"] = "built-in defaults (router.py not found at " + str(src) + ")"
        for t in found:
            if os.environ.get(f"PULSAR_TIER_{t.upper()}"):
                found[t] = os.environ[f"PULSAR_TIER_{t.upper()}"]
        _cache.update(t=time.time(), tiers=found, extra=extra)
    return _cache["tiers"]


def info():
    t = tiers()
    return {"tiers": t, "source": _cache["extra"].get("source"), "router": ROUTER_URL if _router_up() else None, "ollama": OLLAMA_URL}


_up = {"t": 0, "ok": False}


def _router_up():
    if time.time() - _up["t"] < 60:
        return _up["ok"]
    try:
        with urllib.request.urlopen(ROUTER_URL + "/api/tags", timeout=2) as r:
            ok = r.status == 200
    except Exception:
        ok = False
    _up.update(t=time.time(), ok=ok)
    return ok


def call(tier, messages, json_mode=False, think=None, num_ctx=None, timeout=600, temperature=None):
    """Run one step of a chain on a tier of the user's stack. Returns (text, model, via)."""
    model = tiers().get(tier) or tier
    extra = _cache["extra"]
    if think is None and tier == "strong" and extra.get("strong_think"):
        think = extra["strong_think"]
    if num_ctx is None and tier == "longctx":
        num_ctx = extra.get("longctx_ctx", 65536)
    payload = {"model": model, "messages": messages, "keep_alive": "20m"}
    if json_mode:
        payload["format"] = "json"
    opts = {}
    if num_ctx:
        opts["num_ctx"] = int(num_ctx)
    if temperature is not None:
        opts["temperature"] = temperature
    if opts:
        payload["options"] = opts
    attempts = [think] if think is None else [think, None]  # some models refuse the think flag: retry without it
    last = None
    for th in attempts:
        p = dict(payload)
        if th is not None:
            p["think"] = th
        if _router_up():
            try:
                return _via_router(p, timeout), model, "router"
            except Exception as e:  # fall through to Ollama directly
                last = e
        try:
            return _via_ollama(p, timeout), model, "ollama"
        except urllib.error.HTTPError as e:
            last = RuntimeError(f"{model}: Ollama {e.code} {e.read().decode(errors='replace')[:200]}")
        except Exception as e:
            last = e
    raise RuntimeError(f"{tier} tier ({model}) failed: {last}")


def _via_router(p, timeout):
    body = dict(p, stream=True, source_app="pulsar")
    req = urllib.request.Request(ROUTER_URL + "/api/chat", data=json.dumps(body).encode(), headers={"Content-Type": "application/json", "X-Source-App": "pulsar"})
    out = []
    with urllib.request.urlopen(req, timeout=timeout) as r:
        for line in r:
            line = line.strip()
            if not line:
                continue
            try:
                d = json.loads(line)
            except ValueError:
                continue
            if d.get("error"):
                raise RuntimeError(str(d["error"])[:300])
            c = (d.get("message") or {}).get("content")
            if c:
                out.append(c)
    return "".join(out)


def _via_ollama(p, timeout):
    req = urllib.request.Request(OLLAMA_URL + "/api/chat", data=json.dumps(dict(p, stream=False)).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return (json.loads(r.read()).get("message") or {}).get("content", "")


def json_out(text):
    """Parse a model's JSON reply, tolerating code fences and chatter around it."""
    t = text.strip()
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", t)
    try:
        return json.loads(t)
    except ValueError:
        m = re.search(r"\{.*\}", t, re.S)
        if m:
            return json.loads(m.group(0))
        raise
