# Pulsar Studio

A music studio that runs on your own Mac and opens in your browser. Go from a hummed idea or a folder of loops to a mixed, mastered song.

- **Songs from your own loops:** indexes Apple Loops, Logic's library and your sample packs, then picks parts that fit together and matches their key and tempo.
- **One-click song generator:** chords, drums, bass, melody and arrangement across 11 genres, which you can blend.
- **Hum to instrument:** hum or sing a phrase and get back a synth, strings, brass, guitar or bass.
- **Stem separation:** split any track with Demucs, then turn a sound you like into a playable synth patch.
- **Full arranger:** audio, drum, synth, guitar and instrument tracks, each with its own effects rack.
- **AI vocals:** write lyrics with a local Ollama model and have ACE Music sing them over your song.
- **Voice Lab:** practice with pitch coaching, train a model of your own voice with Applio, and have it re-sing your vocal tracks (experimental).
- **Producer chat:** type "dark dubstep at 140" or "make the bass wobblier" and it makes the change.
- **Mix and master:** auto-mix, a level doctor that finds and fixes problems, and loudness targets for club or streaming.
- **Export:** studio masters or separate stems, up to 96 kHz and 32-bit float.

Requires an Apple silicon Mac and Python 3.12. Vocals, chat and voice training need ACE Music, Ollama and Applio, installed separately. In beta and under active development.

**Current version: 0.60-beta.** [FEATURES.md](FEATURES.md) has the full feature list, including what's planned, and [PLAN.md](PLAN.md) shows what's being worked on.

## Quick start

You need Homebrew's `python3.12`, because torch has no 3.14 wheels.

    cd ~/Documents
    git clone https://github.com/slapknuts/pulsar-lab.git
    cd pulsar-lab
    bash scripts/setup.sh      # one time; asks before the ~2–3 GB torch/demucs install
    bash scripts/run.sh        # prints the local and Tailscale URLs

Then open one of the two pages on the Mac. From your phone, use the Tailscale URL that `run.sh` prints.

- **Studio** (`http://127.0.0.1:8800/studio`): arrange, generate, mix and export songs.
- **Lab** (`http://127.0.0.1:8800/`): separate stems, analyse sounds and hum instruments.

Don't move the folder after setup, because the venv uses absolute paths. [SETUP.md](SETUP.md) is the full runbook: every feature, the optional tools, and the gotchas.

## What isn't in this repo

No audio, samples, loops or model weights. Demucs downloads its model on first run. ACE Music, Applio,
Ollama, ffmpeg and the REX Shared Library are optional and found at run time if you've installed them.
The SOUNDS tab indexes loop libraries already on your Mac, such as Apple Loops, which remain under their own licences.

## Security

The server binds `0.0.0.0:8800` and has **no authentication**. Use it on your own machine or a private Tailscale
network only. Don't expose it with Tailscale Funnel, port forwarding or a public host.

## Licence

Copyright (C) 2026-2027 the Pulsar Studio authors.

Pulsar Studio is free software: you can redistribute it and/or modify it under the terms of the GNU General Public
License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later
version. It comes WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR
PURPOSE. The full text is in [LICENSE](LICENSE). `SPDX-License-Identifier: GPL-3.0-or-later`

The separate tools, models and sound libraries it works with keep their own licences. Credits for everything it builds on are in
[THIRD_PARTY.md](THIRD_PARTY.md).
