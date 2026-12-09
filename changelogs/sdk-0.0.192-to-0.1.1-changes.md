# OpenDAW SDK Changelog: 0.0.192 → 0.1.1

Two releases on one day: 0.1.0 (2026-12-09 12:31 UTC) and 0.1.1 (12:55), nine days after 0.0.192. 218 commits tag-to-tag
(20 merges; 126 touch `packages/app`), 1 336 files under `packages/lib`, the studio sub-packages and `crates` (+184 506 /
−16 150 lines). Almost all of it is one change: **every stock device is a plugin**. Its box is built at runtime from a
schema, its adapter is generic, and its DSP, editor and manifest live in its own package entry; the SDK serves the runtime
files itself. The maintainer's guide is `node_modules/@opendaw/studio-sdk/MIGRATION.md`. What matters for this repo:

1. **The stock devices' box and adapter classes are gone (breaking).** `ReverbDeviceBox`, `NanoDeviceBox`,
   `ArpeggioDeviceBox`, … and their adapters (`ReverbDeviceBoxAdapter`, `NanoDeviceBoxAdapter`, …) left `studio-boxes` and
   `studio-adapters`. A stock device's box is a schema box (`lib-box`: `SchemaBox`; `EffectDeviceSchemaBox` for effects with
   `host` / `index`, `InstrumentDeviceSchemaBox` for instruments with `host` / `icon`), and `box.name` still reads
   `"ReverbDeviceBox"`. Fields are reached by name or path (`DeviceFields.typed(box, "decay", Float32Field)`,
   `PluginBoxes.fieldAt(box, "lowBell.gain")`), adapters are `PluginAudioEffectAdapter`, `PluginMidiEffectAdapter`,
   `PluginInstrumentAdapter`, parameters come from `SchemaParameters.knob(adapter.parameters, "<field>")` / `.toggle` /
   `.knobOf(parameters, field)`, the Nano has `NanoFields.of(box)` / `NanoFields.viewOf(boxAdapters, box)`. Creation through
   `project.api.insertEffect(field, EffectFactories.X)` and `project.api.createInstrument(InstrumentFactories.X)` is
   unchanged; the lower level is `PluginDevices.createStockEffect` / `createStockInstrument`. Still generated classes:
   Tape, Playfield, MIDI Output, WebCLAP, Werkstatt, Spielwerk, Apparat, Modular, Mastering, AudioSink and the two
   Unknown placeholders. **Verified by script:** every field name and type of all 71 stock device classes (nested classes
   included) is the same in the 0.1.1 schemas; only `tags` moved to the schema box. **What the demos read of it:** every
   demo that touched a stock device, about 60 files and their tests, now goes through two small repo helpers
   (`src/lib/deviceFields.ts`: `floatField` / `intField` / `boolField` / `stringField` / `deviceField` by path, throwing on a
   wrong name or type; `src/lib/deviceSchemas.ts`: a field's labels and integer range from the schema). No test expectation
   changed; the full suite passes (count below).
2. **A parameter's name can be ambiguous; look it up by field (`SchemaParameters.knob` throws).** `knob(parameters, name)`
   matches the LEAF name, so on the Vaporisateur `"release"` names both the amp envelope's `release` and the noise
   generator's `noise.release` (also `attack`, `octave`, `tune`, `volume`, `waveform`) and throws "'release' names 2 number
   parameters". The modulation demo failed to boot on it (found by the page smoke test, not by a test); it now asks
   `SchemaParameters.knobOf(parameters, floatField(vapo, "release"))`. No other stock device the demos use has a duplicated
   leaf name (script over the schema dump).
3. **Static helpers moved into the plugins' editors.** `ArpeggioDeviceBoxAdapter.Modes` / `.Orders` / `.RateFractions`,
   `VelocityDeviceBoxAdapter.computeVelocity`, `ConvolverDeviceBoxAdapter.MAX_IR_FRAMES`, the Neon presets and CZ SysEx
   codec, the Cubed pattern helpers, the Tubular / Surgeon / Sampler / Euclid helpers and the Revamp parameter types are no
   longer exported. **What the demos do instead:** the Arpeggio's modes, orders and rates are the schema's parameter labels
   (`src/lib/midiEffects/arpeggio.ts`, the values identical to the old statics, pinned as literals in
   `devices.test.ts`); `computeVelocity` is re-written from the crate's rule (`crates/stock-devices/device-velocity/src/lib.rs`)
   in `src/lib/midiEffects/velocity.ts` with a rule test; the Convolver's 770 048-frame limit is a constant citing
   `crates/dsp/src/convolution.rs`; the Neon CZ SysEx codec (`neon/czSysex.ts`, fuzzed against the editor's over 20 000
   random tones, no difference), the Neon tone writer and the Cubed pattern data are the repo's own, each citing its
   editor source. Integer slider positions are read from the parameter's mapping (`integerPositions`), never typed.
4. **The SDK serves its own runtime files (breaking boot).** `SdkAssets.install(base = "/opendaw")` installs the workers,
   the WASM engine (processor, offline and job workers, `engine.wasm`) and the stock plugin packages from one folder; the
   Vite plugin `openDAW()` (`@opendaw/studio-sdk/vite`) serves `/opendaw/**` in dev and emits it into the build (webpack,
   Next.js and CLI wrappers exist too). `AudioWorklets.install(<processors url>)` is still the app's. The repo's own
   `wasmEngineAssets` / `wasmEngineEmit` Vite plugins, `installWasmEngine()` and the `/wasm-engine/` URLs are removed;
   the engine wasm is at `/opendaw/engine/wasm/engine.wasm`, the stretch wasm at `/opendaw/engine/wasm/stretch_wasm.wasm`.
   `SDK_DIST_OVERRIDE` is gone with them (the plugin serves the installed SDK's files only; `vite.config.ts` refuses the
   variable), so the calibration-branch page `input-latency-calibration-debug-demo.html` cannot be served against a branch
   build until a release ships `calibrateInputLatency`; it was never part of the standing sweep. The build emits 8 MB
   under `dist/opendaw/` (67 wasm files); `tsconfig.json` now excludes `dist`, whose emitted plugin `.d.ts` files would
   fail the next build's typecheck.
5. **Stock devices load on demand (`3261546ac`, `8e416cb92`).** The engine boots alone and fetches a device's module the
   first time it meets its box; an offline render waits for plugin worker jobs before it starts. Measured: every page
   boots (smoke test below) and every offline audit renders as registered, so a first device in a render is ready in time.
6. **Tests in Node need the catalogue.** A schema box needs its schema: `PluginCatalogue.install(json)` with
   `@opendaw/stock-plugins/dist/plugins/catalogue.json`, done once in `src/lib/testing/stockPluginCatalogue.setup.ts`
   (Vitest `setupFiles`). The engine mirror in Node refuses a plugin box whose schema it has not been given (the initial
   sync returns 1, not 0); `staleBoxPointerWrite.test.ts` registers the schema first. In a page the catalogue arrives
   with `SdkAssets.install`, so code that reads a schema at module load runs too early: the MIDI effect semantics page
   built its row list at import and failed with "no schema for 'ArpeggioDeviceBox'"; it now resolves its rows after boot.
7. **The Compressor's fast level stream starts at silence (openDAW#595, `0930eb109`).** No demo reads it.
8. **Non-finite float samples play as silence (`c0a742ada`).** `WavFile.decodeFloats` writes NaN / Infinity as 0 and
   `AudioData.zeroNonFinite` cleans `decodeAudioData` output. Not provoked here (no demo loads such a file).
9. **Automation recording follows its take (`097be95f9`) and overlapping automation regions stay on their lane
   (`b2f0091e6`), both in `studio-core`.** The live-automation demo records latch automation without editing the take
   while it records; not provoked.
10. **Box graph: a settled editing checkpoint settles every later one (`4de7a1f0f`); transaction listeners see the end of
    a transaction whose pointer listener threw, and undo / redo revert a step that failed after committing (`f59f094ae`);
    undo / redo refuse a step that recreates a mandatory pointer to a box another participant deleted (`78bbebc8c`).**
    The box-graph tests here (stale box writes, constructor pointer order, undo) pass unchanged.
11. **New: the FX Bundler (`a927e395f`),** an audio or MIDI effect that holds a chain as one device and preset, with
    macros (`AudioFxBundlerDeviceBoxAdapter`, `MidiFxBundlerDeviceBoxAdapter`). No demo uses it.
12. **No new question on an SDK path.** The range adds one `RuntimeNotifier` call outside the studio app,
    `PluginMigrations` notifying (not asking) that a box's migration failed; nothing waits on a click.

## Sub-package versions

| package | 0.0.192 | 0.1.1 | dist |
|---|---|---|---|
| `studio-adapters` | 0.5.1 | 0.7.0 | 236 files differ (device adapters removed; `Plugin*Adapter`, `SchemaParameters`, `PluginDevices`, `PluginCatalogue`, `NanoFields`) |
| `studio-boxes` | 0.0.126 | 0.0.128 | 290 files differ (the stock device classes removed) |
| `studio-core` | 0.4.1 | 0.5.2 | 227 files differ (`SdkAssets`, `PluginPackages`, `PluginLoader`) |
| `studio-core-wasm` | 0.2.1 | 0.3.2 | 83 files differ; wasm below |
| `lib-box` | 0.0.107 | 0.0.108 | 67 files differ (`SchemaBox`, `EffectDeviceSchemaBox`, `InstrumentDeviceSchemaBox`, `DeviceFields`, `PluginBoxes`) |
| `lib-dom` | 0.0.97 | 0.0.98 | 11 files differ |
| `studio-sdk` | 0.0.192 | 0.1.1 | 10 files differ (`SdkAssets`, the `vite` / webpack / Next.js / CLI entries, `MIGRATION.md`) |
| `lib-jsx` | 0.0.99 | 0.0.100 | 6 files differ (`Inject` and `Hotspot` deprecated) |
| `studio-enums` | 0.1.16 | 0.2.0 | 6 files differ |
| `lib-dsp` | 0.0.103 | 0.0.104 | 5 files differ (`WavFile.decodeFloats` non-finite to 0) |
| `lib-fusion` | 0.0.117 | 0.0.118 | 2 files differ (stored peaks with too few channels regenerated) |
| `lib-std` | 0.0.90 | 0.0.91 | 1 file differs (a switch reads "On" in any case) |
| `stock-plugins` | — | 0.0.3 | **new** (AGPL-3.0-or-later): `catalogue.json`, each stock plugin's manifest, schema, DSP and editor, 57 wasm files |
| `lib-wasm-worker` | — | 0.0.3 | **new** (AGPL-3.0-or-later): the plugin job worker |
| `lib-dawproject`, `lib-midi`, `lib-runtime`, `lib-xml` | | | version bump only, dist byte-identical |
| `nam-wasm` | 1.2.0 | 1.2.0 | unchanged |

**WASM.** `engine.wasm` changed (1 562 069 → 1 591 174 bytes); `stretch_wasm.wasm` and the seven host-side device modules
that stay in `studio-core-wasm` (Apparat, Playfield sample, Spielwerk, Werkstatt, three WebCLAP) are byte-identical. The other
46 device modules and `opendrum_wasm` moved to `@opendaw/stock-plugins`: 44 byte-identical to their 0.0.192 builds; `device_compressor`
(14 428 → 14 422, openDAW#595), `device_convolver` (59 676 → 63 897, the impulse transform moved to its plugin worker,
`d4eceda9f`) and `opendrum_wasm` (99 218 → 99 402, the openDrum crates moved, `129814fcc`) changed.

## Studio-app only

The plugin system's studio half (installing `.odplug` files from the Plugins menu, sandboxed plugin editors in frames,
`@opendaw/plugin-kit` and `@opendaw/plugin-ui`, the plugin docs site and its AI skill), the Record Sample dialog and the
Sampler and Nano recording buttons, community samples, region and clip default colours per track type, MIDI map mode
forgetting a deleted device, and the opensound.io publish button.

