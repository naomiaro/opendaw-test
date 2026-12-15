# Freeze vs Bounce: do `AudioBounce` and `audioUnitFreeze` do what their source says?

**Status:** measured on SDK 0.1.4 (`@opendaw/studio-sdk`), 12 of 12 rows `as-source` at both page rates. No
defect found, nothing filed, no draft.

## Repro page

[`freeze-bounce-audit-debug-demo.html`](../../freeze-bounce-audit-debug-demo.html) (`?rate=44100` for the second page
rate), source `src/demos/export/freeze-bounce-audit-debug-demo.tsx`, judges `src/lib/audit/freezeBounce.ts` (Node
tests beside it). Open it, wait for "Ready", click Run (a real click). About 13 seconds, offline, silent, no hardware.
`#audit-state[data-audit-state]` ends in `done`; each row sets `data-row-<id>` to `as-source`, `differs` or `error`; the
summary goes to the dev server's `/__verify` sink as `freeze-bounce-audit-<runToken>.json`.

The project is the Freeze vs Bounce demo's (`buildFreezeBounceProject`, `src/lib/freezeBounce/project.ts`): Synth A
and Synth B, identical Vaporisateur pads into a Reverb, one four-bar region each from bar 1, 112 bpm, loop area off, the
master Maximizer removed. The lanes row adds a Synth C. The bounce runs `AudioBounce.bounce` on the live project with
`{...AudioBounce.DefaultOptions, tail: true}` (tap pre-fader) and imports through the page's `SampleService`; the files
are swept at the next page load (root CLAUDE.md, Stored Samples).

SDK source read in the openDAW checkout pinned to the installed 0.1.4 release: `packages/studio/core/src/AudioBounce.ts`,
`AudioUnitFreeze.ts`, `AudioBounce.test.ts`.

## What it checks

Each row is one claim of the source, read on the box graph or on offline renders:

| Row | Claim (source) | How it is read |
|---|---|---|
| `range-preroll` | `renderRange` starts at `start − preRoll` and skips the pre-roll frames (`AudioBounce.ts:381`, `:409`) | Synth A, a one-bar range from half a bar after the region ends (17280–21120 PPQN, inside the reverb tail), pre-roll back to 0; its first 4096 frames against the same frames of a range from 0 |
| `range-no-preroll-control` | the positive control: without a pre-roll the effect starts cold | the same range with `preRoll: 0`; its head must differ |
| `range-two-units` | a range sums the units' stems (`sumStems`); `prepareRangeCopy` disables the bounced units' tracks outside the range (`:364`) | range over A and B against A's stem + B's stem; range over A and B with only A's track against A's stem |
| `bounce-edit` | `applyEdit` (`:297`): a Tape unit placed at the source's index + 1 (`:308`), one region at the job's start, the source regions muted (`:333`) | box-graph snapshot before and after: units (uuid, label, index), regions (uuid, unit, position, mute); every other region and the other units' order untouched |
| `bounce-undo-redo` | the edit is one `editing.modify`, so one undo step | undo against the snapshot before; redo against the snapshot after |
| `bounced-plays-as-rendered` | the bounce's region is not stretched and starts at the job's start | the project rendered offline from 0 with every unit but the bounce's Tape muted (on the copy) against the bounced file's own `AudioData` (`region.file.audioData`), frame for frame from the region's position |
| `bounce-lanes` | `assignLanes` (`:153`): greedy, each span on the first lane free at its start; `merge` makes one job | Synth C, two one-bar regions back to back (a chord each); unmerged, each bounced region's lane against `assignLanes` over the placed spans; merged, the `bounce-edit` judge; each undone |
| `freeze-flag` | `freeze` sets the entry and notifies the unit (`AudioUnitFreeze.ts:152` onward) | `isFrozen(A)`; `subscribe` named A; B and the Tape not frozen |
| `freeze-bpm-unfreezes` | a bpm change unfreezes all (`:25`) | A frozen, bpm 112 → 128, `isFrozenUuid(A)` and the notice; undone |
| `freeze-tempo-automation-unfreezes` | a tempo automation change unfreezes all (`:26`) | A frozen, one tempo event created; undone |
| `freeze-delete-drops` | the deletion subscription drops the entry (`:152`) | A frozen, `api.deleteAudioUnit(A)`; undone after |
| `freeze-refuses-sink` | a unit holding a Sink is refused through `RuntimeNotifier.info` (`:90`) | a Sink inserted on B, `freeze(B)`; the page's notifier bar "Cannot Freeze" read and its button clicked; undone |

## Measured

Chrome 159 (Playwright-launched), macOS, MacBook Pro speakers as the default output at 48 kHz (offline-only page, so
the device rate is not part of its footing; the page rates are). One run per page rate on the final code; an earlier
48 kHz run, before the control row's judge was fixed (see below), read the same figures on every other row.

