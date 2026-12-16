# Changelog

Versions go up by 0.01 with each release: 0.55-beta, 0.56-beta, 0.57-beta, …

## 0.60-beta — Dec 16, 2026

Loop songs that sound mixed: a mix for each loop part, tonal balance in auto-master, fuller drum picks, and
duplicates hidden. Also in this push: the live performance and DAW roadmap in PLAN.md and FEATURES.md.

**Mix and master**
- **Loop tracks get a mix by role.**
  - Drums: rumble filter, a low-mid cut, glue compression, and a top lift that's larger when the drum loop is dark.
  - Bass: rumble filter, mud cut, compression and mono. Each bass loop is measured when the song is built, and a
    sub-heavy loop gets a deeper low cut (up to −12 dB) and a higher rumble filter.
  - Keys and leads: high-pass, a dip at 500–600 Hz, a top lift that follows how dark the loop is, width with mono
    lows, and hall or plate reverb.
  - Vocals: the vocal chain. FX: high-pass, width and hall.
  - On house, techno and other four-on-the-floor styles, bass and keys duck on every beat (loop songs have no kick
    track to follow).
- **Auto-master sets tonal balance, not just loudness.** It measures octave bands and moves the master's low shelf
  (100 Hz) and high shelf (6 kHz) toward a target in two passes, then matches loudness. Limits: lows −8 to +3 dB, top
  −3 to +6 dB. The result line says what it did. This applies to every song, not only loop songs.
- **Fixed: auto-master measured the wrong part of loop songs.** A new song's 2-bar default cycle covers the intro
  (keys only), so loudness was set from a quiet part and the drops came out louder than the target. Auto-master now
  uses the cycle only when it's 8 bars or longer, and otherwise the first drop or chorus.

**Loop picking**
- **The drum part is a full beat.** Loops named Beat, Groove, Drums or Break are preferred, and single-drum stems
  (kick, hats, topper, snare, shaker…) are avoided, since the drum part plays on its own. Before, a song could get a
  kick with no hats, or hats with no kick. The two drum loops (verse and chorus) are now always different loops.
- **Effects aren't used as keys or lead.** Names with FX, riser, impact, sweep and similar words stay out of those
  parts.
- **24 Apple Loops with no length now have one.** Uncompressed (PCM) CAF files have no packet table, so their length
  is now read from the data size; all 24 match macOS's `afinfo`. CAF files are re-read on the next scan.

**Library**
- **Duplicate sounds are hidden.** 82,055 of the 208,072 indexed sounds are extra copies of a file stored elsewhere
  (same name and size), mostly the Ultimate Rave library unpacked a second time and Logic Addons that repeat installed
  Apple Loops. Search and loop songs show each file once: a copy on a mounted drive first, then one outside a "Pulsar
  Unpacked" folder, then the shortest path. Nothing is deleted. The SOUNDS tab says how many copies are hidden.
- **Folders inside another listed folder** are shown under it in SOUNDS ("scanned as part of the folder above").
- **Faster:** checking for unplugged drives no longer counts the whole index (a search went from about 430 ms to
  1 ms), and a loop song is picked in about half the time.

**Checks**
- Picker, 20 loop songs across 10 styles: all six parts every time; no tempo, key, offline or duplicate violations; no
  effects as keys or lead; all 40 drum picks are full beats; 4.0 of 6 parts from one Apple song set on average.
- Tonal balance on five fixed-seed loop songs (the drop, 32 beats). Target: 63 Hz at most 3 dB over 250 Hz, and
  8 kHz within 6 dB of pink. The loops picked differ between the two columns, because the picker changed.

| Song | 0.59: 63 vs 250 Hz / 8 kHz vs pink | 0.60: 63 vs 250 Hz / 8 kHz vs pink | 0.60 passes |
|---|---|---|---|
| house | +0.2 / −9.6 | +1.7 / −3.5 | yes |
| hip-hop | −3.6 / −13.1 | +2.9 / −3.3 | yes |
| funk | −0.8 / −11.1 | +1.2 / −3.4 | yes |
| techno | +4.4 / −14.8 | +2.1 / −6.6 | top 0.6 dB short |
| pop | +10.7 / −12.6 | +5.6 / −4.4 | low end 2.6 dB over |

  Pop's bass loop and its beat's kick carry a lot of sub, and both EQ cuts are at their limits; techno's top shelf is
  at +6 dB. One-click synth songs also land on target, with the master cutting their lows about 6 dB and lifting the
  top about 5 dB.
