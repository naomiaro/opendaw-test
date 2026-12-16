# Freeze vs Bounce: do `AudioBounce` and `audioUnitFreeze` do what their source says?

**Status:** measured on SDK 0.1.4 (`@opendaw/studio-sdk`), 13 of 13 rows `as-source` at both page rates. No
defect found, nothing filed, no draft. Every figure below was re-measured after the level fix (section "Near-silent
before the level fix").

## Repro page

[`freeze-bounce-audit-debug-demo.html`](../../freeze-bounce-audit-debug-demo.html) (`?rate=44100` for the second page
rate), source `src/demos/export/freeze-bounce-audit-debug-demo.tsx`, judges `src/lib/audit/freezeBounce.ts` (Node
tests beside it). Open it, wait for "Ready", click Run (a real click). About 14 seconds, offline, silent, no hardware.
`#audit-state[data-audit-state]` ends in `done`; each row sets `data-row-<id>` to `as-source`, `differs` or `error`; the
summary goes to the dev server's `/__verify` sink as `freeze-bounce-audit-<runToken>.json`.

The project is the Freeze vs Bounce demo's (`buildFreezeBounceProject`, `src/lib/freezeBounce/project.ts`): Synth A
and Synth B, identical Vaporisateur pads into a Reverb (`filterOrder` 2, `resonance` 0.707), one four-bar region each
from bar 1, 112 bpm, both oscillators at −23 dB and each fader at 0 dB, loop area off, the master Maximizer removed. The lanes row adds a Synth C. The bounce runs `AudioBounce.bounce` on the live project with
`{...AudioBounce.DefaultOptions, tail: true}` (tap pre-fader) and imports through the page's `SampleService`; the files
are swept at the next page load (root CLAUDE.md, Stored Samples).

SDK source read in the openDAW checkout pinned to the installed 0.1.4 release: `packages/studio/core/src/AudioBounce.ts`,
`AudioUnitFreeze.ts`, `AudioBounce.test.ts`.

## What it checks

The first row checks the project's own level; each other row is one claim of the source, read on the box graph or on
offline renders:

| Row | Claim (source) | How it is read |
|---|---|---|
| `level` | none: the footing every other row stands on. Each other row compares one render with another, so a near-silent project passes them all | the project rendered offline from 0 over the region and two bars of tail (`renderOfflineSlice`, 12.857 s); its peak over both channels must lie between −20 and −1 dBFS (`LEVEL_MIN_DB`, `LEVEL_MAX_DB`) |
| `range-preroll` | `renderRange` starts at `start − preRoll` and skips the pre-roll frames (`AudioBounce.ts:381`, `:409`) | Synth A, a one-bar range from half a bar after the region ends (17280–21120 PPQN, inside the reverb tail), pre-roll back to 0; its first 4096 frames against the same frames of a range from 0 |
| `range-no-preroll-control` | the positive control: without a pre-roll the effect starts cold | the same range with `preRoll: 0`; its head must differ |
| `range-two-units` | a range sums the units' stems (`sumStems`); `prepareRangeCopy` disables the bounced units' tracks outside the range (`:364`) | range over A and B against A's stem + B's stem; range over A and B with only A's track against A's stem |
| `bounce-edit` | `applyEdit` (`:297`): a Tape unit (its input a `TapeDeviceBox`) placed at the source's index + 1 (`:308`), one region at the job's start, the source regions muted (`:333`) | box-graph snapshot before and after: units (uuid, label, index, the input adapter's box name), regions (uuid, unit, position, mute); every other region and the other units' order untouched |
| `bounce-undo-redo` | the edit is one `editing.modify`, so one undo step | undo against the snapshot before; redo against the snapshot after |
| `bounced-plays-as-rendered` | the bounce's region is not stretched and starts at the job's start | the project rendered offline from 0 with every unit but the bounce's Tape muted (on the copy) against the bounced file's own `AudioData` (`region.file.audioData`), frame for frame from the region's position; then the same region moved to bar 2 (3840 PPQN: frame 102857.14 at 48 kHz, 94500 at 44.1 kHz) and rendered again, compared from the rounded frame, the move undone |
| `bounce-lanes` | `assignLanes` (`:153`): greedy, each span on the first lane free at its start; `merge` makes one job | Synth C, two one-bar regions back to back (a chord each), the first one's bounced tail overlapping the second; `error` unless `assignLanes` puts a span on lane 1 (no overlap, one lane only); unmerged, each bounced region's lane against `assignLanes` over the placed spans; merged, the `bounce-edit` judge; each undone |
| `freeze-flag` | `freeze` sets the entry and notifies the unit (`AudioUnitFreeze.ts:152` onward) | `isFrozen(A)`; `subscribe` named A; B and the Tape not frozen |
| `freeze-bpm-unfreezes` | a bpm change unfreezes all (`:25`) | A frozen, bpm 112 → 128, `isFrozenUuid(A)` and the notice; undone |
| `freeze-tempo-automation-unfreezes` | a tempo automation change unfreezes all (`:26`) | A frozen, one tempo event created; undone |
| `freeze-delete-drops` | the deletion subscription drops the entry (`:152`) | A frozen, `api.deleteAudioUnit(A)`; undone after |
| `freeze-refuses-sink` | a unit holding a Sink is refused through `RuntimeNotifier.info` (`:90`) | a Sink inserted on B, `freeze(B)`; the page's notifier bar "Cannot Freeze" read and its button clicked; undone |

## Measured

Chrome 159 (Playwright-launched), macOS, MacBook Pro speakers as the default output at 48 kHz (offline-only page, so
the device rate is not part of its footing; the page rates are). One run per page rate on the final code
(2026-12-15, after the level fix).

| Row | 48 000 Hz (run 1797381503609) | 44 100 Hz (run 1797381521427) |
|---|---|---|
| `level` | as-source: peak −4.2 dBFS over 2 channels, 0–12.857 s | as-source: peak −4.3 dBFS |
| `range-preroll` | as-source: 4096 frames at frame 462857, max diff 0, head peak −27.9 dBFS | as-source: 4096 frames at frame 425250, max diff 0, head peak −27.6 dBFS |
| `range-no-preroll-control` | as-source: the cold head is silent (−∞) where the warm one peaks at −27.9 dBFS; first difference at frame 0 | as-source: cold −∞ against warm −27.6 dBFS; first difference at frame 0 |
| `range-two-units` | as-source: A+B range = A stem + B stem, 617143 frames, max diff 0 (peak 0.6167); only A's track in range = A's stem, max diff 0 (peak 0.3083) | as-source: 567000 frames, max diff 0 both (peaks 0.6062 / 0.3031) |
| `bounce-edit` | as-source: a `TapeDeviceBox` unit 'Synth B Bounce' at index 2 (Synth B at 1), one region at 0, one source region muted | as-source, the same |
| `bounce-undo-redo` | as-source: undo gives back 3 units and 2 regions; redo 4 units and 3 regions, same uuids | as-source, the same |
| `bounced-plays-as-rendered` | as-source: the file is 505280 frames (10.527 s: 8.571 s of region plus the audible tail), max diff 0 from frame 0, peak 0.3083; moved to bar 2 (frame 102857.143), max diff 0 from frame 102857; the move's undo exact | as-source: 467063 frames (10.591 s), max diff 0, peak 0.3031; moved to bar 2 (frame 94500), max diff 0 from frame 94500 |
| `bounce-lanes` | as-source: spans 0–4181 and 3840–8021 PPQN on lanes 0, 1; merged, one region (a `TapeDeviceBox` unit) at 0 on one lane, both sources muted; each undo exact | as-source: spans 0–4402 and 3840–8242 PPQN on lanes 0, 1; merged as at 48 kHz |
| `freeze-flag` | as-source: frozen, notified, others not frozen; the freeze render took 658 ms | as-source; 615 ms |
| `freeze-bpm-unfreezes` | as-source: unfrozen, one notice naming A | as-source |
| `freeze-tempo-automation-unfreezes` | as-source: unfrozen, one notice naming A | as-source |
| `freeze-delete-drops` | as-source: dropped, notified; the undo restores A, unfrozen | as-source, the same |
| `freeze-refuses-sink` | as-source: `hasSink` true, not frozen, `subscribe` not told; bar "Cannot Freeze. This audio unit contains a Sink. A frozen unit plays a rendered file, so its Sink could no longer feed its bus.", button "OK", dismissed | as-source, the same |

No console warnings or errors in either run.

## Reading the figures

- Every comparison that should be exact is exact (max diff 0): a range's pre-roll cut lands on the frame, the range's
  stem sum is the SDK's own float sum, and the bounce's Tape plays its file back bit for bit through a Tape at 0 dB,
  centre, through the master without the Maximizer, at two positions: bar 1 (frame 0) and bar 2, which at 48 kHz falls
  between two frames (102857.143) and plays from the rounded frame, 102857; at 44.1 kHz bar 2 is a whole frame (94500).
  Positions other than these two, and a tempo map that is not constant, are not measured.
- The bounced file is longer than the region by the audible tail (`tail: true`, cut where it falls under −72 dB,
  `SilenceThreshold`: 1.96 s of tail at 48 kHz, 2.02 s at 44.1 kHz), and the unmerged lanes row
  shows what that does: a one-bar job's span ends 341 PPQN (48 kHz)
  into the next bar, so the second job goes to lane 1. At 44.1 kHz the same span ends 562 PPQN in, 221 PPQN (about
  0.12 s) later. Not looked into: Synth C is a default Vaporisateur, not the demo's pad (so its spans are the same
  before and after the level fix), and both rates put the second job on lane 1 as `assignLanes` says.
- After a frozen unit is deleted and the deletion undone, the unit comes back unfrozen. That is the source's design
  (the entry is dropped on deletion, nothing re-adds it on undo), recorded here, not judged.

## Not measured

- Freeze's SOUND: a frozen unit's audio exists only in the live engine (`engine.setFrozenAudio`); an offline render of
  a copy plays the live chain. The demo page measures it with its live tap.
- The sidechain refusal: `AudioUnitFreeze.ts:83` refuses it ("Cannot Freeze", sidechain source); not exercised.
- A partial pre-roll (one that starts after 0, inside the content). Such a render starts with the ~5 ms jump fade and
  misses whatever rang before it (export.md, Accuracy and edges), so it cannot be compared for equality; the page
  only checks the full pre-roll and its cold control.
- The bounced region at positions other than bar 1 and bar 2, and under a tempo change (the placement row reads two
  positions at one constant bpm).
- `loop: true` bounces, taps other than pre-fader, audio-region sources, abort and the "Bounce failed." path.
- Firefox and Safari; other machines.

## The judges

`judgeLevel`, `judgeBounceEdit`, `judgeRestored`, `judgeSameFrames`, `judgeWarmStart`, `judgeLanes` in
`src/lib/audit/freezeBounce.ts`, each pinned in Node (`freezeBounce.test.ts`, 28 tests: a peak on each side of −20 and −1 dBFS, a new unit that is not a Tape, a misplaced unit, an unmuted
source, a region off the job start, a touched track, a missing unmute after undo, one frame off by 1e-3 named by its
index, a cold head, lanes with no overlap reading `error`). A comparison reads `error` only when BOTH sides are silent (what a dead harness reads too); a
silent side against a sounding one is a difference. The first 48 kHz run read the control row `error` because the
judge then required the reference side to sound; that run is superseded by the two above.

## The demo page (live), 2026-12-15

`freeze-bounce-demo.html?rate=48000` and `?rate=44100`. SDK 0.1.4, Playwright's Chrome 159 on the MacBook (12
hardware threads), page visible; the Mac's output device rate was not read. Every figure below is from the page as
committed after the level fix, one run each, the Bounce options at their default (pre-fader, tail). At 44.1 kHz the
sound check and the command strip's CPU line were run; the Changes table only at 48 kHz.

