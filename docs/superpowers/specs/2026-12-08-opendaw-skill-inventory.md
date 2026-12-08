# opendaw skill — knowledge inventory (target: SDK 0.0.192)

In-flight working document for the public `opendaw` skill. Every section of this repo's CLAUDE.md files
and the two `docs/known-*` registers is classified, so the skill's content can be chosen before
anything moves. Delete this file in the PR that ships the skill.

Installed SDK at inventory time: `@opendaw/studio-sdk` 0.0.192.

## Classes

| Class | Meaning | Goes to |
|---|---|---|
| PORTABLE | SDK behaviour, API shape or gotcha that holds for any app on 0.0.192 | skill reference file |
| TEMPLATE | a repo helper whose idea is portable; the skill carries a generic snippet | skill `templates/` or the topic file |
| REPO | this repo only: audits, sweeps, registers, demo UI, conventions, PR rules | stays here |
| HISTORY | version history, fixed-defect narrative | `references/upgrades.md` (or dropped) |
| CHECK | portable claim that may be stale or wrong for 0.0.192 | verify before it enters the skill |

## Proposed skill layout

```
plugins/opendaw/
  .claude-plugin/plugin.json
  skills/opendaw/
    SKILL.md                 version check + ~15 silent-bug rules + routing table
    scripts/check-sdk.sh     installed version vs stamp
    scripts/lint-antipatterns.sh
    templates/               bootstrap, notifier, sample sweep, peaks painter, deadline …
    references/
      core.md          Option, box graph, editing/transactions, observables, adapters, UUID, PPQN
      setup.md         ProjectEnv, workers, wasm serving, COOP/COEP, AudioContext resume, notifier, OPFS
      recording.md     capture, takes, latency, monitoring, peaks while recording
      midi.md          devices, CaptureMidi, note regions/events, MIDI output, grooves
      playback.md      transport, loop area, fades, regions, voices, mixer/buses, markers
      automation.md    value regions/events, parameter adapters, latch recording, simplifier
      effects.md       insertEffect, built-in params, scriptable devices, MIDI effects as pull links
      instruments.md   Nano, Cubed, Neon, Vaporisateur, Apparat, instrument adapters
      time-pitch.md    play modes, warp markers, tempo map/events, tuning
      modulation.md
      clips.md
      export.md        OfflineEngineRenderer, stems, mutate-copy, WavFile, presets, transfers
      engine.md        WASM engine façade, PDC, DSP load, loudness, metronome
      analysis.md      WasmBpmDetector
      react.md         AnimationFrame, CanvasPainter, overlays, gesture transactions
      testing.md       box graph in Node, sync mirror, engine.wasm in Node, real-click rule
      limitations.md   from docs/known-sdk-limitations.md
      vendor-issues.md condensed from docs/known-vendor-issues.md
      upgrades.md      starts at 0.0.192 (see "History" below)
```

`testing.md` is new — not in the original target list, but the root CLAUDE.md's Node-fixture and
sync-mirror notes are among the most portable things in the repo.

## Open items to resolve before content moves

### Conflicts between files — RESOLVED on branch `docs/claude-md-consistency-for-skill`
Verified against 0.0.192 (`Editing.modify<R>(…): Option<R>`; `constructorPointerOrder.test.ts` passes; rewritten
snippets type-checked in a scratch module). The same stale claims were also fixed in `documentation/07` and `/08`,
the mixer-groups page's reference text, and comments in `groupTrackLoading.ts`, `convolverContent.ts`, `patternContent.ts`.

1. **Same-transaction `output.refer()` after `createInstrument`.** The root says it is correct (regression
   test `src/lib/constructorPointerOrder.test.ts`). `playback/CLAUDE.md` 151-153 and 214-239 (mixer groups,
   `AudioBusFactory`) still say it races / dual-routes. The root is likely right; fix playback.
2. **`editing.modify()` return value.** The root says it forwards `Option<R>`. `midi/CLAUDE.md` 36-47
   uses the outer-variable workaround and says it doesn't. Use the root form.
