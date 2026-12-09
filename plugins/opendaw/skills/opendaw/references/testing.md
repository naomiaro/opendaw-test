# Testing code that uses the SDK

How to test openDAW code without a browser (a real box graph, adapters, undo, the sync mirror and the WASM
engine all run in Node), how to test components in jsdom, and how to verify audio in a real browser without
being fooled by the UI.

Contents: Run the SDK under a test runner · Build a real box graph · Device adapters with real mappings ·
The sync mirror · The WASM engine in Node · Assertions that prove something · Components in jsdom ·
Verifying audio in the browser · Browser automation pitfalls

## Run the SDK under a test runner

- The SDK's `dist` files import each other without file extensions, so plain `node` cannot load them
  (`ERR_MODULE_NOT_FOUND …/lib-std/dist/arrays`). Run tests through Vitest (Vite's resolver handles it); no
  special config is needed.
- No `AudioContext` is needed for boxes, adapters, editing, the sync mirror or `engine.wasm`. Keep logic out of
  components and hooks so most of it lands in these fast Node tests.
- Install the stock plugins' catalogue once, in a setup file, before anything creates a stock device. In a page
  `SdkAssets.install()` loads it from the served `plugins/catalogue.json`; in Node nothing does, and every stock
  factory (`InstrumentFactories.Nano.create`, `PluginDevices.createStockEffect`) fails with "no schema for
  '<Name>DeviceBox'", a sync mirror or a project decode (`BoxIO.create`) with "Unknown box class '<Name>DeviceBox'":
  ```ts
  // vitest setupFiles entry
  import { readFileSync } from "node:fs";
  import { createRequire } from "node:module";
  import { PluginCatalogue } from "@opendaw/studio-adapters";

  if (!PluginCatalogue.isInstalled()) {
    const path = createRequire(import.meta.url).resolve("@opendaw/stock-plugins/package.json")
      .replace(/package\.json$/, "dist/plugins/catalogue.json");
    PluginCatalogue.install(JSON.parse(readFileSync(path, "utf-8")));
  }
  ```
  Read it from the installed package, so the tests run on the schemas the page serves.
  (.d.ts: @opendaw/studio-adapters/dist/plugins/PluginCatalogue.d.ts; upstream:
  packages/studio/adapters/src/plugins/PluginDevices.ts)
- The SDK logs routine lines (each library announcing itself, each project and audio unit created, each undo).
  Filter them in `onConsoleLog` so a run's output is empty unless something is wrong; a test that expects a
  warning spies on `console.warn` and asserts it.

## Build a real box graph

Build the way the SDK does: a skeleton, an audio unit from `AudioUnitFactory`, an instrument from
`InstrumentFactories.X.create(boxGraph, unit.input, name, icon)`, all inside one transaction.

```ts
import { Option } from "@opendaw/lib-std";
import { BoxEditing, type BoxGraph } from "@opendaw/lib-box";
import type { BoxIO } from "@opendaw/studio-boxes";
import { AudioUnitFactory, InstrumentFactories, ProjectSkeleton } from "@opendaw/studio-adapters";
import { AudioUnitType, IconSymbol } from "@opendaw/studio-enums";

type Graph = BoxGraph<BoxIO.TypeMap>;

export const transact = <T>(graph: Graph, work: () => T): T => {
  graph.beginTransaction();
  const result = work();
  graph.endTransaction(); // validates mandatory pointers; throws and rolls back on a violation
  return result;
};

export function samplerGraph() {
  const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
  const { boxGraph } = skeleton;
  const { unit, sampler } = transact(boxGraph, () => {
    const unit = AudioUnitFactory.create(skeleton, AudioUnitType.Instrument, Option.None);
    const sampler = InstrumentFactories.Nano.create(boxGraph, unit.input, "Sampler", IconSymbol.NanoWave);
    return { unit, sampler };
  });
  return { skeleton, boxGraph, unit, sampler, editing: new BoxEditing(boxGraph) };
}
```

- `ProjectSkeleton.empty(options)` takes both flags. `createOutputMaximizer: true` (what `Project.new` does by
  default) puts a Maximizer on the output unit (`skeleton.mandatoryBoxes.primaryAudioUnitBox`): pass `false` for
  any test that reads levels. (.d.ts: @opendaw/studio-adapters/dist/project/ProjectSkeleton.d.ts)
- `InstrumentFactories.Nano.create` returns the `InstrumentBox` union; a stock instrument is an
  `InstrumentDeviceSchemaBox` (`@opendaw/lib-box`), narrow to it. Its fields are reached by name (effects.md, Stock
  devices are plugins).
- `endTransaction()` validates mandatory pointers. A box created bare, without the pointer its schema requires
  (`PluginDevices.createInstrument(boxGraph, "NanoDeviceBox", uuid)` with no `host`), throws `GraphValidationError: Pointer … (host) requires
  an edge`, and the transaction rolls back. Build instruments through the factories, or set every mandatory
  pointer inside the creating transaction.
- Some boxes are mandatory-edge TARGETS (`AudioFileBox`): the transaction that creates one must also point
  something at it, and `defer()` of its last incoming pointer throws "requires an edge".
- `new BoxEditing(boxGraph)` is a real `Editing`: `modify`, `append`, `undo`, `redo`, `canUndo`.

## Device adapters with real mappings

A device adapter constructs with a minimal context, which gives tests the SDK's real value and string mappings
(not hand-copied ranges):

```ts
import type { InstrumentDeviceSchemaBox } from "@opendaw/lib-box";
import { BoxAdapters, ParameterFieldAdapters, PluginInstrumentAdapter, type BoxAdaptersContext } from "@opendaw/studio-adapters";

type Writable<T> = { -readonly [K in keyof T]: T[K] };

export function samplerAdapter(boxGraph: BoxAdaptersContext["boxGraph"], box: InstrumentDeviceSchemaBox): PluginInstrumentAdapter {
  const context = { boxGraph, parameterFieldAdapters: new ParameterFieldAdapters(), isMainThread: false } as unknown as Writable<BoxAdaptersContext>;
  context.boxAdapters = new BoxAdapters(context); // only for adapters that resolve others (e.g. a groove)
  return new PluginInstrumentAdapter(context, box);
}
```

The parameters are `SchemaParameters.knob(adapter.parameters, "rootKey")` etc.; a stock MIDI or audio effect takes
`PluginMidiEffectAdapter` / `PluginAudioEffectAdapter` the same way.

- It holds as long as the adapter does not reach a part of the context you left out (a sample manager, a
  tempo map): a device whose pointers already target samples or soundfonts needs more.
- A `BoxAdapters` makes and caches its OWN adapter per box: code under test that resolves adapters through it
  gets a different instance from the one you built. Assert on boxes and values, not on adapter identity.
- Parameters hold 32-bit floats: compare values and percentages with a tolerance (`toBeCloseTo`).

## The sync mirror

`SyncSource` + `createSyncTarget` over a `MessageChannel` is the SDK's own live mirror (what the engine
receives). Settle it on a round trip, not a timer: `source.checksum(value)` travels the same port behind the
updates and rejects with "Checksum mismatch" when the mirror diverged.