| Row | 48 000 Hz (run 1797375841064) | 44 100 Hz (run 1797375860461) |
|---|---|---|
| `range-preroll` | as-source: 4096 frames at frame 462857, max diff 0, head peak −53.9 dBFS | as-source: 4096 frames at frame 425250, max diff 0, head peak −53.6 dBFS |
| `range-no-preroll-control` | as-source: the cold head is silent (−∞) where the warm one peaks at −53.9 dBFS; first difference at frame 0 | as-source: cold −∞ against warm −53.6 dBFS; first difference at frame 0 |
| `range-two-units` | as-source: A+B range = A stem + B stem, 617143 frames, max diff 0 (peak 0.0253); only A's track in range = A's stem, max diff 0 (peak 0.0126) | as-source: 567000 frames, max diff 0 both (peaks 0.0249 / 0.0125) |
| `bounce-edit` | as-source: 'Synth B Bounce' at index 2 (Synth B at 1), one region at 0, one source region muted | as-source, the same |
| `bounce-undo-redo` | as-source: undo gives back 3 units and 2 regions; redo 4 units and 3 regions, same uuids | as-source, the same |
| `bounced-plays-as-rendered` | as-source: the file is 477851 frames (9.955 s: 8.571 s of region plus the audible tail), max diff 0 from frame 0, peak 0.0126 | as-source: 439269 frames (9.961 s), max diff 0, peak 0.0125 |
| `bounce-lanes` | as-source: spans 0–4181 and 3840–8021 PPQN on lanes 0, 1; merged, one region at 0 on one lane, both sources muted; each undo exact | as-source: spans 0–4402 and 3840–8242 PPQN on lanes 0, 1; merged as at 48 kHz |
| `freeze-flag` | as-source: frozen, notified, others not frozen; the freeze render took 731 ms | as-source; 680 ms |
| `freeze-bpm-unfreezes` | as-source: unfrozen, one notice naming A | as-source |
| `freeze-tempo-automation-unfreezes` | as-source: unfrozen, one notice naming A | as-source |
| `freeze-delete-drops` | as-source: dropped, notified; the undo restores A, unfrozen | as-source, the same |
| `freeze-refuses-sink` | as-source: `hasSink` true, not frozen, `subscribe` not told; bar "Cannot Freeze. This audio unit contains a Sink. A frozen unit plays a rendered file, so its Sink could no longer feed its bus.", button "OK", dismissed | as-source, the same |

No console warnings or errors in either run.

## Reading the figures

- Every comparison that should be exact is exact (max diff 0): a range's pre-roll cut lands on the frame, the range's
  stem sum is the SDK's own float sum, and the bounce's Tape plays its file back bit for bit through a Tape at 0 dB,
  centre, through the master without the Maximizer.
- The bounced file is longer than the region by the audible tail (`tail: true`, cut where it falls under −72 dB,
  `SilenceThreshold`), and the unmerged lanes row shows what that does: a one-bar job's span ends 341 PPQN (48 kHz)
  into the next bar, so the second job goes to lane 1. At 44.1 kHz the same span ends 562 PPQN in, 221 PPQN (about
  0.25 s) later. Not looked into: Synth C is a default Vaporisateur, not the demo's pad, and both rates put the second
  job on lane 1 as `assignLanes` says.
- After a frozen unit is deleted and the deletion undone, the unit comes back unfrozen. That is the source's design
  (the entry is dropped on deletion, nothing re-adds it on undo), recorded here, not judged.

## Not measured

- Freeze's SOUND: a frozen unit's audio exists only in the live engine (`engine.setFrozenAudio`); an offline render of
  a copy plays the live chain. The demo page measures it with its live tap.
- The sidechain refusal (`hasSidechainDependents`): the spec names it, the row list does not; not exercised.
- A partial pre-roll (one that starts after 0, inside the content). Such a render starts with the ~5 ms jump fade and
  misses whatever rang before it (export.md, Accuracy and edges), so it cannot be compared for equality; the page
  only checks the full pre-roll and its cold control.
- `loop: true` bounces, taps other than pre-fader, audio-region sources, abort and the "Bounce failed." path.
- Firefox and Safari; other machines.

## The judges

`judgeBounceEdit`, `judgeRestored`, `judgeSameFrames`, `judgeWarmStart`, `judgeLanes` in
`src/lib/audit/freezeBounce.ts`, each pinned in Node (`freezeBounce.test.ts`, 20 tests: a misplaced unit, an unmuted
source, a region off the job start, a touched track, a missing unmute after undo, one frame off by 1e-3 named by its
index, a cold head). A comparison reads `error` only when BOTH sides are silent (what a dead harness reads too); a
silent side against a sounding one is a difference. The first 48 kHz run read the control row `error` because the
judge then required the reference side to sound; that run is superseded by the two above.
