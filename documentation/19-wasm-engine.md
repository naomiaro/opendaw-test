# The WASM Audio Engine

> **Prerequisites:** Ch. 00 (System Architecture) for the worklet/engine model, Ch. 15 (Performance & Debugging) for DSP-load context.

The SDK's audio engine is a Rust build compiled to WebAssembly, distributed in
`@opendaw/studio-core-wasm`. It is the **only** engine — there is no built-in fallback
processor, so an application must install and boot it before the first `EngineWorklet`
(`SdkAssets.install()` from `@opendaw/studio-sdk` installs it with the SDK's other runtime files),
and a failed boot is an error to surface, not a degraded mode to continue in.

## Table of Contents

- [One Engine, Injected](#one-engine-injected)
- [Installing the WASM Engine](#installing-the-wasm-engine)
  - [SdkAssets.install](#sdkassets-install)
  - [The WasmEngine Façade](#the-wasmengine-facade)
  - [Serving the WASM Binaries](#serving-the-wasm-binaries)
  - [Low-Level: EngineVariant.install](#low-level-enginevariantinstall)
- [Offline Renders](#offline-renders)
- [Configuring the Engine](#configuring-the-engine)
  - [Engine Preferences](#engine-preferences)
  - [DSP-Load Measurement and Telemetry](#dsp-load-measurement-and-telemetry)
  - [CPU Overload Handling](#cpu-overload-handling)
- [Boot Failure, Isolation, and Cost](#boot-failure-isolation-and-cost)
- [Demo](#demo)

---

## One Engine, Injected

`studio-core` owns `EngineWorklet` (the live engine node) and `OfflineEngineRenderer`
(the offline render worker), but it cannot import `studio-core-wasm` — that package
depends on `studio-core`, and the import would be circular. So the engine arrives by
**injection**: `WasmEngine.install` registers a provider with `EngineVariant`, and
`EngineWorklet` resolves it at construction time. The provider is the engine; there is
nothing to fall through to:

```typescript
import { EngineVariant } from "@opendaw/studio-core";

// Throws "No engine installed (WasmEngine.install must run before an engine boots)"
// until WasmEngine.install has registered the provider.
const variant = EngineVariant.current();
```

Nothing about *using* the engine is WASM-specific: you build a `Project`, create
instruments, schedule regions, and read engine state exactly as the other chapters
describe — the injection seam only decides what processor `project.engine` runs.

## Installing the WASM Engine

### SdkAssets.install

The engine's files are part of the SDK's runtime files, which an app serves under one folder (`/opendaw` by
default): the Vite plugin `openDAW()` from `@opendaw/studio-sdk/vite` serves and emits them, and other build
tools use their wrapper or `npx opendaw-sdk copy <folder>`. `SdkAssets.install()` installs everything served
there — the core worker, the WASM engine, the NAM module and the stock device plugins — so an app does not call
`WasmEngine.install` itself:

```typescript
import { SdkAssets } from "@opendaw/studio-sdk";
import { AudioWorklets } from "@opendaw/studio-core";
import { WasmEngine } from "@opendaw/studio-core-wasm";
import WorkletsUrl from "@opendaw/studio-core/processors.js?url";

await SdkAssets.install();          // or SdkAssets.install("/my/folder"), the folder given to the wrapper
AudioWorklets.install(WorkletsUrl);

const audioContext = new AudioContext({ latencyHint: 0 });
await AudioWorklets.createFor(audioContext);

// ensureReady needs the AudioContext the engine will run on. It resolves false when the
// artifacts are unavailable (e.g. a deploy without them) or compilation fails. There is
// no other engine — a caller that gets false has no working engine and must say so:
const ready = await WasmEngine.ensureReady(audioContext);
if (!ready) {
  throw new Error("WASM engine failed to initialize — no audio engine available.");
}
```

Call it once per page, **before the first `project.startAudioWorklet()`**, so the first `EngineWorklet` has an
engine to boot. A second call with the same folder waits for the first; a call with another folder throws.

### The WasmEngine Façade

`SdkAssets.install()` calls the `WasmEngine` namespace of `@opendaw/studio-core-wasm` with the URLs of the
served folder (`SdkAssets.urls(base)` lists them):

```typescript
export declare namespace WasmEngine {
  const install: (urls: WasmEngineUrls) => void;
  const ensureReady: (context: BaseAudioContext) => Promise<boolean>;
  const isReady: () => boolean;        // modules compiled + processor registered
}

export type WasmEngineUrls = {
  processorUrl: string;      // the prebuilt worklet module (<base>/engine/wasm-processor.js)
  offlineWorkerUrl: string;  // the prebuilt offline render worker (<base>/engine/wasm-offline-worker.js)
  wasmUrl: string;           // base URL of the .wasm binaries (<base>/engine, see below)
  jobWorkerUrl?: string;     // the device job worker (<base>/engine/wasm-job-worker.js)
  extraDevices?: ReadonlyArray<ExtraDevice>; // device modules the host serves itself
};
```

`install` registers the `EngineVariant` provider and the offline render worker;
`ensureReady` compiles the WASM modules and registers the processor module on the given
`AudioContext`. Both are idempotent.

### Serving the WASM Binaries

`ensureReady` fetches the engine module from the `wasmUrl` base, and the engine fetches a
device's module when it first meets the device's box:

```
${wasmUrl}/wasm/engine.wasm                       e.g. /opendaw/engine/wasm/engine.wasm
${wasmUrl}/wasm/stretch_wasm.wasm                 the time-stretch and BPM-detection module
${wasmUrl}/wasm/plugins/device_apparat.wasm       the devices that are not schema plugins
                                                   (script devices, WebCLAP bridges)
<plugins>/<id>/<module>                           a stock device plugin, e.g.
                                                   /opendaw/plugins/opendaw.reverb/device_reverb.wasm
```

The engine binaries ship inside `@opendaw/studio-core-wasm/dist/wasm/`, the stock plugins
inside `@opendaw/stock-plugins/dist/plugins/` (with the `catalogue.json` that names each
plugin's box type and module). The build tool wrappers copy both into the served folder.
They are fetched with plain `fetch` + `WebAssembly.compile` (no streaming), so no special
`Content-Type` is required. If the engine binary is missing, `ensureReady` resolves to
`false` and no engine can boot; if a stock plugin's module is missing, the engine rejects
that device with `No module is served for the stock plugin '<box type>'`.

### Low-Level: EngineVariant.install

`WasmEngine.install` is a convenience wrapper over `EngineVariant`. For full control — a
custom processor, custom box-graph sync, or a bespoke freeze path — install a provider
directly:

```typescript
import { EngineVariant, type EngineWorkletVariant } from "@opendaw/studio-core";

EngineVariant.install((): EngineWorkletVariant => ({
  processorName: "engine-wasm-processor",       // processor to instantiate
  attachment: { /* structured-clone extras */ }, // handed to processorOptions.variant
  connectSync: (messenger, project) => wireSync(messenger, project), // returns Terminable
  connectFrozenAudio: (messenger) => makeFrozenWriter(messenger),    // optional; omit it and freeze PCM routes through the setFrozenAudio engine command
  recordSampleLoad: (event) => log(event), // optional; every sample the engine requests: "requested", then "delivered" (frames, channels, rate) or "failed"
}));
```

The provider is a function, re-evaluated on every engine construction, so a re-install
takes effect on the next boot. It must return a variant — there is no `null` escape
hatch, because there is no built-in engine to escape to; a provider that cannot supply an
engine should throw a descriptive error instead.

## Offline Renders

Background renders (mixdown, stems, freeze, consolidation) run in a dedicated Worker that
self-loads the wasm artifacts. `OfflineEngineRenderer` holds the worker registration:

```typescript
class OfflineEngineRenderer {
  // attachment travels to the worker as config.variant (the wasm artifacts base url);
  // WasmEngine.install calls this for you with its offlineWorkerUrl.
  static install(url: string, attachment: Record<string, unknown>): void;
  static isInstalled(): boolean;

  static start(source: Project, optExportConfiguration: Option<ExportConfiguration>,
               progress: DefaultObservableValue<number>, abortSignal?: AbortSignal,
               sampleRate?: number): Promise<AudioData>;
  static create(source: Project, optExportConfiguration: Option<ExportConfiguration>,
                sampleRate?: number, abortSignal?: AbortSignal): Promise<OfflineEngineRenderer>;
}
```

Every offline render runs this worker — there is no engine selection parameter. Because
the worker self-loads its artifacts, offline renders are immune to the second-context
`addModule` bookkeeping that bites `AudioWorklets`-based rendering (see Ch. 10 / Export).

## Configuring the Engine

### Engine Preferences

```typescript
const preferences = project.engine.preferences; // Preferences<EngineSettings>
const settings = preferences.settings;          // a mutable settings object
```

`settings` groups the tunable engine state:

| Group | Fields |
|---|---|
| `metronome` | `enabled`, `gain` (dB), `beatSubDivision` (`1` \| `2` \| `4` \| `8`), `monophonic` |
| `playback` | `timestampEnabled`, `pauseOnLoopDisabled`, `truncateNotesAtRegionEnd` |
| `recording` | `countInBars` (`1`–`8`), `allowTakes`, `automationEnabled`, `olderTakeAction`, `olderTakeScope`, `inputLatency` |
| `debug` | `dspLoadMeasurement` |

Write a value by assigning to the settings object, and observe changes by path:

```typescript
settings.metronome.enabled = true;
settings.metronome.gain = -6;         // dB
settings.metronome.beatSubDivision = 2; // eighth-note clicks

// React to a specific field (path-based). catchupAndSubscribe fires immediately with the current value.
const sub = preferences.catchupAndSubscribe(
  (enabled) => updateMetronomeButton(enabled),
  "metronome", "enabled",
);

// Or bind a field to a UI control as an observable value:
const gain = preferences.createMutableObservableValue("metronome", "gain");
```

The engine subscribes to the preference paths, so changes take effect immediately without
a reboot.

### DSP-Load Measurement and Telemetry

Measuring DSP load runs extra work on the audio thread and slightly perturbs the very load it reports, so it is **off by default** (`debug.dspLoadMeasurement`, default `false`). Turn it on only while you need a reading:

```typescript
settings.debug.dspLoadMeasurement = true;
```

While it is on, `EngineWorklet` leases a clock worker that spins the epoch time (`performance.timeOrigin + performance.now()`) into a shared float (one core busy); on a machine with fewer than four hardware threads the worker is not started and the meter reports nothing.

With it enabled, read the engine's load and recent history from the facade — both live on the persistent `EngineFacade`, so they survive an engine restart:

```typescript
// cpuLoad is ALREADY a rounded integer percentage — do NOT multiply by 100. It can exceed
// 100 under overload, and updates at most ~once per second.
const cpuSub = project.engine.cpuLoad.catchupAndSubscribe((obs) => {
  showLoad(obs.getValue());       // e.g. 14 → "14%"
});

// perfBuffer is a Float32Array ring buffer of recent per-render-quantum processing times (ms);
// perfIndex is the write cursor.
const history = project.engine.perfBuffer;
```

Actual audio **dropouts** are reported by the browser, not the engine, via `AudioContext.playbackStats.underrunEvents` (a running count; Chromium-only — feature-detect it):

```typescript
const stats = (audioContext as { playbackStats?: { underrunEvents: number } }).playbackStats;
const dropouts = stats?.underrunEvents ?? null; // null where unsupported
```

`BufferUnderrunDetector` (from `@opendaw/studio-core`) wraps that same browser stat to escalate sustained dropouts; it exposes no public getter, so read `playbackStats.underrunEvents` directly if you want a number to display.

### CPU Overload Handling

When the audio thread can't keep up, `project.handleCpuOverload()` puts the engine to sleep — it calls `engine.sleep()` (which **stops playback**) and posts a non-blocking notification. It is gated on `StudioPreferences.settings.engine["stop-playback-when-overloading"]` (default `true`); when that flag is off, `handleCpuOverload()` returns without stopping. Note that `StudioPreferences` (from `@opendaw/studio-core`) is a **separate** preferences object from `project.engine.preferences` — this behavior lives with the studio settings, not the engine settings.

Two independent triggers escalate to that handler:

- **Engine-side load:** while `debug.dspLoadMeasurement` is on, the engine tracks sustained over-budget render blocks (the perf buffer only advances when measurement is enabled).
- **Browser dropouts:** `BufferUnderrunDetector` watches `AudioContext.playbackStats.underrunEvents` and escalates sustained growth.

Both call `engine.sleep()` + notify under the same `stop-playback-when-overloading` flag, so sustained overload stops playback rather than glitching indefinitely.

## Boot Failure, Isolation, and Cost

- **There is no fallback engine.** `ensureReady` returning `false` (missing artifacts, an
  unsupported environment) means no engine can boot — `EngineVariant.current()` throws on
  the next construction attempt rather than silently downgrading. Surface the failure to
  the user; derive any "engine ready" UI state from `WasmEngine.isReady()` after boot,
  not from the request.
- **The provider is per page.** `EngineVariant.install` registers a provider in the
  current page's module scope — every page that boots an engine must run
  `WasmEngine.install` itself.
- **A restart has a cost.** The SDK's `EngineFacade` supports a live engine restart —
  terminate the worklet, construct a new one, and re-sync the full box graph, which takes
  on the order of seconds. Install once, before the first worklet, and reboot only when
  you must.

## Demo

[WASM Engine](https://opendaw-test.pages.dev/wasm-engine-demo.html) — a Vaporisateur synth loop running on the WASM engine, with WASM readiness status and an opt-in DSP-load / dropout readout.
