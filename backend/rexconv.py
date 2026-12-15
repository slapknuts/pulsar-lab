"""Convert ReCycle REX loops (.rx2 / .rex / .rcy) to WAV.

REX is a closed format: the only decoder is Reason Studios' free "REX Shared Library"
(the same component Logic Pro needs to import REX files). This module loads that
library with ctypes and renders every slice at its position in the loop, so the WAV
plays exactly like the original loop at its original tempo. The WAV gets an `acid`
chunk with the tempo and beat count, so the sound library reads them as loops.

Untested against the real library from this side: the function names and structs
follow the REX SDK (REX.h). If the library's API differs, the error names the call.
"""
import ctypes as C
import glob
import os
import struct
from pathlib import Path

import numpy as np

PPQ = 15360  # REX positions are in 1/15360 of a quarter note
CANDIDATES = [
    "/Library/Application Support/Propellerhead Software/Rex/REX Shared Library.bundle",
    "/Library/Application Support/Propellerhead Software/REX/REX Shared Library.bundle",
    "/Library/Application Support/Reason Studios/REX/REX Shared Library.bundle",
    "~/Library/Application Support/Propellerhead Software/Rex/REX Shared Library.bundle",
]
ERRORS = {2: "library not initialised", 3: "already initialised", 4: "invalid handle", 5: "invalid size", 6: "invalid argument",
          7: "invalid slice", 8: "invalid sample rate", 9: "buffer too small", 12: "invalid tempo", 100: "library not loaded",
          101: "library too old", 102: "unable to load library", 103: "out of memory", 104: "file corrupt",
          105: "REX2 file too new for this library", 106: "file has zero loop length", 107: "OS version not supported"}


class REXInfo(C.Structure):
    _fields_ = [(n, C.c_int32) for n in ("fChannels", "fSampleRate", "fSliceCount", "fTempo", "fOriginalTempo",
                                          "fPPQLength", "fTimeSignNom", "fTimeSignDenom", "fBitDepth")]


class REXSliceInfo(C.Structure):
    _fields_ = [("fPPQPos", C.c_int32), ("fSampleLength", C.c_int32)]


_lib = None
_status = None


def find_library():
    """The library ships as 'REX Shared Library.bundle' (Reason, ReCycle, Reason Studios' standalone installer).
    Look in the usual places, then anywhere under the vendors' support folders and the apps themselves."""
    bundles = [os.path.expanduser(p) for p in CANDIDATES]
    for base in ("/Library/Application Support", os.path.expanduser("~/Library/Application Support"), "/Library/Audio/Plug-Ins", "/Applications"):
        for vend in ("Propellerhead Software", "Reason Studios", "Propellerhead", "ReCycle*", "Reason*", "*ReCycle*.app", "*Reason*.app"):
            for depth in ("", "*/", "*/*/", "*/*/*/", "*/*/*/*/"):
                bundles += glob.glob(f"{base}/{vend}/{depth}REX Shared Library*.bundle") + glob.glob(f"{base}/{vend}/{depth}REX*.framework")
    for b in dict.fromkeys(bundles):
        for exe in (Path(b) / "Contents" / "MacOS").glob("*") if (Path(b) / "Contents" / "MacOS").is_dir() else []:
            if exe.is_file():
                return str(exe)
        fw = Path(b) / Path(b).stem
        if fw.exists():
            return str(fw)
    return None


def status():
    """('ready'|'missing'|'broken', detail)"""
    global _status
    if _status is None or _status[0] == "missing":  # look again: it may have been installed since
        try:
            load()
            _status = ("ready", find_library())
        except FileNotFoundError as e:
            _status = ("missing", str(e))
        except Exception as e:
            _status = ("broken", str(e))
    return _status


