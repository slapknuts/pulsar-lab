"""Pulsar Lab backend.

Stage 0  GET  /ace/status           -> is the local ACE Music service ready
         POST /generate             -> start a song (ACE Music V1 Flash)
         GET  /generate/<sid>       -> progress, plan, score
         POST /generate/<sid>/separate -> fetch the song, run Stage 1 on it
         GET  /source/<id>.wav      -> the generated mix
Studio   GET  /studio, /library, /patch/<id>.json, GET|POST /projects/<name>, POST /ai/lyrics
Stage 1  POST /separate            -> stems
         GET  /stems/<id>/<name>.wav
         POST /focus                -> focus.json
Stage 2  POST /analyze {id,...}     -> fingerprint + patch + preview
         GET  /preview/<id>.wav     -> resynthesized baseline (pure synthesis)
"""
import os
import numpy as np
import io
import json
import uuid
import shutil
import subprocess
from pathlib import Path

from flask import Flask, request, jsonify, send_from_directory, abort

from separate import separate_stems, STEMS
from analyze import fingerprint
from synthmap import to_patch
from render import render
import acemusic

BASE = Path(__file__).resolve().parent.parent
FRONTEND = BASE / "frontend"
UPLOADS = BASE / "uploads"
OUTPUT = BASE / "output"
UPLOADS.mkdir(exist_ok=True)
OUTPUT.mkdir(exist_ok=True)

app = Flask(__name__, static_folder=str(FRONTEND), static_url_path="")
app.config["MAX_CONTENT_LENGTH"] = 200 * 1024 * 1024


@app.get("/")
def index():
    return send_from_directory(str(FRONTEND), "index.html")


@app.post("/separate")
def separate():
    if "file" not in request.files:
        return jsonify({"error": "no file field"}), 400
    f = request.files["file"]
    if not f.filename:
        return jsonify({"error": "empty filename"}), 400
    job = uuid.uuid4().hex[:12]
    job_dir = UPLOADS / job
    job_dir.mkdir(parents=True, exist_ok=True)
    suffix = Path(f.filename).suffix.lower() or ".wav"
    in_path = job_dir / ("input" + suffix)
    f.save(str(in_path))
    try:
        stems = separate_stems(in_path, OUTPUT / job)
    except Exception as e:
        return jsonify({"error": f"separation failed: {e}"}), 500
    return jsonify({"id": job,
                    "stems": {n: f"/stems/{job}/{n}.wav" for n in stems}})


# ---- Stage 0: generate a rights-clean reference with ACE Music V1 Flash ----

SID_OK = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")


def _sid(sid):
    if not sid or len(sid) > 80 or not set(sid) <= SID_OK:
        abort(404)
    return sid


@app.get("/ace/status")
def ace_status():
    try:
        i = acemusic.info()
    except acemusic.AceError as e:
        return jsonify({"available": False, "error": str(e)})
    return jsonify({"available": True, "url": acemusic.base_url(), "readiness": i.get("readiness"),
                    "busy": i.get("busy"), "backend": i.get("lm_backend"), "device": i.get("audio_device")})


@app.post("/generate")
def generate():
    d = request.get_json(force=True, silent=True) or {}
    try:
        sid = acemusic.start(
            caption=d.get("caption"),
            lyrics="" if d.get("instrumental", True) else d.get("lyrics", ""),
            duration=d.get("duration", 60),
            seed=d.get("seed"),
            bpm=d.get("bpm"),
            keyscale=d.get("keyscale"),
            abc=bool(d.get("score")),
            score=d.get("score_abc"),
        )
    except (acemusic.AceError, ValueError) as e:
        return jsonify({"error": str(e)}), 502 if isinstance(e, acemusic.AceError) else 400
    return jsonify({"sid": sid})


@app.get("/generate/<sid>")
def generate_progress(sid):
    try:
        return jsonify(acemusic.progress(_sid(sid), int(request.args.get("since", 0))))
    except acemusic.AceError as e:
        return jsonify({"error": str(e)}), 502


@app.post("/generate/<sid>/stop")
def generate_stop(sid):
    try:
        acemusic.stop(_sid(sid))
    except acemusic.AceError as e:
        return jsonify({"error": str(e)}), 502
    return jsonify({"stopped": True})


@app.get("/generate/<sid>/audio.wav")
def generate_audio(sid):
    """The finished song, proxied so the phone (which can't reach ACE's loopback port) can hear it."""
    sid = _sid(sid)
    cache = UPLOADS / f"ace-{sid}.wav"
    if not cache.exists():
        try:
            acemusic.download_wav(sid, cache)
        except acemusic.AceError as e:
            return jsonify({"error": str(e)}), 502
    return send_from_directory(str(UPLOADS), cache.name)


@app.post("/generate/<sid>/separate")
def generate_separate(sid):
    """Stage 1 on the generated song: same output as /separate, plus the mix and the score."""
    sid = _sid(sid)
    d = request.get_json(force=True, silent=True) or {}
    job = uuid.uuid4().hex[:12]
    job_dir = UPLOADS / job
    job_dir.mkdir(parents=True, exist_ok=True)
    in_path = job_dir / "input.wav"
    cache = UPLOADS / f"ace-{sid}.wav"
    try:
        if cache.exists():
            shutil.copyfile(cache, in_path)
        else:
            acemusic.download_wav(sid, in_path)
        abc = acemusic.score(sid)
    except acemusic.AceError as e:
        return jsonify({"error": str(e)}), 502
    out = OUTPUT / job
    out.mkdir(parents=True, exist_ok=True)
    (out / "source.json").write_text(json.dumps({"generator": "ACE Music V1 Flash", "session": sid,
                                                 "caption": d.get("caption"), "seed": d.get("seed")}, indent=2))
    if abc:
        (out / "score.abc").write_text(abc)
    try:
        stems = separate_stems(in_path, out)
    except Exception as e:
        return jsonify({"error": f"separation failed: {e}"}), 500
    return jsonify({"id": job, "source": f"/source/{job}.wav",
                    "score": f"/score/{job}.abc" if abc else None,
                    "stems": {n: f"/stems/{job}/{n}.wav" for n in stems}})


