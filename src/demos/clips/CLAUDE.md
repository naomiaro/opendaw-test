# Clips Demos

SDK rules: read `plugins/opendaw/skills/opendaw/references/clips.md` first (building an `AudioClipBox`, only
`triggerMode.loop` is read, launch/stop and their uuid kinds, `stop(reset)`, the per-track quantization grid,
`subscribeClipNotification` payloads and partial catchup, one clip per track and takeover, cascade delete,
converting playing clips to regions), plus `references/setup.md` (AudioContext: `scheduleClipPlay` does not
resume a suspended context) and `references/playback.md` (region geometry, `waveformOffset`). This file keeps
what is specific to the jam / arrangement demo.

### How the demo uses the SDK rules
- `scheduleClipPlay` does not resume the context in the SDK (measured:
  `skill-claims-debug-demo.html?row=clip-no-resume`, `debug/2026-12-08-skill-claims/note.md`). This page boots
  through `initializeOpenDAW`, which wraps the engine facade's `scheduleClipPlay` / `scheduleClipStop` to resume a
  context that is not running first, so `ClipGrid.tsx` calls them directly and the first gesture works. Measured
  on 0.0.192, Chrome, 44.1 kHz, a tap on the engine output (repo skill `/live-audio-probe`): with the context
  autoplay-blocked (a fresh origin in the user's Chrome; `localhost:5180` there and the Playwright Chrome start
  it running), a first real click on a cell is heard about 13 ms after the press (resumed 6 ms after it, the
  first sample 6 ms later), against 2–3 ms for a cell or scene launch on a running context. A first scene click
  and a first Enter or Space on a focused cell (emulated suspension in Playwright) are heard within about 20 ms.
  A context suspended after the first gesture, when the document's one-shot listener is gone, is resumed by
  the launch too (the wrapper checks on every call).
- `playArrangement()`, `stopTransport()` and `clearArrangement()` all call `stop(true)`, so no jam-mode clip
  keeps sounding under linear arrangement playback (a bare `stop()` while playing only pauses the sequencer).
- `useClipStates`' "waiting" state can span more than one bar before the engine confirms "sequencing" — the
  quantize grid follows the playing clip's duration on that track.
- Subscribe to clip notifications before the first launch ("waiting" is not replayed).
- Boot-failure rollback in `jamSetup.ts`: one `audioUnitBox.delete()` unwinds a stem's track, clips, event
  collections and the shared `AudioFileBox` when a later stem's fetch fails after earlier stems committed.
- Commit (`commit()` in `jam-arrangement-demo.tsx`) hand-builds one region per playing clip — `duration` =
  the fixed 4-bar `SECTION_PPQN`, `loopDuration` = `clip.bars * PPQN.Bar`, default Musical time base, a fresh
  `ValueEventCollectionBox`, `position` at the next open section boundary — mirroring the studio's clip
  context-menu **Convert to Region** applied to every playing clip at once.

### Raw stems need waveformOffset to skip the silent lead-in
The Cambridge-MT Dark Ride stems share a session start well before the first note: Drums/Bass/Guitars carry no
signal above the noise floor until ~9.7 s, Vox until ~24.6 s (measured: `AudioBuffer.getChannelData(0)` scan).
A clip or region from file offset 0 loops studio silence while the engine reports "playing"/"sequencing"
(measured: an analyser tap read the noise floor for clip AND committed-region playback until fixed). The demo
computes the content start once per stem with `findContentStart()` (`waveform.ts`, first sample past a 0.01
amplitude threshold), stores it on `JamTrack.contentStartSeconds`, and applies it as `waveformOffset` to every
launcher clip (`jamSetup.ts`), every committed region (`commit()`), and the waveform previews in
`ClipGrid.tsx` / `ArrangementPanel.tsx`, so what's drawn matches what plays. Chapter:
`documentation/05-samples-peaks-and-looping.md`.

### Gotchas hit during implementation
- `flatMap` over a `SortedSet` doesn't flatten (root CLAUDE.md) — region traversal in `ArrangementPanel.tsx`
  goes through `getAllAudioRegions()` / adapter `.values()`.
- `CanvasPainter` debounces; the arrangement panel's `editing.subscribe(() => painter.requestUpdate())` is what
  repaints region blocks after Commit — without it the canvas would only redraw on resize.
- The clip grid's per-frame progress bar reads `project.engine.position.getValue()` inside `AnimationFrame.add()`
  and writes `--progress` via `style.setProperty` — no `setState` in the frame loop.