### Sound check (live tap on the engine output, no box edit)

Fresh project, loop off; the full mix recorded live from bar 1 to 2 s past the region's end, twice live (the
control), then after Freeze of Synth A, then after Bounce of Synth B. Each pass anchored on its first sound;
offsets in frames, residuals in dB of the reference pass, per channel L / R. Passes had 0 missing quanta. No row
read "too quiet to judge".

| Comparison | rate | reference peak | offset | residual, region | residual, region + 2 s | first difference | difference peak from there |
|---|---|---|---|---|---|---|---|
| live vs live (control) | 48k | −4.2 | 0 / 0 | −200 / −200 | −200 / −200 | — | — |
| live vs Synth A frozen | 48k | −4.2 | 0 / 0 | −200 / −200 | −200 / −200 | — | — |
| frozen vs + Synth B bounced | 48k | −4.2 | 0 / 0 | −200 / −200 | −84.0 / −86.7 | 10.57 s, 2.00 s after the region | −74.8 |
| live vs live (control) | 44.1k | −4.3 | 0 / 0 | −200 / −200 | −200 / −200 | — | — |
| live vs Synth A frozen | 44.1k | −4.3 | 0 / 0 | −200 / −200 | −200 / −200 | — | — |
| frozen vs + Synth B bounced | 44.1k | −4.3 | 0 / 0 | −200 / −200 | −200 / −200 | — | — |