@app.get("/source/<job>.wav")
def source(job):
    d = UPLOADS / job
    if not (d / "input.wav").exists():
        abort(404)
    return send_from_directory(str(d), "input.wav")


@app.get("/score/<job>.abc")
def score_file(job):
    d = OUTPUT / job
    if not (d / "score.abc").exists():
        abort(404)
    return send_from_directory(str(d), "score.abc", mimetype="text/plain")


# ---- Studio: arrangement + rack + grooves (frontend/studio.html) ----

import re
import time as _time

PROJECTS = OUTPUT / "_projects"
NAME_OK = re.compile(r"^[\w .-]{1,60}$")


@app.get("/studio")
def studio():
    return send_from_directory(str(FRONTEND), "studio.html")


@app.get("/library")
def library():
    """Every job with stems, newest first: what the Studio's Library lists."""
    jobs = []
    for d in OUTPUT.iterdir():
        if not d.is_dir() or d.name.startswith("_"):
            continue
        stems = [n for n in STEMS if (d / f"{n}.wav").exists()]
        if not stems:
            continue
        info = {}
        for name in ("source.json", "focus.json"):
            try:
                info[name] = json.loads((d / name).read_text())
            except (OSError, ValueError):
                info[name] = {}
        focus = info["focus.json"]
        jobs.append({
            "id": d.name, "stems": stems, "mtime": d.stat().st_mtime,
            "caption": info["source.json"].get("caption"),
            "generated": bool(info["source.json"]),
            "source": f"/source/{d.name}.wav" if (UPLOADS / d.name / "input.wav").exists() else None,
            "patch": (d / "patch.json").exists(),
            "focus": f"{focus.get('stem')} {focus.get('start')}-{focus.get('end')}s" if focus.get("stem") else None,
        })
    jobs.sort(key=lambda j: j["mtime"], reverse=True)
    return jsonify({"jobs": jobs[:100]})


@app.get("/patch/<job>.json")
def patch_file(job):
    d = OUTPUT / job
    if not (d / "patch.json").exists():
        abort(404)
    return send_from_directory(str(d), "patch.json", mimetype="application/json")


@app.get("/projects")
def projects():
    PROJECTS.mkdir(exist_ok=True)
    files = sorted(PROJECTS.glob("*.json"), key=lambda f: f.stat().st_mtime, reverse=True)
    return jsonify({"projects": [f.stem for f in files]})


@app.route("/projects/<name>", methods=["GET", "POST"])
def project(name):
    if not NAME_OK.match(name) or name.startswith("."):
        return jsonify({"error": "use letters, digits, spaces, . _ - (up to 60)"}), 400
    path = PROJECTS / f"{name}.json"
    if request.method == "GET":
        if not path.exists():
            abort(404)
        return send_from_directory(str(PROJECTS), path.name, mimetype="application/json")
    data = request.get_json(force=True, silent=True)
    if not isinstance(data, dict) or not isinstance(data.get("tracks"), list):
        return jsonify({"error": "not a Studio project"}), 400
    PROJECTS.mkdir(exist_ok=True)
    data["saved"] = _time.time()
    path.write_text(json.dumps(data))
    return jsonify({"saved": True, "name": name})


# ---- level doctor: measure / repair audio files the Studio uses ----

import levels

REPAIRED = OUTPUT / "_repaired"
SRC_PATTERNS = [
    (re.compile(r"^/stems/([A-Za-z0-9_-]{1,40})/(vocals|drums|bass|other)\.wav$"), lambda m: (OUTPUT / m[1] / f"{m[2]}.wav", f"{m[1]}-{m[2]}")),
    (re.compile(r"^/source/([A-Za-z0-9_-]{1,40})\.wav$"), lambda m: (UPLOADS / m[1] / "input.wav", f"{m[1]}-mix")),
    (re.compile(r"^/generate/([A-Za-z0-9_-]{1,80})/audio\.wav$"), lambda m: (UPLOADS / f"ace-{m[1]}.wav", f"ace-{m[1]}")),
    (re.compile(r"^/repaired/([\w.-]{1,120})\.wav$"), lambda m: (REPAIRED / f"{m[1]}.wav", m[1])),
]


def _resolve(src):
    for pat, fn in SRC_PATTERNS:
        m = pat.match(src or "")
        if m:
            return fn(m)
    return None, None


@app.post("/levels/measure")
def levels_measure():
    src = (request.get_json(force=True, silent=True) or {}).get("src")
    path, _ = _resolve(src)
    if not path or not path.exists():
        return jsonify({"error": f"unknown or missing audio: {src}"}), 404
    sr, x = levels.read(path)
    return jsonify({"src": src, **levels.measure(x)})


@app.post("/levels/repair")
def levels_repair():
    src = (request.get_json(force=True, silent=True) or {}).get("src")
    path, name = _resolve(src)
    if not path or not path.exists():
        return jsonify({"error": f"unknown or missing audio: {src}"}), 404
    REPAIRED.mkdir(exist_ok=True)
    out_name = re.sub(r"(-clean)+$", "", name) + "-clean"
    try:
        report = levels.repair(path, REPAIRED / f"{out_name}.wav")
    except Exception as e:
        return jsonify({"error": f"repair failed: {e}"}), 500
    return jsonify({"src": src, "url": f"/repaired/{out_name}.wav", **report})


@app.post("/levels/vocal")
def levels_vocal():
    d = request.get_json(force=True, silent=True) or {}
    src = d.get("src")
    path, name = _resolve(src)
    if not path or not path.exists():
        return jsonify({"error": f"unknown or missing audio: {src}"}), 404
    REPAIRED.mkdir(exist_ok=True)
    out_name = re.sub(r"(-clean|-vocal)+$", "", name) + "-vocal"
    try:
        report = levels.clean_vocal(path, REPAIRED / f"{out_name}.wav", float(d.get("strength") or 1.0))
    except Exception as e:
        return jsonify({"error": f"vocal clean-up failed: {e}"}), 500
    return jsonify({"src": src, "url": f"/repaired/{out_name}.wav", **report})


MASTERS = OUTPUT / "_masters"


