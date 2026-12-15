# Pulsar Studio: plan

Updated Dec 15, 2026. This picks up the Dec 15 overnight session, which was looking into why songs built from
loops sound muddy and stopped before it wrote its report. Items marked `[VERIFY]` are inferred and haven't been
checked on the running app.

## Findings

**1. Apple Loops metadata is almost never read.** Apple Loops CAF files keep their labels in an Apple `uuid`
chunk (`29819273-b5bf-4aef-b78d-62d1ef90bb2c`). That chunk sits *after* the audio data, and `sounds.py`'s CAF
reader only looks at `desc`, `pakt` and `info`. The labels are a null-separated list: category, subcategory,
genre, descriptors, beat count, time signature, key signature and key type.

| Local Apple Loops CAFs (`/Library/Audio/Apple Loops/Apple`) | Count |
|---|---|
| In the index | 20,876 |
| Carry the label chunk | 20,876 (100%) |
| Label has a beat count (so a tempo can be worked out) | 19,755 |
| Label has a key | 12,545 |
| **Tempo in the index today** | **18** |
| **Key in the index today** | **70** |

Another ~21,000 CAFs (Logic Addons, unpacked) are on Data Backup. The drive wasn't mounted, so they weren't
measured. `[VERIFY]` They're probably the same format.

**2. A loop with no tempo is never stretched.** `/sounds/fit` uses `ratio = i["bpm"] / bpm if i.get("bpm") else
1.0`. A loop with an unknown tempo goes on the grid at its own speed and drifts against the drums. Because of
finding 1, that's nearly every Apple loop. This is the most likely cause of the smeared, muddy sound.

**3. The picker can't keep loops in key.** `compose()` docks a pitched loop 1 point when its key is unknown, and
then it can still win on the random term and the genre words. With almost no Apple keys indexed, bass, harmony
and lead are often in unrelated keys.

**4. Filter type 1 is not the problem.** `engine.js` maps type `[LP, HP, BP]`, so type 1 is a high-pass in Hz.
autoMix's `type: 1, cutoff: 150–250` on chords and lead is correct.

**5. Loop tracks get almost no mix treatment.** Loop songs add `audio` tracks. In `autoMix()` those only get a
volume, a vocal chain for vocals, and a 150 Hz high-pass for anything that isn't bass or drums. Loop tracks never
get the bass mono/duck, the drum compression, the pad width or the low-mid dips that synth tracks get.

**6. The master is bass-heavy and dark.** I measured the only master on disk (`dnb-darktechno-…-20261213`)
against pink noise. The 63 Hz octave is loudest, 250 Hz is −5.6 dB, 500 Hz is −10 dB, and 8–16 kHz is −12 to
−13.5 dB. "Muddy" here means too much 60–130 Hz and too little top end, not an excess of low-mids.

**7. About 40% of the index is duplicates.** 82,055 of 208,072 indexed items share a file name and size with
another item. `roots.json` lists both pack folders and the `Pulsar Unpacked` folders nested inside them, and the
Ultimate Rave library was extracted a second time into its own `Pulsar Unpacked`. The picker sees the same loop
twice, and the "same pack" bonus splits across copies.

**8. All six Data Backup roots are in the index.** That's the five sample packs plus Logic Addons:

| Pack | Indexed items | Loops |
|---|---|---|
| Ultimate Rave Sample Library | 116,597 | 32,759 |
| Logic Addons | 43,919 | 30,786 |
| Vengeance Complete | 25,318 | 6,858 |
| Acid Lines and Pads, Acoustic Drums, Reggae, Xtreme Analog | 692 | 222 |
| Prime Loops Dubstep Producer | 432 | 145 |
| Riemann Techno Starter | 175 | 115 |

Together that's 187,133 of the 208,072 items. When Data Backup isn't mounted (as now), 90% of the library is
offline, and `compose()` doesn't check whether a file exists. `[VERIFY]` What a loop song does with an offline
pick (silent track or error). `[VERIFY]` Compare on-disk file counts with these numbers when the drive is
mounted. That check was started overnight and never finished.

