"""Genre study: learn what makes a genre itself, from the user's own analysed songs
and loop library, explained and turned into production rules by the user's own
model chain (OllamaRemote tiers):

  1. measure   (code)       per-feature stats of the genre's songs vs every other song;
                            the features that differ most are its measurable signature
  2. analyst   (strong)     reads the numbers + loop-library evidence -> observations
  3. critic    (reasoning)  checks each observation against the numbers: measured /
                            plausible (music knowledge, not measured here) / contradicted
  4. synthesis (longctx)    merges with the previous profile version into the genre
                            profile, including concrete producer rules the Studio uses

Profiles live in output/_genres/<slug>.json with their history.
"""
import json
import re
import threading
import time
from collections import Counter
from pathlib import Path

import numpy as np

import formula
import modelchain

VOCAB = {  # genre -> words that mean it in titles / folder names / loop tags
    "house": ["house"], "deep house": ["deep house", "deephouse"], "tech house": ["tech house", "techhouse"], "techno": ["techno"],
    "dark techno": ["dark techno", "darktechno"], "minimal": ["minimal"], "trance": ["trance"], "dubstep": ["dubstep", "riddim"],
    "drum and bass": ["drum and bass", "drum & bass", "drum n bass", "dnb", "d&b", "jungle"], "hip hop": ["hip hop", "hiphop", "hip-hop", "boom bap"],
    "trap": ["trap"], "drill": ["drill"], "r&b": ["r&b", "rnb", "r'n'b"], "pop": ["pop"], "rock": ["rock"], "metal": ["metal"],
    "industrial": ["industrial", "ebm", "industrial metal"], "darkwave": ["darkwave", "dark wave", "coldwave", "post punk", "post-punk"],
    "gothic": ["gothic", "goth", "churchwave", "witch house"], "synthwave": ["synthwave", "retrowave", "outrun"], "chillwave": ["chillwave"],
    "lofi": ["lofi", "lo-fi", "lo fi"], "ambient": ["ambient", "drone"], "reggae": ["reggae", "dub ", "dancehall"], "funk": ["funk"],
    "disco": ["disco", "nu disco"], "electro": ["electro"], "breakbeat": ["breakbeat", "breaks"], "garage": ["uk garage", "2-step", "garage"],
    "jazz": ["jazz"], "soul": ["soul"], "edm": ["edm", "big room", "festival"], "electro house": ["electro house"], "vengeance club": ["clubsounds"],
}
STYLE_KEYS = ["house", "techno", "hiphop", "trap", "dnb", "dubstep", "riddim", "electro", "industrial", "darktechno", "breakbeat"]


def guess_genres(text):
    t = " " + re.sub(r"[_\-.]+", " ", (text or "").lower()) + " "
    found = [g for g, ws in VOCAB.items() if any(f" {w} " in t or (len(w) > 5 and w in t) for w in ws)]
    # a more specific genre implies the general one isn't wrong but is less useful: keep both, specific first
    return sorted(set(found), key=lambda g: -len(g))


def slug(g):
    return re.sub(r"[^a-z0-9]+", "-", g.lower()).strip("-")[:40]


