# Live edit parity audit: design

Status: waiting for approval. Nothing is built except a throwaway spike.

## Intent
An app built on the SDK usually keeps ONE long-lived project whose box graph it patches while the engine runs, and
exports from `project.copy()`, which saves the project to bytes and loads it back. Playback therefore goes through the
engine's incremental update path and export through a fresh boot. If the two disagree, the export is not what the user
heard. Existing upstream tests cover single cases (reorder without rebuild, a convolver inserted while playing); no
sweep was found. This audit is that sweep, repeatable after every SDK upgrade.

## Goals
- For each edit, show that the running engine ends up rendering what a freshly booted engine renders.
- Show that a copy of the edited project renders the same as the edited project.
- When a row fails, say which side is at fault: the incremental path or the copy.
- Deterministic, offline, silent, no hardware, about a minute per page rate.

## Non-goals
- Random edit sequences (possible later on the same runner).
- Undo and redo, edits made while the transport is stopped, recording, clip launching, live MIDI input.
- Judging how an edit SOUNDS in the moment (clicks, ramps). The transition is reported as figures, never judged.
- Whether a device does what its manual says: the other audits do that.
- Main-thread behaviour around the engine. The audit covers how the ENGINE takes box edits, so rows write box fields directly.
  Writing an automated parameter through its adapter while playing suspends that lane (`docs/known-sdk-limitations.md`): that is
  documented, and out of scope here.
- Naming any product. This is an SDK audit in a public repo.

What would make it a failure: rows that pass because nothing audible changed, or tolerances wide enough to hide a fault.

## What the spike measured (SDK 0.1.10, Chrome, 48 kHz page)
- `OfflineEngineRenderer` cannot take edits: `create` hands the worker `source.toArrayBuffer()` once.
- The live `EngineWorklet` does run on an `OfflineAudioContext`. `context.suspend(t)` at a quantum boundary, an edit, then
  `resume()` puts the edit on that exact frame. Nothing before the frame changed.
- Bit-identical: a repeated render, suspend and resume without an edit, the worklet against the offline worker, a
  repeated edited render, and an edit with or without waiting for the engine's reply.
- Live against fresh after the edit: volume differs for 239 frames, an inserted Crusher for 1 frame, an inserted
  Compressor until frame 109 821 (1.29 s, −84 dBFS at most), then all three are bit-identical.
- 3 s of audio took about 0.1 s.

## Approaches considered
- **A. One edit per row.** Failures trace to one edit; misses faults that need several.
- **B. Random sequences.** Finds odd combinations; failures need shrinking and "settled" is hard to define.
- **C. A plus about ten scripted sequences. CHOSEN by the user.** Single edits locate a fault, sequences cover real use.

## How a row works
Every row takes a base project, applies its own SETUP (the effect to be deleted, the region to be un-muted), then makes one
edit at a set frame (a sequence makes several, at least one quantum apart). The setup is in all renders from the start.

Every render then runs in two parts:
- **Running on:** the transport plays through the edit without a break. This is what the user hears next.
- **After a locate:** at a fixed later frame every render jumps to the same song position and plays on. The jump gives all of
  them the same position and restarts the stretcher, so edits that leave a different past can still be compared exactly.

| Render | How | Stands for |
|---|---|---|
| `live` | the engine worklet on an offline context, edits applied while suspended at their frames | what the user hears |
| `copy` | `project.copy()` of the `live` row's edited project, through the offline worker | what is exported |
| `fresh` | a new copy of the base with setup and edits applied before the engine boots, through the offline worker | proves the edit itself |
| `unedited` | setup only, through the offline worker; once per distinct setup | reference |
| `fresh-worklet`, `copy-worklet` | the same two projects through the worklet; rendered only when a row fails | locate the fault |

