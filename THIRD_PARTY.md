# Credits and third-party licenses

Pulsar Studio itself is GPL-3.0-or-later. Everything below keeps its own license. No audio, samples or model weights are in this repository.

## Code and numbers in this repository

| What | From | License |
|---|---|---|
| Loudness filter for any sample rate: `_k_coeffs` in `backend/levels.py`, `biquadK` in `frontend/engine.js` | [libebur128](https://github.com/jiixyj/libebur128) by Jan Kokemüller | MIT, text below |
| `mulberry32` random numbers in `frontend/engine.js` | Tommy Ettinger | Public domain |

## Installed by `scripts/setup.sh`

| Software | Used for | License |
|---|---|---|
| [Demucs](https://github.com/adefossez/demucs) by Alexandre Défossez and Meta, with its `htdemucs_ft` model | stem separation | MIT |
| [PyTorch](https://github.com/pytorch/pytorch) | runs Demucs | BSD-3-Clause |
| [torchaudio](https://github.com/pytorch/audio) | runs Demucs, decodes audio | BSD-2-Clause |
| [Flask](https://github.com/pallets/flask) | the local web server | BSD-3-Clause |
| [NumPy](https://github.com/numpy/numpy), [SciPy](https://github.com/scipy/scipy) | analysis, rendering and mastering | BSD-3-Clause |

## Programs it works with, which you install yourself

| Program | Used for | License |
|---|---|---|
| [ACE Music V1 Flash](https://github.com/ACE-Music/ACE-Music-V1-Flash) | songs, grooves and sung vocals | Code Apache 2.0. The model has its own [Community License](https://huggingface.co/ACE-Music/ACE-Music-V1-Flash/blob/main/LICENSE): read it before you sell anything built on it or offer it to others. |
| [Applio](https://github.com/IAHispano/Applio) by AI Hispano, built on [RVC](https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI) | training and using a model of your voice | MIT |
| [RMVPE](https://github.com/Dream-High/RMVPE), through Applio | following the pitch of a voice | Apache 2.0 |
| [Ollama](https://github.com/ollama/ollama) | lyrics, producer chat and genre study | MIT; each model has its own license |
| [FFmpeg](https://ffmpeg.org) | reading MP3 and M4A | LGPL or GPL, depending on the build |
| REX Shared Library by Reason Studios | reading REX loops | Closed source, under Reason Studios' terms |

Apple Loops, Logic's sounds and sample packs stay under their own licenses.

## Methods

Written anew for Pulsar Studio from published work:

- **YIN** pitch detection: Alain de Cheveigné and Hideki Kawahara, 2002
- **Beat tracking by dynamic programming**: Daniel P. W. Ellis, 2007
- **WSOLA** time-stretching: Werner Verhelst and Marc Moulines, 1993
- **Karplus-Strong** plucked strings: Kevin Karplus and Alex Strong, 1983
- **Key finding**: Carol Krumhansl and Mark Schmuckler, with Krumhansl and Edward Kessler's key profiles
- **Filter formulas**: Robert Bristow-Johnson's Audio EQ Cookbook
- **Loudness and true peak**: ITU-R BS.1770

Product names belong to their owners. None of these projects or companies endorses Pulsar Studio.

## libebur128 license

Copyright (c) 2011 Jan Kokemüller

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
