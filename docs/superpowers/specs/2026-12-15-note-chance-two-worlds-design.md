# Note Chance demo: "Same loop, two worlds"

## Intent

A public demo page, built as a musical toy, for the note features the SDK added in 0.0.192: **chance**, **repeats**
(ratchets) and **groups** ("Play All" and "Play One"), all driven by a **seed**. No demo uses them yet (changelog
0.0.189 → 0.0.192, item 3). A visitor hears one drums-plus-bass loop in two worlds. **Written** plays every note on
every pass. **Varied** lets the dice decide on each pass. The visitor watches what the dice did, pass by pass.

The point to get across: this is how producers keep a loop alive (ghost notes that come and go, hat rolls, a fill that
turns up now and then, a bass line that ends differently), and because of the seed the randomness is repeatable: a
variation you like can be heard again exactly, and an export plays what you heard.

## Goals

- A playable toy: Play, flip Written / Varied while it plays, switch four named moves on and off, reroll the seed.
- Each move shows one SDK feature in a musical role, with a one-line "what this writes" naming the SDK call.
- What the page draws is what the engine played: read from an offline render of the live project, never predicted.
- A history of passes, so the variation can be seen to accumulate and a pass can be found again: clicking a strip
  jumps playback to that pass and restores its seed and moves (the user's decision, 2026-12-15).
- **Same seed, same variation, always** (the user's decision): across a page reload and across switching a move off
  and on. Every note box and group box the page creates has a fixed identity (Constraint 7).
- **Changes land on the next pass boundary** (the user's decision): a move, Written / Varied or a new seed clicked
  mid-pass is queued (its control shows "next pass") and written at the boundary, like launching a clip, so the grid
  never disagrees with what was heard.

## Non-goals

- Editing individual notes (no piano roll), saving patterns between visits, MIDI or audio export.
- Explaining the engine's hash: the page says "the seed decides", not how.
- Pre-showing future passes (possible later; see "Left to the builder").

## Anti-goals

- A grid that disagrees with what is heard. Drawing a prediction of the dice in TypeScript would do that silently
  the day the engine's rule changes; it is ruled out (Approaches).
- A page that feels like an audit: no verdict tables, no figures in milliseconds on the main surface.
- Variation that only exists in the first pass (see Constraint 1).

## Constraints (verified)

1. **Rolls are keyed by timeline position.** The engine decides an ungrouped note from `hash(seed, floor(global
   position), note key)` and a group once at its pass start (`crates/engine-env/src/host_random.rs:36`,
   `note_sequencer.rs:304` and `:349-358`, at the installed 0.1.4 tag's checkout). A transport loop area that
   repeats the same 4 bars reaches the same positions every pass, so **every pass rolls identically** (read from the
   code; measured as the first build step, below). Passes vary only when the content repeats further along the
   timeline: a long region looping its event collection (`loopDuration` shorter than `duration`).
   → The project holds one region per instrument, **32 passes long** (4-bar loop × 32 = 128 bars, about 5 min at
   100 BPM), looping its 4-bar collection. The transport loop area spans all 128 bars, so after 32 passes the
   sequence repeats exactly (stated on the page: "the seed's 32 passes, then again").
2. **The engine's note notifier never fires.** `EngineFacade.subscribeNotes` subscribes to a notifier nothing
   notifies since `811d9a6c3` (Sep 2025); even if it did, it carries no position or pass. So the page learns what
   played from audio. (A possible upstream question, to be measured and filed separately through `/sdk-issue`, not
   part of this work.)
3. **The engine's rolls don't depend on the block size or the start position** (engine tests
   `chance_ignores_block_size_and_playback_start`, `layers_pulling_identical_windows_resolve_chance_identically`), so
   an offline render of passes k…k+n matches the live playback of those passes. Measured as part of the build (below).
4. Writes go through `NoteEventFeatures` (`writeChance`, `writePlayCount`, `writePlayCurve`, `writeRepeatLength`,
   `writeVelocityFade`, `group(notes, mode)`, `ungroup`, `clearRandom`) inside `editing.modify`; the deprecated
   `NoteEventBox.chance / playCount / playCurve` fields throw on write. Notes are created with
   `project.api.createNoteEvent` or the collection adapter's `createEvent`, and deleted with `box.delete()` (skill
   `references/midi.md`).
5. Seed: `TimelineBox.seed` (`Int32Field`), reached through `project.timelineBox` inside `editing.modify`.
6. **A roll is also keyed by the note box's identity.** `crates/bindings/src/note_events.rs:70`:
   `event.key = fold_uuid(&note_uuid)`; a group's chance and its Play One winner are keyed by the group box's UUID
   (`:76`). Fresh boxes get random UUIDs, so the same seed would roll differently after a reload or a toggle.
7. → **Fixed identities.** Every pattern note, move note and group box is created with a UUID derived from a fixed
   name (e.g. `"note-chance:snare:ghost:2"`), so the same seed plays the same variation every time. A Node test pins
   that a reload (a fresh graph built twice) and a toggle off and on give the same UUIDs. How to give a group box a
   fixed UUID is the builder's to find (`NoteEventFeatures.group` may create its own; read
   `packages/studio/adapters/src/timeline/event/NoteEventFeatures.ts` at the 0.1.4 tag); creating a note by hand
   with a fixed UUID must still go through the same feature writes `createEvent` does.
8. **Boundary writes.** Queued changes are written in one `editing.modify` as the playhead crosses a pass boundary
   (seen from `AnimationFrame`), so a write lands a few tens of milliseconds into the new pass. Rule that makes this
   safe: **no move and no random note sits in the first sixteenth of a pass** (the kick on beat 1 is always written).
   The builder measures, on the M-page or in the browser check, that a change queued in pass n is heard complete from
   pass n+1.
9. Repo rules apply: boot through `initializeOpenDAW`, the console design language (`docs/design/…`), adding a new
   demo (root CLAUDE.md, "Adding a New Demo"), master Maximizer removed on the render copy (`mutateCopy`), real-click
   Play in browser checks, audio verified by output.

## What the visitor sees (layout C, chosen from mockups)

```
[▶ Play]  [ Written | Varied ]   seed 4711 ⟳          pass 7 of 32
[Ghost notes] [Hat rolls] [Fill] [Alternates]     ← toggles, each with a one-line "writes: NoteEventFeatures.…"

Kick  ■ · · · · · · · ■ · · · · · · · ■ · · · · · ■ · ■ …   ← the current pass, 4 bars, playhead
Snare · · · · ■ · · ◌ · · · · ■ · · ░ …                       ■ played  ◌ skipped  ▥ ratchet burst
Hat   ■ · ■ · ■ · ▥ · …                                      cyan = Play One pick   violet = fill group
Bass  ■ · · ■ · · ■ · ■ …                   ◌◌◌ ← the two other options of a Play One slot

last passes (newest on top), thin strips:
pass 7  ─ ▪ ▪ ░ ▪ …
pass 6  ─ ▪ ◌ ▪ …
…  (eight strips, each labelled with its seed)
```

- **Written**: all moves off at once. Nothing is random then, so the grid draws the written pattern directly (no
  render) and Written passes do not enter the history. The move toggles remember
  their state, so flipping back to **Varied** restores them.
- **Varied**: the moves apply. The grid repaints at each pass boundary from the render.
- Each strip shows every row, compressed, labelled with its **pass number, seed and the moves that were on**.
  Clicking a strip moves the transport to the start of that pass and restores its seed and moves (written at once,
  since a jump starts a fresh pass). Because identities are fixed, the replay is exact.
- Seed: a number field plus ⟳ (a random new seed), queued to the next pass boundary like any change.

## The loop (my call; the builder may retune the notes by ear)

- 4 bars, 4/4, **100 BPM**, sixteenth grid.
- Drums: three **Nano** samplers from `public/audio/90sSamplePack` (Kick, Snare, Hats; exact files chosen by ear,
  short ones as `drum-scheduling-demo` does). Bass: the **Vaporisateur** synth (as on the MIDI Effects page), a
  simple root-and-fifth line.
- Written pattern: kick on 1 and 3 plus a pickup, snare on 2 and 4, closed hats on eighths, bass on a syncopated
  eighth figure.

## The four moves (my call on the values)

| Move | Notes it touches | What it writes |
|---|---|---|
| **Ghost notes** | adds quiet snares (velocity ~0.3) on a few off-sixteenths and two bass pickups | `writeChance(note, 40)` |
| **Hat rolls** | two or three existing hats per bar 2 and 4 | `writePlayCount` 3–6, `writePlayCurve` (accelerating), `writeRepeatLength`, `writeVelocityFade` (swell) |
| **Fill** | adds a snare/kick fill over beat 4 of bar 4 | the fill's notes in one `group(notes, PlayAll)` with group chance 35 |
| **Alternates** | the last bass note of bars 2 and 4 | three notes at one position (root, fifth, octave) in one `group(notes, PlayOne)` |

- A move that adds notes (Ghost, Fill, Alternates' two extra notes) creates them when switched on and deletes them
  (`box.delete()`) when switched off. A move that changes existing notes (Hat rolls) clears with `clearRandom`.
- One `editing.modify` per toggle, so each is one undo step. Written / Varied is one step too.
- Moves live in pure functions over the region's collection (`moves.ts`), testable against the real box graph in
  Node (`src/lib/testing/boxGraphFixtures.ts`).
- The pattern lives in the region's 4-bar collection, so a move applies to all 32 passes at once.

## How the page knows what played (Approach 1, chosen)

1. **Render.** When a change is written at a boundary (a move, Varied, the seed) and as playback approaches the end of what is
   rendered, render the **next 8 passes** from the current pass (`renderOfflineSlice` with `startPositionPpqn`,
   `keepLoopEnabled`, `mutateCopy` dropping the master Maximizer), **one stem per instrument** (`ExportConfiguration.stems`,
   keyed by audio unit, as `rangeExport.ts` does). Coalesce requests with the existing `RenderScheduler`
   (`src/lib/midiEffects/renderScheduler.ts`).
2. **Read.** For each written or added note slot, decide from its stem: sounded or not (`detectOnsets` near the slot,
   gated against the stem's noise floor, root CLAUDE.md's note on `detectOnsets`); for a ratchet, the number of hits
   in its span; for a Play One slot, which of its three known pitches sounded (a small pitch estimate on the bass
   stem, choosing the nearest of the three). Output: per pass, per slot, `played | skipped | burst(n) | pick(pitch)`.
   The reader is a pure function over `Float32Array`s, tested in Node on synthetic stems.
3. **Show.** The current pass comes from the live transport position (written from `AnimationFrame`, no per-frame
   React state). The grid draws the read row for that pass; the history keeps the last eight read passes. Until a
   render arrives the grid shows the written pattern dimmed, with a "rolling the dice…" status.

## Approaches considered

1. **Render ahead offline and read the stems (chosen).** What's drawn is what the engine played; reuses the
   offline-render and scheduler code. Costs a render per change (expected one to two seconds for 8 passes × 4 bars ×
   4 stems), so the grid catches up a moment after a click, and the bass pick needs a pitch estimate.
2. **Re-create the dice in TypeScript.** Instant, but copies engine internals outside the SDK's API (the hash, the
   Play One winner) that can change silently, and breaks the repo's verify-by-output rule. Rejected.
3. **Detect hits live from the audio while it plays.** No render, but fragile on a busy mix and cannot show a pass
   before it is heard. Rejected.

## Measured before building the page

Steps for an unlisted debug page or a test, done first, because the design rests on them:

- **M1:** A 4-bar region whose notes have chance 50, under a transport loop area of those 4 bars: two offline
  renders of passes 1 and 2 must play the same notes (confirms Constraint 1). The same notes in a 32-pass region:
  passes must differ.
- **M2:** An offline render of passes 5–12 matches the same passes inside a render of 1–12 (Constraint 3 on this
  repo's render path).
- If M1 reads differently (the passes vary under a loop area), the long-region construction is unnecessary: simplify
  to a 4-bar region under the loop area, and record the finding in the note.
- **M1 is also a possible upstream question** (the user's request, 2026-12-15): many tools roll again on every pass
  of a loop, so identical rolls under a transport loop area may surprise SDK users. M1 is built per `/sdk-issue`: an
  unlisted self-classifying page (offline renders plus a live pass, real click), a new dated folder
  `debug/2026-12-15-note-chance-loop-area-rolls/` with its `note.md`, and, if confirmed, a draft question
  (`drafts/TO-REVIEW-…md`, "is this intended?", no suggested fix) for the user's read. The demo does not wait on the
  answer: the long-region construction works either way. `EngineFacade.subscribeNotes` (Constraint 2) can be
  measured on the same page and asked about in the same pass, as a separate draft.

## Testing

- Node, real box graph: each move writes and clears exactly its boxes (chance box, repeat box, group box), Written
  clears all, toggling twice leaves the graph as it was, the seed write lands on `TimelineBox.seed`.
- Node: fixed identities: two fresh graphs built the same way, and a move toggled off and on, give the same note and
  group UUIDs. The boundary queue (a pure state machine: queued changes, the pass they apply from, a strip's restore
  set) is tested without a transport.
- Node: the stem reader on synthetic stems (a slot present / absent, a burst of n, a pick among three pitches, noise
  only).
- DOM (jsdom, `domSetup`): toggles and the Written / Varied switch call the right writes; the grid draws a read pass;
  break the component on purpose and watch the test fail (root CLAUDE.md).
- Browser: real click on Play; verify by the output signal that Varied differs from Written and that passes differ;
  the drawn pass matches what a live tap of the stems hears for at least one pass of each move.

## Files (expected)

- `note-chance-demo.html`, `src/demos/midi/note-chance-demo.tsx` (category `midi`, next to MIDI Effects).
- `src/lib/noteChance/` — `pattern.ts` (written loop), `moves.ts`, `readPasses.ts` (stem reader), `renderPasses.ts`.
- Build entry, index card, sitemap, OG image, README row (Adding a New Demo).
- `src/demos/midi/CLAUDE.md`: a line on the page and Constraint 1.

## Left to the builder

- Exact samples, pitches, velocities and move values (tune by ear; keep the table's intent).
- Render window size (8 passes) and when to render the next window.
- Grid drawing (DOM or canvas), following the console design language.
- Whether the history also shows the next pass before it plays (cheap once rendered; off by default).