Read: inside the region both conversions are bit-identical to the live unit at both rates. The compared span ends
at 10.57 s; only the 48 kHz bounce file ends inside it (10.53 s), and that is the one tail difference. Every other
cut falls after the span (next section).

### Where the conversions end (offline probe)

A throwaway page (not committed) built the same project and ran, at both page rates: Freeze's own render call
(`OfflineEngineRenderer.start` on a copy with Synth A's stem, `skipChannelStrip: true`, as `AudioUnitFreeze.ts`
does), the default bounce of Synth B (`{...DefaultOptions, tail: true}`), and offline renders of each unit alone for
30 s. "Missing part" is the peak of that unit's own output in the mix after the conversion's end.

| | 48 kHz | 44.1 kHz |
|---|---|---|
| mix peak / RMS over the region | −4.2 / −18.4 dBFS | −4.3 / −18.2 dBFS |
| frozen render ends | 10.778 s (2.21 s after the region) | 10.841 s (2.27 s after) |
| its missing part peaks at | −82.6 dBFS | −84.3 dBFS |
| bounce file ends | 10.527 s (1.96 s after the region) | 10.591 s (2.02 s after) |
| its missing part peaks at | −72.2 dBFS (`SilenceThreshold`, −72 dB) | −72.2 dBFS |
| frozen render and bounce file peak | −10.2 dBFS | −10.4 dBFS |

