# Pulsar Studio: features

Version **0.60-beta** (Dec 16, 2026). This lists what Pulsar does today and what's planned. Details and how-tos
are in [SETUP.md](SETUP.md); the work plan is in [PLAN.md](PLAN.md); release notes are in
[CHANGELOG.md](CHANGELOG.md).

**Labels:**
- *(untested on real material)*: the feature works on test signals but hasn't been checked on real recordings.
- *(not yet run for real)*: the code is written but has never been run against the real tool or library.

---

## Available now

### Getting started
- **Desktop app (Pulsar Studio.app):**
  - Starts the server in a Terminal window.
  - Restarts it automatically when the code on disk is newer than the running server.
  - Starts ACE Music if it's installed, then opens the Studio in your browser.
- **Scripts:** `scripts/setup.sh` (one-time install, with confirmation before the large torch download) and
  `scripts/run.sh`, which prints the local and phone (Tailscale) URLs.
- **Reachable from your phone** over Tailscale (the server binds 0.0.0.0:8800).

### Lab (`/`)
**Stem separation**
- Load a track and **Separate** it into stems with Demucs, on your Mac.
- Model: `htdemucs_ft` by default (best quality), or the faster `htdemucs`.
- Device: Apple GPU (MPS) when available, falling back to CPU automatically.
- Each stem gets a waveform. Drag to select a region, **▶ focus** to hear it, **set focus** to save it.

**Analyse → make sound**
- Measures the focused sound's timbre: pitch, brightness, noisiness, harmonic richness, odd/even harmonics, crest
  factor and envelope.
- Maps it to a PULSAR-16 synth patch you can download or load into the Studio.
- The preview is synthesized from the patch and contains no source audio.

**Generate a reference** (ACE Music, a local service)
- ACE Music writes an original track from a prompt, then **Separate this track →** sends it to Demucs.
- **Write score (ABC)** has the model write melody and chords first, saved next to the stems.
- A status pill shows ready, busy, loading or offline. Generation runs in the background and the page polls for it.

**Hum → Sound**
- Hum or sing up to 30 s, or load a file.
- **Tones:** 17 continuous tones (analog lead, supersaw, acid, sub, Reese, theremin, strings, cello, brass,
  flute, clarinet, choir, diva, male ooh, organ, distorted guitar, FM glass pad). Slides, vibrato and loudness are kept, and pushing harder
  sounds brighter.
- **Note instruments:** struck and plucked instruments (piano, marimba, bells, harp, kalimba, steel pan,
  pizzicato, upright bass) and your own Lab patches play the take as notes.
- **Settings:** octave (auto or manual), snap to a key, and tuning strength from off to hard. "Keep my vibrato &
  slides" leaves the wobble in.
- **My voice:** if you sang words, your own voice is kept and cleaned up (rumble and mud out, de-essed,
  compressed, a little reverb), and tuned note by note toward the key when tuning is on.
- **Riffs:** hum a riff to get a guitar (clean, crunch, high-gain, fuzz, acoustic; double-tracked and power chords
  available) or a bass guitar (fingered, picked, overdriven). Short hums become palm-muted chugs.
- **Harmony:** 3rd above or below, 5th, 6th, triad, octave, power, or full stack. It stays in key and is panned
  around the lead.
- **Output:** download a 24-bit WAV, or save it to your sounds (indexed at once for the Studio).
- *(singing/humming detection untested on real material)*

### Studio (`/studio`)

**Arrange and edit**
- Logic-style arrangement with audio, drum, synth, guitar, instrument and FX tracks.
- **Clips:** drag to move (snaps to the grid), drag edges to trim or extend, Alt-drag to copy, ⌘D duplicates,
  Delete removes. Double-click a drum or synth lane for a new pattern clip.
- **Ruler:** drag the top strip to set the cycle region; click lower to move the playhead.
- **Keys:** Space plays and stops, L toggles the cycle.
- **Zoom and snap:** zoom slider; snap to bar, beat, 1/16 or off.
- **Song settings:** swing, master volume, key and tempo controls in the transport.
- **Projects:** save and open (stored in `output/_projects/`), autosave in the browser, and **Bounce** the cycle
  or the whole song to WAV.

**Rack (Reason-style, per track)**
- **Devices:** instrument, then drive, filter (low-, high-, band-pass), 3-band EQ, compressor, chorus,
  tempo-synced delay (mono, ping-pong, tape, with wobble), reverb (room, plate, hall, chamber, with damping and
  width), stereo width (mono lows, Haas), sidechain duck (on kick or beat), and the channel (volume, pan, mute,
  solo).
- **Knobs:** drag up or down (Shift for fine), double-click to reset. Click a device's light to bypass it; turning
  a knob on a bypassed device switches it on.

