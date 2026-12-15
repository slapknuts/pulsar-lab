"""Hit-formula analysis: take a finished song apart into the choices that make
up its "formula" (tempo, key, chord loop, section structure, timing of the
first hook, loudness), and name the well-known songwriting patterns it uses.

Everything is plain numpy/scipy so it runs in the Lab's venv:
  tempo   onset-envelope autocorrelation (prior around 120 BPM) + DP beat tracker
  key     Krumhansl-Schmuckler on the whole song's chroma
  chords  beat-synchronous chroma vs 24 triad templates, Viterbi-smoothed, one chord per bar
  loop    most frequent 2/4/8-bar chord cycle, rotation-invariant, matched to a pattern library
  form    bar self-similarity + checkerboard novelty -> segments -> clustered into repeat labels;
          the chorus is the repeated label with the most energy

These are estimates. Busy mixes, key changes, borrowed chords and songs
without drums are where it guesses wrong; the report says how sure it is.
"""
import shutil
import subprocess
import tempfile
from collections import Counter
from pathlib import Path

import numpy as np
from scipy.signal import resample_poly, stft

import levels
from beatmatch import onset_env, track_beats

NOTE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
MAJ_ROMAN = ["I", "ii", "iii", "IV", "V", "vi", "vii°"]
MIN_ROMAN = ["i", "ii°", "III", "iv", "v", "VI", "VII"]
MAJ_STEPS, MIN_STEPS = [0, 2, 4, 5, 7, 9, 11], [0, 2, 3, 5, 7, 8, 10]

# Well-known progressions (scale degrees 0-6 of the key's own scale). Names are the usual music-theory nicknames.
PATTERNS = [
    {"id": "axis", "name": "Axis (I–V–vi–IV)", "mode": "major", "deg": [0, 4, 5, 3], "about": "the 'four chords' loop behind a huge number of pop hits"},
    {"id": "sensitive", "name": "Sensitive (vi–IV–I–V)", "mode": "major", "deg": [5, 3, 0, 4], "about": "the axis loop started on the minor chord: wistful pop/rock"},
    {"id": "fifties", "name": "'50s / doo-wop (I–vi–IV–V)", "mode": "major", "deg": [0, 5, 3, 4], "about": "classic doo-wop and ballads"},
    {"id": "pop_punk", "name": "Pop-punk (I–IV–vi–V)", "mode": "major", "deg": [0, 3, 5, 4], "about": "bright, driving rock/pop"},
    {"id": "royal_road", "name": "Royal road (IV–V–iii–vi)", "mode": "major", "deg": [3, 4, 2, 5], "about": "J-pop/anime staple, yearning lift"},
    {"id": "pachelbel", "name": "Canon (I–V–vi–iii–IV–I–IV–V)", "mode": "major", "deg": [0, 4, 5, 2, 3, 0, 3, 4], "about": "Pachelbel's canon sequence, ballads and wedding pop"},
    {"id": "ii_v_i", "name": "ii–V–I", "mode": "major", "deg": [1, 4, 0, 0], "about": "jazz/soul cadence"},
    {"id": "aeolian", "name": "Aeolian loop (i–VI–III–VII)", "mode": "minor", "deg": [0, 5, 2, 6], "about": "the minor-key twin of the axis loop: epic, dark pop, EDM"},
    {"id": "minor_desc", "name": "Minor descent (i–VII–VI–VII)", "mode": "minor", "deg": [0, 6, 5, 6], "about": "rock/metal and cinematic"},
    {"id": "andalusian", "name": "Andalusian (i–VII–VI–V)", "mode": "minor", "deg": [0, 6, 5, 4], "about": "flamenco/surf descent (here with a minor v)"},
    {"id": "dark_pop", "name": "Dark pop (i–VI–VII–i)", "mode": "minor", "deg": [0, 5, 6, 0], "about": "brooding minor pop, trap and darkwave"},
    {"id": "i_iv", "name": "Minor vamp (i–iv)", "mode": "minor", "deg": [0, 3], "about": "two-chord vamp: hip-hop, techno, industrial"},
    {"id": "i_vi", "name": "Two-chord minor (i–VI)", "mode": "minor", "deg": [0, 5], "about": "trap and drill favourite"},
    {"id": "blues", "name": "12-bar blues", "mode": "major", "deg": [0, 0, 0, 0, 3, 3, 0, 0, 4, 3, 0, 4], "about": "blues, rock'n'roll (diatonic approximation)"},
]

