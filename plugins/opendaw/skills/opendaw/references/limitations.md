# SDK limitations: by-design behaviours to work around

SDK behaviours that are not defects and are not expected to change, each with what it costs an app and the
workaround. Read the matching entry before debugging a symptom as an SDK bug or drafting an upstream issue:
an entry here is a behaviour the SDK chose. Full write-ups (evidence, measurements, the reasoning for not filing)
are linked in [References](#references). Browser behaviours live in `vendor-issues.md`.

## A hidden page's view of the engine stands still

**Behaviour.** The engine's state reaches the main thread through one `AnimationFrame.add(() => reader.tryRead())`
in `EngineWorklet`, and `AnimationFrame` (`@opendaw/lib-dom`) runs on whatever owner the app passed to
`AnimationFrame.start(owner)`, normally `window`, i.e. `requestAnimationFrame`. Chrome stops animation frames for
a hidden document and for a fully covered window. While hidden, `engine.position`, `isPlaying`, `isRecording`,
`isCountingIn`, meters, and every callback that waits on them do not move; they catch up on the first frame after
the page is visible again (~100 ms). (upstream: packages/studio/core/src/EngineWorklet.ts,
packages/lib/dom/src/frames.ts at the 0.0.192 tag)

**Not a defect.** The engine keeps rendering on the audio thread, and the recorder does not depend on frames: a
take hidden at its start, middle or stop finalizes whole, ending on the engine's stop anchor. What freezes is the
page's VIEW of the engine and anything the page does on that view.

**Where it bites.**
- A harness or page that polls `engine.position`, `isRecording` or a take count against a deadline reads a hidden
  page as hung, and fails a run the recorder completed.
- A stop that waits on the engine's flags runs long by the hidden span.
- Browser automation with an occluded window looks like a frozen transport (`document.visibilityState` reads
  `"hidden"`). Check visibility first; resizing does not reliably unhide a fully covered window.
- A page-level `alert()` blocks frames and worker messages alike; nothing helps there, and nothing needs to:
  finalization waits for the dialog.

**Workaround (opt-in).** The app owns the frame loop, so it can pass `AnimationFrame.start` an owner whose
`requestAnimationFrame` uses real frames while visible and a worker timer while hidden. Worker timers keep running
in a hidden page; `AnimationFrame` skips a frame less than 16 ms after the last one, so tick at 20 ms or more.
A refinement: tick only while the transport plays, records or counts in (plus a short grace after a transport
request), and stop the timer when idle.

```ts
import { AnimationFrame } from "@opendaw/lib-dom";

// Call once at boot instead of AnimationFrame.start(window).
export function startHiddenSafeFrames(isActive: () => boolean): void {
  const source = "onmessage = (e) => setTimeout(() => postMessage(0), e.data)";
  const worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
  let callback: FrameRequestCallback | null = null;
  let rafId = 0;
  const viaWorker = () => worker.postMessage(isActive() ? 20 : 250);
  worker.onmessage = () => {
    const run = callback;
    callback = null;
    run?.(performance.now());
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && rafId !== 0) {
      window.cancelAnimationFrame(rafId); // a pending rAF would not fire until the page is visible again
      rafId = 0;
      viaWorker();
    }
  });
  const owner = {
    requestAnimationFrame(next: FrameRequestCallback): number {
      callback = next;
      if (document.visibilityState === "hidden") {
        viaWorker();
        return -1;
      }
      rafId = window.requestAnimationFrame((time) => {
        rafId = 0;
        const run = callback;
        callback = null;
        run?.(time);
      });
      return rafId;
    },
    cancelAnimationFrame(): void {
      callback = null;
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      rafId = 0;
    },
  };
  AnimationFrame.start(owner as unknown as WindowProxy);
}

// startHiddenSafeFrames(() => engine.isPlaying.getValue() || engine.isRecording.getValue()
//   || engine.isCountingIn.getValue());
```

Measured with such a driver: a 4.7 s hide with a longest frame gap of 0.64 s and the position never frozen.
Without one, judge a frozen view on a hidden page as the view, never as a recorder defect, and keep test windows
uncovered.
(measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-10-21-hidden-page-recording/note.md)

## Any adapter write while playing suspends that lane's automation until Pause or Stop

**Behaviour.** Every `Project` starts `AutomationSuspension`, which reads no preference. It listens to
`parameterFieldAdapters.subscribeWrites`, whose only source is `AutomatableParameterFieldAdapter.setValueAt`
(`setValue`, `setUnitValue`, `setPrintValue` and `reset` go through it; writing the value the field already holds
notifies nothing). On the first such write to a parameter
that has an automation lane while `engine.isPlaying` is true, it calls `engine.suspendAutomation(laneUuid)`. The
engine then ignores the lane's curve and plays the parameter's own field (modulation still applies). The engine
clears every suspension only on pause, stop and `stopRecording`; a suspension sent while stopped is refused.
(upstream: packages/studio/core/src/project/AutomationSuspension.ts,
packages/studio/adapters/src/AutomatableParameterFieldAdapter.ts; upstream crate: crates/engine/src/lib.rs,
crates/engine/src/param_automation.rs)

**Not a defect.** It is the SDK's manual-override design: a hand or a MIDI controller on an automated parameter
takes over from the curve for as long as the transport runs.

**Where it bites.**
- A host with its own override layer (for example: turn the lane off for a gesture, write through the adapter,
  turn the lane back on at release). If the release comes before the transport stops, the lane stays suspended
  and the field plays instead of the curve until Pause or Stop.
- Toggling the lane's `TrackBox.enabled` off and on does NOT lift it: the suspension is keyed by the lane's uuid,
  outside the curve's state.
- The `recording.automationEnabled` preference turns off automation RECORDING only, not this.

**Workaround.** When the host owns the override, write the parameter's FIELD instead of going through the
adapter. That is `setUnitValue` without the write notification, so nothing is suspended; the field still syncs to
the engine like any box write. Keep using the adapter for writes that should take over from the curve.

```ts
import type { unitValue } from "@opendaw/lib-std";
import type { AutomatableParameterFieldAdapter } from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";

export function writeWithoutTakeover(project: Project, parameter: AutomatableParameterFieldAdapter<number>, unit: unitValue): void {
  // valueMapping.y maps a unit value (0..1) to the field's value; the field does not clamp, the mapping does
  project.editing.modify(() => parameter.field.setValue(parameter.valueMapping.y(unit)));
}
```

Measured: an adapter write during playback took an automated volume lane from −19.8 dB to silent for the rest of
the pass. (measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-11-09-frame-clock-consumers/note.md)

## References

| Entry | Write-up |
|---|---|
| A hidden page's view of the engine stands still | https://github.com/naomiaro/opendaw-test/blob/main/docs/known-sdk-limitations.md#the-engines-main-thread-view-runs-on-animation-frames-so-a-hidden-pages-view-stands-still |
| Adapter writes while playing suspend the lane | https://github.com/naomiaro/opendaw-test/blob/main/docs/known-sdk-limitations.md#any-adapter-write-while-the-transport-plays-suspends-the-lane-until-pause-or-stop-with-no-way-to-opt-out |

Neither entry has a tracker issue: both are decisions not to file. Related vendor entry: Chrome's animation frames
stop for a hidden or covered window
(https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chrome--animation-frames-stop-for-a-hidden-document-and-a-fully-covered-window).