Read: both conversions end where the SDK cuts by design, the bounce where its tail falls under −72 dB, the frozen
render where the offline render trims trailing silence. Not filed: both cuts are the documented behaviour.

### CPU (the engine's `cpuLoad`, DSP-load measurement on, median of reads 2–4 over 4 s from bar 1)

| Run | rate | both live | first conversion | both converted |
|---|---|---|---|---|
| command strip, Bounce first | 48k | 12 % | B bounced 7 % | A frozen + B bounced 1 % |
| command strip, Bounce first | 44.1k | 11 % | B bounced 6 % | A frozen + B bounced 1 % |
| change baselines (five rebuilds) | 48k | 9–10 % | A frozen 5–7 % | A frozen + B bounced 1–2 % |

Bounce saves about as much as Freeze: the muted source region produces no notes, and the source unit adds next to
nothing on silence (measured; reading the source alone suggests the unit keeps running).

### Changes (each from a fresh "A frozen, B bounced" baseline, 48 kHz)

| Change | Freeze side | Bounce side | CPU after |
|---|---|---|---|
| Tempo 112 → 128 | unfroze, live again | no change | 7 % |
| Move a note (index 3, +12 on both) | no change: still frozen; the mix recorded after the move is bit-identical to the one before it, and after Unfreeze it differs (residual −19.3 / −19.2 dB, first difference 0.00 s after the first sound): the frozen audio keeps the old note | no change | 2 % (frozen, before the Unfreeze control) |
| Undo | no change (the freeze is not an edit) | bounce undone, source unmuted | 5 % |
| Delete the source | unit deleted, frozen entry gone with it | source deleted, the bounced Tape stays (lane 0) | 1 % |
| Save and reopen (`project.toArrayBuffer()` into `Project.load` on the same env, a project with no engine) | unfroze, live again: Synth A reads live in the reopened project (the freeze is not saved) | no change: the source stays muted, the Tape "Synth B Bounce" and its audio region are there (lane 2) | not played |

