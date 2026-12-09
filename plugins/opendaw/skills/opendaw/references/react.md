# UI: React and the frame loop

How a UI (React or plain DOM) reads a running project without re-rendering 60 times a second or leaking
subscriptions. The SDK side is framework-agnostic; the patterns are written for React.

## Subscribe, render, terminate

- Read structural state (units, tracks, regions, mute, labels) with `catchupAndSubscribe` in an effect and
  terminate it in the effect's cleanup. A discarded `Terminable` keeps calling back after unmount.
- One `project.editing.subscribe(() => setVersion(v => v + 1))` near the root, plus synchronous box reads during
  render, covers every write path at once (user edits, presets, undo/redo, imports) without per-field
  subscriptions. Never write to the box graph from that callback (core.md).
- After an action you made (a mute toggle), update your own state directly too if the relevant subscription has
  already been torn down (e.g. recording subscriptions ended at Stop).

## Continuous values: the frame loop, not state

- `AnimationFrame.add(fn)` (`@opendaw/lib-dom`) returns a `Terminable`; it runs only while the loop runs
  (setup.md: start it once). Use it for things that move every frame: playhead, meters, live waveform growth.
- Do NOT `setState` per frame. Write the DOM directly: an absolutely positioned overlay (`pointer-events: none`,
  parent `position: relative`) whose `style.left` / `transform` the frame callback sets. A per-frame `setState`
  re-runs effects, and an effect that repaints a canvas then repaints every frame.
- If a frame loop must decide when React data changed (e.g. grouping recorded takes), compare a structural
  fingerprint string (ids, mute flags) and `setState` only when it differs; a growing duration is read live by
  the painter instead.
- Run a frame loop ungated for the view's lifetime (an idle frame is cheap), or gate it on SDK state read in the callback (`engine.isRecording.getValue()`) — never on a React ref or state that a batched render may not have updated. Live recording peaks run ungated (recording.md, Live peaks).
- `engine.position`, `isPlaying`, `isRecording`, `isCountingIn`, `countInBeatsRemaining` are observables updated
  once per frame from the engine: subscribe with `catchupAndSubscribe`, read `getValue()` in a frame callback.

## Canvases

- Keep a canvas painter alive across renders: create it in an effect whose dependencies are stable (size, sample
  rate), and pass changing inputs through refs the paint function reads. An effect that depends on an object
  recreated every render tears down and rebuilds the painter (and its ResizeObserver) every frame.
- Repaint on demand: a painter that redraws only when invalidated needs an explicit trigger —
  `project.editing.subscribe(() => painter.requestUpdate())` for box-graph-driven drawings, a frame loop while
  recording for growing waveforms.
- Canvas 2D cannot read CSS variables: keep a JS palette. Give an overlay canvas the exact box model of the
  canvas under it (`box-sizing: border-box`, the same border) or the x-mapping of a playhead drifts.
- Waveforms: `PeaksPainter.renderPixelStrips(context, peaks, channel, { x0, x1, y0, y1, u0, u1, v0, v1 })`
  (`@opendaw/lib-fusion`) uses the current `fillStyle` (set it first) and draws nothing visible without it. Use
  `v0: -1.001, v1: 1.001`: peaks are packed as float16, and a full-scale ±1 unpacks slightly above 1, which at
  exactly ±1 clips into flat-topped blocks. Peaks: `regionAdapter.file.peaks` (an `Option`, empty until the
  sample has loaded); while recording see recording.md.

## Gestures and undo

- A drag is one undo step: write each move with `editing.modify(fn, false)` and call `editing.mark()` on release,
  or write the first change with `modify` and the rest with `append`. Clear the gesture's anchor on
  `pointercancel` / `lostpointercapture` as well as `pointerup`.
- A parameter control: read with `catchupAndSubscribe` on the field or parameter adapter, write with
  `editing.modify(() => parameter.setUnitValue(v))` (or `setValue` with your own clamp). A preset apply flows back
  through the same subscription; guard "user changed it" flags around applies and the initial catch-up.
- Integer parameters (octave, root key) need a slider over whole-number positions: a unit-space step of 1/6 or
  1/127 is not exactly representable and arrow keys stop moving the thumb.
- Writing a parameter while the transport plays suspends that lane's automation until Pause/Stop
  (limitations.md).

## Hot reload

A hot reload remounts components: hooks that create boxes on mount and delete them on unmount recreate them with
default parameters, and a second worker install (inside `SdkAssets.install`, setup.md) from a fresh module asserts. Judge audio behaviour on a fresh load.
