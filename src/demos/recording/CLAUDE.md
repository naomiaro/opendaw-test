# Recording Demos — Repo Guide

**SDK rules: read the opendaw skill first** —
`plugins/opendaw/skills/opendaw/references/recording.md` (Create and configure a Tape, Arm and monitor, Start and
stop, Takes, Count-in, Latency, Wait for the saved take, Live peaks, Unstored recordings, Hidden pages and timing),
plus `core.md` (Option, transactions, `SampleLoader.subscribe` and its TDZ trap, `onAdd` vs `onAdded`), `react.md`
(frame loops, not per-frame state; never gate a frame loop on a React ref), `engine.md` (recording preferences, how
an audio region is read) and `playback.md` (the 5 ms jump fade and the 20 ms declick). This file holds what is
specific to this repo: its demos, hooks, measurements and the recording audits.

## How the demos use the SDK

### Starting, stopping, waiting for the take
- Every stop path keeps the take: `stopRecording()`, `stop(true)` alone, and `stopRecording()` then `stop(true)` at
  once, each measured loaded at full length and level (two runs, `stop-paths-debug-demo.html`,
  `debug/2026-12-08-stop-paths/note.md`). They differ in the playhead only. The refused-input start was measured on
  `skill-claims-debug-demo.html?row=start-refused` (`debug/2026-12-08-skill-claims/note.md`).
- The demos' flow (`src/hooks/useRecordingSession.ts`): resolve every take's loader WHILE recording
  (`sampleManager.getOrCreate(audioFileBox.address.uuid)`), stop, wait until every loader is terminal — `"loaded"` or
  `"error"` — with a safety timeout (counting barrier), then `engine.stop(true)` and `engine.play()`. The recording
  loader's blind spot for a late subscriber to `"error"` was measured on
  `skill-claims-debug-demo.html?row=recording-loader-late-subscriber` (an early subscriber hears `error`, a late one
  nothing in 5 s and `loaded()` times out; a loaded take calls a late subscriber back at once).
- `queryLoadingComplete()` is no signal that a take's audio is ready (skill: Wait for the saved take).
- Unstored recordings: `initializeOpenDAW` installs a `RuntimeNotifier` (`src/lib/runtimeNotifier.ts`), so the SDK's
  WAV offer shows as a bar with "Download WAV" and "Discard"; a refused save asks again, Discard ends it. Without a
  notifier the offer tries one save and ends with a `console.warn`
  (`debug/2026-11-23-unstored-recording-download-loop/note.md`, test `src/lib/unstoredRecordingPrompt.test.ts`).
- `capture.armed` mirrored into the box under `ProjectEnv.storeArmed` was measured on
  `skill-claims-debug-demo.html?row=store-armed`.
- Console trail while debugging takes: the SDK logs `[RecordAudio] createTakeRegion` and `finalizeTake`
  (`console.debug`) per take and wrap; a recording stopped before the first wrap gives one take, cut at the stop
  (measured: `skill-claims-debug-demo.html?row=loop-short-take`).

### Stored round trips and the audits
The recording audits leave their Tapes on Inherit, so the recording-alignment and hidden-page pages call
`assertNoStoredRoundTrip` (`src/lib/audit/storedRoundTrips.ts`) at a run's start and end `error:<the refusal>` while
ANY entry is stored (which one applies is known only after the SDK opens the stream; a 50 ms entry measured −25.85 ms
netted against +1.15). The calibration page, served against an override build without round trips, does not check.
The SDK readme's "Latency calibration" section and `documentation/08-recording.md` describe the API.

### Monitoring
The monitor chain as the SDK builds it (`BrowserAudioInput` / `BrowserMonitor`, reached through `CaptureAudio.input`;
the rules are in the skill's Arm and monitor):
```
sourceNode → [channel mapping] → recordGainNode → RecordingWorklet (recording path)
                              ↘ monitorMixdown (channelCount = the capture's) ─┬─ direct ──→ monitorGainNode
                                                                              └─ effects → engine (two channels per
                                                                                 source, the strip) → monitorGainNode
monitorGainNode (2 ch, explicit) → splitter → left / right balance gains → merger → monitorPanNode (pan 0) → destination
sourceNode ↘ keep-alive gain (0) → destination (keeps the source pulled)
```
After a source-node rebuild (250 ms after another stream opens or closes, the device list changes or the context
resumes) a live source reads about 24 ms late for good.

### Finding takes
SDK numbering of `"Take N"` is in the skill (Takes). This repo never reads "Take 1" as "the first take of this
recording": the lead-in take is the one positioned before the loop area (`isLeadInTake` in
`src/demos/recording/takeLeadIn.ts`). Two Tapes recorded together can carry different numbers for one pass of the
loop (a Tape recorded alone first numbers on from where it stood), so the loop demo groups its rows by pass
(`takeIterationNumber`) and labels a row with its regions' own SDK labels (`takeRowLabel`: "Take 5", or "Take 5 · Take
1" when the Tapes differ) — never with a number of its own. Discover takes with `getAllAudioRegions(project)`
(`src/lib/adapterUtils.ts`) or adapter-layer subscriptions (`src/demos/recording/useTakeDiscovery.ts`), never
`boxGraph.boxes()`. A take's Tape: region → track → audio unit, then `UUID.toString(audioUnitBox.address.uuid)`
matches `RecordingTape.id`.