```ts
import { Option } from "@opendaw/lib-std";
import { BoxGraph, SyncSource, createSyncTarget } from "@opendaw/lib-box";
import { Messenger } from "@opendaw/lib-runtime";
import { BoxIO } from "@opendaw/studio-boxes";

const { boxGraph, editing, sampler } = samplerGraph();
const mirror = new BoxGraph<BoxIO.TypeMap>(Option.wrap(BoxIO.create));
const { port1, port2 } = new MessageChannel();
const target = createSyncTarget(mirror, Messenger.for(port2 as never));
const source = new SyncSource(boxGraph, Messenger.for(port1 as never), true); // true: send the whole graph first
try {
  editing.modify(() => sampler.label.setValue("renamed"));
  await expect(source.checksum(boxGraph.checksum())).resolves.toBeUndefined();
} finally {
  source.terminate(); target.terminate(); port1.close(); port2.close();
}
```

## The WASM engine in Node

The installed `engine.wasm` runs in Node and accepts the same update stream the browser sends. Compile it with
the imports `env: { memory, __indirect_function_table, host_perf_now }`, call `init(sampleRate)`, feed updates
through `serializeUpdateTasks` into `input_reserve(len)` / `apply_updates(len)` (0 = accepted), and read the
engine's 32-byte graph checksum at `checksum_ptr()`.

