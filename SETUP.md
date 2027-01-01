# Pulsar Studio — Stage 1 Runbook (Reference Isolation)

## What this is (report first)

A local web app that runs on your MacBook and is reachable from your phone the
same way NovelWise is: Flask server bound to `0.0.0.0`, hit over your Tailscale
IP. Your local AI does the lifting — **Demucs** splits an uploaded track into
`vocals / drums / bass / other`, then you brush a region on one stem to set the
**focus**. That focus (`stem`, `start`, `end`) is written to
`output/<job>/focus.json`, which is the exact handoff Stage 2 will read to do
analysis → resynthesis.

Nothing here touches the internet except (a) the one-time Demucs model download
and (b) whatever audio *you* choose to load. Bring your own / rights-clean audio.

## Prerequisites

- macOS on Apple Silicon (your M3 Max is ideal). `[VERIFY]` `python3.12`
  present at `/opt/homebrew/bin/python3.12` — that's the arm64 build we settled
  on. If it's elsewhere, pass `PYTHON="$(command -v python3.12)"` to setup.
- Tailscale installed and green on both the Mac and the phone (already done).
- **Do not** use Homebrew Python 3.14 for this — torch/demucs have no wheels
  for it yet. `[VERIFY]` torch wheel availability if you deviate from 3.12.

## Install

    cd ~/Documents
    # extract the zip here so the folder lives at ~/Documents/pulsar-lab
    # (the Desktop launcher and every script expect this path)
    cd pulsar-lab
    bash scripts/setup.sh

Run the script — **don't paste it line-by-line** (zsh rejects pasted `#`
comment lines, which has bitten us before). It creates `.venv` on Python 3.12,
then asks before the large (~2–3 GB) torch/demucs install. Both steps have
confirmation gates.

> Gotcha: once set up, **do not move the folder**. Moving it breaks the venv's
> absolute paths — the recurring NovelWise venv problem.

## Run

    bash scripts/run.sh

It prints three lines: the localhost URL, your **phone URL** (auto-filled from
`tailscale ip -4`), and the bind address. Open the phone URL in Safari.

- Server binds to `0.0.0.0` on port `8800`. Localhost binding is the #1 reason a
  local app is unreachable from the phone — this avoids it.
- Change the port with `PORT=9000 bash scripts/run.sh` if `8800` is taken.

### If the phone can't connect

1. Confirm the URL uses the Mac's Tailscale `100.x.y.z` IP, not its `192.168.x`.
2. `[VERIFY]` macOS firewall: System Settings → Network → Firewall. If on, it
   can silently block the first inbound connection — allow Python when prompted,
   or toggle the firewall off briefly to isolate the variable.
3. Exit node routing is irrelevant here; turn it off while testing to remove a
   variable.

## Use

1. Load an audio file, tap **Separate**. First run downloads the Demucs model
   (`htdemucs_ft` — the fine-tuned 4-model ensemble, ~320MB total vs ~80MB for
   plain `htdemucs`), so the first job is slower and needs internet.
   `[VERIFY]` model download needs internet on that first run.
2. Each stem gets a waveform. **Drag across a waveform** to select a region.
3. **▶ focus** previews just that region; **set focus** writes
   `output/<job>/focus.json`.

## Device / performance notes

- Device auto-selects **MPS → CUDA → CPU**. On Apple Silicon MPS is tried first;
  if a demucs op isn't MPS-supported it **auto-falls back to CPU** rather than
  failing. `[VERIFY]` MPS coverage varies by torch version — force with
  `DEMUCS_DEVICE=cpu bash scripts/run.sh` if you see MPS errors.
- `htdemucs_ft` is now the default (best quality demucs ships, ~4x slower
  since it runs 4 models). Drop back to the faster original with
  `DEMUCS_MODEL=htdemucs bash scripts/run.sh` if a job feels too slow over
  Tailscale on the phone.

## What Stage 2 will consume

`output/<job>/focus.json`:

    { "id": "<job>", "stem": "bass", "start": 12.34, "end": 14.90 }

Plus the isolated stem at `output/<job>/<stem>.wav`. Stage 2 reads that region,
extracts the timbre fingerprint (f0, spectral envelope, ADSR, brightness,
harmonic/noise ratio), and maps it onto the synth engine — recipe, not audio.

## Honest limits (hostile-auditor pass)

- Separation is synchronous — the browser waits for the whole job. Fine for a
  prototype; Stage 2+ should move to a background job + progress.
- No auth. It's exposed only inside your tailnet, which is the intended trust
  boundary — do **not** port-forward `8800` to the public internet.
- `[VERIFY]` end-to-end (Demucs actually running `htdemucs_ft`) has not been
  executed by me on your Mac — I can't run torch/MPS in my sandbox, and the
  model-weight host isn't reachable from my cloud sandbox either. I did confirm
  `htdemucs_ft` is a real, correctly-named model in the exact demucs version
  already installed in `.venv` (checked its registry file directly). First
  real run on your Mac is still the real test — expect a ~320MB download and
  a noticeably longer first job than `htdemucs` was.

