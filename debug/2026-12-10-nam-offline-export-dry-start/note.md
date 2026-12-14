# NeuralAmp passes audio through dry at the start of an offline render

**Status:** **FIXED in 0.1.2** (`0434836dd`, in the 0.1.4 this repo installed; measured 2026-12-14, "Fixed" below). Measured on SDK 0.1.1 (`@opendaw/studio-sdk@0.1.1`, checkout at `340f7218f`, no change to the files
below on upstream main as of 2026-12-10). Filed 2026-12-10 as [openDAW#605](https://github.com/andremichelle/openDAW/issues/605); the posted text: [`drafts/posted-openDAW-605.md`](./drafts/posted-openDAW-605.md).

## Repro page

`nam-offline-export-debug-demo.html` (`src/demos/export/nam-offline-export-debug-demo.tsx`, readers
`src/lib/audit/namOfflineStart.ts` with tests beside it). A click on Run; offline only, silent, about 3 s for the
default source. The verdict is on `#verdict[data-verdict]`, each render on `tr[data-arm]` with `data-shape`.

- Source: a recorded guitar take, `public/audio/FastThrashGuitar.wav` (mono, 24-bit, 48 kHz, 17.75 s; default), or
  `?source=synth` for a 6 s mono synthetic pluck train generated in the page.
- `?deadlineMs=<n>` shortens every deadline; at 400 both `start` arms time out and the page reads HUNG while the
  other arms, the control included, still run (checked once, the control for the failure path).
- Model: upstream's own test model `packages/studio/core-wasm/test/assets/wavenet.nam`, fetched from GitHub at the
  commit of SDK 0.1.1.
- One Tape, one region, a NeuralAmp device (`EffectFactories.AudioNamed.NeuralAmp`) with a `NeuralAmpModelBox`
  on its `model` pointer, mix 1, the other fields at their defaults. The master Maximizer is removed.
- Reference: the same project rendered with the device's `enabled` off (one `step`, `renderOfflineSlice`).
- Each render is read in 100 ms windows against the reference. A window is "dry" when the difference is at or
  below −80 dB of the reference (in practice the windows read bit-identical), "processed" at or above −20 dB,
  "unclear" between; windows under −50 dBFS in the reference are not read.
- Three render shapes, each twice, each with a fresh renderer and a deadline:
  `OfflineEngineRenderer.start` on a `project.copy()` (the SDK's export); `create`, then `#renderFrames`' sequence
  (`waitForLoading`, `setPosition`, `play`, `waitForLoading`) and `step` in one-second chunks (`#renderFrames` takes
  375 quanta at a time); and `renderOfflineSlice` (`create`, `setPosition`, `play`, `waitForLoading`, one `step` over
  the whole length). Each arm records its row before the next starts; a failed arm reads HUNG or THREW and the rows
  read so far stay in the envelope (`verdictOfCompletedRows`).
- Control, run last so its warm-up cannot shorten the others' dry stretch: one renderer steps through the source in
  one-second chunks (from 0 again at its end) until a chunk reads processed, so the module has landed in its worker,
  then renders the whole source again from 0. That pass must read processed throughout, and its strongest correlation
  with the reference within ±256 frames must stay under 0.99 (a shifted dry copy would also read far from the
  reference). If either fails, or the warm-up finds no processed chunk within 60 s, the page reads INCONCLUSIVE: the
  control shows the model runs offline once loaded, however long the load takes. That INCONCLUSIVE path was not
  reached on a page run; the correlation guard has unit tests (a copy shifted by 128 frames reads 1.000 at lag 128).
- Verdict: BUG PRESENT needs a render that is dry at its start (or throughout) AND processed windows in some render
  on the page, so the model is shown to run offline; FIXED needs every render processed from its first window.

## What happens

The NeuralAmp device passes its input through unchanged until the NAM wasm module has been fetched and
instantiated in the offline worker. Nothing an offline render waits for includes that load, so the render starts
while the device is still passing through. The SDK's export comes out dry for its first two seconds; a render
taken in one `step` comes out dry from start to end.

## Measured

Chrome 158 (Playwright), macOS 15 (Darwin 24.6), page and renders at 48 kHz, 2026-12-10, on the page as merged.
Two page loads, one per source; every render below ran twice per load with the same result (the same figures as two
earlier loads on a first version of the page). The guitar take is 17.75 s; its last read window starts at 17.5 s.

| Render | Synthetic source, 6 s | Guitar take, 17.75 s |
|---|---|---|
| control: warmed renderer, from 0 again | processed throughout (0 / 60 windows) | processed throughout (0 / 176) |
| `OfflineEngineRenderer.start` | dry 0.0–2.0 s, processed after (20 / 40) | dry 0.0–2.0 s, processed after (20 / 156) |
| `step` in one-second chunks | dry 0.0–2.0 s, processed after (20 / 40) | dry 0.0–2.0 s, processed after (20 / 156) |
| one `step` over the whole length | dry throughout (60 / 0) | dry throughout (176 / 0) |

Verdict on both loads: BUG PRESENT. No window read "unclear". The control's first processed warm-up chunk was 2–3 s
into its pass on both loads; its strongest correlation with the reference was 0.705 (lag 8, guitar) and 0.561 (lag 16,
synthetic). A run of the default page takes about 3 s.

**The public host** (`opendaw-test.pages.dev`, the page as merged with the control, same machine and browser, one load
per source): the dry stretch is longer when the NAM wasm comes over the network.

| Render | Guitar take, 17.75 s | Synthetic source, 6 s |
|---|---|---|
| `OfflineEngineRenderer.start` | dry 0.0–8.0 s (pass 1), 0.0–6.0 s (pass 2), then processed | dry throughout |
| `step` in one-second chunks | dry 0.0–8.0 s (pass 1), 0.0–9.0 s (pass 2), then processed | dry throughout |
| one `step` over the whole length | dry throughout | dry throughout |
| control | processed throughout (first processed warm-up chunk 10–11 s) | processed throughout (3–4 s) |

Both read BUG PRESENT. On the page as first merged (no control) the synthetic load read INCONCLUSIVE, no render having
reached a processed window, and the guitar load read `start` dry 0.0–6.0 s and the one-second chunks 0.0–10.0 / 9.0 s;
that is why the control exists and the guitar take is the default.

## Not measured

- Other browsers, other machines, 44.1 kHz.
- What sets the length of the dry stretch. It was 2.0 s from the dev server and 6–10 s from the public host over three loads; the
  fetch and instantiation were not timed.
- `renderSection` and stem exports. Read from code: `renderSection` without `tail` runs `#renderFrames`, the
  one-second arm's sequence, and with `tail` runs `render`, the `start` arm's (`core/src/OfflineEngineRenderer.ts:306-308`).
- A NeuralAmp inside a composite device.
- The live engine: upstream's test comment says the worklet passes through until the module is ready too
  (`test/neural-amp-device.test.ts:96-97`). Not looked at here.

## Mechanism (read from code, `packages/studio/core-wasm/src/` at 0.1.1)

- `nam-bridge.ts:104` — the first model delivery calls `#ensureModule()`; `:174-177` fetches the module through
  the host's `fetchNamWasm` (`core/src/OfflineEngineRenderer.ts:113` → `NamWasm.fetchBytes`, a `fetch` on the main
  thread) and instantiates it asynchronously.
- `nam-bridge.ts:137` — `#process` returns 0 while the module is missing; 0 is the device's pass-through cue.
- `nam-bridge.ts:60` — `settle()` waits for that load; upstream's test awaits it before rendering
  (`test/neural-amp-device.test.ts:96-98`).
- `boot.ts:72` — the offline worker's `NamBridges` is built with its fetch, and the load's promise goes into no set
  the worker waits on. `boot.ts:141` `settleResources` waits on `pending` (samples, soundfonts, device modules).
- `offline-worker.ts:382` — `queryLoadingComplete` (so `waitForLoading` and `play`) answers from `pending` alone.
- `offline-worker.ts:434` — `step` awaits `pending` and then renders synchronously, so within one `step` the load
  cannot land: a render in one `step` is dry throughout.
- `offline-worker.ts:480-482` — `render` (behind `start`) yields once per second of output; the load lands at one of
  those yields, which is where the output turns processed.
- Each `step` is a message round trip to the worker, so in the one-second arm the load lands between two `step`
  calls, never inside one.

## After a fix

The page reads FIXED: every render processed from its first window, the one-`step` rows included.

## Fix ideas (internal, not for the issue)

- Track the module load in `pending` (or await `namBridges.settle()` after the bind and before the first rendered
  quantum in `step` and `render`). The load starts only once a model is delivered, so the wait has to come after the
  delivery, not just after `pending` drains: in 0.1.x a device module itself may load lazily
  (`drainDeviceRequests`), and the model arrives after it links.

## Fixed

Upstream `0434836dd` (published in 0.1.2, closed 2026-12-10): the offline worker hands the NAM module load to its
resource tracker (`NamBridges` takes a `track` callback, `instantiateWasmEngine` passes the worker's), and the worker's
`render` and `step` handlers (behind `start`, `renderSection`, `render` and `step`) wait on pending loads again after the settle quanta that may deliver the model. The live worklet still passes
through while the module loads (read from the code: `packages/studio/core-wasm/src/nam-bridge.ts`, `offline-worker.ts`).

**Measured on 0.1.4**, 2026-12-14, Chrome (Playwright), the dev server, one load per source: **FIXED** on both. Every
render, both passes of `start`, one-second `step`s and one `step`, reads processed from its first window (guitar 0 / 176 /
0 dry / processed / unclear, synthetic 0 / 60 / 0), and the control too. Not re-measured from the public host.