`serializeUpdateTasks` and `createSyncLoopback` are not in the package's `exports` map: import them by RELATIVE
path from `node_modules/@opendaw/studio-core-wasm/dist/sync/` (a package-path import is refused).

**A graph holding a stock device needs the device's schema registered with the engine first.** Every stock
device is a plugin whose box the engine knows only from its schema; without it the initial sync's
`apply_updates` returns 1 (refused) instead of 0, and nothing after it is mirrored. Call
`registerBoxSchema(engine, memory, box.schema)` from `dist/device-linker.js` (also outside the `exports` map:
relative import) once per device type, before the `SyncSource` is created. The engine object must then also
carry `box_schema_register` and `box_placeholder_register`. The worklet and the offline worker do the same at
boot (upstream: packages/studio/core-wasm/src/processor.ts and offline-worker.ts, through
packages/studio/core-wasm/src/device-linker.ts).

```ts
import { readFileSync } from "node:fs";
import { SyncSource } from "@opendaw/lib-box";
import { Communicator } from "@opendaw/lib-runtime";
import type { BoxIO } from "@opendaw/studio-boxes";
// adjust the relative path to your test file's location
import { serializeUpdateTasks } from "../node_modules/@opendaw/studio-core-wasm/dist/sync/serialize-update-tasks.js";
import { createSyncLoopback } from "../node_modules/@opendaw/studio-core-wasm/dist/sync/loopback.js";
import { registerBoxSchema } from "../node_modules/@opendaw/studio-core-wasm/dist/device-linker.js";

type EngineExports = {
  init(sampleRate: number): void;
  input_reserve(length: number): number;
  apply_updates(length: number): number;
  checksum_ptr(): number;
  box_schema_register(length: number): number;
  box_placeholder_register(length: number): number;
};

const module = await WebAssembly.compile(readFileSync("node_modules/@opendaw/studio-core-wasm/dist/wasm/engine.wasm"));
const memory = new WebAssembly.Memory({ initial: 256 });
const table = new WebAssembly.Table({ initial: 512, element: "anyfunc" });
const engine = new WebAssembly.Instance(module, {
  env: { memory, __indirect_function_table: table, host_perf_now: () => performance.now() * 1000 },
}).exports as unknown as EngineExports;
engine.init(48000);
const engineChecksum = () => new Int8Array(memory.buffer, engine.checksum_ptr(), 32).slice();

const codes: number[] = [];
const { boxGraph, editing, sampler } = samplerGraph();
registerBoxSchema(engine, memory, sampler.schema); // a stock device: register its schema before the first sync
const loopback = createSyncLoopback();
const executor = Communicator.executor(loopback.target, {
  sendUpdates: (tasks: Parameters<typeof serializeUpdateTasks>[0]) => {
    const bytes = new Uint8Array(serializeUpdateTasks(tasks));
    new Uint8Array(memory.buffer, engine.input_reserve(bytes.length), bytes.length).set(bytes);
    codes.push(engine.apply_updates(bytes.length));
  },
  checksum: () => Promise.resolve(),
});
const source = new SyncSource<BoxIO.TypeMap>(boxGraph, loopback.source, true);
try {
  editing.modify(() => sampler.label.setValue("renamed"));
  expect(codes.every((code) => code === 0)).toBe(true);
  expect(engineChecksum()).toEqual(boxGraph.checksum());
} finally {
  source.terminate(); executor.terminate(); loopback.terminate();
}
```

