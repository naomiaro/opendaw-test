# Automation Demos — Repo Notes

SDK rules: read the opendaw skill first —
`plugins/opendaw/skills/opendaw/references/automation.md` (parameter adapters and unit values, lanes,
`createTrackRegion` seed and overlap resolution, event rules, curves, latch recording, suspension,
following the heard value), `time-pitch.md` (tempo map, tempo events, signature track),
`effects.md` (device parameter ranges and the box → adapter → processor layers). This file keeps what
is specific to this repo: its demos, helpers, measurements and debug pages.

## Parameter ranges: audit all three layers
To verify a device parameter's range, read the schema (box), the adapter (`ValueMapping`) and the
processor (how the value is consumed); the 0.0.115 audit found the per-device gotchas now tabled in the
skill's effects.md (Delay vs Tidal fraction tables, Crusher's inverted `crush`, Dattorro `preDelay` in ms).

## Suspension after Stop (openDAW#537, fixed)
After Stop, `isPlaying` reads true until a frame tick reads a state the engine wrote after stopping
(measured 20–38 ms unthrottled, 64–83 ms at 24 ticks/s); a write in that gap still sends a suspension,
which the stopped engine now refuses. Repro `automation-suspended-after-stop-debug-demo.html` (reads
FIXED), note `debug/2026-11-09-frame-clock-consumers/note.md`. No opt-out:
`docs/known-sdk-limitations.md`.

## Live Automation Recording (`live-automation-recording-demo.tsx`)
SDK behaviour of the recorder (lane on demand, hold-then-step, simplifier, loop wrap, `loopOffset` from
overdub trims): automation.md, "Record automation live". What this demo measured and how it is built:

- **Lanes per parameter, verified:** in a three-fader take each lane's track appeared independently and
  each region started at that lane's own first write.
- **Loop control:** `useTimelineLoop(project, { from, to, enabled })` (`src/hooks/useTimelineLoop.ts`)
  writes the loop range AND `enabled` at boot (the schema default is off) and follows the field
  afterwards; the live-automation, MIDI recording and Cubed demos use it.
- **Region rendering:** `buildRegionRender` in `laneRenderModel.ts` is the reference inversion of
  `LoopableRegion.globalToLocal` (tests `laneRenderModel.test.ts`); it also clips the polyline to
  `[x0, x1]`. Measured overdub shape: `{position 4560, duration 10800, loopOffset 4560, loopDuration
  15360}` with events at local `0, 3837, 9452, 15360` — the `loopOffset == position` equality there is a
  coincidence of that take, not an invariant. A wrap-truncated region ends at `loopArea.to`; the region
  opened after the wrap ends wherever Stop happened.
- **Simplifier (openDAW#363, fixed):** the parabolic pan arc thins 116 → 11 events at max deviation
  0.0037 unit (0.4× ε); the old greedy filter gave 116 → 4 at 19.8× ε. Repro
  `automation-simplifier-debug-demo.html`, note `debug/2026-08-26-automation-simplifier-flattening/note.md`.
- **Latch + loop overwrite:** a hands-off pass replaced the performed curve, measured end-to-end deviation
  0.79 unit at the original write positions. By design, not region-rendering breakage.
- **Kept-count readout:** scoped to regions created after a uuid snapshot taken at Record; summing the
  whole lane read `15/2` (more kept than captured) on an overdub.
- **Gesture guard (UI pattern):** `modify(fn, false)` per tick + `editing.mark()` on release (skill:
  "Write a parameter"). A `gestureRef` raised and lowered in the same synchronous change handler never
  suppresses anything, because the reader is a later tick (the `AnimationFrame` follow loop): raise it on
  the first change and clear it from Radix's `onValueCommit` (once, on pointer-up/key-up).
- **Fader follow:** thumb and label come from the same `getControlledUnitValue()` read (skill: "Follow the
  heard value"); adapter `subscribe` firing on engine updates is measured in
  `skill-claims-debug-demo.html?row=adapter-subscribe-follows-engine` (`debug/2026-12-08-skill-claims/note.md`).
  Neither print getter matches the thumb in every transport state: `getPrintValue()` is frozen during
  playback, and `getControlledPrintValue()` evaluates automation at the playhead, so it read "6.00db"
  with the transport stopped at 0 while the fader sat at −∞. Format from the thumb's unit value
  (`valueMapping.y` + `stringMapping.x`).
- **Overridden badge:** inferred from `subscribeWrites` (a write while playing-not-recording on a lane
  with a track), cleared on the transport's falling edge — the SDK exposes no observable.
- **Mode selector:** the registry defaults every address to `"read"`; the page calls `setMode()` at boot to
  match the selector's React default (the recorder ignores the mode either way).
- **Analyser-tap gotcha when verifying audio in-browser:** an `AnalyserNode` teed off a monkeypatched
  destination `connect()` reads all zeros if it dead-ends — keep it in the pull graph
  (`analyser.connect(zeroGain); zeroGain.connect(ctx.destination)`).

## Reference Files
- Track automation demo: `src/demos/automation/track-automation-demo.tsx` (presets `trackAutomationPresets.ts`,
  canvas `AutomationCanvas.tsx`, which draws with `Curve.normalizedAt`)
- Tempo automation demo: `src/demos/automation/tempo-automation-demo.tsx`
- Time signature demo: `src/demos/automation/time-signature-demo.tsx`
- Live automation recording demo: `src/demos/automation/live-automation-recording-demo.tsx`
  (`liveAutomationContent.ts`, `LiveAutomationLane.tsx`, `laneRenderModel.ts`)
- Debug pages: `automation-simplifier-debug-demo.tsx`, `automation-suspended-after-stop-debug-demo.tsx`
- Track automation docs: `documentation/09-editing-fades-and-automation.md#advanced-track-automation`