### Take timing figures this repo measured
- A wrap-finalized take's duration is what the engine rendered, not the loop's musical length; the two differ by
  under one sample a lap, which used to make each later take sit about 0.02 ms earlier (the recording register's
  standing-sweep sections).
- Wrap fades on loop takes: with `playback.pauseOnLoopDisabled` on the engine pauses at the wrap and nothing fades.
  Otherwise a loop take starts AT the loop start, so the 5 ms jump fade-in does not apply, but every take has a
  `waveformOffset > 0` and so gets the 20 ms region-start declick (or its authored fade-in); the outgoing take fades
  out over 5 ms. The sample-rate audit's `audio-wrap-*` families measure it (no step at the wrap; about 3 dB of dip,
  and a hit on the loop start about 3 dB softer and 1 ms later, when what follows the loop end differs).
- Read-position seating (skill: engine.md "How an audio region is read") was measured on
  `skill-claims-debug-demo.html?row=read-position-seating`: a 48 kHz file at 44.1 kHz reads at 1.0884354 with no
  drift over 8 s, a mid-region entry and each loop wrap land on the predicted frame within 0.06 frames.

### Live peaks
Run the peaks frame loop for the component's lifetime, ungated (skill: Live peaks; react.md). Reference
implementation: `src/demos/recording/useTapePeaks.ts` (per-take bounds `u0 = waveformOffset * sampleRate`,
`u1 = u0 + duration * sampleRate`, the written count only while `duration` is 0).

### Don't Synthesize Input to Verify Recording — Use the Real Mic (or a same-context loopback)
A `getUserMedia` override returning a `MediaStreamAudioDestinationNode` stream from ANOTHER context reads silent in
the capture; one from the SAME context works (measured rms=0.074515 on a 4 s take, 14.9× the 0.005 pass threshold).
Hand out `stream.clone()` per call so a disarm's `track.stop()` cannot kill the source — `src/lib/audit/loopbackInjection.ts`.
Background: the skill's testing.md and vendor-issues.md. The engine renders silence as flat peaks; that is correct.
If a recording produces no take, poll `engine.recordingStart` / `isRecording`: the SDK makes no take without the
engine's start report (skill: Takes).

### Recording Start-Alignment Harness (standing regression sweep)

Unlisted debug demo that measures where a recorded take actually lands on the timeline,
against a synthetic in-context digital loopback (no real mic, no device latency):

```
recording-alignment-audit-debug-demo.html?scenario=<name|all>&bpm=<n|all>&rate=<44100|48000>
```

Scenarios: `nominal-start`, `janked-start`, `midtimeline-start`, `countin-start`,
`loop-wrap`, plus `multitrack-start` / `multitrack-janked` for two simultaneously armed
tapes (`?scenario=multitrack-all`). `?scenario=probe` runs the loopback feasibility
probe instead of the matrix. `&defaultInput=1` arms on the SDK's default input (the capture
box names no device and the injection withholds every audio input from `enumerateDevices`) —
on THIS harness the only configuration in which the SDK reuses one audio chain across a
cell's takes: a capture naming no device keeps a stream that was itself opened unnamed,
while the harness's loopback leaves `reportDeviceId` off, so a named synthetic device
never matches the empty id the stream reports and the chain is rebuilt per take (a real
named device, which reports its id, reuses on every build); single-tape scenarios only,
since the multi-mic ones name two distinct devices — the page refuses the combination.

**After SDK upgrades, re-run `?scenario=all&bpm=all&rate=48000` and `…&rate=44100`,
then `?scenario=multitrack-all&bpm=120&rate=48000`** — same standing-sweep role as the
sample-rate/quantum-alignment sweep in root CLAUDE.md's Build & Verification.

**Reading a `tail deficit` cell.** `tailMissingMs` is the stop request's context time minus
the end of the saved buffer. The SDK's stop ends the take at the engine's stop stamp
(`engine.recordingStop.contextTime`, the end of the last quantum rendered while recording)
netted by the same output and input latencies as the start, and `RecordAudio` keeps the source
connected until that many frames have arrived (a tail still incomplete after the shortfall plus
one second trims the take to what arrived), so input captured before the stop request is in the take and
`tailMissingMs` reads 0 on every row; the post-stop margin
(`finalizeNumberOfFramesAtLimit − finalizeNumberOfFramesAtStop`) is the netted input delay
plus the stop's own lead, not "whatever had crossed". A tail deficit on a release is therefore a
NEW finding to characterize, not the register's closed stop-path finding (issue candidate 2 /
openDAW#479; its per-release margin table is in
`debug/2026-09-02-recording-start-alignment/note.md`). Judge placement on the netted medians
and the head deficit, as before.