---

## Stage 2 — Analyze → Sound (now included)

After **set focus**, hit **Analyze → make sound**. The backend reads the focused
region of the isolated stem and, using pure numpy/scipy DSP (added dep: `scipy`,
installed by `setup.sh` from `requirements.txt`):

1. **Extracts a timbre fingerprint** — f0/note (autocorrelation), spectral
   centroid + 85% rolloff (brightness), spectral flatness (tonal↔noisy),
   harmonic richness + odd/even ratio (which oscillator fits), crest factor, and
   a measured ADSR.
2. **Maps it to a PULSAR-16 patch** — oscillator, filter cutoff/reso, EG int,
   ADSR, detune, drive. Same key schema as the engine, so `patch.json` loads
   straight in as a tone.
3. **Renders a preview** — a fresh sound synthesized *from the patch*, containing
   **zero source audio**. That's the legal-clean proof: recipe, not cake.

Outputs land in `output/<job>/`: `patch.json` (the recipe) and `preview.wav`.
The UI shows the fingerprint + patch and plays the preview; **download patch**
saves the JSON to drop into the engine.

Verified in-sandbox (real DSP, not stubbed): a 110 Hz saw → `A2`, saw-family
patch; a 440 Hz sine → `A4`, sine patch; isolated 82 Hz bass → correct f0; and
the full `/separate → /focus → /analyze → /preview` HTTP path. The only piece
still needing your Mac is Demucs itself (Stage 1 separation).

### `[VERIFY]` on your first real run
- Analysis quality on *real* separated stems (vs my synthetic test tones) — the
  mapping thresholds may want tuning once you hear previews from actual material.
- Very short focus regions (<~0.1 s) fall back to analyzing the whole stem.

---

## Stage 0 — Generate a reference (ACE Music V1 Flash)

A **Generate** panel at the top writes an original track with the local
ACE Music V1 Flash model, so you have rights-clean source material to separate
and mine for sounds, instead of only other people's audio. Flow: describe the
track → **Generate** → listen → **Separate this track →**, which runs the
normal Stage 1 on it (stems, focus, analyze → patch).

- ACE runs as its own local service; Pulsar Studio only talks to it. Install it
  once and start it before `scripts/run.sh`:

      curl -fsSL https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/latest/download/install.sh | sh
      acemusic download                 # ~13 GB of models (MLX 4/8-bit LM on Apple silicon)
      acemusic service start            # background; binds 127.0.0.1:23765 (or the next free port)
      acemusic ps                       # shows the address and readiness

- Pulsar Studio finds the service through `~/.config/acemusic/service.json`, then by
  probing 23765–23784; override with `ACE_URL=http://127.0.0.1:<port>`.
