# Export Demo — Repo Notes

SDK rules: `plugins/opendaw/skills/opendaw/references/export.md` — the one render path, exact ranges with `step`,
`start` / `render` / `renderSection` and their silence rules, `MixdownSection`, changing only the render's copy
(mutate the copy, or mutate-copy-restore), the master Maximizer, `ExportConfiguration` (mixdown, stems, metronome,
`range`), accuracy and the ~5 ms section fade-in, `WavFile`, bit-identical comparisons and UUID summing order,
presets and transfers. Engine boot and the offline worker: `references/setup.md`, `references/engine.md`.

## How this repo renders
- `src/lib/rangeExport.ts` renders everything through `OfflineEngineRenderer`
  (`create → setPosition → play → waitForLoading → step(numSamples)`), with the metronome in the export
  configuration (openDAW#316, filed by this repo). The demos step exact ranges; none passes `range` to `start`
  (upstream records the range-is-a-minimum behaviour in `plans/issues/434-mixdown-sections.md` and answers it
  with `renderSection`).
- `src/lib/audioExport.ts` renders through `OfflineEngineRenderer.start` from a `project.copy()`.
- `src/lib/offlineScan.ts` `renderOfflineSlice` takes `mutateCopy?: (copy) => void`, run on the copy before the
  renderer is created (the way to drop the master Maximizer for a level-true render).
- Deadlines: `src/lib/deadline.ts` `withDeadline` wraps `play` / `waitForLoading` / `step`.
- `render`'s silence rule (a direct `render` without `minDurationSeconds` ends at the first 10 s gap) is
  openDAW#534, `debug/2026-11-06-export-regression/note.md` Finding 2. The second-`play`-on-one-renderer delay
  concerns only a page driving a renderer directly: no SDK export path replays on one renderer (inferred, not
  checked across every caller).
- `step` carrying its quantum remainder is guarded by `render-section-latency-debug-demo.html` (openDAW#530,
  `debug/2026-11-05-render-section-latency-gap/note.md`).
- audio-verify was re-run and recalibrated on the WASM worker: `.claude/skills/audio-verify/SKILL.md` (2026-07-16
  entry) for the medians. At the metronome-in-config switch the new-API metronome mixdown was metric-identical to the
  old preferences-path render; the metronome stem is a pure click track (project-BPM lock, stability 0.989).
- Stems: openDAW's own export dialog omits `useInstrumentOutput`. The live `worklets.createEngine({ project,
  exportConfiguration })` path also takes a stem configuration but never reads `range`.

## Audio unit UUIDs and bit-exact renders
Measured offline, five units, both page rates (`debug/2026-11-06-mixdown-uuid-order/note.md`): a copy's mixdown is
bit-identical, a rebuild differs in about 40 % of samples (at most 1.19e-7 without the master Maximizer, 2.1e-6
through it), one soloed unit and stems stay bit-identical. The ascending-counter replacement of `UUID.generate`
(installed BEFORE `initializeOpenDAW`; code in `documentation/10-export.md`, "Bit-Exact Renders and Audio Unit
UUIDs") held its hashes with 0, 3 and 17 extra `generate()` calls per unit; descending gives a different, equally
stable hash, the positive control that order is the cause. Not measured: other machines and browsers, buses and aux
sends in the mix. To prove a render-path migration did not change audio, compare WAV SHA-256 of the same scenario.

## Export Regression Harness (Standing Sweep)
`export-regression-audit-debug-demo.html` (`?rate=48000|44100`, `&fill=1`, `&rows=<id,id>` or `&group=<group>`,
`&uuid=descending` for the positive control) renders 308 rows through every SDK export path (`step`, `start`,
`renderSection`, stems, bounce, positions, latent and effect chains, markers played twice, loop wraps on and beside a block's end,
regions starting inside a block, a gap inside an export range and a range that ends inside sound) from sources generated in memory, with ascending UUIDs so
a mixdown's bits are reproducible. Each render is hashed against an accepted register (`register/<rate>.json` beside the
note); a row is `identical`, `changed` or `failing` (an invariant broke), and a `failing` row whose signature matches a label in
`exportRegressionFindings.ts` reads `known-finding`, which is not a pass. The page uploads a WAV only for a row that is not
`identical`. Read a run with `node scripts/audit/export-regression/table.ts <token> [--library <clone>] [--diff <rowId>]`; `--accept`
writes the register and copies the WAVs into the library clone only after a person's read, never on a failing, errored or
descending run. The WAV library is the private LFS repo `naomiaro/opendaw-export-wavs`, cloned at `~/Code/opendaw-export-wavs`
(or `$EXPORT_WAV_LIBRARY`); `&fill=1` uploads every row's WAV; every download counts against its bandwidth. Hash the audio, never the project bytes.
A metronome click, and a region or note starting on a whole frame inside a 128-frame block, plays on that frame (openDAW#536,
filed by this harness, fixed). The in-block rows (`group=in-block`) and the metronome stems hold that to the frame with no label:
a frame early reads `failing`. The rows pick their starts with the old arithmetic (`src/lib/audit/exportRegressionInBlock.ts`),
one start it put early and one on time. The run, its findings and the reading recipe: `debug/2026-11-06-export-regression/note.md`.

## Repo helpers used with presets
- `PresetDecoder.insertEffectChain` takes the chain's field: `audioEffectsFieldOf(project, unitBox)` in
  `src/lib/adapterUtils.ts`.

## Freeze vs Bounce
`freeze-bounce-demo.html` (`?rate=44100`; no `?rate` takes the device rate): `src/demos/export/freeze-bounce-demo.tsx` with
`CommandStrip.tsx`, `SoundCheckTable.tsx`, `ChangesTable.tsx` and `FreezeBounceLanes.tsx`; helpers in
`src/lib/freezeBounce/` (`project.ts` builds the two-synth project, `labels.ts` the unit labels and the bounce Tape
label, `lanes.ts` / `readers.ts` read the lanes and the freeze flag through the adapter layer, `soundCheck.ts` /
`stereoTap.ts` the live tap and its comparison, `pattern.ts` the notes). SDK rules and measured figures:
`references/export.md`, Freeze vs Bounce. The demo's own measurements (sound check, CPU, each change, save and
reopen): `debug/2026-12-15-freeze-vs-bounce/note.md`.
- The pad sounds through `filterOrder` 2 at `resonance` 0.707 and each unit's fader at −14 dB (`UNIT_VOLUME_DB`): the
  mix peaks near −4 dBFS. The sound check reads a comparison "too quiet to judge" when its reference pass peaks under
  −30 dBFS (`QUIET_REFERENCE_DB`, `guardLevel` in `soundCheck.ts`): two quiet passes agree whatever they hold, which
  is how the near-silent first version passed every check (the note, "Near-silent before the level fix").
- The Bounce options default to the SDK's pre-fader tap, which leaves the −14 dB fader out of the file while the new
  Tape sits at 0 dB: the default sound check reads the bounce row `differs` (+6.0 dB). With `post-fader` the region reads as live.
- The page starts the new engine before it releases the old one: a fresh engine reads one or more
  absurd `cpuLoad` figures (a block measured in seconds) otherwise (`debug/2026-12-15-dsp-load-clock-restart/note.md`).
- Standing check `freeze-bounce-audit-debug-demo.html` (unlisted; `?rate=44100`): 13 rows, a level row (the project
  rendered offline must peak between −20 and −1 dBFS) and twelve claims of
  `AudioBounce.ts` / `AudioUnitFreeze.ts` read on the box graph or on offline renders, judges in
  `src/lib/audit/freezeBounce.ts` (`freezeBounce.test.ts`). It does not measure Freeze's sound (a frozen unit's audio
  exists only in the live engine; the demo's live tap does), the sidechain refusal, partial pre-rolls, `loop: true`,
  other taps, audio-region sources or the "Bounce failed." path.

## Reference Files
- Freeze vs Bounce demo: `src/demos/export/freeze-bounce-demo.tsx`, audit `src/demos/export/freeze-bounce-audit-debug-demo.tsx`
- Export demo: `src/demos/export/export-demo.tsx`
- Range export utility: `src/lib/rangeExport.ts`
- Audio export: `src/lib/audioExport.ts`, hook `src/hooks/useAudioExport.ts`
- Offline slice render: `src/lib/offlineScan.ts`
