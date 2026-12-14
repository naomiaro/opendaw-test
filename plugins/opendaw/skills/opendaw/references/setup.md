# Setup: booting the SDK in a page

Everything between "npm install" and a project that plays: page headers, serving the SDK's runtime files (worker,
engine, wasm, stock plugins) and the worklet processors, the install order, `ProjectEnv`, samples, the AudioContext, the notifier, preferences. A working,
browser-tested boot is `templates/bootstrap.ts` (+ `templates/runtimeNotifier.ts`); copy them and adapt.

Contents: Packages · Page requirements · Files to serve · Boot order · ProjectEnv · Samples and OPFS ·
AudioContext · RuntimeNotifier · Engine preferences · Output devices · TypeScript · Dev server and HMR

## Packages

- Depend on `@opendaw/studio-sdk`; it pins the matching sub-packages (`@opendaw/studio-core`, `-adapters`,
  `-boxes`, `-enums`, `-core-wasm`, `@opendaw/stock-plugins`, `@opendaw/lib-*`). Code imports from the sub-packages. Under a strict package
  manager (pnpm without hoisting) declare the sub-packages you import as dependencies at the versions the SDK
  pins, or imports of transitive packages fail.
- Upgrade by bumping `@opendaw/studio-sdk` only. After an upgrade clear the bundler's dependency cache (Vite:
  `node_modules/.vite`), or the dev server keeps serving the old SDK.
- The installed version: `node_modules/@opendaw/studio-sdk/package.json`. The sub-packages carry their own,
  different version numbers.
- The SDK is AGPL-3.0-or-later (a commercial licence is also offered by its author).

## Page requirements