def load():
    global _lib
    if _lib:
        return _lib
    path = find_library()
    if not path:
        raise FileNotFoundError("Reason Studios' free REX Shared Library isn't installed (it's what Logic also needs for REX files)")
    try:
        lib = C.CDLL(path)
    except OSError as e:
        raise RuntimeError(f"found the REX Shared Library but couldn't load it ({e}); install the current version (it has Apple Silicon support)")
    H = C.c_void_p
    lib.REXCreate.argtypes = [C.POINTER(H), C.c_char_p, C.c_int32, C.c_void_p, C.c_void_p]; lib.REXCreate.restype = C.c_int
    lib.REXDelete.argtypes = [C.POINTER(H)]; lib.REXDelete.restype = None
    lib.REXGetInfo.argtypes = [H, C.c_int32, C.POINTER(REXInfo)]; lib.REXGetInfo.restype = C.c_int
    lib.REXSetOutputSampleRate.argtypes = [H, C.c_int32]; lib.REXSetOutputSampleRate.restype = C.c_int
    lib.REXGetSliceInfo.argtypes = [H, C.c_int32, C.c_int32, C.POINTER(REXSliceInfo)]; lib.REXGetSliceInfo.restype = C.c_int
    lib.REXRenderSlice.argtypes = [H, C.c_int32, C.c_int32, C.POINTER(C.POINTER(C.c_float))]; lib.REXRenderSlice.restype = C.c_int
    for opener in ("Open", "REXInitializeDLL"):  # the bundle's own init entry point
        f = getattr(lib, opener, None)
        if f is not None:
            f.restype = C.c_int
            r = f()
            if r not in (0, 1, 3):  # ok / no error / already initialised
                raise RuntimeError(f"REX library init ({opener}) failed: {ERRORS.get(r, r)}")
            break
    _lib = lib
    return lib


def _check(r, what):
    if r != 1:
        raise RuntimeError(f"{what}: {ERRORS.get(r, f'error {r}')}")


def convert(src, dst, sr=44100):
    lib = load()
    data = Path(src).read_bytes()
    h = C.c_void_p()
    _check(lib.REXCreate(C.byref(h), data, len(data), None, None), "REXCreate")
    try:
        info = REXInfo()
        _check(lib.REXGetInfo(h, C.sizeof(REXInfo), C.byref(info)), "REXGetInfo")
        _check(lib.REXSetOutputSampleRate(h, sr), "REXSetOutputSampleRate")
        tempo = (info.fOriginalTempo or info.fTempo) / 1000.0
        if not 20 < tempo < 400:
            tempo = info.fTempo / 1000.0
        sec_per_ppq = 60.0 / tempo / PPQ
        total = int(round(info.fPPQLength * sec_per_ppq * sr))
        out = np.zeros((total + sr, 2), np.float32)
        for i in range(info.fSliceCount):
            si = REXSliceInfo()
            _check(lib.REXGetSliceInfo(h, i, C.sizeof(REXSliceInfo), C.byref(si)), f"REXGetSliceInfo({i})")
            n = int(si.fSampleLength)
            if n <= 0:
                continue
            L = (C.c_float * n)(); R = (C.c_float * n)()
            bufs = (C.POINTER(C.c_float) * 2)(C.cast(L, C.POINTER(C.c_float)), C.cast(R, C.POINTER(C.c_float)))
            _check(lib.REXRenderSlice(h, i, n, bufs), f"REXRenderSlice({i})")
            at = int(round(si.fPPQPos * sec_per_ppq * sr))
            l = np.frombuffer(L, np.float32); r = np.frombuffer(R, np.float32) if info.fChannels > 1 else l
            end = min(len(out), at + n)
            out[at:end, 0] += l[: end - at]; out[at:end, 1] += r[: end - at]
        out = out[:total]  # one loop exactly: slice tails past the loop end are cut, as the loop would play
        beats = info.fPPQLength / PPQ
        _write_acid_wav(dst, out, sr, tempo, beats)
        return {"tempo": round(tempo, 2), "beats": round(beats, 2), "slices": info.fSliceCount, "seconds": round(total / sr, 2)}
    finally:
        lib.REXDelete(C.byref(h))


def _write_acid_wav(path, y, sr, tempo, beats):
    y = np.clip(y, -1, 1)
    pcm = (y * 32767).astype("<i2").tobytes()
    fmt = struct.pack("<HHIIHH", 1, 2, sr, sr * 4, 4, 16)
    acid = struct.pack("<IHHfIHHf", 0, 60, 0x8000, 0.0, int(round(beats)), 4, 4, float(tempo))  # flags 0 = loop
    body = b"WAVE" + b"fmt " + struct.pack("<I", len(fmt)) + fmt + b"acid" + struct.pack("<I", len(acid)) + acid + b"data" + struct.pack("<I", len(pcm)) + pcm
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as f:
        f.write(b"RIFF" + struct.pack("<I", len(body)) + body)
