# Does stopping the transport during a take's finalization lose it?

SDK 0.0.192, Chrome (Playwright-launched), device at 44.1 kHz. Started 2026-12-08.

## Why

This repo's recording guide said never to call `engine.stop(true)` while takes finalize ("races finalization",
"loses takes"), and the opendaw skill carried it as a top rule. While writing the skill's recording reference the
source read otherwise: the engine's stop path pauses, closes the recording edge and the transport anchors, and
only then moves the playhead (`packages/studio/core-wasm/src/processor.ts`), and the SDK's own
`Project.restartRecording()` calls `stopRecording()` and then `stop(true)` at once
(`packages/studio/core/src/project/Project.ts`). A top rule needs a measurement, not a reading.

## Page

`stop-paths-debug-demo.html` (`src/demos/recording/stop-paths-debug-demo.ts`, unlisted), booted with the opendaw
skill's templates only. Every `getUserMedia` call is answered with a stream of a 440 Hz tone at 0.5 from the page's
own context. Per row: a fresh Tape, armed, `project.startRecording(false)`, 1.5 s, the take's loaders resolved from
`capture.recordedRegions()`, then one of three stops; then wait (15 s cap) for each loader and read its audio.
Rows (`?stop=`): `pause` = `project.stopRecording()`; `then-reset` = `stopRecording()` then `engine.stop(true)` in
the same task; `reset` = `engine.stop(true)` alone; `all` = the three in turn. A row reads `kept` when the loader is
`loaded`, the take lasts 1.3–1.8 s and its peak is over 0.3; `lost (…)` when the loader errors or times out or
there is no take.

## Results (2026-12-08, two runs)

| Row | Run 1 | Run 2 |
|---|---|---|
| pause | kept (1.564 s, peak 0.500) | kept (1.564 s, peak 0.500) |
| then-reset | kept (1.561 s, peak 0.500) | kept (1.561 s, peak 0.500) |
| reset | kept (1.558 s, peak 0.500) | kept (1.564 s, peak 0.500) |

One take per row, the regions still in the graph afterwards.

## Reading

Measured: on 0.0.192 none of the three stops loses a take; the take carries the input at full level and the length
recorded. The difference between them is the playhead only (read from the code): `stopRecording()` pauses where it
is, `stop(false)` returns to the playback start (with `playback.timestampEnabled`) or 0, `stop(true)` rewinds to 0 and
resets the devices. The repo's recording guide and the skill's rule are corrected.

Not provoked: a stop while the take's file is being written under storage pressure, a count-in stop, loop takes.
