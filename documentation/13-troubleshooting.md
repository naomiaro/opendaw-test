# Troubleshooting & FAQ

> **Skip if:** everything works and you're just exploring. This chapter is for when it doesn't.
>
> **Prerequisites:** [Ch. 01 (Introduction)](./01-introduction.md) and [Ch. 03 (AnimationFrame)](./03-animation-frame.md) are the most-referenced.

Common issues, grouped by symptom. Find the heading that matches your problem, follow the diagnostic checklist, and stop reading when something fixes it.

## "The engine won't start"

The engine throws on initialization or the worklet never reaches the `ready` state.

### Symptom: `SharedArrayBuffer is not defined`

Your page isn't cross-origin isolated. OpenDAW needs:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

on every response (HTML, JS, workers, fonts, images). In Vite dev:

```typescript
// vite.config.ts
server: {
  headers: {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
  }
}
```

In production behind Cloudflare/Vercel/Nginx, set the same headers on the static files endpoint. See [Ch. 12 — Browser Compatibility](./12-browser-compatibility.md) for the full headers-and-iframes story.

### Symptom: `AudioContext was not allowed to start`

A modern browser policy: an `AudioContext` only starts after a user gesture (click, key press). The fix is to resume it inside the click handler that starts playback:

```typescript
const handlePlayClick = async () => {
  if (audioContext.state === "suspended") {
    await audioContext.resume();
  }
  project.engine.play();
};
```

Calling `audioContext.resume()` *before* any user gesture is a no-op in current Chrome/Edge/Safari.

### Symptom: dev server won't load over HTTP

You need HTTPS for `SharedArrayBuffer` to be constructable in most browsers. Generate a local cert with `mkcert` (most setups do this once with `npm run cert` or similar), then point Vite at it:

```typescript
// vite.config.ts
import { readFileSync } from "fs";

export default {
  server: {
    https: {
      key: readFileSync("./certs/localhost-key.pem"),
      cert: readFileSync("./certs/localhost.pem"),
    },
  },
};
```

Browse to `https://localhost:5173` (or whatever port). Accept the cert prompt once and you're set.

### Symptom: `Failed to fetch worker`

The SDK's runtime files (the core worker `workers-main.js`, the engine's processor, offline and job workers, `engine.wasm`, the stock device plugins and their `catalogue.json`) are loaded by URL from one served folder, `/opendaw` by default. `SdkAssets.install()` from `@opendaw/studio-sdk` installs all of them from there; only the worklet processors (`processors.js`) come through your bundler:

```typescript
import { SdkAssets } from "@opendaw/studio-sdk";
import { AudioWorklets } from "@opendaw/studio-core";
import WorkletsUrl from "@opendaw/studio-core/processors.js?url";

await SdkAssets.install(); // or SdkAssets.install("/my/folder")
AudioWorklets.install(WorkletsUrl);
```

Something has to serve the folder. With Vite that is the SDK's plugin, `openDAW()` from `@opendaw/studio-sdk/vite` in `plugins` (it serves the files in `vite` and `vite preview` and writes them into the build); webpack has `OpenDAWWebpackPlugin` (`@opendaw/studio-sdk/webpack`), Next.js `withOpenDAW` (`@opendaw/studio-sdk/next`), and any other tool `npx opendaw-sdk copy <folder>`. Give the wrapper and `SdkAssets.install` the same folder. `SdkAssets.urls(base)` lists where each file is expected (`<base>/workers-main.js`, `<base>/engine/wasm-processor.js`, `<base>/engine/wasm/engine.wasm`, `<base>/plugins/catalogue.json`, …); fetch one by hand to see whether it is served.

`SdkAssets.install()` does not reject when a file is missing: a wrong folder, an HTML fallback page served in its place, or a script blocked by COEP leaves the worker start pending. Put a deadline on the await so a wrong folder fails with a message instead of hanging.

## "No sound plays"

The engine started but you don't hear anything.

### Checklist (in order)

1. **`audioContext.state === "running"`** — if it's `"suspended"`, you need a user gesture.
2. **Sample finished loading** — the audio thread plays silence for clips whose sample is still loading. Either:
   - `await project.engine.queryLoadingComplete()` before `play()`, or
   - subscribe to `sampleLoader.state` and only start playback after `"loaded"`.