| Result | Fault |
|---|---|
| `live` differs from `fresh-worklet`, and `copy-worklet` = `fresh-worklet` | the engine's incremental path |
| `live` = `fresh-worklet`, and `copy-worklet` differs from both | the save and load |
| `live` = `fresh-worklet` = `copy-worklet`, and `copy` differs | the offline worker, not the copy |
| the box graphs of `live` and `fresh` have different checksums | the harness: the edit built different boxes. The row is an error |
| anything else | unlocated, read by hand |

**Timeline**, in 128-frame quanta at both rates: first edit at 375, last sequence edit by 750, jump at 1875 to pulse 3840, end at 2625.

**Latency.** The offline worker drops the compensation latency L from the start of its output, the worklet does not. A worker
render steps `1875 * 128 - L` frames before its jump, so both engines jump at the same engine frame, and `worker[i]` is
compared with `live[i + L]` over the whole render. L is the signal graph's arrival at `master-sum`. Measured identical at both
rates for Compressor lookahead (240 / 220), Fold (15), Autotune (1280) and a Reverb behind a Compressor.

**Worklet budget.** Worklet renders are not freed during the page's life (100 of 100 contexts alive 10 s after the last one; the next
engine never got ready between 120 and 150). At most 100 per page load; the run stops with an error past that.

**Checks, in order. The first failing gate makes the row an error, not a pass:**
1. Gate: before the edit, `live` is bit-identical to `unedited`.
2. Gate: INSIDE each compared span, `live` differs from `unedited` by more than −60 dBFS peak and peaks above −40 dBFS.
   - A sequence also renders `fresh` after each step and requires each to differ from the step before.
   - A row expected to be inaudible has an audible twin that makes the same kind of edit and must pass this gate.
3. `live` against `copy` and against `fresh`, in both parts: bit-identical from the settle frame, and from the locate's own settle frame.
4. The bystander: a second track the edit does not touch must be bit-identical to `unedited` over the WHOLE render.

**Settling.** Each row carries `settleSeconds` with a one-line reason (a ramp, a release, a detector). The default is
0.05 s. The compared span after it is at least 1 s and holds at least two note onsets or steady audio. The frame where the
two last differed is always reported. A row may take a tolerance instead of bit identity only with a cited reason.

**Two kinds of row cannot be bit-identical while running on**, by the engine's design:
- *Tempo:* after a tempo change `live` is at another song position than a project that had the new tempo from the start. Only the
  part after the locate is judged. A tempo automation event still ahead of the playhead shares its past and is judged in both.
- *Signalsmith edits under a sounding region:* the stretcher carries its past and restarts only on region entry, a loop wrap or a
  jump. Running on is judged on onset placement (median within 256 frames, as in the stretch placement audit) and level (within
  1 dB), so a stream left at the wrong source position still fails. After the locate, bit identity is required.

**Bystander.** The edited track is panned hard left and the bystander hard right, so the right channel IS the bystander.
Rows that legitimately reach it (tempo, solo, master, pan, delay compensation) are marked `affected` and skip check 4.

**The first copy.** All renders start from a copy of the base, so a loss in that first copy would cancel out. One row per base
project compares the original's `boxGraph.checksum()` and box count with its copy's.

**UUIDs.** Box order by UUID sets the summing order, so random UUIDs can move the last bits between `live` and `fresh`.
An edit that creates boxes must create the same UUIDs in both. `src/lib/audit/ascendingUuids.ts` is the existing means; if
it cannot reach a factory, that row compares `live` with `fresh` at a tolerance and still demands identity with `copy`.

## Base projects
- **Notes:** a synth track with short repeating notes, the bystander, a group bus and an FX bus with a send.
- **Audio:** an audio track with a generated signal of distinct onsets and pitches, and the same bystander.
They hold only what every row needs; the rest is row setup. Region rows avoid overlaps, because loading a project resolves
overlapping regions by design. Samples are generated in memory. The master Maximizer is removed. Devices with per-note random variation are left out.

## Rows
Single edits, about 40:
- **Effects:** insert, delete, reorder, bypass, un-bypass, change a parameter. Devices: Crusher, Compressor, Delay, Reverb,
  Revamp, and one that reports latency. An insert is made first, middle and last in the chain.