**Instruments**
- **PULSAR-16 synth** with a note roll, a role-based patch generator (bass, pad, keys, pluck, lead) and
  Variation.
- **Drum machine:**
  - Four synthesized kits: 808, 909, dubstep, Pulsar.
  - A step sequencer with per-voice level, tune and decay.
  - **Patterns…** classics: 808 Electro, Miami bass, Trap, Boom bap, Four on the floor, Rolling techno, Garage
    shuffle, Halftime, Riddim, Broken.
  - Samples from your library can go on any pad.
- **Guitar:**
  - A synthesized guitar (Karplus-Strong strings) through clean, crunch, high-gain, fuzz and acoustic amps.
  - Techniques: palm mutes, scratches, power and full chords, bends, slides, vibrato, pinch harmonics, tremolo
    picking, hammer-ons, strums, let-ring.
  - **46 riff styles in 9 families** (metal, rock, blues and country, funk/soul/pop, indie and ambient, acoustic
    and world, jazz, electronic, lead). Each brings its amp, tuning and space.
  - Riffs follow the chords. **Surprise me** picks a style.
- **Modelled instruments** (+ Instrument…): grand and electric piano, drawbar organ with rotary speaker, string
  ensemble, pizzicato, harp, choir, flute, clarinet, brass, vibraphone, marimba, glockenspiel, tubular bells,
  kalimba, steel pan, upright bass. Each plays a fitting part over the song's chords.
- **Instant voices:** diva, male ooh, whisper, choir.

**Generators (PRODUCE panel)**
- **SONG:** chords → drums → bass → melody → sounds → arrangement → transitions → mix → master.
  - Genres: house, techno, hip-hop, trap, dnb, dubstep, riddim, electro, breakbeat, industrial, darktechno.
  - Mood, key and length are choosable.
  - **Genre bending:** pick several genres to blend their drums, chords and sounds.
- **CHORDS:** a voice-led progression for a mood (uplifting, emotional, dark, dreamy, tense), as pad, stabs, 8th
  pulse or arpeggio, with optional 7ths.
- **MELODY:** a motif and its answer over the chords.
- **DRUMS:**
  - Groove generator: style, kit, bars, density, complexity, fill, and **human timing** that's kept in exports.
    HUMAN spreads hits up to ±20 ms, kick tightest.
  - **Mutate** changes about a fifth of the hits.
  - **ACE audio grooves** generate a real audio loop at the song's tempo and key, optionally split into stems.
- **BASS:** offbeat, rolling acid, follow-the-kick, 808 glide, dubstep wobble.
- **SOUND:** generate or vary a synth patch.
- **ARRANGE:** turns the loop into intro → build → drop → break → build → drop → outro (short, medium or long), with
  section markers.
- **FX:** risers, impacts and downlifters, or one effect at the playhead.
- **MIX** and **MASTER** (below).
- **Library:** every separated Lab job. **+** adds a stem or the full mix as a track; **→ synth** loads that job's
  analysed patch into a synth track.

**Loops and samples (SOUNDS tab)**
- **Indexed automatically:** Apple Loops, Logic's sound library, `~/Music/Audio Music Apps`. You can add any
  folder.
- **Labels read from the files:** Apple Loops tempo, key, category and genre (~20k Apple Loops); ACIDized WAV
  tempo and root; AIFF loop data. Anything missing is guessed from names.
- **Duplicates hidden:** extra copies of the same file (a pack unpacked twice, Logic Addons repeating installed Apple
  Loops) are left out of search and loop songs; nothing is deleted.
- **Use a sound:** preview it (CAF and AIFF converted once with macOS's afconvert), search, **+ song** (stretched
  to the song's tempo with pitch kept), **→ kit** (onto a drum pad), **→ sampler** (a playable instrument from a
  one-shot).
- **Import packs…:**
  - Reads Logic `.pkg` installers (flat and bundle), `.mpkg`, `.dmg`, `.zip`, and installers nested inside them.
    Only the audio is kept; nothing is installed system-wide. Disk space is checked first, and packs already
    imported are skipped.
  - **ReCycle REX loops** convert to WAV. This needs Reason Studios' free REX Shared Library. *(not yet run
    against the real REX Shared Library)*
  - **BIN/CUE sample CDs:** audio tracks are cut at the silences into single sounds, and data discs are opened
    read-only.
  - Formats it can't read are counted and named.
- **Make a song from my loops:**
  - Picks drums, bass, harmony, lead, vocal and FX loops, preferring loops written together (Apple song sets). The
    drum part is always a full beat, and effects are never used as keys or lead.
  - Pitched parts stay within 2 semitones of one key, and every loop is stretched to the song tempo.
  - Lays the loops out over a song structure, then mixes each loop by its role (each loop is measured, so a
    sub-heavy bass or a dark drum loop gets its own correction) and masters the song.
  - Loops on an unplugged drive are skipped, and the app says how many.
  - **Again** picks other loops. "Keep my song's tempo and key" fits them to the current song.