3. **TDZ in snippets.** The snippet at `recording/CLAUDE.md` 25-29 calls `sub.terminate()` inside the
   callback — the exact pattern the root warns against. Use the pre-check form.
4. **`boxes().find` placeholder.** `recording/CLAUDE.md` 265-294 step 1 contradicts "avoid
   `boxGraph.boxes()`".

### CHECK — verified against 0.0.192 on 2026-12-08 (branch `docs/skill-check-claims`)
Outcome per item: soundfontService — holds (only forwarded); adapter lists — hold except `.volume`/`.panning`/
`.mute`/`.solo`, which live under `.namedParameter` (fixed); recordMode — holds; queryLoadingComplete — holds
(waits for the processor's `#pendingResources`); fade-in on cut/copied regions — STALE, measured applying
(`debug/2026-12-08-fade-in-cut-region/`); clips loop-only — holds (and `.claude/local.md` pointer removed);
quantization — WRONG, the grid is per track (fixed); stretch_wasm.wasm — ships in `studio-core-wasm/dist/wasm/`
(documented); ScriptCompiler gap — documented. Original list:
- Root 45-49: SDK never reads `soundfontService` ("verified in 0.0.129").
- Root 252-300: the full adapter API lists (RootBoxAdapter, AudioUnitBoxAdapter, TrackBoxAdapter).
- `recording` 309-310: `captureBox.recordMode` has no runtime consumer.
- `recording` 376-386: `queryLoadingComplete` multi-device claim.
- `playback` 324-328: a fade-in on a newly created region may not apply (likely predates the #312 fix).
- `clips` 20-32, 34-45: the engine reads only `triggerMode.loop`, and the quantization rules (compiled
  wasm, so the check needs the crate at the 0.0.192 tag).
- `analysis` 3-23: the `stretch_wasm.wasm` URL is served by this repo's Vite plugin — the skill must say how
  a consumer serves it.
- Gap: `ScriptCompiler` at 0.0.192 also has `replace(...)`, `wrapView` and optional `records`/`buffers`
  (undocumented here).
- Gap: `AudioBusFactory.create` takes an optional 6th `destination?: AudioBusBox`.

### Public-safety hits (must not reach the skill)
- `export` 137-153: private LFS repo name and a `~/Code` path (REPO section; keep out).
- `clips` 23-24: `.claude/local.md` and "openDAW checkout" — rewrite as "the upstream source at the release tag".
- `warp` 107: `.claude/local.md` (REPO).
- `playback` 337: "Andre confirmed 2026-05-21" — state the rule, not the conversation.
- Root: XERJ section, `.claude/local.md`, `/Users/...` paths, every private-product mention (all REPO).
- All PORTABLE text: strip repo-relative paths (`src/lib/…`, `debug/…`, `scripts/…`) and audit page names.
  Upstream crate paths (`voice.rs`, `clip_sequencer.rs`) are fine as pointers, never as quoted code (AGPL).

### Duplicates (one copy in the skill)
- Stop rule (`stopRecording` vs `stop(true)`): 3× in `recording`.
- SampleLoader subscribe-only/TDZ: root + `recording`.
- FadingAdapter: root + `playback`.
- `createTrackRegion` seed/overlap/append: root + `automation`.
- isAttached after undo: root + `automation`.
- WarpMarkerGuard: root + `warp`.
- Signalsmith cents clamp, setPosition gating while playing: `playback` + `warp`.
- loopArea default (disabled, 0–15360): `automation` + `warp`.
- Offline-renderer contract: `export` + `engine`.
- Master Maximizer + `mutateCopy`: root + `midi`.
- Grooves: root + `midi` + `effects`.
- Devices discriminators, CanvasPainter debounce, SortedSet `flatMap`: root + `effects`/`instruments`.
- Output device enumeration, measured round trip, monitoringMode-not-a-box-field: root + `recording`.

### Portable rules buried in REPO sections (lift them out)
- An offline render is frame-accurate inside a 128-frame block: a click or region starting on a whole frame
  plays on that frame (`export` harness).
- A recording ends at the engine's stop stamp, netted by the start's latencies. RecordAudio waits for the
  frames in flight; a tail still missing after the shortfall + 1 s trims the take (`recording` harness).
- Load every AudioWorklet module before the first take: one still loading delays the take's first frame
  (117 ms measured) (`recording` harness).
- Each `MediaStreamAudioSourceNode` has its own start delay (0–4 quanta): raw multi-input skew is the
  browser, not the SDK (`recording` harness → vendor-issues).
- On a hidden page the take's file, first region and stop finalization go on, but the live region length
  and the engine's main-thread view freeze; `alert()` blocks frames and worker messages (`recording`).
- `engine.recordingStart` is `ObservableOption<{contextTime, position}>`, stamped at the first quantum's END
  (`midi` audit).
- The MIDI recorder reads the capture's raw note signals BEFORE the MIDI effect chain (`midi` audit).
- An empty `MIDIOutputBox` id → device −1, the engine queues nothing. `MIDIOutputBox` lives under
  `rootBox.outputMidiDevices` (`delayInMs` default 10, `sendTransportMessages`) (`midi` audit).
- `Recording.start` with zero armed captures still stamps `recordingStart` and records nothing (`midi`).
- Arpeggio walks the ABSOLUTE grid; Nano gain = gain × velocity, so velocity 0 is silent (`midi` semantics).
- A note on a groove cell boundary never moves (`midi` Zeitgeist guide).
- MIDI event sample offset is floored, not quantized to the quantum (`midi` placement).
- `CaptureAudioBox.inputLatency` is in seconds: −2 = inherit, −1 = outputLatency; the metronome is mixed after
  master (`midi` combined).
- The engine combines the authored clip fade and the 20 ms declick by min, never by product. Each region plays
  to its end and releases over ~20 ms, and fades in when it starts mid-source; at a cut seam the two sum to
  the original (`playback`).
- Finalize applies RDP (ε = 0.01) to floating params on Stop and on every loop wrap (`automation`).
- Device MANUALS in the upstream repo (`packages/app/manual/public/devices/…`) are the first source of a
  device's documented intent (root, Build & Verification).

## History → `references/upgrades.md`

The first version targets 0.0.192 only, so `upgrades.md` starts as a stub with the 0.0.192 entry. Material
for later back-fill (from `changelogs/` and these HISTORY rows): touch API removed (0.0.170), TS engine
and `AudioOfflineRenderer` removed (0.0.161), `WavFile` moved to lib-dsp, effect display names changed,
`SampleService` BpmDetector arg (0.0.167), `createTrackRegion` seeding (0.0.167), engine worklet 2 outputs
(0.0.133), PeaksPainter `renderBlocks` → `renderPixelStrips` (0.0.126), and the fixed-defect narratives
(#311, #312, #363, #419, #480, #491–#494, #523, #530, #537, #574–#579).

---

## Root `CLAUDE.md` (1,357 lines)

| Lines | Section | Class | Target | Notes |
|---|---|---|---|---|
| 3-5 | Project overview | REPO | — | |
| 8-43 | pointerHub reactive subscriptions | PORTABLE | core | |
| 45-49 | SoundfontService proxy guard | TEMPLATE + CHECK | setup | `projectSetup.ts`; re-verify "never read" |
| 51-56 | Master Maximizer created by default | PORTABLE | export | `removeMasterMaximizer` → TEMPLATE |
| 58-84 | Stored samples swept at page load | PORTABLE + TEMPLATE | setup | OPFS/SampleGarbage facts portable; web-lock sweep `storedSamples.ts` TEMPLATE |
| 86-93 | SampleService | PORTABLE | setup | strip history |
| 95-121 | Engine state observables | PORTABLE | engine / recording | anchors detail → recording |
| 123-134 | Measured round trip | PORTABLE | recording | audit refusal sentence REPO |
| 136-151 | Engine preferences | PORTABLE | setup | strip "0.0.87+" |
| 153-162 | AudioContext suspension | PORTABLE | setup | resume listener → TEMPLATE |
| 164-169 | Engine worklet 2 outputs; `renderOfflineSlice` `mutateCopy` | PORTABLE | engine / export | strip history |
| 171-177 | Output device enumeration | PORTABLE | setup | Web platform |
| 181-198 | Option types always truthy | PORTABLE | core | SKILL.md top rule |
| 200-207 | Tape vs Track terminology | REPO | — | kernel: Tape = audio-recording instrument |
| 209-228 | Box graph API names, stale held box, detached delete | PORTABLE | core | drop test-file / #480 refs |
| 230-241 | Sample manager setup | PORTABLE | setup | |
| 243-250 | Peaks via adapter layer | PORTABLE | playback | CanvasPainter → TEMPLATE |
| 252-300 | Root/AudioUnit/Track adapter APIs | PORTABLE + CHECK | core | verify full lists |
| 302-337 | Collections, `.values()`, SortedSet | PORTABLE | core | |
| 339-346 | Shared adapter utilities | TEMPLATE | core | `adapterUtils.ts` |
| 348-364 | Master bus, no `boxes()` scans, typed `.box` | PORTABLE | core | |
| 366-371 | No `modify` inside `editing.subscribe` | PORTABLE | core | |
| 373-405 | Region guards, labels-as-metadata, visitor, Devices | PORTABLE | core | `compLaneUtils.ts` → TEMPLATE |
| 407-426 | VaryingTempoMap, FadingAdapter | PORTABLE | time-pitch / playback | |
| 428-454 | BoxAdaptersContext, Project getters | PORTABLE | core | strip touch-API history |
| 456-479 | Grooves | PORTABLE | midi | drop "measured on the MIDI Effects page" |
| 481-487 | MarkerTrackAdapter | PORTABLE | playback | |
| 489-500 | Project tuning | PORTABLE | time-pitch | link published docs |
| 502-511 | Import locations, SignatureTrack layout | PORTABLE | core | `computeBarsFromSDK` → TEMPLATE |
| 513-541 | Observable shapes, decibel mapping, no clamping | PORTABLE | core | |
| 543-607 | `editing.modify`, pointer re-routing, createInstrument, createTrackRegion | PORTABLE | core | drop test-file refs, versions |
| 609-629 | RuntimeNotifier | PORTABLE + TEMPLATE | setup | default answers yes; `runtimeNotifier.ts` TEMPLATE; #574 HISTORY |
| 631-656 | monitoringMode, UUID.Bytes, Safari formats, PPQN ints, dropped files | PORTABLE | recording / core / vendor-issues / playback | |
| 658-664 | Extending useEnginePreference | REPO | — | |
| 666-731 | AnimationFrame, terminate subs, CanvasPainter refs, fingerprints, overlays | PORTABLE | react | patterns; painter TEMPLATE |
| 733-1273 | Build & verification | REPO (mostly) | — | portable nuggets below |
| 1275-1285 | Adding a new demo | REPO | — | |
| 1287-1304 | Demo-specific index | REPO | — | model for the SKILL.md routing table |
| 1306-1319 | XERJ | REPO | — | public-safety |
| 1321-end | Reference files | REPO | — | |

Portable nuggets inside Build & Verification (733-1273):
- HTTPS + COOP/COEP for `SharedArrayBuffer`; exclude a docs site from `require-corp` (setup).
- `engine.play()` while the context is suspended is silently lost → resume first (setup, SKILL.md rule).
- A real (trusted) click is needed to start audio; a programmatic `.click()` is not (testing).
- A hidden page freezes the main-thread engine view; hidden-safe frame driver idea (limitations + TEMPLATE `hiddenSafeFrameDriver.ts`).
- bfcache half-speed restore and freeze → reload guard (vendor-issues + TEMPLATE `bfcacheReloadGuard.ts`, `freezeClockCheck.ts`).
- Vite HMR: "Workers are already installed"; remounts recreate effect boxes with default params (setup / react).
- WASM engine is the only engine (engine).
- Box graph in Node: fixtures, mandatory edges, minimal adapter context, `BoxEditing` (testing).
- SyncSource mirror + `engine.wasm` in Node (testing; note the relative-path imports).
- Value mappings clamp unit values but pass NaN (core).
- `skipLibCheck` off needs `FileSystemSyncAccessHandle` / `AudioPlaybackStats` declarations (setup TEMPLATE `types/sdk-dom-gaps.d.ts`).
- Bump `@opendaw/studio-sdk` only; sub-packages resolve transitively; never `file:` (setup).
- Clear `node_modules/.vite` after an SDK upgrade (setup).
- Output device rate and default output decide the context's rate (vendor-issues).
- Verify audio by the output signal, never by `isPlaying` (testing).
- `toEqual` on SDK fields compares structure; use `toBe` (testing).
- Byte-identical WAV SHA-256 to prove a render-path change; UUID order sets summing order (export).

## `docs/known-sdk-limitations.md` (110 lines)
Two entries (hidden-page engine view; adapter writes suspend automation while playing): PORTABLE →
`limitations.md`, minus repo page/note references.

## `docs/known-vendor-issues.md` (1,154 lines)
PORTABLE → `vendor-issues.md`. Decided 2026-12-08: a short description per entry (symptom, browsers,
workaround in a line or two) plus a References section linking each entry's full write-up in this repo's
register on GitHub and its tracker issue. Keep the measured-vs-watched split. "Hosting and tooling": the Cloudflare
`NODE_VERSION` entry is REPO; the TypeScript DOM-gap and Playwright `--mute-audio` entries are PORTABLE
(setup / testing).

## `documentation/` (20 chapters)
Human-facing; not copied. The skill links to the published `/docs/` pages per topic.

---

## `src/demos/recording/CLAUDE.md` (900 lines)

| Lines | Section | Class | Target | Notes |
|---|---|---|---|---|
| 3-38 | startRecording / stopRecording vs stop(true) | PORTABLE | recording | fix TDZ snippet (25-29) |
| 40-91 | Audio input & capture, arming, setArm, filterArmed | PORTABLE | recording | strip "0.0.133+" |
| 93-106 | Recording preferences, EngineSettings | PORTABLE | recording | |
| 108-123 | How takes work (loop area, wrap anchor) | PORTABLE | recording | strip "used to" |
| 125-133 | Input latency compensation | PORTABLE | recording | add: stored round trip overrides |
| 135-138 | capture.armed not a box field | PORTABLE | recording | |
| 140-162 | Monitor signal chain | PORTABLE | recording | ~24 ms late = observation |
| 164-171 | Monitor setters, output device | PORTABLE | recording | |
| 173-179 | Stored round trip API | PORTABLE | recording | dup root |
| 179-185 | assertNoStoredRoundTrip; calibration page | REPO | — | |
| 187-195 | Never stop(true) during finalization | PORTABLE | recording | dup, merge |
| 197-220 | SampleLoader subscribe-only, error, timeout | PORTABLE | core | dup root |
| 205-213 | Unstored recording download offer | PORTABLE | recording | strip refs |
| 222-226 | AnimationFrame for rendering only | PORTABLE | react | dup |
| 228-233 | Region discovery; onAdd vs onAdded | PORTABLE | core | |
| 235-240 | Don't gate AnimationFrame on React refs | TEMPLATE | react | |
| 242-252 | Take numbering | PORTABLE | recording | drop repo helpers |
| 252-263 | Find takes via getAllAudioRegions | TEMPLATE | recording | |
| 265-294 | Live peaks (PeaksWriter) | PORTABLE | recording | fix `boxes().find` |
| 296-308 | Capture settings in modify; monitoring auto-arms; refused input disarms | PORTABLE | recording | strip version |
| 309-310 | recordMode has no consumer | CHECK | recording | |
| 312-332 | Peaks with count-in, PeaksWriter u0, take→track matching | PORTABLE | recording | |
| 334-356 | Loop take buffer layout, waveformOffset | PORTABLE | recording | strip history |
| 358-369 | 5 ms jump crossfade / 20 ms declick | PORTABLE | playback | |
| 371-374 | Playback read formula | PORTABLE | engine | |
| 376-386 | Recording → playback, multi-device barrier | PORTABLE + CHECK | recording | |
| 388-395 | Stop button behaviour | PORTABLE | recording | dup, merge |
| 397-401 | Loop takes finalize on wrap | PORTABLE | recording | |
| 403-414 | Synthetic getUserMedia input | PORTABLE | vendor-issues | |
| 415-421 | First take needs recordingStart | PORTABLE | recording | |
| 423-442 | Peaks AnimationFrame (useTapePeaks) | TEMPLATE | react | |
| 444-578 | Start-alignment harness | REPO | — | buried rules lifted above |
| 579-599 | Stale worklet currentTime; QuantumClock | PORTABLE | vendor-issues | |
| 600-708 | Probes, witness, register, profiles | REPO / HISTORY | — | |
| 709-745 | Hidden-page recording page | REPO | — | buried rule lifted |
| 747-884 | Input-latency calibration (branch API) | REPO | — | not in 0.0.192 |
| 886-900 | Reference files, hooks | REPO | — | |

## `src/demos/midi/CLAUDE.md` (616 lines)

| Lines | Section | Class | Target | Notes |
|---|---|---|---|---|
| 3-29 | MIDI devices, software keyboard, CaptureMidi, channel filter | PORTABLE | midi | |
| 31-49 | MIDI recording needs a synth | PORTABLE (fix) | midi | conflict #2 |
| 50 | Available instruments | PORTABLE | instruments | |
| 52-148 | NoteRegion/NoteEvent adapters, loopDuration, createEvent, delete() | PORTABLE | midi | drop repo file names |
| 150-165 | MIDI effect adapters; insert via midiEffectsFieldOf | PORTABLE / TEMPLATE | effects | |
| 167-203 | Instrument adapters | PORTABLE | instruments | |
| 205-219 | captureNoteOnCount; where a recorded note lands | PORTABLE | midi | |
| 221-226 | Loop switch | REPO (+kernel) | recording | |
| 228-296 | Input alignment audit | REPO | — | buried rules lifted |
| 268-284 | Recorder now vs before | HISTORY | — | keep: count-in pickups dropped / snapped (#493 open) |
| 298-366 | Output timing audit | REPO (+PORTABLE 308-323) | midi | output timed on audio clock + delayInMs |
| 368-403 | Effect placement audit | REPO; 375-388 PORTABLE | effects | MIDI effect = pull link; chain change drops voices |
| 404-419 | Spielwerk compile/load errors; offline needs header | PORTABLE | effects / export | strip #523 |
| 421-564 | Semantics audit, Zeitgeist guide, Rendered page | REPO | — | buried rules lifted |
| 566-616 | Combined audit, references | REPO | — | |

## `src/demos/playback/CLAUDE.md` (393), `automation` (358), `warp` (107), `analysis` (62)

| File | Lines | Section | Class | Target | Notes |
|---|---|---|---|---|---|
| playback | 3-33 | Playback, timeline, loop area | PORTABLE | playback | put bpm writes inside modify |
| playback | 35-108 | Fades, FadingAdapter, AudioRegionBoxAdapter | PORTABLE | playback | dup root fading |
| playback | 110-153 | Play modes, TimeStretch, mode swap | PORTABLE (+CHECK 142-153) | time-pitch | conflict #1 |
| playback | 155-206 | engine.position, file data, offsets, PeaksPainter | PORTABLE | playback / time-pitch | strip versions |
| playback | 208-212 | ±1.001 rationale | REPO | — | |
| playback | 214-246 | Mixer groups, buses | CHECK / PORTABLE | playback | conflict #1 |
| playback | 248-285 | Dark Ride, local buffers, sorting, layout | REPO / TEMPLATE | setup | local buffers = TEMPLATE |
| playback | 287-333 | Voice crossfade, seams, fades | PORTABLE / HISTORY / CHECK | playback | |
| playback | 335-380 | Overlaps disallowed; phase-correlate | PORTABLE | playback | strip attribution |
| automation | 3-112 | Signatures, tempo events, track automation, Curve | PORTABLE | automation | dup createTrackRegion |
| automation | 114-132 | Effects parameter chain | PORTABLE | effects | |
| automation | 134-211 | Parameter adapters, latch, suspension, ParameterAdapterSet | PORTABLE | automation / limitations | strip history |
| automation | 213-309 | Value regions, lanes, loop default, overdub, simplifier, pause, latch+loop | PORTABLE | automation / playback | |
| automation | 311-316 | Kept-count readout | REPO | — | |
| automation | 318-346 | Gesture writes `modify(…, false)`, fader-follow, subscribeWrites, registry default | PORTABLE | react / automation | |
| automation | 348-351 | AnalyserNode must stay in the pull graph | PORTABLE | vendor-issues | |
| warp | 3-5, 62-67, 88-107 | Repo libs, UI, audio-verify, refs | REPO | — | |
| warp | 6-86 | Warp anchors, Signalsmith, guard, markers, pickups, timeBase, live-safe rate | PORTABLE | time-pitch | several dups |
| analysis | 3-57 | WasmBpmDetector, limits, metronome verification | PORTABLE (+CHECK url) | analysis | |

## `effects` (258), `export` (285), `instruments` (264), `engine` (166), `clips` (169), `modulation` (75)

| File | Lines | Section | Class | Target | Notes |
|---|---|---|---|---|---|
| effects | 3-10 | EffectBox union, insertIndex | PORTABLE | effects | |
| effects | 12-20 | WavFile moved | HISTORY | export | keep import line |
| effects | 22-108 | Scriptable devices, ScriptCompiler, Werkstatt, generators, parseGroups | PORTABLE | effects | gap: replace/wrapView |
| effects | 110-122 | Devices discriminators | PORTABLE | core | dup |
| effects | 124-204 | Built-in params, Convolver | PORTABLE | effects | drop measurements |
| effects | 206-232 | subscribeFloats, Modular, MIDI effect list | PORTABLE | core / effects / midi | |
| effects | 234-237 | Display name changes | HISTORY | — | |
| effects | 239-244 | Apparat specifics | PORTABLE | instruments | |
| export | 3-50 | Metronome in ExportConfiguration, render contract | PORTABLE | export | strip history |
| export | 51-59 | step, project.copy(), deadline | TEMPLATE | export | `deadline.ts` |
| export | 60-73 | AudioOfflineRenderer gone | HISTORY | — | keep: start() does not copy |
| export | 75-135 | OfflineEngineRenderer, MixdownSection, UUID summing order | PORTABLE | export | |
| export | 137-153 | Export regression harness | REPO | — | public-safety hit |
| export | 155-280 | Mutate-copy, WavFile, transfers, presets, stems | PORTABLE | export / core | |
| instruments | 3-32, 43-54 | Cubed | PORTABLE | instruments | |
| instruments | 33-39 | Grid refresh, modify+append drag | TEMPLATE | react | |
| instruments | 60-131, 139-146 | Nano | PORTABLE | instruments | `sampleFiles.ts` TEMPLATE |
| instruments | 101-107, 132-138, 183-201, 253-264 | Audit method, browser-testing gotchas | REPO | — | |
| instruments | 147-151, 238-251 | Slider steps, parameter binding, envelope visualizer | TEMPLATE | react | |
| instruments | 152-181 | LFO, presets clamp, loader end, MidiKeys naming | PORTABLE | modulation / core / midi | |
| instruments | 203-236 | Neon | PORTABLE | instruments | |
| engine | 5-33 | EngineVariant/WasmEngine; serving wasm | PORTABLE / TEMPLATE | setup | |
| engine | 37-68 | ensureReady second context; offline step | PORTABLE | limitations / export | dup export |
| engine | 70-74 | 0.0.159 transport quirk | HISTORY | — | |
| engine | 76-161 | PDC, DSP load, loopDuration, metronome clear, loudness | PORTABLE | engine / playback | drop harness lines |
| clips | 3-157 | Clip recipe, triggerMode, quantization, schedule, notifications, takeover, commit | PORTABLE (+CHECK 20-45) | clips | public-safety 23-24 |
| clips | 159-169 | Implementation gotchas | REPO | — | dups |
| modulation | 3-71 | ProjectModulation, engine math, free-running, constants, Vaporisateur | PORTABLE | modulation / instruments | |