@app.post("/master")
def studio_master():
    """Final master: the browser posts its un-limited float render; we normalise
    to the loudness target, true-peak limit, dither and hand back a WAV."""
    q = request.args
    name = re.sub(r"[^\w.-]+", "-", q.get("name") or "pulsar")[:60].strip("-") or "pulsar"
    try:
        target = max(-24.0, min(-6.0, float(q.get("lufs", -14))))
        ceiling = max(-3.0, min(-0.1, float(q.get("ceiling", -1))))
        bits = int(q.get("bits", 24)); bits = bits if bits in (16, 24, 32) else 24
        sr_out = int(q["sr"]) if q.get("sr") else None
        if sr_out and sr_out not in (44100, 48000, 88200, 96000):
            sr_out = None
    except ValueError:
        return jsonify({"error": "bad parameters"}), 400
    raw = request.get_data(cache=False)
    if len(raw) < 64 or raw[:4] != b"RIFF":
        return jsonify({"error": "expected a WAV body"}), 400
    MASTERS.mkdir(parents=True, exist_ok=True)
    stamp = _time.strftime("%Y%m%d-%H%M%S")
    src = MASTERS / f"_in-{uuid.uuid4().hex[:8]}.wav"
    out_name = f"{name}-master-{stamp}"
    src.write_bytes(raw)
    try:
        report = levels.studio_master(src, MASTERS / f"{out_name}.wav", target, ceiling, bits, sr_out)
    except Exception as e:
        return jsonify({"error": f"mastering failed: {e}"}), 500
    finally:
        src.unlink(missing_ok=True)
    return jsonify({"url": f"/masters/{out_name}.wav", "file": f"{out_name}.wav", **report})


@app.get("/masters/<name>.wav")
def master_file(name):
    if not re.match(r"^[\w.-]{1,120}$", name) or not (MASTERS / f"{name}.wav").exists():
        abort(404)
    return send_from_directory(str(MASTERS), f"{name}.wav", as_attachment=True)


@app.get("/repaired/<name>.wav")
def repaired(name):
    if not re.match(r"^[\w.-]{1,120}$", name) or not (REPAIRED / f"{name}.wav").exists():
        abort(404)
    return send_from_directory(str(REPAIRED), f"{name}.wav")


# ---- lyrics from the local Ollama (the Studio's LYRICS generator) ----

OLLAMA = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
LYRICS_MODEL = os.environ.get("LYRICS_MODEL", "mistral-small3.2:latest")


@app.post("/ai/lyrics")
def ai_lyrics():
    import urllib.request
    import urllib.error
    d = request.get_json(force=True, silent=True) or {}
    theme = str(d.get("theme") or "").strip()[:500] or "a night drive"
    prompt = (
        f"Write original song lyrics about: {theme}.\n"
        f"Genre: {d.get('genre') or 'electronic'}; mood: {d.get('mood') or 'emotional'}; tempo {d.get('bpm') or 120} bpm.\n"
        "Structure with section tags on their own lines, exactly like: [verse], [chorus], [verse], [chorus], [bridge], [chorus].\n"
        "Short singable lines (4-9 words), concrete images, a memorable repeated chorus hook, no rhyme-for-rhyme's-sake filler, "
        "no clichés like 'neon lights' or 'set me free'. Output only the lyrics with the tags, nothing else."
    )
    import modelchain
    try:
        text, model, via = modelchain.call(os.environ.get("LYRICS_MODEL") or "creative", [{"role": "user", "content": prompt}], temperature=0.9, timeout=240)
    except Exception as e:
        return jsonify({"error": str(e)[:400]}), 502
    text = text.strip()
    if not text:
        return jsonify({"error": "the model returned nothing"}), 502
    return jsonify({"lyrics": text, "model": model, "via": via})


# ---- producer chat: plain language -> Studio actions (local Ollama) ----

