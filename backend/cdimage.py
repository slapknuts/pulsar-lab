"""BIN/CUE CD images (old sample CDs) -> audio files.

Audio tracks (CD-DA) become WAVs. Sample CDs often put many sounds on one track
separated by silence, so a track with several sounds is also cut into one file per
sound. Data tracks are pulled out as a plain .iso and opened read-only with macOS's
hdiutil (ISO 9660 / HFS discs); any WAV/AIFF on them is copied out. Sampler-format
discs (Akai, E-mu, Roland...) aren't readable this way; they're reported.
"""
import os
import re
import shutil
import subprocess
import wave
from pathlib import Path

import numpy as np

SECTOR_RAW = 2352


def _msf(t):
    m, s, f = (int(x) for x in t.split(":"))
    return (m * 60 + s) * 75 + f


def parse_cue(cue: Path):
    """-> list of tracks {file, num, mode, start (sector in its file)}"""
    tracks, cur_file = [], None
    for line in cue.read_text(errors="replace").splitlines():
        line = line.strip()
        m = re.match(r'FILE\s+"?(.+?)"?\s+(\w+)\s*$', line, re.I)
        if m:
            cur_file = cue.parent / m.group(1)
            if not cur_file.exists() or cur_file.name != Path(m.group(1)).name:  # name differs in case, or was renamed
                bins = [p for p in cue.parent.iterdir() if p.suffix.lower() in (".bin", ".img", ".iso")]
                cand = [p for p in bins if p.name.lower() == Path(m.group(1)).name.lower()] or [p for p in bins if p.stem.lower() == cue.stem.lower()] or (bins if len(bins) == 1 else [])
                cur_file = cand[0] if cand else cur_file
            continue
        m = re.match(r"TRACK\s+(\d+)\s+(\S+)", line, re.I)
        if m:
            tracks.append({"file": cur_file, "num": int(m.group(1)), "mode": m.group(2).upper(), "start": None})
            continue
        m = re.match(r"INDEX\s+01\s+(\d+:\d+:\d+)", line, re.I)
        if m and tracks and tracks[-1]["start"] is None:
            tracks[-1]["start"] = _msf(m.group(1))
    return [t for t in tracks if t["start"] is not None and t["file"] and Path(t["file"]).exists()]


def _sector_size(mode):
    return 2048 if mode in ("MODE1/2048", "MODE2/2048") else 2336 if mode == "MODE2/2336" else SECTOR_RAW


def _track_bytes(t, nxt):
    f = Path(t["file"]); ss = _sector_size(t["mode"])
    start = t["start"] * ss
    end = nxt["start"] * ss if nxt and nxt["file"] == t["file"] else f.stat().st_size
    return f, start, max(0, end - start)


def _write_wav(path, pcm16, sr=44100):
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(sr); w.writeframes(pcm16.astype("<i2").tobytes())


def _split_on_silence(x, sr=44100, thr_db=-55, gap=0.25, min_len=0.05):
    mono = np.abs(x.astype(np.float32)).max(axis=1) / 32768
    hop = 441
    env = np.array([mono[i:i + hop].max() for i in range(0, len(mono), hop)])
    loud = env > 10 ** (thr_db / 20)
    segs, start, quiet = [], None, 0
    for i, v in enumerate(loud):
        if v:
            if start is None:
                start = i
            quiet = 0
        elif start is not None:
            quiet += 1
            if quiet * hop / sr >= gap:
                segs.append((start, i - quiet + 1)); start = None; quiet = 0
    if start is not None:
        segs.append((start, len(loud)))
    return [(a * hop, min(len(x), b * hop + hop)) for a, b in segs if (b - a) * hop / sr >= min_len]