- The panel's pill says **ready / busy / loading / offline**. The phone never
  talks to ACE directly (it's loopback-only); Pulsar Studio proxies the audio.
- **write score (ABC)** makes the model write melody + chords first; it's saved
  as `output/<job>/score.abc` next to the stems, for a later step that turns it
  into a PULSAR-16 sequence. `source.json` records the prompt, seed and ACE
  session so a sound can be traced back to the track it came from.
- Generation is asynchronous (the page polls); separation is still synchronous.
- Licence: the model weights are under the ACE Music v1 Flash Community License
  (code Apache 2.0). Read it before selling anything made with it or renting
  the app out as a service.

---

## Studio — arrange, tweak, groove (`/studio`)

Open **http://<mac>:8800/studio** (or the STUDIO ↗ link in the Lab header).

- **Arrangement (Logic-style):** tracks of audio stems, drum patterns and
  PULSAR-16 synth lines. Drag clips to move them (snaps to the SNAP setting),
  drag a clip's edges to trim or extend it, Alt-drag to copy, ⌘D duplicates,
  Delete removes, double-click a drums/synth lane for a new pattern clip.
  Drag along the top strip of the ruler to set the cycle region; click lower
  on the ruler to move the playhead. Space plays/stops, L toggles cycle.
- **Rack (Reason-style):** the selected track's devices, left to right:
  instrument (KIT step sequencer with per-voice level/tune/decay, or the
  PULSAR-16 synth with its note roll), then Drive, Filter, 3-band EQ,
  Compressor, Delay (tempo-synced), Reverb, and the channel (volume/pan).
  Drag knobs up/down (Shift = fine), double-click to reset, click a device's
  LED to bypass it. Turning a knob on a bypassed device switches it on.
- **Drum machine:** the drums track's KIT device switches between four
  synthesized kits: **808** (long boom kick, tuned snare, metallic hats,
  cowbell), **909** (punchy clicky kick, bright noisy snare, rimshot),
  **DUBSTEP** (sub kick, huge layered snare with a long tail, crisp hats, laser
  zap) and **PULSAR**. **Patterns…** loads hand-programmed classics: 808
  Electro, Miami bass, Trap, Boom bap; 909 Four on the floor, Rolling techno,
  Garage shuffle; Dubstep Halftime, Riddim, Broken. All voices are synthesized
  in the browser, so there are no samples to license.
- **Groove generator:** style (house, techno, hip-hop, trap, dnb, dubstep,
  riddim, electro, breakbeat), kit (auto picks the style's machine),
  bars, density, complexity, humanize and fill. **Generate groove** writes a
  drum pattern and a bassline in the project key and loops it; **Mutate**
  changes about a fifth of the drum hits. With no audio in the project it also
  sets the style's tempo and swing.
- **ACE audio grooves:** **Generate audio** asks ACE Music for a loop at the
  project tempo and key, then (optionally) splits it with Demucs and drops the
  stems in as tracks at the cycle start.
- **Library:** every separated job; **+** adds a stem (or the full mix) as a
  track, **→ synth** loads that job's analyzed PULSAR-16 patch into a synth
  track, so the sound you extracted plays the generated bassline.
- **Save / Open** stores projects in `output/_projects/`; the page also keeps
  an autosave in the browser. **Bounce** renders the cycle region (or the whole
  song) to a WAV download.
- Limits: no undo yet, no recording, audio clips don't time-stretch (change
  the tempo before you lay audio down, or regenerate it at the new tempo).

### Generators for every stage (Studio → PRODUCE panel)

| Tab | What it makes |
| --- | --- |
| **SONG** | One click: chords → drums → bass → melody → sounds → arrangement → transitions → mix → master, from a genre (house, techno, hip-hop, trap, dnb, dubstep, riddim, electro, breakbeat), mood, key and length. Replaces the current project (asks first). |
| **CHORDS** | A progression in the key for a mood (uplifting, emotional, dark, dreamy, tense), voice-led, as pad / stabs / 8th pulse / arpeggio, optional 7ths. A minor-mood progression in a major key is played from the relative minor. Bass and melody follow these chords. |
| **MELODY** | A 2-bar motif and its answer over the chords: chord tones on strong beats, scale steps between, phrase endings resolve. Density knob. |
| **DRUMS** | The groove generator and drum machine (808 / 909 / dubstep / pulsar), plus ACE audio grooves. |
| **BASS** | Offbeat, rolling acid, follow-the-kick, 808 glide or dubstep wobble, on the chord roots and locked to the kick. |
| **SOUND** | A new PULSAR-16 patch for the selected synth in the character of a role (bass, pad, keys, pluck, lead), or a Variation that nudges every setting. |
| **ARRANGE** | Turns the loop into Intro → Build → Drop → Break → Build → Drop → Outro (short / medium / long): drums thin out in intros, roll up in builds, drop out in breaks; bass only in drops; section markers on the ruler. Audio tracks are left alone. |
| **FX** | Risers into drops, impacts on them, downlifters into breaks (an FX track), or one effect at the playhead. |
| **MIX** | Levels, pans, EQ, compression, high-pass and space per track role; Flat mix resets. |
| **MASTER** | Renders the cycle (or the first drop), measures RMS loudness and sets master EQ, glue compressor and maximizer for club (≈ −9), streaming (≈ −14) or warm (≈ −12). The MASTER button opens the master rack. |
| **LYRICS** | Lyrics from your local Ollama (`LYRICS_MODEL`, default `mistral-small3.2:latest`; `OLLAMA_URL` to change the address) with [verse]/[chorus] tags, then **Sing it** has ACE sing them at the project tempo and key and drops the vocal stem in at the first drop. |

### Producer chat (Studio → CHAT)

Type, or press 🎙 and talk: "dark dubstep at 140, sparse, break at bar 33",
"make the bass wobblier", "hit every 8th downbeat", "drop C industrial riff",
"bend dark techno with industrial", "it's too busy". The local Ollama model
(`PRODUCER_MODEL`, default `qwen4:35b-a3b`) turns it into Studio actions:
song, tempo/key (re-keys every pitched part), chords, drums, drum patterns,
bass, melody, guitar, synth character (brighter/darker/softer/harder/wider/
plucky/wobblier), new sounds, custom song forms, breakdowns, downbeat hits,
FX, track mute/solo/volume, declutter, mix, master, level clean-up, play/stop.
Its brief is to keep songs uncluttered: few strong parts, space, and
"declutter" when you say it sounds busy. Voice uses the browser's speech
recognition (Safari/Chrome send the audio to Apple/Google to transcribe);
"send when I stop talking" sends after a short pause.

### Level doctor

- **Live:** a clip light per track (latches; click to reset), a master CLIP
  light (overs into the limiter or at the output), `LIM` = how many dB the
  master limiter is taking off (amber past 3, red past 6), and **EAR GUARD**
  (on by default): when the output stays painfully loud it drops 11 dB at once
  and tells you; it lets go after a few quiet seconds.
- **LEVELS → Scan** renders each track on its own (no master processing) over
  the cycle region or the first 32 bars and flags: overs past full scale,
  very hot tracks, over-driven/squashed parts, barely audible parts, DC offset,
  audio files that arrived clipped or over-amped, a mix slamming the master,
  an extremely loud or clipping output, and level jumps between sections.
  Each issue has **fix**; **Fix all** does them in a sensible order and scans again.
- **Repairing audio files** (`backend/levels.py`): removes DC offset, rebuilds
  short clipped flat-tops with cubic interpolation (up to ~1 ms each; longer
  flat tops can't be rebuilt honestly and are left to the limiter), brings an
  over-amped file down to about −14 dBFS RMS (never up), and soft-limits under
  −1 dBFS. The repaired copy goes to `output/_repaired/` and replaces the clip's
  source; the original file is untouched.

### Guitar and genre bending

- **GUITAR tab / + Guitar:** a synthesized guitar (Karplus-Strong strings,
  double-tracked left/right when it suits the style) through five amp models:
  clean, crunch, high gain, fuzz, acoustic. Techniques: palm mutes, dead-note
  scratches, power chords and full chord shapes (major, minor, sus, 7ths, 9ths,
  maj7, octaves, dyads), bends (with release), slides, finger vibrato, pinch
  harmonics, tremolo picking, hammer-ons, up/down strums, let-ring.
  **46 riff styles in 9 families** — Metal: industrial, gallop, reverse gallop,
  thrash, djent, breakdown, groove, nu-metal, death tremolo, black tremolo,
  doom, stoner · Rock: 8ths, punk, grunge, hard rock, surf, rockabilly ·
  Blues & Country: shuffle, blues licks, chicken pickin', boom-chick ·
  Funk/Soul/Pop: funk scratch, disco chucks, neo-soul, pop strum, reggae, ska ·
  Indie & Ambient: arpeggios, emo twinkle, post-rock swells, shoegaze, lo-fi ·
  Acoustic & World: Travis picking, flamenco, bossa nova, desert blues ·
  Jazz: comping, walking lines · Electronic: dark techno, synthwave, trap ·
  Lead: pentatonic, shred, melodic, harmonized twin leads. Each style brings its
  amp, tuning and space (delay/reverb) unless you untick "use the style's amp
  and tuning"; riffs follow the chords when there are chords. **Surprise me**
  picks a random style in the family. The chat knows every style by name.
- **Genres** now include **industrial** (metal) and **darktechno**, both with
  guitar. On the SONG tab pick several genre chips to bend them: the drums
  blend the styles' hit patterns and tempos, the first genre leads mood, bass
  and kit, the second sets the chord rhythm, the last the lead sound, and a
  guitar comes in if any of them has one.

### Vocals that fit the song (LYRICS → Sing it)

- **Sing over my song** (on by default when the song has chords): the Studio
  writes your song as an ABC score — tempo, key, the chord names bar by bar and
  a singable melody written over them (rests in the intro and outro) — and ACE
  sings your lyrics following that score instead of inventing its own chords.
  The vocal then lines up from bar 1. Untick it for a free ACE vocal (it goes
  in at the first drop).
- **Clean vocal** (also automatic after Sing it): a spectral gate takes out
  the instrument bleed and "watery" residue Demucs leaves between phrases
  (about −18 dB in tests, the voice's own level kept), rumble below 80 Hz goes,
  and a de-esser pulls 5–10 kHz down on sibilant moments (gentle, ~2 dB when an
  "s" overlaps a held note). The cleaned file goes to `output/_repaired/`.
- **Vocal chain** (Sing it, Clean vocal and Auto-mix): high-pass at 95 Hz,
  −3 dB at 350 Hz (mud), top slightly down, 3:1 compression with makeup, a
  short room with 30 ms pre-delay and a quiet tempo delay. The old top-end
  boost is gone.

### Studio-quality effects and export (Dec 2026)

- **New rack devices on every track:** CHORUS (stereo ensemble), STEREO WIDTH (mid/side, with lows kept mono below MONO < and an optional Haas delay) and SIDECHAIN DUCK (the track dips on every kick, or on every beat, then recovers over RELEASE).
- **Reverb:** now has room, plate, hall and chamber types. Highs die faster than lows (DAMP), there are early reflections, and the tail is decorrelated stereo (WIDTH).
- **Delay:** has MONO, PING-PONG and TAPE modes. TAPE adds a darker tone and soft saturation in the repeats. WOBBLE adds pitch modulation.
- **Saturation:** drive, master saturation and the master clip stage run 4× oversampled, so there's less aliasing fizz.
- **Auto-mix:** uses the new devices. Pads get hall reverb and width with mono lows, leads and vocals get plate and ping-pong, bass is kept mono, and four-on-the-floor genres get a sidechain pump.
- **Metering:** the transport shows live short-term LUFS. Auto-master now targets integrated LUFS (BS.1770: club −9, stream −14, warm −11) instead of RMS, and reports true peak.
- **MASTER tab → EXPORT:**
  - *Studio master* renders in 32-bit float with the browser limiter bypassed, then posts to the server. `/master` normalises to the target loudness, runs a 4× oversampled look-ahead true-peak limiter at −1 dBTP, and dithers (TPDF). The WAV downloads and is also saved in `output/_masters/`.
  - *Mix as heard* is the browser render.
  - *Stems* is one WAV per track in a zip. Stems are unmastered and all start at bar 1. In 16- and 24-bit, every stem is turned down by the same amount if any stem would go over −1 dBTP.
  - Rate: 44.1, 48 or 96 kHz. Depth: 16-bit dithered, 24-bit or 32-bit float.
- **Chat actions:** `space`, `width`, `pump` and `export`.
- Verified here: loudness matches the BS.1770 reference (−23 dBFS 1 kHz → −23.0 LUFS at 44.1/48/96 kHz). The server master hits target ±0.2 LU with true peak ≤ −1.0 dBTP. If reaching the target would need more than 8 dB of limiting, it stops short and says so.

### DUET: hum or beatbox into the mic

- Click **+ Duet** (or open the DUET tab).
- Pick what the take becomes:
  - melody → a **Duet** channel (its own synth track)
  - bass line
  - drum pattern (beatbox: kicks, snares, hats)
- Pick 1–8 bars, then press Record. There's a 1-bar count-in. With "sing along" on, the song plays while you record; use headphones. With it off you hear a metronome.
- Pitch is found with YIN, notes snap to the 16th grid and (optionally) the song's key, and the octave is fitted to the part. "Set the song's key from my hum" guesses the key from what you hummed instead.
- *Redo last take* re-reads the same recording with other settings (target, octave, snap, Timing nudge).
- The mic only works at http://127.0.0.1:8800 on the Mac or over https. Browsers block it on plain-http remote addresses, such as the Tailscale IP.
- Tested with synthetic hums and beats. Real voices, especially beatbox snare vs hat, will need the occasional fix in the kit sequencer or roll.

### Instruments (piano and friends)

There are 17 synthesized instruments, built from models rather than samples:

- **Keys:** grand piano, electric piano, drawbar organ (with rotary speaker)
- **Strings and voices:** string ensemble, pizzicato strings, harp, choir ("aah")
- **Winds:** flute, clarinet, brass section
- **Percussion:** vibraphone, marimba, glockenspiel, tubular bells, kalimba, steel pan
- **Bass:** upright bass

How they're made:

- **Piano:** inharmonic partials, each with its own decay, a pair of slightly detuned strings per note, hammer noise, and dampers. The top octave has no dampers.
- **Plucked strings** (harp, pizzicato, upright bass) use Karplus-Strong string models.
- **Mallets and bells** use tuned partial ratios.
- **Held instruments** (organ, strings, winds, choir) are built live, so notes sustain as long as you hold them.

How to use them:

- **+ Instrument…** in the arrangement toolbar adds a track that plays a fitting part over the song's chords: chords for keys, strings and choir, a melody for winds and mallets, a line for the upright bass.
- In any synth track's rack, the INSTRUMENT menu switches it to an instrument or back to the PULSAR-16 synth. Its knobs are TONE, VELOCITY, RELEASE, SPREAD, and for held instruments also ATTACK and VIBRATO.
- The CHORDS and MELODY tabs list the instruments under "Sound". The BASS tab has "upright bass".
- In the chat, "add a piano", "make the chords strings" or "put a flute on the melody" all work (`instrument` action).
- Notes outside an instrument's real range are folded in by octaves.
- Struck-note buffers are rendered ahead of playback and cached, so the first play doesn't stutter.

### LYRICS tab: your melody, lyric library, beat-match, voices, backing vocals

- **My lyrics** saves and reopens lyric sheets (`output/_lyrics/*.txt`). "Remove" moves a sheet to `_lyrics/_deleted`; it isn't destroyed. You can paste in any lyrics you have the right to use.
- **Your melody:** "🎙 Hum the vocal melody" records 4/8/16 bars, with the song playing if you like. It turns the tune into notes (key-snapped, kept in your octave) and adds a quiet "Vocal guide" track. With "sing my hummed melody" ticked, **Sing it** puts the lyrics on your notes, by sending them to ACE as the score.
- **Lead voice** picks a voice for ACE: Diva, Angel, Dream-pop, Soul baritone, R&B falsetto, Dark baritone, Gritty rock, Gospel choir or Operatic soprano. The written melody is moved into that voice's range.
- **Beat-match** (also automatic for new vocals when "beat-match new vocals" is on):
  - finds the beats with a dynamic-programming beat tracker tied to the project BPM, using the vocal's full ACE mix as the reference when available;
  - pins every beat to the exact grid and time-stretches between beats (WSOLA, pitch unchanged), so timing errors can't build up into an offset.
  - Synthetic test: a track drifting 385 ms by the end lands within 12 ms of the grid everywhere when the mix is the reference. Beat-matching a vocal on its own (no mix) can sit a constant fraction of a beat off; nudge the clip if so.
- **Backing vocals:** ACE sings, in any of the voices above, one of:
  - a harmony a third above the lead tune;
  - oohs and aahs on the chord tones;
  - echoes of each line's last words.
  It lands beat-matched on its own track behind the lead (high-passed, wide, chorused, wetter, quieter).
- **Instant voices** (no ACE, from + Instrument): **Diva voice** (scooped "ahh" with big vibrato; it plays sustained chord thirds as a backing pad), **Male ooh** and **Whisper voices**, alongside **Choir**.

### TAP DRUMS (DUET tab)

- Pads respond to mouse, touch, or keys **A S D F G H** (kick, snare, clap, closed hat, open hat, perc). Shift gives a softer hit.
- "Record taps" has a 1-bar count-in. It records over the song or a metronome, quantises to 16ths and corrects for audio output delay. You can replace the drum pattern or add to it.

### VOICE tab (Voice Lab)

- **Exercises:** long notes (steadiness score), range siren, a pitch-trainer scale (call and response, scored per note in cents, with sharp/flat coaching), sing a lyric line, read aloud, and free singing.
- Each take is checked for clipping, low level, room noise and silence, then saved to `output/_voice/<profile>/takes`.
- The dataset view shows total minutes (aim for 10–30) and your measured range. Generated vocal melodies are moved into that range.
- **Train my voice** builds an RVC voice model with **Applio**. The Applio desktop app (1.x, in /Applications) works: open it once and let it finish installing its Python environment (it goes in `~/Library/Application Support/Applio`), then restart the Pulsar server. Pulsar runs Applio's own `core.py` command line with that Python: preprocess → extract → train → index. Models are written to `output/_voice/<profile>/applio-logs` and the final `.pth`/`.index` are copied to `output/_voice/<profile>/model`. A git checkout at `~/Applio` also works. Overrides: `APPLIO_DIR` for the code, `APPLIO_PYTHON` for the interpreter. The VOICE tab shows whether Applio's Python and torch run, and whether the Apple GPU (MPS) is available.
- **Re-sing selected vocal in my voice** runs the model on the selected vocal clip.
- The command-line flags were read from the installed Applio 1.1.1, but a full training run hasn't been done yet. If a step fails, the log shows the exact command and Applio's error.

### HITS tab: hit-song formulas

- **Analyse** a song from the Lab library, uploaded files, or a whole folder on the Mac (e.g. `/Volumes/Data Backup/music`, in the background; up to 200 files). MP3/M4A need `ffmpeg` (`brew install ffmpeg`); WAV/AIFF work as they are.
- **What it finds:**
  - tempo (autocorrelation with a fine grid fit, then a DP beat tracker);
  - key (Krumhansl);
  - the chord loop, as bar-by-bar chords reduced to Roman numerals and matched to well-known progressions: Axis I–V–vi–IV, vi–IV–I–V, '50s, pop-punk, royal road, Canon, ii–V–I, Aeolian i–VI–III–VII, minor descent, Andalusian, dark pop, minor vamps, 12-bar blues;
  - the section structure (novelty and level changes, phrases snapped to 4 bars, repeats clustered; the chorus is the loudest repeated section), when the first chorus arrives, big lifts and loudness;
  - a checklist of common hit conventions.
- **Hit DNA** summarises every analysed song: tempo range, mode and keys, most used progressions and loops, song shapes, median time to the first chorus, length and loudness. **Make a song from the DNA** builds one on those most common choices, using your selected genre's sounds.
- **Formula library** builds directly from a named progression plus a structure template (pop, EDM, hip-hop, rock, club techno, hook-first).
- **Chat:** `formula` action, e.g. "make me an Axis-progression pop song" or "build from my hits' DNA".
- **Limits:** tested on synthetic songs, where tempo, key, loop and structure were found exactly. On real records, expect mistakes with key changes, borrowed or seventh chords, songs without drums, and live tempo drift.

### SOUNDS tab: Apple Loops, Logic's sound library, sample packs

- **Indexed automatically:**
  - `/Library/Audio/Apple Loops`
  - `~/Library/Audio/Apple Loops`
  - `/Library/Application Support/Logic` (Logic's installed sound library)
  - `~/Music/Audio Music Apps/…`
  Add any pack folder with **Add**. If you moved Logic's Sound Library to another drive (Logic → Sound Library → Relocate), add that folder.
- **Metadata read from the files:** Apple Loops AIFF (`basc` beats, root, loop/one-shot; `cate` tags), Apple Loops CAF (`info` tags), ACIDized WAV (`acid` beats, root, tempo) and `smpl` root notes. Anything missing is guessed from the file and folder names: BPM, key, kick/snare/hat/bass/pad/vocal/fx…
- **Using sounds:**
  - **Preview** any sound. CAF/AIFF are converted to WAV once with macOS's `afconvert`.
  - **+ song** adds a loop stretched to the song's tempo (pitch kept), at the cycle start, repeated to fill the cycle. It warns if the loop's key differs from the song's.
  - **→ kit** puts a one-shot on a drum pad; that pad's level, tune and decay knobs still apply.
  - **→ sampler** makes a playable instrument track from a one-shot, played chromatically from its root note.
- **Not supported:** Logic's own instrument formats (EXS/Sampler, Alchemy, Drum Machine Designer patches) can't be loaded as instruments. Their raw samples are indexed and usable.
- **Licence:** Apple Loops and Logic content are licensed for use in your own music. Third-party packs follow their own licences.
- **Logic sound packs still in `.pkg` form** (e.g. `/Volumes/Data Backup/Logic Addons`): paste the folder into **Unpack** in the SOUNDS tab.
  - Each package is opened with macOS's own `pkgutil --expand-full`. That needs no admin rights and installs nothing system-wide; your `.pkg` files are left untouched.
  - Only the audio files are kept, with their folders, in `<that folder>/Pulsar Unpacked/<pack>`. The rest of the expanded installer is discarded.
  - The new folder is then indexed.
  - Space is checked first: you need about 2.2× the packs' size free on that drive.
  - Packs already unpacked are skipped on a re-run.
  - Logic's instrument files inside the packs (.exs and patches) aren't usable here; their samples are.

### Make a song from my loops (SOUNDS tab)

- **Generate from my loops** picks loops from your own indexed library (Apple Loops, unpacked Logic packs, your packs).
  - **Which loops:** a main and a bigger drum groove, plus bass, harmony (keys, pad, strings, guitar), a lead or hook, a vocal and an fx.
  - **How it picks:** loops that match your style words, have a tempo close to the song's (big stretches are avoided) and a key close to it, preferring a single pack so they belong together.
- **Fitting them together:**
  - Each loop is stretched to the song tempo with pitch kept.
  - Loops in a different key are transposed by at most a few semitones.
  - The loops are then laid out over the chosen structure: intro = harmony; verse = drums, bass, harmony; build = adds lead and fx; chorus/drop = everything with the bigger drums; break = harmony and vocal; outro = harmony and drums.
  - Then the auto-mix and master run.
- "Keep my song's tempo and key" fits the loops to the current song. Otherwise the loops' common tempo and key are used.
- **Again** picks different loops. In the chat: "make a dubstep song from my loops".
- **Limits:** transposition is done by resampling plus time-stretching, so a few semitones sound fine and large shifts get grainy (it's capped at ±7). Loops with no tempo in their metadata or name are guessed from their length.
- **Import packs…** (it replaces Unpack) now takes anything in the folder:
  - flat `.pkg` installers and old bundle `.pkg`/`.mpkg` installers (their `Archive.pax.gz` is read with `pax`);
  - `.dmg` disk images (mounted read-only, then detached);
  - `.zip` archives;
  - installers found inside those images and archives;
  - plain folders of audio, which are indexed where they are without copying.
- Packs already imported are skipped, so you can drop more into the folder and press it again.
- **Formats it can't read** are counted and named, not silently ignored: ReCycle `.rx2`/`.rex`, Sound Designer II, StuffIt/RAR/7-Zip archives, and Logic/Kontakt instrument presets.
- **ReCycle REX loops** (`.rx2`, `.rex`, `.rcy`):
  - **Convert REX…** renders them to WAV in `Pulsar Unpacked/REX converted/`, keeping the folder structure. Each slice is placed at its position in the loop at the original tempo.
  - The WAV carries the tempo and beat count, so the library treats it as a loop and the loop-song builder stretches it like any other.
  - **Import packs…** also converts REX loops automatically.
  - **Requirement:** REX is a closed format whose only decoder is Reason Studios' free **REX Shared Library** (the same component Logic Pro needs to import REX files). Install it from Reason Studios' site, then restart Pulsar. The SOUNDS panel shows whether the converter is ready.
  - [VERIFY] The library is called through its published SDK functions (REXCreate / REXGetInfo / REXGetSliceInfo / REXRenderSlice), but this hasn't been run against the real library yet. Any failure names the call that failed.
- **BIN/CUE CD images** (old sample CDs): **Import packs…** reads them through their `.cue` (the `.cue` must sit next to its `.bin`; differences in upper/lower case are tolerated).
  - **Audio tracks** become WAVs. A track holding several separate sounds is cut at the silences into one file per sound (`Track 05 - 001.wav`…), so a whole drum-hit CD becomes individual samples.
  - **Data tracks** are pulled out and opened read-only with macOS's `hdiutil` (ISO 9660 / HFS discs). WAV, AIFF and REX files on them are copied out.
  - **Can't read:** sampler-format discs (Akai, E-mu, Roland) are listed under problems. `.bin` files with no `.cue` are counted as "BIN without a .cue".

### Your own model chain + the Genre lab (HITS tab)

- **Model chain:** Pulsar uses your OllamaRemote stack instead of fixed model names. `backend/modelchain.py` reads the tier models from `~/Projects/OllamaRemote/router.py` every 5 minutes, so when you re-point the router, Pulsar follows. It reads fast, strong (with `STRONG_THINK`), reasoning, creative and long-context with its `LONG_CONTEXT_NUM_CTX`.
  - **Routing:** calls go through OllamaRemote's chat_server (`http://127.0.0.1:8080`, tagged `source_app: "pulsar"`) when it's up, and straight to Ollama otherwise.
  - **Who uses which tier:** the producer chat → strong; lyrics → creative; genre study → strong → reasoning → long-context.
  - **Overrides:** `OLLAMA_REMOTE_DIR`, `PULSAR_ROUTER_URL`, `OLLAMA_URL`, and `PULSAR_TIER_STRONG=<model>` (etc.) to pin a tier. `PRODUCER_MODEL` / `LYRICS_MODEL` still pin those two.
- **Genre lab:**
  1. *Measure* (code): every analysed song now also gets genre features: brightness, low end and sub, dynamics, movement, busyness, swing, four-on-the-floor, backbeat vs halftime, stereo width, chord-change rate and variety, loudness, mode, tempo. A genre's songs are compared with all your other songs: features at least 0.8 standard deviations away are its **measured signature**. Loops in your library tagged with the genre add evidence: tempo, keys, categories, packs.
  2. *Analyst* (strong tier) explains rhythm, harmony, arrangement, sound and mix from those numbers. It may add genre knowledge, marked as such.
  3. *Critic* (reasoning tier) checks every claim against the numbers: measured, plausible or contradicted.
  4. *Synthesis* (long-context tier) writes the genre profile: identity, what makes it unique, nuances, contrasts with neighbours, and **production rules** (BPM range, swing, mode, progressions, drum style, four-on-the-floor or halftime, structure, loudness, brightness, width, busyness, sounds, things to avoid). Re-studying refines the previous version, and the history is kept.
- **Songs get genres** from the HITS "genre of these songs" box or are guessed from titles and folder names. Edit them per song (the genre button in the song list). Songs analysed before this update are re-measured automatically on the next folder analysis.
- **Using what it learned:**
  - **Make a song** in the Genre lab builds a song from the profile's rules.
  - The producer chat reads a learned profile whenever you mention that genre, and has `study_genre` / `genre_song` actions ("learn industrial", "make a darkwave track the way you learned it").
- **Accuracy:** a profile is only as good as its evidence. With a handful of songs the confidence says *thin*, and the measured signature needs songs of other genres to compare against. Analyse 10 or more songs per genre for real results.

### Lab: Hum → Sound (or sing it yourself)

On the Lab page (`/`), record up to 30 s (or load a file) and press **Convert**.

- **Humming** ("hmmmm", "HHHhmmm"):
  - A continuous pitch-and-loudness curve is taken from your voice (5 ms steps). The tone you pick re-performs it: analog lead, supersaw, acid, sub, Reese, theremin, strings, cello, brass, flute, clarinet, choir, diva, male ooh, organ, distorted guitar, FM glass pad.
  - Every slide and vibrato is kept. Loudness follows your voice, including the breathy "HHH" before the "mmm", which becomes the attack.
  - **Expression**: pushing harder makes the tone brighter.
  - Struck and plucked instruments (piano, marimba, bells, harp, kalimba, steel pan, pizzicato, upright…) and **your Lab patches** play it as notes instead.
  - **Settings:** octave is auto (fits the tone's register) or manual. **Snap to** a key plus **tuning** (off → hard) pulls notes in tune; "keep my vibrato & slides" leaves the wobble in.
- **Singing words:** the take is checked for open, bright vowels whose colour keeps changing and for consonant bursts. Humming is closed-mouth, steady and consonant-free. If it sounds like singing, **My voice** is selected automatically: your real voice is kept, cleaned up (rumble and mud out, presence up, de-essed, compressed, a little plate reverb), and tuned note by note toward the key if tuning is on (`/voice-tune`: resample + WSOLA, length kept). You can still pick a tone to turn the singing into one.
- **Output:** **download WAV** (24-bit), or **save to my sounds**. Saved files go to `output/_hummed` and are indexed at once, so in the Studio's SOUNDS tab, search "hummed" and use **→ sampler**, **→ kit** or **+ song**.
- **Limits:** the humming/singing detector is a heuristic tuned on test signals; the reason is in the tooltip on the detection line, and you can always override the tone. Tuning a real voice by more than about a semitone starts to sound processed.
- **Riffs:** hum a riff ("dun-dun-dun DUNNN") and pick a **guitar** (clean, crunch, high-gain metal, fuzz, acoustic; same amp and cab model as the Studio guitar, optionally double-tracked and as power chords) or a **bass guitar** (fingered, picked, overdriven).
  - Short hums close together become palm-muted chugs. Held hums ring out. Louder hums are accents.
  - Notes below the instrument's range (drop C for guitar, E1 for bass) move up an octave.
- **Harmony** (works on every tone, the guitar and bass, and your own voice): 3rd above or below, 5th, 6th, triad, octave up or down, power (5th + octave), or the full stack.
  - Intervals stay in the key: "snap to", or with "any note" the key is worked out from what you hummed.
  - Continuous tones decide the interval per note and keep your vibrato on every voice. Harmony voices are panned left and right and sit under the lead.
  - On your own voice they're pitch-shifted copies of your take (server-side, up to an octave). Big shifts change the voice's character, so 3rds and 5ths sound most natural.