**Vocals and lyrics (LYRICS tab)**
- **Lyrics:** written by your local Ollama with verse and chorus tags. A lyric library saves your sheets; removed
  sheets are kept in a deleted folder, not destroyed.
- **Sing it:** ACE Music sings the lyrics. **Sing over my song** writes your song as a score (tempo, key, chords,
  a singable melody), so the vocal follows your chords and starts at bar 1.
- **Lead voices:** diva, angel, dream-pop, soul baritone, R&B falsetto, dark baritone, gritty rock, gospel choir,
  operatic soprano. The melody moves into the voice's range.
- **Your melody:** hum the vocal melody and the singer follows it. A quiet guide track is added.
- **Beat-match:** finds the beats and time-stretches the vocal onto the grid, so drift can't build up.
- **Clean vocal:** removes the instrument bleed Demucs leaves between phrases, plus rumble, and adds gentle
  de-essing.
- **Vocal chain:** high-pass, mud cut, compression, room and tempo delay.
- **Backing vocals:** a harmony a third above, oohs and aahs on chord tones, or echoes of line endings.

**Play it in yourself**
- **DUET:** hum or beatbox into the mic for 1–8 bars, with a count-in, over the song or a metronome. The take
  becomes a melody track, a bass line or a drum pattern. **Redo last take** re-reads it with other settings.
  *(beatbox untested on real material)*
- **TAP DRUMS:** pads on mouse, touch or keys A S D F G H (Shift for softer). The take is recorded with a
  count-in, quantised to 16ths, corrected for output delay, and replaces or adds to the pattern.
- The mic works at `127.0.0.1` on the Mac or over HTTPS (browsers block it on plain-HTTP remote addresses).

**Voice Lab (VOICE tab)**
- **Exercises:** long notes (steadiness), range siren, a pitch-trainer scale scored in cents with sharp/flat
  coaching, lyric lines, reading aloud, free singing.
- **Takes:** checked for clipping, low level, room noise and silence. A dataset view shows minutes and your
  measured range, and generated melodies move into that range.
- **Train my voice:** builds an RVC model with Applio. **Re-sing in my voice** converts a vocal clip. *(training
  not yet run for real)*

**Mix, master and export**
- **Auto-mix** by track role: levels, pans, EQ, compression, high-pass, reverb types, width with mono lows, and a
  sidechain pump for four-on-the-floor genres.
- **Level doctor:**
  - Clip light per track and on the master. `LIM` shows how much the limiter is taking off.
  - **Ear guard** drops 11 dB if the output stays painfully loud.
  - **Scan** renders each track alone and flags overs, hot or squashed tracks, inaudible parts, DC offset,
    damaged audio files and level jumps. Each issue has a fix, and **Fix all** runs them.
  - **Repair** rebuilds short clipped peaks, removes DC and tames over-loud files, writing a copy and leaving the
    original untouched.
- **Metering:** live short-term LUFS in the transport.
- **Auto-master:** measures the song's tonal balance and sets the master EQ (low end and top) toward a target, then
  the glue compressor and maximizer to club (−9), streaming (−14) or warm (−11) LUFS. True peak is reported.
- **Export:**
  - **Studio master:** rendered in 32-bit float, normalised on the server, through a 4× oversampled true-peak
    limiter at −1 dBTP, then dithered.
  - **Mix as heard.**
  - **Stems:** one WAV per track in a zip, unmastered, all starting at bar 1.
  - Formats: 44.1, 48 or 96 kHz; 16-bit dithered, 24-bit or 32-bit float.

**AI help** (local models only)
- **Producer chat:** type, or talk using the browser's speech recognition, which sends audio to Apple or Google.
  "Dark dubstep at 140", "make the bass wobblier", "drop C industrial riff", "it's too busy". It turns requests
  into actions:
  - songs, tempo, key, chords, drums, bass, melody, guitar
  - synth character, new sounds, song forms, breakdowns, FX
  - mute, solo, volume, declutter
  - mix, master, level clean-up, export
  - instruments, formulas, genres, loop songs
- **HITS:**
  - Analyse songs one at a time or a whole folder (up to 200, in the background) for tempo, key, chord loop
    (matched to named progressions), structure, time to the first chorus, loudness and hit conventions.
  - **Hit DNA** summarises them, and **Make a song from the DNA** builds one.
  - **Formula library:** named progressions × structure templates (pop, EDM, hip-hop, rock, club techno,
    hook-first).
  - *(accuracy untested on real records)*
- **Genre lab:** measures genre features across analysed songs. An analyst, a critic and a synthesis step (each on
  a different model tier) write a genre profile with production rules. Songs can be tagged with genres, and the
  chat can study a genre and make songs from it.