- Cross-origin isolation, because the engine shares memory with the page (`SharedArrayBuffer`). Serve the page
  and everything it loads with
  `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, over HTTPS or
  localhost. Check `crossOriginIsolated` at boot and fail loudly; without it the SDK breaks later and obscurely.
- Under `require-corp`, cross-origin subresources (fonts, CDNs, images) need CORS or
  `Cross-Origin-Resource-Policy`; a web-font `<link>` needs `crossorigin` on both the preconnect and the stylesheet.
  A documentation site served from the same host usually must be excluded from these headers.
- With a Content-Security-Policy: `'wasm-unsafe-eval'` in `script-src`, `blob:` in `worker-src`.

## Files to serve

The SDK's runtime files live under ONE served folder, `/opendaw` by default (`SdkAssets.DefaultBase`):

| Under the folder | From | Loaded by |
|---|---|---|
| `workers-main.js` | `@opendaw/studio-core` | the main worker (`Workers.install`, called by `SdkAssets.install`) |
| `engine/wasm-processor.js`, `engine/wasm-offline-worker.js`, `engine/wasm-job-worker.js` | `@opendaw/studio-core-wasm`, `@opendaw/lib-wasm-worker` | `WasmEngine.install`, called by `SdkAssets.install` |
| `engine/wasm/engine.wasm`, `engine/wasm/stretch_wasm.wasm`, `engine/wasm/plugins/*.wasm` | `@opendaw/studio-core-wasm/dist/wasm/**` | the engine |
| `plugins/` (`catalogue.json`, each stock device's module and editor) | `@opendaw/stock-plugins/dist/plugins` | `PluginPackages.serve`, called by `SdkAssets.install` |
| `nam.wasm` | `@opendaw/nam-wasm` | `NamWasm.install`, called by `SdkAssets.install` |

`SdkAssets.urls(base)` lists them. Two ways to serve the folder:

- Vite: add `openDAW()` from `"@opendaw/studio-sdk/vite"` to `plugins` (option `base`, default `/opendaw`). It serves
  the files from `node_modules` in the dev and preview servers (with the cross-origin isolation headers on every
  response) and emits them into the build. Webpack and Next have wrappers of their own
  (`@opendaw/studio-sdk/webpack`, `/next`).
- Any other tool: `npx opendaw-sdk copy <folder>` (e.g. `public/opendaw`) copies them, again only when the SDK changed;
  it refuses a non-empty folder it did not write.

The worklet processors are separate: `@opendaw/studio-core/processors.js` (the meter and recording worklets), loaded
by `AudioWorklets.install(url)`; with Vite, `import WorkletsUrl from "@opendaw/studio-core/processors.js?url"`.
(.d.ts: @opendaw/studio-sdk/dist/SdkAssets.d.ts, dist/node/vite.d.ts; the file list: dist/node/SdkAssetFiles.js)

Serve `.wasm` as `application/wasm`. `WasmEngine.ensureReady(context)` resolving `false` means the binaries did not
load (404, wrong folder, wrong MIME) — the WASM engine is the SDK's only engine, so treat it as fatal. A missing
file on a dev server with an SPA fallback comes back as HTML with status 200; check the content type when probing.

## Boot order

Once per page:
1. `AnimationFrame.start(window)` (`@opendaw/lib-dom`). The SDK never starts the frame loop, and the engine's
   main-thread view (`engine.position`, `isPlaying`, `isRecording`, recording finalization, peaks) advances only on
   frames. Without it audio plays while every observable stands still.
   (measured: the templates' boot page with the loop stopped reads audible output, `isPlaying` false, position 0)
2. `await SdkAssets.install(base?)` (`@opendaw/studio-sdk`): starts the main worker, installs the NAM wasm and the
   WASM engine, and loads the stock plugins' catalogue. Without the catalogue no stock device can be created ("no
   schema for '<Name>DeviceBox'"). A second call with the same folder returns the first call's promise; another
   folder panics. The promise never rejects on a wrong folder, an HTML fallback or a COEP-blocked script — it stays
   pending, so race it against a deadline. The worker install inside it still asserts on a second page-wide install
   from another copy of the module (hot reload: guard on `window`, not in a module).
3. `AudioWorklets.install(workletsUrl)`.

Per AudioContext / project:
4. `const audioWorklets = await AudioWorklets.createFor(audioContext)`.
5. `await WasmEngine.ensureReady(audioContext)` → must be `true`.
6. `const project = Project.new(env)` (below). Set the tempo inside a transaction:
   `project.editing.modify(() => project.timelineBox.bpm.setValue(bpm))`.
7. `const engineNode = project.startAudioWorklet()` — it connects output 0 (the main mix) to the destination.
   The node has two outputs: 0 is the main mix, 1 the monitoring return. A bare `connect(target)` takes output 0
   (Web Audio's default); output 1 is reached only by `connect(target, 1)`.
8. `await project.engine.isReady()`.

## ProjectEnv

`Project.new({ audioContext, audioWorklets, sampleManager, soundfontManager, sampleService, soundfontService })`
(`.d.ts: @opendaw/studio-core/dist/project/ProjectEnv.d.ts`; optional `createEditing`, `storeArmed`).

- `sampleManager: new GlobalSampleLoaderManager(provider)` where `provider.fetch(uuid, progress)` returns
  `Promise<[AudioData, SampleMetaData]>` (`progress` is a `Progress.Handler`, i.e. `Procedure<unitValue>`;
  .d.ts: @opendaw/studio-core/dist/samples/SampleProvider.d.ts). Build `AudioData` with `AudioData.create(rate, frames, channels)` and copy
  each channel into `data.frames[i]` (shared memory the engine reads). `SampleMetaData` is
  `{ name, bpm, duration, sample_rate, origin: "openDAW" | "recording" | "import", key?, custom? }` (`key` a free
  string: a musical key such as "G Major" or "D Harmonic Minor", a bare root, or a note sequence).
  A second argument `{ store: false }` keeps fetched samples in memory only: OPFS is never read or written, for a
  page that only plays a project (default `true`; with `false` any `retain` is ignored; `GlobalSoundfontLoaderManager`
  takes the same option).
  The class is `GlobalSampleLoaderManager`; there is no `DefaultSampleLoaderManager` export, and no
  `OpenSampleAPI.fromAudioBuffer()`: an `AudioBuffer` becomes `AudioData` by the channel copy above (.d.ts:
  @opendaw/studio-core/dist/samples/GlobalSampleLoaderManager.d.ts; no `DefaultSampleLoaderManager` or `OpenSampleAPI`
  in any @opendaw/*/dist .d.ts).
- `soundfontManager: new GlobalSoundfontLoaderManager(provider)`; a provider that throws is fine for an app without
  soundfont instruments.
- `sampleService: new SampleService(audioContext, BpmDetector.Unknown)` — needed for recordings to be saved.
  The detector runs only when a bpm is not given; pass a real one (`analysis.md`) to detect.