PRODUCER_MODEL = os.environ.get("PRODUCER_MODEL", "qwen4:35b-a3b")
PRODUCER_PROMPT = """You are the producer inside Pulsar Studio, a music app. The user talks to you (often by voice, so expect
loose, spoken phrasing and transcription slips). Turn what they ask into actions the Studio runs, and answer in one or two
short sentences, like a producer in the room.

Taste: keep songs uncluttered. Prefer few strong elements over many; leave space; no element unless it earns its place.
If the user asks for "more", add one thing, not five. Prefer "declutter" when they say it sounds busy, muddy, messy,
polluted or too much. "Muddy" bass means clean_bass; synths that are too loud, too high or don't blend with the song mean sit_back.
Never invent tracks the user didn't ask for beyond a normal song (drums, bass, chords, lead).

Reply with JSON only: {"reply": "...", "actions": [ {"do": "<action>", ...fields} ]}. Actions run in order.
Allowed actions and fields (omit fields you don't need):
- {"do":"song","genres":[G, G2, ...],"mood":M,"key":K,"length":"short|medium|long","bpm":N} make a whole song (replaces the project); several genres bend them together, the first leads
- {"do":"set","bpm":N,"key":"A minor","swing":0-0.7} tempo / key / swing
- {"do":"chords","mood":M,"rhythm":"pad|stabs|pulse|arp","sound":"pad|keys|pluck","sevenths":bool,"bars_per_chord":1|2}
- {"do":"drums","style":S,"kit":"808|909|dubstep|pulsar","density":0-1,"complexity":0-1,"fill":bool,"bars":1|2|4}
- {"do":"drum_pattern","name":P} one of: PRESETS
- {"do":"bass","style":"house|techno|hiphop|trap|dubstep"} (offbeat, rolling acid, follow kick, 808 glide, wobble)
- {"do":"guitar","style":RIFF,"amp":"clean|crunch|highgain|fuzz|acoustic","tuning":"drop B|drop C|drop D|standard","gain":0-1,"palm":0-1,"density":0-1,"bars":1|2|4} a synthesized guitar part following the chords; RIFF is one of: RIFFS
- {"do":"melody","sound":"lead|pluck|keys","density":0-1}
- {"do":"synth","role":"bass|chords|lead","wave":"sawtooth|square|triangle|sine|fatsawtooth","cutoff":Hz,"reso":0.5-18,"attack":s,"decay":s,"sustain":0-1,"release":s,"drive":0-0.5,"detune":cents,"lfo_rate":Hz,"lfo_depth":0-1,"glide":s,"octave":-2..2,"volume":0-1.5,"character":"brighter|darker|softer|harder|wider|plucky|wobblier"}
- {"do":"new_sound","role":"bass|pad|keys|pluck|lead"} design a fresh patch for that role's track
- {"do":"instrument","instrument":"piano|epiano|organ|strings|choir|diva|malevox|whisper|harp|pizz|flute|clarinet|brass|vibes|marimba|glock|bells|kalimba|steelpan|upright|synth","role":"chords|lead|bass|<track>","add":bool}
  real-instrument sounds: with a role (and add false) that track switches to the instrument; otherwise a new instrument track is added playing a fitting part
  (use for "add a piano", "make the chords strings", "put a flute on the melody", "jazz upright bass")
- {"do":"arrange","length":"short|medium|long","form":[["Intro",8],["Drop",16],...]} section names: Intro, Verse, Build, Drop, Break, Outro (numbered repeats like "Drop 2" are fine), bars per section
- {"do":"breakdown","at_bar":N,"bars":N} insert a break (drums and bass out) at that bar
- {"do":"downbeats","every_bars":4|8|16,"sound":"impact|kick"} hit the downbeats: impacts or accented kicks on every Nth bar's first beat
- {"do":"fx","type":"riser|downlifter|impact","at_bar":N,"bars":N} or {"do":"transitions"}
- {"do":"track","role":"drums|bass|chords|lead|fx|<track name>","mute":bool,"solo":bool,"volume":0-1.5}
- {"do":"space","role":"<track>","reverb":"room|plate|hall|chamber|off","amount":0-1,"decay":seconds,"delay":"off|mono|pingpong|tape","chorus":bool} reverb / delay / chorus on a track
- {"do":"width","role":"<track>","amount":0-2} stereo width (0 mono, 1 normal, 2 very wide; lows stay mono)
- {"do":"pump","role":"<track>|all","depth":0-1} sidechain duck that track on every kick ("pumping"); depth 0 turns it off
- {"do":"backing","voice":"diva|angel|dreampop|soul|falsetto|dark|rock|gospel|opera","part":"harmony|oohs|echo"} ACE sings backing vocals on their own track
- {"do":"loops","style":"words like dubstep / hip hop / techno","structure":"pop|edm|hiphop|rock|techno|hook_first"} build a song out of the user's OWN loop library (Apple Loops / packs) — use when they say "use my loops", "from my samples", "from my packs"
- {"do":"formula","pattern":"axis|sensitive|fifties|pop_punk|royal_road|pachelbel|ii_v_i|aeolian|minor_desc|andalusian|dark_pop|i_iv|i_vi|blues","structure":"pop|edm|hiphop|rock|techno|hook_first"} build a new song on a well-known hit formula (or "dna" as pattern = what the user's analysed hits have in common)
- {"do":"study_genre","genre":"..."} have the model chain study a genre from the user's analysed songs and loops ("learn industrial", "what makes darkwave darkwave")
- {"do":"beatmatch"} lock the selected/first vocal track to the grid so it doesn't drift
- {"do":"duet","target":"melody|bass|drums","bars":1-8,"along":bool} start a mic take: the user hums a melody/bass or beatboxes drums (use when they say "let me hum it", "I'll sing it", "let me beatbox")
- {"do":"export","mode":"studio|stems|heard"} bounce: studio = mastered release-ready WAV, stems = one WAV per track
- {"do":"declutter"} thin busy parts: drop ghost notes, simplify melody, trim effects, lower competing levels
- {"do":"clean_bass"} de-mud the low end: bass mono, dry, rumble and 320 Hz mud cut, other tracks high-passed out of its way
- {"do":"sit_back","role":"chords|lead"} synths too loud, shrill or not blending: down an octave if high, darker, softer, quieter, further back
- {"do":"mix"} {"do":"master","target":"club|stream|warm"} {"do":"clean_levels"} fix clipping / over-loud tracks
- {"do":"play"} {"do":"stop"}
Genres: GENRES. Moods: uplifting, emotional, dark, dreamy, tense. Styles: STYLES.
If the request is unclear, do the most reasonable thing and say what you did. If it isn't about the music, reply with no actions."""


@app.post("/ai/produce")
def ai_produce():
    import urllib.request
    import urllib.error
    d = request.get_json(force=True, silent=True) or {}
    message = str(d.get("message") or "").strip()[:2000]
    if not message:
        return jsonify({"error": "say something"}), 400
    system = (PRODUCER_PROMPT.replace("PRESETS", ", ".join(d.get("presets") or []))
              .replace("GENRES", ", ".join(d.get("genres") or [])).replace("STYLES", ", ".join(d.get("styles") or []))
              .replace("RIFFS", "; ".join(d.get("riffs") or [])))
    history = [m for m in (d.get("history") or [])[-8:] if isinstance(m, dict) and m.get("role") in ("user", "assistant")]
    messages = [{"role": "system", "content": system}] + [{"role": m["role"], "content": str(m.get("content", ""))[:1500]} for m in history]
    notes = genre_notes(message)
    if notes:
        messages[0]["content"] += "\n\nLearned genre profiles (from the user's own songs; follow their producer_rules when the user asks for that genre):\n- " + "\n- ".join(notes)
    learned = [p.stem for p in (OUTPUT / "_genres").glob("*.json")]
    if learned:
        messages[0]["content"] += "\n- {\"do\":\"genre_song\",\"genre\":\"<learned genre>\"} make a song from a LEARNED genre profile (learned: " + ", ".join(learned) + ")"
    messages.append({"role": "user", "content": f"Studio now: {json.dumps(d.get('state') or {})[:3000]}\n\nUser: {message}"})
    import modelchain
    model_name = os.environ.get("PRODUCER_MODEL") or "strong"
    try:
        text, PRODUCER_USED, via = modelchain.call(model_name, messages, json_mode=True, think=False, num_ctx=16384, temperature=0.4, timeout=300)
    except Exception as e:
        return jsonify({"error": str(e)[:400]}), 502
    try:
        out = json.loads(text)
    except ValueError:
        return jsonify({"reply": text.strip()[:500] or "I didn't catch that.", "actions": [], "model": PRODUCER_USED})
    actions = [a for a in (out.get("actions") or []) if isinstance(a, dict) and isinstance(a.get("do"), str)][:12]
    return jsonify({"reply": str(out.get("reply") or "Done.")[:600], "actions": actions, "model": PRODUCER_USED, "via": via, "genre_notes": len(notes)})