- **Model chain:** follows your OllamaRemote router's tiers (fast, strong, reasoning, creative, long-context),
  re-read every 5 minutes. Calls go through its chat server when it's up, otherwise straight to Ollama.
  Environment variables can pin any tier.

### Runs on
- macOS on Apple silicon, Python 3.12, a modern browser.
- No accounts and no cloud. The server has **no authentication**, so keep it on your own machine or a private
  Tailscale network.

---

## Planned

Release order, one version per push (see PLAN.md for the "done when" checks). Effort figures are estimates.

**Next: the sound work**

| Version | Theme | What it adds |
|---|---|---|
| 0.61 | Live feel 2 | Timing and loudness variation on bass, chords and lead; per-hit drum variation; slow analog drift on the synth; version shown in the app |
| 0.62 | Real sounds in one-click songs | Real drum samples from your library on the pads; real loops for bass, chords and lead (choose synth, real or mixed per part); recorded room and plate reverbs |

**Then: live performance and DAW (from 0.63, in phases)**

| Phase | Theme | What it adds | Effort |
|---|---|---|---|
| 0 | Foundation | **Undo/redo**; a richer project format (note velocity, free note lengths, room for automation and routing; old projects still open); a steadier clock that keeps time while the page is busy; engine tests | 2–3 weeks |
| 1 | Live core | **Clip launcher** with scenes, launching on the next bar or beat, and follow actions; **MIDI controller input** and MIDI learn; tap tempo; performance FX (filter sweep, beat repeat, tape stop, XY pad); freeze heavy tracks to audio; stage mode (no AI or network calls mid-show, keep-awake, crash recovery, CPU meter) | 3–4 weeks |
| 2 | DAW core | **Recording onto tracks** with monitoring, latency compensation, punch-in, takes and comping; a full **piano roll** with velocity, off-grid notes, quantize and keyboard recording; **automation lanes**, clip gain, fades and crossfades; **sends, returns and group buses**, sidechain from any track, a mixer view; split and cut tools; MIDI file import and export; tempo map, time signatures and audio that follows tempo changes; bounce in place, project versions, media clean-up; stem separation in the background | 4–6 weeks |
| 3 | Plugins | Sampler instruments (SFZ, SoundFont, Logic EXS); installed **AU and VST3 plugins** (Massive X, Serum, Kontakt, the Reason Rack Plugin…) rendered through instruments and effects, with a rack device, knobs and presets; a **plugin catalogue and installer** for free and open-source plugins (e.g. Slop Free Audio Club), never bypassing macOS security; browser plugins (Web Audio Modules, Faust) in real time | 3–4 weeks |
| 4 | Stage sync | MIDI clock out; Ableton Link (*not yet tested for timing*); a looper with overdub; set lists with preloading and transitions; cue or click to headphones (*multi-output interfaces not yet checked*); lights on controller pads; the phone as a wireless controller, behind sign-in and HTTPS | 3–4 weeks |
| 5 | AI showcase | An **AI jam partner** that plays along live on your Mac (Magenta RealTime; *licence and performance on this Mac not yet checked*); any song split into stems you can launch; new variations of the playing clip queued for the next bar; hum straight into a launcher slot; a set list advisor; a short list of stage voice commands; a jam recorder that turns a live set into an arrangement | 4–6 weeks |
| 6 | Native engine (research) | Real-time AU/VST3 playback and lower-latency monitoring through a native helper; deciding on a desktop wrapper | Large |
| 7 | Release polish | DAWproject export (opens in Bitwig, Studio One and Cubase); signed installer and update check; a licence; docs, a demo project and a short video; tests and CI; a faster sound index; a keyboard map and screen-reader labels | About 2 weeks |

Alongside these: accuracy work on real material (patch mapping, HITS and the Genre lab, DUET beatbox), `score.abc` to
PULSAR-16, a first real Applio training run and a real REX library test.

### Fixes and upkeep (alongside releases)
- Long clips still draw on a canvas as wide as the clip; cap them like the ruler if they show the same box.
- Clearer notice when the server is running older code than is on disk.
- Clean-up of index entries from packs that were deleted.

### Open decisions
- Launcher: a Terminal window (now) or a background service.
- HTTPS over Tailscale, so the mic works from the phone.
- Optional sign-in, if Pulsar is ever reachable beyond your own network.
- Browser speech recognition, which sends audio to Apple or Google.
- Licences: ACE Music's model licence and any plugin-hosting library, before Pulsar is sold.

### Known issues
- Songs from "Make a full song" sound synthetic: every part is a basic oscillator (0.61 and 0.62 address this).
- The sample index is a 135 MB JSON file; SQLite is under consideration.
- No tests or CI yet.
