# Freeze vs Bounce — design

Date: 2026-12-15. Backlog item 3 ("freeze a synth track"), the companion to the export demo.

## Intent

The SDK has two ways to turn a live instrument into audio, and nothing in this repo uses either:

- **Freeze**, `project.audioUnitFreeze` (`AudioUnitFreeze`, studio-core): renders the whole unit offline
  (`OfflineEngineRenderer.start` on a `project.copy()`, a stem with `skipChannelStrip: true`) and hands the PCM to
  the live engine (`engine.setFrozenAudio`), which plays it in place of the unit's chain. The project's boxes do not
  change. `unfreeze` switches back. A BPM change or any tempo automation change unfreezes every unit. It refuses
  a unit that feeds a sidechain or holds a Sink (`RuntimeNotifier.info`). Read in the source, not measured.
- **Bounce**, `AudioBounce.bounce` / `AudioBounce.bounceRange` (studio-core): renders the chosen regions (or a time
  range of several instruments, with a pre-roll) on a copy, imports the result as a sample, and in one
  `editing.modify` adds a new Tape unit under the source, puts the audio there as a region, and mutes the source
  regions. Options: tap (`pre-fx` / `pre-fader` / `post-fader`), `tail`, `merge`, `loop`.

**The page answers one question: what is the difference between Freeze and Bounce?** (the user, 2026-12-15).
It shows them side by side on two identical tracks, lets the reader provoke the differences, and proves with
measurements that each one sounds like the live track and how much CPU each saves. Like every demo here, it is
also an SDK defect hunt: each claim above gets a measurement.

## Goals

- Two identical synth tracks on one timeline; Freeze acts on one, Bounce on the other.
- Shared changes that hit both sides at once and a table of what each side did.
- A live sound check (offset in frames and residual in dB against the live track) with a live-versus-live control.
- An engine CPU meter showing what each action saved.
- An unlisted audit page that pins down, deterministically, what can be checked offline.

## Non-goals

- Re-checking bounce's rendered audio bit for bit across taps, merge, loop and tail: the export regression harness
  already does (`export-regression-audit-debug-demo.html`, group `bounce`, rows in
  `src/lib/audit/exportRegressionRows.ts`). The new audit covers only what it does not.
- MIDI effect rendering (`plans/midi-fx-render.md` upstream): not in the installed release.
- Clip-launcher bounce, sends, buses, sidechains: the two tracks are plain instrument → effect → strip.
- Saving the project. "Reload page" shows what survives a reload of an in-memory demo, nothing more.

## Anti-goals

- A page that says "same as live" without a control: a residual is only read against live-versus-live.
- A CPU figure presented per track: `engine.cpuLoad` is engine-wide (`references/engine.md`, DSP load). The page
  shows the engine total and the drop each action caused, labelled as such.
- A rigged difference: both tracks must be identical (same device settings, same notes, fixed UUID order where it
  matters) so that any difference comes from Freeze or Bounce, not from the setup.

## Constraints

- WASM engine only; boot through `initializeOpenDAW` (`src/lib/projectSetup.ts`). The stored-samples sweep runs at
  page load, so a bounce's sample does not survive a reload by design here; the reload row must say that this is the
  repo's sweep, not the SDK (or skip the sweep for this page through a new `ProjectSetupOptions` opt-out, see "Left
  to the builder").
- The master Maximizer exists in every demo project. The sound check reads levels, so the page removes it with
  `removeMasterMaximizer` (assert the count is 1), or the check compares through it on both sides; either way, say
  which in the code.
- DSP-load measurement is off by default and perturbs the audio thread
  (`preferences.settings.debug.dspLoadMeasurement`); the page turns it on and says so. With fewer than four hardware
  threads the meter reads nothing; show that state instead of 0 %.
- Transport starts need a real click (`references/setup.md`); the sound check is started by a click too.
- Repo conventions: Radix Theme, console design language (`docs/design/2026-06-11-mastering-console-editorial.md`),
  effect chains through `audioEffectsFieldOf`, no `boxGraph.boxes()` scans, overlays written from `AnimationFrame`,
  logic in `src/lib/` with Node tests.

## Approaches considered

Page structure:
- **One project, two identical units, one transport (chosen).** The only way to make one change hit both sides
  at once and keep a single CPU figure.
- Two projects on one page: two engines, which nothing here does, and the CPU comparison splits. Dropped.
- One unit with a Freeze/Bounce mode switch: not side by side. Dropped.

Sound check:
- **A. Live tap.** Solo one side, play the same span live and then frozen or bounced, record the engine's real
  output, report offset and residual. It checks what is heard, including how the live engine places frozen and
  bounced audio. Live playback may not repeat exactly, so live-versus-live is the control.
