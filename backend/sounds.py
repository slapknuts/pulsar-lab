"""Sound library: index Apple Loops, Logic's sound library and any sample-pack
folders, read the loop metadata the files carry, and serve them to the studio.

Metadata read straight from the files (no external tools):
  AIFF (Apple Loops)  COMM (length/rate), basc (beats, root, loop/one-shot), cate (category text)
  WAV                 fmt/data (length/rate), acid (ACIDized loops: beats, root, tempo), smpl (root note)
  CAF (Apple Loops)   desc/pakt/data (length/rate), info (text tags)
Anything missing is guessed from the file and folder names (bpm, key, kick/snare/pad/…).
Playback: files the browser can't decode (CAF, some AIFF) are converted once with macOS's
own `afconvert` (or ffmpeg) into a WAV cache.
"""
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import threading
import time
from pathlib import Path

AUDIO = {".wav", ".aif", ".aiff", ".caf", ".mp3", ".m4a", ".flac"}
DEFAULT_ROOTS = ["/Library/Audio/Apple Loops", "~/Library/Audio/Apple Loops", "/Library/Application Support/Logic",
                 "~/Music/Audio Music Apps/Apple Loops", "~/Music/Audio Music Apps/Samples", "~/Music/Samples"]
NOTE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FULL_BEAT = re.compile(r"\b(beat|beats|groove|drums|drum ?kit|kit|break|breakbeat)\b", re.I)
DRUM_STEM = re.compile(r"\b(kick|kicks|topper|hi ?hats?|hats?|snare|clap|shaker|tambourine|ride|cymbals?|crash|perc|percussion|toms?|rim|conga|bongo|cowbell)\b", re.I)
FX_WORDS = re.compile(r"\b(fx|sfx|riser|rise|uplifter|downlifter|impact|sweep|whoosh|transition|noise)\b", re.I)
INDEX_V = 4  # bump when describe() learns to read something new; older entries are read again on the next scan
# Apple Loops CAFs keep their labels (category, beat count, key, genre, descriptors) in a uuid chunk after the audio
APPLE_LOOP_UUID = bytes.fromhex("29819273b5bf4aefb78d62d1ef90bb2c")
APPLE_CAT = {"drums": "drums", "percussion": "percussion", "bass": "bass", "vocals": "vocal", "guitars": "guitar",
             "sound effect": "fx", "strings": "strings", "horn/wind": "brass", "brass": "brass", "woodwind": "brass",
             "texture/atmosphere": "pad", "mallets": "keys", "keyboards": "keys"}
CATS = [  # (category, words in the path that mean it); the first match wins, so specific before general
    ("kick", ["kick", "bd ", "bassdrum", "bass drum"]), ("snare", ["snare", "snr", "rim"]), ("clap", ["clap"]),
    ("hat", ["hihat", "hi-hat", "hi hat", "hat", "cymbal", "ride", "crash"]), ("percussion", ["perc", "conga", "bongo", "shaker", "tamb", "tom", "cowbell"]),
    ("drums", ["drum", "beat", "break", "groove", "kit", "top loop"]), ("bass", ["bass", "808", "sub"]),
    ("keys", ["piano", "keys", "rhodes", "organ", "wurli", "clav", "epiano"]), ("pad", ["pad", "atmos", "ambient", "drone", "texture"]),
    ("guitar", ["guitar", "gtr", "strum"]), ("strings", ["string", "violin", "cello", "orchestra"]), ("brass", ["brass", "horn", "trumpet", "sax", "trombone"]),
    ("vocal", ["vocal", "vox", "voice", "choir", "chant"]), ("fx", ["fx", "riser", "impact", "sweep", "whoosh", "noise", "downlifter", "transition"]),
    ("synth", ["synth", "lead", "arp", "pluck", "stab", "chord", "seq"]),
]


