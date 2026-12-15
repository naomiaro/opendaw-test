# OpenDAW Headless Demos

Interactive demos showcasing the [OpenDAW](https://github.com/andremichelle/openDAW) SDK for building web-based audio applications.

## Quick Start

```bash
npm install
npm run dev
```

Visit http://localhost:5173 to explore the demos.

## Claude Code Plugin

The `opendaw` skill teaches Claude Code the openDAW SDK: the rules whose violations compile and then fail silently,
the API shapes, and the browser workarounds, each checked against `@opendaw/studio-sdk` 0.1.1. Install it in
Claude Code:

```
/plugin marketplace add naomiaro/opendaw-test
/plugin install opendaw@opendaw-test
```

It then loads by itself when Claude writes, reviews or debugs openDAW code, or on `/opendaw`. Inside this repo it
needs no install: `.claude/skills/opendaw` links to it. Source: [`plugins/opendaw`](./plugins/opendaw/skills/opendaw/SKILL.md).

## Demos

| Demo | Description |
|------|-------------|
| **[Effects & Mixer](https://opendaw-test.pages.dev/effects-demo.html)** | Multi-track mixer with reverb, compressor, delay, lo-fi crusher, and stereo width effects |
| **[Track Editing](https://opendaw-test.pages.dev/track-editing-demo.html)** | Split, move, and rearrange audio regions on a timeline |
| **[Recording API](https://opendaw-test.pages.dev/recording-api-react-demo.html)** | Microphone recording with live 60fps waveform, device selection, mono/stereo, input gain, and monitoring modes |
| **[MIDI](https://opendaw-test.pages.dev/midi-demos.html)** | New to MIDI? Learn to read a piano roll and why middle C has two names, then five demos: [record notes](https://opendaw-test.pages.dev/midi-recording-demo.html) with device and channel selection, an on-screen keyboard and step entry, [hear them through the stock effects](https://opendaw-test.pages.dev/midi-effects-demo.html) on a synth, [see exactly what the engine emitted](https://opendaw-test.pages.dev/midi-effects-rendered-demo.html) on a rendered sine, [write your own effect](https://opendaw-test.pages.dev/spielwerk-demo.html) in JavaScript with Spielwerk, and [let note chance vary a loop](https://opendaw-test.pages.dev/note-chance-demo.html) on every pass from a seed |
| **[Neon: CZ-101 Phase Distortion](https://opendaw-test.pages.dev/neon-demo.html)** | Play OpenDAW's Casio CZ-101 phase-distortion synth — five original patches round-tripped through real `.syx` bytes, a sysex drop zone, live wave/modulation controls, and an 8-stage envelope visualizer |
| **[Cubed: 303-Style Acid Bassline](https://opendaw-test.pages.dev/cubed-demo.html)** | Program Cubed's built-in step sequencer live — notes, gates, slides and accents on a 64-step grid, a random pattern generator, JSON and ABL `.pat` pattern exchange, and a synced LFO sweeping the filter |
| **[Nano: Polyphonic Sampler](https://opendaw-test.pages.dev/nano-demo.html)** | Play one sample across the keyboard — four synthesized samples or your own file, draggable region and loop markers on the waveform, reverse playback, a crossfaded loop, an LFO scanning the sample start, and live read heads for the sounding voices |
| **[Loop Recording & Takes](https://opendaw-test.pages.dev/loop-recording-demo.html)** | Record multiple takes over a loop region with per-take waveforms and mute controls |
| **[Quick Swipe Comping](https://opendaw-test.pages.dev/swipe-comping-demo.html)** | Loop-record takes on a single tape, then swipe across take lanes to splice a comp — Logic-style comping with transparent engine crossfades at every seam, undo per swipe |
| **[Drum Pattern Scheduling](https://opendaw-test.pages.dev/drum-scheduling-demo.html)** | Schedule drum samples across a timeline with visual playback |
| **[Looping](https://opendaw-test.pages.dev/looping-demo.html)** | Timeline loop areas, adjustable boundaries, and real-time loop iteration tracking |
| **[TimeBase Comparison](https://opendaw-test.pages.dev/timebase-demo.html)** | Musical vs Seconds TimeBase and how regions behave with BPM changes |
| **[Tempo Automation](https://opendaw-test.pages.dev/tempo-automation-demo.html)** | Preset tempo patterns (accelerando, ritardando, stepped) with real-time metronome response |
| **[Time Signature Changes](https://opendaw-test.pages.dev/time-signature-demo.html)** | Preset signature sequences (waltz, prog rock, film score) with adaptive metronome |
| **[BPM Detect](https://opendaw-test.pages.dev/bpm-detect-demo.html)** | WASM tempo detection: analyze bundled loops or your own file, get one global BPM (or an honest "no tempo" for pads and speech), then verify the result by ear against the metronome |
| **[Track Automation](https://opendaw-test.pages.dev/track-automation-demo.html)** | Volume, pan, and effect parameter automation with preset patterns and canvas visualization |
| **[Live Automation Recording](https://opendaw-test.pages.dev/live-automation-recording-demo.html)** | Perform volume, pan and delay-wet moves while the transport records — the SDK's latch model captures every write into value regions, simplifies the curve, and lets you overdub across loop wraps or override playback by hand |
| **[Clip Looping](https://opendaw-test.pages.dev/clip-looping-demo.html)** | Set loop regions within audio clips and extend to tile automatically with waveform visualization |
| **[Clip Fades](https://opendaw-test.pages.dev/clip-fades-demo.html)** | Logarithmic, linear, and exponential fade curves with visual representations |
| **[Jam to Arrangement](https://opendaw-test.pages.dev/jam-arrangement-demo.html)** | Jam with a clip launcher — launch-quantized, looping audio clips on four Dark Ride stems — then commit the combos you like to a region timeline and play the arrangement back linearly |
| **[Warp: Who Bends?](https://opendaw-test.pages.dev/warp-demos.html)** | Four ways to reconcile a song's beat map with the project grid, each with its own sub-demo: varispeed, grid-follows-file, transient-aware time-stretch, and Signalsmith spectral stretch with ±24 st live transpose |
| **[Time & Pitch](https://opendaw-test.pages.dev/time-pitch-demo.html)** | Switch a region between NoStretch / PitchStretch / TimeStretch / Signalsmith, retune in cents (±1 octave transient-aware, ±2 octaves spectral), and adjust the project reference pitch (A4) with audible auto-engage |
| **[FX Containers](https://opendaw-test.pages.dev/fx-containers-demo.html)** | The five effect containers, one main use each: an FX Bundler whose macro moves three parameters, parallel compression in an FX Composite, a crushed mid band in a Frequency Split (drag the crossovers on its spectrum), width in a Mid/Side Split and per-channel delays in a Stereo Split, with an A/B bypass |
| **[Mixer Groups](https://opendaw-test.pages.dev/mixer-groups-demo.html)** | Sub-mixing with group buses: Track → Group → Master signal flow |
| **[Convolver](https://opendaw-test.pages.dev/convolver-demo.html)** | Convolution reverb on the WASM engine: six synthesized impulse responses (hall, plate, gated, reverse…), drag-and-drop your own IR, and wet/dry/pre-delay controls with seamless IR swaps |
| **[Werkstatt](https://opendaw-test.pages.dev/werkstatt-demo.html)** | Write custom audio effects in JavaScript with pre-built examples and runnable code |
| **[Apparat](https://opendaw-test.pages.dev/apparat-demo.html)** | Write custom polyphonic instruments in JavaScript — hot-swap synth engines (sine, supersaw, FM bell, Karplus pluck) over a looping chord pattern and play live |
| **[WASM Engine](https://opendaw-test.pages.dev/wasm-engine-demo.html)** | A Vaporisateur synth loop playing through the WASM (Rust) audio engine — the only engine these demos run — with an opt-in DSP-load readout |
| **[Modulators](https://opendaw-test.pages.dev/modulation-demo.html)** | The project-global modulation system: LFO, step-sequencer, random and macro modulators wobbling a synth's cutoff, volume and panning — with live scopes that keep moving while the transport is paused |
| **[Audio Export](https://opendaw-test.pages.dev/export-demo.html)** | Export audio with range selection, metronome control, and offline rendering |
| **[Freeze vs Bounce](https://opendaw-test.pages.dev/freeze-bounce-demo.html)** | Freeze (engine-only) and Bounce (a new Tape unit) side by side: sound check against the live unit, DSP load, and what each does when a tempo or a note changes |

## Documentation

**[Full Documentation](./documentation/README.md)** — Guides for building DAW interfaces with OpenDAW.

To run the documentation site locally with live reload:

```bash
npm run docs:dev      # serves at http://localhost:5173/docs/
npm run docs:build    # static build to dist/docs/
npm run docs:preview  # preview the static build
```

The chapter list below links to the rendered markdown on GitHub:

- [Quick Start](./documentation/quick-start.md) — fastest path from `npm install` to a playing project
- [System Architecture](./documentation/00-system-architecture.md) — thread model, package layout, render pipeline

**Core handbook**

- [Introduction](./documentation/01-introduction.md) — DAW concepts and system architecture
- [Timing & Tempo](./documentation/02-timing-and-tempo.md) — PPQN, tempo automation, time signatures
- [AnimationFrame](./documentation/03-animation-frame.md) — Observable updates
- [Box System & Reactivity](./documentation/04-box-system-and-reactivity.md) — Data model, subscriptions, reactive lifecycle
- [Samples, Peaks & Looping](./documentation/05-samples-peaks-and-looping.md) — Audio loading, waveforms, region looping
- [Timeline & Rendering](./documentation/06-timeline-and-rendering.md) — Building timeline UI
- [Building a Complete App](./documentation/07-building-a-complete-app.md) — Full working application, mixer groups
- [Recording](./documentation/08-recording.md) — Audio/MIDI recording, takes, monitoring, live peaks
- [Editing, Fades & Automation](./documentation/09-editing-fades-and-automation.md) — Region editing, clip fades, track automation, comp lanes
- [Export & Offline Rendering](./documentation/10-export.md) — Mix and stems export, offline rendering
- [Effects](./documentation/11-effects.md) — Effect types, creation, track/master integration

**Feature guides**

- [MIDI Deep Dive](./documentation/16-midi.md) — Notes, hardware input, MIDI effects, synth tuning
- [Modular Devices](./documentation/17-modular-devices.md) — Apparat, Vaporisateur, Playfield, Werkstatt
- [Apparat (Scriptable Instrument)](./documentation/20-apparat.md) — the Processor contract, voices, live MIDI, compile/hot-swap
- [Time & Pitch](./documentation/18-time-and-pitch.md) — NoStretch / PitchStretch / TimeStretch, transients, concert pitch
- [Swappable Audio Engine (WASM)](./documentation/19-wasm-engine.md) — running the Rust/WASM engine, engine variants, offline renders

**Appendix**

- [Browser Compatibility](./documentation/12-browser-compatibility.md) — Supported browsers, headers, SharedArrayBuffer
- [Troubleshooting & FAQ](./documentation/13-troubleshooting.md) — Common errors and fixes
- [Glossary](./documentation/14-glossary.md) — SDK and DAW terminology
- [Performance & Debugging](./documentation/15-performance-and-debugging.md) — Profiling, AnimationFrame patterns, leak hunting

For the SDK-internals series (contributors), see [`documentation/internals/`](./documentation/internals/).

## Deployment

OpenDAW requires `SharedArrayBuffer`, which needs these HTTP headers:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

Configuration files for Cloudflare Pages, Netlify, and Vercel are included.

> **Note:** GitHub Pages does not support custom headers and cannot be used.

```bash
npm run build     # Build to dist/
npm run preview   # Preview build locally
```

## Project Structure

```
src/
├── components/                        # Reusable UI components
│   ├── ParamSlider.tsx                # Labelled slider bound to an SDK parameter
│   └── ParamSwitch.tsx                # Labelled switch bound to a boolean SDK parameter
├── hooks/                             # Custom React hooks
│   ├── useParameterUnit.ts            # React wrapper around the parameter binding
│   └── useTimelineLoop.ts             # Timeline loop range and on/off as state, for a Loop switch
├── lib/
│   ├── projectSetup.ts                # OpenDAW initialization
│   ├── trackLoading.ts                # Track loading with queryLoadingComplete
│   ├── groupTrackLoading.ts           # Group bus creation + track routing
│   ├── audioUtils.ts                  # Format detection, file loading
│   ├── CanvasPainter.ts              # Canvas rendering helper
│   ├── sampleFiles.ts                 # Refer and watch in-memory sample files
│   ├── parameterBinding.ts            # Read, write and observe one parameter
│   ├── parameterSteps.ts              # Whole-number slider positions for integer parameters
│   ├── nanoSamples.ts                 # Synthesized samples for the Nano demo
│   └── testing/                       # Test fixtures: a real box graph in Node, DOM setup
└── demos/
    ├── playback/                      # Playback, editing, and mixing demos
    │   ├── clip-fades-demo.tsx        # Fade curve types
    │   ├── clip-looping-demo.tsx      # Region loop tiling
    │   ├── drum-scheduling-demo.tsx   # Drum pattern scheduling
    │   ├── looping-demo.tsx           # Loop area controls
    │   ├── mixer-groups-demo.tsx      # Group bus sub-mixing
    │   ├── time-pitch-demo.tsx        # Play modes, cents, project reference pitch
    │   ├── timebase-demo.tsx          # Musical vs Seconds TimeBase
    │   └── track-editing-demo.tsx     # Region split/move editing
    ├── recording/                     # Recording demos
    │   ├── recording-api-react-demo.tsx   # Audio recording with live peaks
    │   ├── loop-recording-demo.tsx    # Loop recording with takes
    │   ├── swipe-comping-demo.tsx     # Quick Swipe Comping
    │   └── SwipeCompLanes.tsx         # Swipe comp lane component
    ├── midi/                          # MIDI demos
    │   ├── midi-recording-demo.tsx    # MIDI recording + step recording
    │   ├── midi-overview.tsx          # MIDI overview: piano-roll primer, note names, the five MIDI demos
    │   ├── PianoRollExplainer.tsx     # The primer's rolls: four steps, then notes linked to their data
    │   ├── midi-effects-demo.tsx      # Stock MIDI effects, one at a time and stacked
    │   ├── midi-effects-rendered-demo.tsx # The chain on a sine, rendered offline and read back as notes
    │   ├── spielwerk-demo.tsx         # Spielwerk: scriptable MIDI effect
    │   └── note-chance-demo.tsx       # Note chance: one loop, Written vs Varied, read from a render
    ├── instruments/                   # Stock instrument demos
    │   ├── neon/                      # One folder per instrument
    │   │   ├── neon-demo.tsx          # Neon (CZ-101 phase distortion) + .syx presets
    │   │   └── neonPresets.ts         # Original patches round-tripped through sysex
    │   ├── cubed/
    │   │   ├── cubed-demo.tsx         # Cubed (303-style acid bassline) step sequencer
    │   │   └── cubedPatterns.ts       # Hand-authored acid pattern + sound presets
    │   └── nano/
    │       ├── nano-demo.tsx          # Nano (polyphonic sampler) page
    │       ├── nanoContent.ts         # Instrument, sample swap and pattern builder
    │       ├── NanoWaveform.tsx       # Waveform, markers and live playheads
    │       ├── nanoMarkers.ts         # Region, loop and playhead math
    │       ├── nanoMessages.ts        # What the page says, and reading a dropped file
    │       └── nanoPresets.ts         # Per-sample parameters and patterns
    ├── clips/                         # Clip launcher demos
    │   └── jam-arrangement-demo.tsx   # Clip jamming → committed region arrangement
    ├── automation/                    # Automation demos
    │   ├── track-automation-demo.tsx  # Volume/pan/effect automation
    │   ├── live-automation-recording-demo.tsx  # Latch-model automation recording
    │   ├── tempo-automation-demo.tsx  # Tempo automation patterns
    │   └── time-signature-demo.tsx    # Time signature changes
    ├── analysis/                      # Audio analysis demos
    │   └── bpm-detect-demo.tsx        # WASM tempo detection with metronome verification
    ├── effects/                       # Effects demos
    │   ├── effects-demo.tsx           # Multi-track mixer with effects
    │   ├── convolver-demo.tsx         # Convolution reverb with synthesized IR gallery
    │   ├── convolverContent.ts        # Bus + tracks + Convolver insert + IR swap logic
    │   ├── fx-containers-demo.tsx     # The five FX containers, one recipe each
    │   ├── fxContainers/              # Container device rows, side panel, macro list, split spectrum
    │   ├── werkstatt-demo.tsx         # Custom scriptable audio effects
    │   └── apparat-demo.tsx           # Custom scriptable instruments
    ├── warp/                          # Beat-map warping demos
    │   ├── warp-overview.tsx          # Who Bends? — the four conform strategies
    │   ├── warp-varispeed-demo.tsx    # File → grid, pitch follows rate
    │   ├── warp-grid-follows-file-demo.tsx  # Grid → file tempo conform
    │   ├── warp-timestretch-demo.tsx  # Raw / varispeed / time-stretch / signalsmith A/B
    │   ├── warp-signalsmith-demo.tsx  # Spectral conform with live ±24 st transpose
    │   └── lib/                       # Shared setup, scenario builders, waveform
    ├── engine/                        # Engine demos
    │   └── wasm-engine-demo.tsx       # WASM (Rust) engine — the only engine — with DSP-load readout
    ├── modulation/                    # Modulation demos
    │   ├── modulation-demo.tsx        # LFO / Steps / Random / Macro modulators with live scopes
    │   └── modulationContent.ts       # Synth loop + modulator/assignment builder
    └── export/                        # Export demos
        ├── export-demo.tsx            # Audio export with range selection
        └── freeze-bounce-demo.tsx     # Freeze vs Bounce (helpers in src/lib/freezeBounce/)
```

## License

This project uses the [OpenDAW](https://github.com/andremichelle/openDAW) SDK. See OpenDAW for licensing details.