# Structure templates (bars); section names match the studio's arranger
STRUCTURES = {
    "pop": {"name": "Pop hit (verse–pre–chorus)", "form": [["Intro", 4], ["Verse", 8], ["Pre", 4], ["Chorus", 8], ["Verse 2", 8], ["Pre 2", 4], ["Chorus 2", 8], ["Bridge", 8], ["Chorus 3", 8], ["Outro", 4]]},
    "edm": {"name": "EDM (build–drop)", "form": [["Intro", 8], ["Build", 8], ["Drop", 16], ["Break", 8], ["Build 2", 8], ["Drop 2", 16], ["Outro", 8]]},
    "hiphop": {"name": "Hip-hop (hook–16-bar verses)", "form": [["Intro", 4], ["Chorus", 8], ["Verse", 16], ["Chorus 2", 8], ["Verse 2", 16], ["Chorus 3", 8], ["Outro", 4]]},
    "rock": {"name": "Rock (verse–chorus–solo)", "form": [["Intro", 4], ["Verse", 8], ["Chorus", 8], ["Verse 2", 8], ["Chorus 2", 8], ["Bridge", 8], ["Chorus 3", 8], ["Outro", 4]]},
    "techno": {"name": "Club techno (long blends)", "form": [["Intro", 16], ["Verse", 16], ["Build", 8], ["Drop", 32], ["Break", 16], ["Build 2", 8], ["Drop 2", 32], ["Outro", 16]]},
    "hook_first": {"name": "Hook-first (chorus up front)", "form": [["Chorus", 8], ["Verse", 8], ["Chorus 2", 8], ["Verse 2", 8], ["Chorus 3", 8], ["Outro", 4]]},
}