- Nothing here was checked by ear.

Restart the server after updating (double-click the Desktop app), then reload the Studio. The index was rescanned
once with the new CAF reader.

## 0.59-beta — Dec 15, 2026

- **Fixed: a broken-image box at the left of the ruler in Brave.** The ruler (bar numbers, sections, cycle region)
  was one canvas as wide as the whole song: about 39,000 pixels on a Retina screen for a 300-bar arrangement. It
  is now only as wide as the visible area, stays put, and redraws as you scroll. This is the same kind of fix 0.55
  made for the track rows, which confirms the cause there too: Brave on macOS failed to show very wide canvases.
- Clicking and dragging on the ruler take the scroll position into account, so the playhead and cycle land where
  you click.
- Planned release numbers moved up by one (loop mix is now 0.60).

Reload the Studio page; no server restart is needed.

## 0.58-beta — Dec 15, 2026

Documentation only; no code changes.

- **FEATURES.md:** everything Pulsar does today, by area (getting started, Lab, Studio, loops and samples, vocals,
  Voice Lab, mixing and export, AI help), with untested features marked. It also lists the planned releases,
  unscheduled feature requests, open decisions and known issues.
- **PLAN.md:** each planned release moves up one number (loop mix is now 0.59, plugins 0.63–0.64).

## 0.57-beta — Dec 15, 2026

Loop songs that fit together.

- **Every placed loop is stretched to the song's tempo.** Half- and double-time tempos are folded into 70–180 BPM.
  A loop with no tempo gets one from its length when exactly one bar count (1, 2, 4 or 8 bars) fits; otherwise it's
  left out of the drum, bass, harmony, lead and vocal parts. Stretches larger than ±25% are no longer used.
- **One key.** Bass, harmony, lead and vocal loops need a known key within ±2 semitones of the song's key. Apple's
  "both" key type counts as either mode.
- **Loops written together.** Pulsar prefers loops from the same Apple song set (same folder, same first two words,
  e.g. the "Glitter Nights" beat, bass, pad and synths). The first pick favours sets that can supply the most parts.
  In a 20-song test, an average of 4.2 of 6 parts came from one set, up from 2.4.
- **Unplugged drives are skipped.** Loop songs never pick a file on a drive that isn't mounted. The SOUNDS tab and
  the loop-song result say how many sounds are offline.
- **Stretched loops are cached under a new name**, so files made under the old rules aren't reused.

Checked with 20 loop songs across 10 styles against a 208k-sound index: no loop without a usable tempo, no offline
pick, and no pitched part more than 2 semitones from the key. All six parts were found every time.

Restart the server after updating.

## 0.56-beta — Dec 15, 2026

- **Exports keep the human feel.** Bounces, stems and masters used to switch HUMAN off, so every exported drum
  hit sat exactly on the grid. They now use the same HUMAN setting as playback.
- **Wider HUMAN range.** HUMAN now spreads drum hits up to ±20 ms (about ±6 ms at the default 0.3), up from
  ±1.8 ms at most at the default. Most hits stay near the grid. The kick stays tightest (40% of the spread),
  snare and clap get 75%, and hats and percussion get all of it.

## 0.55-beta — Dec 15, 2026

First versioned release.

- **Apple Loops labels are read.** The indexer now reads the tempo, key and category labels that Apple Loops keep
  after the audio data. Local Apple Loops with a tempo went from 18 to 19,731, and with a key from 70 to 12,190.
- **Loop categories fixed.** Synth basses and synth pads keep their bass and pad roles. Apple's "Mixed" loops (full
  little mixes) are never used as one part. Loops marked as fitting no key or any key get no key. Genre and
  descriptor words no longer decide a loop's category.
- **Scans keep offline drives.** Rescanning while a sample drive is unplugged no longer drops its loops from the
  index.
- **Arrange grid drawn with CSS.** Beat and bar lines are now a CSS background, not one canvas per track. This was
  meant to fix broken-image boxes on every track row in Brave on macOS. The cause is **not confirmed**: the commit
  message for this change blames the canvas size limit, but real Brave draws canvases that wide without trouble.

Restart the server after updating so it loads the new index code.