class GenreLab:
    def __init__(self, out: Path, formulas: Path, sounds_lib=None):
        self.dir = out / "_genres"; self.dir.mkdir(parents=True, exist_ok=True)
        self.formulas = formulas
        self.sounds = sounds_lib
        self.jobs = {}

    # ---- data ----
    def songs(self):
        rs = []
        for f in self.formulas.glob("*.json"):
            try:
                r = json.loads(f.read_text())
            except Exception:
                continue
            if "genres" not in r:  # older analyses: tag from title / path now
                r["genres"] = guess_genres(f"{r.get('title', '')} {r.get('path', '')}")
            rs.append(r)
        return rs

    def catalog(self):
        """Every genre we have evidence for: tagged songs, loops in the library, or a learned profile."""
        songs = self.songs()
        counts = Counter(g for r in songs for g in r["genres"])
        loops = Counter()
        if self.sounds and self.sounds.items:
            for g, ws in VOCAB.items():
                loops[g] = sum(1 for i in self.sounds.items if any(w in i["search"] for w in ws))
        prof = {p.stem: json.loads(p.read_text()) for p in self.dir.glob("*.json")}
        names = set(counts) | {g for g, n in loops.items() if n} | {p.get("name") for p in prof.values() if p.get("name")}
        out = []
        for g in sorted(names, key=lambda g: -(counts[g] * 50 + loops[g])):
            p = prof.get(slug(g)) or {}
            out.append({"genre": g, "songs": counts[g], "loops": loops[g], "learned": bool(p.get("profile")),
                        "updated": p.get("updated"), "stale": bool(p.get("profile")) and counts[g] != p.get("songs_used", counts[g]),
                        "one_line": (p.get("profile") or {}).get("one_line"), "job": self.jobs.get(slug(g))})
        return out

    def tag(self, fid, genres):
        f = self.formulas / f"{fid}.json"
        r = json.loads(f.read_text()); r["genres"] = [g.strip().lower() for g in genres if g.strip()][:6]
        f.write_text(json.dumps(r)); return r["genres"]

    def profile(self, genre):
        f = self.dir / f"{slug(genre)}.json"
        return json.loads(f.read_text()) if f.exists() else None

    # ---- step 1: measure ----
    def measure(self, genre):
        songs = [r for r in self.songs() if r.get("features")]
        mem = [r for r in songs if genre in r["genres"]]
        oth = [r for r in songs if genre not in r["genres"]]
        names = list(formula.FEATURE_INFO)
        table, distinct = [], []
        for k in names:
            a = np.array([r["features"][k] for r in mem if r["features"].get(k) is not None], float)
            b = np.array([r["features"][k] for r in oth if r["features"].get(k) is not None], float)
            if k == "loudness":
                a = np.array([r["lufs"] for r in mem if r.get("lufs") is not None and np.isfinite(r["lufs"])], float)
                b = np.array([r["lufs"] for r in oth if r.get("lufs") is not None and np.isfinite(r["lufs"])], float)
            if not a.size:
                continue
            row = {"feature": k, "meaning": formula.FEATURE_INFO[k][0], "unit": formula.FEATURE_INFO[k][1],
                   "genre_median": round(float(np.median(a)), 2), "genre_range": [round(float(np.percentile(a, 20)), 2), round(float(np.percentile(a, 80)), 2)]}
            if b.size >= 2:
                spread = np.sqrt((a.var() * a.size + b.var() * b.size) / (a.size + b.size)) + 1e-9
                z = (np.median(a) - np.median(b)) / spread
                row.update(others_median=round(float(np.median(b)), 2), z=round(float(z), 2))
                if abs(z) >= 0.8:
                    distinct.append(row)
            table.append(row)
        distinct.sort(key=lambda r: -abs(r["z"]))
        summary = formula.summarize(mem) if mem else {"songs": 0}
        lib = {}
        if self.sounds and self.sounds.items:
            ws = VOCAB.get(genre, [genre])
            items = [i for i in self.sounds.items if any(w in i["search"] for w in ws)]
            if items:
                bpms = [i["bpm"] for i in items if i.get("bpm")]
                lib = {"loops": len(items), "bpm_median": round(float(np.median(bpms)), 1) if bpms else None,
                       "categories": Counter(i["cat"] for i in items).most_common(8),
                       "keys": Counter(i["key"] for i in items if i.get("key")).most_common(6),
                       "minor_share": round(sum(1 for i in items if (i.get("key") or "").endswith("minor")) / max(1, sum(1 for i in items if i.get("key"))), 2),
                       "packs": Counter(i["pack"] for i in items).most_common(6)}
        return {"genre": genre, "songs": len(mem), "compared_with": len(oth), "song_titles": [r.get("title") for r in mem][:40],
                "features": table, "distinctive": distinct[:8], "summary": summary, "library": lib}

    # ---- the chain ----
    def study(self, genre, background=True):
        g = genre.strip().lower()
        if not g:
            raise ValueError("name a genre")
        s = slug(g)
        if self.jobs.get(s, {}).get("running"):
            raise ValueError("already studying " + g)
        job = self.jobs[s] = {"running": True, "step": "measuring", "log": [], "started": time.strftime("%H:%M:%S")}

        def run():
            try:
                m = self.measure(g)
                prev = self.profile(g)
                job["log"].append(f"measured {m['songs']} songs (vs {m['compared_with']} others), {m['library'].get('loops', 0)} library loops")
                evidence = json.dumps({k: m[k] for k in ("genre", "songs", "compared_with", "features", "distinctive", "summary", "library")}, default=str)[:24000]
                job["step"] = "analyst"
                a_txt, a_model, via = modelchain.call("strong", [
                    {"role": "system", "content": ANALYST},
                    {"role": "user", "content": f"Genre: {g}\nMeasurements and library evidence (JSON):\n{evidence}"}], json_mode=True, timeout=900)
                analyst = modelchain.json_out(a_txt)
                job["log"].append(f"analyst: {a_model} via {via}")
                job["step"] = "critic"
                c_txt, c_model, via = modelchain.call("reasoning", [
                    {"role": "system", "content": CRITIC},
                    {"role": "user", "content": f"Genre: {g}\nNumbers:\n{evidence}\n\nObservations to check:\n{json.dumps(analyst)[:12000]}"}], json_mode=True, timeout=900)
                critic = modelchain.json_out(c_txt)
                job["log"].append(f"critic: {c_model} via {via}")
                job["step"] = "synthesis"
                s_txt, s_model, via = modelchain.call("longctx", [
                    {"role": "system", "content": SYNTH.replace("STYLE_KEYS", ", ".join(STYLE_KEYS))},
                    {"role": "user", "content": json.dumps({"genre": g, "measurements": json.loads(evidence), "analyst": analyst, "critic": critic,
                                                            "previous_profile": (prev or {}).get("profile")}, default=str)}], json_mode=True, timeout=1500)
                prof = modelchain.json_out(s_txt)
                job["log"].append(f"synthesis: {s_model} via {via}")
                rules = prof.get("producer_rules") or {}
                if rules.get("drum_style") not in STYLE_KEYS:
                    rules["drum_style"] = nearest_style(m)
                prof["producer_rules"] = rules
                hist = ((prev or {}).get("history") or [])[-9:] + ([{"updated": prev.get("updated"), "one_line": (prev.get("profile") or {}).get("one_line")}] if prev else [])
                (self.dir / f"{s}.json").write_text(json.dumps({"name": g, "updated": time.strftime("%Y-%m-%d %H:%M"), "songs_used": m["songs"],
                                                                "measured": m, "analyst": analyst, "critic": critic, "profile": prof,
                                                                "models": {"analyst": a_model, "critic": c_model, "synthesis": s_model}, "history": hist}, default=str))
                job["step"] = "done"
            except Exception as e:
                job["step"] = "failed"; job["log"].append(f"error: {str(e)[:300]}")
            finally:
                job["running"] = False

        if background:
            threading.Thread(target=run, daemon=True).start()
        else:
            run()
        return job