def load_any(path):
    path = Path(path)
    if path.suffix.lower() == ".wav":
        try:
            return levels.read(path)
        except Exception:
            pass
    ff = shutil.which("ffmpeg") or next((p for p in ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"] if Path(p).exists()), None)
    if ff:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "x.wav"
            r = subprocess.run([ff, "-v", "error", "-y", "-i", str(path), "-ac", "2", "-ar", "44100", str(out)], capture_output=True, text=True)
            if r.returncode == 0:
                return levels.read(out)
    try:
        import torchaudio  # present in the Lab venv for Demucs
        w, sr = torchaudio.load(str(path))
        return sr, w.numpy().T.astype(np.float64)
    except Exception as e:
        raise RuntimeError(f"can't decode {path.suffix} here (install ffmpeg: brew install ffmpeg): {e}")


def estimate_tempo(env, fps):
    env = env - env.mean()
    ac = np.correlate(env, env, "full")[len(env) - 1:]
    best, bpm = -1e9, 120.0
    for b in np.arange(60, 200.5, 0.5):
        lag = fps * 60 / b
        i = int(lag)
        if i + 1 >= len(ac):
            continue
        v = ac[i] + (lag - i) * (ac[i + 1] - ac[i])
        v2 = np.interp(lag * 2, np.arange(len(ac)), ac) if lag * 2 < len(ac) else 0  # the half-tempo pulse agrees
        score = (v + 0.5 * v2) * np.exp(-0.5 * (np.log2(b / 120) / 0.9) ** 2)
        if score > best:
            best, bpm = score, b
    return float(bpm)


def refine_tempo(env, fps, bpm, span=3.0):
    """Fine-tune the tempo by fitting a rigid beat grid to the whole song (0.02 BPM steps)."""
    best, out = -1, bpm
    n = len(env)
    for b in np.arange(bpm - span, bpm + span, 0.02):
        per = fps * 60 / b
        k = np.arange(0, n / per - 1)
        for ph in np.linspace(0, per, 16, endpoint=False):
            idx = np.round(ph + k * per).astype(int)
            idx = idx[idx < n]
            v = env[idx].mean()
            if v > best:
                best, out = v, float(b)
    return out


def chroma(x, sr, hop=512):
    f, _, Z = stft(x, sr, nperseg=4096, noverlap=4096 - hop, boundary=None, padded=False)
    mag = np.abs(Z)
    keep = (f > 55) & (f < 2000)
    pcs = (np.round(12 * np.log2(f[keep] / 440)) + 9) % 12
    C = np.zeros((12, mag.shape[1]))
    m = np.log1p(mag[keep] * 50)
    for pc in range(12):
        C[pc] = m[pcs == pc].sum(axis=0)
    # timbre-ish bands for structure: low / low-mid / mid / high
    bands = [(20, 150), (150, 500), (500, 2000), (2000, 6000), (6000, 16000)]
    B = np.stack([np.log1p(mag[(f >= a) & (f < b)].mean(axis=0) * 100) for a, b in bands])
    return C, B, sr / hop, (4096 / 2) / sr


def key_of(chroma_total):
    maj = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
    mnr = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
    best = []
    for r in range(12):
        for prof, q in ((maj, "major"), (mnr, "minor")):
            best.append((np.corrcoef(np.roll(prof, r), chroma_total)[0, 1], r, q))
    best.sort(reverse=True)
    (c1, r, q), c2 = best[0], best[1][0]
    return r, q, float(c1), float(c1 - c2)


def chords_per_beat(Cb):
    """Viterbi over 24 triads + 'no chord'."""
    T = []
    for r in range(12):
        for third in (4, 3):
            t = np.zeros(12); t[[r, (r + third) % 12, (r + 7) % 12]] = 1; t[r] = 1.3
            T.append(t / np.linalg.norm(t))
    T = np.array(T)
    X = Cb / (np.linalg.norm(Cb, axis=0, keepdims=True) + 1e-9)
    S = T @ X  # 24 x beats
    n, k = S.shape[1], S.shape[0]
    stay = 0.25
    dp = S[:, 0].copy(); back = np.zeros((k, n), int)
    for i in range(1, n):
        trans = dp[None, :] - stay * (1 - np.eye(k))  # changing chord costs a little
        back[:, i] = np.argmax(trans, axis=1)
        dp = trans[np.arange(k), back[:, i]] + S[:, i]
    path = [int(np.argmax(dp))]
    for i in range(n - 1, 0, -1):
        path.append(back[path[-1], i])
    path = path[::-1]
    return [(p // 2, "maj" if p % 2 == 0 else "min") for p in path], S.max(axis=0)


def roman(root, qual, key_root, key_q):
    steps = MAJ_STEPS if key_q == "major" else MIN_STEPS
    iv = (root - key_root) % 12
    if iv in steps:
        d = steps.index(iv)
        return d, (MAJ_ROMAN if key_q == "major" else MIN_ROMAN)[d], True
    name = NOTE[root] + ("m" if qual == "min" else "")
    return None, f"({name})", False  # borrowed / chromatic


def best_loop(seq):
    """Most frequent repeating cycle (2, 4 or 8 bars), rotation-normalised so it starts where it usually starts."""
    best = None
    for n in (4, 8, 2):
        if len(seq) < n * 2:
            continue
        grams = Counter(tuple(seq[i:i + n]) for i in range(len(seq) - n + 1))
        g, c = grams.most_common(1)[0]
        cover = c * n / max(1, len(seq))
        g = list(g)
        for per in (1, 2, 4):  # shortest period: an 8-bar loop that's a 4-bar loop twice, etc.
            if per < len(g) and len(g) % per == 0 and g == g[:per] * (len(g) // per):
                g = g[:per]; break
        if len(set(g)) == 1 and n > 1:
            continue
        n = len(g)
        score = cover * (1.1 if n == 4 else 1.0)
        if not best or score > best[2]:
            tonic = next((k for k, r in enumerate(g) if r in ("I", "i")), 0)  # written from the home chord, the usual way to name it
            best = (g[tonic:] + g[:tonic], c, score)
    return best


def match_patterns(loop_deg, key_q):
    out = []
    for p in PATTERNS:
        if p["mode"] != key_q:
            continue
        a, b = loop_deg, p["deg"]
        L = max(len(a), len(b))
        if L % len(a) or L % len(b):
            continue
        A, Bv = (a * (L // len(a))), (b * (L // len(b)))
        best = max(sum(x == y for x, y in zip(A[r:] + A[:r], Bv)) / L for r in range(L))
        if best >= 0.75:
            out.append({"id": p["id"], "name": p["name"], "about": p["about"], "match": round(best, 2), "deg": p["deg"]})
    return sorted(out, key=lambda m: -m["match"])[:3]


def novelty(F, w=8):
    n = F.shape[1]
    Fn = (F - F.mean(axis=1, keepdims=True)) / (F.std(axis=1, keepdims=True) + 1e-9)
    Fn /= np.linalg.norm(Fn, axis=0, keepdims=True) + 1e-9
    S = Fn.T @ Fn
    k = np.ones((2 * w, 2 * w)); k[:w, w:] = -1; k[w:, :w] = -1
    g = np.outer(np.hanning(2 * w), np.hanning(2 * w)); k *= g
    nov = np.zeros(n)
    Sp = np.pad(S, w, mode="edge")
    for i in range(n):
        nov[i] = (Sp[i:i + 2 * w, i:i + 2 * w] * k).sum()
    return np.maximum(nov, 0), S


def analyze(path):
    sr0, x = load_any(path)
    mono = x.mean(axis=1) if x.ndim == 2 else x
    lufs = levels.lufs(x if x.ndim == 2 else x[:, None], sr0)
    y = resample_poly(mono, 22050, sr0) if sr0 != 22050 else mono
    sr = 22050
    dur = len(y) / sr
    if dur < 20:
        raise ValueError("need at least 20 seconds of music")
    env, fps = onset_env(y, sr)
    bpm = refine_tempo(env, fps, estimate_tempo(env, fps))
    beats = track_beats(env, fps, bpm, tightness=400.0) + (2048 - 512) / sr
    beats = beats[beats < dur]
    if len(beats) > 8:  # the tracker can start late on a soft intro: extend the grid back to the start (and on to the end)
        per = float(np.median(np.diff(beats)))
        while beats[0] - per > -0.05:
            beats = np.r_[max(0.0, beats[0] - per), beats]
        while beats[-1] + per < dur - 0.05:
            beats = np.r_[beats, beats[-1] + per]
    if len(beats) > 8:  # the tempo the beats actually keep (least-squares slope)
        bpm = float(60 / np.polyfit(np.arange(len(beats)), beats, 1)[0])
    C, B, cfps, coff = chroma(y, sr)
    key_root, key_q, kconf, kmargin = key_of(C.sum(axis=1))
    # beat-synchronous features
    idx = np.clip(((beats - coff) * cfps).astype(int), 0, C.shape[1] - 1)
    segs = list(zip(np.r_[0, idx], np.r_[idx, C.shape[1]]))
    Cb = np.stack([C[:, a:max(b, a + 1)].mean(axis=1) for a, b in segs], axis=1)
    Bb = np.stack([B[:, a:max(b, a + 1)].mean(axis=1) for a, b in segs], axis=1)
    chords, fit = chords_per_beat(Cb)
    # downbeat phase: chord changes land on bar starts
    changes = np.array([chords[i] != chords[i - 1] for i in range(1, len(chords))] + [False])
    phase = int(np.argmax([changes[(np.arange(len(changes)) % 4) == ((p - 1) % 4)].sum() for p in range(4)]))
    bar_starts = list(range(phase, len(chords) - 3, 4))
    bars = []
    for b in bar_starts:
        c = Counter(chords[b:b + 4]).most_common(1)[0][0]
        d, rn, dia = roman(c[0], c[1], key_root, key_q)
        bars.append({"t": float(beats[min(b, len(beats) - 1)]) if len(beats) else 0.0, "chord": NOTE[c[0]] + ("m" if c[1] == "min" else ""), "roman": rn, "deg": d})
    seq = [b["roman"] for b in bars]
    loop = best_loop(seq)
    loop_info = None
    if loop:
        g, count, score = loop
        degs = [next((b["deg"] for b in bars if b["roman"] == r), None) for r in g]
        loop_info = {"roman": g, "chords": [next(b["chord"] for b in bars if b["roman"] == r) for r in g], "repeats": count,
                     "coverage": round(min(1.0, count * len(g) / max(1, len(seq))), 2), "deg": degs if None not in degs else None,
                     "patterns": match_patterns(degs, key_q) if None not in degs else []}
    # structure from bar-level features
    nb = len(bar_starts)
    F = np.vstack([np.stack([Cb[:, b:b + 4].mean(axis=1) for b in bar_starts], axis=1), 2.0 * np.stack([Bb[:, b:b + 4].mean(axis=1) for b in bar_starts], axis=1)])
    energy = np.array([Bb[:, b:b + 4].mean() for b in bar_starts])
    nov, S = novelty(F, w=4 if nb < 100 else 8)
    # sections change where the sound changes (novelty) and, above all, where the level steps up or down
    le = np.log(energy + 1e-6)
    estep = np.array([abs(le[i:i + 4].mean() - le[max(0, i - 4):i].mean()) if 2 <= i <= nb - 2 else 0 for i in range(nb)])
    score = nov / (nov.max() + 1e-9) + 2.5 * estep / (estep.max() + 1e-9)
    cand = [i for i in range(2, nb - 2) if score[i] >= score[max(0, i - 2):i + 3].max() and score[i] > np.percentile(score, 30)]
    bounds = [0]
    for c in cand:
        snapped = int(round(c / 4) * 4)  # sections come in multiples of 4 bars (phrases)
        if snapped - bounds[-1] >= 4 and nb - snapped >= 4 and snapped not in bounds:
            bounds.append(snapped)
    bounds.append(nb)
    sections = []
    for a, b in zip(bounds[:-1], bounds[1:]):
        sections.append({"bar": a, "bars": b - a, "feat": F[:, a:b].mean(axis=1), "energy": float(energy[a:b].mean())})
    # cluster sections by similarity -> repeat labels A, B, C...
    labels, protos, pe = [], [], []
    for s in sections:
        v = s["feat"] / (np.linalg.norm(s["feat"]) + 1e-9)
        # same material = similar sound AND similar level (an intro is often the verse without drums)
        sims = [float(v @ p) if max(s["energy"], q) / max(1e-9, min(s["energy"], q)) < 1.35 else -1 for p, q in zip(protos, pe)]
        if sims and max(sims) > 0.97:
            labels.append(int(np.argmax(sims)))
        else:
            protos.append(v); pe.append(s["energy"]); labels.append(len(protos) - 1)
    # neighbours with the same label are one section (the novelty curve also fires on every loop restart)
    merged, mlabels = [], []
    for sec, l in zip(sections, labels):
        if mlabels and mlabels[-1] == l:
            m = merged[-1]; tot = m["bars"] + sec["bars"]
            m["energy"] = (m["energy"] * m["bars"] + sec["energy"] * sec["bars"]) / tot
            m["feat"] = (m["feat"] * m["bars"] + sec["feat"] * sec["bars"]) / tot; m["bars"] = tot
        else:
            merged.append(dict(sec)); mlabels.append(l)
    sections, labels = merged, mlabels
    counts = Counter(labels)
    e = np.array([s["energy"] for s in sections]); ez = (e - e.mean()) / (e.std() + 1e-9)
    cand_ch = [l for l in counts if counts[l] >= 2]
    chorus = max(cand_ch, key=lambda l: np.mean([ez[i] for i, x in enumerate(labels) if x == l]) + 0.4 * counts[l]) if cand_ch else None
    inner = Counter(labels[1:-1])
    vc = [l for l in inner if inner[l] >= 2 and l != chorus]
    verse = max(vc, key=lambda l: sum(sections[i]["bars"] for i, x in enumerate(labels) if x == l)) if vc else None
    vE = np.mean([sections[i]["energy"] for i, x in enumerate(labels) if x == verse]) if verse is not None else None
    names, seen = [], Counter()
    last = len(sections) - 1
    for i, (s, l) in enumerate(zip(sections, labels)):
        if l == chorus:
            n = "Chorus"
        elif i == 0 and (l != verse or (vE and s["energy"] < 0.8 * vE)):
            n = "Intro"
        elif i == last and (l != verse or (vE and s["energy"] < 0.8 * vE)):
            n = "Outro"
        elif l == verse:
            n = "Verse"
        elif counts[l] == 1 and i > len(sections) / 2:
            n = "Bridge"
        elif i + 1 < len(labels) and labels[i + 1] == chorus and s["bars"] <= 8:
            n = "Pre"
        else:
            n = "Break" if ez[i] < -0.5 else "Verse"
        seen[n] += 1
        s["name"] = n if seen[n] == 1 else f"{n} {seen[n]}"
        s["label"] = chr(65 + l)
        s["t"] = bars[s["bar"]]["t"] if s["bar"] < len(bars) else dur
    first_ch = next((s for s in sections if s["name"].startswith("Chorus")), None)
    # big energy jumps that look like drops (EDM): bass-heavy step up
    # drops: a section that arrives with a big jump in level and bass over the one before
    low = lambda sec: float(np.mean([Bb[0, b:b + 4].mean() for b in bar_starts[sec["bar"]:sec["bar"] + sec["bars"]]]))
    drops = [s["bar"] + 1 for k, s in enumerate(sections) if k and s["energy"] > 1.6 * sections[k - 1]["energy"] and low(s) > low(sections[k - 1])]
    conventions = []
    if first_ch:
        conventions.append(("Hook early", first_ch["t"] <= 45, f"first chorus at {first_ch['t']:.0f}s"))
    intro = sections[0] if sections and sections[0]["name"] == "Intro" else None
    conventions.append(("Short intro", (intro["bars"] * 4 * 60 / bpm if intro else 0) <= 15, f"intro {intro['bars'] if intro else 0} bars"))
    conventions.append(("Radio length", 150 <= dur <= 240, f"{int(dur // 60)}:{int(dur % 60):02d}"))
    if loop_info:
        conventions.append(("Repeating chord loop", loop_info["coverage"] >= 0.5, f"{'–'.join(loop_info['roman'])} covers {int(loop_info['coverage'] * 100)}% of the song"))
    nch = sum(1 for s in sections if s["name"].startswith("Chorus"))
    conventions.append(("Chorus repeats 3+ times", nch >= 3, f"{nch} choruses found"))
    feats = features(x, sr0, y, sr, B, cfps, coff, env, fps, beats, phase, bars, key_q, bpm)
    return {
        "features": feats,
        "duration": round(dur, 1), "bpm": round(bpm, 1), "key": f"{NOTE[key_root]} {key_q}",
        "key_confidence": "clear" if kmargin > 0.03 else "ambiguous (could be its relative major/minor)",
        "lufs": round(lufs, 1), "loop": loop_info, "bars": bars,
        "sections": [{k: (round(v, 2) if isinstance(v, float) else v) for k, v in s.items() if k != "feat"} for s in sections],
        "form": [[s["name"], s["bars"]] for s in sections],
        "first_chorus_s": round(first_ch["t"], 1) if first_ch else None,
        "lifts_at_bar": drops,
        "conventions": [{"name": n, "ok": bool(ok), "detail": d} for n, ok, d in conventions],
        "chord_fit": round(float(np.mean(fit)), 2),
    }


def library():
    return {"patterns": PATTERNS, "structures": STRUCTURES}


# ---------------------------------------------------------------------------
# A set of analysed songs -> their shared "DNA"
# ---------------------------------------------------------------------------
def summarize(results):
    ok = [r for r in results if r.get("bpm")]
    if not ok:
        return {"songs": 0}
    med = lambda xs: round(float(np.median(xs)), 1) if xs else None
    bpms = [r["bpm"] for r in ok]
    buckets = Counter(f"{int(b // 10 * 10)}–{int(b // 10 * 10 + 9)}" for b in bpms)
    modes = Counter(r["key"].split()[1] for r in ok)
    keys = Counter(r["key"] for r in ok)
    pats = Counter(p["name"] for r in ok if r.get("loop") for p in r["loop"]["patterns"][:1])
    loops = Counter("–".join(r["loop"]["roman"]) for r in ok if r.get("loop"))
    shapes = Counter(" → ".join(n for n, _ in _collapse(r["form"])) for r in ok if r.get("form"))
    conv = Counter(c["name"] for r in ok for c in r.get("conventions", []) if c["ok"])
    return {
        "songs": len(ok),
        "bpm_median": med(bpms), "bpm_ranges": buckets.most_common(4),
        "modes": modes.most_common(), "keys": keys.most_common(5),
        "patterns": pats.most_common(6), "loops": loops.most_common(6), "forms": shapes.most_common(4),
        "first_chorus_median_s": med([r["first_chorus_s"] for r in ok if r.get("first_chorus_s") is not None]),
        "duration_median_s": med([r["duration"] for r in ok]), "lufs_median": med([r["lufs"] for r in ok if r.get("lufs") is not None and np.isfinite(r["lufs"])]),
        "conventions": [[n, f"{c}/{len(ok)}"] for n, c in conv.most_common()],
    }


def _collapse(form):
    out = []
    for n, b in form:
        k = n.split(" ")[0]
        if not out or out[-1][0] != k:
            out.append([k, b])
    return out


# ---------------------------------------------------------------------------
# Genre-study features: numbers that separate one style from another
# ---------------------------------------------------------------------------
FEATURE_INFO = {  # name: (what it means, unit)
    "bpm": ("tempo", "BPM"), "minor": ("share of minor key", "0-1"), "brightness": ("spectral centroid: how bright/dark the mix is", "Hz"),
    "low_end": ("energy below 150 Hz as a share of the mix", "%"), "sub": ("energy below 60 Hz", "%"),
    "dynamics": ("crest factor: peak over average level (low = squashed)", "dB"), "movement": ("level change between quiet and loud parts", "dB"),
    "busyness": ("onsets per second", "/s"), "swing": ("how late the off-beat 8ths land (0 straight, 0.33 triplet feel)", "beat"),
    "four_floor": ("kick on every beat (1 = four-on-the-floor)", "0-1"), "backbeat": ("snare/clap weight on beats 2 and 4", "0-1"),
    "halftime": ("snare weight on beat 3 only (halftime feel)", "0-1"), "width": ("stereo side energy vs centre", "%"),
    "chord_changes": ("chord changes per bar", "/bar"), "chord_variety": ("different chords used", "count"), "loudness": ("integrated loudness", "LUFS"),
}


def features(x, sr0, y, sr, B, cfps, coff, env, fps, beats, phase, bars, key_q, bpm):  # noqa: C901
    out = {"bpm": round(bpm, 1), "minor": 1.0 if key_q == "minor" else 0.0}
    f, _, Z = stft(y, sr, nperseg=2048, noverlap=1024, boundary=None, padded=False)
    P = np.abs(Z) ** 2
    tot = P.sum(axis=0) + 1e-12
    out["brightness"] = round(float(np.median((f[:, None] * P).sum(axis=0) / tot)), 0)
    out["low_end"] = round(float(P[f < 150].sum() / P.sum() * 100), 1)
    out["sub"] = round(float(P[f < 60].sum() / P.sum() * 100), 1)
    blk = int(sr * 0.4)
    rms = np.sqrt(np.array([np.mean(y[i:i + blk] ** 2) for i in range(0, len(y) - blk, blk)]) + 1e-12)
    loud = rms[rms > rms.max() * 0.05]
    out["dynamics"] = round(float(20 * np.log10(np.abs(y).max() / (np.sqrt(np.mean(y ** 2)) + 1e-12))), 1)
    out["movement"] = round(float(np.percentile(20 * np.log10(loud), 95) - np.percentile(20 * np.log10(loud), 10)), 1) if len(loud) > 4 else 0.0
    pk = [i for i in range(1, len(env) - 1) if env[i] > env[i - 1] and env[i] >= env[i + 1] and env[i] > 0.15]
    out["busyness"] = round(len(pk) / (len(env) / fps), 2)
    # swing: where do the off-beat 8ths actually land between two beats?
    if len(beats) > 16:
        per = float(np.median(np.diff(beats)))
        best, sw = -1, 0.0
        for d in np.arange(0.0, 0.2, 0.01):
            idx = np.clip(((beats[:-1] + per * (0.5 + d) - (2048 - 512) / sr) * fps).astype(int), 0, len(env) - 1)
            v = env[idx].mean()
            if v > best:
                best, sw = v, d
        out["swing"] = round(float(sw), 2)  # 0 straight .. ~0.17 hard swing (late off-beat 8ths, in beats)
    # short-window band onsets: kick (<150 Hz) and snare/clap (2-6 kHz), aligned to the moment of the hit
    n, hop = 1024, 256
    f2, _, Z2 = stft(y, sr, nperseg=n, noverlap=n - hop, boundary=None, padded=False)
    E = np.abs(Z2) ** 2
    lo = np.maximum(0, np.diff(np.log1p(E[f2 < 150].sum(axis=0) * 1e3)))
    mid = np.maximum(0, np.diff(np.log1p(E[(f2 >= 2000) & (f2 < 6000)].sum(axis=0) * 1e3)))
    def at(e, t):
        i = int((t * sr - n) / hop)  # a window first reaches a hit at time t when its end passes t
        return float(e[max(0, i - 2):i + 4].max()) if 0 <= i < len(e) else 0.0
    if len(beats) > 16:
        kb = np.array([at(lo, t) for t in beats]); kh = np.array([at(lo, (a + b) / 2) for a, b in zip(beats[:-1], beats[1:])])
        out["four_floor"] = round(float(np.mean(kb > np.percentile(lo, 75))) if kb.size else 0.0, 2)
        # snare pattern without trusting the downbeat: does the snare land on every other beat (backbeat),
        # and is it really only one beat in four (halftime)?
        sn = np.array([at(mid, t) for t in beats])
        m = [float(sn[k::4].mean()) if sn[k::4].size else 0.0 for k in range(4)]
        pairs = [m[0] + m[2], m[1] + m[3]]
        a = int(np.argmax(pairs))
        out["backbeat"] = round(pairs[a] / (sum(m) + 1e-9), 2)
        out["halftime"] = round(max(m[a], m[a + 2]) / (pairs[a] + 1e-9), 2) if out["backbeat"] > 0.6 else 0.5
    if x.ndim == 2 and x.shape[1] == 2:
        m = (x[:, 0] + x[:, 1]) / 2; sd = (x[:, 0] - x[:, 1]) / 2
        out["width"] = round(float(np.mean(sd ** 2) / (np.mean(m ** 2) + 1e-12) * 100), 1)
    ch = [b["chord"] for b in bars]
    out["chord_changes"] = round(sum(1 for a, b in zip(ch, ch[1:]) if a != b) / max(1, len(ch) - 1), 2)
    out["chord_variety"] = len(set(ch))
    return out