@app.get("/stems/<job>/<name>.wav")
def stems(job, name):
    if name not in STEMS:
        abort(404)
    d = OUTPUT / job
    if not (d / f"{name}.wav").exists():
        abort(404)
    return send_from_directory(str(d), f"{name}.wav")


@app.post("/focus")
def focus():
    data = request.get_json(force=True, silent=True) or {}
    job = data.get("id")
    if not job:
        return jsonify({"error": "missing id"}), 400
    sel = {k: data.get(k) for k in ("id", "stem", "start", "end")}
    (OUTPUT / job).mkdir(parents=True, exist_ok=True)
    (OUTPUT / job / "focus.json").write_text(json.dumps(sel, indent=2))
    return jsonify({"saved": True, "focus": sel})


@app.post("/analyze")
def analyze():
    data = request.get_json(force=True, silent=True) or {}
    job = data.get("id")
    if not job:
        return jsonify({"error": "missing id"}), 400
    d = OUTPUT / job
    # fall back to a saved focus.json if fields weren't passed
    if not data.get("stem") and (d / "focus.json").exists():
        data = {**json.loads((d / "focus.json").read_text()), **data}
    stem = data.get("stem")
    if stem not in STEMS:
        return jsonify({"error": f"bad or missing stem: {stem}"}), 400
    wav = d / f"{stem}.wav"
    if not wav.exists():
        return jsonify({"error": "stem wav not found"}), 404
    try:
        fp = fingerprint(wav, data.get("start"), data.get("end"))
        patch = to_patch(fp)
        render(patch, fp.get("f0"), d / "preview.wav")
    except Exception as e:
        return jsonify({"error": f"analysis failed: {e}"}), 500
    (d / "patch.json").write_text(json.dumps(patch, indent=2))
    return jsonify({"fingerprint": fp, "patch": patch,
                    "preview": f"/preview/{job}.wav"})


@app.get("/preview/<job>.wav")
def preview(job):
    d = OUTPUT / job
    if not (d / "preview.wav").exists():
        abort(404)
    return send_from_directory(str(d), "preview.wav")


@app.post("/levels/beatmatch")
def levels_beatmatch():
    """Pin a vocal/stem to the project grid beat by beat (time-stretch, pitch kept) so it can't drift."""
    import beatmatch
    d = request.get_json(force=True, silent=True) or {}
    path, name = _resolve(d.get("src"))
    if not path or not path.exists():
        return jsonify({"error": f"unknown or missing audio: {d.get('src')}"}), 404
    try:
        bpm = float(d.get("bpm"))
        assert 40 <= bpm <= 240
    except Exception:
        return jsonify({"error": "bpm 40-240 required"}), 400
    ref = None
    if d.get("ref"):
        ref, _ = _resolve(d["ref"])
    if not ref:  # a stem from a job: the job's full mix has the clearest beat
        m = re.match(r"^([A-Za-z0-9_]{1,40})-(vocals|drums|bass|other)", name or "")
        if m and (UPLOADS / m[1] / "input.wav").exists():
            ref = UPLOADS / m[1] / "input.wav"
    REPAIRED.mkdir(exist_ok=True)
    out_name = re.sub(r"(-bm)+$", "", name) + "-bm"
    try:
        rep = beatmatch.beatmatch(path, REPAIRED / f"{out_name}.wav", bpm, ref if ref and Path(ref).exists() else None)
    except Exception as e:
        return jsonify({"error": f"beat-match failed: {e}"}), 500
    return jsonify({"url": f"/repaired/{out_name}.wav", **rep})


# ---------------------------------------------------------------------------
# Hit formulas: analyse songs into tempo / key / chord loop / structure, and summarise a set
# ---------------------------------------------------------------------------
import formula as _formula
import hashlib
import threading

FORMULAS = OUTPUT / "_formula"
AUDIO_EXT = {".wav", ".mp3", ".m4a", ".flac", ".aiff", ".aif", ".ogg", ".opus", ".aac"}
_batch = {"running": False, "done": 0, "total": 0, "current": "", "errors": []}


def _formula_store(fid, title, path, result, genres=None):
    import genres as _g
    FORMULAS.mkdir(parents=True, exist_ok=True)
    tags = [x.strip().lower() for x in (genres or []) if x.strip()] or _g.guess_genres(f"{title} {path}")
    data = {"id": fid, "title": title, "path": str(path), "analyzed": _time.strftime("%Y-%m-%d %H:%M"), "genres": tags, **result}
    (FORMULAS / f"{fid}.json").write_text(json.dumps(data))
    return data


def _fid(path):
    p = Path(path); st = p.stat()
    return hashlib.sha1(f"{p.resolve()}|{st.st_size}|{int(st.st_mtime)}".encode()).hexdigest()[:12]


@app.get("/formula/library")
def formula_library():
    return jsonify(_formula.library())


@app.get("/formula/songs")
def formula_songs():
    FORMULAS.mkdir(parents=True, exist_ok=True)
    out = []
    for f in sorted(FORMULAS.glob("*.json"), key=lambda f: -f.stat().st_mtime):
        try:
            d = json.loads(f.read_text())
        except Exception:
            continue
        out.append({k: d.get(k) for k in ("id", "title", "bpm", "key", "duration", "lufs", "form", "first_chorus_s", "analyzed", "genres")} | {"loop": (d.get("loop") or {}).get("roman"), "pattern": ((d.get("loop") or {}).get("patterns") or [{}])[0].get("name")})
    return jsonify({"songs": out, "batch": _batch})


@app.get("/formula/song/<fid>")
def formula_song(fid):
    f = FORMULAS / f"{fid}.json"
    if not re.match(r"^[a-f0-9]{12}$", fid) or not f.exists():
        abort(404)
    return jsonify(json.loads(f.read_text()))


