# Pulsar Studio: plan

Updated Dec 15, 2026, at **0.56-beta**. Versions go up by 0.01 per release (see CHANGELOG.md). Items marked
`[VERIFY]` are inferred and haven't been checked on the running app.

1. [What still needs improvement](#1-what-still-needs-improvement): every known problem.
2. [Build order](#2-build-order-by-release): what goes into each release.
3. [Feature requests](#3-feature-requests): bigger ideas, with size and status.
4. [Plugin support](#4-plugin-support): design for using AU, VST3 and web plugins.
5. [Reference](#5-reference-dec-15-findings): the Dec 15 measurements behind the sound work.

---

## 1. What still needs improvement

### Loop songs (the muddy sound)
- **Loops with an unknown tempo play at their own speed.** `/sounds/fit` leaves them unstretched, so they drift
  against the drums. Apple Loops are now mostly fixed (0.55), but ~45% of all indexed loops still have no tempo.
- **Offline files can be picked.** 187,133 of 208,072 indexed items are on the Data Backup drive. When it isn't
  mounted, `compose()` can still pick them. `[VERIFY]` whether that gives a silent track or an error.
- **Pitched loops aren't held to one key.** An unknown or distant key only costs a loop a point or two.
- **Apple's matching sets aren't used.** 1,349 Apple Jam Pack sets of 6 or more loops (28,806 loops) were written
  to play together, but the picker only prefers the same top-level pack.
- **Loop tracks barely get mixed.** `autoMix()` gives audio tracks only a volume and a 150 Hz high-pass. There's no
  bass mono or duck, no drum compression, no low-mid dip and no width.
- **About 40% of the index is duplicates.** 82,055 items share a name and size with another item, from nested roots
  and a second unpack of the Ultimate Rave library.
- **161 Apple Loops have tempos outside 60–200 BPM**, probably half- or double-time. They should be folded into
  range.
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
- **Broken-image boxes in Brave on macOS (unresolved).** Your screenshot shows them on every track row. 0.55 moved
  the track grid to CSS, but the canvas-size cause given then is ruled out: real Brave draws canvases that wide. Next
  checks: does it still happen after a reload, and does turning Shields off for `127.0.0.1` change it?
- **The ruler and each clip are still drawn on canvases as wide as the song or clip.** That's harmless in Chromium
  and Brave as tested, but it's the same pattern.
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
| **0.57** | Loops that fit | (a) Estimate unknown tempos from length at whole bar counts; leave ambiguous ones out of pitched and drum parts. (b) Skip offline files and show "N loops offline" in SOUNDS. (c) Key lock within ±2 semitones, with Apple's "both" key type allowed. (d) Strong preference for loops from the same Apple set. (e) Fold out-of-range tempos. | A 20-seed loop-song test: no unstretched loop, no offline pick, pitched parts within ±2 semitones |
| **0.58** | Loop mix | (a) Role-based mix for loop tracks (bass mono and duck, drum compression, harmony high-pass and low-mid dip, width). (b) Index dedupe and nested-root cleanup. (c) Before/after spectrum measurement. | 63 Hz ≤ +3 dB over 250 Hz, and 8 kHz within 6 dB of pink, on a fixed-seed loop song |
| **0.59** | Live feel 2 | (a) Timing and loudness variation on bass, chords and lead. (b) Per-hit drum variation (tone, decay, level). (c) Slow analog drift on PULSAR-16 oscillators. (d) Version shown in the Studio, and a clear "restart the server" notice. | An export shows note-to-note variation on every track; the version shows in the header |
| **0.60** | Real sounds in "Make a full song" | (a) Drum pads loaded from library one-shots (kick, snare and hat by category and key). (b) An option to fill bass, chords and lead from real loops instead of oscillators. (c) Recorded room and plate reverbs. | One-click song with real drums; the user can choose synth, real or mixed per part |
| **0.61** | Sampler instruments | SFZ and SoundFont instruments, plus Logic EXS instruments where their samples are on disk (reading `.exs` mappings), playable from PULSAR-16 note clips | A Logic piano or bass plays a generated part |
| **0.62** | Plugins, phase 1 | Offline plugin rendering: effects and instruments (section 4) | A note clip renders through an installed AU or VST3 instrument and comes back as audio |
| **0.63** | Plugins, phase 2 | A plugin device in the rack, auto-generated knobs, presets saved in the project, an "open editor on the Mac" button, re-render on change | The plugin round-trips from a phone: change a knob, hear the re-render |
| **0.64** | Editing basics | Undo/redo, and recording audio onto tracks | 50-step undo; a mic take lands on the grid at the right offset |
| **0.65** | Tempo and jobs | Re-stretch audio clips on tempo change, Demucs as a background job with progress | Tempo change keeps clips in sync; separation shows progress |
| 0.66+ | Accuracy and backlog | Stage 2 patch mapping on real stems, HITS and Genre accuracy, DUET beatbox accuracy, `score.abc` to PULSAR-16, Applio voice run, real-library REX test | Per item |

These run alongside releases where they fit: tests for the chunk readers and the picker (start with 0.57), the
Brave check (as soon as you can reload), and SQLite for the index if load time turns out to matter.

---

## 3. Feature requests

Size: S = a day or less, M = a few days, L = a week or more.

| # | Request | Why | Size | Status |
|---|---|---|---|---|
| FR-1 | **Use third-party plugins** (AU and VST3: Massive X, Serum, Kontakt, the Reason Rack Plugin…) | Real instruments and pro effects | L | Planned 0.62–0.63; design in section 4 |
| FR-2 | **Browser-native plugins** (Web Audio Modules 2.0, Faust) | Real-time plugins that also work from the phone | M | After FR-1; research |
| FR-3 | Real-time plugin playback (not only rendered) | Play a plugin live while arranging | L | Research; needs a native audio helper |
| FR-4 | Sampler instruments: SFZ, SoundFont, Logic EXS | Played, recorded instruments without plugins | M | Planned 0.61 |
| FR-5 | Real drum kits from the library on drum pads | Live drums instead of synthesized ones | M | Planned 0.60 |
| FR-6 | Loop parts in "Make a full song" | Real playing in one-click songs | M | Planned 0.60 |
| FR-7 | Undo/redo | Basic editing safety | M | Planned 0.64 |
| FR-8 | Record audio onto tracks | Vocals and instruments into the arrangement | M | Planned 0.64 |
| FR-9 | Re-stretch audio on tempo change | Change tempo without breaking loops | M | Planned 0.65 |
| FR-10 | MIDI controller input (Web MIDI) | Play PULSAR-16 and plugins from a keyboard | S | Not scheduled |
| FR-11 | MIDI file import and export | Move parts to and from other DAWs | S | Not scheduled |
| FR-12 | Stem export as a Logic or Ableton project | Finish songs in a full DAW | M | Not scheduled |
| FR-13 | Version and update check in the app | Know what's running; show new releases | S | Planned 0.59 |
| FR-14 | Licence for the repo | Clarify reuse; needed before selling | S | Open decision |
| FR-15 | **Plugin catalogue and installer** (Slop Free Audio Club and similar lists) | Find free and open-source plugins and install them without leaving Pulsar | M | Planned with 0.62–0.63; design in section 4 |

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
3. **Render (phase 1, 0.62).**
   - **Instrument:** a PULSAR-16 note clip is sent as MIDI, rendered through the plugin at the project tempo, and
     comes back as an audio clip.
   - **Effect:** a track or clip is rendered through a chain of plugins.

   Results are cached by clip, plugin state and tempo, so unchanged parts don't render again.
4. **Rack device (phase 2, 0.63).** A PLUGIN device in the Studio rack:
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

### Phase 1 checklist (0.62)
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