- `soundfontService`: `new SoundfontService()` fetches openDAW's soundfont catalogue from its API at construction
  (a CORS error off openDAW's own origin). A project only forwards it into the env of its copies; an app that does
  not browse soundfonts passes a guard object (the template's Proxy throws with a clear message if anything uses it).

## Samples and OPFS

- A sample is addressed by the uuid of its `AudioFileBox`. The loader asks the provider for that uuid as soon as a
  box points at it, so make the audio available (e.g. put the buffer in the provider's map) BEFORE creating the box.
- The loader stores every fetched sample in OPFS (`samples/v2/<uuid>/`, per origin — the port is part of the
  origin) and on a later load reads that copy **before** asking the provider. So a uuid must always mean the same
  audio: new content gets a new uuid.
- Nothing deletes a valid stored sample by itself. Recordings are stored there too, and a deleted take is only
  marked in `samples/v2/garbage.json` (`SampleGarbage.purge(inUse?)` deletes). An app that makes fresh uuids per
  session grows this folder without bound; sweep or purge it deliberately (`Workers.Opfs.delete(path)`, then check
  with `Workers.Opfs.exists(path)` — `delete` reports no failure). Never delete a sample a live page may still
  read: a recording is read back from storage after it is saved and again on undo of its deletion; storage is its
  only copy. `navigator.storage.estimate()` under-reports; sum file sizes to measure.
- `queryLoadingComplete()` resolves when loading has finished, including when a sample FAILED (it then plays as
  silence): read `project.sampleManager.getOrCreate(uuid).state` afterwards.

## AudioContext

- Create it without `sampleRate` to take the output device's rate; a forced rate runs resampled. The rate is
  the DEFAULT output's at creation time (plugging in headphones can change it for the next page load), and
  `setSinkId` later does not change it.
- One engine context per page: `WasmEngine.ensureReady` registers the engine processor on the FIRST context it
  sees and returns `true` for later ones without registering it, so a project on a second context fails at
  `startAudioWorklet`. Share one context between a page's projects; a project at another rate needs a page load
  (the template throws on a rate that differs from the shared context's).
- Autoplay: the context starts `suspended`. `engine.play()` resumes a `"suspended"` context itself, then plays
  (`EngineFacade` `#play` through `AudioContexts.resume`, which raises a "Audio Device Unavailable" notice if the
  resume is refused; measured under a real click with the context autoplay-blocked:
  https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-08-skill-claims/note.md, claim 17).
  It checks only `"suspended"`, not Safari's `"interrupted"`. `scheduleClipPlay` does not resume the context: the
  launch waits and sounds only once it is resumed (measured). Resume inside the user gesture before a launch, and
  before `play()` too to cover the other states:
  `if (ctx.state !== "running") await ctx.resume(); project.engine.play();`. iOS Safari can re-suspend after the
  page is backgrounded; check again on every Play or launch.
- Only a TRUSTED click resumes audio: a programmatic `button.click()` in a test does not (testing.md).

## RuntimeNotifier

The SDK asks the app questions through `RuntimeNotifier` (`@opendaw/lib-std`): `approve`, `info`, `notify`,
`progress`. With nothing installed **`approve` resolves `true`** without asking anyone and the rest do nothing: e.g.
a recording that could not be stored is offered as a download nobody approved. Install one UI once per page with
`RuntimeNotifier.install(notifier)` (a second call asserts; `RuntimeNotifier.installed` tells) before the first SDK
call that may ask. `templates/runtimeNotifier.ts` is a plain-DOM one. Keep `info()` resolving at once (SDK flows
await it); the "MIDI Blocked" question answers yes by opening a studio-only manual page, so show it without its
approving button.

## Engine preferences

`project.engine.preferences.settings` — metronome (`enabled`, `gain` dB, `beatSubDivision`), recording
(`countInBars`, …), playback (`truncateNotesAtRegionEnd`, …). They persist in `localStorage["engine-preferences"]`
for the whole origin, so a value set in one session or page is there in the next: set what your app depends on at
boot rather than assuming defaults. Types: `.d.ts: @opendaw/studio-adapters/dist/engine/EnginePreferencesSchema.d.ts`.

## Output devices

`AudioDevices` covers inputs. For outputs: `navigator.mediaDevices.enumerateDevices()` filtered to
`kind === "audiooutput"` with a non-empty `deviceId` (labels need a granted permission), and
`audioContext.setSinkId(id)` where `"setSinkId" in AudioContext.prototype` (Chromium only).

## TypeScript

The SDK's declarations name two DOM types missing from TypeScript's lib (`FileSystemSyncAccessHandle`,
`AudioPlaybackStats`). With `skipLibCheck: false`, declare them empty in a `.d.ts`:
`interface FileSystemSyncAccessHandle {}` and `interface AudioPlaybackStats {}`.

## Dev server and HMR

- A hot reload re-runs your boot: the worker install inside `SdkAssets.install` asserts "already installed" when the
  module state that guards it is new, and components that create boxes on
  mount recreate them (effects come back with default parameters). Judge audio behaviour on a fresh page load.
- A page restored from the back/forward cache, or one Chrome froze in the background, can resume with its worklet
  clock at half speed (vendor-issues.md): reloading on `pageshow` with `event.persisted` is the simple guard.