class Library:
    def __init__(self, out: Path):
        self.dir = out / "_sounds"; self.dir.mkdir(parents=True, exist_ok=True)
        self.cache = self.dir / "cache"; self.cache.mkdir(exist_ok=True)
        self.state = {"running": False, "done": 0, "found": 0, "current": ""}
        self.items = []
        f = self.dir / "index.json"
        if f.exists():
            try:
                self.items = json.loads(f.read_text())
            except Exception:
                self.items = []
        self.by_id = {i["id"]: i for i in self.items}

    # ---- roots ----
    def roots(self):
        f = self.dir / "roots.json"
        extra = json.loads(f.read_text()) if f.exists() else []
        allr = [os.path.expanduser(r) for r in DEFAULT_ROOTS] + extra
        allr = list(dict.fromkeys(allr))
        def count(r):
            deeper = [o for o in allr if o != r and o.startswith(r.rstrip(os.sep) + os.sep)]
            return sum(1 for i in self.items if i["path"].startswith(r.rstrip(os.sep) + os.sep) and not any(i["path"].startswith(o + os.sep) for o in deeper))
        def inside(r):  # the outermost other root this one sits in (the scan walks it as part of that one)
            outer = [o for o in allr if o != r and r.startswith(o.rstrip(os.sep) + os.sep)]
            return min(outer, key=len) if outer else None
        return [{"path": r, "exists": Path(r).is_dir(), "custom": r in extra, "count": count(r), "inside": inside(r)} for r in allr]

    def add_root(self, path):
        p = Path(os.path.expanduser(path.strip().strip('"').strip("'"))).resolve()
        check_folder(p)
        f = self.dir / "roots.json"
        extra = json.loads(f.read_text()) if f.exists() else []
        if str(p) not in extra:
            extra.append(str(p)); f.write_text(json.dumps(extra))
        return str(p)

    def remove_root(self, path):
        f = self.dir / "roots.json"
        extra = json.loads(f.read_text()) if f.exists() else []
        extra = [r for r in extra if r != path]; f.write_text(json.dumps(extra))

    # ---- scanning ----
    def scan(self):
        if self.state["running"]:
            return False
        threading.Thread(target=self._scan, daemon=True).start()
        return True

    def _scan(self):
        self.state.update(running=True, done=0, found=0, current="")
        old = {i["path"]: i for i in self.items}
        items, seen = [], set()
        allroots = self.roots()
        roots = [r["path"] for r in allroots if r["exists"]]
        offline = [r["path"].rstrip(os.sep) + os.sep for r in allroots if not r["exists"] and r["custom"]]
        # a root inside another root is walked once (e.g. "Logic Addons" and "Logic Addons/Pulsar Unpacked")
        roots = [r for r in roots if not any(o != r and (r + os.sep).startswith(o.rstrip(os.sep) + os.sep) for o in roots)]
        try:
            for root in roots:
                r = {"path": root}
                for dirpath, dirs, files in os.walk(r["path"]):
                    dirs[:] = [d for d in dirs if not d.startswith(".") and not d.endswith((".logicx", ".band"))]
                    self.state["current"] = dirpath[-80:]
                    for fn in files:
                        ext = os.path.splitext(fn)[1].lower()
                        if ext not in AUDIO or fn.startswith("."):
                            continue
                        p = os.path.join(dirpath, fn)
                        if p in seen:
                            continue
                        seen.add(p)
                        try:
                            st = os.stat(p)
                        except OSError:
                            continue
                        prev = old.get(p)
                        if prev and prev.get("mtime") == int(st.st_mtime) and (ext != ".caf" or prev.get("v", 1) >= INDEX_V):
                            items.append(prev)
                        else:
                            try:
                                items.append(describe(p, st, r["path"]))
                            except Exception:
                                continue
                        self.state["found"] = len(items)
                    self.state["done"] += 1
            # a drive that isn't mounted keeps its entries; they come back to life when it's plugged in again
            online = [r.rstrip(os.sep) + os.sep for r in roots]
            items += [i for i in self.items if i["path"] not in seen and any(i["path"].startswith(o) for o in offline)
                      and not any(i["path"].startswith(o) for o in online)]
            self.items = items; self.by_id = {i["id"]: i for i in items}
            (self.dir / "index.json").write_text(json.dumps(items))
        finally:
            self.state.update(running=False, current="")

    # ---- unpack .pkg installers (Logic sound packs) ----
    def unpack_pkgs(self, folder, dest=None):
        """Import every loop/sample pack under `folder`, whatever it's wrapped in:
        flat .pkg installers (pkgutil), old bundle .pkg/.mpkg installers (Archive.pax.gz), disk images
        (.dmg, mounted read-only), .zip archives. Only audio is kept, folders preserved, under
        `dest/<pack>`. Loose audio in the folder needs no unpacking: it's indexed where it is.
        Nothing is installed system-wide and the originals are left alone."""
        folder = Path(os.path.expanduser(folder.strip().strip('"').strip("'"))).resolve()
        check_folder(folder)
        if self.state.get("unpacking"):
            raise ValueError("already unpacking")
        dest = Path(os.path.expanduser(dest)).resolve() if dest else folder / "Pulsar Unpacked"
        packs, loose, unsupported = _find_packs(folder, dest)
        def done(p):  # imported before AND something came out of it (an empty result is retried with newer readers)
            o = dest / _pack_name(p)
            return (o / ".unpacked").exists() and any(f.is_file() and f.name != ".unpacked" for f in o.rglob("*"))
        todo = [p for p in packs if not done(p)]
        if not packs and not loose:
            raise ValueError("no packs (.pkg, .mpkg, .dmg, .zip) or audio files in that folder" + (f"; found {sum(unsupported.values())} files in formats this can't read ({', '.join(unsupported)})" if unsupported else ""))
        dest.mkdir(parents=True, exist_ok=True)
        need = sum(_size(p) for p in todo)
        free = shutil.disk_usage(dest).free
        if free < need * 2.2:
            raise ValueError(f"not enough space on that drive: the new packs are {need / 1e9:.1f} GB and unpacking needs about {need * 2.2 / 1e9:.0f} GB free; there is {free / 1e9:.0f} GB")
        u = self.state["unpack"] = {"total": len(todo), "done": 0, "current": "", "files": 0, "errors": [], "dest": str(dest),
                                    "skipped": len(packs) - len(todo), "loose": loose, "unsupported": unsupported}
        self.state["unpacking"] = True

        def run():
            try:
                for pack in todo:
                    u["current"] = pack.name
                    out = dest / _pack_name(pack)
                    tmp = dest / f".tmp-{_pack_name(pack)}"
                    if tmp.exists():
                        _rmtree(tmp)
                    tmp.mkdir(parents=True)
                    try:
                        for note in (_open_pack(pack, tmp) or []):
                            u["errors"].append(note)
                        # a disk image or zip may itself contain installers: open those too (one level)
                        for inner in [p for p in tmp.rglob("*") if p.suffix.lower() in (".pkg", ".mpkg", ".zip") and not any(q.suffix.lower() in (".pkg", ".mpkg") for q in p.parents if q != tmp)]:
                            sub = tmp / f".inner-{inner.stem}"; sub.mkdir(exist_ok=True)
                            try:
                                _open_pack(inner, sub)
                            except Exception as e:
                                u["errors"].append(f"{pack.name} → {inner.name}: {str(e)[:160]}")
                        n = 0
                        for f in tmp.rglob("*"):
                            if f.is_file() and f.suffix.lower() in AUDIO | REX_EXT and not f.name.startswith("._") and not f.name.startswith("."):
                                rel = [x for x in f.relative_to(tmp).parts if x not in ("Payload",) and not x.startswith(".inner-") and not x.lower().endswith((".pkg", ".mpkg"))]
                                target = out.joinpath(*rel); target.parent.mkdir(parents=True, exist_ok=True)
                                if not target.exists():
                                    shutil.move(str(f), str(target)); n += 1
                        u["files"] += n
                        out.mkdir(parents=True, exist_ok=True)
                        if n:
                            (out / ".unpacked").write_text(pack.name)
                        if not n:
                            u["errors"].append(f"{pack.name}: opened, but no audio inside (instrument presets only?)")
                    except Exception as e:
                        u["errors"].append(f"{pack.name}: {str(e)[:200]}")
                    finally:
                        _rmtree(tmp)
                    u["done"] += 1
            finally:
                for left in dest.glob(".tmp-*"):
                    _rmtree(left)
                self.state["unpacking"] = False; u["current"] = ""
                try:
                    import rexconv
                    if rexconv.status()[0] == "ready" and any(p.suffix.lower() in REX_EXT for p in folder.rglob("*")):
                        u["current"] = "converting REX loops"
                        self.convert_rex(str(folder), str(dest / "REX converted"), background=False)
                        u["current"] = ""
                except Exception as e:
                    u["errors"].append(f"REX conversion: {str(e)[:160]}")
                for r in (str(dest), str(folder)):
                    try:
                        self.add_root(r)
                    except ValueError:
                        pass
                self.scan()

        threading.Thread(target=run, daemon=True).start()
        return {"pkgs": len(todo), "already": len(packs) - len(todo), "loose_audio": loose, "unsupported": unsupported,
                "dest": str(dest), "size_gb": round(need / 1e9, 1)}

    # ---- ReCycle REX loops -> WAV ----
    def convert_rex(self, folder, dest=None, background=True):
        import rexconv
        folder = Path(os.path.expanduser(folder.strip().strip('"').strip("'"))).resolve()
        check_folder(folder)
        st, detail = rexconv.status()
        if st != "ready":
            raise ValueError(detail + ". Get it free from Reason Studios (search 'REX Shared Library'), install, then restart Pulsar.")
        dest = Path(os.path.expanduser(dest)).resolve() if dest else (folder / "Pulsar Unpacked" if folder.name != "Pulsar Unpacked" else folder) / "REX converted"
        files = [p for p in folder.rglob("*") if p.suffix.lower() in REX_EXT and not p.name.startswith(".") and dest not in p.parents]
        if not files:
            raise ValueError("no .rx2 / .rex / .rcy files in that folder")
        r = self.state["rex"] = {"total": len(files), "done": 0, "converted": 0, "errors": [], "dest": str(dest), "running": True}

        def run():
            try:
                for f in files:
                    out = dest / f.relative_to(folder).with_suffix(".wav")
                    if not out.exists():
                        try:
                            rexconv.convert(f, out); r["converted"] += 1
                        except Exception as e:
                            r["errors"].append(f"{f.name}: {str(e)[:160]}")
                    r["done"] += 1
            finally:
                r["running"] = False
                try:
                    self.add_root(str(dest))
                except ValueError:
                    pass
                self.scan()

        if background:
            threading.Thread(target=run, daemon=True).start()
        else:
            run()
        return {"files": len(files), "dest": str(dest)}

    # ---- compose: choose loops that work together ----
    def duplicates(self):
        """Ids of extra copies of the same file (same name and size in another folder), e.g. a pack unpacked twice
        or Logic Addons that repeat installed Apple Loops. One copy of each stays visible: a copy that's online, then
        one outside a "Pulsar Unpacked" folder, then the shortest path. Nothing is deleted; the index keeps them all."""
        offline = self.offline_prefixes()
        sig = (id(self.items), len(self.items), offline)
        if getattr(self, "_dup_sig", None) == sig:
            return self._dups
        groups = {}
        for i in self.items:
            groups.setdefault((os.path.basename(i["path"]).lower(), i.get("size")), []).append(i)
        dups = set()
        for g in groups.values():
            if len(g) < 2:
                continue
            g.sort(key=lambda i: (bool(offline) and i["path"].startswith(offline), "/Pulsar Unpacked/" in i["path"], len(i["path"]), i["path"]))
            dups.update(i["id"] for i in g[1:])
        self._dup_sig, self._dups = sig, dups
        return dups

    def offline_prefixes(self):
        """Folders of indexed sounds that aren't reachable right now (an unplugged drive). Cheap: no counting."""
        f = self.dir / "roots.json"
        extra = json.loads(f.read_text()) if f.exists() else []
        allr = dict.fromkeys([os.path.expanduser(r) for r in DEFAULT_ROOTS] + extra)
        return tuple(r.rstrip(os.sep) + os.sep for r in allr if not Path(r).is_dir())

    def compose(self, genre_words=(), bpm=None, key=None, seed=0, avoid=()):
        """Pick a drum loop (two if possible: verse and chorus), bass, harmony, a lead/hook, a vocal and an fx,
        all at a tempo they can be stretched to, pitched parts within 2 semitones of one key, preferring loops
        written together (an Apple song set), then one pack. Loops on drives that aren't mounted are skipped."""
        import random
        rnd = random.Random(seed)
        offline = self.offline_prefixes()
        dups = self.duplicates()
        loops, n_off = [], 0
        for i in self.items:
            if i["kind"] != "loop" or not i.get("dur") or i["dur"] < 1.5 or i["id"] in avoid or i["id"] in dups:
                continue
            if offline and i["path"].startswith(offline):
                n_off += 1
                continue
            loops.append(i)
        if not loops:
            raise ValueError("no loops available: add or unpack your packs in SOUNDS first" + (f" ({n_off} are on a drive that isn't mounted)" if n_off else ""))
        words = [w.lower() for w in genre_words if w]
        tempo_pool = [fit_bpm(i) for i in loops if fit_bpm(i) and (not words or any(w in i["search"] for w in words))]
        if not bpm:
            bpm = float(sorted(tempo_pool)[len(tempo_pool) // 2]) if tempo_pool else 120.0
        roles = {"drums": ("drums", "percussion"), "bass": ("bass",), "harmony": ("keys", "pad", "strings", "guitar"),
                 "lead": ("synth", "guitar", "brass", "keys"), "vocal": ("vocal",), "fx": ("fx",)}
        pitched = {"bass", "harmony", "lead", "vocal"}

        def semis(i):
            if not key or not i.get("key"):
                return 0
            d = (NOTE.index(key.split()[0]) - NOTE.index(i["key"].split()[0])) % 12
            return d - 12 if d > 6 else d

        def fits(i, role):
            if role == "fx":
                return True
            if role in ("harmony", "lead") and FX_WORDS.search(i["name"]):  # a "Bell Riser FX" isn't a keys part
                return False
            fb = fit_bpm(i)
            if not fb or not 0.8 < bpm / fb < 1.25:  # unknown tempo, or a stretch big enough to smear
                return False
            if role in pitched:
                if not i.get("key"):
                    return False
                if key and abs(semis(i)) > 2:
                    return False
            return True

        def score(i, role, anchor):
            sc = rnd.random() * 1.5
            if role == "drums":  # the drum part plays alone: a full beat, not a kick or hat stem on its own
                sc += 4 if FULL_BEAT.search(i["name"]) else -4 if DRUM_STEM.search(i["name"]) else 0
            if words and any(w in i["search"] for w in words):
                sc += 4
            fb = fit_bpm(i)
            if fb:
                r = bpm / fb
                sc += 3 if abs(r - 1) < 0.03 else 2 if abs(r - 1) < 0.1 else 0
                if fb != i.get("bpm"):
                    sc -= 0.5  # estimated or folded tempo: slightly less sure
            if role in pitched and i.get("key"):
                sc += 2 - 0.6 * abs(semis(i))
                if key and i.get("keytype") != "both" and i["key"].endswith("minor") != key.endswith("minor"):
                    sc -= 1.5
            if not anchor:
                sc += 1.2 * len(set_roles.get(song_set(i), ()))
            else:
                if song_set(i) == anchor[0]:
                    sc += 5  # written to play together
                elif i["pack"] == anchor[1]:
                    sc += 2.5
            return sc

        # how many parts each song set could supply at this tempo: the first pick prefers sets that can fill the song
        set_roles = {}
        for i in loops:
            for role, cats in roles.items():
                if role != "fx" and i["cat"] in cats and fits(i, "drums"):  # tempo check only; the key isn't set yet
                    set_roles.setdefault(song_set(i), set()).add(role)

        picks, anchor = {}, None
        for role in ("drums", "harmony", "bass", "lead", "vocal", "fx"):
            taken = {p["id"] for ps in picks.values() for p in ps}
            cand = [i for i in loops if i["cat"] in roles[role] and i["id"] not in taken and fits(i, role)]
            cand.sort(key=lambda i: -score(i, role, anchor))
            cand = [i for i in cand[:40] if os.path.exists(i["path"])]  # last check: the file is really there
            if not cand:
                continue
            if not key and role == "harmony" and cand[0].get("key"):
                key = cand[0]["key"] if cand[0]["key"].endswith("minor") else cand[0]["key"] + " major"
            if role == "drums":  # a main groove and a bigger one: two different loops, not two copies of one name
                second = next((i for i in cand[1:] if i["name"].lower() != cand[0]["name"].lower()), None)
                picks[role] = [cand[0]] + ([second] if second else [])
            else:
                picks[role] = cand[:1]
            if anchor is None:
                anchor = (song_set(cand[0]), cand[0]["pack"])
        key = key or "A minor"
        out = {r: [{k: v for k, v in i.items() if k != "search"} | {"semitones": semis(i) if r in pitched else 0, "fit_bpm": fit_bpm(i)} for i in ps]
               for r, ps in picks.items()}
        return {"bpm": round(bpm, 1), "key": key if (" " in key) else key + " major", "loops": out,
                "anchor_pack": anchor[1] if anchor else None, "offline": n_off}

    def add_file(self, path):
        """Index one new file right away (no full rescan)."""
        p = str(Path(path).resolve()); st = os.stat(p)
        root = next((r["path"] for r in self.roots() if p.startswith(r["path"].rstrip(os.sep) + os.sep)), os.path.dirname(p))
        item = describe(p, st, root)
        self.items = [i for i in self.items if i["path"] != p] + [item]; self.by_id[item["id"]] = item
        (self.dir / "index.json").write_text(json.dumps(self.items))
        return item

    # ---- search ----
    def search(self, q="", kind="", cat="", bpm=None, near=None, limit=200):
        words = [w for w in re.split(r"\s+", q.lower().strip()) if w]
        out, dups = [], self.duplicates()
        for i in self.items:
            if i["id"] in dups:
                continue
            hay = i["search"]
            if words and not all(w in hay for w in words):
                continue
            if kind and i["kind"] != kind:
                continue
            if cat and i["cat"] != cat:
                continue
            if near and bpm and (i["kind"] != "loop" or not i.get("bpm") or abs(i["bpm"] - bpm) > near):
                continue
            out.append(i)
            if len(out) >= limit:
                break
        return out

    # ---- playback file ----
    def playable(self, sid):
        i = self.by_id.get(sid)
        if not i:
            return None
        p = Path(i["path"])
        if p.suffix.lower() in (".wav", ".mp3"):
            return p
        out = self.cache / f"{sid}.wav"
        if out.exists():
            return out
        af = shutil.which("afconvert") or ("/usr/bin/afconvert" if Path("/usr/bin/afconvert").exists() else None)
        if af and subprocess.run([af, "-f", "WAVE", "-d", "LEI16", str(p), str(out)], capture_output=True).returncode == 0:
            return out
        ff = shutil.which("ffmpeg") or next((x for x in ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"] if Path(x).exists()), None)
        if ff and subprocess.run([ff, "-v", "error", "-y", "-i", str(p), str(out)], capture_output=True).returncode == 0:
            return out
        return p  # last resort: let the browser try


PACK_EXT = (".pkg", ".mpkg", ".dmg", ".zip", ".cue")
REX_EXT = {".rx2", ".rex", ".rcy"}
CANT_READ = {".rx2": "ReCycle REX2", ".rex": "ReCycle REX", ".rcy": "ReCycle", ".sd2": "Sound Designer II", ".sit": "StuffIt archive",
             ".sitx": "StuffIt archive", ".rar": "RAR archive", ".7z": "7-Zip archive", ".exs": "Logic sampler preset", ".nki": "Kontakt preset", ".ncw": "Kontakt compressed audio"}


def _pack_name(p):
    return re.sub(r"[^\w .()-]+", "_", p.stem)[:80]


def _size(p):
    if p.suffix.lower() == ".cue":
        import cdimage
        return sum(f.stat().st_size for f in {t["file"] for t in cdimage.parse_cue(p)})
    return p.stat().st_size if p.is_file() else sum(f.stat().st_size for f in p.rglob("*") if f.is_file())


def _find_packs(folder, dest):
    packs, loose, unsupported = [], 0, {}
    for dirpath, dirs, files in os.walk(folder):
        d = Path(dirpath)
        if d == dest or dest in d.parents:
            dirs[:] = []; continue
        keep = []
        for x in dirs:
            if x.startswith("."):
                continue
            if x.lower().endswith((".pkg", ".mpkg")):  # bundle installer: one pack, don't walk inside
                packs.append(d / x)
            elif not x.lower().endswith((".app", ".logicx", ".band")):
                keep.append(x)
        dirs[:] = keep
        for f in files:
            if f.startswith("."):
                continue
            ext = os.path.splitext(f)[1].lower()
            if ext in PACK_EXT:
                packs.append(d / f)
            elif ext in AUDIO:
                loose += 1
            elif ext in CANT_READ:
                unsupported[CANT_READ[ext]] = unsupported.get(CANT_READ[ext], 0) + 1
    # .bin files that no .cue points at can't be read (we don't know the track layout)
    cued = set()
    for c in [p for p in packs if p.suffix.lower() == ".cue"]:
        try:
            import cdimage
            cued |= {str(Path(t["file"]).resolve()).lower() for t in cdimage.parse_cue(c)}
        except Exception:
            pass
    for b in folder.rglob("*.bin"):
        if str(b.resolve()).lower() not in cued and dest not in b.parents and not b.name.startswith("."):
            unsupported["BIN without a .cue"] = unsupported.get("BIN without a .cue", 0) + 1
    return sorted(packs), loose, unsupported


def _open_pack(pack, tmp):
    """Unwrap one pack into tmp (audio extracted later)."""
    ext = pack.suffix.lower()
    if ext == ".cue":  # CD image: audio tracks -> WAVs (split per sound), data tracks opened read-only
        import cdimage
        n, notes = cdimage.extract(pack, tmp)
        return notes
    if ext == ".zip":
        import zipfile
        with zipfile.ZipFile(pack) as z:
            for m in z.infolist():
                n = m.filename
                if m.is_dir() or "__MACOSX" in n or os.path.splitext(n)[1].lower() not in AUDIO | REX_EXT | {".pkg", ".mpkg", ".zip"}:
                    continue
                target = (tmp / n).resolve()
                if tmp.resolve() not in target.parents:
                    continue  # no writing outside the temp folder
                target.parent.mkdir(parents=True, exist_ok=True)
                with z.open(m) as src, open(target, "wb") as dst:
                    shutil.copyfileobj(src, dst)
        return
    if ext == ".dmg":
        mnt = tmp / ".mnt"; mnt.mkdir()
        r = subprocess.run(["hdiutil", "attach", "-readonly", "-nobrowse", "-noverify", "-noautoopen", "-mountpoint", str(mnt), str(pack)], capture_output=True, text=True)
        if r.returncode:
            raise RuntimeError("couldn't open the disk image: " + (r.stderr or r.stdout).strip()[:160])
        try:
            for f in mnt.rglob("*"):
                if f.is_file() and f.suffix.lower() in AUDIO | REX_EXT | {".pkg", ".zip"} and not f.name.startswith("."):
                    t = tmp / "dmg" / f.relative_to(mnt); t.parent.mkdir(parents=True, exist_ok=True); shutil.copy2(f, t)
                elif f.is_dir() and f.suffix.lower() in (".pkg", ".mpkg"):
                    shutil.copytree(f, tmp / "dmg" / f.relative_to(mnt), dirs_exist_ok=True)
        finally:
            subprocess.run(["hdiutil", "detach", str(mnt), "-force"], capture_output=True)
            try:
                mnt.rmdir()
            except OSError:
                pass
        return
    if pack.is_dir():  # old bundle installers: Contents/Archive.pax.gz, or .mpkg with Contents/Packages/*.pkg
        archives = list(pack.rglob("Archive.pax.gz")) + list(pack.rglob("Archive.pax"))
        if not archives:
            raise RuntimeError("old installer without an Archive.pax inside")
        for k, a in enumerate(archives):
            out = tmp / f"part{k}"; out.mkdir()
            r = subprocess.run(["pax", "-r", "-z" if a.suffix == ".gz" else "-v", "-f", str(a)], cwd=out, capture_output=True, text=True) if a.suffix == ".gz" else \
                subprocess.run(["pax", "-r", "-f", str(a)], cwd=out, capture_output=True, text=True)
            if r.returncode:
                raise RuntimeError("pax: " + (r.stderr or "").strip()[:160])
        return
    tool = shutil.which("pkgutil") or "/usr/sbin/pkgutil"
    if not Path(tool).exists():
        raise RuntimeError("pkgutil not found (this needs macOS)")
    tmp.rmdir()  # pkgutil wants to create the folder itself
    r = subprocess.run([tool, "--expand-full", str(pack), str(tmp)], capture_output=True, text=True)
    if r.returncode:
        tmp.mkdir(exist_ok=True)
        raise RuntimeError((r.stderr or r.stdout).strip()[:200])



def _rmtree(p):
    """Delete our own temp folder even when the installer left read-only directories in it."""
    def fix(func, path, _exc):
        try:
            os.chmod(path, 0o700); os.chmod(os.path.dirname(path), 0o700); func(path)
        except OSError:
            pass
    for d, dirs, files in os.walk(p):
        try:
            os.chmod(d, 0o700)
        except OSError:
            pass
    shutil.rmtree(p, onerror=fix)


def check_folder(p: Path):
    """Explain why a folder can't be used, in terms the person can act on."""
    try:
        if p.is_dir():
            os.listdir(p)
            return
    except PermissionError:
        raise ValueError(f"macOS is blocking the server from {p}. Allow it: System Settings → Privacy & Security → Files and Folders → "
                         "Terminal → turn on 'Removable Volumes' (or give Terminal Full Disk Access), then restart Pulsar.")
    if str(p).startswith("/Volumes/"):
        vol = "/".join(str(p).split("/")[:3])
        if not Path(vol).exists():
            raise ValueError(f"the drive {vol} isn't connected (check the exact name in Finder)")
        raise ValueError(f"{p} isn't there; the drive is connected, so check the folder name in Finder (capitals and spaces count)"
                         " — or macOS may be hiding it from Terminal: System Settings → Privacy & Security → Files and Folders → Terminal → Removable Volumes")
    raise ValueError(f"{p} doesn't exist")


def pick_folder(prompt="Choose a folder"):
    """Native macOS folder chooser (runs on the Mac the server is on). Returns a path or None if cancelled."""
    osa = shutil.which("osascript") or "/usr/bin/osascript"
    if not Path(osa).exists():
        raise ValueError("folder picker needs macOS — type the path instead")
    r = subprocess.run([osa, "-e", f'POSIX path of (choose folder with prompt "{prompt}")'], capture_output=True, text=True, timeout=600)
    if r.returncode != 0:
        return None  # cancelled
    return r.stdout.strip().rstrip("/") or None


# ---------------------------------------------------------------------------
# metadata
# ---------------------------------------------------------------------------
def _ieee_ext(b):  # 80-bit float (AIFF sample rate)
    exp = ((b[0] & 0x7F) << 8) | b[1]; mant = int.from_bytes(b[2:10], "big")
    return 0.0 if exp == 0 and mant == 0 else mant * 2.0 ** (exp - 16383 - 63)


def _read_chunks(p, ext):
    meta = {}
    with open(p, "rb") as f:
        head = f.read(12)
        if ext in (".aif", ".aiff") and head[:4] == b"FORM":
            while True:
                h = f.read(8)
                if len(h) < 8:
                    break
                cid, size = h[:4], struct.unpack(">I", h[4:])[0]
                if cid in (b"COMM", b"basc", b"cate") and size < 100000:
                    d = f.read(size)
                    if cid == b"COMM":
                        ch, frames = struct.unpack(">hI", d[:6]); meta["frames"] = frames; meta["sr"] = _ieee_ext(d[8:18])
                    elif cid == b"basc" and len(d) >= 18:
                        _, beats, root, scale, sn, sd, lt = struct.unpack(">IIHHHHH", d[:18])
                        meta.update(beats=beats, root=root, loop=(lt != 2), scale=scale)
                    else:
                        meta["tags"] = " ".join(t.decode("latin-1") for t in d.split(b"\0") if t.strip())[:300]
                else:
                    f.seek(size, 1)
                if size % 2:
                    f.seek(1, 1)
        elif ext == ".wav" and head[:4] == b"RIFF":
            while True:
                h = f.read(8)
                if len(h) < 8:
                    break
                cid, size = h[:4], struct.unpack("<I", h[4:])[0]
                if cid in (b"fmt ", b"acid", b"smpl") and size < 100000:
                    d = f.read(size)
                    if cid == b"fmt ":
                        meta["sr"] = struct.unpack("<I", d[4:8])[0]; meta["blockalign"] = struct.unpack("<H", d[12:14])[0]
                    elif cid == b"acid" and len(d) >= 24:
                        flags, root, _, _, beats, md, mn, tempo = struct.unpack("<IHHfIHHf", d[:24])
                        meta.update(beats=beats, root=root, loop=not (flags & 1), tempo=tempo)
                    elif cid == b"smpl" and len(d) >= 16:
                        meta.setdefault("root", struct.unpack("<I", d[12:16])[0])
                elif cid == b"data":
                    meta["databytes"] = size; f.seek(size, 1)
                else:
                    f.seek(size, 1)
                if size % 2:
                    f.seek(1, 1)
            if meta.get("databytes") and meta.get("blockalign"):
                meta["frames"] = meta["databytes"] // meta["blockalign"]
        elif ext == ".caf" and head[:4] == b"caff":
            f.seek(8)
            while True:
                h = f.read(12)
                if len(h) < 12:
                    break
                cid, size = h[:4], struct.unpack(">q", h[4:])[0]
                if size < 0:  # data chunk to end of file
                    if cid == b"data":
                        meta["cafdata"] = os.fstat(f.fileno()).st_size - f.tell() - 4
                    break
                if cid == b"data":  # uncompressed (PCM) CAFs have no pakt chunk: their length comes from the data size
                    meta["cafdata"] = size - 4  # minus the 4-byte edit count
                if cid in (b"desc", b"pakt", b"info") and size < 200000:
                    d = f.read(size)
                    if cid == b"desc":
                        meta["sr"] = struct.unpack(">d", d[:8])[0]
                        meta["cafbpp"], meta["caffpp"] = struct.unpack(">II", d[16:24])
                    elif cid == b"pakt":
                        meta["frames"] = struct.unpack(">q", d[8:16])[0]
                    else:
                        parts = d[4:].split(b"\0"); kv = dict(zip(parts[0::2], parts[1::2]))
                        txt = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in kv.items() if k}
                        meta["tags"] = " ".join(txt.values())[:300]
                        for k, v in txt.items():
                            if "tempo" in k:
                                try: meta["tempo"] = float(v)
                                except ValueError: pass
                            if "key" in k and v:
                                meta["keytxt"] = v
                elif cid == b"uuid" and 16 <= size < 200000:
                    d = f.read(size)
                    if d[:16] == APPLE_LOOP_UUID:
                        parts = d[20:].split(b"\0"); kv = dict(zip(parts[0::2], parts[1::2]))
                        a = {k.decode("latin-1").lower(): v.decode("latin-1").strip() for k, v in kv.items() if k}
                        meta["apple"] = a
                        try:
                            if int(a.get("beat count") or 0) > 0:
                                meta["beats"] = int(a["beat count"]); meta["loop"] = True
                        except ValueError:
                            pass
                        meta["tags"] = " ".join(a.get(k, "") for k in ("category", "subcategory", "genre", "descriptors")).replace(",", " ")[:300]
                else:
                    f.seek(size, 1)  # keep walking: the Apple label chunk comes after the audio data
            if not meta.get("frames") and meta.get("cafbpp") and meta.get("cafdata"):
                meta["frames"] = meta["cafdata"] // meta["cafbpp"] * max(1, meta.get("caffpp") or 1)
    return meta


def fit_bpm(i):
    """The tempo a loop is stretched from. Half- and double-time labels are folded into 70-180 BPM, and a loop with
    no tempo gets one from its length if exactly one whole bar count (1, 2, 4 or 8 bars of 4/4) lands in range."""
    b = i.get("bpm")
    if b:
        while b < 70:
            b *= 2
        while b > 180:
            b /= 2
        return round(b, 2)
    dur = i.get("dur")
    if not dur or i.get("kind") != "loop":
        return None
    est = [bars * 4 * 60 / dur for bars in (1, 2, 4, 8) if 70 <= bars * 4 * 60 / dur <= 180]
    return round(est[0], 2) if len(est) == 1 else None  # two bar counts fit = can't tell, so don't guess


def song_set(i):
    """Loops written together: same folder, same first two words ("Glitter Nights Beat", "Glitter Nights Synth Pad")."""
    return (os.path.dirname(i["path"]), " ".join(i["name"].split()[:2]).lower())


def _apple_key(a):
    """Apple Loops key signature + key type -> ("C#", "minor"|"major"|"both"|...) or (None, None)."""
    mk = re.match(r"([A-G])([#b])?", a.get("key signature") or "")  # [VERIFY] odd values like "Bc" are read as B
    if not mk:
        return None, None
    n = (mk.group(1) + (mk.group(2) or "")).replace("Db", "C#").replace("Eb", "D#").replace("Gb", "F#").replace("Ab", "G#").replace("Bb", "A#")
    n = {"Cb": "B", "Fb": "E"}.get(n, n)
    return (n, (a.get("key type") or "").lower() or None) if n in NOTE else (None, None)


def describe(p, st, root):
    ext = os.path.splitext(p)[1].lower()
    try:
        m = _read_chunks(p, ext)
    except Exception:
        m = {}
    name = os.path.splitext(os.path.basename(p))[0]
    rel = os.path.relpath(p, root)
    text = (rel + " " + m.get("tags", "")).lower().replace("_", " ").replace("-", " ")
    dur = (m["frames"] / m["sr"]) if m.get("frames") and m.get("sr") else None
    bpm = m.get("tempo") if m.get("tempo") and 40 < m.get("tempo", 0) < 250 else None
    if not bpm and m.get("beats") and dur:
        bpm = round(m["beats"] * 60 / dur, 2)
    mt = re.search(r"(\d{2,3})\s*bpm|bpm\s*(\d{2,3})|[ _-](\d{2,3})[ _-]", " " + name.lower() + " ")
    if not bpm and mt:
        v = int(next(g for g in mt.groups() if g))
        if 60 <= v <= 200:
            bpm = float(v)
    a = m.get("apple") or {}
    acat = (a.get("category") or "").lower()
    # Apple's genre/descriptor words ("Grooving", "Electric") would trip the path-word matcher, so it sees the path only
    path_text = rel.lower().replace("_", " ").replace("-", " ") if a else text
    by_name = next((c for c, ws in CATS if any(w in " " + path_text + " " for w in ws)), "other")
    cat = "other" if acat == "mixed" else APPLE_CAT.get(acat)  # Mixed = full little mixes: never a single part
    if cat == "keys" and "synth" in (a.get("subcategory") or "").lower():
        cat = "synth"
    if cat in ("keys", "synth") and by_name in ("bass", "pad"):  # "Synth Bass", "Synth Pad" filed under Keyboards
        cat = by_name
    cat = cat or by_name
    loop = m.get("loop")
    if loop is None:
        loop = bool(bpm) or ("loop" in text) or (dur is not None and dur > 3.5 and cat not in ("kick", "snare", "clap", "hat", "fx"))
        if dur is not None and dur < 1.2:
            loop = False
    key, keytype = None, None
    an, keytype = _apple_key(a)
    atonal = keytype in ("neither", "any")  # Apple marks these as fitting no key / every key: don't give them one
    if an and not atonal:
        key = an + (" minor" if keytype == "minor" else "")
    if not key and not atonal and m.get("root") is not None and 0 < m["root"] < 128 and (loop or cat in ("bass", "keys", "synth", "pad", "guitar", "strings", "brass", "vocal")):
        key = NOTE[m["root"] % 12] + (" minor" if m.get("scale") == 1 else "")
    mk = re.search(r"(?:^|[ _\-(])([A-G](?:#|b)?)\s?(m|min|minor|maj|major)?(?=$|[ _\-).])", name)
    if not key and not atonal and mk:
        n = mk.group(1).replace("Db", "C#").replace("Eb", "D#").replace("Gb", "F#").replace("Ab", "G#").replace("Bb", "A#")
        if n in NOTE:
            key = n + (" minor" if (mk.group(2) or "").startswith("m") and mk.group(2) not in ("maj", "major") else "")
    pack = rel.split(os.sep)[0] if os.sep in rel else os.path.basename(root)
    sid = hashlib.sha1(p.encode()).hexdigest()[:14]
    beats = m.get("beats") or (round(dur * bpm / 60) if bpm and dur and loop else None)
    return {"id": sid, "path": p, "name": name, "pack": pack, "ext": ext, "mtime": int(st.st_mtime), "size": st.st_size,
            "dur": round(dur, 2) if dur else None, "bpm": round(bpm, 1) if bpm else None, "beats": beats, "key": key,
            "root": m.get("root"), "kind": "loop" if loop else "oneshot", "cat": cat, "keytype": keytype, "v": INDEX_V,
            "search": f"{text} {cat} {'loop' if loop else 'one shot oneshot'} {key or ''} {int(bpm) if bpm else ''}".lower()}