## opendaw-headless follow-ups shipped with this upgrade

- **Page smoke test** (every one of the 78 pages loaded fresh in the Playwright Chrome, 5.5 s each, console errors and init
  cards read): all boot. Two failures found and fixed on the way (items 2 and 6); the only remaining console errors are the
  analytics script blocked by COEP (on the public host too, which sends the same header) and a missing favicon.
- **Standing sweeps** (Chrome, the Playwright browser, the tab visible, **the Mac's output device at 44.1 kHz**; every row read
  against its register):
  - skill templates `PASS`, `?frames=off` `PASS (control: no frame loop, view frozen, audio plays)`;
  - sample-rate **240 of 240**, every family maximum unchanged (metronome 0.08, loop-wrap 0.54, seam 0.2, region-fencepost 0.03,
    note-onsets 0.48, automation 0.94, tempo-ramp 2.67, signature 0.07, transport-pos 0.07, audio-wrap-click 0.39 / -onsets 0.05 /
    -dip 0.02 ms);
  - recording alignment 48 kHz **10 of 10** `aligned` (tally 1.17 ×27 / 1.15 ×15 / 1.16 ×12 / 1.10 ×6, 0.0.192's bucket for
    bucket), 44.1 kHz **10 of 10** (two sub-millisecond tail repeats, 0.04 and 0.13 ms, neither recurring on a repeat of its
    cell), multi-mic both cells `aligned` at +1.167, three graph-churn runs 48 of 48 rows at 0 / 0 quanta, the one-quantum
    event 0 in 82 (register: `debug/2026-09-02-recording-start-alignment/note.md`, "Standing sweep on 0.1.1");
  - param write next to an enabled flip (#459) **FIXED**; delay compensation lag 0 frames on every step;
  - MIDI effect placement **15 of 15** `as-predicted` at both rates;
  - MIDI effect semantics **380 of 380** at both rates: 357 `as-registered`, 23 `no rule`, 0 `changed`, 0 error rows (the
    stock MIDI effects' output is unchanged by the plugin move; the register keeps its label);
  - render-section latency `Done: no frames lost on any of 12 rows` at both rates;
  - export regression **308 of 308 `identical`** at both rates (clean 251, known 57, as the note expects): every device the
    harness builds renders bit for bit as on 0.0.192 through the new field writes;
  - Nano play modes 11 of 11 and stretch placement 12 of 12 `as-expected` at both rates;
  - monitoring mono return FIXED, `kept`, `follows`, `unity`; monitor pan law FIXED, `unity`, `balance-in-series`,
    `both-remove`, `mixed-down`; capture refused input FIXED, `disarmed`, `notice`;
  - loudness meter **28 of 28** `pass` at both rates, every judged figure as on 0.0.192 (register:
    `debug/2026-10-02-loudness-meter/note.md`, "SDK 0.1.1");
  - MIDI input alignment over the IAC bus **36 of 36** rows `aligned` (medians 0.00 ms, 0 missing / collapsed, count-in 2 of 6
    pickups as before, #493), loop-wrap ×5 `aligned`, the Arpeggio and Pitch effect arms `aligned` with 48 of 48 notes
    (register: `debug/2026-10-20-midi-input-alignment/note.md`, "SDK 0.1.1");
  - hidden-page recording, the three `modal` rows: both takes `intact` (31 of 31 beats) on each (register:
    `debug/2026-10-21-hidden-page-recording/note.md`);
  - in the user's Chrome, **the Mac's output device at 48 kHz**: the MIDI output timing audit (Runs A, B, C) every PAGE cell
    `bus-true` and every engine cell `on-time` on the 10 ms delay, janked cells included, after one janked cell that read
    `investigate` on a live spread over a quantum during a pair-drift excursion read `on-time` on three repeats of its own;
    the combined MIDI + audio audit calibrated `together` (0.00 ms) in all three scenarios, default `matches-known-defect` at
    −47.94 ms, 144 of 144 clicks per cell;
  - the same 48 kHz device pass: sample-rate 240 of 240 (maxima as on the 44.1 kHz device); recording alignment 10 of 10 at a
    48 000 Hz context, multi-mic +1.167, and at a resampled 44 100 Hz context 10 of 10 on a repeat after a first run read 9
    cells `investigate` 1–3 ms late in whole milliseconds, the take's skipped output latency moving in 1 ms steps for that run
    alone (the recorder's code is unchanged in the range; not an SDK finding on this evidence, register "Device at 48 kHz");
    loudness 28 of 28 at both rates; MIDI input 36 of 36 `aligned`;
  - not run: the hidden-page `cover` row (a hand);
  - not run: the vendor (Chromium probe) rows, which are not part of an SDK upgrade.
- **Tests:** `npm run typecheck` clean; `npx vitest run` 160 files, 2636 tests; `npm run build` and `npm ci` pass.
- **Docs:** `documentation/` (the effects, MIDI, automation, devices-internals, boot and troubleshooting chapters), the category
  CLAUDE.md files and the root one, the `opendaw` skill (references rewritten for plugins, every citation re-read at the
  0.1.1 tag, `upgrades.md`, stamp 0.1.1, plugin version 0.3.0). Every API named was checked against the installed `.d.ts`.

