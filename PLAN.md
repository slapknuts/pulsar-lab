# Pulsar Studio: plan

Updated Dec 15, 2026, at **0.59-beta**. Versions go up by 0.01 per release (see CHANGELOG.md), so planned version
numbers move up by one when a fix-only release goes out. Items marked
`[VERIFY]` are inferred and haven't been checked on the running app.

1. [What still needs improvement](#1-what-still-needs-improvement): every known problem.
2. [Build order](#2-build-order-by-release): what goes into each release.
3. [Feature requests](#3-feature-requests): bigger ideas, with size and status.
4. [Plugin support](#4-plugin-support): design for using AU, VST3 and web plugins.
5. [Reference](#5-reference-dec-15-findings): the Dec 15 measurements behind the sound work.

---

## 1. What still needs improvement

### Loop songs (the muddy sound)
- Fixed in 0.57: unknown tempos, offline files, key lock, Apple song sets and half/double-time tempos. A loop with
  an ambiguous length (two bar counts fit) is still left out rather than guessed.
- **Loop mix: done (not yet pushed).** Loop tracks are mixed by role, and auto-master corrects tonal balance. Measured
  on five loop songs: house and funk meet the 0.60 check; hip-hop, techno and pop are brighter but not yet within it.
  Pop's sub-heavy bass loop needs a per-loop fix (e.g. a measured low cut on loops whose sub dominates).
- **Some harmony picks are effects.** A "Bell Riser FX" loop was picked as harmony; Apple's texture/atmosphere category
  maps to pad. `[VERIFY]` how many pads are really risers.
- **Duplicates: hidden (not yet pushed).** The 82,055 extra copies (same name and size) stay in the index but are
  left out of search and loop songs. Nested roots were already walked once, so no file was indexed twice by path.
- **24 uncompressed (PCM) CAF loops still have no tempo**, because their length is only read from the `pakt` chunk.
- **199 Apple Loops have key "Bc"** (read as B). `[VERIFY]` what Apple means by it.

### Live feel (the digital sound)
- **Bass, chords and lead have no timing variation**, and only two loudness levels (accent 100%, normal 78%).
- **Every drum hit is identical.** The 808, 909 and dubstep kits are synthesized, with no per-hit variation in
  tone, decay or level.
- **"Make a full song" uses no recorded sound.** Every part is a basic oscillator (saw, square, triangle) with a
  static filter. The 20k+ played Apple Loops and the sample packs are only used by the SOUNDS tab's "song from
  loops".
- **No analog drift.** Oscillator detune defaults to 0 and filters don't move.
- **Reverbs are generated from noise**, not recorded rooms.

### Mix and master
- **The only master on disk is bass-heavy and dark.** 63 Hz is loudest, and 8–16 kHz is 12–13.5 dB under pink.
- **Auto-master targets loudness, not tonal balance.** It doesn't check the low end or the top.

### Studio and UI
- **Brave's broken-image boxes: fixed in 0.59.** Your 5:57 PM screenshot showed the track rows fixed by 0.55 and
  one box left at the ruler, the last song-wide canvas. The ruler is now as wide as the view. Brave on macOS fails
  to show very wide canvases even though it drew them in testing here.
- **Each clip is still drawn on a canvas as wide as the clip.** A very long clip could show the same box; cap it
  the same way if it does.
- **The app doesn't show its version.** It also only half-detects that the server is running older code than is on
  disk.
- **The server must be restarted after backend changes**, and pressing Scan on an old server drops the entries from
  any drive that isn't mounted.
- **No undo.**
- **No recording onto tracks.**
- **Changing the tempo doesn't re-stretch audio clips.**

### Library and index
- **The index file is 135 MB of JSON.** It's loaded whole and rewritten on every scan. `[VERIFY]` the effect on
  load time; SQLite would make search and partial rescans cheaper.
- **Entries from a deleted pack stay forever** if its folder is removed while the drive is mounted.
- **If macOS leaves an empty `/Volumes/<drive>` folder behind**, a scan still drops that drive's entries.

### Platform, build and repo
- **No tests and no CI.** Nothing checks the chunk readers, the picker or the engine automatically.
- **Node is broken on this Mac.** Homebrew node@24 can't find `libsimdjson.38`; `brew reinstall node@24` or
  `brew upgrade` would fix it. This only matters for tooling.
- **First-real-run `[VERIFY]` items in SETUP.md:** Demucs `htdemucs_ft` end to end, MPS coverage, and the firewall
  prompt.
- **REX conversion has never run against the real REX Shared Library.**
- **The public repo still has personal mentions** (kept on purpose) **and no licence.**

### Open decisions
- Launcher: Terminal or launchd. launchd can't read `~/Documents` because of macOS privacy protection.
- ACE Music licence before selling anything. Plugin hosting adds another licence question (section 4).
- Browser speech recognition and privacy.
- HTTPS for the mic over Tailscale.
- No auth: keep the server off Tailscale Funnel and port forwarding.
- Model Watch notes still say `~/Documents/OllamaRemote`. It's probably a cloud routine, so edit it from the app.

---

## 2. Build order (by release)

Each release is one push. "Done when" is the check that closes it.

| Version | Theme | Contents | Done when |
|---|---|---|---|
| ~~0.55~~ | Apple Loops labels | Reading Apple Loops labels, category and key fixes, keeping offline drives | Shipped |
| ~~0.56~~ | Live feel 1 | Human timing kept in exports, wider range | Shipped |
| ~~0.57~~ | Loops that fit (shipped) | (a) Estimate unknown tempos from length at whole bar counts; leave ambiguous ones out of pitched and drum parts. (b) Skip offline files and show "N loops offline" in SOUNDS. (c) Key lock within ±2 semitones, with Apple's "both" key type allowed. (d) Strong preference for loops from the same Apple set. (e) Fold out-of-range tempos. | A 20-seed loop-song test: no unstretched loop, no offline pick, pitched parts within ±2 semitones |
| **0.60** | Loop mix | (a) Role-based mix for loop tracks (bass mono and duck, drum compression, harmony high-pass and low-mid dip, width). (b) Index dedupe and nested-root cleanup. (c) Before/after spectrum measurement. | 63 Hz ≤ +3 dB over 250 Hz, and 8 kHz within 6 dB of pink, on a fixed-seed loop song |
| **0.61** | Live feel 2 | (a) Timing and loudness variation on bass, chords and lead. (b) Per-hit drum variation (tone, decay, level). (c) Slow analog drift on PULSAR-16 oscillators. (d) Version shown in the Studio, and a clear "restart the server" notice. | An export shows note-to-note variation on every track; the version shows in the header |
| **0.62** | Real sounds in "Make a full song" | (a) Drum pads loaded from library one-shots (kick, snare and hat by category and key). (b) An option to fill bass, chords and lead from real loops instead of oscillators. (c) Recorded room and plate reverbs. | One-click song with real drums; the user can choose synth, real or mixed per part |
| **0.63+** | Phases 0–7 | Live performance and DAW roadmap: foundation, live core, DAW core, plugins, stage sync, AI showcase, native engine, release polish. Each phase ships as several 0.01 releases | See "Live performance and DAW phases" below |

These run alongside releases where they fit: the accuracy backlog (Stage 2 patch mapping on real stems, HITS and Genre
accuracy, DUET beatbox, `score.abc` to PULSAR-16, a real Applio voice run, a real-library REX test), and tests for the chunk readers and the picker (start with 0.60), the
SQLite for the index if load time turns out to matter.

### Live performance and DAW phases (from 0.63)

From the live performance and DAW roadmap (Dec 16, 2026, a read of the repo at 15bf095). Pulsar already covers the
song-making half of a DAW; what's missing is playing live and the editing basics. The order is: a shared foundation,
then a clip launcher with MIDI control, then recording, automation and routing. Effort figures are estimates
`[inferred]`. Version numbers are given out as each release ships, one per push.

**Engine limits that shape the order**
- The transport clock runs on the page's main thread: a 25 ms timer with 120 ms look-ahead. Heavy page work can delay
  it, and a clip launch has to be queued at least 120 ms before the bar line. `[inferred]` risk, not measured.
- Every note creates new Web Audio nodes and there's no AudioWorklet, so dense parts cost a lot of CPU. `[inferred]`
- Every track goes straight to the master: no sends, returns or group buses.
- Notes are step, length, pitch, accent and slide on a 16th grid, with no velocity and no off-grid timing.
- No undo, split tool, fades or MIDI anywhere in the code.
- The mic works only on 127.0.0.1 or over HTTPS, and the server has no sign-in while listening on all interfaces.

| Phase | What it adds | Effort `[inferred]` | Done when |
|---|---|---|---|
| **0. Foundation** | Undo/redo (moved up from the old 0.66, because every later feature changes the project). Project format v2: per-note velocity and free length, slots for automation and routing; old projects still open. Clock and voices moved toward an AudioWorklet. Engine tests. Version shown in the app if 0.61 hasn't done it | 2–3 weeks | 50-step undo; old projects open; playback holds while the page is busy |
| **1. Live core** | Clip launcher: tracks × scenes, launch quantize (bar or beat), stop, follow actions. Web MIDI input and MIDI learn (`[VERIFY]` Web MIDI in Brave on macOS). Tap tempo and nudge. Performance macros and FX: filter sweep, beat repeat, tape stop, XY pad. Freeze heavy tracks to audio. Stage mode: no AI or network calls mid-show, keep-awake, crash recovery, CPU meter | 3–4 weeks | A 30-minute set from a controller with no dropouts |
| **2. DAW core** | Recording onto tracks (the old 0.66): monitoring, latency compensation, punch-in, takes and comping. Full piano roll: velocity, off-grid notes, quantize, recording from a MIDI keyboard. Automation lanes for any knob, clip gain, fades and crossfades. Sends and returns, group buses, sidechain from any track. Mixer view with a meter per track. Split and cut tools. MIDI file import and export. Tempo map, time signatures, warp markers, and audio that follows tempo (the old 0.67 re-stretch). Freeze or bounce in place, project versions, media clean-up. Demucs as a background job with progress | 4–6 weeks | Record a vocal, automate a filter, put reverb on a send, export MIDI |
| **3. Plugins** | Sampler instruments (SFZ, SoundFont, EXS), AU/VST3 offline render and the rack device (the old 0.63–0.65, section 4), plugin catalogue and installer (FR-15), and Web Audio Modules 2.0 and Faust plugins in real time | 3–4 weeks | A VST3 instrument renders a part; a web plugin plays live |
| **4. Stage sync and I/O** | MIDI clock out. Ableton Link through a Python Link library on the server relaying the beat to the page (`[inferred]`; jitter needs testing). Looper with overdub. Set lists with preloading and transitions. Cue or click to headphones (`[VERIFY]` separate channels on a multi-output interface). Lights on controller pad grids. Phone as a wireless controller, only behind sign-in and HTTPS | 3–4 weeks | Pulsar holds tempo with another app for a full set |
| **5. AI showcase** | AI jam partner (Magenta RealTime 2 through MLX on Apple silicon, steered by key, tempo and a prompt, launched like a clip; `[VERIFY]` its licences; `[inferred]` the M3 Max runs it). Any song to a clip grid via Demucs stems. Variations of the playing clip queued for the next bar. Hum straight into a launcher slot. Set list advisor using HITS and loop key and energy. A short fixed list of stage voice commands. Jam recorder that turns launches and knob moves into an arrangement | 4–6 weeks; model setup is the unknown | A jam with the AI track, recorded to an arrangement |
| **6. Native engine** (research) | A real-time AU/VST3 helper and lower-latency monitoring (pedalboard's AudioStream is one route; its GPL-3.0 question still stands). The wrapper decision: Electron keeps Web MIDI; Tauri on macOS uses WebKit, which has no Web MIDI (`[inferred]`). Decide after phase 4 | Large | A plugin plays live under the browser's transport |
| **7. Release polish** | DAWproject export (Bitwig, Studio One and Cubase read it; Ableton and Logic don't, so stems stay the route there). Signed installer and update check. A licence. Docs, a demo project and a short video. Tests and CI. The SQLite index. A keyboard map and screen-reader labels | About 2 weeks | Someone else installs it and finishes a song |

Browser latency is fine for launching clips and playing pads, and tight for monitoring a voice or guitar through
effects (published measurements put a tuned Chrome at roughly 20–26 ms round trip). Pulsar stays a browser app; the
native helper is only for real-time plugins (FR-3).

---

## 3. Feature requests

Size: S = a day or less, M = a few days, L = a week or more.

| # | Request | Why | Size | Status |
|---|---|---|---|---|
| FR-1 | **Use third-party plugins** (AU and VST3: Massive X, Serum, Kontakt, the Reason Rack Plugin…) | Real instruments and pro effects | L | Phase 3; design in section 4 |
| FR-2 | **Browser-native plugins** (Web Audio Modules 2.0, Faust) | Real-time plugins that also work from the phone | M | Phase 3 |
| FR-3 | Real-time plugin playback (not only rendered) | Play a plugin live while arranging | L | Phase 6 (research); needs a native audio helper |
| FR-4 | Sampler instruments: SFZ, SoundFont, Logic EXS | Played, recorded instruments without plugins | M | Phase 3 |
| FR-5 | Real drum kits from the library on drum pads | Live drums instead of synthesized ones | M | Planned 0.62 |
| FR-6 | Loop parts in "Make a full song" | Real playing in one-click songs | M | Planned 0.62 |
| FR-7 | Undo/redo | Basic editing safety | M | Phase 0 |
| FR-8 | Record audio onto tracks | Vocals and instruments into the arrangement | L | Phase 2 |
| FR-9 | Re-stretch audio on tempo change | Change tempo without breaking loops | L | Phase 2 (with a tempo map) |
| FR-10 | MIDI controller input (Web MIDI) | Play PULSAR-16 and plugins from a keyboard; control a live set | M | Phase 1 |
| FR-11 | MIDI file import and export | Move parts to and from other DAWs | S | Phase 2 |
| FR-12 | DAWproject export (stems remain the route to Logic and Ableton) | Finish songs in a full DAW | M | Phase 7 |
| FR-13 | Version and update check in the app | Know what's running; show new releases | S | Version shown 0.61; update check Phase 7 |
| FR-14 | Licence for the repo | Clarify reuse; needed before selling | S | Phase 7 |
| FR-15 | **Plugin catalogue and installer** (Slop Free Audio Club and similar lists) | Find free and open-source plugins and install them without leaving Pulsar | M | Phase 3; design in section 4 |
| FR-16 | **Clip launcher** with scenes, launch quantize and follow actions | The core of a live set | L | Phase 1 |
| FR-17 | Performance macros and FX (filter sweep, beat repeat, tape stop, XY pad) | Big moves with one hand | M | Phase 1 |
| FR-18 | Stage mode and freeze to audio | Nothing drops out mid-show | M | Phase 1 |
| FR-19 | Full piano roll (velocity, off-grid notes, quantize, keyboard recording) | Real note editing | M | Phase 2 |
| FR-20 | Automation lanes, clip gain, fades and crossfades | Mixes that move | M | Phase 2 |
| FR-21 | Sends, returns, group buses, sidechain from any track, mixer view | Proper routing | M | Phase 2 |
| FR-22 | Tempo map, time signatures, warp markers | Songs that change tempo or metre | L | Phase 2 |
| FR-23 | Looper with overdub | Build a song live | M | Phase 4 |
| FR-24 | MIDI clock out and Ableton Link | Play in time with other gear and apps | M | Phase 4 |
| FR-25 | Set lists, cue/click output, controller lights | Running a show | M | Phase 4 |
| FR-26 | Phone as a wireless controller (behind sign-in and HTTPS) | Walk the room | M | Phase 4 |
| FR-27 | **AI jam partner** (Magenta RealTime, local) | A band member that follows the song | L | Phase 5 |
| FR-28 | Any song to a clip grid; variations on deck; hum into a slot | Live remixes from what's on the Mac | M | Phase 5 |
| FR-29 | Set list advisor, stage voice commands, jam recorder | AI help that's safe on stage | M | Phase 5 |

---

## 4. Plugin support

**Goal:** a user points Pulsar at the plugins they've installed and licensed. Pulsar loads them as instruments or
effects on Studio tracks. Pulsar never ships or unlocks plugins; each user's own installs and licences are what
run.

### What can and can't be used

| Source | Usable? | How |
|---|---|---|
| AU plugins (macOS) and VST3 plugins (Mac and Windows), e.g. Massive X, Serum, Kontakt, Guitar Rig, Ozone | Yes | Loaded by a host process on the computer running the server |
| Reason devices (Rack Extensions, Europa, Grain…) | Partly | Only through the **Reason Rack Plugin** (AU or VST3), which needs a current Reason licence. Reason song files can't be opened. |
| Logic's own instruments and effects (Alchemy, ES2, Sampler, ChromaVerb…) | No | They aren't Audio Units; they only run inside Logic. The way in is FR-4: Logic Sampler (EXS) instruments whose samples are on disk. |
| Apple's system Audio Units (AUSampler, AUReverb, AUDelay, NBandEQ, peak limiter, distortion…) | Yes | Same as other AUs; every Mac has them, so they're good defaults and test cases |
| Web Audio Modules 2.0 and Faust plugins | Yes | Run inside the browser in real time, on the phone too (FR-2) |
| VST2 (older `.vst`) | Not planned | Common hosts dropped it, and the VST2 SDK is no longer licensed |

### Architecture

The browser's Web Audio can't load native plugins, so they run on the server machine. Rendering comes first;
live playback comes later.

1. **Plugin worker.** A separate Python process loads plugins with a host library. Spotify's `pedalboard` loads
   AU and VST3 effects and instruments, renders MIDI through instruments, exposes parameters, saves state and can
   open the plugin's own window. `[VERIFY]` pedalboard is GPL-3.0; that matters if Pulsar is ever sold, so decide
   alongside the ACE licence, or use JUCE, which has its own licence terms. A separate process means a crashing
   plugin can't take the server down.
2. **Scan.** Pulsar scans the standard folders (`/Library/Audio/Plug-Ins/Components`, `…/VST3`, the user-level
   versions, and Windows' `Common Files/VST3`), plus any folder the user adds. Each plugin is test-loaded once in
   the worker, recording its name, maker, type, whether it's an instrument or effect, and its parameter list. A
   plugin that fails gets marked "won't load" with the reason. The results are cached like the sound index.
3. **Render (plugin step 1, in roadmap phase 3).**
   - **Instrument:** a PULSAR-16 note clip is sent as MIDI, rendered through the plugin at the project tempo, and
     comes back as an audio clip.
   - **Effect:** a track or clip is rendered through a chain of plugins.

   Results are cached by clip, plugin state and tempo, so unchanged parts don't render again.
4. **Rack device (plugin step 2, in roadmap phase 3).** A PLUGIN device in the Studio rack:
   - Knobs are generated from the plugin's parameters (up to 16, with search for the rest), so it works from the
     phone.
   - Presets and the plugin's full state are saved in the project file.
   - "Open editor" shows the plugin's own window on the server computer.
   - A change re-renders in the background, and the clip shows "rendering…".
5. **Live (later, FR-3).** A native audio helper plays plugins in real time through the Mac's audio output,
   following the browser's transport. That's a large change (it moves playback out of the browser) and is
   research only for now.

### Catalogue and installer (FR-15)

Source checked Dec 15: [slopfreeaudio.club](https://slopfreeaudio.club/), a hand-reviewed registry of human-made
plugins. Its catalogue is one file, `database.js`, with 98 entries. 38 are open source, and 28 of those have an
Apple-silicon VST3 or AU build; only 2 of the 28 are instruments, the rest effects. Each entry gives a title,
developer, tags, price, platforms, formats, an open-source flag and **a link to the developer's page. There's no
download URL, no source repo and no checksum.**

- **Licence:** the site and its catalogue are **AGPL-3.0**. Pulsar won't copy `database.js` into this repo. Each
  user's server fetches it live, caches it, and shows its source and licence.
- **Browse:** a CATALOGUE view in the PLUGINS panel. Filter by free or open source, by the user's platform
  (Apple silicon or Intel, Windows) and formats Pulsar can host (VST3, AU), and by tags. Each entry shows whether
  it's already installed (from the plugin scan).
- **Get it:** the default is "Open developer page". That's the site's purpose (sending people to developers), and
  most pages are itch.io, Gumroad or the developer's own site, where downloads go through their page.
- **Install from a download:** the user drops the downloaded file on Pulsar (`.zip`, `.dmg`, `.vst3`,
  `.component`). Pulsar unpacks it, copies VST3 and AU bundles into the user-level plugin folders
  (`~/Library/Audio/Plug-Ins/VST3` and `Components`; no admin password), and rescans. Installer `.pkg` files are
  opened in macOS's own Installer, never run silently.
- **One-click install, only where a direct release exists:** a small curated `plugin-sources.json` in this repo
  maps a catalogue entry to its GitHub or Codeberg release asset, pinned by version and SHA-256. On Dec 15 that
  covers Wasted Audio (e.g. WSTD DLAY v1.1.1 has a `macos-universal.pkg`). UnplugRed and Airwindows have no
  GitHub releases, so they stay "open developer page".
- **Safety:** download only over HTTPS from the pinned source, check the SHA-256, and never strip macOS's
  quarantine or Gatekeeper checks. If macOS blocks an unsigned plugin, Pulsar explains how the user can allow it in
  System Settings, and leaves that choice to them. Uninstall removes exactly what was installed.
- **Other catalogues** can be added the same way as more sources.

### Risks

- **Licences:** plugins check their licence when they load. Pulsar must surface errors such as "demo mode" or
  "not authorized" and never work around them.
- **The phone can't show plugin windows.** Only knobs and presets work remotely.
- **Some plugins misbehave when hosted offline.** Kontakt libraries can take a long time to load. The worker needs
  timeouts and a per-plugin "known issues" note.
- **Mac-only items (AU, Apple's system AUs) need a check**, and Windows users would see VST3 only.

### Plugin step 1 checklist (roadmap phase 3)
1. Add the plugin worker and its library to `requirements.txt`, behind an optional "plugins" install step.
2. Add `backend/plugins.py`: scan, test-load and cache.
3. Add `/plugins` (list), `/plugins/render` (MIDI or audio in, WAV out) and `/plugins/scan`.
4. Add a SOUNDS-style PLUGINS panel in the Studio: list, filter by instrument or effect, and "render this clip
   through…".
5. Tests: render a C major scale through Apple's AUSampler and check the notes. Run an audio clip through AUDelay
   and check the delay time.
6. Add a SETUP.md section on installing, scanning, licences and Reason via the Rack Plugin.

---

## 5. Reference: Dec 15 findings

- **Apple Loops labels.** Apple Loops CAFs keep their labels in a `uuid` chunk
  (`29819273-b5bf-4aef-b78d-62d1ef90bb2c`) after the audio data. All 20,876 local Apple Loops carry it. Before
  0.55 the index had a tempo for 18 of them and a key for 70; after 0.55, 19,731 and 12,190. Logic Addons CAFs on
  Data Backup (~21k) weren't measured because the drive wasn't mounted.
- **Filter type 1** is a high-pass in Hz (`engine.js` maps `[LP, HP, BP]`), so it isn't the mud.
- **The Dec 13 master**, against pink noise: 63 Hz loudest, 250 Hz −5.6 dB, 500 Hz −10 dB, 8–16 kHz −12 to
  −13.5 dB.
- **Data Backup roots** (all indexed):

  | Pack | Items | Loops |
  |---|---|---|
  | Ultimate Rave | 116,597 | 32,759 |
  | Logic Addons | 43,919 | 30,786 |
  | Vengeance | 25,318 | 6,858 |
  | Acid Lines… | 692 | 222 |
  | Prime Loops Dubstep | 432 | 145 |
  | Riemann Techno | 175 | 115 |

  `[VERIFY]` on-disk counts against these once the drive is mounted.
- **SETUP.md install path:** fixed Dec 14, and it says `~/Documents/pulsar-lab`.
- **Index backups:** `output/_sounds/index.v1-backup.json` (before 0.55).
