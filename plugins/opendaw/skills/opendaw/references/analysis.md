# Analysis: tempo detection

`WasmBpmDetector`: estimating a sample's tempo off the main thread, serving its WebAssembly module, what
the algorithm can and cannot tell you, and using a detected tempo in a project. Worker installation and
`SampleService` wiring: see setup.md. Warping audio to a tempo: see time-pitch.md.

## Wire the detector

`WasmBpmDetector` (`@opendaw/studio-core`) implements the `BpmDetector` interface from
`@opendaw/studio-adapters`:

```typescript
new WasmBpmDetector(moduleUrl: string)
detector.detect(audioData: Readonly<AudioData>, progress: Progress.Handler): Promise<Option<bpm>>
```

- `moduleUrl` is the URL of `stretch_wasm.wasm`. The core worker fetches and instantiates it (cached per
  URL), so it must be fetchable from the worker: same origin, absolute or root-relative.
- The SDK's runtime files must be installed first (`SdkAssets.install()`, setup.md, which installs the workers). Without it — or with a 404, an HTML fallback page, or a
  broken module — `detect` does NOT throw: it logs `bpm detection unavailable:` with `console.warn` and
  resolves `Option.None`, indistinguishable from "no tempo". Check the console and the network tab
  before concluding the material has no pulse.
  (upstream: packages/studio/core/src/samples/WasmBpmDetector.ts at the 0.1.1 tag)
- `progress` is called once, with 1.0, when detection ends: show a busy state, not a progress bar.
- `SampleService` takes a `BpmDetector` as its second argument and runs it only in `importFile` when no
  bpm is supplied. `BpmDetector.Unknown` is the no-op detector (see setup.md).

## Serve stretch_wasm.wasm

The file ships in the npm package `@opendaw/studio-core-wasm` at `dist/wasm/stretch_wasm.wasm`, beside
`engine.wasm`. The package's `exports` map exposes that folder as `@opendaw/studio-core-wasm/wasm/*`.
Your app must serve it; nothing in the SDK does. Options:

- A bundler asset import that yields a URL. With Vite:
  `import stretchWasmUrl from "@opendaw/studio-core-wasm/wasm/stretch_wasm.wasm?url";`
- Copy `node_modules/@opendaw/studio-core-wasm/dist/wasm/` into your static folder at build time (the
  engine's own wasm files need serving anyway) and pass the root-relative path, e.g.
  `"/wasm/stretch_wasm.wasm"`.

A dev server that answers a missing file with the SPA's `index.html` (status 200) makes
`WebAssembly.instantiate` fail, and detection then returns `None` silently (see above). Request the URL
once and check the content type when wiring it.

## Detect a tempo

Input is `AudioData` (`@opendaw/lib-dsp`), whose frames are `Float32Array`s on a `SharedArrayBuffer`
(cross-origin isolation required, see setup.md), not an `AudioBuffer`:

```typescript
import { AudioData, type bpm } from "@opendaw/lib-dsp";
import { WasmBpmDetector } from "@opendaw/studio-core";

function toAudioData(buffer: AudioBuffer): AudioData {
  const data = AudioData.create(buffer.sampleRate, buffer.length, buffer.numberOfChannels);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    data.frames[channel].set(buffer.getChannelData(channel));
  }
  return data;
}

async function detectTempo(buffer: AudioBuffer, wasmUrl: string): Promise<bpm | null> {
  const result = await new WasmBpmDetector(wasmUrl).detect(toAudioData(buffer), () => {});
  return result.isEmpty() ? null : result.unwrap(); // Option: never ?. or ??
}
```

- `None` is a first-class answer: no measurable pulse (pads, one-shots, speech, tones, silence), or a
  file shorter than 1.5 s. Keep the tempo unknown rather than substituting a default; `SampleService`
  itself stores bpm 0 in the sample's metadata for it. (upstream:
  packages/studio/core/src/samples/SampleService.ts at the 0.1.1 tag)
- Stereo is averaged to mono; a mono file is used as is.
- Pass the WHOLE file, never a slice (see the bar snap below).

## What the algorithm can and cannot tell you

Spectral-flux onset function → smoothing → autocorrelation with a harmonic comb → log-normal tempo prior
centred on 120 BPM → parabolic peak refinement → bar snap. Fixed limits (not configurable from JS):
(upstream crate: crates/stretch/src/tempo.rs, exported as `detect_bpm` by crates/stretch-wasm)

- **First 60 seconds only.** A tempo change later in the file is never seen.
- **One number per file.** No tempo map, no segments, no rubato tracking.
- **Period only, no phase.** It finds how fast, not where the beats are: a metronome at the detected tempo
  can click off the hits even when the rate is exact. Align the downbeat separately.
- **Search range 70–200 BPM.** Octave errors are the expected failure (a half-time feel at 87 may report
  174); the result is still on the grid.
- **Bar snap.** When the full file duration is within 0.05 bars (4/4) of a whole number of bars at the
  estimate, and the change is under 5 %, the estimate snaps to the exact bar-length tempo (a loop
  measuring 127.94 reports 128). The snap uses the full duration, which is why slicing changes results.
- Only the bpm crosses the WebAssembly boundary (an f32; 0 = none); the correlation score and the snap
  flag stay inside.

## Use a detected tempo

- Set the project tempo in its OWN transaction BEFORE creating the region:
  `project.editing.modify(() => project.timelineBox.bpm.setValue(detected))`. Region durations in ppqn
  computed from the detected tempo only match the file's real length while the project plays at that
  tempo; the metronome reads the bpm live.
- To hear the result, enable the metronome (`project.engine.preferences.settings.metronome.enabled = true`)
  and loop the region (`timelineBox.loopArea`: set `from`, `to` and `enabled`; it is off in a new
  project).
- Replacing the material: deleting the audio unit (`project.api.deleteAudioUnit(unitBox)`) cascades to its
  tracks and regions, but the `AudioFileBox` and any free-standing event-collection box are referenced,
  not owned: delete them yourself if nothing else points at them, and drop the decoded audio from your
  sample provider.
