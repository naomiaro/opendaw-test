---
name: opendaw
description: Use when writing, reviewing or debugging code that uses the openDAW SDK (@opendaw/studio-sdk, @opendaw/studio-core, -adapters, -boxes, lib-std, the WASM engine) — booting a project in a page, box-graph edits and undo, Option values, recording or MIDI capture, playback, regions and fades, automation, effects, instruments, clips, offline export, tests — or when an openDAW page is silent, frozen, never finishes a recording, or an edit seems lost.
---

# openDAW SDK

Rules, API shapes and browser workarounds for apps built on the openDAW SDK, verified against
**`@opendaw/studio-sdk` 0.1.11**. Most openDAW mistakes compile and fail silently: a Play that does nothing, a
`?.` that reads `undefined`, a write that lands on a stale box. The rules below are the ones that bite first; the
references hold the rest by topic.

## First: check the installed SDK version

Run `bash scripts/check-sdk.sh` (in this skill's folder) from the app's directory. `match` → the references
describe this SDK. `MISMATCH` → treat every rule as a hypothesis: confirm names and signatures in
`node_modules/@opendaw/*/dist/**/*.d.ts` before relying on them, and read `references/upgrades.md`.

## Second: open the reference for your task — before writing code

The rules below are only the ones that bite first. Each task's other traps (and the right API for it) are in its
reference file: read the row's file BEFORE writing or reviewing code for that task, even when the task looks
simple. Booting a page? Start from `templates/bootstrap.ts`, not from scratch.

| Task | Read |
|---|---|
| Option, transactions, pointers, undo, observables, adapters, collections, PPQN | `references/core.md` |
| Booting: headers, serving worker/wasm files, ProjectEnv, samples, OPFS, AudioContext, notifier, preferences | `references/setup.md`, `templates/bootstrap.ts` |
| Recording audio: captures, arming, takes, count-in, latency, monitoring, live peaks, finalization | `references/recording.md` |
| MIDI: devices, CaptureMidi, note regions/events, MIDI output, grooves | `references/midi.md` |
| Transport, regions, fades, voices, overlaps, waveforms, markers, buses and groups | `references/playback.md` |
| Play modes, warp markers, tempo map and events, signatures, tuning | `references/time-pitch.md` |
| Automation tracks and events, parameter adapters, automation recording | `references/automation.md` |
| Modulators (LFOs and friends) | `references/modulation.md` |
| Effects: insert, built-in parameters, containers (bundler, composites, macros), scriptable devices, MIDI effects | `references/effects.md` |
| Instruments: Tape, Vaporisateur, Nano, Cubed, Neon, Apparat | `references/instruments.md` |
| Clip launcher | `references/clips.md` |
| Offline render, export, stems, presets, project copies | `references/export.md` |
| The WASM engine: install, outputs, delay compensation, DSP load, loudness, live streams | `references/engine.md` |
| BPM detection | `references/analysis.md` |
| React / UI: frame loops, canvases, overlays, gestures | `references/react.md` |
| Tests: box graph in Node, engine in Node, jsdom, browser verification | `references/testing.md` |
| SDK behaviour by design, with workarounds | `references/limitations.md` |
| Browser and platform issues (Chromium, Firefox, WebKit) | `references/vendor-issues.md` |
| Versions: what changed, upgrading | `references/upgrades.md` |

## The rules that fail silently

1. **Start the frame loop.** Call `AnimationFrame.start(window)` (`@opendaw/lib-dom`) once at boot. The SDK
   never does, and the engine's main-thread view (`engine.position`, `isPlaying`, `isRecording`, meters) only
   advances on frames: without it audio plays and every observable stands still. (Recording itself does not need
   frames.)
2. **`Option` is always truthy.** `if (!opt)`, `opt?.x` and `opt ?? y` never see `Option.None`. Use
   `isEmpty()` / `nonEmpty()` / `unwrap()`. `findBox`, `targetVertex`, `optFile`, `peaks`, effect chains and
   `editing.modify(...)` all return Options.
3. **Every box write goes inside `project.editing.modify(() => …)`**, synchronously. It returns `Option<R>` of
   the callback's value. An early `return` still commits; only a `throw` rolls back. One `modify` is one undo step
   (`modify(fn, false)` instead joins the next marked one); `editing.append` adds a second commit to the same step. Never call `modify` inside `editing.subscribe`.
4. **What waits for the commit.** An adapter's collection does not list boxes created in the running transaction
   (even via the adapter's own `createEvent`), and `project.captureDevices.get(uuid)` does not know a new capture
   yet. Create in `modify`, then edit in `append` (same undo step) or a second transaction. Constructor-set
   pointers (`targetVertex`) DO read inside the transaction.
5. **Resume before Play and before a clip launch.** `engine.play()` resumes only a `"suspended"` context (not
   Safari's `"interrupted"`), and `scheduleClipPlay` resumes none: its launch waits silently.
   `if (ctx.state !== "running") await ctx.resume()` inside the click handler, every time (setup.md, AudioContext).
6. **Install a `RuntimeNotifier`.** Without one, every SDK `approve()` answers yes unasked and `info()` /
   `notify()` vanish. `templates/runtimeNotifier.ts`.
7. **Boxes held across undo are stale.** Undo restores a new instance under the same uuid; writes to the old
   one go nowhere. Keep uuids, re-resolve with `boxGraph.findBox(uuid)`. `box.delete()` on a detached box is
   silent.
8. **Box fields do not clamp.** A declared range is not enforced (`volume.setValue(12)` plays +12 dB); value
   mappings clamp unit values but pass NaN. Clamp and reject non-finite values at your setter. `position` is
   Int32 PPQN: `Math.round` anything computed from seconds.
9. **Collections are not arrays.** `unit.tracks.values()` (no `.adapters()`), `track.regions.adapters.values()`
   (a `SortedSet`; `flatMap` does not flatten it). Discover regions through adapters, never by scanning
   `boxGraph.boxes()`.
10. **`SampleLoader` has `subscribe()` only, and calls back synchronously when already loaded/failed.** Read
    `loader.state` first; `queryLoadingComplete()` also resolves for a sample that FAILED.
11. **A sample uuid is forever.** Fetched samples are cached in OPFS and read back before your provider is
    asked: new audio needs a new uuid. Nothing deletes them; recordings live only there.
12. **Every new project has a master Maximizer.** Level measurements and "true level" renders include it until
    you remove it (export.md).
13. **A take is ready when its loader is.** Every stop keeps the takes (`project.stopRecording()` pauses where
    it is, `engine.stop(true)` rewinds), but the audio is saved afterwards: resolve the take's loaders at the stop
    and wait on them (`SampleLoader.loaded`, after checking `state`, with a timeout), not on the transport or
    `queryLoadingComplete()`. A refused microphone shows as `capture.armed` turning false (recording.md).
14. **Pass a guard, not `new SoundfontService()`, unless you browse soundfonts.** Its constructor fetches openDAW's
    catalogue from openDAW's own API (a CORS error elsewhere); the project only forwards it to copies
    (`templates/bootstrap.ts`).
15. **Render offline from `project.copy()`, never the live project,** with a deadline on every await of the
    renderer; change the copy (loop off, Maximizer removed), not the original (export.md).
16. **Use `project.api` when it has the operation** (`createInstrument`, `createNoteRegion`, `createTrackRegion`,
    `createAutomationTrack`, `insertEffect`): hand-built boxes miss mandatory pointers, seed events and overlap
    handling. `createTrackRegion` also clips the regions it covers.
17. **Verify audio by the output signal**, never by `isPlaying` or a disabled button, and start audio in tests with
    a trusted click (testing.md).

## Working method

- Confirm every SDK name against the installed `.d.ts` before writing it; when behaviour matters, read the SDK
  source at the installed release's tag (`@opendaw/studio-sdk@<version>` in the openDAW repository), not main.
- Prefer the adapter layer (`project.rootBoxAdapter`, `project.boxAdapters.adapterFor`) to raw box fields.
- openDAW is AGPL-3.0-or-later. This skill describes it and its snippets are original; do not paste SDK source
  into code whose licence differs.