@app.delete("/formula/song/<fid>")
def formula_song_delete(fid):
    f = FORMULAS / f"{fid}.json"
    if re.match(r"^[a-f0-9]{12}$", fid) and f.exists():
        f.unlink()  # only the analysis notes; the audio is untouched
    return jsonify({"deleted": fid})


@app.get("/formula/summary")
def formula_summary():
    FORMULAS.mkdir(parents=True, exist_ok=True)
    rs = []
    for f in FORMULAS.glob("*.json"):
        try:
            rs.append(json.loads(f.read_text()))
        except Exception:
            pass
    return jsonify(_formula.summarize(rs))


@app.post("/formula/analyze")
def formula_analyze():
    """One song: an uploaded file (multipart 'file') or a studio source {src}."""
    if "file" in request.files:
        up = request.files["file"]
        suffix = Path(up.filename or "x.wav").suffix.lower()
        if suffix not in AUDIO_EXT:
            return jsonify({"error": f"not an audio file: {up.filename}"}), 400
        d = UPLOADS / "_formula"; d.mkdir(parents=True, exist_ok=True)
        path = d / (re.sub(r"[^\w.-]+", "_", Path(up.filename).stem)[:80] + suffix)
        up.save(str(path)); title = Path(up.filename).stem
        tags = [g for g in (request.form.get("genres") or "").split(",") if g.strip()]
    else:
        src = (request.get_json(force=True, silent=True) or {}).get("src")
        path, name = _resolve(src)
        if not path or not path.exists():
            return jsonify({"error": f"unknown or missing audio: {src}"}), 404
        title = (request.get_json(force=True, silent=True) or {}).get("title") or name
        tags = (request.get_json(force=True, silent=True) or {}).get("genres") or []
    try:
        result = _formula.analyze(path)
    except Exception as e:
        return jsonify({"error": f"analysis failed: {e}"}), 500
    return jsonify(_formula_store(_fid(path), title, path, result, tags))


@app.post("/formula/folder")
def formula_folder():
    """Analyse every song in a folder on this Mac (in the background)."""
    d = request.get_json(force=True, silent=True) or {}
    folder = Path(os.path.expanduser((d.get("path") or "").strip().strip('"'))).resolve()
    home = Path.home().resolve()
    if not (str(folder).startswith(str(home)) or str(folder).startswith("/Volumes/")):
        return jsonify({"error": "give a folder inside your home folder or on a /Volumes drive"}), 400
    try:
        _sounds.check_folder(folder)
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    if _batch["running"]:
        return jsonify({"error": "a folder is already being analysed"}), 409
    files = sorted(p for p in folder.rglob("*") if p.suffix.lower() in AUDIO_EXT and not p.name.startswith("."))[: int(d.get("limit") or 300)]
    tags = [g for g in (d.get("genres") or []) if isinstance(g, str) and g.strip()]
    if not files:
        return jsonify({"error": "no audio files found there"}), 400

    def run():
        _batch.update(running=True, done=0, total=len(files), errors=[], current="")
        try:
            for f in files:
                _batch["current"] = f.name
                try:
                    fid = _fid(f)
                    old = FORMULAS / f"{fid}.json"
                    if not old.exists() or "features" not in json.loads(old.read_text()):  # analysed before the genre features existed: redo
                        _formula_store(fid, f.stem, f, _formula.analyze(f), tags)
                except Exception as e:
                    _batch["errors"].append(f"{f.name}: {str(e)[:160]}")
                _batch["done"] += 1
        finally:
            _batch.update(running=False, current="")

    threading.Thread(target=run, daemon=True).start()
    return jsonify({"started": True, "files": len(files)})


# ---------------------------------------------------------------------------
# Sound library: Apple Loops, Logic's library, sample packs
# ---------------------------------------------------------------------------
import sounds as _sounds
SOUNDS = _sounds.Library(OUTPUT)
SRC_PATTERNS.append((re.compile(r"^/sounds/file/([a-f0-9]{14})\.wav$"), lambda m: (SOUNDS.playable(m[1]), f"snd-{m[1]}")))


@app.get("/sounds/roots")
def sounds_roots():
    import rexconv
    rs = rexconv.status()
    return jsonify({"roots": SOUNDS.roots(), "status": SOUNDS.state, "total": len(SOUNDS.items), "duplicates": len(SOUNDS.duplicates()), "rex": {"state": rs[0], "detail": rs[1]}})


@app.post("/sounds/roots")
def sounds_add_root():
    try:
        p = SOUNDS.add_root((request.get_json(force=True, silent=True) or {}).get("path", ""))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    SOUNDS.scan()
    return jsonify({"added": p})


@app.delete("/sounds/roots")
def sounds_remove_root():
    SOUNDS.remove_root((request.get_json(force=True, silent=True) or {}).get("path", ""))
    return jsonify({"ok": True})


@app.post("/pick-folder")
def pick_folder():
    """Open the Mac's own folder chooser (browsers can't hand a page a real folder path)."""
    try:
        p = _sounds.pick_folder((request.get_json(force=True, silent=True) or {}).get("prompt", "Choose a folder"))
    except (ValueError, subprocess.TimeoutExpired) as e:
        return jsonify({"error": str(e)}), 400
    return jsonify({"path": p})


@app.post("/sounds/unpack")
def sounds_unpack():
    """Unpack Logic sound-pack installers (.pkg) into plain folders of audio, then index them."""
    d = request.get_json(force=True, silent=True) or {}
    try:
        return jsonify(SOUNDS.unpack_pkgs(d.get("path", ""), d.get("dest") or None))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@app.post("/sounds/compose")
def sounds_compose():
    d = request.get_json(force=True, silent=True) or {}
    try:
        return jsonify(SOUNDS.compose(d.get("genres") or [], d.get("bpm"), d.get("key"), int(d.get("seed") or 0), d.get("avoid") or []))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@app.post("/sounds/rex")
def sounds_rex():
    """Convert ReCycle REX loops to WAV (needs Reason Studios' free REX Shared Library)."""
    d = request.get_json(force=True, silent=True) or {}
    try:
        return jsonify(SOUNDS.convert_rex(d.get("path", "")))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@app.post("/sounds/scan")
def sounds_scan():
    return jsonify({"started": SOUNDS.scan(), "status": SOUNDS.state})


