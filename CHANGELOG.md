# Changelog

Versions go up by 0.01 with each release: 0.55-beta, 0.56-beta, 0.57-beta, …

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