**Reading a multi-mic verdict.** On a build whose profile nets the loopback delay, a
multi-mic cell is `aligned` when (1) each tape classifies clean on its own, (2) the
NETTED skew — raw skew minus the difference between the two tapes' `loopbackDelayMs` —
is within `ALIGNED_TOLERANCE_MS` on every repeat, and (3) every netted repeat passes
what it is held to, each test against the tolerance. A TAPE whose node delay was read
(`nodeDelayMs`, below) has its first-frame time checked: `firstFrameCheckMs` is
`loopbackDelayMs` − node delay − `ANCHOR_OFFSET_MS`, whatever became of the other
tape's tap. A REPEAT with both node delays is held to `medianSkewMsUnaccounted` (raw
skew − the difference of the two node delays). A repeat without both is held to
`MULTITRACK_RAW_SKEW_LIMIT_MS`, which is fitted, and the detail counts those repeats as
not attributed. A cell in which no repeat has both is `investigate`, and its detail
says that this is not a finding about the SDK. How much the node delays judged is in the
cell's `nodeDelayUse`. A repeat that lacks a loopback delay is judged on its raw skew against
the tolerance and marked `raw` in the detail. On a build whose profile does not net, the
rule is (1) and the raw skew within the tolerance.

**Node delays.** The multi-mic page listens to the source node each tape records
through (`nodeTaps` in `loopbackInjection.ts`, `measureNodeDelay` in
`src/lib/audit/nodeTap.ts`) and every row carries that node's delay, read on the context
clock with nothing of the SDK's in it. It is null, with the reason in
`nodeDelayUnmeasured`, unless three windows of the tap match what went into the stream
exactly and at one lag. The taps attach once both takes have a region, so the SDK alone
decides when a node starts being pulled. Every node built on a tape's device since the
repeat before is tapped: the one the SDK dropped is silent, the one that carries signal
is the one recording, and with two that carry signal no delay is given.
`firstFrameCheckMs` is the only figure that tells a buffer not starting at the time the
SDK gives for it apart from the node's own delay: `loopbackDelayMs` carries both, and
the netted skew and the netted median cancel it out. Single-tape rows carry no node
delay.

The raw skew itself is NOT a verdict: it moves by 0 to 4 render quanta from one repeat
to the next (measured up to 10.67 ms; at 48 kHz the streams' delays sit on a lattice of
a quarter quantum), so it is reported as a spread over render quanta in the cell's
detail, over `MULTITRACK_REPEATS_PER_CELL` repeats.

What a netted `aligned` says is narrow: the SDK placed both takes the same way against
its own first-frame times. Where the sound sits in each buffer cancels out of the netted
skew, and so does any error in a first-frame time, which is why rule 3 exists. With node
delays it adds that the first-frame times are true and that the buffers hold the sound
as far apart as the two source nodes delivered it, which can be four render quanta.
Never quote a raw multi-mic skew as an SDK finding, and never quote a netted `aligned`
as "the two recordings line up".

**Where the raw skew comes from.** Each `MediaStreamAudioSourceNode` delivers its stream
with a delay of its own, set when the node starts: two nodes on the SAME stream clone,
created in one task, are a render quantum apart in a third to a half of the pairs, and nodes
started at different moments differ by up to 12 ms. So a second node opened on a stream
measures itself, not the stream and not the SDK's node. A second LISTENER on the same
node reads that node's delay exactly. The injected probe in
`scripts/audit/recording-alignment/stream-tap/` listens to the SDK's own source nodes
that way, from outside the page; the multi-mic page does the same from inside, and the
two agree on every row both read. Measured, the raw skew equals the difference of the
two nodes' delays and `loopbackDelayMs` equals the node's delay plus the harness's
anchor offset (14 frames at 48 kHz, 13 at 44.1 kHz), on every row read. At 44.1 kHz a
node's delay can step by 441 frames (10 ms) in its first second, and a tap that sees it
reports the delay as not read. Anything that loads an AudioWorklet module must have it
loaded before the first take: a load still running when a take starts delays that
take's first frame (117 ms measured).
Chromium 571344687 (a stale first clock read in a processor made right after its module loads)
sits in the same window; see `docs/known-vendor-issues.md`.

`classifyMultitrackCell` throws when asked to net without one delay record per repeat or
without a limit above zero. Replay saved runs (one sample rate at a time) with
`node scripts/audit/recording-alignment/task13-multitrack-netted-verdict.ts [runId …]`.