## Assertions that prove something

- **`toEqual` on SDK fields or boxes compares structure**, so a stale field and a live one with the same address
  read equal. Assert identity with `toBe` (e.g. that a re-resolved box is the live instance).
- **A test that asserts a value already true before the action proves nothing.** Start from a state the action
  must change (drag a marker that sits mid-way to the end, not one already there). After writing a test, break the
  code on purpose and watch it fail.
- **Pin a known upstream defect as measured**, named for its issue: the test failing after an SDK upgrade is the
  fix landing. Invert it then, so it becomes the regression test.

## Components in jsdom

Start the file with `// @vitest-environment jsdom`; keep every other test in Node. What jsdom lacks:

- **Layout:** every element measures 0 × 0 and nothing resizes. Stub the sizes a component reads and fire its
  `ResizeObserver` callbacks yourself.
- **Canvas:** `getContext("2d")` returns null. Install a fake context that records calls (and throws on a name a
  real 2D context does not have) before rendering.
- **Frames:** nothing that waits for an animation frame happens: the SDK's `AnimationFrame` runs only on the owner
  passed to `AnimationFrame.start`. Drive it by hand. It skips a frame less than 16 ms after the last accepted one,
  and that last time is module state that survives between tests, so the test clock must only rise. A test that
  never ticks tests none of the frame-driven behaviour (canvas repaints, per-frame DOM writes).
- **Pointer capture:** missing; stub `setPointerCapture` / `releasePointerCapture` and fire pointer events on the
  handle itself.

```ts
import { AnimationFrame } from "@opendaw/lib-dom";

let clock = 0; // module-level: never goes back
export function driveFrames() {
  let pending: FrameRequestCallback | null = null;
  AnimationFrame.start({
    requestAnimationFrame: (callback: FrameRequestCallback) => { pending = callback; return 1; },
    cancelAnimationFrame: () => { pending = null; },
  } as unknown as WindowProxy);
  return {
    tick(count = 1): void {
      for (let i = 0; i < count; i++) {
        clock += 17; // past the 16 ms clamp
        const run = pending;
        pending = null;
        run?.(clock);
      }
    },
    stop: () => AnimationFrame.stop(),
  };
}
```

(upstream: packages/lib/dom/src/frames.ts at the 0.1.1 tag)

## Verifying audio in the browser

- **Start audio with a REAL click.** A programmatic `element.click()` or dispatched event is untrusted: the
  `AudioContext` does not resume and the transport does not start, while the UI may still toggle. Use the
  automation tool's real mouse click. Untrusted clicks are fine for buttons that do not start audio.
- **A clip launch on a suspended context waits silently** (`scheduleClipPlay` does not resume it; `engine.play()`
  resumes only `"suspended"`). `await audioContext.resume()` first, inside the real click (setup.md, AudioContext).
- **Verify by the OUTPUT SIGNAL, never by `isPlaying` or a disabled Play button.** A transport reports playing
  while the engine renders silence. Tap the destination and read the level:

```ts
// Install right after navigation, before the engine connects its worklet to the destination.
export function tapDestination(): { rms(): number } {
  const analysers: AnalyserNode[] = [];
  const connect = AudioNode.prototype.connect as (this: AudioNode, dest: AudioNode, output?: number, input?: number) => AudioNode;
  AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
    const [dest, output] = args as [AudioNode | AudioParam, number | undefined];
    if (dest instanceof AudioDestinationNode) {
      const analyser = new AnalyserNode(this.context, { fftSize: 32768 });
      const sink = new GainNode(this.context, { gain: 0 });
      connect.call(this, analyser, output ?? 0);
      connect.call(analyser, sink);
      connect.call(sink, dest); // keeps the analyser in the rendered graph
      analysers.push(analyser);
    }
    return (connect as Function).apply(this, args);
  } as typeof AudioNode.prototype.connect;
  return {
    rms(): number {
      let sum = 0, count = 0;
      for (const analyser of analysers) {
        const data = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(data);
        for (const x of data) { sum += x * x; count++; }
      }
      return count === 0 ? 0 : Math.sqrt(sum / count);
    },
  };
}
```