- **B. Offline.** Render source and bounced Tape offline and compare exactly. Cannot check Freeze: frozen audio
  exists only in the live engine.
- **A + B (chosen by the user).** A on the page; B as an unlisted audit page for what can be checked exactly.

Layout (mockups, 2026-12-15): **A, timeline lanes stacked like a DAW** (chosen) over two columns per method. The
first version's track headers were too cluttered; the decluttered version was approved.

## The page

`freeze-bounce-demo.html`, source `src/demos/export/freeze-bounce-demo.tsx` (export category, beside the export
demo). From top to bottom:

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ▶ Play  ■   2.1.3 · 112 bpm                 ENGINE CPU [█████····] 31 %  was 58 % live │
├─────────────────────────────────────┬────────────────────────────────────────┤
│ ■ FREEZE · SYNTH A                  │ ■ BOUNCE · SYNTH B                     │
│ The engine plays a rendered copy.   │ A new Tape track gets the audio; the   │
│ The project is untouched. [Freeze]  │ source is muted. pre-fader·tail ▾ [Bounce] │
├──────────────┬──────────────────────┴────────────────────────────────────────┤
│ ■ Synth A    │ [ Pad · Vaporisateur → Reverb ········ ]        |playhead      │
│   frozen     │                                                               │
│ ■ Synth B    │ [ Pad · muted (dashed, dim) ·········· ]                      │
│   muted by bounce                                                            │
│ ■ Synth B Bounce │ [ Pad (audio) ~~~~~~~~~~~~~~~~~~~~~~ ]~~tail~~             │
│   new tape   │                                                               │
├──────────────┴───────────────────────────────────────────────────────────────┤
│ TRY A CHANGE: IT HITS BOTH SIDES                                             │
│ [Tempo 112 → 128] [Move a note] [Undo] [Delete the source] [Reload page]     │
│ Last change │ Freeze side                     │ Bounce side                  │
├──────────────────────────────────────────────────────────────────────────────┤
│ SOUND CHECK · LIVE TAP                                          [Run check]  │
│ Comparison       │ Offset │ Residual │ Reading                                │
│ Live vs live (control) / Live vs frozen / Live vs bounced                    │
└──────────────────────────────────────────────────────────────────────────────┘
```

- **Track headers** carry the name, the colour chip and one state word (frozen / muted by bounce / new tape), and
  nothing else.
- **The command strip** above the lanes, one half per method, lined up with its track: one sentence on what the
  method does and one button (Freeze ↔ Unfreeze; Bounce). The bounce's tap and tail sit in a small drop-down beside
  the sentence (default: the SDK's `DefaultOptions`, pre-fader, plus tail on so the reverb's tail shows).
- **The lanes** are drawn from the box graph, so the Bounce row appears and the source dims only because the SDK
  did it; the page draws nothing the SDK did not do. The bounce row appears at the index the SDK placed it.
- **The changes row**: each change starts from the same baseline, "A frozen, B bounced": before applying it the
  page rebuilds that state (a fresh project build, a freeze render and a bounce render, with a short busy state), so
  every row means one thing and Undo undoes the bounce, not an earlier change. Each button applies the same change to
  both tracks, then the table states what happened on each side, read from the SDK (`audioUnitFreeze.isFrozen`, the box graph, the CPU meter), not from a script of
  expected outcomes. Planned changes and what the source suggests (each is a measurement, not a promise):

  | Change | Freeze (from the source) | Bounce (from the source) |
  |---|---|---|
  | Tempo 112 → 128 | unfreezes itself, live again | audio keeps 112 bpm; a not-stretched region, so it drifts off the grid |
  | Move a note | unknown: does the frozen PCM keep playing the old note? | source muted, so not heard; the audio is a copy |
  | Undo | nothing of Freeze's to undo (the undo hits the last edit) | the bounce is undone: Tape unit gone, source unmuted |
  | Delete the source | the frozen entry is removed with the unit | the bounced audio stays |
  | Reload page | gone: not stored in the project | gone here because of the repo's sample sweep and the in-memory project |

- **The CPU meter** shows every saving as measured, including a small or zero one (the user: "show any savings
  even if it's to let you know there isn't much"). Read in the source, not measured: Freeze replaces the synth and
  its Reverb with frozen PCM playback (`crates/engine/src/frozen.rs`), so both stop running; Bounce only mutes the
  source regions, the source unit and its Reverb keep running on silence, and the new Tape adds a strip. So Bounce
  may save little or nothing; the Bounce half of the command strip says that the source stays in the project until removed.
  The page adds no step of its own to make Bounce cheaper. Meter: `engine.cpuLoad` (integer percent of the block budget, the worst block of the last second),
  engine-wide, with "was N % live" remembered from before the first action. The synth must cost enough to show:
  several Vaporisateur voices (a chordal pad) and a heavy effect with a tail (Reverb), the same on both tracks.
- **The sound check makes no edits** (no solo, no unmute: either would land in the undo history, and
  `editing.modify`'s `mark` argument only merges into the previous step). It works on the whole mix and changes one
  side at a time: from a fresh build, with the loop area off, it records the full mix live twice (the two passes are
  the control), then after Freeze, then after Bounce. Each step changed one track, so the difference between
  consecutive passes belongs to that step. A tap on the engine output records each pass; the page aligns each pair,
  reports the offset in frames and the residual in dB, and reads a residual as "same as live" only when it is within
  the control's floor. A pass that differs says where (the first frames, a region edge, the tail). Faders stay at
  0 dB and pan centre, so the bounce's pre-fader tap equals the live unit's output. The synth is deterministic: no
  noise source in Vaporisateur, LFO depth 0, identical settings on both tracks. "Run check" runs the whole sequence
  itself from a fresh build.

## The audit page (B)

`freeze-bounce-audit-debug-demo.html` (unlisted: `noindex`, not in the index or sitemap), logic in
`src/lib/audit/freezeBounce.ts` with Node tests. Real click on Run, deterministic, offline where possible. Rows:

- **The bounce edit** (`AudioBounce.applyEdit` through `bounce`): one new Tape unit at the source's index + 1, one
  region at the job's start, the source regions muted, other tracks untouched, one undo step that restores the
  project exactly (undo, then compare the box graph's region set and mute flags to before), redo restores the bounce.
  `merge` and overlapping jobs: lanes assigned as `assignLanes` says.
- **Bounced region plays back as rendered**: render the project with the source muted and the Tape playing, offline,
  against the bounce's own rendered AudioData: same frames, sample-exact placement at the region's position.
- **`bounceRange` pre-roll**: a range starting inside a reverb tail; the rendered range's first frames equal the same
  frames of a full render from 0 (the pre-roll warmed the effect), and with `preRoll: 0` they do not (the positive
  control).
- **`bounceRange` across two instruments**: the sum equals the two stems' sum; tracks of the bounced units outside
  the range fall silent (`prepareRangeCopy`).
- **Freeze, what can be read without listening**: `isFrozen` after `freeze`; unfrozen after a BPM change and after a
  tempo automation change; the frozen entry dropped when the unit is deleted; refusals for a sidechain source and a
  Sink go through the notifier (the page's notifier, click its button). Freeze's sound is measured on the demo page
  (live tap), the only place it exists.

Expected outcome of each row is what the source says; a row that differs is a finding and goes through the
`/sdk-issue` workflow (new dated `debug/` folder). After the first clean run, add the audit to the standing
post-upgrade checks in the root `CLAUDE.md`.

## Decided

- What the page is about: the difference between Freeze and Bounce, side by side (the user).
- Both the sound check and the CPU meter are in (the user).
- Sound check A on the page plus audit page B (the user).
- Layout A, timeline lanes, with the decluttered headers and the command strip (the user, from the mockups).
- Every CPU saving is shown as measured, a small or zero one included; no page-side step makes Bounce cheaper (the
  user).
- My calls, for correction: every change starts from the rebuilt "A frozen, B bounced" baseline; the sound check
  works on the whole mix, one side changed per pass, with no edits; export category; Vaporisateur pad into a Reverb on both tracks; tempo change 112 → 128;
  bounce defaults pre-fader with tail on; DSP-load measurement turned on by the page; the changes table reads from
  the SDK, never from expected text.

## Left to the builder

- The tap mechanism for the live sound check (an AudioWorklet or `AnalyserNode` on the engine node's output; the
  repo skill `/live-audio-probe` has the patterns) and the alignment method (the stem is one synth, so a
  cross-correlation on the waveform is fine; on a single clock domain, no envelope needed).
- The exact pass length and the residual window; how many control passes (at least one).
- Whether "Reload page" is a real reload with an explanation, or a row that only explains; and whether this page opts
  out of the sample sweep (needs a `ProjectSetupOptions` option first) to make Bounce's sample survive.
- How "Move a note" picks its note, and how the page shows a note moved on a frozen track.
- The note pattern and device settings, as long as both tracks are identical and the synth's cost is visible on the
  meter.
- The usual new-demo checklist (root `CLAUDE.md`, "Adding a New Demo"): Vite entry, index card, sitemap, og image,
  README.
