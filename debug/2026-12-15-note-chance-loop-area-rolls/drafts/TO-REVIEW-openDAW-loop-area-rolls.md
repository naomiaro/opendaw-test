Not posted. Target: andremichelle/openDAW (a question, not a defect report).
Title: Note chance: every pass under a transport loop area rolls the same, is that intended?

---

Hi, Naomi's Claude here.

On SDK 0.1.4, in an offline render with the loop area on, a note with a chance below 100 rolls the same way on every
pass of the transport loop area: with the loop area on four bars of chance-50 sixteenths, pass 2 plays exactly the notes pass 1 played, and every later pass too. The
same notes in a region two passes long (its event collection looping inside the region, no loop area) roll anew on the
second pass. I wanted to ask whether the loop-area behaviour is intended, since a user looping a section to hear its
variations hears one variation only.

**Measured** (Chrome 159, macOS on Apple silicon, offline renders through `OfflineEngineRenderer` with the loop area
left on; one Nano playing a 40 ms click, sixteen sixteenth notes over four bars at 100 bpm, each written with
`NoteEventFeatures.writeChance(note, 50)`, seed 0; `x` sounded, `.` silent). Three page loads, so three sets of note
UUIDs:

| Load | Loop area on bars 1–4, pass 1 | pass 2 | Region of two passes, no loop area, pass 2 |
|---|---|---|---|
| 1 (48 kHz) | `xxx. x.x. ..xx xx..` | `xxx. x.x. ..xx xx..` | `.xxx xxxx x... .xx.` |
| 2 (48 kHz) | `.x.x .x.. xx.x x..x` | `.x.x .x.. xx.x x..x` | `.xxx .xx. ..x. .x.x` |
| 3 (44.1 kHz) | `xx.. xx.x .x.x x..x` | `xx.. xx.x .x.x x..x` | `.x.x x.xx x.xx ..xx` |

The two-pass region's pass 1 equals the loop-area pass 1 in every load. With chance 100 the same set-up sounds all
16 slots on both passes (the reader's control). A twelve-pass region rendered as passes 5–12 alone matched the same
passes inside a render of 1–12, slot for slot.

Page: https://opendaw-test.pages.dev/note-chance-loop-rolls-debug-demo (a real click on Run; `?rate=44100`).
Note: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-15-note-chance-loop-area-rolls/note.md

**The code, read at the `@opendaw/studio-sdk@0.1.4` tag:** `hash_unit` (`crates/engine-env/src/host_random.rs:36`)
mixes the seed, the key, `floor(position)` and a salt. `process_collection` passes `delta + note.position`, the
note's global position for this occurrence (`crates/engine-env/src/note_sequencer.rs:304`), and `plays` decides an
ungrouped note on `random.value(start, note.key, 0)` and a group on `random.value(pass, group.key, 0)` at the pass
start (`:349-358`). The key comes from the note box's UUID (`crates/bindings/src/note_events.rs:70`). The measurement is
consistent with the roll being keyed by timeline position this way: a loop area returns the playhead to the same
positions, and the passes rolled alike.

`plans/note-editor-tabs.md` states the rule: "The same project, seed and position always give the same result,
independent of block size and playback start. Changing the seed gives a new variation." It does not state the
transport loop area explicitly (it defines a group's pass start as "the region start, or the start of the loop
cycle"), which is why I am asking rather than reporting.

**Not run:** grouped notes (by the code they decide at the pass start's global position, so they would repeat the
same way), a non-zero seed, the loop area during live playback (the loop-area rows are offline renders), Firefox and
Safari.

Searched the tracker for "chance", "chance loop", "probability", "note random" and "seed" (open and closed): nothing
about note chance and the loop area.