def nearest_style(m):
    """Map measured rhythm onto the Studio's drum styles when the model didn't pick a valid one."""
    f = {r["feature"]: r["genre_median"] for r in m["features"]}
    bpm, ff, ht, sw = f.get("bpm", 120), f.get("four_floor", 0.5), f.get("halftime", 0.5), f.get("swing", 0)
    if bpm >= 160:
        return "dnb"
    if ht > 0.7 and bpm >= 130:
        return "dubstep"
    if ht > 0.7:
        return "trap"
    if ff > 0.7:
        return "techno" if bpm >= 126 else "house"
    if sw > 0.06:
        return "hiphop"
    return "breakbeat"


ANALYST = """You are a music analyst studying one genre for a producer. You get measurements from real songs of that genre
(medians and ranges, and 'z' = how far the genre sits from the user's other songs, in standard deviations; |z| >= 0.8 is
distinctive), the chord loops / structures they use, and loops tagged with the genre in the user's sample library.
Explain what makes the genre itself: rhythm and groove, tempo, harmony, arrangement, sound design, mix. Base each point on the
numbers where you can and say which numbers; you may add well-known traits of the genre from your own knowledge but mark them
"knowledge". Be specific (numbers, beats, bars, frequencies), not vague. If there are few songs, say the evidence is thin.
Reply JSON: {"summary": "...", "observations": [{"area": "rhythm|tempo|harmony|arrangement|sound|mix", "claim": "...",
"evidence": "which measurement, or 'knowledge'"}], "nuances": ["subtle things that separate good examples from generic ones"],
"subgenres_or_neighbours": ["..."]}"""

CRITIC = """You check a music analyst's claims against the measurements. For each observation decide: "measured" (the numbers
show it), "plausible" (not measured here but a fair statement about the genre), or "contradicted" (the numbers disagree; say what
they show instead). Be strict about numbers; don't invent data. Reply JSON: {"checked": [{"claim": "...", "verdict":
"measured|plausible|contradicted", "why": "..."}], "evidence_strength": "strong|moderate|thin", "missing": ["what would need
more songs or other measurements to know"]}"""

SYNTH = """You write the final genre profile a music studio will use to understand and generate this genre. Use the measurements,
the analyst's observations, and the critic's verdicts: drop contradicted claims, keep measured ones as facts, keep plausible
ones marked as such. If a previous profile is given, refine it (keep what still holds, update what the new evidence changes).
Reply JSON exactly in this shape:
{"name": "...", "one_line": "one sentence identity",
 "what_makes_it_unique": ["trait (measured|plausible)", ...],
 "nuances": ["subtle details that make it sound authentic", ...],
 "contrasts": [{"vs": "neighbouring genre", "difference": "..."}],
 "producer_rules": {"bpm": [low, high], "swing": 0-0.3, "mode": "minor|major", "progressions": [[scale degrees 0-6], ...],
   "drum_style": one of STYLE_KEYS, "four_on_the_floor": true|false, "halftime": true|false,
   "structure": [["Intro", bars], ["Verse", bars], ["Chorus" or "Drop", bars], ...],
   "loudness_lufs": number, "brightness": "dark|neutral|bright", "width": "narrow|normal|wide", "busyness": "sparse|medium|busy",
   "sounds": ["concrete sound choices: e.g. distorted 909 kick, detuned saw stabs"], "avoid": ["things that break the genre"]},
 "confidence": "strong|moderate|thin", "evidence_note": "how many songs / loops this rests on"}"""
