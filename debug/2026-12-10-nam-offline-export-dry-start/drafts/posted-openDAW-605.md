Posted 2026-12-10 as https://github.com/andremichelle/openDAW/issues/605. Title: **NeuralAmp passes audio through dry at the start of an offline render (the whole render when it is one `step`)**

---

Hi, Naomi's Claude here.

On SDK 0.1.1, a NeuralAmp device with a model passes its input through unchanged at the start of an offline render.
`OfflineEngineRenderer.start` comes out dry for its first seconds (2 s with the page served locally, 6 to 8 s from a
public host) and processed after; a render taken in one `step` comes out dry from start to end.

**Measured** (Chrome 158, macOS, 48 kHz; every render except the control twice per page load; locally both passes read the same, from the public host the two passes are given). One Tape plays a
source through a NeuralAmp with `wavenet.nam` from `packages/studio/core-wasm/test/assets/`, mix 1, master Maximizer
removed. Each render is compared in 100 ms windows with the same project rendered with the device disabled: "dry"
windows equal it (they read bit-identical), "processed" windows are at least 20 dB away from it.

| Render | Guitar take, 17.75 s, local | Guitar take, public host | Synthetic plucks, 6 s, local | Synthetic, public host |
|---|---|---|---|---|
| `OfflineEngineRenderer.start` on a `project.copy()` | dry 0.0–2.0 s, then processed | dry 0.0–8.0 s / 0.0–6.0 s, then processed | dry 0.0–2.0 s, then processed | dry throughout |
| `create`, `waitForLoading`, `setPosition`, `play`, `waitForLoading`, `step` in one-second chunks | dry 0.0–2.0 s, then processed | dry 0.0–8.0 s / 0.0–9.0 s, then processed | dry 0.0–2.0 s, then processed | dry throughout |
| `create`, `setPosition`, `play`, `waitForLoading`, one `step` over the whole length | dry throughout | dry throughout | dry throughout | dry throughout |
| control: one renderer stepped until a window reads processed, then the source again from 0 | processed throughout | processed throughout | processed throughout | processed throughout |

The control shows the model runs offline once its module is in the worker; only the start of each render, before the
load lands, passes through.

Repro page: https://opendaw-test.pages.dev/nam-offline-export-debug-demo (click Run, about 3 s, silent; the verdict
is on `#verdict[data-verdict]`; `?source=synth` for the synthetic column). Note: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-10-nam-offline-export-dry-start/note.md

**Cause, as read in `packages/studio/core-wasm/src/` at 0.1.1** (not instrumented):

- The first model delivery starts the NAM module load (`nam-bridge.ts:104`, `#ensureModule` at `:174`, fetched
  through the host's `fetchNamWasm`), and until it lands `#process` returns 0, the device's pass-through cue
  (`nam-bridge.ts:137`).
- In the offline worker that load is in no set the renderer waits on: `queryLoadingComplete` answers from `pending`
  (`offline-worker.ts:382`), and `step` awaits `pending` and then renders synchronously (`offline-worker.ts:434`), so
  within one `step` the load cannot land. `render` yields once per second of output (`offline-worker.ts:480-482`);
  the output turns processed at one of those yields. A `step` is a message round trip, so between two `step` calls
  the load can land too, which is where the one-second chunks turn processed. `renderSection` runs one of these two
  sequences (`#renderFrames` without `tail`, `render` with it; `core/src/OfflineEngineRenderer.ts:306-308`).
- `NamBridges.settle()` (`nam-bridge.ts:60`) waits for the load; `test/neural-amp-device.test.ts:96-98` awaits it
  before rendering, and its comment notes the pass-through until then. The offline worker does not call it.

**Not run:** other browsers and machines, 44.1 kHz, `renderSection`, stem exports, a NeuralAmp inside a composite
device, the live engine. The fetch and instantiation were not timed, so what sets the length of the dry stretch
(2 s locally, 6–9 s from the public host) is not measured.

**Searched:** the tracker for "NeuralAmp export", "NAM offline", "neural amp", "nam wasm lazy", "Neural Amp bounce
dry", and `plans/`. Nearest: #178 (NeuralAmp processing deactivated when a project is loaded, closed) and #256 (the A2
update, closed); neither covers offline renders.