@app.get("/sounds/search")
def sounds_search():
    q = request.args
    bpm = float(q["bpm"]) if q.get("bpm") else None
    res = SOUNDS.search(q.get("q", ""), q.get("kind", ""), q.get("cat", ""), bpm, float(q["near"]) if q.get("near") else None)
    return jsonify({"items": [{k: v for k, v in i.items() if k != "search"} for i in res], "total": len(SOUNDS.items), "status": SOUNDS.state})


@app.get("/sounds/file/<sid>.wav")
def sounds_file(sid):
    if not re.match(r"^[a-f0-9]{14}$", sid):
        abort(404)
    p = SOUNDS.playable(sid)
    if not p or not Path(p).exists():
        abort(404)
    mt = {".wav": "audio/wav", ".mp3": "audio/mpeg", ".aif": "audio/aiff", ".aiff": "audio/aiff", ".m4a": "audio/mp4", ".flac": "audio/flac"}.get(Path(p).suffix.lower(), "application/octet-stream")
    return send_from_directory(str(Path(p).parent), Path(p).name, mimetype=mt)


@app.post("/sounds/fit")
def sounds_fit():
    """Stretch a loop to the song's tempo (pitch kept), so it lines up bar for bar."""
    import beatmatch
    d = request.get_json(force=True, silent=True) or {}
    i = SOUNDS.by_id.get(d.get("id", ""))
    if not i:
        return jsonify({"error": "unknown sound"}), 404
    try:
        bpm = float(d.get("bpm"))
    except (TypeError, ValueError):
        return jsonify({"error": "bpm required"}), 400
    semis = max(-7, min(7, int(d.get("semitones") or 0)))
    src = SOUNDS.playable(i["id"])
    sr, x = levels.read(src) if str(src).endswith(".wav") else (None, None)
    if x is None:
        return jsonify({"error": "couldn't decode this file (needs afconvert/ffmpeg)"}), 500
    REPAIRED.mkdir(exist_ok=True)
    name = f"snd-{i['id']}-{int(round(bpm * 10))}" + (f"-p{semis}" if semis else "") + "-f2"  # f2: fit_bpm rules (0.57)
    out = REPAIRED / f"{name}.wav"
    dur = len(x) / sr
    fb = _sounds.fit_bpm(i)  # folded or estimated tempo; the same one the picker used
    ratio = fb / bpm if fb else 1.0  # >1 = slower = longer
    if out.exists():
        pass  # already made for this tempo and pitch
    elif abs(ratio - 1) < 0.001 and not semis:
        levels._write_wav(out, x, sr, 24)
    else:
        if semis:  # pitch: resample (changes pitch and length), then stretch the length back
            from scipy.signal import resample
            f = 2 ** (semis / 12)
            x = resample(x, max(16, int(len(x) / f)), axis=0)
        y = beatmatch.wsola(x, sr, [0.0, len(x) / sr], [0.0, dur * ratio])
        levels._write_wav(out, y[: int(dur * ratio * sr)], sr, 24)
    beats = round(dur * fb / 60) if fb else i.get("beats")
    return jsonify({"url": f"/repaired/{name}.wav", "beats": beats, "ratio": round(ratio, 4), "name": i["name"]})


@app.post("/voice-tune")
def voice_tune():
    """Pitch-correct a sung take note by note: each segment is shifted by its cents (resample + WSOLA,
    length kept) and crossfaded back in. Body: multipart 'file' (WAV) + 'segments' JSON [[t0, t1, cents], ...]."""
    import beatmatch
    from scipy.signal import resample
    if "file" not in request.files:
        return jsonify({"error": "no audio"}), 400
    tmp = OUTPUT / "_hummed"; tmp.mkdir(parents=True, exist_ok=True)
    src = tmp / f"_tune-{uuid.uuid4().hex[:8]}.wav"; request.files["file"].save(str(src))
    try:
        sr, x = levels.read(src)
        segs = json.loads(request.form.get("segments") or "[]")
        y = x.copy(); fade = int(sr * 0.02)
        for t0, t1, cents in segs[:400]:
            a, b = max(0, int(float(t0) * sr) - fade), min(len(x), int(float(t1) * sr) + fade)
            c = max(-1300.0, min(1300.0, float(cents)))  # up to an octave (harmony voices)
            if b - a < sr * 0.06 or abs(c) < 3:
                continue
            seg = x[a:b]; f = 2 ** (c / 1200)
            sh = resample(seg, max(16, int(len(seg) / f)), axis=0)          # pitch (and length) change
            sh = beatmatch.wsola(sh, sr, [0.0, len(sh) / sr], [0.0, len(seg) / sr])[: len(seg)]  # length back
            if len(sh) < len(seg):
                sh = np.pad(sh, ((0, len(seg) - len(sh)), (0, 0)))
            w = np.ones(len(seg)); w[:fade] = np.linspace(0, 1, fade); w[-fade:] = np.linspace(1, 0, fade)
            y[a:b] = y[a:b] * (1 - w[:, None]) + sh * w[:, None]
        out = io.BytesIO(); levels._write_wav(out, y, sr, 24)
    except Exception as e:
        return jsonify({"error": f"tuning failed: {e}"}), 500
    finally:
        src.unlink(missing_ok=True)
    from flask import Response
    return Response(out.getvalue(), mimetype="audio/wav")


@app.post("/hummed")
def hummed_save():
    """Save a Hum → Sound result and put it straight into the sound library."""
    raw = request.get_data(cache=False)
    if len(raw) < 64 or raw[:4] != b"RIFF":
        return jsonify({"error": "expected a WAV body"}), 400
    name = re.sub(r"[^\w .-]+", "", request.args.get("name") or "hummed")[:80].strip() or "hummed"
    d = OUTPUT / "_hummed"; d.mkdir(parents=True, exist_ok=True)
    f = d / f"{name}.wav"; k = 2
    while f.exists():
        f = d / f"{name} {k}.wav"; k += 1
    f.write_bytes(raw)
    try:
        SOUNDS.add_root(str(d))
    except ValueError:
        pass
    item = SOUNDS.add_file(f)
    return jsonify({"name": f.stem, "id": item["id"], "url": f"/sounds/file/{item['id']}.wav"})


