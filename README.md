# Pulsar Lab

A local music-production workbench for macOS on Apple silicon. Everything runs on your own Mac, and you use it
in a browser, including from your phone over Tailscale.

- **Lab** (`/`): split a track into stems with Demucs, brush a region to set a focus, analyse its timbre, and
  turn it into a synth patch. Hum or sing a phrase and get back an instrument.
- **Studio** (`/studio`): arrange, rack effects, drums, instruments and guitar. Build a song from your own loop
  library (Apple Loops, Logic's sound library, sample packs). Also: a producer chat on a local Ollama model,
  vocals through ACE Music, a level doctor, mastering and export, DUET (hum or beatbox into the mic), a voice lab
  using Applio, and hit-formula and genre tools.

**Version 0.59-beta.** This is a personal project in active development. See [PLAN.md](PLAN.md) for what's being worked on. The full feature list, with what's planned, is in [FEATURES.md](FEATURES.md).

## Quick start

Requirements: macOS on Apple silicon, Python 3.12 (Homebrew `python3.12`; torch has no 3.14 wheels).

    cd ~/Documents
    git clone https://github.com/slapknuts/pulsar-lab.git
    cd pulsar-lab
    bash scripts/setup.sh      # one time; asks before the ~2–3 GB torch/demucs install
    bash scripts/run.sh        # prints the local and Tailscale URLs

Then open `http://127.0.0.1:8800/studio`. Don't move the folder after setup, because the venv uses absolute
paths. [SETUP.md](SETUP.md) is the full runbook: every feature, the optional tools, and the gotchas.

## What isn't in this repo

No audio, samples, loops or model weights. Demucs downloads its model on first run. Optional tools are installed
separately and found at run time: ACE Music (vocals), Applio (voice training), Ollama (producer chat), ffmpeg,
and the REX Shared Library. The SOUNDS tab indexes loop libraries already on your Mac, such as Apple Loops, which
remain under their own licences.

## Security

The server binds `0.0.0.0:8800` and has **no authentication**. Use it on your own machine or a private Tailscale
network only. Don't expose it with Tailscale Funnel, port forwarding or a public host.

## Licence

No licence has been chosen yet, so all rights are reserved.
