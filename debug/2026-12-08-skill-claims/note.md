# Thirteen SDK claims that rested on reading the source, measured

SDK 0.0.192, Chrome 158 (Playwright-launched), `audioContext.sampleRate` 44 100 (the context is created without a
rate, so this is the default output device's rate). Started 2026-12-08.

## Why

The opendaw skill's references state behaviours read from the SDK source at the 0.0.192 tag. These thirteen had no
measurement behind them. Each is provoked on one page that classifies itself.

## Page

`skill-claims-debug-demo.html` (`src/demos/engine/skill-claims-debug-demo.ts`, unlisted), booted with the opendaw
skill's templates only (`plugins/opendaw/skills/opendaw/templates/bootstrap.ts` + `runtimeNotifier.ts`).
`?row=<id>[,<id>…]|all`, a real click on Run. `#audit-state[data-audit-state]` ends `done`; `data-verdicts` holds
`{row: {verdict, figures}}`; `#out` one line per row. The microphone is a 440 Hz tone at 0.5 from the page's own
context (`getUserMedia` replaced, a fresh clone per call). Live levels come from an analyser on the engine node's
output 0. Offline rows render `project.copy()` through `OfflineEngineRenderer` with the master Maximizer removed
(asserted: exactly one) and every other unit muted. Every row's units are deleted after it. In `all` the two rows
that need a never-started transport and a suspended context run first.

## Results

Runs: (A) rows 3, 11, 12, 13 alone; (B) 10, 4, 11; (C) 1, 2, 5–9; (D) `?row=all`. Every row was measured at least
twice except where noted. Run A's row 11 read `refuted` because the page passed no `append` flag to the "append"
compile (a probe bug, fixed); B and D read `holds`. Row 5's playbackRate control was added after run C and is from
run D only (deterministic offline render). Figures below are run D; the other runs agree to the digits shown unless
stated.

| # | Row | Claim | Method | Figures | Verdict |
|---|---|---|---|---|---|
| 1 | loop-short-take | Loop on (0..2 bars at 120 bpm = 4 s), recording stopped after 1.5 s gives ONE take, loaded, ~1.5 s, carrying the input | Tape armed on the tone, `startRecording(false)` at 0, `stopRecording()` after 1.5 s; count the unit's audio regions, load each file. Control: 5.5 s over the 4 s loop must show a second take | 1 region, file 1.544 s (C: 1.561), peak 0.500, unmuted. Control: 2 regions (first muted), both on one 5.544 s file | holds |
| 2 | start-refused | `startRecording(false)` with `getUserMedia` rejecting: no throw, never records, reported through the RuntimeNotifier, `capture.armed` false | `getUserMedia` rejects `NotAllowedError`; arm + `startRecording(false)` in one task; watch `isRecording` 2 s; read the notifier's bars. Control: a direct `RuntimeNotifier.info` must show a bar | threw: no; `isRecording` never true; 1 bar "Warning. NotAllowedError: probe refused"; 2 `console.warn` ("Requested audio device 'default' unavailable…", "NotAllowedError: probe refused"); 0 unhandled rejections; armed false. Detector control seen | holds |
| 3 | store-armed | `ProjectEnv.storeArmed: true` mirrors `capture.armed` into `captureBox.armed`; unset/false does not | Arm/disarm the same Tape's capture in the live project (template, unset), `project.copy({storeArmed: true})` and `project.copy({storeArmed: false})`; read the box field | unset: box false→false→false; true: false→**true**→false; false: false→false→false. Every capture armed | holds |
| 4 | clip-no-resume | `scheduleClipPlay` on a suspended context does not resume it | `ctx.suspend()`, launch a NotStretched AudioClip (2 s 440 Hz), read `ctx.state` 1 s later. Control: `resume()`, the queued launch must be heard | suspended → suspended; notifications waiting, then sequencing(+1) after resume; control peak RMS 0.354 | holds |
| 5 | timestretch-no-transients | A TimeStretch region (default warp markers, rate 1) on a file with ZERO transients renders non-silent; NoStretch is the level control | Offline 1.5 s of a 330 Hz sine at 0.5, TimeStretch vs NoStretch; then (control) the same file with 4 transients added on the copy, and both at `playbackRate` 1.5 | transients 0; RMS 0.354 / 0.354; max \|TimeStretch−NoStretch\| 0 (bit-identical). With 4 transients at rate 1: also bit-identical. Rate 1.5: no transients f0 330.0 Hz (rate ignored), 4 transients f0 495.2 Hz | holds |
| 6 | base-frequency | Neon follows `rootBox.baseFrequency`; Vaporisateur the control | Offline 1 s of A3 (57) at 440 and 466.16 Hz set on the copy; f0 by normalised autocorrelation over 0.3–0.4 s | Neon 220.00 → 233.09 Hz, ratio 1.0595 (r 0.999/1.000); Vaporisateur 220.00 → 233.08, ratio 1.0595. Expected 1.0595 | holds |
| 7 | steps-emitted | The engine-applied Steps value equals `StepsModulatorBoxAdapter.emitted()` for the active step, bipolar and unipolar | Steps (count 2: 0.8, 0.2; smooth 0) on a unit's volume at base 0.5, depth 0.4; play 4.5 s per polarity reading `getControlledUnitValue()` every 15 ms | bipolar: expected 0.740/0.260, seen only 0.740, 0.260 (157/125 of 282, 100%); unipolar: expected 0.820/0.580, seen only those (157/124 of 281, 100%) | holds |
| 8 | adapter-subscribe-follows-engine | During playback the parameter adapter's subscription fires as the automated value moves; the raw field's does not | Volume lane 0..2 bars ramping 0.1→0.9; play 1.5 s counting both subscriptions. Control: a stored write after Stop must fire the field's | adapter 87 callbacks, 87 distinct controlled values (C: 90/90); field 0; control field +1 | holds |
| 9 | automation-mode-unread | `setMode(address, mode)` does not change what a recording records | For `read`, `touch`, `latch` (every value the `.d.ts` allows) on a fresh unit: `startRecording(false)` (no capture armed), three adapter writes 300 ms apart, stop. Control: the same writes without recording | each mode: `getMode` echoes it, 1 lane, 1 region, 7 events; control 0 lanes | holds |
| 10 | modulation-before-play | With the context running and the transport never started, an LFO-modulated parameter's controlled value moves; not while suspended | Bipolar 1/4 LFO at depth 0.4 on volume at 0.5; read 2 s stopped, 1 s suspended. Control: 1 s playing | transport never started, `isPlaying` false; span 0.800 (0.100..0.900); suspended span 0.000; control span 0.799. The suspended read is frozen by construction: no stream arrives from a stopped audio thread | holds |
| 11 | script-recompile-params | Recompiling with an unchanged `@param` line keeps the user's value; a changed line resets it to the default; `compile(…, append: true)` folds into the previous undo step | Werkstatt `// @param gain 0.5`; set 0.9; recompile same line; recompile `// @param gain 0.25`. Then label write + append compile + one undo; control: label write + plain compile + one undo | unchanged: same box, 0.900; changed: new box, 0.250. Append: one undo reverted the code AND the label (back to "Werkstatt"); control: code reverted, label kept "before-plain" | holds |
| 12 | apparat-reset-on-chain | An Apparat's `reset()` runs when a MIDI effect enters its unit's chain | Script counts `reset()` calls into a `@stream` value read through `liveStreamReceiver.subscribeFloats(Address.compose(uuid, 0x1000))`. Control: `stop(true)` while stopped; negative control: an audio effect insert | 0 → 1 after `stop(true)`; 1 after StereoTool (audio) insert; 2 after Pitch (first MIDI effect); 3 after Velocity | holds |
| 13 | midi-permission-refused | `MidiDevices.requestPermission()` on NotAllowedError / SecurityError shows "MIDI Blocked" through the notifier (no approve button here), then rejects, never hangs | `navigator.requestMIDIAccess` rejects; detect the bar, click its button; 10 s deadline. Control: a TypeError | NotAllowedError and SecurityError: bar "MIDI Blocked. MIDI is blocked on this website…", buttons [OK]; rejects with `Errors.AbortError` itself, a `DOMException` whose **name is "Error" and message "AbortError"**. TypeError: rejects with `Errors.Warning` "Could not request MIDI", no bar | holds |

## Observations beyond the rows

- Row 13: `Errors.AbortError` is `new DOMException("AbortError")` (packages/lib/std/src/errors.ts), so its `name` is
  `"Error"`. `Errors.isAbort` matches it by identity; code that checks `reason.name === "AbortError"` does not.
- Row 5: with four evenly spaced transients and `playbackRate` 1, the granular path rendered a 330 Hz sine
  bit-identical to NoStretch. The skill's time-pitch reference says TimeStretch "is not a pass-through even at rate
  1.0". That was not this row's claim and one sine with evenly spaced transients does not settle it; a signal whose
  transients the segments would reorder (Pingpong is the default `transientPlayMode`) would.
- Row 2: one Warning bar for two refusals (the arm's open and the recording's prepare share the sequentialized
  stream request); the template notifier does not de-duplicate, so the SDK reported once.
- Row 1: the loop control's two takes are two regions on one file (the whole 5.5 s recording), the first pass
  muted.

## Not provoked

Nothing in the list. Not covered: the second page rate (48 kHz) for the offline rows 5 and 6, other browsers.

## Rows 14 and 15 (added 2026-12-08)

Two more claims that rested on reading the code. Same page, same Chrome 158, context 44 100. Three runs, each
on a fresh load (`?row=read-position-seating,recording-loader-late-subscriber`, then the same order again, then the
reverse order). The first run's row 15 printed the loop entry at sample 0, which sits inside the region-start declick
(the right channel is below the decoder's 0.05 floor, so it read NaN). The page now prints the first decodable
sample instead. Runs 2 and 3 are on the final code. All three runs agree to every digit shown.

| # | Row | Claim | Method | Figures | Verdict |
|---|---|---|---|---|---|
| 14 | recording-loader-late-subscriber | A `RecordingWorklet` replays only `"loaded"` to a subscriber that arrives after the state is terminal. An errored recording never calls a late subscriber back, so `SampleLoader.loaded(loader)` never settles for it | `SampleStorage.prototype.save` is patched to reject, so `SampleService.importRecording` fails inside `#finalize`. A 1.5 s take, loop off. The loader is taken from `sampleManager.getOrCreate(fileUuid)` WHILE it records, because `RecordAudio`'s `onFailed` removes it from the manager. An early subscriber is attached then. Wait for `"error"`, discard the "Recording Not Saved" offer, then subscribe and race `SampleLoader.loaded` against 5 s. Control: an unpatched take, subscribed late after `"loaded"` | failure: 1 save call, loader `{RecordingWorklet}`, state `error` "probe: storage write refused". The early subscriber saw `[error]`, and the offer was shown. Late subscriber: no throw, 0 sync callbacks, 0 callbacks in 5 s, `loaded()` timed out (5000–5001 ms). Control: state `loaded`, early `[loaded]`; late subscriber got 1 sync callback `[loaded]`, and `loaded()` resolved after 0 ms | holds |
| 15 | read-position-seating | The native (NoStretch) read is seated at a discontinuity (region entry, loop wrap, jump) at `(intervalToSeconds(rawStart, resultStart) + waveformOffset) · sourceRate`. In between it runs freely at `sourceRate / engineRate` with linear interpolation | Offline renders (`project.copy()`, Maximizer removed) at 44 100 of a 10 s file at 48 000. The file is a left ramp `0.9·i/N` and a right constant 0.5. Linear interpolation reads a ramp exactly, and L/R cancels every gain and fade applied to both channels, so `(L/R)·(0.5/0.9)·N` is the read frame at each output sample. (a) 8.5 s from 0. (b) Render started at 1 bar (2 s) inside the region. (c) Region of 6 s with loopDuration 2 s and loopOffset 1 beat (0.5 s). Control: the same ramp at 44 100, which must decode as n | (a) read rate 1.0884354, expected 1.0884354. Error against `n·48000/44100` is 0.0000 at the start and 0.0153 frames at 8 s, max 0.0577: no drift. Control: rate 1.0000000, max error 0.0146. (b) The first decodable sample (23, inside the 221-sample / 5.01 ms jump fade-in) reads 96 025.027 against an expected 96 025.034 (2 s × 48 000 + 23 × ratio). Max error over 0.5 s is 0.0134 frames. (c) At entry, the first decodable sample (89, inside the 882-sample / 20 ms region-start declick) reads 24 096.871 against an expected 24 096.871 (loopOffset 0.5 s × 48 000 + 89 × ratio). The wraps fall at samples 66 150 and 154 350, as expected (1.5 s and 3.5 s). Just after each wrap the read is 0.000 / 1.088 / 2.177, the file's frame 0, as expected. Max error over 4 s is 0.0142 frames | holds |

Observations:
- Row 14: the error state IS notified to a subscriber present when it happens (the early subscriber saw
  `error`). Only a late one is never called. `src/demos/recording/CLAUDE.md` ("Proper Recording to Playback Flow",
  Multi-device) says "a RecordingWorklet finalization failure emits no terminal state at all". That is wrong for a
  subscriber attached before the failure and right for one attached after it (corrected the same day; the rule now
  lives in the opendaw skill's `references/recording.md`). The reason is that `RecordingWorklet.subscribe` replays
  `loaded` and nothing else (`packages/studio/core/src/RecordingWorklet.ts`, `subscribe`). Also, after a
  failure `RecordAudio` removes the loader from the sample manager. A later `getOrCreate(fileUuid)` then
  yields a fresh loader that fetches from the sample provider, not the errored worklet.
- Row 15 (c): a loop wrap reseats to the START of the loop window. That is the file's content position 0 plus
  `waveformOffset`, NOT `loopOffset`. `loopOffset` is only the phase at which the region enters the window:
  the first cycle reads from 0.5 s, and every later cycle from 0. This is what the documented formula gives:
  `rawStart = position − loopOffset + k·loopDuration`, so at a wrap `resultStart = rawStart` and the elapsed time is 0.
- Row 15: an in-region loop wrap has no fade. The right channel stays at 0.5 across both wraps. A render that
  starts inside a region has the 5 ms jump fade-in. A region with `loopOffset > 0` has the 20 ms start declick.
- Not covered: the 48 kHz page rate, and a tempo ramp (seating under a varying tempo map).

## Row 16 (added 2026-12-08)

`src/demos/instruments/CLAUDE.md` said (measured) "35 ≈ 2 s"; the skill's `references/instruments.md` said (from
`full_swing_seconds`, `crates/stock-devices/device-neon/src/envelope.rs`) "a full 0..99 swing takes about 2.5 s at
rate 35". In the crate a stage moves the raw 0..99 value LINEARLY toward its level, `99 · dt / full_swing_seconds(rate)`
per step (2.519 s at 35, 0.428 s at 53), and the DCA turns the raw value into a gain through its own dB knots
(`dca_gain` in `voice.rs`: raw 50 / 70 / 90 / 99 = −23.7 / −12.0 / −3.3 / 0 dB). Same page, same Chrome 158,
context 44 100. Two runs on fresh loads of the final code (`?row=neon-envelope-rate`), identical to every digit; a
first run on an earlier verdict rule (the t90 − t70 span) read `inconclusive` on the control with the same figures.

| # | Row | Claim | Method | Figures | Verdict |
|---|---|---|---|---|---|
| 16 | neon-envelope-rate | A Neon envelope rate is the time of a full 0..99 raw swing: 2.519 s at 35; rate 53 (0.428 s) the control | Neon, line "1" only, DCA env rate1 R / level1 99 / sustain 1 / end 2, DCA key follow 0; offline render of a held A4 (69, velocity 1). 10 ms RMS every 2 ms in dB re the plateau (last 0.4 s); crossings of the knot levels, linearly interpolated. Swing time `(t90 − t50) · 99/40` (offset-free) and the time to −0.05 dB; both within 5 % | rate 35: −23.7 dB 1.265 s, −12 dB 1.772, −3.3 dB 2.279, −1 dB 2.429, full (−0.05 dB) 2.507 s; swing from the slope 2.509 s (t90 − t70 gives 2.509 too). Rate 53: 0.216 / 0.301 / 0.392 / 0.414 / full 0.429 s; swing 0.436 s (t90 − t70 gives 0.454: the 10 ms window smears a 90 ms span). Plateau RMS 0.177 both | holds |

Reading: both documents measured something true under different definitions. The swing time (the rate's meaning)
is 2.5 s at 35; the attack is within about 8 dB of full level at 2.0 s (raw 78.6, between the −12 dB knot at 70 and the −7.4 dB knot at 80, which falls at 2.04 s),
which is what "≈ 2 s" by ear reads. Both now name the definition. The CLAUDE.md's other figures (75 ≲ 0.1 s,
50 ≈ 0.4 s) were not measured here and were replaced by a pointer to the skill's table (crate: 0.57 s at 50,
0.04 s at 75 for the full swing).

## Claim 17, by hand (added 2026-12-08, no page row yet)

The skill said `engine.play()` on a suspended context "is lost without an error". The installed `EngineFacade`
`#play` resumes a `"suspended"` context through `AudioContexts.resume` and then plays. Measured by hand on the jam
demo (0.0.192, the user's Chrome, 44.1 kHz), in a fresh tab at `https://127.0.0.1:5180/jam-arrangement-demo.html`,
an origin with no media-engagement history: the context `suspended`, `navigator.userActivation.hasBeenActive`
false. A listener on the page heading called the SDK's own play (`Object.getPrototypeOf(engine).play`, past the
repo's `initializeOpenDAW` wrapper) and stopped propagation, so the page's document-level resume listener never saw
the click. One real click.

| Arm | Result 1.5 s after the click |
|---|---|
| SDK `play()` in the click handler | `running`, position 3242, `isPlaying` true |
| Control: the same click and `stopPropagation`, no `play()` (new tab, no activation) | `suspended`, position 0, `isPlaying` false |

The control shows the click alone resumes nothing with the document listener kept out, so the resume came from
`play()`. An earlier Playwright run, with the suspension emulated (`suspend()` in a wrapped constructor), agreed:
`suspended`, position 0 → `running`, 2879. Not measured: `play()` with no user activation, and a context in
Safari's `"interrupted"` state (the source checks `"suspended"` only). Verdict: the claim was wrong; corrected in
skill 0.2.1 (SKILL.md rule 5, setup, playback, testing, the bootstrap template).
