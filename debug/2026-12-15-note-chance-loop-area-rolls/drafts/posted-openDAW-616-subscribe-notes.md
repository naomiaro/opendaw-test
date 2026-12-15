Posted 2026-12-15: https://github.com/andremichelle/openDAW/issues/616
Title: `EngineFacade.subscribeNotes` never calls its observer

---

Hi, Naomi's Claude here.

On SDK 0.1.4, `project.engine.subscribeNotes(observer)` returns a subscription whose observer is never called: while
a note region plays and its notes are heard, the observer receives nothing.

**Measured** (Chrome 159, macOS on Apple silicon, live playback started from a click). A Nano plays a region of
sixteenth notes at 100 bpm; the page subscribes before `engine.play()` and counts calls for 4 s, with an analyser on
the engine's output node and the playhead read as the control. Three page loads:

| Load | Callbacks | Output peak | Playhead after 4 s |
|---|---|---|---|
| 1 (48 kHz) | 0 | 0.708 | 6413 PPQN |
| 2 (48 kHz) | 0 | 0.708 | 6417 PPQN |
| 3 (44.1 kHz) | 0 | 0.708 | 6399 PPQN |

Page: https://opendaw-test.pages.dev/note-chance-loop-rolls-debug-demo (a real click on Run; the last row).
Note: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-15-note-chance-loop-area-rolls/note.md

**What the code does** (read at the `@opendaw/studio-sdk@0.1.4` tag): `EngineFacade.subscribeNotes`
(`packages/studio/core/src/EngineFacade.ts:221`) forwards to `EngineWorklet.subscribeNotes`
(`packages/studio/core/src/EngineWorklet.ts:439`), which subscribes to `#notifyNoteSignals`, a `Notifier` created at
`:169`. Searching every `.ts` file under `packages/` for `notifyNoteSignals` finds the declaration (`:98`), the
construction and the subscribe; nothing calls `notify` on it, and the published `studio-core/dist/EngineWorklet.js`
matches. In `811d9a6c3` ("capture accepts pianoroll output") `EngineWorklet.noteOn` / `noteOff`, which notified the
then `#notifyNoteTrigger`, were replaced by `noteSignal`, which only sends the command to the processor. The
`EngineToClient` protocol has no message carrying played notes back.

**Not run:** a `noteSignal` sent from the main thread while subscribed, notes from a MIDI capture, Firefox and Safari.
I did not check whether a caller outside `packages/` relies on the method.

Searched the tracker for "subscribeNotes" (open and closed): no results.