3. **Output device** — confirm the system output device is what you expect. Browser tabs sometimes route to a different default than the OS.
4. **Track not muted, no other track soloed** — check `audioUnitBox.mute.getValue()` and `audioUnitBox.solo.getValue()`. If *any* track is solo'd, the other tracks go silent, except what the solo'd track feeds or, for a solo'd bus, what feeds it ([Ch. 05 internals — channel strip](./internals/05-devices-and-effects.md#channel-strip-and-aux-sends)).
5. **Volume not at −∞** — `volume` on the channel strip is in dB; very negative values are inaudible. Default is `0` (unity gain).
6. **Region inside the loop bounds** — if you have a loop region active and your clip is outside it, you'll never hear it.
7. **Tape track points at an `AudioFileBox` with a valid sample** — if `loaderState === "error"`, the file failed to load and the track plays silence.

If steps 1–7 check out, open Chrome DevTools → `chrome://media-internals` while pressing play. It logs the actual audio output node tree.

## "My UI doesn't update during playback"

The playhead doesn't move, meters don't animate, or button states stay stale.

### `AnimationFrame.start(window)` wasn't called

This is the #1 cause. The `initializeOpenDAW()` helper handles it; if you're not using the helper, you must call it yourself, once, near app startup:

```typescript
import { AnimationFrame } from "@opendaw/lib-dom";

AnimationFrame.start(window);
```

Without this, `Observable.subscribe()` callbacks fire on transition (correct), but anything polling via `AnimationFrame.add(...)` (the playhead position) never ticks. See [Ch. 03 — AnimationFrame](./03-animation-frame.md) for the why.

### You're subscribing but not catching up

`Observable.subscribe(observer)` fires *on change*. If the value is already what you want when you subscribe, the observer never runs. Use `catchupAndSubscribe(observer)`:

```typescript
// ❌ Late subscriber misses the initial value
project.engine.isPlaying.subscribe(obs => setIsPlaying(obs.getValue()));

// ✅ Late subscriber gets the current value immediately
project.engine.isPlaying.catchupAndSubscribe(obs => setIsPlaying(obs.getValue()));
```

### Your subscription leaked

`subscribe()` returns a `Subscription` (with `.terminate()`). React's `useEffect` cleanup must call it:

```typescript
useEffect(() => {
  const sub = project.engine.isPlaying.catchupAndSubscribe(obs =>
    setIsPlaying(obs.getValue())
  );
  return () => sub.terminate();
}, [project]);
```

Without `terminate()`, swapping projects leaves stale subscribers wired to the old project, and your UI shows old data.

## "Clips are in the wrong place"

### Mixing seconds and PPQN

PPQN is musical time. Seconds is wall-clock time. They convert through BPM:

```typescript
import { PPQN } from "@opendaw/lib-dsp";

const ppqn = PPQN.secondsToPulses(durationInSeconds, bpm);
const seconds = PPQN.pulsesToSeconds(ppqnDuration, bpm);
```

If your project has *tempo automation*, single-BPM conversions are wrong. Use `project.tempoMap`:

```typescript
const seconds = project.tempoMap.intervalToSeconds(startPpqn, endPpqn);
```

See [Ch. 02 — Timing & Tempo](./02-timing-and-tempo.md).

### Forgetting `Math.round` on PPQN

`PPQN.secondsToPulses()` returns a `float`. `AudioRegionBox.position` is an `Int32`. Setting a float either truncates or causes subtle drift between adjacent regions:

```typescript
// ❌ may misalign
box.position.setValue(PPQN.secondsToPulses(seconds, bpm));

// ✅ safe
box.position.setValue(Math.round(PPQN.secondsToPulses(seconds, bpm)));
```

`duration`, `loopOffset`, and `loopDuration` are `Float32` but should still be integer-rounded in Musical timebase to keep loop seams clean.

### Playhead "jumps" on tempo change

Setting BPM is fine while stopped, but if you change BPM during playback the playhead position in **seconds** changes (same PPQN, different wall time). Some UIs read out playback in seconds and panic. Either display position in PPQN (musical time), or re-derive seconds on every animation frame from the live BPM via the tempo map.

## "Waveforms don't render"

### The peaks aren't loaded yet

`sampleLoader.peaks` is `Option<Peaks>`. It's `None` while loading. Render-time code must guard:

```typescript
sampleLoader.subscribe(state => {
  if (state.type === "loaded") {
    sampleLoader.peaks.ifSome(peaks => drawWaveform(peaks));
  }
});
```

### `PeaksPainter` is being given the wrong stage

`Peaks.nearest(unitsPerPixel)` picks the right downsample level for the current zoom. If you pass `peaks.stages[0]` directly at a zoomed-out view, you'll draw 125,000 peaks across 300 pixels — slow and wrong. Always use `nearest()`.

### Peaks file is corrupt