- Measurement library: `src/lib/audit/recordingAlignment.ts`; calibration constants:
  `src/lib/audit/recordingAuditCalibration.ts`; loopback injection:
  `src/lib/audit/loopbackInjection.ts`; persisted row/envelope contract and the
  schema-generation table (G1-G6) with the one loader the offline scripts use:
  `src/lib/audit/recordingAuditArtifacts.ts` (+ `scripts/audit/recording-alignment/artifacts.ts`).
  Envelopes written now carry `schemaVersion: 2`, `beatGrid: "absolute"`, `cellVerdicts`
  (one record per attempted cell, all-error cells included), `wavUploadFailures`,
  `harnessPathBiasSettleMs`; rows carry `harnessPathBiasSec` (the run-wide value they
  were adjusted with, read ONCE after output started — never Chrome's initial 0) and
  `wavName`/`wavUploadError`. Legacy files are mapped by the loader, never rewritten.
- Every repeat stops an eighth note BEFORE the next metronome click (`STOP_LEAD_PPQN` in
  `src/lib/audit/recordingCellRunner.ts`): a linear take runs four bars less the lead and
  matches 15 beats; `loop-wrap` stops a lead before beat 2 of the pass its last wrap opened.
  A stop just after a click leaves that click 190–280 ms ahead of the next repeat's start,
  a double click on every repeat boundary. Every row persists `stopLeadMs` (the
  request's distance from the click it ends before, read off `engine.position`); under
  `STOP_ROUND_TRIP_MS` the page warns, since no verdict would show a missed lead. An eighth
  note clears the stop's trail up to about 220 BPM (`recordingCellRunner.test.ts` pins the
  matrix tempos).
- `&stopLead=off` stops every repeat just AFTER the click instead (the envelope's `stopLead`
  says which a run did), for telling the harness's own effect apart from the SDK's.
- An envelope names the SDK release that served the run (`sdkVersion`, the
  `OPENDAW_SDK_VERSION` of the served `@opendaw/studio-sdk`), and every row carries the
  engine's own recording-start report (`recordingStartContextTimeSec`,
  `recordingStartPositionPpqn`, read at the stop request). With `firstQuantumTimeSec` they
  reproduce the SDK's placement: `waveformOffsetSec` = recording start − first quantum +
  output latency − the fraction of a pulse the Int32 region position drops (the SDK also
  adds `recording.inputLatency`, which the harness sets to 0). No verdict reads either. The page runs against the installed release only: `vite.config.ts` refuses
  `SDK_DIST_OVERRIDE` (the SDK's `openDAW()` plugin serves the runtime files of the installed packages, so an
  override's JS would run on the installed engine, worker and plugins), and no replacement exists yet, so an
  override built with `node scripts/audit/sdk-override.ts <git-rev> <dir>` cannot be served. Count rare events over saved runs with
  `node scripts/audit/recording-alignment/one-quantum-events.ts`.
- **A worklet's `currentTime` / `currentFrame` can be behind in Chrome.** The worklet scope's
  clock is moved on at the end of a render quantum only if the audio graph lock is free; the
  main thread holds it while it connects or disconnects a node or makes a worklet node (read
  from Chromium's source; Chromium issue 442866743). Measured: while the main thread does such
  work, every `process()` call of some quanta reads the previous quantum's time, or an older
  one, never a later one. A busy main thread alone does not do it. Both start-of-take stamps
  (`engine.recordingStart`, the recording worklet's first-quantum time) are taken while a
  take's nodes are being built, so a raw read there is a quantum early on a rare repeat: a
  netted median one quantum above the run's usual value, a first-frame check of minus one
  quantum, or both (an engine stamp that is early alone puts the take one quantum late, a
  recorder stamp alone one quantum early; both cancel). The SDK does not read the clock raw
  for either: each processor keeps its frame on a `QuantumClock` (lib-dsp: a 128-frame
  lattice anchored at the largest `currentFrame − calls·128` read so far, so a stale read is
  corrected and a stale first read is corrected once a true one arrives); the engine stamps
  the recording start from it, and the recording worklet sends its first-quantum time 16
  calls late so a true read among them repairs it. The browser defect itself stands;
  measurements per release, with and without the repair, are in the register. Any worklet
  that stamps its quanta with `currentFrame` itself is open to the same thing; the node taps
  and the reference recorder repair their stamps (`repairFrames` in `nodeTap.ts`: the clock
  is only ever behind, so a stamp less than one quantum after the call before it is moved to
  exactly that; a recorder's first stamp cannot be repaired). Probe without the SDK:
  `worklet-clock-debug-demo.html` (`src/lib/audit/workletClockProbe.ts`; it says
  `STALE CLOCK`, `CLOCK TRUE`, `CLOCK AHEAD` (a stamp ahead of its quantum, which a stale
  clock cannot make), `NOT CHECKED` when the run watched or worked too little, as on a
  hidden or covered page, or `THREW <stage>`). A bare page runs `idle`, `busy`, `connect`
  and `stream`. `connect` makes at most `MAX_CONNECTS_PER_STRETCH` pairs a stretch: Firefox
  runs each graph call as a message on its render thread and falls behind real time under
  more. `create` runs only when `?conditions=` names it: Chrome shows it only when nodes
  are made in bulk, and Firefox stops rendering under that and starts no context
  afterwards until it is restarted (the page then ends in `THREW context`). A watch that misses its
  deadline says how much audio the context rendered in that time. Firefox and Safari
  read `CLOCK TRUE`. Write-up:
  `debug/2026-10-01-worklet-clock-stale/note.md`.
- **Reading a multi-mic run's clock witness.** The envelope's `clockDiscontinuities` lists
  every call of the reference recorder whose `currentFrame` was not one quantum after the
  call before it. `frame === previousFrame` is the clock standing still (the quantum of that
  call is a stale one; the same frame several times running is one stall of that many
  quanta: `clockStalls`); a step forward marked `betweenChunks` with no repeated frame before
  it could be a lost chunk. Most runs have a few stalls shortly before a record request,
  where the harness schedules its reference clicks (measured: see the debug note); those
  touch no stamp. `one-quantum-events.ts` says for each event tape whether one of its stamps
  reads the frame the clock stood on (the stamp was taken in a stale quantum, early, or
  truly in the quantum before the stall: the two read the same number, and the row's netted
  median and first-frame check say which) and counts the same over ordinary repeats, which
  is the control. It also lists a stamp taken within two quanta of a stall without reading
  its frame: a near miss, and a true stamp. An envelope whose `clockWitnessFailure` is a
  reason has a witness that stopped early; the tally names the run and reads nothing from
  it. A row's `nodeTapRepairedStamps` says how many of its tap's stamps were repaired.
- `&graphChurn=on` (multi-mic scenarios only; any other value is refused) connects and
  disconnects two unrelated gain nodes for `GRAPH_CHURN_MS` from each record request on,
  which forces the stale clock onto
  the SDK's stamps: rows off by whole quanta in the netted median (never negative) and the
  first-frame check (never positive). It runs over the start of the node taps in
  `multitrack-start` and ends before the windows a node delay is read from open
  (`NODE_TAP_WINDOW_STARTS_SEC`). Use it with `multitrack-start`: in `multitrack-janked` the
  jank holds the main thread for about as long as the churn lasts. Every row carries
  `graphChurnPairs`, the connect / disconnect pairs done at its repeat's start, and a repeat
  whose churn threw or did none is an error row. The envelope carries `graphChurn: true`;
  `one-quantum-events.ts` leaves such a run out, and no other script reads the flag.
- The engine boots once per page load (the workers' install inside `SdkAssets.install()` asserts on a
  second `initializeOpenDAW`): "Re-run" on the matrix/multitrack pages re-runs the matrix on the
  cached project/tape(s) under a fresh run token; the probe page is one-shot.
- Campaign register (baselines, prediction outcomes, every known defect and harness
  gap): `debug/2026-09-02-recording-start-alignment/note.md`. Upstream outcome: PR
  andremichelle/openDAW#376 (the reworked fix) is merged and in the installed SDK, and #375
  (simultaneous-take `AudioFileBox` collision) is closed with it — the capture owns the
  recording uuid, there is no box swap after save; #374 (residual start-placement bias)
  is closed as well; PR #418 (the capture's audio chain lifecycle: keep-alive sink, chain
  reuse for a capture naming no device, teardown on `terminate()`, a stream only while armed
  and alive) is merged and in the installed SDK; PRs #378 / #380 are open. The sweep results
  per SDK release are in the register.
- **Release profile.** `auditProfileFor()` resolves a build whose `buildFeatures` carry
  `recordingStart` but not `latencyProbes` (any installed release that ships PR #376) to the
  `release` profile: `classifyCell(..., { netLoopbackDelay: true })` judges each repeat on
  `medianBeatErrorMsAdjusted − loopbackDelayMs`, where `loopbackDelayMs =
  (firstQuantumTimeSec − anchorT0Sec) · 1000` is the loopback path's own input delay for
  that row (persisted per row with `medianBeatErrorMsNetted`, a G6 sub-case in the artifacts
  generation table). Measured on the first release sweeps: netted +0.97…+1.19 ms on 120/120
  rows, so a correctly placed take reads `aligned` and a misplacement fails it — a netted
  cell is `aligned` or `investigate`, never a band match. Bands A–D stay as the profile's
  fallback for rows without a delay. The offline scripts do NOT net (they replay the
  persisted A–D verdicts; their oracle files are unchanged) — a script wanting the netted
  verdict passes the option explicitly.
- **Signature bands are per SDK build.** `signatureBandsFor()` picks the band table from
  the `buildFeatures` list the page probes off the live SDK and persists on the envelope:
  bands A–D (predicted, written before their data existed) for the installed release, and
  the descriptive bands E/F for the calibration branch — selected by the presence of
  `LatencyProbes`, a proxy that exists only on the calibration branch (PR #380; the
  keep-alive sink alone, which the installed SDK has, does not select it).
  The served build decides, not the `sdkBuildProbe` label: a future release that ships
  `LatencyProbes` resolves to E/F even though the marker stamps it `upstream` (INTENDED —
  A–D were fitted to the pre-#376 release and stop describing such a build; pinned in
  `recordingAuditCalibration.test.ts`). Envelopes written before the field fall back to a
  documented run-token threshold. E/F
  were FITTED to the two sweeps they classify, so a match on those runs is the envelope's
  construction, not a reproduced prediction — quote the 8-of-20 figure under A–D beside
  any 20-of-20 under E/F.
- Runs upload `recaudit-summary-<timestamp>.json` / `recaudit-mt-summary-<timestamp>.json`
  plus one WAV per repeat into `.verify-output/` via the dev server's `/__verify` sink.
  Capture WAV names carry the build probe and a per-run token — do NOT join a summary
  row to a WAV by filename alone, that collided silently before the token existed.
- Take placement is judged on the project's **absolute** beat grid (integer multiples of
  the beat period from timeline zero), not a region-anchored one. A region-anchored grid
  manufactures a phantom expected beat whenever no click was captured before the region
  start, which reads as a false content loss on every punch-in take.
- Two reasons a run used to lose repeats, neither a harness bug, both fixed in the installed
  SDK and characterized in the register: `loop-wrap` finalization timed out at a high rate
  (the stop path set a `limit` above the delivered frames; it now limits to
  `numberOfFrames`), and two simultaneous takes of byte-identical audio collided on a
  content-addressed `AudioFileBox` uuid (the capture now owns the uuid).
- Start the transport with a REAL click and keep the window visible — see root
  CLAUDE.md's browser-automation notes.
- Build probe: the page labels each run `candidate` when `CaptureAudio.prototype`
  exposes `calibrateInputLatency` (the loopback calibration, upstream PR #380 — still
  unreleased) and `upstream` otherwise; the label lands in the summary's `sdkBuildProbe`
  and in every WAV name. The marker is always the newest campaign surface the installed
  release lacks (it was `engine.recordingStart` until PR #376 shipped), so re-target
  `detectSdkBuildProbe` (both audit demos) when a release ships #380. Band selection does
  NOT read the label — `profileKeyFor` keys on the persisted `buildFeatures` list; an
  installed release's `[recordingStart]` resolves to bands A–D, the table the Task 9
  (#376-branch) runs were judged against. Rows also persist `firstQuantumTimeSec` (every
  build that ships #376); `firstQuantumTimeSec − anchorT0Sec` is the loopback path's own
  input delay for that row.
- Finalization probe, persisted per row on every build: `finalizeNumberOfFramesAtStop`,
  `finalizeLimitCalls`, `finalizeNumberOfFramesAtLimit`, `finalizeOvershootFrames`,
  `finalizeNumberOfFramesAfter`, `finalizeLoaderState`. The harness patches `limit()` on
  the take's live `RecordingWorklet` instance before it calls `stopRecording()`; a hung
  finalization is an empty `finalizeLimitCalls` with `finalizeLoaderState: "record"`, and
  an error row carries the probe of the repeat that failed.

### Recording While the Page Is Hidden (unlisted)

`recording-hidden-window-debug-demo.html[?driver=window|hidden-safe][&interrupt=cover|modal][&hideAt=start|mid|stop][&hiddenSeconds=<n>][&rate=48000|44100][&bpm=<n>]`
records a Tape through the alignment harness's loopback for eight bars, interrupts the page
at the chosen moment, reads the take with the harness's reader, then records a second,
uninterrupted take. Register: `debug/2026-10-21-hidden-page-recording/note.md`.

- **What still waits for a frame** is in the skill (recording.md, Hidden pages and timing): the
  recorder does not, the view does (also on a fully covered window). Measured: the recorder survives a
  hide at the start, mid-take and at the stop on the SDK's own frame driver — the audio is
  drained by a worker (openDAW#290) and the main thread catches up when it runs again — but
  the page's VIEW freezes for the hidden span (`positionFrozenMs` = the hide, to the sample),
  so a stop driven from a position wait lands late and a harness deadline gives up.
- **The driver.** `initializeOpenDAW`'s `frameDriver` option (default `window`, the SDK's
  path; `?frameDriver=hidden-safe` on any demo URL opts in, except on this page, which passes
  its own `?driver=` as the option) pumps the SDK's `AnimationFrame`
  from a worker tick while hidden and the transport active, plus two seconds of grace, with a
  transport request counting as activity (the engine's own flags arrive through the sync the
  ticks pump). Measured through a 4.7 s hide: frame gap 0.64 s, the position never frozen.
- **`cover` needs a hand.** Nothing the page or the tooling does hides it (a second tab, a
  Playwright page in front, a protocol minimize, a popup of its own): the page asks and waits
  up to two minutes, at the start before the record request, at bar 1, or a bar before the
  stop request, and a run whose interruption was under a second (a `cover` that never hid, an
  alert dismissed at once) reads `not-hidden`. Hide
  Chrome by hand (Cmd+H with Chrome frontmost, click Chrome in the Dock to return). A hand
  reaches the page only some of the time on a machine with two Chrome windows.
- **`modal` is out of any driver's reach.** The page's own `alert()` blocks frames and worker
  messages alike; measured at 9 to 13 s per moment, the take is intact and finalization waits
  as long as the dialog is up. The Playwright tooling's dialog handler dismisses it on cue.
- The metronome is ON during the takes: its clicks in the low band are the beat grid the
  reader matches; off, the reader matches leakage. The judged median nets the loopback delay
  as the harness's release profile does. A take longer than expected is a late stop, not
  damage; the beats say whether the content is whole.

### Input-Latency Calibration Ground-Truth Page (unlisted)

Measures the SDK's loopback input-latency calibration against a delay the harness injects
itself. It sweeps a `DelayNode` in the synthetic loopback's return path, calibrates at each
value, fits the measured input part against the injected delay, applies the calibration, and
runs ONE `nominal-start` cell through the standing sweep's own runner
(`src/lib/audit/recordingCellRunner.ts`) so the verdict is the campaign's metric:

```
input-latency-calibration-debug-demo.html?delays=0,10,25,50&bpm=120&rate=48000
    &armState=steady|fresh&defaultInput=1&repeat=<n>
```

- `?delays=` — injected return delays in ms (default `0,10,25,50`). Refused twice: at parse
  time against a 550 ms static ceiling, and per point against the round trip the run is
  actually measuring, because the SDK searches only 600 ms of lag and an over-long delay
  comes back as a `no-signal` row that looks like a failure. Refused points land in
  `skipped` with the reason.
- `?armState=steady|fresh` — `fresh` disarms and re-arms after `apply`, so take 1 runs on a
  chain the SDK rebuilt. That is the configuration that exposes the two-state chain lottery:
  the calibration is right only for the state it measured.
- `?defaultInput=1` — leave the capture box's `deviceId` unset and withhold every audio input
  from `enumerateDevices`, so the SDK asks for the default device without naming one. NOT a
  reuse-versus-rebuild switch on this page: its loopback reports the device id back
  (`reportDeviceId: true`), so the named mode reuses its chain too and both modes persist
  `getUserMediaOpens: 1`. It selects WHICH reuse rule runs — the unnamed-box rule from
  `546b5bfaa` instead of the named-device one. It cannot coexist with a real device in the
  same page load. (The alignment harness, whose loopback leaves `reportDeviceId` off, is
  where default input is the only reusing configuration.)
- `?repeat=<n>` — after the sweep, run n more calibrations back to back on the same chain,
  CYCLING the delays `?delays=` names (call k at `delays[k mod len]`, with the same settle
  before each call as the sweep), and report the one-quantum miss rate. Each call persists the
  delay it ran at and the previous call's.

Envelope `calib-summary-<runToken>.json`: `sweep` (one row per delay, the full SDK `Result`
plus the requested delay), `warmup` (the discarded priming call), `fit` / `fitIncludingNoisy` /
`fitExcludedNoisy` (the headline fit is `ok` rows only; the all-rows answer is kept so the
exclusion's effect is visible), `applied`, `storedEntry`, `cell` (the runner's verdict and
rows), `harnessLoopbackHopPerRowSec` and `cellRowStates` (the harness's own
`firstQuantumTimeSec − anchorT0Sec` per take, plus `first-after-arm` vs `reused`), `repeats` /
`repeatSummary`, and the shared `buildFeatures` / `captureMode` / `getUserMediaOpens`.
**`getUserMediaOpens` is cumulative per page load**, not per run — a "Re-run" persists the
total since load, so navigate fresh per run if the count is the evidence.

**Real-input mode (`?input=real`).** Same page, same SDK routine, against a PHYSICAL
input instead of the synthetic loopback — the evidence the loopback cannot give: the
detector's hit rate on a real device and the answer's repeatability there.

```
input-latency-calibration-debug-demo.html?input=real&rate=48000&bpm=120
    &repeat=<n>&armState=steady|fresh&deviceId=<id>&label=<text>
```

- Nothing of the loopback is installed in this mode (no `getUserMedia` override, no
  DelayNode, no destination tee; `loopback` is `null` and every loopback-only path throws
  through `requireLoopback()`). `?delays=` and `?defaultInput=` are rejected.
- `?repeat=` defaults to 10 (1–200): the run IS the repeat phase — N direct
  `calibrateInputLatency({})` calls on the chosen device, then one `{apply: true}`.
  `?armState=fresh` disarms and re-arms HALFWAY through (after call ⌈N/2⌉), so the second
  half measures a chain the SDK rebuilt; each persisted call carries `chainIndex` 0/1.
- `?deviceId=` preselects an enumerated input; `?label=` prefills the free-text run label
  (persisted as `runLabel` — say what was plugged in: "cable loopback", "laptop mic +
  speakers").
- No applied take cell: `cell.status` is `"skipped"` (its reference clicks and band split
  assume the loopback tap). No injected delay: `sweep: []`, `fit: null`. The probe
  traverses the real output device, so `harnessPathBiasSec` is 0 and a 0
  `audioContext.outputLatency` read is recorded (`outputLatencyAtStartSec`,
  `outputLatencyAfterFirstCallSec`, `baseLatencySec`), not refused.
- A call that throws or times out is persisted as an `error` row (verdict `"error"`, the
  message in `reason`, NaN figures) and the run continues — one deadline must not lose the
  calls before it. `getUserMediaOpens` counts the page's ACTUAL opens since load, the label
  unlock included (expected 2 on a steady run and 3 on a fresh one — not yet measured: the
  six 2026-09-03 envelopes predate the counter and persist the arm count, 1 or 2, and no
  `armedStreamDeviceIds`). The stored entry is looked up under the stream the apply ran on
  (`deviceId`); every armed stream's id is in `armedStreamDeviceIds`, and
  `streamDeviceIdChanged` says whether a re-arm reported a different one. Every arm also
  compares the reported id with the REQUESTED one: the SDK's `#updateStream` falls back to
  the default input when `{exact: deviceId}` fails (a console.warn only), so
  `deviceFallback` / `requestedDeviceId` / `arms` (per chain: ids, fallback flag, the
  track's `getSettings()` re-read after each re-arm, also `trackSettingsPerChain`) label
  the run instead of throwing. A re-arm that fails is an `error` row, the envelope is still
  uploaded, and the run ends `error:<message>`. Real mode persists `repeatSummary: null`
  and `repeats` as the SDK `Result` plus `index`/`chainIndex` only — never the loopback
  page's pooled-mode per-row fields — `realSummary` is the authority (the six 2026-09-03
  envelopes predate this and carry a pooled `repeatSummary` and per-row miss flags to be
  ignored). The status trail is cumulative per page load (setup → device at load, then the
  run's stages, `rearming` on a fresh run).
- Envelope additions: `inputMode: "real"`, `runLabel`, `device` (`deviceId`/`label`/
  `groupId`), `trackSettings` (the armed track's `getSettings()`: deviceId, latency,
  sampleRate, channelCount, echo/noise/AGC flags — proof of the processing state and the
  browser's own latency figure), `realSummary` (`src/lib/audit/realInputSummary.ts`,
  pure + tested: counts per verdict, usable-call stats, and PER CHAIN the modes, clusters
  and round-trip states; a descriptive `repeatable` / `two-state` / `scattered` /
  `unusable` verdict decided on the chain's clusters (steady) or on the two chain medians
  (fresh), `verdictBasis` says which — no band, no pass/fail). Three things a call off
  its chain's mode can be are kept apart: `anchorDisagreements` (A vs B > ½ quantum, the
  SDK's detector), `stateTransitions` (a ≥ ½-quantum step from the previous agreeing call,
  anchors agreeing — counted on a last call too; `confirmedByFollowingCall` says whether a
  later agreeing call held the new state; `isOneQuantumStep` within 25 % of a quantum) and
  `isolatedDeviations` (one call off, anchors agreeing, previous and next at the mode —
  expected 0; a chain's off FIRST call is `firstCallOff` instead). Clusters are read on
  the input part unless `outputLatencyReported` flips within the run, then on the round
  trip (`verdictSeries`).
  Never judge a fresh run's second chain against the pooled mode: the rebuilt chain lands
  where it lands, and that difference is `chainMedianDifferenceQuanta` only. Loopback
  envelopes gain only `inputMode: "loopback"`. `#real-verdict` carries `data-verdict`.
- Run recipe (not runnable at present: it needs the calibration-branch build served through
  `SDK_DIST_OVERRIDE`, which `vite.config.ts` refuses with the SDK's `openDAW()` plugin, and no replacement
  exists yet): serve the calibration-branch build; open the URL
  on a visible window; grant the mic permission (the page asks once to unlock device
  labels); pick the device in the select and type a label; click Start with a REAL click.
  Acoustic case: keep the room quiet — every call plays three audible bursts out of the
  speakers, and the mic must hear them. Cable case: route the interface's output into the
  chosen input physically. One fresh navigation per run.
- **Measured so far** (2026-09-03, branch `9d0cccb88`, Chrome/macOS): ONE device — a MacBook
  Pro built-in microphone, acoustically — six runs (2 + 5 × 30 calls; 48 and 44.1 kHz; steady
  and fresh). Every call 3/3 bursts at 30.55–38.16 dB; round trip constant to ≤ 0.024 frame
  within a chain state; the browser's track `latency` (0.002666 s) sits 35–63 ms under the
  measured input part; the second-anchor detector's first real hit (1 in 152, anchor B one
  quantum off, A at the mode); the input path stepping DOWN one render quantum mid-chain and
  holding (2 of 5 chains at 48 kHz, 0 of 3 at 44.1) — a stored calibration 2.67 ms off until
  recalibrated, and invisible to the anchor check by construction; page loads ~24 ms apart at
  48 kHz, re-arms under one quantum, neither on a 32- or 128-frame lattice. NOT measured: a
  cable loopback, other browsers/devices, a take cell on a real path. Tables, findings with
  status, what remains: `debug/2026-09-02-recording-start-alignment/note.md`, section "Real-device
  calibration (2026-09-03)"; recompute with
  `node scripts/audit/recording-alignment/task12c-real-input-tables.ts [runs|chains|events|all]`.

**Branch API shim.** `calibrateInputLatency`, `clearInputLatencyCalibration` and
`recording.inputLatencyCalibrations` exist only on the upstream calibration branch, and this
repo's tsc resolves `@opendaw/*` types from the installed release, so the page reaches them
through local structural interfaces plus a runtime feature check. Delete the interfaces and
the check when a release ships the API. The page needs the branch build served through
`SDK_DIST_OVERRIDE` and says so when it is missing; that override is not supported with the SDK's `openDAW()`
Vite plugin (`vite.config.ts` throws on it, the plugin serving the installed release's runtime files only), so the
page cannot be served against a branch build until a replacement exists.

Measurements, findings and what remains: `debug/2026-09-02-recording-start-alignment/note.md`,
section "Input-latency calibration (2026-09-02)" (loopback) and "Real-device calibration
(2026-09-03)". Offline recomputation:
`node scripts/audit/recording-alignment/task12b-calibration-tables.ts` (loopback) and
`node scripts/audit/recording-alignment/task12c-real-input-tables.ts` (real device).

## Reference Files
- Recording demo: `src/demos/recording/recording-api-react-demo.tsx`
- Loop recording demo: `src/demos/recording/loop-recording-demo.tsx`
- Recording tape card: `src/components/RecordingTapeCard.tsx`
- Take timeline: `src/demos/recording/TakeTimeline.tsx`
- Engine preferences hook: `src/hooks/useEnginePreference.ts`
- Takes preferences panel: `src/demos/recording/TakesPreferencesPanel.tsx`
- Loop setup panel: `src/demos/recording/LoopSetupPanel.tsx`

## Shared Recording Hooks
- `src/hooks/useRecordingSession.ts` — state machine (idle → counting-in → recording → finalizing → ready → playing), engine subscriptions, eager sampleLoader finalization barrier
- `src/hooks/useAudioDevicePermission.ts` — mic permission + input/output device enumeration
- `src/hooks/useRecordingTapes.ts` — Tape instrument creation, capture config, arming, tape add/remove
- `src/demos/recording/useTapePeaks.ts` — live + finalized peaks rendering per tape (CanvasPainter lifecycle)
- `src/demos/recording/useTakeDiscovery.ts` — reactive take discovery/grouping via adapter-layer subscriptions
