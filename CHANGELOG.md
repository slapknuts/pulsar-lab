# Changelog

Versions go up by 0.01 with each release: 0.55-beta, 0.56-beta, 0.57-beta, …

## Unreleased

Not pushed yet; gets a version number when it's pushed.

- **Loop tracks get a real mix by role.**
  - Drums: rumble filter, a low-mid cut, a brighter top and glue compression.
  - Bass: rumble filter, mud cut, compression and mono, with its low end trimmed because a recorded bass loop
    already carries weight.
  - Keys and leads: high-pass, a dip at 500–600 Hz, a lift on top, width with mono lows, and hall or plate reverb.
  - Vocals: the vocal chain. FX: high-pass, width and hall.
  - On house, techno and other four-on-the-floor styles, bass and keys duck on every beat (there's no kick track to
    follow).
- **Auto-master sets tonal balance, not just loudness.** It measures octave bands and moves the master's low shelf
  (100 Hz) and high shelf (6 kHz) toward a target, in two passes, before matching loudness. Limits: lows −8 to +3 dB,
  top −3 to +6 dB. The result line says what it did.
- **Duplicate sounds are hidden.** 82,055 of the 208,072 indexed sounds are extra copies of a file stored elsewhere
  (same name and size): mostly the Ultimate Rave library unpacked a second time, and Logic Addons that repeat installed
  Apple Loops. Search and loop songs now show each file once: a copy on a mounted drive first, then one outside a
  "Pulsar Unpacked" folder, then the shortest path. Nothing is deleted, and the SOUNDS tab says how many copies are
  hidden. Loop-song checks are unchanged (20 songs: all six parts found, no tempo, key or offline violations, 4.2 of 6
  parts from one song set), and building a song takes about half as long.
- **Faster searches:** checking for unplugged drives no longer counts the whole index each time (a search went from
  about 430 ms to 1 ms).
- **Fixed: auto-master measured the wrong part of loop songs.** A new song's 2-bar default cycle covers the intro
  (keys only), so loudness was set from a quiet part and the drops came out louder than the target. Auto-master now
  uses the cycle only when it's 8 bars or longer, and otherwise the first drop or chorus.

Measured on five fixed loop songs (the drop, 32 beats). Target: 63 Hz at most 3 dB over 250 Hz, and 8 kHz within
6 dB of pink.

| Song | 63 Hz vs 250 Hz, before → after | 8 kHz vs pink, before → after |
|---|---|---|
| house | +0.2 → +1.2 | −9.6 → −3.6 |
| funk | −0.8 → +1.1 | −11.1 → −3.5 |
| hip-hop | −3.6 → −0.7 | −13.1 → −7.2 |
| techno | +4.4 → +3.1 | −14.8 → −10.4 |
| pop | +10.7 → +14.3 | −12.6 → −7.7 |

House and funk now pass both checks. Every song is brighter; the darkest (techno) hits the +6 dB top limit. Pop's sub
bass loop is 16 dB louder at 63 Hz than at 250 Hz and nothing else fills 250 Hz, so the master EQ can't balance it.
One-click synth songs also land on target (+1.8 and −3.2), with the master cutting the lows 6.4 dB and lifting the
top 5.2 dB.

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