A stalled OPFS operation reports itself: the worker warns `[OPFS] <operation> '<path>' runs for <n>s at '<step>'` once the operation holding a path has held it for 5 s, `[OPFS] <operation> '<path>' waits <n>s for <holder> held for <n>s at '<step>'` once a waiter has waited 2 s, and the page warns `[OPFS] <operation> '<path>' has no answer from the worker after <n>s` after 10 s (and again when it finally answers). The OPFS storage layer self-heals corrupt peaks ([Ch. 04 — Sample Loading internals](./internals/04-sample-loading.md#corruption-recovery)). If you see `peaks.bin is corrupted for ... regenerating` in the console, the recovery worked — the next load is fresh.

## "Export is silent or incomplete"

### Silent export

- **No track is unmuted** — `OfflineEngineRenderer` honours mute/solo. If a solo is active when you start export, only the solo'd track is in the result, with the buses it feeds (its group and its FX returns).
- **Silence detector cut early** — the default is "stop after 10 seconds below −72 dB", checked only once the render has passed `minDurationSeconds`. `OfflineEngineRenderer.start` and `renderSection` with a tail set that to the range's length, so a gap inside the song does not end them; what can be cut is a very quiet ring-out after the range end, or a direct `render` call without `minDurationSeconds`. Adjust:

  ```typescript
  await renderer.render({
    silenceThresholdDb: -90,
    silenceDurationSeconds: 30,
    minDurationSeconds: 240, // the range's length: silence cannot end the render before it
    maxDurationSeconds: 600,
  }, startPosition, endPosition, progress);
  ```
- **Range is wrong** — if you pass an `ExportConfiguration.range = { start, end }`, double-check `start` and `end` are both in PPQN, not seconds.

### Export hangs

- **Samples not loaded** — the offline worker fetches audio over RPC just like the live engine. If a sample's loader is stuck, the offline render hangs the same way. `await project.engine.queryLoadingComplete()` before kicking off the render.
- **Infinite project** — without `maxDurationSeconds`, a generative or feedback-loop project can render forever. Always set the cap.

## "Where is my data?"

### Project files

OPFS, under `projects/v1/{uuid}/`:

```
projects/v1/{uuid}/
  project.od     ← the project binary
  meta.json      ← name, artist, dates, tags
  image.bin      ← cover image (optional)
```

To inspect in Chrome: DevTools → Application tab → Storage → IndexedDB and OPFS sections. Safari's tooling for OPFS is sparser; Chromium-based browsers are the easiest to debug.

### Samples

OPFS, under `samples/v2/{uuid}/`:

```
samples/v2/{uuid}/
  audio.wav      ← re-encoded as WAV
  peaks.bin      ← multi-scale peak data
  meta.json      ← bpm, duration, sample rate, origin
```

### Stored samples pile up

The SDK writes every sample its loader fetches to `samples/v2/`, and every finished
recording too. It never deletes a valid one on its own (listing the sample catalogue purges
zero-length ones). When the project was told a sample is
user-created (`project.trackUserCreatedSample(uuid)`, which the recorder does for every take
it saves) and the last box pointing at it is
deleted, the project only MARKS it: the uuid goes on a list in `samples/v2/garbage.json`
(`SampleGarbage.mark`), and an undo that brings the box back takes it off again
(`SampleGarbage.unmark`). Deleting happens when the app calls `SampleGarbage.purge(inUse?)`
from `@opendaw/studio-core`: it deletes every marked sample that no saved project, template
or preset uses and that is not in `inUse`, and returns the uuids it deleted. The list keeps
only the uuids it failed to delete: one kept because it was in use leaves the list, and is
marked again only when its last box is deleted again. The studio
purges at its next start. A sample you hand the loader from memory under a fresh uuid is
stored and never marked, so an app that makes new uuids on every page load grows its
storage on every page load.

If your app never reads a stored sample back, clear the folder when the page loads,
before the project exists:

```typescript
import { SampleStorage, Workers } from "@opendaw/studio-core";
import { SdkAssets } from "@opendaw/studio-sdk";

await SdkAssets.install(); // starts the worker Workers.Opfs talks to
await Workers.Opfs.delete(SampleStorage.Folder); // "samples/v2", recursive
```

The folder belongs to the whole origin, not to one tab. A tab that is already open may
be saving a recording into it, so skip the sweep while another tab is open. The demos
do this with a Web Lock each page holds while it lives
(`src/lib/storedSamples.ts`):

```typescript
await navigator.locks.request("my-app:page-open", { mode: "exclusive", ifAvailable: true }, async lock => {
  if (lock !== null) await Workers.Opfs.delete(SampleStorage.Folder); // nobody else is open
  // Ask for the shared lock while the exclusive one is still held, so it is next in line.
  void navigator.locks.request("my-app:page-open", { mode: "shared" }, () => new Promise(() => {}));
});
```

This is the idea, not the whole of it. `src/lib/storedSamples.ts` also waits until
the shared lock is granted before the page goes on, checks that the folder is gone
(`Workers.Opfs.delete` reports nothing when it fails), and gives up on a lock manager
that does not answer.

A page's own samples must stay for as long as it lives: a recording is read back from
storage after it is saved, and storage is its only source. So never clear while your
own page is running.

If your app does keep samples between visits, keep the uuids stable instead, so a
sample is stored once and found again.

### Clearing everything

If you need a clean slate:

```typescript
const root = await navigator.storage.getDirectory();
for await (const [name] of root.entries()) {
  await root.removeEntry(name, { recursive: true });
}
```

Or in DevTools: Application → Clear storage → Clear site data. (Closes the AudioContext too; reload after.)

### Storage quota

OPFS shares a quota with IndexedDB and Cache Storage. Run:

```typescript
const { usage, quota } = await navigator.storage.estimate();
console.log(`${usage} / ${quota} bytes`);
```

If you're close to quota, `storage.write` will reject with `QuotaExceededError`. Audio files are large; a sample-heavy project burns through quota fast.

## "Deployment to production broke"

### Headers stripped at the CDN edge

Cloudflare Pages, Vercel, Netlify all let you set custom headers but each does it differently:

- **Cloudflare Pages** — `_headers` file at the root of `dist/`.
- **Vercel** — `vercel.json` with a `headers` array.
- **Netlify** — `netlify.toml` with `[[headers]]` blocks.

The headers must apply to *every* response — HTML, JS, CSS, fonts, workers. A common mistake is restricting the rule to `/*.html`; the workers won't load.

### CDN rewriting iframe pages

If your site is embedded in an iframe (e.g. for a presentation), the *parent* page must also send the COOP/COEP headers. Otherwise the iframe is treated as cross-origin and `SharedArrayBuffer` is denied. The iframe path is fragile; native pages are easier.

### Cross-origin asset fetches

Loading samples from a third-party CDN requires that CDN to send `Cross-Origin-Resource-Policy: cross-origin` (or `Access-Control-Allow-Origin: *` plus `crossorigin="use-credentials"` on the fetch). Otherwise the browser refuses the resource in an isolated context. Self-host your samples or proxy them.

## "I'm doing something weird and nothing makes sense"

A short list of "have you considered" things that come up for advanced users:

- **The audio worklet is a snapshot.** When you press play, the project graph is *serialized* and shipped to the worklet. Live changes via `editing.modify()` propagate via `SyncSource`, but if you reach around the SDK and mutate something directly (don't), the worklet's copy stays unchanged.
- **`Map`/`Set` with `UUID.Bytes` won't deduplicate.** UUIDs are byte arrays; JavaScript's `Map` compares by reference. Use `UUID.newSet` / `UUID.newMap`.
- **`Set` lookups on box graphs are slow** — boxes are stored in `SortedSet`s keyed by UUID. Don't iterate the entire graph in a render loop; pre-cache pointer references.
- **The dev server fast-refresh sometimes leaves stale subscriptions.** If you change a subscriber's closure during HMR and the engine doesn't update, full-reload (Cmd+R) to clear.
- **Recording with `olderTakeScope` set to a value the SDK doesn't recognise** — the SDK accepts `"none"`, `"all"`, or `"previous-only"`. Other strings silently fall through to the default.

## When all else fails

- **`console.log` from the worklet ends up in `engineToClient.log()`** which routes to the main thread console. So `console.log("WORKLET", x)` inside a processor *does* show up.
- **Open the system DSP-load meter** — `project.engine.preferences.settings.debug.dspLoadMeasurement = true` enables the HRClock-based meter (see [internals/01](./internals/01-engine-processor.md#further-reading)). If the load reads above 100 (an integer percent of the block budget), you're dropping audio.
- **Reduce to a minimal repro.** Start from one of the smallest demos in [`src/demos/`](https://github.com/naomiaro/opendaw-test/tree/main/src/demos) and add complexity until the bug appears. If your problem reproduces in a demo-sized component, it's probably an SDK issue; file a bug. If it doesn't, the issue is somewhere in your app code.
- **Read the relevant chapter's "Common Issues" section.** Each major chapter (Ch. 02, 04, 06, 07, 08) has scenario-specific gotchas. This chapter covers the cross-cutting ones.