def extract(cue: Path, out: Path, log=lambda m: None):
    """Write audio from the disc into `out`. Returns (n_files, notes)."""
    tracks = parse_cue(cue)
    if not tracks:
        raise RuntimeError("the .cue doesn't point at a .bin that's here")
    n, notes = 0, []
    disc = re.sub(r"[^\w .()-]+", "_", cue.stem)[:60]
    for k, t in enumerate(tracks):
        nxt = tracks[k + 1] if k + 1 < len(tracks) else None
        f, start, size = _track_bytes(t, nxt)
        if t["mode"] == "AUDIO":
            with open(f, "rb") as fh:
                fh.seek(start); raw = fh.read(size - size % 4)
            x = np.frombuffer(raw, "<i2").reshape(-1, 2)
            if len(x) < 4410:
                continue
            # byte-order check: big-endian rips look like loud noise when read little-endian
            if np.abs(x[: 44100 * 5].astype(np.float32)).mean() > 12000 and np.abs(x[: 44100 * 5].byteswap().astype(np.float32)).mean() < 6000:
                x = x.byteswap()
            segs = _split_on_silence(x)
            name = f"{disc} - Track {t['num']:02d}"
            if len(segs) >= 3:  # a track full of separate sounds: one file per sound
                for j, (a, b) in enumerate(segs, 1):
                    _write_wav(out / name / f"{name} - {j:03d}.wav", x[max(0, a - 220):b]); n += 1
            else:
                _write_wav(out / f"{name}.wav", x); n += 1
        else:
            got = None
            try:
                got = iso_extract(f, start, size, t["mode"], out / f"Data track {t['num']:02d}" if len(tracks) > 1 else out)
            except Exception as e:
                notes.append(f"{cue.name} track {t['num']}: ISO read failed ({str(e)[:100]}), trying macOS")
            if got is not None:
                n += got
                if not got:
                    notes.append(f"{cue.name} track {t['num']}: data track has no WAV/AIFF/REX files (sampler-format sounds?)")
                continue
            ss = _sector_size(t["mode"])
            user_off = 16 if t["mode"] == "MODE1/2352" else 24 if t["mode"] in ("MODE2/2352", "MODE2/2336") else 0
            if t["mode"] == "MODE2/2336":
                user_off = 8
            iso = out / f".{disc}-track{t['num']:02d}.iso"
            with open(f, "rb") as fh, open(iso, "wb") as o:
                fh.seek(start)
                for _ in range(size // ss):
                    sec = fh.read(ss)
                    o.write(sec[user_off:user_off + 2048] if ss != 2048 else sec)
            got = _copy_from_iso(iso, out / f"Data track {t['num']:02d}")
            iso.unlink(missing_ok=True)
            if got is None:
                notes.append(f"{cue.name} track {t['num']}: data track in a format macOS can't open (probably a sampler disc: Akai/E-mu/Roland)")
            else:
                n += got
                if not got:
                    notes.append(f"{cue.name} track {t['num']}: data track has no WAV/AIFF files (sampler-format sounds?)")
    return n, notes


def _copy_from_iso(iso: Path, dest: Path):
    from sounds import AUDIO  # same list the library indexes
    hd = shutil.which("hdiutil") or "/usr/bin/hdiutil"
    if not Path(hd).exists():
        return None
    mnt = iso.parent / (iso.stem + ".mnt"); mnt.mkdir(exist_ok=True)
    r = subprocess.run([hd, "attach", "-readonly", "-nobrowse", "-noverify", "-noautoopen", "-mountpoint", str(mnt), str(iso)], capture_output=True, text=True)
    if r.returncode:
        r = subprocess.run([hd, "attach", "-readonly", "-nobrowse", "-noverify", "-noautoopen", "-imagekey", "diskimage-class=CRawDiskImage", "-mountpoint", str(mnt), str(iso)], capture_output=True, text=True)
    if r.returncode:
        try:
            mnt.rmdir()
        except OSError:
            pass
        return None
    n = 0
    try:
        for f in mnt.rglob("*"):
            if f.is_file() and not f.name.startswith(".") and (f.suffix.lower() in AUDIO or f.suffix.lower() in (".rx2", ".rex", ".rcy")):
                t = dest / f.relative_to(mnt); t.parent.mkdir(parents=True, exist_ok=True); shutil.copy2(f, t); n += 1
    finally:
        subprocess.run([hd, "detach", str(mnt), "-force"], capture_output=True)
        try:
            mnt.rmdir()
        except OSError:
            pass
    return n


# ---------------------------------------------------------------------------
# ISO 9660 + Joliet, read straight from the image (raw 2352-byte or cooked 2048-byte sectors)
# ---------------------------------------------------------------------------
SYNC = b"\x00" + b"\xff" * 10 + b"\x00"
WANT = None


def _layout(fh, start, mode):
    """Work out the real sector size and where the 2048 user bytes sit (cues often lie)."""
    fh.seek(start); head = fh.read(2352 * 17)
    if head[:12] == SYNC:  # raw sectors: the mode byte says where the data is
        m = head[2352 * 16 + 15] if len(head) >= 2352 * 17 else head[15]
        return 2352, (24 if m == 2 else 16)
    if head[2048 * 16 + 1:2048 * 16 + 6] == b"CD001":
        return 2048, 0
    if len(head) >= 2336 * 17 and head[2336 * 16 + 9:2336 * 16 + 14] == b"CD001":
        return 2336, 8
    return (_sector_size(mode), 16 if mode == "MODE1/2352" else 24 if mode.startswith("MODE2/2352") else 0)


def iso_extract(path, start, size, mode, dest):
    """Copy every audio file on an ISO 9660 (Joliet-aware) data track. Returns the count, or None if it isn't ISO 9660."""
    from sounds import AUDIO
    keep = AUDIO | {".rx2", ".rex", ".rcy"}
    with open(path, "rb") as fh:
        ss, off = _layout(fh, start, mode)

        def sector(n, count=1):
            if ss == 2048:
                fh.seek(start + n * 2048); return fh.read(2048 * count)
            out = bytearray()
            for k in range(count):
                fh.seek(start + (n + k) * ss + off); out += fh.read(2048)
            return bytes(out)

        root, joliet = None, False
        for n in range(16, 40):
            vd = sector(n)
            if vd[1:6] != b"CD001":
                if root is None and n == 16:
                    return None  # not ISO 9660 (HFS-only or a sampler format)
                break
            if vd[0] == 255:
                break
            if vd[0] == 1 and root is None:
                root = vd[156:190]
            if vd[0] == 2 and vd[88:91] in (b"%/@", b"%/C", b"%/E"):
                root, joliet = vd[156:190], True
        if root is None:
            return None
        count, seen = 0, set()

        def walk(rec, rel):
            nonlocal count
            lba = int.from_bytes(rec[2:6], "little"); length = int.from_bytes(rec[10:14], "little")
            if lba in seen or length > 64 * 1024 * 1024:
                return
            seen.add(lba)
            data = sector(lba, (length + 2047) // 2048)
            i = 0
            while i < len(data):
                L = data[i]
                if L == 0:
                    i = (i // 2048 + 1) * 2048; continue
                r = data[i:i + L]; i += L
                nl = r[32]; raw = r[33:33 + nl]
                if raw in (b"\x00", b"\x01"):
                    continue
                name = raw.decode("utf-16-be", "replace") if joliet else raw.decode("latin-1")
                name = name.split(";")[0].rstrip(".").replace("/", "_") or "unnamed"
                if r[25] & 2:
                    walk(r, rel / name)
                elif os.path.splitext(name)[1].lower() in keep:
                    flba = int.from_bytes(r[2:6], "little"); fsize = int.from_bytes(r[10:14], "little")
                    target = dest / rel / name; target.parent.mkdir(parents=True, exist_ok=True)
                    with open(target, "wb") as o:
                        left, k = fsize, 0
                        while left > 0:
                            chunk = sector(flba + k, min(256, (left + 2047) // 2048))
                            o.write(chunk[:left]); left -= len(chunk); k += len(chunk) // 2048
                    count += 1

        walk(root, Path("."))
        return count