- **Instrument:** change a parameter; swap by deleting the unit and creating another on the same output.
- **Notes:** add, delete, move, transpose, change velocity.
- **Regions:** add, delete, move, trim the start, trim the end, split, mute, un-mute, change loop length, gain, fades. Moves cover
  a region that is sounding, one still ahead, and one moved from ahead onto the playhead.
- **Stretch and pitch:** none → varispeed, none → Signalsmith, Signalsmith → none, change the transpose, change the
  playback rate, add, move and delete a warp marker. Varispeed and Signalsmith are separate rows.
- **Mixer:** volume, pan, mute, solo, re-route to the group, add, change and delete a send.
- **Automation:** add a lane, move an event, delete the region, delete the lane.
- **Timeline:** tempo, a tempo automation event, time signature (expected inaudible).

Sequences, about ten:
1. split → move the second half → stretch it
2. instrument swap → re-add its effects → set their parameters
3. insert → reorder → bypass → un-bypass
4. Signalsmith on → move a warp marker → change the tempo
5. automation added → its effect deleted → effect re-inserted and automated again
6. group created → two tracks routed in → effect on the group → group deleted
7. send added → its bus deleted → another bus and send
8. region muted → moved → un-muted
9. the same parameter written 50 times across consecutive quanta
10. an edit and its reverse (expected to equal `unedited` after settling; the edit alone is its audible twin)

The rows are the builder's to adjust where the SDK does not allow an edit; a dropped row is named in the note.

## Controls
These must read `differs`, or the run is void:
- an edit left out of `fresh`, one left out of `copy`, and one quantum of extra delay in `live`
- an edit on the bystander in a row marked untouched
- a volume change of 0.01 dB in `fresh`, to show the comparison is not coarse

## Page, files and results
The shape is that of the other offline audits.
- Page `live-edit-parity-audit-debug-demo.html` (unlisted, noindex), script in `src/demos/engine/`, built by `vite.config.ts`.
  Params `?rate=48000|44100`, `?family=`, `?row=`. A filtered run keeps the gates and controls.
- `src/lib/audit/liveEditParity.ts`: pure judges, tested in Node with synthetic buffers, including each fault location.
- `src/lib/audit/liveEditParityRun.ts`: the offline-context renderer, with a deadline on every await.
- `src/lib/audit/liveEditParityRows/`: base projects and rows by family.
- `#audit-state` ends in `done` with `data-counts="ok,not ok,errored"`; the summary goes to
  `.verify-output/live-edit-parity-summary-<token>.json`.
- Row verdicts: `same`, `differs` (with the fault side, first and last frame, peak), `error`. A known finding is labelled with its
  debug note and counted apart: never as a pass.
- Note `debug/<date>-live-edit-parity/note.md` with a row in `debug/README.md`, and a standing-sweep entry in CLAUDE.md.
  Each defect gets a debug folder of its own and an upstream draft for the user's read.

## Constraints and risks
- **Unsupported setup.** `WasmEngine.ensureReady` registers the processor on the first context only (openDAW#315, wontfix), so
  the runner calls `audioWorklet.addModule(SdkAssets.urls().processor)` itself. A start-up gate compares the worklet with the
  offline worker on both base projects, with a send and a stretched region; if it fails, the page says so and runs nothing.
- **Loading during an edit** completes while the context is suspended: a new sample took 15 ms, Signalsmith under 2 ms. The runner
  polls `queryLoadingComplete()` before it resumes.
- **Chrome only.** `OfflineAudioContext.suspend` is not available in every browser.
- Two page rates are the sweep. The device rate does not matter to an offline render.
- The spike files (`offline-live-edit-spike.html`, `src/demos/engine/offline-live-edit-spike.ts`) are deleted.

## Done when
Both rates run with every row `same` or explained by a note, all controls read `differs`, the judges' tests pass, and
`npm run typecheck`, `npm test` and `npm run build` are clean.

## Left to the builder
Exact patterns, signals, device settings, settle times, the split of the row files, and the order of building.