## Sound fixes, in priority order

1. **Read Apple Loops labels** (`backend/sounds.py`, CAF branch of `_read_chunks`/`describe`). Walk every chunk,
   including those after `data`. Parse the `uuid` label chunk. Set `bpm = beat_count × 60 / duration`, set
   `key` from key signature plus key type (`both` counts as either mode), and put category, subcategory, genre and
   descriptors into `cat` and `search`. Then rescan.
   *Done when:* the coverage check shows tempo for ~19.7k and key for ~12.5k of the local Apple CAFs.
   **Done Dec 15:** 19,731 now have a tempo and 12,567 a key. The scan also re-reads CAFs indexed by the older
   reader (index entries now carry `v: 2`), and it keeps entries from a drive that isn't mounted instead of
   dropping them. The old index is saved as `output/_sounds/index.v1-backup.json`.
2. **Never place a loop at an unknown tempo** (`/sounds/fit`, `compose`). When there's no tempo, estimate it from
   the duration at the nearest whole bar count (1, 2, 4 or 8 bars, 70–180 BPM). If that's ambiguous, leave the
   loop out of drums, bass, harmony and lead.
3. **Skip offline files** (`compose`, SOUNDS tab). Filter out items whose root isn't mounted, and show
   "Data Backup not mounted: N loops offline" in the SOUNDS tab.
4. **Keep pitched loops in key, and in a set** (`compose`). Pitched roles need a known key within ±2 semitones,
   or Apple's `both` key type. Give a large bonus to loops from the same Apple Jam Pack or collection folder:
   1,349 Apple sets have 6 or more loops, covering 28,806 loops written to play together.
5. **Mix loop tracks by role** (`frontend/studio.js` `autoMix`, `audio` branch):
   - Bass loop: mono below 150 Hz, ducked by the kick, and the only track with sub.
   - Drum loop: compression as on drum tracks, high-pass at ~30 Hz.
   - Harmony and lead loops: high-pass at 180–250 Hz, −2 dB around 300 Hz, width as on chords.
   - Two loops of the same role: the second goes −3 dB, panned.
6. **Dedupe the index** (`roots.json`, `scan`). Drop roots nested inside other roots. Dedupe by name plus size,
   preferring the copy that isn't in `Pulsar Unpacked`.
7. **Measure before and after.** Render one loop song at a fixed seed before step 1 and after step 5. Compare the
   octave balance with the same pink-referenced script used on the Dec 13 master. Target: 63 Hz no more than
   ~3 dB above 250 Hz, and 8 kHz within ~6 dB of pink.

## Docs

- **SETUP.md install path: done.** It was fixed in the Dec 14/15 session (file saved Dec 14 21:38). Install now
  says `cd ~/Documents` and explains that the launcher and scripts expect `~/Documents/pulsar-lab`. No other file
  mentions `~/Downloads/pulsar-lab`.
- After the sound fixes, add an "Apple Loops labels" note and the "drive not mounted" behaviour to SETUP.md's
  SOUNDS section.

## Rest of the backlog (Chad picks the order)

- Applio voice-training run for profile `chad`.
- REX conversion against the real REX Shared Library (SETUP.md `[VERIFY]`: not yet run against the real library).
- Tune Stage 2 patch mapping on real stems.
- HITS and Genre lab accuracy on real records.
- DUET beatbox accuracy.
- Undo.
- Recording audio onto tracks.
- Time-stretch on tempo change.
- Run Demucs as a background job with progress.
- Turn `score.abc` into a PULSAR-16 sequence.
- First-real-run `[VERIFY]` items in SETUP.md: Demucs `htdemucs_ft` end to end, MPS coverage, firewall prompt.

## Open decisions

- Launcher: Terminal or launchd. launchd can't read `~/Documents` because of macOS privacy protection.
- ACE Music licence before selling anything.
- Browser speech recognition and privacy.
- HTTPS for the mic over Tailscale.
- No auth: keep the server off Tailscale Funnel and port forwarding.
- Model Watch notes still say `~/Documents/OllamaRemote`. It's probably a cloud routine, so edit it from the app.
