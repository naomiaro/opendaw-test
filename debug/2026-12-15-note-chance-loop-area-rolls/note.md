# Note chance under a transport loop area: does every pass roll alike? And does `subscribeNotes` fire?

SDK 0.1.4 (source read at the `@opendaw/studio-sdk@0.1.4` tag, `dacf5d3a1`). Measured 2026-12-15. **Filed 2026-12-15:** the loop area as
[openDAW#615](https://github.com/andremichelle/openDAW/issues/615) (a question: is it intended?;
[`drafts/posted-openDAW-615-loop-area-rolls.md`](./drafts/posted-openDAW-615-loop-area-rolls.md)) and `subscribeNotes` as
[openDAW#616](https://github.com/andremichelle/openDAW/issues/616)
([`drafts/posted-openDAW-616-subscribe-notes.md`](./drafts/posted-openDAW-616-subscribe-notes.md)).

**Fixed in 0.1.5 (`d081a25aa`), measured on 0.1.7 (2026-12-16): see "Fixed" below.** `subscribeNotes` (#616) is
deprecated in the same release, not wired: its row still reads `silent`.

Started for the note chance demo (`src/demos/midi/CLAUDE.md`, "Note Chance page"; the first two rows measured before building): the demo's long-region construction rests on the first row.

## Page

`note-chance-loop-rolls-debug-demo.html[?rate=48000|44100]` (`src/demos/midi/note-chance-loop-rolls-debug-demo.tsx`,
readers in `src/lib/audit/noteChanceLoopRolls.ts`, tested in Node), unlisted. A real click on Run; about six seconds,
the last four of them audible (the live row plays clicks).

One Nano holds a 40 ms 1 kHz sine (root key 60, attack and release 1 ms, the master Maximizer removed). One region at
position 0 holds sixteen sixteenth notes over four bars (one pass = 15360 PPQN, 9.6 s at 100 bpm, 4/4), each 120 PPQN
long, velocity 1, created once per page load with `project.api.createNoteEvent` (so their box UUIDs are fresh on
every load). The timeline seed is left at its default, 0. A slot "sounded" when the render's peak in its first
60 ms is ≥ 0.1; every slot's tail (100–145 ms after its onset) must read under 0.001, a peak between the two makes the
row inconclusive, and a chance-50 pass that sounds 0 or 16 of 16 is inconclusive too (no roll acted). Rows, each
settled before the next:

| Row | Set-up | Verdicts |
|---|---|---|
| `control` | chance 100, loop area 0..15360 on, region one pass, 2 passes rendered offline (`keepLoopEnabled`) | `ok` = 16 of 16 in both passes (the reader's positive control); the run stops otherwise |
| `loop-area` | chance 50 (`NoteEventFeatures.writeChance`), same loop area, 2 passes offline | `identical` / `differs` |
| `long-region` | chance 50, no loop area, region `duration` 2 passes, `loopDuration` 1 pass, 2 passes offline | `differs` expected |
| `window` | chance 50, region 12 passes long; passes 1–12 rendered whole, passes 5–12 rendered alone (`startPositionPpqn` 4 × 15360) | `matches` = every slot of passes 5–12 equal in both |
| `subscribe-notes` | `project.engine.subscribeNotes` subscribed, the two-pass long region played LIVE for 4 s from the Run click | `fires` (callbacks > 0) / `silent` (0 callbacks while the output peaked ≥ 0.1 on an analyser on the engine node and the playhead passed 3 s of PPQN) / inconclusive |

`#audit-state[data-audit-state]` ends `done` and carries `data-control`, `data-loop-area`, `data-long-region`,
`data-window`, `data-subscribe-notes`. The summary goes to `.verify-output/note-chance-loop-rolls-<runToken>.json`.

## What happens

Under a transport loop area the engine plays the same chance-50 notes on every pass: pass 2 is pass 1 again. The
same notes in a region that is two passes long (its collection looping inside the region) roll differently on the
second pass. An offline render of passes 5–12 rolls exactly as the same passes inside a render of 1–12.
`engine.subscribeNotes` never calls its observer while notes play.

## Measured

Chrome 159 (the Playwright-launched Chrome), macOS (Darwin 24.6), Apple-silicon MacBook Pro; default output the
built-in speakers, at 48 kHz during these runs (so the `?rate=44100` page's live row ran resampled; the four offline
rows do not depend on the device rate). Three runs: two at the page's default rate (48 kHz), one at `?rate=44100`.
Each run is a fresh page load, so its notes have fresh UUIDs and its patterns are its own.

| Row | 48 kHz, run `1797358062287` | 48 kHz, run `1797358092734` | 44.1 kHz, run `1797358080360` |
|---|---|---|---|
| control | ok — 16 / 16 | ok — 16 / 16 | ok — 16 / 16 |
| loop-area | **identical** — `xxx. x.x. ..xx xx..` twice | **identical** — `.x.x .x.. xx.x x..x` twice | **identical** — `xx.. xx.x .x.x x..x` twice |
| long-region | differs — `xxx. x.x. ..xx xx..` then `.xxx xxxx x... .xx.` | differs — `.x.x .x.. xx.x x..x` then `.xxx .xx. ..x. .x.x` | differs — `xx.. xx.x .x.x x..x` then `.x.x x.xx x.xx ..xx` |
| window | matches — 0 of 128 slots differ; 12 distinct patterns in 12 passes | matches — 0 of 128; 12 distinct | matches — 0 of 128; 12 distinct |
| subscribe-notes | **silent** — 0 callbacks; output peak 0.708; playhead 6413 PPQN | **silent** — 0; 0.708; 6417 PPQN | **silent** — 0; 0.708; 6399 PPQN |

(`x` sounded, `.` silent, a space per beat.) Every sounded slot peaked 0.708 and every tail read 0.0000. In each run
the long region's pass 1 equals the loop-area row's pass 1 (`pass1SameAsLoopAreaPass1: true`): the same notes at the
same positions roll the same, with or without the loop area. Sounded per pass in the window rows: 9,10,11,8,10,10,8,7,5,12,7,7
(run 1), 9,10,9,10,7,8,10,7,9,6,6,7 (44.1 kHz run). The live playhead reached about 6400 PPQN in 4 s, which is 100
bpm (1600 PPQN a second).

## Not measured

- A non-zero seed, and a seed change between passes. The seed stayed 0.
- Grouped notes (a group's chance and Play One are decided at the pass start, `note_sequencer.rs:349-358`); only
  ungrouped notes were rendered. By the code the group decision is keyed on the pass start's global position too, so
  it would repeat under a loop area as well (read, not run).
- The loop area live: the `loop-area` row is an offline render with the loop area on. The live row plays the long
  region with the loop area off; it counts callbacks only and does not read which slots sounded.
- `subscribeNotes` with any other note source (a `noteSignal` sent from the main thread, a MIDI capture). Only notes
  from a region on the timeline were played.
- Firefox, Safari.

## Mechanism (read from the code at the tag; the measurement is consistent with it)

- The roll: `crates/engine-env/src/host_random.rs:36` `hash_unit(seed, position, key, salt)` mixes the seed, the key,
  `floor(position)` and the salt. Nothing else enters it.
- The position: `crates/engine-env/src/note_sequencer.rs:304` calls `plays(random, notes, note, delta + note.position,
  delta, audible)`; `delta` is the pass start on the global timeline, so the first argument is the note's GLOBAL
  position for this occurrence. `:349-358`: an ungrouped note plays when `random.value(start, note.key, 0) * 100 <
  chance`; a group decides on `random.value(pass, group.key, 0)` at the pass start.
- The key: `crates/bindings/src/note_events.rs:70` `event.key = fold_uuid(&note_uuid)` (the group's key from the
  group box's UUID, `:76`).
- The measurement is consistent with the roll being keyed by the seed, the note box's UUID and the timeline
  position (`host_random.rs:36`, `note_sequencer.rs:304` and `:349-358`, `note_events.rs:70`): under a loop area the
  playhead returns to the same global positions and every pass rolled as the first; a region whose collection loops
  inside it places each pass at a new global position, and each pass rolled anew. The page does not isolate the
  position from other inputs; the reading above is what fits it. The engine's own tests pin the independence
  from block size and start position (`crates/engine-env/tests/note_sequencer.rs:147`
  `chance_ignores_block_size_and_playback_start`, `:552` `layers_pulling_identical_windows_resolve_chance_identically`),
  which the `window` row confirms on this repo's offline render path.
- The design is written in upstream's `plans/note-editor-tabs.md` ("New", lines 50–58; line 58): "The same project, seed and position
  always give the same result, independent of block size and playback start. Changing the seed gives a new
  variation." The plan does not state the transport loop area explicitly; its rule for grouped notes (line 56) defines the pass
  start as "the region start, or the start of the loop cycle". Another plan, `plans/glitchfest.md:43`, says of
  that device's own Prob: "rolled once per pass, so a pattern varies every loop" (a different device; not the note
  sequencer).
- `subscribeNotes`: `packages/studio/core/src/EngineWorklet.ts:439` subscribes to `#notifyNoteSignals`, a `Notifier`
  created at `:169`. A search of every `.ts` file under `packages/` for `notifyNoteSignals` finds those two lines and
  the declaration (`:98`) only; nothing calls `notify` on it. The installed `studio-core/dist/EngineWorklet.js`
  (lines 34, 96, 359) is the same. `EngineFacade.subscribeNotes` (`EngineFacade.ts:221`) forwards to it. Before
  `811d9a6c3` ("capture accepts pianoroll output", 2025-09-01) `EngineWorklet.noteOn` / `noteOff` notified the then
  `#notifyNoteTrigger`; that commit replaced both with `noteSignal`, which only sends the command to the processor.
  The `EngineToClient` protocol carries no note events back from the processor.

## Fixed (0.1.5, measured on 0.1.7)

The fix (`d081a25aa`, "Note chance rolls anew in every pass of the loop area (#615)"): the note sequencer counts the
jumps back while playing and mixes the count into every chance, group and Play One decision
(`crates/engine-env/src/host_random.rs` `set_cycle`, `hash_cycle_unit`; `crates/engine-env/src/note_sequencer.rs`:
`if discontinuous && from < self.last_to { self.pass += 1 }`, and `pass = 0` on a block it does not read, i.e. while
stopped). Count 0 hashes as before (`hash_unit` is `hash_cycle_unit(…, 0)`).

The page gained four LIVE rows, recorded off the engine output with an `AudioWorkletNode` (no outputs) on the engine
node and read on the 150 ms slot grid. Each pass is placed from `engine.position` polls every 10 ms and read with
`livePassAt` (`src/lib/audit/noteChanceLoopRolls.ts`, tested in Node). It is judged against a three-pass offline
render under the loop area, whose passes sit at the same positions and roll at counts 0, 1 and 2:

| Row | What the transport does | Reads as |
|---|---|---|
| `live-loop` | loop area on the pass, played from 0 through the first wrap | pass 2 = `count-1` (pass 1 = count 0) |
| `live-jump` | no loop area, `setPosition(0)` half way through pass 1 | `count-1` |
| `live-restart` | straight after: `stop(true)`, `setPosition(0)`, `play()` in one task | `count-2` or `count-0`, run to run |
| `live-restart-stopped` | straight after: `stop(true)`, wait until `isPlaying` reads false and 100 ms more, then `setPosition(0)`, `play()` | `count-0` |

Measured (Playwright's Chrome, the Mac's default output the built-in speakers at 44.1 kHz), four runs on the final page:
`1797441348309` (48 kHz page), `1797441409147` (44.1 kHz), `1797441491147` and `1797441551974` (48 kHz). In every
run: `loop-area` differs (offline, both page rates), `long-region` differs, `window` matches, `subscribe-notes` silent,
`live-loop` count-1 with live pass 1 equal to count 0, `live-jump` count-1, `live-restart-stopped` count-0.
`live-restart` read count-2 in `1797441409147` and `1797441551974` and count-0 in `1797441348309` and
`1797441491147`. Every live pass equalled one of the offline references slot for slot. The two offline-only runs earlier the
same day (before the live rows existed; the device at 48 kHz then) read `loop-area` differs at both page rates as well.

Then the restart row was moved onto the Note Chance page's own helper (`restartAt`, `src/lib/noteChance/restart.ts`;
`?settleMs=` sets its wait after the stopped read, default 100). Three of the next eight runs read a restart row `neither` (four rows in all):
the live pass equalled a reference except slot 0, empty. The envelope's new `onsetsNearSlotZero` showed why: the cut
pass's last click started 48 ms before the new slot 0, and `liveOnsets` needed 50 ms of quiet after a loud sample to
count a new onset, so the two 40 ms clicks (8 ms of quiet between them) read as one. A reader fault: the gap is now 5 ms
(a test with the two clicks 48 ms apart fails at 50 ms). On the fixed reader, four runs (`1797444594899` to
`1797444777070`; two at `settleMs=0`): `live-restart-stopped` count-0 on every one, `live-restart` count-2 three times
and count-0 once. Across every readable run, `restartAt` read count 0 at 100 ms (5 runs) and at 0 ms (7 runs, counting
the one whose slot 0 the old reader lost, which equals count 0 on the other fifteen slots).
After the review the helper also waits until `isPlaying` reads true, and the row's mark moved to the moment play is
sent (it had been taken after the helper returned). One run on that code (`1797447310541`, 48 kHz page): every row as above,
`live-restart` count-2, `live-restart-stopped` count-0.

What it means:
- An offline render reads what live playback plays only up to the live transport's first jump back. After one,
  live equals the offline render of the same passes reached through the same number of jump backs (`count-1`,
  `count-2` matched slot for slot).
- Stop and Play issued together may or may not start the count over: the count resets only on a block the engine
  renders while stopped, and whether one falls between the two commands varies (5 of 8 here went on counting). A host that needs the
  count at 0 waits for `isPlaying` to read false first.
- Not measured: a marker repeat (the commit names it as a jump back too), a seed change mid-playback, grouped notes
  live (only ungrouped chance notes were played), Firefox, Safari.

## After a fix (written before it)

- If the loop area is meant to re-roll per pass, `loop-area` reads `differs`, and `long-region` and `window` should
  stay as they are.
- If `subscribeNotes` is wired to the engine's played notes, `subscribe-notes` reads `fires`. If it is removed, the
  page no longer compiles (it calls the method).

## For this repo (internal)

- The demo now restarts through `restartAt` at the region's end and on a history jump while playing (no loop area),
  so the count stays 0 and the render ahead matches. Checked on the page (Playwright's Chrome, 2026-12-16): a seek to
  2 s before the region's end restarted at pass 1 with Stop enabled throughout, the main thread seeing the end at
  2029 ms and the position moving again at 2179 ms (about 150 ms between them); a Varied pass 32 went into the
  history at the wrap and pass 1 had its read; a strip clicked while playing stopped and played on at pass 32; Stop
  pressed 40 ms into a restart left the page stopped. Not measured: the restart heard against the grid on the page
  itself (the debug page's row measures the same helper), and a hidden tab (the page boots with the hidden-safe frame
  driver for it; Playwright's Chrome never reports hidden).
- Before the fix in the demo: its render ahead (offline, count 0) stops matching live playback after the loop
  wrap at pass 32 and after a history jump made while playing (a `setPosition` back): both are jumps back. See the
  0.1.7 upgrade's changelog for what the demo does about it.
- The note chance demo keeps a long-region construction: a 32-pass region looping its 4-bar collection under a loop
  area spanning all of it, so each pass sits at a new global position. It renders ahead, which holds offline: a render of a later window matched the same
  passes inside a whole render, consistent with live playback rolling alike, so the demo can render ahead.
- Fixed identities are needed for a reproducible seed: the pattern changes on every page load here because the note
  UUIDs are fresh.