# ---------------------------------------------------------------------------
# Genre lab: study genres with the user's own model chain (OllamaRemote tiers)
# ---------------------------------------------------------------------------
import genres as _genres
import modelchain
GENRES = _genres.GenreLab(OUTPUT, FORMULAS, SOUNDS)


@app.get("/genres")
def genres_list():
    FORMULAS.mkdir(parents=True, exist_ok=True)
    return jsonify({"genres": GENRES.catalog(), "chain": modelchain.info()})


@app.get("/genres/<path:name>")
def genres_get(name):
    p = GENRES.profile(name)
    return jsonify(p) if p else (jsonify({"error": "not learned yet"}), 404)


@app.post("/genres/study")
def genres_study():
    d = request.get_json(force=True, silent=True) or {}
    try:
        job = GENRES.study(str(d.get("genre") or ""))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    return jsonify({"started": True, "job": job})


@app.post("/formula/song/<fid>/genres")
def formula_song_genres(fid):
    if not re.match(r"^[a-f0-9]{12}$", fid) or not (FORMULAS / f"{fid}.json").exists():
        abort(404)
    return jsonify({"genres": GENRES.tag(fid, (request.get_json(force=True, silent=True) or {}).get("genres") or [])})


def genre_notes(message, limit=3):
    """Learned genre profiles the user's message mentions, condensed for the producer's prompt."""
    out, low = [], " " + message.lower() + " "
    for f in sorted((OUTPUT / "_genres").glob("*.json")):
        try:
            d = json.loads(f.read_text())
        except Exception:
            continue
        name = d.get("name", "")
        if name and (f" {name} " in low or name.replace(" ", "") in low.replace(" ", "")) and d.get("profile"):
            p = d["profile"]
            out.append(f"{name}: {p.get('one_line', '')} Unique: {'; '.join(p.get('what_makes_it_unique', [])[:5])}. "
                       f"Rules: {json.dumps(p.get('producer_rules', {}))[:700]}")
        if len(out) >= limit:
            break
    return out


# ---------------------------------------------------------------------------
# Lyric library: plain text files in output/_lyrics
# ---------------------------------------------------------------------------
LYRICS = OUTPUT / "_lyrics"
_LNAME = re.compile(r"^[\w .,'()&!-]{1,80}$")


@app.get("/lyrics")
def lyrics_list():
    LYRICS.mkdir(parents=True, exist_ok=True)
    items = sorted(LYRICS.glob("*.txt"), key=lambda f: -f.stat().st_mtime)
    return jsonify({"lyrics": [{"name": f.stem, "lines": len(f.read_text(errors="replace").splitlines())} for f in items]})


@app.get("/lyrics/<name>")
def lyrics_get(name):
    f = LYRICS / f"{name}.txt"
    if not _LNAME.match(name) or not f.exists():
        abort(404)
    return jsonify({"name": name, "text": f.read_text(errors="replace")})


@app.post("/lyrics/<name>")
def lyrics_save(name):
    if not _LNAME.match(name):
        return jsonify({"error": "use letters, digits, spaces and simple punctuation (max 80)"}), 400
    text = (request.get_json(force=True, silent=True) or {}).get("text", "")
    if not text.strip() or len(text) > 50000:
        return jsonify({"error": "empty or too long"}), 400
    LYRICS.mkdir(parents=True, exist_ok=True)
    (LYRICS / f"{name}.txt").write_text(text)
    return jsonify({"saved": name})


@app.delete("/lyrics/<name>")
def lyrics_delete(name):
    f = LYRICS / f"{name}.txt"
    if not _LNAME.match(name) or not f.exists():
        abort(404)
    trash = LYRICS / "_deleted"; trash.mkdir(exist_ok=True)
    shutil.move(str(f), str(trash / f.name))  # kept, not destroyed
    return jsonify({"deleted": name})


# ---------------------------------------------------------------------------
# Voice Lab
# ---------------------------------------------------------------------------
import voice


@app.get("/voice/<profile>")
def voice_dataset(profile):
    try:
        return jsonify(voice.dataset(OUTPUT, profile))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@app.post("/voice/<profile>/take")
def voice_take(profile):
    raw = request.get_data(cache=False)
    if len(raw) < 64 or raw[:4] != b"RIFF":
        return jsonify({"error": "expected a WAV body"}), 400
    try:
        return jsonify(voice.save_take(OUTPUT, profile, raw, request.args.get("label", "take")))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@app.delete("/voice/<profile>/take/<name>")
def voice_take_delete(profile, name):
    try:
        voice.delete_take(OUTPUT, profile, name)
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    return jsonify({"deleted": name})


@app.get("/voice/<profile>/take/<name>")
def voice_take_file(profile, name):
    try:
        d = voice.root(OUTPUT, profile) / "takes"
    except ValueError:
        abort(404)
    if not re.match(r"^[\w.-]{1,120}\.wav$", name) or not (d / name).exists():
        abort(404)
    return send_from_directory(str(d), name)


@app.post("/voice/<profile>/train")
def voice_train(profile):
    d = request.get_json(force=True, silent=True) or {}
    try:
        return jsonify(voice.train(OUTPUT, profile, int(d.get("epochs") or 200)))
    except (ValueError, RuntimeError) as e:
        return jsonify({"error": str(e)}), 400


@app.post("/voice/<profile>/convert")
def voice_convert(profile):
    d = request.get_json(force=True, silent=True) or {}
    path, name = _resolve(d.get("src"))
    if not path or not path.exists():
        return jsonify({"error": f"unknown or missing audio: {d.get('src')}"}), 404
    REPAIRED.mkdir(exist_ok=True)
    out_name = re.sub(r"(-clean|-vocal|-me)+$", "", name) + "-me"
    try:
        voice.convert(OUTPUT, profile, path, REPAIRED / f"{out_name}.wav", int(d.get("pitch") or 0))
    except (ValueError, RuntimeError, subprocess.TimeoutExpired) as e:
        return jsonify({"error": str(e)}), 400
    return jsonify({"url": f"/repaired/{out_name}.wav"})


if __name__ == "__main__":
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8800"))
    app.run(host=host, port=port, debug=False, threaded=True)