- Tap on the engine worklet's output 0 (`AudioWorkletNode`, output index 0) for the main mix: the engine worklet
  also has a monitoring output 1.
- **An analyser that dead-ends reads zeros**: keep it connected onward (through a zero gain to the destination),
  as above; otherwise a healthy mix looks silent.
- **An analyser is for "silent or not", never for timing.** Its read describes the past (16 384 frames are 0.37 s at
  44.1 kHz), and an array shorter than `fftSize` holds the OLDEST part of the window. For delays and dropouts,
  record frames with a worklet and stamp them with the audio clock.
- **Tap at wiring time.** A path wired on demand makes a new node pair each time; a tap attached afterwards misses
  the start and reads low while it settles, which looks exactly like a dip.
- **Every instrument fires on a positive control before a clean reading counts** (schedule a 30 ms mute and see
  the reader report it). A probe that reads clean without having exercised its condition has shown nothing.
- **A fake microphone must live in the engine's own `AudioContext`.** A `MediaStreamAudioDestinationNode` stream
  from another context reads silent in the capture; a shared stream dies for every consumer once one calls
  `track.stop()` (a disarm does). Return `stream.clone()` per `getUserMedia` call. See `vendor-issues.md`.
- **An onset detector thresholded relative to the buffer's largest rise finds onsets in pure noise**: on a silent
  or unpatched input it reports noise onsets, not none. Gate each onset on the channel's noise floor (e.g. its
  peak in the next 10 ms at least 20 dB over the 10th percentile of 10 ms RMS windows).
- **Correlating two separately clocked inputs** (two USB microphones): raw high-band click trains lose their
  correlation score under tens of ppm of drift and misread the lag; correlate the envelopes (|x| through a 1 ms
  moving average) instead.
- **Write the audio footing beside every figure**: `audioContext.sampleRate`, the default output device, and the
  device's own rate. A context at a rate other than the device's runs resampled, which moves latency figures.
- **Debug pages should classify themselves**: record a stage trail and race every await against a deadline, so
  a run ends OK / HUNG / THREW with the last stage named, instead of relying on console output.

## Browser automation pitfalls

- **A hidden or fully covered window stops `requestAnimationFrame`**, which freezes the SDK's whole main-thread
  view (position, `isPlaying`, take management) while the audio thread keeps rendering. If the transport looks
  frozen, check `document.visibilityState` first (see `limitations.md`). Audio, `setInterval` and analyser taps
  keep working while hidden. No automation call reliably hides a page (a second tab, a protocol minimize and a
  popup all leave it `visible`), so hidden-page behaviour is tested by hand.
- **Playwright launches Chromium with `--mute-audio`**: a speaker-to-microphone spec hears only the room unless
  launched with `ignoreDefaultArgs: ["--mute-audio"]`. It also runs with `--disable-back-forward-cache`, so a
  back/forward-cache test there always reads "not cached". (See `vendor-issues.md`, Tooling.)
- **A test-runner browser's clock pair can wander more than a user's browser**: the context ↔ performance relation
  (`getOutputTimestamp()`) wandered 13–24 ms within seconds in a Playwright-launched Chrome where a normal Chrome
  read ±3 ms. Run MIDI and clock-bridging measurements in a normally launched browser.
  (measured: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-10-23-midi-output-timing/note.md)
- **A dev server's hot reload remounts the app**: boxes a component inserts on mount come back with default
  parameters, and the SDK's "Workers are already installed" assert fires. Judge audio and error states on a fresh
  page load.