The lanes the page reads after each change: the bounce Tape "Synth B Bounce" at lane 2 (the source's index + 1), and
after Delete the source only the Tape (lane 0).

A fresh engine on the page reads one or more absurd `cpuLoad` figures (a block measured in seconds) when the old
engine's clock lease is released first: `debug/2026-12-15-dsp-load-clock-restart/note.md`. The page starts the new
engine before it releases the old one.

## Near-silent before the level fix

The first version of the project set `filterOrder` 4 and left `resonance` at its box default, 0.1 (the field holds Q;
`crates/stock-devices/device-vaporisateur/schema.json`). The filter divides Q by `order^1.25` before it cascades the
sections (`crates/dsp/src/biquad.rs`, `ModulatedBiquad::process`), so each section ran at Q ≈ 0.018: an overdamped
lowpass that acted like four first-order poles near 43 Hz.

Measured in Chrome on the live page at 48 kHz, the engine output tapped at the destination, 8 s windows, one thing
changed at a time (the last row offline, over the region):

| Setting | RMS | peak |
|---|---|---|
| as first built (order 4, resonance 0.1, unison 5, oscillators −9 dB, faders 0 dB) | about −51 to −55 dBFS | −43 to −52 dBFS |
| unison 1, order 1, cutoff 2400 Hz | −4 dBFS | +7 dBFS |
| unison 1, order 4, cutoff 20 kHz | −2 dBFS | +9 dBFS |
| unison 1, order 4, cutoff 2400 Hz | −42 dBFS | −32 dBFS |
| unison 5, attack 0.4, order 2, resonance 0.707, oscillators −9 dB | −6.0 dBFS | +7.8 dBFS (clipping: the master Maximizer is removed) |
| the same with the oscillators at −23 dB (the project now; offline) | −18.4 dBFS | −4.2 dBFS |

The order and the Q were the cause, not the cutoff. The project now sets `filterOrder` 2, `resonance` 0.707 and both
oscillators to −23 dB (`OSCILLATOR_VOLUME_DB`, `src/lib/freezeBounce/project.ts`), with the faders at 0 dB. The level
sits in the instrument, not on the fader, because Freeze and the default pre-fader Bounce both render the unit before
its fader and the bounce's new Tape starts at 0 dB: with the level on the fader the bounced unit would play louder
than it did live.

Why no check caught it: every check compared one pass or render with another (live against live, live against
frozen, a range against a full render, the bounced file against its playback), and none had an absolute level. Two
quiet passes agree within any margin, and a −200 dB residual says only that two signals were equal, not that either
was audible. The checks now carry one: the sound check reads a comparison "too quiet to judge" when its reference
pass peaks under −30 dBFS (`guardLevel`, `QUIET_REFERENCE_DB`), and the audit's `level` row needs the project's
offline render to peak between −20 and −1 dBFS. Each guard was broken on purpose, its tests failed, and it was
restored.

The figures recorded before the fix (range head peaks near −54 dBFS, a 9.955 s bounced file, missing parts at −72.0
and −83 dBFS, CPU 10–15 % live) were taken on the near-silent project; the tables above replace them.
