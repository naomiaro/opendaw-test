# Known vendor issues to work around

A register of browser, platform and hosting behaviours outside the SDK that this repo has
measured and works around. Read it before debugging a symptom that matches one: a listed
behaviour is not a new finding, and each entry says where its workaround lives, or what is
still to do.
It is a register, so it carries versions and dates; the chapter docs and CLAUDE.md state the
present only. Add an entry when a vendor behaviour costs a session; retire it (keep the row,
mark it fixed, name the version) when the vendor ships a fix and a re-measurement confirms it.

Each entry: the tracker and its status, the symptom, where it shows up here, the workaround and
where it lives, the evidence, and when it was last checked. Every vendor section keeps two kinds
apart: **Measured here** — behaviours reproduced in this repo, each with its workaround in place,
which a matching sweep cell is read against instead of filed — and **Watched** — open upstream
issues read from the tracker and never reproduced here, whose "Where it bites here" says what a
matching symptom would look like. A watched entry is a candidate, not an attribution: reproduce
first (an SDK regression can look the same), and move the entry up only on a measurement.
**Observations** is a chapter of its own: measured platform behaviour that is not, or not known to
be, a defect — things a recording or timing harness must account for, each with what it costs and how
it is accounted for. Its entries have no upstream tracker ("none; measured behaviour, not reported")
or are by design, and are grouped by vendor with the same entry format. They are kept apart so that the
vendor sections hold only what could be filed or is filed. An observation that turns out to be a
defect is filed, and its entry moves to the vendor section with the tracker.

Grouped by vendor: Chromium (Chrome, Edge, Brave), Firefox, WebKit (Safari, iOS, WKWebView), then the gaps that
span them, then the observations, then the hosting and tooling entries. The three browser sections were swept from their trackers on
2026-10-22 (`node .claude/skills/sdk-upgrade/scripts/bugzilla.cjs <host> search|read …` for the two Bugzillas; the
Chromium tracker through the browser) for Web Audio, worklet, OPFS, `getUserMedia` and `SharedArrayBuffer` issues, and
on 2026-10-23 for Web MIDI (the Chromium component Blink>WebMIDI's 74 open issues, `WebMIDI` / `MIDI` quicksearches
on the two Bugzillas): the SDK's `MidiDevices` is a Web MIDI client, and the MIDI sweeps' figures are Chrome's
`MIDIMessageEvent.timeStamp`.

# Chromium

## Measured here

### Chromium [442866743](https://issues.chromium.org/issues/442866743) — a worklet's clock stands still while the main thread changes the audio graph

- **Tracker:** [issues.chromium.org/issues/442866743](https://issues.chromium.org/issues/442866743),
  "currentTime and currentFrame sometimes freeze for a render quantum". Filed 2025-09-03, **open**;
  reproduced by Chromium triage on 142–144 and back to M-132. The cause (the render thread moves the
  clock on only when it gets the audio graph lock, which the main thread holds while it connects or
  disconnects nodes, builds a worklet node or a stream source, or disposes nodes — bulk node creation
  stalls it through the garbage collector's dispose, inferred from the source) and a quicker trigger are on the issue as comment 5 (2026-10-01,
  from this repo). SDK side: [openDAW#424](https://github.com/andremichelle/openDAW/issues/424) (filed 2026-10-01).
- **Symptom:** every `process()` call of some quanta reads the previous quantum's `currentFrame` /
  `currentTime`, or an older one, never a later one, while the main thread connects or disconnects
  nodes or constructs a worklet node. A busy main thread alone does not do it. Chrome only: Firefox
  157 and Safari 18.6 read a true clock under the same probe.
- **Where it bites here:** any worklet that stamps its quanta with `currentFrame`. Both start-of-take
  stamps are taken while a take's nodes are being built, so a raw read is a quantum early on a rare
  repeat: a netted median one quantum above the run's usual, a first-frame check of minus one
  quantum, or both.
- **Workaround:** the SDK's `QuantumClock` (lib-dsp) keeps each processor's frame on a 128-frame
  lattice anchored at the largest `currentFrame − calls·128` read so far, so a stale read is
  corrected at once and a stale first read once a true one arrives; the engine stamps the recording
  start from it and the recording worklet sends its first-quantum time 16 calls late. In this repo
  the node taps and the reference recorder repair their own stamps (`repairFrames` in
  `src/lib/audit/nodeTap.ts`: the clock is only ever behind). A worklet you write must do the same.
- **Evidence:** `debug/2026-10-01-worklet-clock-stale/note.md` (mechanism from Chromium's source,
  three natural events, forced churn); SDK-free probe `worklet-clock-debug-demo.html`; forced with
  `&graphChurn=on` on the recording-alignment harness (48 of 48 rows at 0 / 0 quanta since the
  workaround); natural tally `node scripts/audit/recording-alignment/one-quantum-events.ts`.
- **Last checked:** 2026-11-06 (SDK 0.0.182 sweep, Chrome 156: 0 events in 76 repeats, forced 48 / 48, as
  on 0.0.179, 0.0.180 and 0.0.181; the tracker unchanged since comment #5). The
  browser is unchanged; re-read the tracker at each SDK upgrade and retire the repairs only on a
  Chrome that reads true under the probe.

### Chromium [436552046](https://issues.chromium.org/issues/436552046) / [401692415](https://issues.chromium.org/issues/401692415) — OPFS usage written through sync access handles is not counted, and a delete drives the saved figure negative

- **Tracker:** [issues.chromium.org/issues/436552046](https://issues.chromium.org/issues/436552046)
  "OPFS data cannot be deleted" (filed 2025-08, **open**, P2, assigned) and
  [401692415](https://issues.chromium.org/issues/401692415) "StorageManager::estimate reports high OPFS
  utilization after purging all files" (open). A reporter's deterministic root cause (2026-09-25, Chrome
  154): writes through `FileSystemSyncAccessHandle` never update the persisted per-origin usage
  (`File System/<n>/t/.usage`), `createWritable()` writes do; `removeEntry()` subtracts the file's full
  size, so the saved value goes negative and the next browser start reads it as 2³² + value, about 4 GB
  for an origin that stores nothing. While the browser runs, `estimate()` is right; only the persisted
  value drifts.
- **Symptom here:** `navigator.storage.estimate()` reported 40 MB against 8.7 GB of sample files under
  `samples/v2` — the SDK's OPFS worker writes samples through sync access handles, so they were never
  counted. The inverse is measured too, in the user's Chrome across a full quit and reopen: after a
  64 MiB file written through a sync handle was deleted with a plain `removeEntry()`, the next start read
  the origin as 4 278 445 047 bytes, 2³² + a saved figure of −16 522 249. That is about +50.6 MB before
  the delete if the delete took the full 64 MiB, as the off-disk reading below and round 2 show. A truncate-first run and a second restart moved the saved figure by
  −238 137 857 against −238 135 417 predicted for the 238 MB of demo samples deleted by hand in between,
  so the truncated delete subtracted nothing. In-session `estimate()` follows the write and the delete
  (`COUNTED`, +67 109 044 for 67 108 864 bytes). The saved per-origin file read off disk in Playwright's
  Chrome dropped by exactly 67 108 864 on a plain delete and by 0 on a truncate-first one; that
  profile's `localhost:5173` figure stood at about −22.7 GB, read as 3.89 GB with no file stored. On a
  browser with a hard per-site quota (Brave: 2 GiB) such a reading makes the origin look over quota.
- **Where it bites here:** judging whether the per-page sample sweep works; any storage read-out; a quota
  check before a write.
- **Workaround:** sum the file sizes under `samples/v2` instead; never trust `estimate()` for OPFS. The
  reporter's: truncate a file to 0 through a sync access handle before `removeEntry()`, which keeps the
  saved usage from going negative, confirmed here on the saved figure across a restart. The SDK's OPFS
  worker (lib-fusion's `OpfsWorker`) writes through sync access handles (`createSyncAccessHandle` on its
  write path) and, since [openDAW#527](https://github.com/andremichelle/openDAW/issues/527) (filed from this repo,
  closed 2026-11-06, in SDK 0.0.182), empties every file with `truncate(0)` right before `removeEntry` on all its
  delete paths, recursively through a folder; a file it cannot open is logged with a `console.warn` and removed
  anyway. So the demos' page-load sweep no longer lowers the saved figure, measured across two restarts of Playwright's Chrome on
  2026-11-06: the sweep removed 42 files, 245 921 890 bytes, plus a truncate-first probe run, and the drift read **−10 090 bytes**
  (`restartDriftBytes`), where the window before it, two plain deletes by the probes (67 109 044 and 356 515 840 bytes), read
  −423 749 996. A negative figure already saved stays (−1 322 284 263 here). The probe's plain arm calls `removeEntry` itself and keeps showing Chrome's behaviour. (`clearStoredSamples()` in `src/lib/storedSamples.ts` also checks
  with `Workers.Opfs.exists` after a delete because `Workers.Opfs.delete` reports nothing when it fails
  — an SDK quirk, not the browser's.)
- **Evidence:** root CLAUDE.md, "Stored Samples Are Swept at Page Load" ([repo PR #132](https://github.com/naomiaro/opendaw-test/pull/132));
  `debug/2026-10-22-chromium-watched-issues/note.md`, "opfs-usage"; probe
  `chromium-watched-issues-debug-demo.html?issue=opfs-usage` (`&truncateFirst=1`), restart envelopes
  `chromium-opfs-usage-mvk4oyf2-4spf.json` (plain; uploaded before the two's-complement decode, the file
  reads `NOT CHECKED phantom-before-run`; its figures re-judged `NEGATIVE USAGE`, pinned by the Node test) and `chromium-opfs-usage-mvk4zzeo-oolp.json`
  (truncate-first), in-session runs `mvk4ksbd-jmyd`, `mvk4yy1c-cddi`, `mvk3l4wh-mr7j`, `mvk3ldkp-0zna`.
- **Last checked:** Chrome 155.0.8059.85, macOS 15.6.1, 2026-10-22: `NEGATIVE USAGE` after a restart of
  the user's Chrome, probe `?issue=opfs-usage`; the truncate-first workaround confirmed on the saved
  figure across a second restart. In-session half on Chrome 156.0.8078.49, 2026-10-29 (SDK 0.0.179
  sweep, Playwright's Chrome): `COUNTED` (+67 109 044 of 67 108 864 bytes, 0 left after the delete;
  `chromium-opfs-usage-mvtrnspq-5x1m.json`); again on Chrome 156.0.8078.81, 2026-11-04 (SDK 0.0.181 sweep):
  `COUNTED` (+67 109 044 of 67 108 864 bytes, 0 left after the delete; `chromium-opfs-usage-mw2djyvu-ln2m.json`);
  the tracker unchanged since 2026-09-25. The restart half on Chrome 156.0.8078.81, Playwright's Chrome, 2026-11-06: `NEGATIVE USAGE`
  (`chromium-opfs-usage-mw57u54d-qkob.json`, `-mw58s584-7otb.json`, saved figure −898 524 177 then −1 322 274 173). Closing the Playwright browser's
  last page restarts Chrome on the same profile, and the probe reads that as a restart, so this row needs no hand there.

### Chromium [516995393](https://issues.chromium.org/issues/516995393) — no input-latency figure in the Web Audio API (a spec gap)

- **Tracker:** [issues.chromium.org/issues/516995393](https://issues.chromium.org/issues/516995393),
  "Web Audio API input latency reporting - audio recording latency compensation in DAW app". Filed
  2026-05-27 by a browser-DAW developer with openDAW as the example, P2, **status External Dependency**:
  Chromium's answer (2026-05-28) is that the API has three output-latency measures (`baseLatency`,
  `outputLatency`, `AudioPlaybackStats`) and none for input, that Media Capture and Streams lets a page
  request a latency range but not read the actual one back, and that it needs specification work first.
- **Where it bites here:** the whole recording start-alignment campaign (`debug/2026-09-02-recording-
  start-alignment/note.md`): a take is placed by `outputLatency` plus a guessed input latency, so a real
  device records late by its own input delay (tens of ms, device-dependent) unless calibrated.
- **Workaround:** the SDK's `recording.inputLatency` preference and per-capture `captureBox.inputLatency`
  (`InputLatency.EqualsOutput` doubles the compensation), and the loopback calibration on the upstream
  calibration branch ([openDAW PR #380](https://github.com/andremichelle/openDAW/pull/380), unreleased; this repo's `input-latency-calibration-debug-demo.html`
  measures it). The browser's own `MediaStreamTrack.getSettings().latency` is nominal: 2.67 ms reported
  against 35–63 ms measured on the built-in microphone.
- **Evidence:** a probe measurement (2026-10-28, MacBook Pro built-in devices, Chrome stable, 48 kHz): an
  MLS loopback through the built-in speakers and microphone (`echoCancellation`, `noiseSuppression` and
  `autoGainControl` off, mono, a 48 kHz context on a 48 kHz device) measured a round trip of 66.42 ms.
  `outputLatency` read 27.00 ms, so the input part (round trip − `outputLatency`) is 39.42 ms. Across later
  runs that day the pre-suspend round trips were 63.9–66.2 ms, varying by a millisecond or two between graphs.
- **Last checked:** 2026-10-22 (tracker read); the input part measured again 2026-10-28.

### Chromium [571344687](https://issues.chromium.org/issues/571344687) — a worklet processor made right after its module loads reads a stale first clock

- **Tracker:** [issues.chromium.org/issues/571344687](https://issues.chromium.org/issues/571344687),
  "AudioWorklet: currentTime is stale in the constructor and first process() after slow module loading".
  Filed 2026-10-08, **open**, P2; reproduced by Chromium triage on Linux, Windows and macOS, Chrome 155 to
  Canary 157 and back to M-144 (not a regression). Chrome only: Firefox 157 reads true. The reporter's
  reading of the source: the global scope's frame is a snapshot taken when the worklet object proxy is
  created and is only updated once the worklet thread renders its first quantum.
- **Symptom here:** in a running context, a processor built right after `addModule()` resolves reads the
  same frame in its constructor and its first `process()`: the frame the clock stood at when the first
  `addModule()` STARTED. The second `process()` reads the node's creation frame plus 128, and the clock is
  true from then on. The lag tracks the load time: at most 5.8 ms with no extra module (the probe's own
  module is the context's first load, so this is the issue at its smallest, not a control), 29.0 ms
  after a module of 12 000 exported functions (20–27 ms load), 110.3 ms after a top level that
  busy-waits 100 ms. 14 of 15 runs stale. A processor that seeds a counter from its constructor's
  `currentFrame` keeps the lag for its whole life.
- **Where it bites here:** the engine worklet, built at boot right after its module loads, so in the
  window whenever the context is already running at boot. It does not read the clock in its
  constructor, and its `QuantumClock` takes the true frame from the second quantum on. A recording's
  worklet is made long after the recorder's module loads (once, at engine install), outside the window.
  The recording CLAUDE.md's rule that a worklet module must be loaded before the first take (a load
  still running delays that take's first frame, 117 ms measured) is a different reading: that first
  frame ARRIVED late, this issue's read LAGS, and a lagging read alone would place a take early.
- **Workaround:** the SDK's `QuantumClock` (lib-dsp) anchors at the largest `currentFrame − calls·128`
  seen, so a stale first read is corrected by the first true one; the recording worklet sends its
  first-quantum time 16 calls late for that reason. A worklet of ours must re-read the clock in
  `process()` and never seed one from its constructor; check any new worklet for that.
- **Evidence:** `debug/2026-10-22-chromium-watched-issues/note.md`, "first-read"; probe
  `chromium-watched-issues-debug-demo.html?issue=first-read`, envelope
  `chromium-first-read-mvk1dr2x-2os8.json` (each run's raw frames).
- **Last checked:** Chrome 156.0.8078.81, macOS, Playwright's Chrome, 2026-11-06 (SDK 0.0.182 sweep): `STALE FIRST
  READ`, 15 of 15 runs (none 5, large 5, slow 5; largest lag 2 / 8 / 36 quanta; `chromium-first-read-mw57tdrx-4pf5.json`). 2026-11-04 (SDK 0.0.181 sweep): 13 of 15 runs (none 3, large 5, slow 5; largest lag 2 / 8 / 40 quanta;
  `chromium-first-read-mw2dew78-uuru.json`); the tracker unchanged since 2026-10-09. Chrome 156.0.8078.74,
  2026-10-30 (SDK 0.0.180 sweep): 15 of 15 runs (none 5, large 5, slow 5; `chromium-first-read-mvvenof5-os3b.json`).
  Chrome 156.0.8078.49, 2026-10-29 (SDK 0.0.179 sweep): `STALE FIRST READ`, 14 of 15 runs (none 4, large 5, slow 5; `chromium-first-read-mvtrhq4m-4ncj.json`),
  as on Chrome 155 (2026-10-22, 14 of 15).

### Chromium [575891839](https://issues.chromium.org/issues/575891839) — the worklet clock runs at half speed after a back/forward-cache restore

- **Tracker:** [issues.chromium.org/issues/575891839](https://issues.chromium.org/issues/575891839),
  "AudioWorklet clock slows to ~0.5× after BFCache restoration, causing distorted playback". Filed
  2026-10-21, **open**, assigned to a Chromium engineer on 2026-10-27 (P2, S2, Blink>WebAudio; read
  2026-11-04); macOS, Chrome 155 and Canary 158; not in Firefox or Safari.
  The reporter's symptom: a running context with a worklet node, restored from the cache, keeps
  `running` but advances at half speed, its output lower-pitched and distorted; a context with a plain
  OscillatorNode is unaffected. `suspend()` / `resume()` does not repair it, a reload does; it disappears with
  `--disable-features=WebAudioBypassOutputBuffering` (the reporter's isolation). Comment #3 (2026-10-27,
  read 2026-10-29), not reproduced here: the same half speed follows a plain page FREEZE → resume (Page
  Lifecycle, `Page.setWebLifecycleState` frozen → active for about 3 s), visible or background tab, Chrome
  and Edge 156 on macOS 26, a worklet context 1.000 → 0.500, a worklet-free context unaffected, gone with
  the same flag. A tab Chrome freezes in the background would come back at half speed with no navigation,
  which `pageshow` with `persisted` never sees: the reload guard below does not cover it. A candidate until a
  probe freezes a page here: `?issue=freeze` (two silent contexts, a worklet one and a worklet-free control,
  measured before and after the document's `freeze` → `resume`; `NOT CHECKED no-freeze` when no freeze
  arrives). In Playwright's Chrome the protocol's `Page.setWebLifecycleState` is accepted but delivers no
  `freeze` event to a visible page (2026-10-29, run `mvtwaa9y-vgfv`, `NOT CHECKED no-freeze`, both clocks
  0.98 at baseline); the reading needs the user's Chrome, with the same call sent from DevTools' Protocol
  monitor. `chrome://discards`' Discard is no substitute: the tab reloads on return (`document.wasDiscarded`),
  which the probe records as `NOT CHECKED discarded-not-frozen` (a first attempt that way, 2026-10-29, came
  back reloaded, before the probe recorded it). Tried 2026-10-29 in the user's Chrome 155 and 156 (macOS
  15.6.1) and stopped, not reproduced: a protocol freeze delivered no `freeze` event (the probe's heartbeat
  now also catches a stopped page), and "active" did not reliably bring the page back (once frozen through a
  reload, once blank). Not tried: a hidden tab, or a freeze Chrome makes on its own.
- **Symptom here:** a page with a running context and a worklet node, restored from the cache
  (`pageshow.persisted` true), keeps `state: running` and runs its clock at half the wall clock in every
  window measured. Three one-second windows after the restore read 0.4867 / 0.4988 / 0.4986 and
  0.4813 / 0.5046 / 0.4984 in two runs, against 1.0008 and 0.9774 before. Analysers read both tones at
  their exact pitch before and after: the samples are right, the graph renders them at half speed.
- **Where it bites here:** a demo that is playing when the user leaves it and comes back with Back. The
  looping demo, playing, entered the cache despite its held Web Lock, came back with no
  `notRestoredReasons` and still "Playing", and its position advanced 1.50 s in 3.00 s of wall clock
  (0.4996); a fresh load of it ran at 0.993. One run, through an injected `pageshow` listener, not swept.
  A page that has requested MIDI access is never put in the cache ([40635109](https://issues.chromium.org/issues/40635109)
  below, measured 2026-10-23), so the MIDI recording demo, the Nano demo and the two MIDI audit pages that request
  access are out of its reach once the visitor has enabled MIDI on them; before that click they are cacheable like the
  rest.
  The dev server's HMR socket and COOP / COEP did not keep the probe page out of the cache either.
- **Workaround:** in place. Every demo that boots through `initializeOpenDAW` installs
  `installBfcacheReloadGuard` (`src/lib/bfcacheReloadGuard.ts`) before its first await: on `pageshow`
  with `persisted` the page reloads itself, so a visitor who comes back with Back lands on the demo as
  on a first visit. A reload is the one repair a page can apply that the tracker reports working, and the
  one verified here (the restored looping demo reloaded, then ran at 0.999; note, "bfcache", the dated
  update). The guard fires in every browser that restores from the cache; the defect is Chrome's, the
  reload is unconditional. The SDK-free probe page does not boot through init and still measures the
  raw behaviour. (Keeping the page out of
  the cache was not an option: a `pagehide` listener does not do it, an `unload` listener did and Chrome
  is deprecating that, and `Cache-Control: no-store` is no longer an absolute block in Chrome either.)
  Run the probe in a Chrome the user launched: Playwright's Chrome runs with
  `--disable-back-forward-cache` and reads `NOT CHECKED not-cached`.
  For a freeze → resume the page keeps what the visitor had on it (an unexported take, say), so the
  repair is the visitor's to choose: `initializeOpenDAW` also installs `installFreezeClockCheck`
  (`src/lib/freezeClockCheck.ts`): on `resume` (once the context runs, if it was suspended) it lets the
  clock settle for half a second, measures two one-second windows and, when both read under 0.75 of the
  wall clock, shows a notice offering a reload and saying what a reload discards
  (`src/lib/clockSlowNotice.ts`) instead of reloading. A `freeze` cancels a check in progress, so no window
  spans frozen time; every outcome logs one `[freeze-clock-check]` debug line. Scope: `resume` only; a
  renderer stopped and restarted without Page Lifecycle events (system sleep) is not checked.
- **Evidence:** `debug/2026-10-22-chromium-watched-issues/note.md`, "bfcache"; probe
  `chromium-watched-issues-debug-demo.html?issue=bfcache`, envelopes `chromium-bfcache-mvk1sddg-wilz.json`
  and `chromium-bfcache-mvk1suit-b7ru.json`.
- **Last checked:** Chrome 156, macOS 15.6.1, the user's Chrome, 2026-11-04 (SDK 0.0.181 sweep): `HALF SPEED`
  (ratio 0.5018 after the restore, 0.4984–0.5048 in three windows, 19.8 s away, `persisted: true`;
  `chromium-bfcache-mw2focod-n3h6.json`); the tracker assigned 2026-10-27. Chrome 155.0.8059.85, 2026-10-22: `HALF SPEED`
  twice, probe `?issue=bfcache`. Workaround verified 2026-10-23 on `looping-demo.html` (navigation type
  `reload` after Back, ratio 0.999).

### Chromium [40635109](https://issues.chromium.org/issues/40635109) — a page that has requested MIDI access is not put in the back/forward cache

- **Tracker:** [issues.chromium.org/issues/40635109](https://issues.chromium.org/issues/40635109), the "BFCache
  Correctness: pages in BFCache should not break platform APIs" umbrella, **in progress**, P2 (demoted from P1 in the
  2026-06 debt sweep). Among its commits the browser test `WebMidiNotCached` (relanded 2019-12-04), which pins that a
  document holding a `MIDIAccess` is not cached; Blink's scheduler tracks the request as
  `WebSchedulerTrackedFeature::kRequestedMIDIPermission` (`web_scheduler_tracked_feature.cc`, read 2026-10-23).
- **Symptom here:** a page that called `navigator.requestMIDIAccess()` and holds the access, navigated away from
  and returned to with Back, is loaded afresh: navigation type `back_forward`, `pageshow.persisted` false, and
  `performance.getEntriesByType("navigation")[0].notRestoredReasons` lists the reasons `masked` and `midi` (the
  API's name for the feature; the tracker's prose says "requested midi permission"). Two runs, both the same. The
  same page without the request, in the same Chrome a minute apart, was restored (`persisted` true) and ran its
  clock at 0.499 — the positive control that the cache was on.
- **Where it bites here:** it narrows [575891839](https://issues.chromium.org/issues/575891839) above. The MIDI
  recording demo and the Nano demo call `MidiDevices.requestPermission()` when the visitor enables MIDI, the two MIDI
  audit pages when Run is clicked; from that moment a visitor who leaves them and comes back with Back gets a fresh load
  from the browser itself, and the reload guard never fires there. Before that click, and on the audio-only demos, the
  half-speed clock remains the risk the guard covers. The Neon and Apparat demos only use the SDK's software
  input, never request access, and are cacheable like the rest. Measured on the SDK-free probe, not swept over the
  demos: the mechanism is the request itself, which the demos make through the same API.
- **Workaround:** none needed; the behaviour is in the demos' favour. Nothing in this repo relies on a MIDI page
  being cached.
- **Evidence:** `debug/2026-10-22-chromium-watched-issues/note.md`, "bfcache", the MIDI arm; probe
  `chromium-watched-issues-debug-demo.html?issue=bfcache&midi=1` (verdict `MIDI BLOCKS CACHE`), envelopes
  `chromium-bfcache-mvle4tqu-7mcs.json` and `chromium-bfcache-mvle6m6x-hp50.json`; control
  `chromium-bfcache-mvle5mr7-1e5v.json` (`?issue=bfcache`, `HALF SPEED`, persisted).
- **Last checked:** Chrome 155.0.8059.85, macOS 15.6.1, the user's Chrome, 2026-10-23: `MIDI BLOCKS CACHE` twice.
  Run it in a Chrome the user launched: Playwright's Chrome runs with `--disable-back-forward-cache`, reports no
  reasons, and the arm reads `NOT CHECKED not-cached-no-reasons-reported`.

### Chromium [560233271](https://issues.chromium.org/issues/560233271) — worklet playback stays at half rate, distorted, after an AudioContext suspend / resume that follows a worklet-thread stall

- **Tracker:** [issues.chromium.org/issues/560233271](https://issues.chromium.org/issues/560233271),
  "AudioWorklet playback becomes persistently distorted after AudioContext suspend/resume". Filed
  2026-09-11, **open**, P1, assigned, treated upstream as the root-cause tracker for the suspend / resume
  race in the bypass-output-buffering path ([issue 528653884](https://issues.chromium.org/issues/528653884) was closed by demoting a CHECK, which turned a
  renderer crash into partial output buffers). Bisected to Chrome 152.0.7949.0; macOS only so far; the
  reporter is BandLab, whose fix was to never suspend. The reporter's reduction
  ([github.com/pioug/chromium-audiocontext](https://github.com/pioug/chromium-audiocontext), `BUG_REPORT.md`;
  repro page [pioug.github.io/chromium-audiocontext](https://pioug.github.io/chromium-audiocontext/)) names
  the preconditions: 44.1 kHz requested explicitly, one restart on Play, an 80 ms synchronous worklet
  task before each cycle, a module file, a continuous stateless sine.
- **Symptom here:** a `suspend()` / `resume()` that follows an 80 ms synchronous task on the worklet
  thread halves the render rate, and it stays halved. The processor's `process()` calls fall from 344.5
  per second (44 100 / 128) to 172.3, and the context clock runs at 0.50 of the wall clock, for every
  window to the end of the run: one 128-frame quantum per 256-frame output callback, as the reporter's
  trace says. It is audible: on the microphone the tone's purity fell from 11.3 dB to −40…−63 dB, and
  the recording's strongest pitch class moved from A (1.00) to G (0.996, A 0.66), centroid 725 → 2 560 Hz,
  flatness 0.040 → 0.142. By ear on the tracker's repro page, in the user's Chrome, twice: distorted
  after five clicks about a second apart on the first attempt, on the first click on the second.
  Controls: without the stall, 20 cycles stay `CLEAN`, so the stall is the trigger; a Blob-URL module
  reproduces here too, unlike for the reporter; a 500 ms gap between `suspend()` and `resume()` only
  delays the failure, to cycle 10. Without the stall, two 40-cycle runs and one paced run broke on
  the microphone alone with the clock true; those are candidates, not reproductions: the room was
  unattended, and one of them was shown to be a 0.4 s room sound.
- **Where it bites here:** neither the demos nor the SDK call `suspend()`; `initializeOpenDAW` only
  resumes after a user gesture. The browser's own suspensions (iOS backgrounding, a context created
  suspended under autoplay policy and resumed once) are single cycles. The engine worklet's per-quantum
  load makes a worklet-thread stall before any future suspend likely, so a page that suspends and
  resumes after a long WASM compile, a large message or a heavy `process()` can lose half its render
  rate until a reload. The probe's earlier graph-only `CLEAN` rows (no stall, and an in-graph analyser
  on a phase-accumulating tone, which cannot see the output-path fault) are a limit of that probe, not
  evidence against the issue.
- **Workaround:** keep it that way: never add a suspend / resume cycle to a demo. A reload or a new
  context recovers; another `suspend()` / `resume()` does not.
  `--disable-features=WebAudioBypassOutputBuffering` for a local check.
- **Evidence:** `debug/2026-10-22-chromium-watched-issues/note.md`, "suspend-resume"; probe
  `chromium-watched-issues-debug-demo.html?issue=suspend-resume&tracker=1` (`&witness=mic` adds the
  microphone and a WAV; `&manual=1` takes one click per cycle, as on the tracker's page); envelopes
  `chromium-suspend-resume-mvk64uts-dikg.json` (graph), `…-mvk65nh4-kjz3.json` (microphone, with its
  WAV), `…-mvk5tg8m-hx60.json` and `…-mvk5vayw-hnhh.json` (earlier tracker-precondition runs, re-judged
  `HALF RATE`); controls `…-mvk67nwz-e5jp.json` (no stall, `CLEAN`), `…-mvk66w4s-yjmr.json` (Blob
  module), `…-mvk69i2k-w85k.json` (500 ms gap), `…-mvk66fux-d534.json` (5 cycles, `NOT CHECKED`);
  microphone-only candidates `…-mvk5pda3-2kmc.json`, `…-mvk5rajg-qii2.json`, `…-mvk68gjz-2bwp.json`.
- **Last checked:** Chrome 156.0.8078.81, macOS 15.6.1, 2026-11-06 (SDK 0.0.182 sweep): `HALF RATE` on the first run
  (`chromium-suspend-resume-mw57thxh-0ews.json`: clock ratio about 0.50 from cycle 4, 0.4985 at the lowest). 2026-11-04 (SDK 0.0.181 sweep): `HALF RATE` on the first run
  (`chromium-suspend-resume-mw2dffkz-v49t.json`: clock ratio 0.537 from cycle 2, 0.5365 at the lowest, 20 of 20
  cycles distorted); the tracker assigned, unchanged since 2026-09-15. Chrome 156.0.8078.74, 2026-10-30 (SDK
  0.0.180 sweep): `HALF RATE` on the first run (`chromium-suspend-resume-mvvenrus-8onb.json`: clock ratio 0.487
  from cycle 4, 172.3 calls per second after against 345 before, baseline purity 66.5 dB). Chrome 156.0.8078.49, 2026-10-29 (SDK 0.0.179
  sweep): `HALF RATE` on two of three `?issue=suspend-resume&tracker=1` runs (`…-mvtripnh-mnvz.json`, `…-mvtrje1q-c5dz.json`:
  172.3 calls per second after, clock ratio down to 0.48, the second from cycle 7), and `CLEAN` on the
  first (`…-mvtrhtvp-5auq.json`: 20 cycles at 344.4 calls per second, purity 66.5 dB throughout). The
  race does not fire on every run, so one `CLEAN` row on a new Chrome is not a fix: run the row three
  times and call it fixed only on three clean runs. Before: Chrome 155.0.8059.85, 2026-10-22, `HALF RATE`,
  and by ear on the tracker's repro page.

### Chromium [388871416](https://issues.chromium.org/issues/388871416) — `outputLatency` reports a fixed 161 ms for a Bluetooth headset whose real extra output latency is 200 to 280 ms

- **Tracker:** [issues.chromium.org/issues/388871416](https://issues.chromium.org/issues/388871416).
  Filed 2025-01 against Chrome Dev 133 on macOS with AirPods (`outputLatency` 33 ms on the speaker,
  17 ms on the headset); Chromium triage on M142 through M144 (2025-11) reads 200+ ms on the headset with
  or without the output-buffering flag. Open, needs feedback.
- **Symptom here:** a Defunc TRUE AUDIO Bluetooth headset reports `outputLatency` 161 ms, fixed, against
  28 ms for the built-in speaker (base 5.8 ms both): 133 ms more. An acoustic round trip through the
  built-in mic, with the mic on its own device-free clock (a capture context on a `none` sink), measures
  68.86 ms for the speaker and 349.47, 272.30 and 270.86 ms for three headset streams: the headset adds
  202 to 281 ms. Chrome understates the headset's extra output latency by about 70 ms on a typical stream
  (70.4 and 69.0 ms) and by about 148 ms on the first stream after connecting (147.6 ms). The real figure
  varies per stream and drifts within one (about ±1 ms per click); the reported figure stays at 161 ms.
  `outputLatency` also follows the system default device, not the context's sink (161 ms on the speakers'
  sink while the headset was the default), and reads 0 ms the instant after `resume()` on every output.
- **Where it bites here:** take placement nets `outputLatency`, so a take recorded with this headset as
  the output is placed about 70 to 150 ms early, and a context on a sink other than the default is netted
  with the default device's figure.
- **Workaround:** the loopback calibration branch or a per-capture input-latency setting, as for any
  device whose reported latency is wrong; read `audioContext.outputLatency` a second after `resume()`,
  never at the instant after. The per-stream variation means a figure measured once on a headset is
  not valid for the next stream.
- **Evidence:** `debug/2026-10-22-chromium-watched-issues/note.md`, "output-latency"; probe
  `chromium-watched-issues-debug-demo.html?issue=output-latency&roundtrip=1&isolate=1` (`&sink=<label text>&gain=1`);
  isolated envelopes `chromium-output-latency-mvk7n65m-w5yf.json` (speaker, 68.86 ms),
  `…-mvk7p08l-k8r6.json` (349.47 ms), `…-mvk7pwdv-1qu8.json` (272.30 ms), `…-mvk7qhlz-ty15.json`
  (270.86 ms); readout pair `…-mvk3xjzv-1180.json` (28 ms) / `…-mvk6xq4h-115y.json` (161 ms);
  single-context runs kept as data, not used for the figure (`…-mvk7f761-cq4x.json` 103 ms,
  `…-mvk7dex7-o1zq.json` 307 ms, `…-mvk7bppn-2mc0.json` 306 ms: their capture path sat in the output
  device's clock domain).
- **Last checked:** Chrome 155.0.8059.85, macOS 15.6.1, 2026-10-22.

### Chromium [40103985](https://issues.chromium.org/issues/40103985) — a render-thread stall leaves zeros in `getUserMedia` input (the sink's FIFO underruns)

- **Tracker:** [issues.chromium.org/issues/40103985](https://issues.chromium.org/issues/40103985),
  "Webaudio inserts zero filled parts into buffers supplied by getUserMedia". Filed 2019, **open**, P3,
  "Available". A Microsoft engineer traced it to `WebAudioMediaStreamAudioSink::ProvideInput` writing
  zeros on a FIFO underrun (2024-12) and prototyped a fix; nothing landed. The reports: 480-sample
  (10 ms at 48 kHz) zero-filled inserts and, with input and output on different clocks (USB in, USB
  out), 128-frame duplications about once a second, worse on slow machines and under a large graph.
- **Symptom here:** an 80 ms synchronous task on the worklet thread, once a second, leaves a zero run in
  the built-in microphone's input after every stall. The run is 512 to 1 792 frames long (about 32 ms)
  and starts 48 to 72 ms into the catch-up after the stall frame. This was 116 of 137 runs at 48 000 and
  60 of 60 at 44 100. At 48 000, 21 single-quantum runs also came between stalls, where an unstalled
  microphone minute holds none. There were no duplicates, since the microphone and speakers share a clock.
  The same-context loopback stays clean under the same stalls, because its producer renders on the
  stalled thread. A USB microphone, on its own clock apart from the built-in output, reads the same
  under stalls (114 of 138, 62 of 62) and also has no duplicates. Without a stall there is no gap after the first 0.1 s of any minute. A stream-start zero run
  does appear in two cells, every run: 441 frames, 441 frames after the tone arrives, on the loopback at
  44 100, and 128 frames on the microphone at 48 000, all within the first 55 ms. The tracker's JSFiddle
  lever, a larger `latencyHint`, gave the USB microphone one 384- or 256-frame run about 0.55 s in at
  0.1 and 0.2 s (`baseLatency` capped at 92.9 ms). The 0.1 s row also had a 384-frame run in the start
  window. The fiddle's 480-multiple holes
  (Windows, Chrome 77) were not seen here: every hole is whole render quanta. A later comment's lever,
  more than 30 s of complete silence on the output, reproduces too. With nothing but zeros reaching the
  destination, a 90 s built-in microphone capture has one zero run just after the 30 s mark of context
  time: 128 frames 21 to 32 ms after it in three rows, and 256 frames 373 ms after it at `latencyHint`
  0.1. With the commenter's dither, `(n & 1) / 10000` written to the output, there was none in four rows.
  A fifine USB microphone has the same hole, 13 and 21 ms after the mark, in 2 of 2 silent rows. With
  the dither it still had one 128-frame run, 1.93 s after the mark, in 1 of 2 rows. That device is very
  quiet (RMS 0.0005 to 0.0018), and a gate in the microphone would read the same.
  A later comment on the tracker says Chrome moves a silent output to a fake software device after
  30 s. The context's `baseLatency`, `outputLatency` and `sinkId`, read each second, did not change at
  around the 30 s mark, and in those microphone rows the clock never dipped under 0.92 in any second. Shipped Chrome fills an underrun with
  zeros. "Duplicated blocks" describe a tracker engineer's unshipped prototype that repeats the prior
  frame, so zero duplicates is the expected reading here. Tracker comment 50's two-context graph (one
  context generating, another recording the first's `MediaStreamAudioDestinationNode` stream; neither
  outputs to the speakers), mirrored by `&source=crosscontext`, gives two readings:
  - **At 44 100 on both contexts:** one block of exactly 441 zeros at the stream's start, 3 of 3.
  - **At 48 000 on both:** one hole of exactly 480 frames (10 ms) about 32 s in, 3 of 3 with both outputs
    silent and once more with only the generator dithered. The recording
    context's output dither removes it; the generator's alone does not.
- **The delay moves too:** a dropped block shortens the node's path by one block, a block of silence lengthens it
  (`debug/2026-12-22-mic-path-step/note.md`). One missing block reads as 59 or 60 exact zeros on a 44.1 kHz context with a 48 kHz
  microphone, so look for runs well under 128. Silent, microphone-free and exact: `stream-source-fifo-debug-demo.html` (Chrome 159: a lasting
  480-frame step at 0.505 s with no stall at all, on one node and not on a second node on the same stream). Posted from here as [comment #57](https://issues.chromium.org/issues/40103985#comment57).
- **Where it bites here:** any recording through a `MediaStreamAudioSourceNode`. An 80 ms render-thread
  stall cost about 32 ms of input. The sink's buffer of about 48 ms is inferred from where the zeros
  start, not measured, since only 80 ms stalls were run. A long WASM compile, a large message handled on
  the worklet thread, or a heavy `process()` during a take could do it. The recording-alignment harness
  cannot see it, because its loopback producer stalls with the consumer. The stream-start run meets a
  take only when arming and recording start together (`CaptureAudio` opens its stream on arm). The
  loopback's 441-frame stream-start run is the same node path and size as the 441-frame delay step
  (`debug/2026-09-02-recording-start-alignment/note.md`), but not the same timing. The step comes
  0.4–1.0 s into a capture beside the engine, so the link is not settled. A real-device take with a hole
  is a candidate for this issue. Reproduce and attribute it before concluding, since an SDK ring-buffer
  regression would look the same.
- **Workaround:** keep the worklet thread free of long tasks during a take; keep the audio graph small.
  Never let the output go completely silent for more than 30 s during a take: a dither of
  `(n & 1) / 10000` on an output removed the post-30 s hole in every built-in microphone row here and
  in 1 of 2 rows on a fifine USB microphone. An engine that renders
  exact zeros while recording (nothing playing, metronome off, monitoring off) would be moved to the
  fake device after 30 s. Whether the engine's output is exactly zero then is not measured. A dither in
  the engine output while recording is an upstream suggestion candidate, not drafted.
  A `MediaRecorder` capture of the same stream was clean in the reports (not what the SDK does).
  Check a stall-prone change on a real input, not the loopback.
- **Evidence:** `debug/2026-10-22-chromium-watched-issues/note.md`, "capture-gaps" and its "Render-thread
  stalls"; probe `chromium-watched-issues-debug-demo.html?issue=capture-gaps&source=mic&stallMs=80&stallEvery=1000`
  (`&rate=44100`; `&source=loopback` for the clean comparison); stall envelopes
  `chromium-capture-gaps-mvk8sh5j-wdul.json` (mic 48 000), `…-mvk8tv7j-emkw.json` (mic 44 100),
  `…-mvk8ibbw-6u1w.json` and `…-mvk8juge-cjxt.json` (loopback), control `…-mvk8qfyt-uyws.json`;
  USB microphone (`&input=USB`) `…-mvk95l34-fnpf.json` and `…-mvk96z7f-ftoi.json` (stalls),
  `…-mvk9469i-pqmu.json` (no stall), `…-mvk8zu9c-3vg1.json`, `…-mvk918b0-8vcw.json`, `…-mvk92m9e-0dhp.json`
  (`&latencyHint` 0.04 / 0.1 / 0.2), loopback `…-mvk98cij-giwz.json` (`&latencyHint=0.2`);
  unstalled envelopes `…-mvk38gho-fzko.json`, `…-mvk35pnx-czdb.json`, `…-mvk39txh-gxhd.json`,
  `…-mvk37334-0nth.json`; silent output against dither over 90 s (`&seconds=90&speakerTone=0`, `&dither=1`)
  `…-mvk9nuuo-s3x1.json`, `…-mvk9wabz-l4w8.json`, `…-mvk9s0lh-u9sp.json` (silent),
  `…-mvka3ha2-0d3j.json` (silent, with the latency and sink witness), `…-mvk9pzn2-83bx.json`,
  `…-mvk9ybig-f9be.json`, `…-mvk9u1pc-xmca.json`, `…-mvka5n99-y698.json` (dither); fifine USB microphone (`&input=fifine`) `…-mvkazeel-sexy.json`,
  `…-mvkb5nr6-uwfr.json` (silent), `…-mvkb1ev7-mdld.json`, `…-mvkb3lxu-snp9.json` (dither); cross-context (`&source=crosscontext&seconds=90`)
  `…-mvkacrmf-k8rx.json`, `…-mvkaes9g-srld.json`, `…-mvkagspp-oi2e.json` (44 100 exact mirror),
  `…-mvkaj06l-m0om.json`, `…-mvkalf9k-bm9r.json`, `…-mvkb9tol-97v7.json` (48 000, both outputs silent),
  `…-mvkannu4-bvse.json` (48 000, generator dithered only),
  `…-mvkapr64-7nb1.json`, `…-mvkart84-a3fm.json` (recorder dither), `…-mvkattvu-a4v5.json`,
  `…-mvkbbup9-z9ax.json` (mixed rates; `…-mvka9y3q-ofr0.json`, an earlier build, kept as data); loopback
  `…-mvk9lpjr-ddsz.json`.
- **Last checked:** Chrome 155.0.8059.85, macOS 15.6.1, 2026-10-22: `GAPS`, with the zero runs at stall
  times, on the built-in and a USB microphone at both rates; one zero run just after 30 s of silent
  output, none with dither, on the built-in microphone. The loopback rows again on Chrome 156.0.8078.49,
  2026-10-29 (SDK 0.0.179 sweep): `CLEAN` at 48 000, `START GAPS` at 44 100 with the one 441-frame run
  441 frames after the tone (`chromium-capture-gaps-mvtrn8ia-fvqb.json`); again on Chrome 156.0.8078.74,
  2026-10-30 (SDK 0.0.180 sweep): `CLEAN` at 48 000, `START GAPS` with one 441-frame start run at 44 100, and
  the same two readings with the Mac's output device at 48 kHz — the start run follows the context's rate, not
  the device's. Again on Chrome 156.0.8078.81, 2026-11-06 (SDK 0.0.182 sweep): `CLEAN` at 48 000 (`chromium-capture-gaps-mw57vgjm-kait.json`), `START GAPS` at 44 100 (one start run; `chromium-capture-gaps-mw57wtqk-gt1o.json`). 2026-11-04 (SDK 0.0.181 sweep): `CLEAN` at 48 000
  (`chromium-capture-gaps-mw2dhjz4-usyp.json`, 0 zero runs in 60 s), `START GAPS` at 44 100 with the one
  441-frame start run 1394 frames in (`chromium-capture-gaps-mw2dj7um-tw2n.json`); the tracker unchanged since
  2025-05. The microphone rows on Chrome 156, the user's Chrome, 2026-11-04 (SDK 0.0.181 sweep, the built-in
  microphone, a quiet room): plain `START GAPS` (one 128-frame start run) at 48 000 and `CLEAN` at 44 100; under
  the 80 ms stalls `GAPS` with 116 of 139 zero runs at stall times at 48 000 (`…-mw2fykqa-rzyq.json` the plain
  row) and 37 of 37 at 44 100, the loopback under the same stalls `CLEAN`; `latencyHint` 0.04 one 128-frame run
  0.24 s in, 0.1 `CLEAN`, 0.2 `START GAPS` (one 128-frame start run), the loopback at 0.2 `CLEAN`; silent output
  over 90 s `GAPS` with the one 128-frame run at 29.95 s (`runsNear30s` 1) and `START GAPS` with none near 30 s
  under dither; cross-context `CLEAN` at 44 100 (no start run this time, where 2026-10-22 read one of 441 frames)
  and `GAPS` with one 480-frame run at 32.07 s at 48 000 — every row but the cross-context 44.1 start run the
  register's reading. Not run on 0.0.181: the dithered cross-context row, the suspend-resume microphone witness,
  the USB microphone rows.

### Chromium [40726491](https://issues.chromium.org/issues/40726491) — `getOutputTimestamp()`'s context ↔ performance relation wanders: a sawtooth of one device buffer on a context at the other rate than the device's, single early steps at the device's rate

- **Tracker:** [issues.chromium.org/issues/40726491](https://issues.chromium.org/issues/40726491) "WebAudio
  currentTime and synchronisation issue", **open** (Available), P3, hotlist WebAudio-timeline, filed 2020-10, last
  touched 2026-05 by an AI-assisted triage (all read 2026-10-23). [40693959](https://issues.chromium.org/issues/40693959)
  "getOutputTimestamp doesn't accurately represent the output audio stream position" (2020-05, reproduced by Chromium
  QA on Windows, Mac and Linux from M65) is merged into it and names the mechanism: the position behind
  `getOutputTimestamp` is updated per render quantum (`HandlePreRenderTasks`) rather than from the device's own
  output position, so the performance-time side wanders; the reporter's log wanders by 170 ms at a large
  `latencyHint`, and Firefox reads steady. [41399279](https://issues.chromium.org/issues/41399279) "Clock drift
  between AudioContext currentTime and getOutputTimestamp when under load" (duplicate) is the same family. No
  separate report of the resampled case (searched 2026-10-23 through the user's Chrome: `getOutputTimestamp` across
  all statuses, 15 issues, the two open ones unrelated; `WebAudio sampleRate device timestamp drift`;
  `AudioContext sampleRate mismatch device currentTime jitter`).
- **Symptom here:** `getOutputTimestamp()` sampled on a worker tick every 10 ms, 20 s per phase, the relation
  `contextTime − performanceTime` read in frames from the first sample, `outputLatency` beside it. The SDK-free probe,
  Chrome 155, this Mac's output device at 44.1 kHz.
  - A **48 kHz context (Chrome resamples to the device)**: a sawtooth. The relation ramps up at about 62 frames per
    second (0.13 %) and snaps back by **278 frames every 4.49 s** (one snap of 248 first in one run), 14 of 14 and
    34 of 35 snaps the same size, in the idle, main-thread-block and graph-change phases alike and unchanged with the
    window hidden for 32 s (a tab playing audio is not throttled). 278 frames at 48 kHz are 255 frames at 44.1 kHz,
    one 256-frame device buffer, and 4.49 s × 62 ≈ 278: the snap is the accumulated ramp. `outputLatency` 28.00 ms
    throughout.
  - A **44.1 kHz context (the device's rate)**: one early step in each 80 s run (−229 frames at 12.0 s page time in
    one, −997 frames at 9.3 s in the other, both in the idle phase with nothing happening on the page), then a slope of
    about +0.25 frames per second (5.7 ppm, a crystal difference, the expected part). No step from an 80 ms main-thread
    block every 500 ms, none from a silent gain node connected to and disconnected from the destination every 50 ms,
    none from a worklet burning 60 % of every render quantum. `outputLatency` 28.00 ms throughout.
  - **The device switched to 48 kHz (Audio MIDI Setup) swaps the two cases**, which pins the resampling reading: the
    48 kHz context then reads like the native one (one early step, −284 frames at 5.7 s, then the slope; `outputLatency`
    27.00 ms), and the 44.1 kHz context gets the sawtooth: **234 frames every 1.58 s**, 39 snaps in 60 s, ramp 149
    frames per second (0.34 %), in every phase. 234 frames at 44.1 kHz are 255 at 48 kHz, again one 256-frame device
    buffer. The sawtooth's amplitude is one device buffer either way; its period and slope depend on the direction.
  - **Not reproduced SDK-free:** the MIDI output timing audit (44.1 kHz, the SDK's engine running) saw the relation
    move by ±3 ms within most 10 s repeats with `outputLatency` constant at 23.00 ms. The probe at the same rate shows
    the mechanism exists without the SDK (the early steps) but not that frequency, with or without a busy render
    thread; what the engine's workload adds, if anything, is not measured. The attribution of the audit's wander to
    Chrome rests on 40693959's mechanism, not on a reproduction.
- **Where it bites here:** every MIDI harness bridges the AudioContext clock to Web MIDI's performance clock through
  this pair. Read once per repeat (the input alignment and combined harnesses), the bridge carries this wander into
  the figure at the 3 ms scale, which is the size of their jitter bands; the output timing audit reads the pair every
  frame and judges the engine against the live relation for that reason (`debug/2026-10-23-midi-output-timing/note.md`).
  The SDK stamps outgoing MIDI through this pair too: `MIDIReceiver.outputClock` maps the engine's context time to
  `performance.now()` time with `getOutputTimestamp()` plus the compensation latency, and falls back to
  `performance.now()` plus `outputLatency` only when the pair is unusable (no `performanceTime`, or 0) (read from the
  code, `packages/studio/core/src/midi/MIDIReceiver.ts`; measured by the MIDI output timing audit, runs A–C on
  0.0.192 (2026-11-30), `debug/2026-10-23-midi-output-timing/note.md`: janked cells on-time, which a `performance.now()` base
  is not), so a hardware note follows whatever the relation does. A context at a rate other than the device's
  is the bad case, whichever rate the device is set to: every standing sweep's "other rate" rows are the resampled
  ones, so the device rate belongs beside every figure (root CLAUDE.md, Build & Verification).
- **Workaround:** in the harnesses, a live pair (per-frame reads) instead of one per repeat, and a context at the
  device's rate where the measurement allows it. No demo reads the pair (every user is under `src/lib/audit/`).
- **Evidence:** `debug/2026-10-22-chromium-watched-issues/note.md`, "clock-drift"; probe
  `chromium-watched-issues-debug-demo.html?issue=clock-drift&rate=48000|44100&hidden=0|1&load=<percent>`, envelopes
  `chromium-clock-drift-mvliwl6b-50bw.json` (48 kHz, 14 steps) and `-mvlj1841-ip0c.json` (48 kHz with the hidden phase,
  35 steps), `-mvlittyz-4k1r.json` (44.1 kHz, one step) and `-mvljhb28-i7ci.json` (44.1 kHz with the load phase, one
  step); with the device at 48 kHz, `-mvljq6cr-vqrf.json` (48 kHz context, one step) and `-mvljs00m-nk1m.json`
  (44.1 kHz context, 39 steps). The first three were taken on earlier builds of the probe (no device-rate, ramp or
  `await` figures); the figures above are unaffected.
- **Upstream:** the signature above is on the tracker as [comment #16](https://issues.chromium.org/issues/40726491#comment16) (2026-10-23; the body as posted:
  `debug/2026-10-23-midi-output-timing/drafts/posted-chromium-40726491-clock-drift-comment.md`).
- **Last checked:** Chrome 156, macOS 15.6.1, 2026-11-04 (SDK 0.0.181 sweep): the MIDI output timing audit's
  per-frame witness read excursions of 13–24 ms within an 8 s repeat in four of five runs in the **Playwright-launched Chrome**
  (the fifth, the janked run, −6.5 ms; tab hidden and uncovered alike, the engine's live medians on the delay throughout) and ±3 ms with
  one −6.6 ms excursion in the **user's Chrome** on the same day; the SDK-free probe (`?issue=clock-drift&rate=44100&hidden=0`,
  `chromium-clock-drift-mw2f191d-ocup.json`) read no step in its jank and graph phases (ramp −0.09 frames/s) after an
  output stream that opened 6.5 s in (`outputLatency` 0 → 28 ms, three steps at that moment). Two Chrome instances
  wander differently; read the MIDI harnesses in the user's Chrome. Chrome 155.0.8059.85, the user's Chrome, 2026-10-23 before that.

### Chromium [589817009](https://issues.chromium.org/issues/589817009) / [40774165](https://issues.chromium.org/issues/40774165) — a `MediaStreamAudioSourceNode` delivers two channels for a one-channel track

- **Tracker:** [issues.chromium.org/issues/589817009](https://issues.chromium.org/issues/589817009)
  "MediaStreamAudioSourceNode outputs 2 channels for a 1-channel track (40774165 still reproduces)" (**filed
  from this repo 2026-11-23, Unconfirmed, P2**), and the earlier report
  [40774165](https://issues.chromium.org/issues/40774165) "Web Audio:
  incorrect channelCount inferred from Stream to Worklet" (filed 2021-06 with a mono microphone, confirmed by
  triage back to M-84, **marked fixed 2025-04-14 without a linked change**, on a tester's "isn't repro anymore"
  with a request to reactivate it if it reproduces). The specification: "The number of channels of the output
  corresponds to the number of channels of the MediaStreamTrack."
- **Symptom here:** measured without the SDK on Chrome 158 (macOS, 2026-11-23): the stream of a
  `MediaStreamAudioDestinationNode` with one channel reaches a worklet as two identical channels on 300 of 300
  quanta while its track reports `channelCount` 1, and so does the built-in mono microphone in the user's
  Chrome (the tracker's own condition; asked for two channels, its track still reports one). Firefox 159 and
  Safari 18.6 deliver one channel for the synthetic stream (Safari hands a new source node's first quantum
  over at two channels, silent, measured 2026-11-24: not filed, nothing sounding passes at that width).
- **Where it bites here:** anything channel-count dependent after a stream source. A `StereoPannerNode` gets
  its stereo algorithm in Chrome (a mono input reads centre ×1, hard ×2) and its mono one in Firefox and
  Safari (centre ×0.71, hard ×1): the SDK's direct monitoring is exactly that chain
  (`debug/2026-11-23-monitor-pan-doubles-at-hard-pan/note.md`). A page that reads "how many channels reach a
  node" as "how many channels the input has" is wrong in Chrome.
- **Workaround:** fix the channel count yourself after the source (a gain node with `channelCount` and
  `channelCountMode = "explicit"`), and take the input's channel count from the track's settings, not from the
  node.
- **Evidence:** `stream-source-channels-debug-demo.html` (SDK-free; `?input=mic` for a microphone),
  `debug/2026-11-23-stream-source-channel-count/note.md`.
- **Last checked:** 2026-11-23, Chrome 158.0.8127.89, Firefox 159.0.1, Safari 18.6.

### Chromium [598654578](https://issues.chromium.org/issues/598654578) — `createSyncAccessHandle()`'s promise does not settle when its handle is collected in flight

- **Tracker:** filed from here 2026-12-18, no answer yet. Nearest: [40196160](https://issues.chromium.org/issues/40196160) (the same class of
  defect, fixed 2021) and [587986255](https://issues.chromium.org/issues/587986255) (a path refused after its worker is gone, not the same).
- **Symptom:** a garbage collection while `createSyncAccessHandle()` is pending, with nothing else referencing the `FileSystemFileHandle`,
  leaves the promise pending for good, neither resolved nor rejected. Stock Chrome, 800 opens per arm: 723 (Chrome 159) and 796 (158) lost
  with the reference dropped, each with its handle collected while the open was pending; 0 with it kept. `getFile()` and
  `createWritable()` are not affected. The file is not locked afterwards.
- **Ordinary code is exposed:** `const handle = await dir.getFileHandle(name); return await handle.createSyncAccessHandle()` loses opens
  once Maglev has compiled it (from about the 500th call with a collection in every open), because the local is not read again.
- **Likely cause (read, no build run):** Chromium's `file_system_file_handle.cc` binds the handle weakly across its storage-access check,
  since 126 (`36bab0937a77`); every other method of the handle keeps itself alive.
- **Where it bites here:** nowhere in the SDK now. The worker of SDK 0.0.182 sticks under forced collections with the line the export
  audit's stall printed in November (`[OPFS] write '…' runs for 5.0s at 'create sync access handle'`) and then holds that path's lock for
  its life. Since 0.0.190 the worker's retry loop keeps the handle referenced: 0 of 11 000 opens lost under the same forcing on 0.1.9.
  Own worker code is exposed: this repo's flush probe (`src/lib/audit/chromiumOpfsWorker.ts`, `flush`) keeps no reference to its handle
  (read, not seen to stall).
- **Workaround:** keep the `FileSystemFileHandle` in a variable that is read after the promise settles, or in a field or a collection. A local
  that is not read again is not enough.
- **Evidence:** `debug/2026-12-18-sync-access-handle-gc/note.md` (probes beside it; `repro-snippet.js` is the short one);
  first met in `debug/2026-11-06-export-regression/note.md`, "The OPFS hang".
- **Last checked:** 2026-12-18, Chrome 159.0.8154.112 (Playwright's) and 158.0.8127.89 (the user's), macOS 15.6.1.

## Watched — read from the tracker, not reproduced here

### Chromium [40909520](https://issues.chromium.org/issues/40909520) / [541725401](https://issues.chromium.org/issues/541725401) / [40068799](https://issues.chromium.org/issues/40068799) — OPFS: slow `flush()` on Mac, and a quota overrun that returns a sentinel

- **Trackers:** [40909520](https://issues.chromium.org/issues/40909520)
  "FileSystemSyncAccessHandle.flush() is very slow on Mac compared with other browsers" (open, P2,
  2024); [541725401](https://issues.chromium.org/issues/541725401) "FileSystemSyncAccessHandle.write()
  returns error sentinel instead of throwing QuotaExceededError" and [40068799](https://issues.chromium.org/issues/40068799)
  (the same in incognito, `0xfffffff8`) (open, P2).
- **Where they would bite here:** the SDK's OPFS worker writes every fetched sample and every finished
  recording through sync access handles; a flush held for more than five seconds is reported by the worker as a hold at step `write`
  (`[OPFS] … runs for <n>s at 'write'`; truncate, write and flush share the step), a slower-than-usual
  flush under that stays silent, and a quota overrun on a long recording would come back as a short write count,
  not an exception. Neither observed here.
- **Evidence:** `debug/2026-10-22-chromium-watched-issues/note.md`, "opfs-flush"; envelopes
  `chromium-opfs-flush-mvk3i5ql-rcug.json`, `chromium-opfs-flush-mvk3ibtu-y9rp.json`.
- **Last checked:** the flush: not slow on Chrome 155.0.8059.85 / macOS 15.6.1, 2026-10-22, probe
  `?issue=opfs-flush`, `MEASURED`: median 0.53–0.57 ms per 1 MiB flush, 1.44–1.46 ms per 16 MiB, in two
  runs (one 25.65 ms outlier among 40 16 MiB flushes); Chrome 156.0.8078.49, 2026-10-29 (SDK 0.0.179
  sweep): median 0.63 ms per 1 MiB (max 1.16), 1.53 ms per 16 MiB (max 1.60), one run; Chrome
  156.0.8078.74, 2026-10-30 (SDK 0.0.180 sweep): median 0.80 ms per 1 MiB (max 1.55), 1.66 ms per 16 MiB
  (max 1.88), one run (`chromium-opfs-flush-mvver78d-6u51.json`), the in-session `opfs-usage` `COUNTED`
  (`chromium-opfs-flush-mvtrnk3s-cf8v.json`); Chrome 156.0.8078.81, 2026-11-06 (SDK 0.0.182 sweep): median 0.65 ms per 1 MiB (max 1.04), 1.53 ms per 16 MiB (max 22.54, one run of 20; `chromium-opfs-flush-mw57u1cl-w2wv.json`); 2026-11-04 (SDK 0.0.181 sweep): median
  0.70 ms per 1 MiB (max 1.03), 1.55 ms per 16 MiB (max 1.67), one run (`chromium-opfs-flush-mw2djies-rjgd.json`). The tracker's claim is a comparison with other
  browsers, which this repo does not make. The sentinel: no probe, out of scope; it needs the origin's
  quota exhausted or an incognito profile.

### Chromium [327611574](https://issues.chromium.org/issues/327611574) — the macOS Web MIDI backend was rewritten onto CoreMIDI's UMP API, and the legacy path is gone

- **Tracker:** [issues.chromium.org/issues/327611574](https://issues.chromium.org/issues/327611574), "Mac MIDI code
  should not use soft-deprecated APIs", **in progress**, P2, assigned to the Web MIDI owner. `MidiManagerMac` left the
  `MIDIPacketList` / `MIDISend` / `MIDIInputPortCreate` API (deprecated in macOS 14) for the UMP `MIDIEventList` API:
  the migration landed on main on 2026-07-21, the new path was switched on for Apple platforms behind the
  `kMidiMacUmp` feature from 152.0.7966.0, and the flag and the legacy code were removed on 2026-10-13. The owner
  wrote that the change turned out "much [more] complicated than we expect, and beyond a simple API migration", which
  is why it shipped behind a flag first. No regression is filed against the new path.
- **Where it bites here:** every MIDI figure in this repo is a figure of the new backend. The three MIDI sweeps
  (`debug/2026-10-20-midi-input-alignment/`, `debug/2026-10-20-midi-audio-combined/`,
  `debug/2026-10-21-midi-effect-placement/`) ran on 2026-10-20 and 21 in the user's Chrome (which read 155.0.8059.85
  two days later; the notes record no version) over the IAC Driver, which the rewritten manager enumerates, stamps and
  delivers; the legacy backend was never measured here. A MIDI band that moves after a Chrome
  update (`MIDI_KNOWN_DEFECTS` in `src/lib/audit/midiInputAlignment.ts`) is read against this entry before the SDK:
  the stamp a `MIDIMessageEvent` carries is what the new path assigns. Nothing attributable to it has been seen: the
  placement findings ([openDAW#491](https://github.com/andremichelle/openDAW/issues/491),
  [#492](https://github.com/andremichelle/openDAW/issues/492), [#493](https://github.com/andremichelle/openDAW/issues/493)) are explained by the SDK's own arithmetic (the latency term's sign
  and a frame-stale position base, `debug/2026-10-20-midi-input-alignment/note.md`); #491 and #492 closed with the
  SDK's capture rewrite (0.0.180), whose recorder maps the stamp through `getOutputTimestamp()` — the stamp is now the
  only input; the IAC sweep on 0.0.180 read every note within 0.01 ms of the heard beat (36 of 36 rows, Chrome
  156), so the stamp Chrome assigns over IAC is exact enough that nothing of it shows. No open Chromium issue concerns `MIDIMessageEvent.timeStamp`, MIDI input latency or jitter
  (searched 2026-10-23: `midi` with timestamp, latency, jitter, CoreMIDI and IAC), so the campaign's +32 ms has no
  vendor candidate.
- **Last checked:** 2026-10-23 (tracker read; no probe — the sweeps are the measurement).

### Chromium Web MIDI — read and not reaching here

The rest of the component's 74 open issues, read 2026-10-23, do not reach a macOS Chrome page: the Windows WinMM
backend's deadlocks and missed disconnects ([566965142](https://issues.chromium.org/issues/566965142) Chrome 154 with
a SysEx buffer queued — still on Chrome 156 per comment #3, 2026-10-22, where a page that only requested access with
`sysex: true` deadlocks when a device powers off; the SDK requests `sysex: false`, [558101305](https://issues.chromium.org/issues/558101305), [41436976](https://issues.chromium.org/issues/41436976),
[416712838](https://issues.chromium.org/issues/416712838), [505045927](https://issues.chromium.org/issues/505045927));
Android ([568322991](https://issues.chromium.org/issues/568322991) a USB piano silencing Web Audio) and Linux
enumeration ([533891244](https://issues.chromium.org/issues/533891244), [40794512](https://issues.chromium.org/issues/40794512));
the unimplemented `MIDIPort.open()` / `close()` and `MIDIOutput.clear()` backends ([40411676](https://issues.chromium.org/issues/40411676),
[40411677](https://issues.chromium.org/issues/40411677)) and `send()` backpressure ([40370059](https://issues.chromium.org/issues/40370059)) —
the SDK calls none of the three: it listens for `midimessage` events, and for a MIDI output it calls
`send(data, timestamp)` from `Project.sendMIDIFromEngine`, the timestamp mapped from the engine's context time
through `getOutputTimestamp()` (a scheduled send that, with no `clear()`, cannot be recalled —
`MidiDevices.panic()` sends immediate note-offs instead); the
`PermissionStatus` change event not firing for `midi` ([352700376](https://issues.chromium.org/issues/352700376),
Chrome 126 regression) — the SDK never queries it; `MIDIAccess` in a worker ([379805727](https://issues.chromium.org/issues/379805727));
the feature requests for virtual ports ([41487942](https://issues.chromium.org/issues/41487942)) and MIDI 2.0
([40671162](https://issues.chromium.org/issues/40671162)); and the `midi` Permissions Policy skipped by the browser-side
session provider ([530996650](https://issues.chromium.org/issues/530996650), modified 2026-11-03, a policy gap for embedded frames — the
demos request MIDI access from a top-level page). Lists re-read 2026-11-04 (`status:open WebMIDI` and `Blink>WebAudio`
by modified time): nothing new that reaches here.

# Firefox

## Measured here

### Firefox — graph calls queue on the render thread, which renders late under churn

- **Trackers:** the cost is known upstream as a family of quadratic graph operations: [1945316](https://bugzilla.mozilla.org/show_bug.cgi?id=1945316)
  "N sine waves spends infinite time in GraphRunner" (reopened, P3; the 2026-10-16 analysis: `AudioNode::Connect`
  scans every input of the destination, so one context with many nodes into one destination is quadratic),
  [2044891](https://bugzilla.mozilla.org/show_bug.cgi?id=2044891) "disconnecting the graph 24× slower than Chrome", [2044952](https://bugzilla.mozilla.org/show_bug.cgi?id=2044952) "suspending N nodes is quadratic",
  [2044896](https://bugzilla.mozilla.org/show_bug.cgi?id=2044896) "1 node and N automation events 1800× slower, quadratic in events" — all open, with work-in-progress
  patches moved under [1945316](https://bugzilla.mozilla.org/show_bug.cgi?id=1945316) (2026-10-04). The late rendering under churn measured here is not reported as such.
- **Symptom:** a stretch of about 21 000 connect / disconnect pairs in 8 ms left the context rendering
  2.98 s of audio in 5.01 s; creating about 12 000 gain nodes in a stretch rendered 0.48 s in 5 s, then
  nothing, and contexts made afterwards in the same browser did not resume until it was restarted. At
  1000 pairs or 50 nodes a stretch it keeps real time. No `currentFrame` repeated or skipped in any of it.
- **Where it bites here:** the worklet-clock probe's dose; any stress test that churns the graph.
- **Workaround:** the probe caps its dose (`MAX_CONNECTS_PER_STRETCH`) and runs bulk node creation only
  on request (`?conditions=create`); a Firefox that stops rendering under it needs a restart.
- **Evidence:** `debug/2026-10-01-worklet-clock-stale/note.md`, "Firefox, and the probe's dose".
- **Last checked:** 2026-10-22 (trackers read; the churn figures measured 2026-10-01).

## Watched — read from the tracker, not reproduced here

### Firefox [1629478](https://bugzilla.mozilla.org/show_bug.cgi?id=1629478) — `inputs[0]` is empty for the first process() calls until the source is actively processing (by spec)

- **Tracker:** [bugzilla 1629478](https://bugzilla.mozilla.org/show_bug.cgi?id=1629478), unconfirmed, P5, 2020; the answer on it is the spec: `inputs[n]` is an
  empty array while no actively-processing node feeds input n, and a media or stream source is not actively
  processing until it delivers. Up to about 70 empty calls were seen before a `MediaElementAudioSourceNode` delivered (about 10 after a suspend and resume; the bug names a `MediaStreamAudioSourceNode` as the same case).
- **Where it bites here:** the recording worklet: a stamp taken on the first `process()` call would predate the input.
- **Workaround:** in place in the SDK — `RecordingProcessor` records its first-quantum call only once `inputs[0]`
  carries the expected channel count, and stamps from there (read on the 0.0.177 tag; the empty calls themselves
  were not counted here). A worklet of ours that reads input must do the same.
- **Last checked:** 2026-10-22 (tracker read).

### Firefox [2070740](https://bugzilla.mozilla.org/show_bug.cgi?id=2070740) — suspend / resume / close promise settlement can get out of order

- **Tracker:** [bugzilla 2070740](https://bugzilla.mozilla.org/show_bug.cgi?id=2070740), new, S3, 2026-09: a main-thread short circuit added for "closed before
  resume completed" rejections can settle out of order with the graph thread's suspend and close; the spec does not say
  whether a pending resume promise resolves or rejects when a later suspend or close overrides it.
- **Where it bites here:** `initializeOpenDAW` awaits `resume()` before the first `play()`; nothing here suspends,
  but three demos close the context on unmount (the jam-arrangement, clip-looping and Nano demos, the last right after
  creation when unmounted mid-boot), so the race could show on an HMR remount or a navigation during a pending resume.
- **Last checked:** 2026-10-22 (tracker read).

### Firefox OPFS — [2076609](https://bugzilla.mozilla.org/show_bug.cgi?id=2076609), [2072928](https://bugzilla.mozilla.org/show_bug.cgi?id=2072928), [2072923](https://bugzilla.mozilla.org/show_bug.cgi?id=2072923), [2060133](https://bugzilla.mozilla.org/show_bug.cgi?id=2060133)

- **Trackers:** [2076609](https://bugzilla.mozilla.org/show_bug.cgi?id=2076609) every `createSyncAccessHandle()` in an origin fails with `UnknownError` after an
  unclean shutdown while a handle was open (Firefox 156, a syntactically invalid SQL statement in the usage tracking;
  only clearing site data recovers); [2072928](https://bugzilla.mozilla.org/show_bug.cgi?id=2072928) creating, opening, closing and deleting a file costs about
  21 fsyncs, about 75 ms per file on Linux against 0.6 ms in Chromium, and [2072923](https://bugzilla.mozilla.org/show_bug.cgi?id=2072923) `write()` costs
  30–37 µs per call regardless of size; [2060133](https://bugzilla.mozilla.org/show_bug.cgi?id=2060133) `write()` past the quota does not throw
  `QuotaExceededError` (the same shape as Chromium's sentinel return).
- **Where they would bite here:** the SDK's OPFS worker writes every fetched sample and every finished recording
  through sync access handles, three files per sample (audio, peaks, meta), and the page sweep deletes the folder on load: a Firefox profile
  that crashed mid-recording would refuse every sample write until its site data is cleared, and a sample library of
  many files loads and sweeps slowly. None measured here (the sweeps run in Chrome).
- **Last checked:** 2026-10-22 (titles and descriptions read).

### Firefox [2034508](https://bugzilla.mozilla.org/show_bug.cgi?id=2034508) — `renderQuantumSize` not implemented

- **Tracker:** [bugzilla 2034508](https://bugzilla.mozilla.org/show_bug.cgi?id=2034508), assigned, 2026-04; patches in review (a WPT for the HRTF
  panner at a non-default quantum, 2026-10-26). The engine assumes the 128-frame quantum everywhere;
  a context constructed with another `renderSizeHint` is not something this repo does, so the gap is harmless here.
- **Last checked:** 2026-10-29 (tracker read).

### Firefox [1798742](https://bugzilla.mozilla.org/show_bug.cgi?id=1798742) / [1802149](https://bugzilla.mozilla.org/show_bug.cgi?id=1802149) — a virtual MIDI device switched on or off is not seen until the browser restarts; no hot-plug

- **Trackers:** [1798742](https://bugzilla.mozilla.org/show_bug.cgi?id=1798742) (new, P3, 2022): switching a macOS
  virtual MIDI device online or offline in Audio MIDI Setup changes nothing in Firefox until a restart, where Chrome's
  enumeration follows the change live; it waits on [1802149](https://bugzilla.mozilla.org/show_bug.cgi?id=1802149)
  hot-plug support (new, 19 comments; Firefox's `midir` fork gained a `hotplug` branch in 2026-01 — Linux working, the
  macOS code "to clean up", Windows not started). [1758488](https://bugzilla.mozilla.org/show_bug.cgi?id=1758488) asks
  whether a device's status survives a reload on macOS (new, P3, no description). Web MIDI itself shipped in Firefox 108
  behind a site-permission add-on prompt ([1742635](https://bugzilla.mozilla.org/show_bug.cgi?id=1742635), new, P2): a
  refusal and a missing add-on both reject `requestMIDIAccess` alike. A site report waits on the same hot-plug gap
  ([2082870](https://bugzilla.mozilla.org/show_bug.cgi?id=2082870) "WebMIDI not working on Novation Components",
  unconfirmed, 2026-10: no `MIDIConnectionEvent`; read 2026-10-29).
- **Where it bites here:** the three MIDI sweeps' recipe "IAC Driver online (Audio MIDI Setup)" (root CLAUDE.md): in
  Firefox the driver must be online before the browser starts, and a device plugged in
  during a session is missing until a restart. A rejected request rejects `requestPermission()` with the SDK's "Could
  not request MIDI" warning, whichever of the two causes it; the MIDI recording and Nano demos catch it and show the
  refusal in their info area, where a Firefox visitor also reads about the fixed device list and the add-on prompt from
  load (`MidiSupportNotice`, user-agent gated). The sweeps run in Chrome; none of this is measured here. Not reaching
  here: `MIDIOutput.clear()` not cancelling scheduled sends ([1869483](https://bugzilla.mozilla.org/show_bug.cgi?id=1869483)),
  the unbounded send queue on a closed port ([2031623](https://bugzilla.mozilla.org/show_bug.cgi?id=2031623)),
  `MIDIAccess` not transferable to a worker ([1937056](https://bugzilla.mozilla.org/show_bug.cgi?id=1937056)), the
  error-name alignment ([2007071](https://bugzilla.mozilla.org/show_bug.cgi?id=2007071)).
- **Last checked:** 2026-10-23 (tracker read).

# WebKit

## Measured here

### Safari — `decodeAudioData` does not decode Ogg Opus, and iOS re-suspends the AudioContext

- **Trackers:** Opus: [327697](https://bugs.webkit.org/show_bug.cgi?id=327697) "decodeAudioData refuses Opus WebM in every mapping family but 0" (new, 2026-10,
  Safari 27; the Ogg Opus case this repo hit is older and unfiled). The iOS suspension family: [281566](https://bugs.webkit.org/show_bug.cgi?id=281566)
  "`AudioContext.resume()` never resolves if the browser is suspended to background" (2024, open; the workaround on it
  is a `suspend()` then `resume()` from a user gesture), with [202846](https://bugs.webkit.org/show_bug.cgi?id=202846) (stops on `visibilitychange`), [263627](https://bugs.webkit.org/show_bug.cgi?id=263627)
  (not consistently resumed on foreground), [274954](https://bugs.webkit.org/show_bug.cgi?id=274954), [276016](https://bugs.webkit.org/show_bug.cgi?id=276016), [240646](https://bugs.webkit.org/show_bug.cgi?id=240646) (WKWebView), [206695](https://bugs.webkit.org/show_bug.cgi?id=206695) (the
  `interrupted` state is not a valid `AudioContextState`) and [276687](https://bugs.webkit.org/show_bug.cgi?id=276687)
  (silent after closing another tab that had audio) — the bugs 281566 links as related; not linked from it but of the
  same shape: [232640](https://bugs.webkit.org/show_bug.cgi?id=232640) (stops when wired headphones are unplugged) and
  [291892](https://bugs.webkit.org/show_bug.cgi?id=291892) "silent after a PWA returns from background even after
  resume" (a reporter saw it fixed on iOS 26.2 beta 3, the bug stays open).
- **Symptom:** `canPlayType("audio/ogg; codecs=opus")` answers "maybe", the decode fails. On iOS the
  context can go back to `suspended` after backgrounding or locking, and is not `running` right after
  `resume()` resolves.
- **Where it bites here:** every demo that loads the bundled tracks; playback after a lock.
- **Workaround:** `getAudioExtension()` in `src/lib/audioUtils.ts` picks m4a (AAC) on Apple devices by
  user-agent, not by feature detection; before `play()` check `audioContext.state` and wait for the
  `statechange` event (`plugins/opendaw/skills/opendaw/references/setup.md`, "AudioContext").
- **Last checked:** 2026-10-22 (trackers read); never re-measured here, the Opus fallback is exercised on every Apple load.

### WebKit [259193](https://bugs.webkit.org/show_bug.cgi?id=259193) / [281978](https://bugs.webkit.org/show_bug.cgi?id=281978) — a mono microphone opened without echo cancellation arrives as two channels, the signal on the left only

- **Tracker:** [bugs.webkit.org 259193](https://bugs.webkit.org/show_bug.cgi?id=259193) "1-channel hardware devices from getUserMedia() appears to
  have silence in a second track" (new, P2 Major, 2023-07, Safari 15.4 and 16, a MacBook's internal microphone with
  `echoCancellation: false`; the reporter calls it a regression; rdar 112602770) and
  [281978](https://bugs.webkit.org/show_bug.cgi?id=281978) "Disabling echoCancellation in getUserMedia request results in left channel audio only"
  (new, P2, 2024-10, Safari 17 on iOS 17.6.1 and Safari 18.0 on macOS 15.0; with echo cancellation on both channels
  carry audio; rdar 138921708). Neither has a comment from an engineer. The figures below were posted on 259193
  as [comment 2](https://bugs.webkit.org/show_bug.cgi?id=259193#c2) on 2026-11-24.
- **Symptom here:** measured by hand in Safari 18.6 on 2026-11-24, "MacBook Pro Microphone" (a mock device answers
  under WebDriver, so no driver run), three runs. With `echoCancellation: false`: a `MediaStreamAudioSourceNode`
  delivers two channels on 300 of 300 quanta, the first carrying the signal and the second silent (peaks
  0.0784 / 0.0000, the same on six source nodes over two requests, ideal 1 and ideal 2), and a `StereoPannerNode`
  after it reads centre ×1.00 / ×0.00, hard ×1.00 / ×1.00: at centre pan the microphone is on the left only. With
  `echoCancellation: true`: ONE channel, the panner on the mono law (centre ×0.71, hard ×1.00), after a silent
  two-channel start that lasts until the first audio (195 quanta on the first open, 18 on the second, 2 on a
  further node of an open stream). 281978 reports two channels with echo cancellation on; here it was one.
- **Where it bites here:** the SDK opens its capture with `echoCancellation: false`, so in Safari a mono microphone
  would be monitored, and recorded as a two-channel take, on the left only. Not measured through the SDK. Chrome's
  different answer for the same microphone (two identical channels) is the Chromium 589817009 entry above.
- **Workaround:** none in place. A page can sum the source to one channel (a gain node with `channelCount` 1,
  `channelCountMode` "explicit") when the device is known to be mono; Safari's track does not report `channelCount`.
- **Evidence:** `stream-source-channels-debug-demo.html?input=mic` by hand in a normal Safari window (`&echo=on` asks
  with echo cancellation; `drive-safari.ts` gets a mock device, not the microphone); note
  `debug/2026-11-24-safari-mono-microphone-left-only/note.md`.
- **Last checked:** 2026-11-24 (trackers read; measured by hand, Safari 18.6).

## Watched — read from the tracker, not reproduced here

### WebKit [256023](https://bugs.webkit.org/show_bug.cgi?id=256023) — a worklet's thread and heap outlive the page, so reloads leak until `WebAssembly.Memory` fails

- **Tracker:** [bugs.webkit.org 256023](https://bugs.webkit.org/show_bug.cgi?id=256023), new, P2, 2023; re-confirmed 2026-10-20 on the iOS 27 simulator
  with an analysis that it is not Wasm-specific: an AudioWorklet's thread and heap outlive the page, so whatever the
  processor references (a `WebAssembly.Memory`, a `SharedArrayBuffer`) stays resident after each reload, and even an
  empty processor leaks its thread; the eighth load of a page with a 256 MB memory in its processor fails with
  "Out of memory". Pull request [77672](https://github.com/WebKit/WebKit/pull/77672) landed on WebKit trunk as 325251@main and the bug
  was RESOLVED FIXED on 2026-10-30; no shipping Safari carries it yet. See also [272813](https://bugs.webkit.org/show_bug.cgi?id=272813).
- **Where it bites here:** the engine runs in a worklet with its Wasm memory; a demo reloaded many times in one Safari
  tab would eventually fail to boot. Not measured here (the reload cases measured so far are Chrome's).
- **Workaround:** none in the SDK; open the page in a new tab instead of reloading, until the fix ships.
- **Last checked:** 2026-10-30 (tracker read: fixed on trunk). Stays watched until a Safari release with 325251@main is
  measured here.

### WebKit [327552](https://bugs.webkit.org/show_bug.cgi?id=327552) — previously played audio is heard when resuming a context that has a worklet

- **Tracker:** [bugs.webkit.org 327552](https://bugs.webkit.org/show_bug.cgi?id=327552), new, 2026-10-14, macOS 26 nightly: after `suspend()` then
  `resume()` a stretch of the pre-suspend audio plays, the worklet's `process()` is then called rapidly as the clock
  catches up, and the audio clock has a discontinuity; Chromium resumes smoothly. Pull request [77683](https://github.com/WebKit/WebKit/pull/77683) landed
  on WebKit trunk as 325183@main and the bug was RESOLVED FIXED on 2026-10-29; no shipping Safari carries it yet.
- **Where it bites here:** nothing here suspends a context; the browser's own iOS suspension and resume would.
- **Last checked:** 2026-10-30 (tracker read: fixed on trunk). Stays watched until a Safari release with 325183@main is
  measured here.

### WebKit [327275](https://bugs.webkit.org/show_bug.cgi?id=327275) — a background tab holding a Web Audio context glitches audio system-wide (macOS 27)

- **Tracker:** [bugs.webkit.org 327275](https://bugs.webkit.org/show_bug.cgi?id=327275), new, 2026-10-12, Safari 27 on macOS 27: the GPU process serves
  CoreAudio a 128-frame IO cycle (2.7 ms); once Safari is not frontmost, RunningBoard demotes that process to
  background priority, the HAL thread misses its deadline under moderate load, and every app on the machine clicks.
- **Where it bites here:** any demo left open in a background Safari tab; the hidden-page cases measured here are
  Chrome's. Related: [328063](https://bugs.webkit.org/show_bug.cgi?id=328063) "fade in RemoteAudioDestination output after a ring buffer underrun" (pull request
  [77508](https://github.com/WebKit/WebKit/pull/77508): WebKit fades to silence on an underrun and currently comes back with a step), [319504](https://bugs.webkit.org/show_bug.cgi?id=319504) "click or pop on
  AudioContext initialization after a page reload" (Safari 26, not in Chrome), [325501](https://bugs.webkit.org/show_bug.cgi?id=325501) "[iOS] output permanently
  distorted after switching the route to AirPlay" (iOS 26.7, only a new context recovers).
- **Last checked:** 2026-10-22 (trackers read).

### WebKit [326286](https://bugs.webkit.org/show_bug.cgi?id=326286) — iOS 26.2 to 27: output crackles while an echo-cancelled microphone capture is open

- **Tracker:** [bugs.webkit.org 326286](https://bugs.webkit.org/show_bug.cgi?id=326286), new, P2 Major, 2026-10-04, re-confirmed on iPhone 16 Pro and 16 Pro Max
  on iOS 27.0.1 in Safari and a WKWebView app: any audio the page plays while a `getUserMedia` stream with
  `echoCancellation: true` is open crackles; with echo cancellation off the output is clean but moves to the receiver
  at low volume; `applyConstraints` to false reads back false and changes nothing.
- **Where it bites here:** recording on an iPhone with monitoring: the capture's stream opens with the browser's
  default constraints. Not measured here (no iOS device in any sweep). With it: [211959](https://bugs.webkit.org/show_bug.cgi?id=211959) "all Web Audio output
  mono after capturing the microphone" (iOS, 2020, open), [210231](https://bugs.webkit.org/show_bug.cgi?id=210231) "no stereo `getUserMedia`, no `channelCount`
  constraint" (open; a request for two channels gets the left channel only — the demos' stereo capture is Chrome-only
  in practice), [283037](https://bugs.webkit.org/show_bug.cgi?id=283037) "Web Audio while recording does not use Bluetooth headphones" (iOS 17).
- **Last checked:** 2026-10-22 (trackers read).

### WebKit OPFS and workers — [326901](https://bugs.webkit.org/show_bug.cgi?id=326901) / [326345](https://bugs.webkit.org/show_bug.cgi?id=326345), [293955](https://bugs.webkit.org/show_bug.cgi?id=293955), [279739](https://bugs.webkit.org/show_bug.cgi?id=279739)

- **Trackers:** [326901](https://bugs.webkit.org/show_bug.cgi?id=326901) "worker storage and network operations complete only when the main thread of the
  page runs" and [326345](https://bugs.webkit.org/show_bug.cgi?id=326345) "dedicated-worker fetch and OPFS operations wait for the page main thread to
  become idle" (Safari 26 and 27, 2026-10; Chromium and Firefox complete them during a main-thread block); [293955](https://bugs.webkit.org/show_bug.cgi?id=293955)
  "increase the `FileSystemSyncAccessHandle` per-origin limit beyond 256" (open handles fail past about 252; Chromium
  and Firefox allow thousands); [279739](https://bugs.webkit.org/show_bug.cgi?id=279739) "OPFS can deadlock the browser and inspector" (P2 Critical, 2024,
  Emscripten users reproduce it); plus [327929](https://bugs.webkit.org/show_bug.cgi?id=327929), [326347](https://bugs.webkit.org/show_bug.cgi?id=326347), [326135](https://bugs.webkit.org/show_bug.cgi?id=326135) (`InvalidStateError` where a disk-full or
  a lock error is meant; 326135 has pull request [76510](https://github.com/WebKit/WebKit/pull/76510) open); and
  [328618](https://bugs.webkit.org/show_bug.cgi?id=328618) "`Worker.terminate()` does not stop a running WebAssembly
  function" (2026-10-23, Safari Technology Preview 255: the worker's Web Locks and `FileSystemSyncAccessHandle`s stay
  held until the function returns; Chrome stops it — the demos' page-presence lock is the page's own, not a
  worker's; whether the SDK's OPFS or offline-render worker could be caught by it is not measured).
- **Where they would bite here:** the SDK's OPFS worker is a dedicated worker; on Safari its sample writes and the
  page sweep wait on the page's main thread, which is exactly what a long synchronous task or a blocked frame driver
  stalls — the "[OPFS] … runs for <n>s" warnings could fire for the browser's reason; tell the two apart
  (a blocked main thread on Safari, a slow write anywhere) before attributing. A sample library
  with more than about 250 handles open at once cannot exist on Safari. None measured here.
- **Last checked:** 2026-11-09 (status read in bulk; 328618 gained pull request [79929](https://github.com/WebKit/WebKit/pull/79929) on 2026-11-06, the others unchanged since 2026-11-04).

### WebKit [328462](https://bugs.webkit.org/show_bug.cgi?id=328462) — "Enhanced Security" disables `SharedArrayBuffer`

- **Tracker:** [bugs.webkit.org 328462](https://bugs.webkit.org/show_bug.cgi?id=328462), **resolved fixed 2026-11-09** (326128@main, pull request [77899](https://github.com/WebKit/WebKit/pull/77899)), filed 2026-10-22; not yet in a Safari release measured here: Safari's Enhanced
  Security setting switches `SharedArrayBuffer` off. The SDK needs it for the engine's sync stream, the recording ring
  buffer and the engine state (the pages are cross-origin isolated for that reason). With it [327924](https://bugs.webkit.org/show_bug.cgi?id=327924) "[iPadOS]
  cross-origin isolation parity with macOS" (COEP credentialless, reporting why isolation failed).
- **Where it bites here:** every demo on a Safari with the setting on would fail at `Workers.install`; not measured. Stays watched until a
  Safari release that carries 326128@main is measured with the setting on.
- **Last checked:** 2026-11-09 (tracker read: fix landed in WebKit main).

### WebKit [107250](https://bugs.webkit.org/show_bug.cgi?id=107250) — no Web MIDI API

- **Tracker:** [bugs.webkit.org 107250](https://bugs.webkit.org/show_bug.cgi?id=107250), the master bug for a
  `WebCore/Modules/webmidi` implementation, new, P2, filed 2013-01, unassigned; ten comments, the last two (2024-11,
  2025-07) asking for it. `navigator.requestMIDIAccess` is undefined in Safari on macOS and iOS and in every WKWebView.
- **Where it bites here:** `MidiDevices.canRequestMidiAccess()` is false, `requestPermission()` rejects with the SDK's
  "This browser does not support MIDI" warning, and `inputDevices()` lists the software input alone. The MIDI recording
  demo, the Nano demo and the two MIDI audit pages have no hardware input in Safari; their on-screen keyboards (the SDK's
  `softwareMIDIInput`) work. The Neon and Apparat demos only drive the software input and are unaffected. The MIDI
  recording demo and the Nano demo say so in the info area at the top of the page (`MidiSupportNotice`,
  `src/lib/midiSupportNotice.ts`, gated on `canRequestMidiAccess()`); the two audit pages are Chrome-only debug pages
  and fail at their MIDI-access step with the SDK's warning instead.
- **Last checked:** 2026-10-23 (tracker read).

# Across vendors

- **`AudioContext.setSinkId` is Chrome and Edge only.** Firefox: [1942786](https://bugzilla.mozilla.org/show_bug.cgi?id=1942786) (assigned, 2025; an `AudioContext.setSinkId` patch in review since 2026-10-26, read 2026-10-29); WebKit: [280303](https://bugs.webkit.org/show_bug.cgi?id=280303)
  (filed 2024-09, pull request [74675](https://github.com/WebKit/WebKit/pull/74675) landed as 325457@main on 2026-11-02, the bug resolved; still Chrome and Edge only in a shipping Safari until a release carries it, read 2026-11-04). Gate on `"setSinkId" in AudioContext.prototype`; enumerate outputs through
  `navigator.mediaDevices.enumerateDevices()` filtering `kind === "audiooutput"` (`plugins/opendaw/skills/opendaw/references/setup.md`,
  "Output devices"; `src/lib/audioUtils.ts`); `AudioDevices` handles inputs only.
- **No `performance.now()` in `AudioWorkletGlobalScope`** — agreed at TPAC 2025
  ([web-audio-api#2413](https://github.com/WebAudio/web-audio-api/issues/2413)), filed with every engine: Chromium
  [392542574](https://issues.chromium.org/issues/392542574) (P1, in progress), Firefox [2001624](https://bugzilla.mozilla.org/show_bug.cgi?id=2001624) (patch in progress), WebKit [326586](https://bugs.webkit.org/show_bug.cgi?id=326586). The
  SDK's DSP-load meter exists in its spinning-worker form because of this gap
  (`documentation/internals/03-cross-thread-protocols.md`); once the API lands everywhere the worker can go.
- **No input-latency figure** — Chromium [516995393](https://issues.chromium.org/issues/516995393) above; the other engines have none either.
- **Web MIDI is Chromium's alone in practice.** Chrome and Edge: full, on a macOS backend rewritten in 2026
  ([327611574](https://issues.chromium.org/issues/327611574) above). Firefox: since 108, behind a site-permission
  add-on prompt, with a device list fixed at browser start ([1798742](https://bugzilla.mozilla.org/show_bug.cgi?id=1798742)
  above). Safari and WKWebView: none ([107250](https://bugs.webkit.org/show_bug.cgi?id=107250) above). The SDK's
  `MidiDevices.canRequestMidiAccess()` is the gate; its software input (`MidiDevices.softwareMIDIInput`) works
  everywhere, so a page that offers hardware MIDI should say which browsers have it.

# Observations

Measured platform behaviour that is not, or not known to be, a defect. A recording or timing harness
must account for each, and each entry says what it costs and how it is accounted for. They have no
upstream tracker, or are by design.

## Chromium

### Chrome — `getOutputTimestamp()` holds `contextTime` at 0 until a fresh context's first frame is out

- **Tracker:** none searched; measured behaviour, not reported.
- **Where it bites here:** a page that maps two clocks through one pair read in the first 30 ms or so of a context puts the heard clock
  early by what is left of the output latency (up to 11 ms on the MIDI input audit's repeat 1), since `performanceTime` moves on.
- **Workaround:** wait for a pair with `contextTime` above 0 (`readOutputStampPair`, `src/lib/audit/midiClockMap.ts`).
- **Evidence:** three fresh contexts at 44.1 kHz, `contextTime` 0 up to `currentTime` 29 ms, 1:1 from 34.8 ms (Chrome 159, macOS);
  `debug/2026-10-20-midi-input-alignment/note.md`, "SDK 0.1.11".
- **Last checked:** 2026-12-23.

### Chrome — a worker in an endless loop runs for two more seconds after `terminate()`

- **Tracker:** none searched; measured behaviour, not reported.
- **Where it bites here:** nowhere now. The SDK's DSP-load clock was such a worker, terminated and remade with the
  measurement, and `engine.cpuLoad` read hundreds of thousands of percent (openDAW#644, #652). The SDK keeps one worker that
  pauses on a shared flag instead.
- **Workaround:** for a spinning worker of your own, stop it through a shared flag it checks and let it write its last value
  itself; do not rely on `terminate()` to stop its writes.
- **Evidence:** 1.98 to 2.00 s after `terminate()` in each of the 8 rows that restart the clock (Chrome 159, macOS),
  `dsp-load-clock-restart-debug-demo.html`, `debug/2026-12-15-dsp-load-clock-restart/note.md`.
- **Last checked:** 2026-12-18.

### Chrome — animation frames stop for a hidden document and a fully covered window

- **Tracker:** by design; documented behaviour (page visibility, and occlusion on macOS), not a bug.
- **Symptom:** `requestAnimationFrame` stops, so everything the SDK runs on it freezes: the main-thread
  sync (`SyncStream` reads, position and `isPlaying` observables, `RecordAudio` take management).
  The engine keeps rendering on the audio thread; the page just never observes it. A harness deadline
  acting on the frozen view then fails a run that the recorder completed.
- **Where it bites here:** browser-automation runs with an occluded Chrome window; recording demos
  hidden mid-take. `resize_window` does not unhide a fully occluded window.
- **Workaround:** keep the window visible for sweeps; `?frameDriver=hidden-safe` on any demo URL (or
  `initializeOpenDAW`'s `frameDriver` option) pumps the SDK's `AnimationFrame` from a worker tick while
  the document is hidden and the transport is active (`src/lib/hiddenSafeFrameDriver.ts`). The page's
  own `alert()` blocks frames and worker messages alike; nothing helps there, and nothing needs to:
  the take stays intact and finalization waits for the dialog.
- **Evidence:** `debug/2026-10-21-hidden-page-recording/note.md`; page
  `recording-hidden-window-debug-demo.html`.
- **Last checked:** the hidden-page behaviour and the driver on 2026-10-21 (`cover` rows on SDK 0.0.176:
  the window driver's three rows intact, hidden-safe `start` intact, hidden-safe `mid` / `stop` not yet
  measured by hand); the three `modal` rows, which block frames by other means, re-run intact on 0.0.177
  on 2026-10-22, on 0.0.179 and on 0.0.180 (2026-10-30: alerts up 13.0 / 5.0 / 10.9 s, every take intact; 0.0.180
  finalizes on the engine's stop anchor, and the `stop` row still waited the dialog out, 10 955 ms, the anchor's handler
  being main-thread too).

### Chrome — on a context resampled to the device, the reported `outputLatency` can step by whole milliseconds mid-session

- **Tracker:** none; measured behaviour, not reported. Related: [40726491](https://issues.chromium.org/issues/40726491)
  (the same resampled configuration is where `getOutputTimestamp()`'s sawtooth lives).
- **Symptom:** with the Mac's output device at 48 kHz and a context created at 44 100 Hz, Chrome 156 reported
  `audioContext.outputLatency` at 0.022, 0.023, 0.024 and 0.025 s across one six-minute recording sweep (each a whole
  millisecond), and a flat 0.022 s across two others of the same length (one of them on the previous SDK release).
  Every value read here, on either device rate, was a whole millisecond.
- **Where it bites here:** the SDK adds the `outputLatency` it reads when a take is placed to the take's
  `waveformOffset` (both 0.0.179 and 0.0.180 read it at placement), so in the stepping run the recording-alignment
  sweep's netted medians moved by exactly 1.00 ms between repeats (−0.84 / 0.16 / 1.16 / 2.16 ms) and four of ten cells
  read `investigate`; the harness reads the latency once per run. Also on the resampled context only, both releases
  leave sub-millisecond tail deficits (0.0.179: 15 of 60 rows, up to 1.02 ms; 0.0.180: 1 and 25 of 60, up to 1.08 ms),
  none at 48 000 on the same device.
- **Workaround:** none needed for the demos; for the sweeps, read a resampled run's cells against this entry
  before the SDK, and keep the device at 44.1 kHz between sessions as root CLAUDE.md asks. A context at the device's
  own rate showed neither (48 000 on the 48 kHz device: 60 of 60 rows as at 44.1 kHz).
- **Evidence:** `debug/2026-09-02-recording-start-alignment/note.md`, "Standing sweep on 0.0.180", "Device at 48 kHz".
- **Last checked:** 2026-10-30, Chrome 156.0.8078.74, macOS 15.6.1.

### Chrome — a context takes the rate of the DEFAULT output when it is created, so plugging in headphones changes the next page load's rate

- **Tracker:** by design (the Web Audio default for `sampleRate`); not a bug.
- **Symptom:** a page that creates its `AudioContext` without a rate gets the rate of whichever output is the
  system default at that moment, and keeps it for the context's life. On a Mac every output has a format of its
  own, and plugging wired headphones into the laptop's jack makes "External Headphones" the default output. Measured
  in one Chrome session: with the built-in speakers as the default, the page's context ran at 44 100 Hz; after
  headphones were plugged in, the next page load's context ran at 48 000 Hz. macOS reported the two devices side by
  side at that point: MacBook Pro Speakers 44 100, External Headphones 48 000. The speakers' own format had not
  moved; the page's rate had.
- **`setSinkId` does not bring the rate back.** Selecting the built-in speakers on that 48 000 Hz context
  (`audioContext.setSinkId(<speakers id>)`) left `sampleRate` at 48 000 with the device at 44 100: the context then
  plays RESAMPLED, the configuration in which `getOutputTimestamp()`'s sawtooth and the stepping `outputLatency`
  were measured (40726491 above, and the entry on a context resampled to the device).
- **Where it bites here:** every live audio measurement. "The device is at 44.1 kHz" in Audio MIDI Setup says
  nothing about the page if another output was the default when the page loaded: headphones left in the jack, a USB
  interface or microphone with an output of its own, a Bluetooth headset.
- **What the resampled output costs, measured.** One session, one 48 000 Hz context, the built-in speakers selected
  with `setSinkId`, a speaker-to-microphone round trip measured four times over three armings of the capture
  (built-in microphone): with the speakers at 44 100 Hz (resampled) 65, 65, 65, 64 ms; with the speakers switched to
  48 000 Hz in Audio MIDI Setup (not resampled) 56, 56, 59, 56 ms. The round trip is 8 to 9 ms longer on the
  resampled output, and the reported `outputLatency` barely says so: 23 ms resampled, 22 ms not. An arming moves
  the figure by up to 3 ms by itself, which is the precision of the comparison.
- **How to read the footing.** Three things, and they can all differ:
  the page's rate (`audioContext.sampleRate`, or a bare `new AudioContext().sampleRate`), the default output
  (the first `audiooutput` of `enumerateDevices()`, labelled "Default - …" once the page has device permission), and
  each device's own format (`system_profiler SPAudioDataType`, "Current SampleRate" per device, with the default
  output marked; or Audio MIDI Setup).
- **Workaround:** before a live measurement, unplug what is not part of it, check the default output and the page's
  rate, and write both beside the figures. A page that needs one rate whatever the default asks for it
  (`new AudioContext({ sampleRate })`), and is then resampled whenever the device differs.
- **Evidence:** this entry; measured during a round-trip latency session, not on a page of this repo.
- **Last checked:** 2026-12-01, Chrome 158, macOS 15.6.1.

### Chrome — each `MediaStreamAudioSourceNode` delivers its stream with a delay of its own

- **Tracker:** none; measured behaviour, not reported.
- **Symptom:** two source nodes on the same stream clone, created in one task, are a render quantum
  apart in a third to a half of the pairs; nodes started at different moments differ by up to 12 ms; at
  44.1 kHz a node's delay can step by 441 frames (10 ms) in its first second. Rarely a node's delay
  also steps in the middle of a capture: +117 frames (2.65 ms, 128 frames at the microphone's 48 kHz) 34.5 s in, in one of six runs
  under main-thread blocks and graph work, a second node on the same stream unmoved. The buffer behind each node drops a whole block
  when full and plays a block of silence when empty (Chromium 40103985's buffer), and each moves the delay by one block: a 47 ms stall of
  the audio thread provoked −118 and +118 frames on one node, a few hundred ms apart. Two tapes recorded together
  therefore carry a raw skew of 0 to 4 quanta that is the browser's, not the SDK's.
- **Where it bites here:** the multi-mic recording-alignment rows; any two-input recording.
- **Workaround:** none in the SDK: it cannot see a node's delay, and two takes recorded together sit
  apart on the timeline by the two nodes' delay difference (0 to 4 quanta measured). The harness nets it
  out: it listens to the SDK's own source nodes (`nodeTaps` in
  `src/lib/audit/loopbackInjection.ts`, `measureNodeDelay` in `src/lib/audit/nodeTap.ts`) and judges the
  netted skew; a raw multi-mic skew is never quoted as an SDK finding. A worklet module must be loaded
  before the first take (a load still running delays that take's first frame, 117 ms measured).
- **Evidence:** `debug/2026-09-02-recording-start-alignment/note.md` (stream-tap measurement, repo PRs [#136](https://github.com/naomiaro/opendaw-test/pull/136) and [#138](https://github.com/naomiaro/opendaw-test/pull/138)).
- **Last checked:** 2026-12-22 (Chrome 159: the mid-capture step, `debug/2026-12-22-mic-path-step/note.md`, probe `mic-path-step-debug-demo.html?jank=1&graph=1`). 2026-11-06 (SDK 0.0.182 sweep: 32 multi-mic rows, largest raw skew 0.67 ms on the janked cell, 5.33 ms on a forced run, 0.00 left over after the node delays, 12.0–21.3 ms). 2026-11-04 (SDK 0.0.181 sweep, the same figures as the 0.0.180 sweep: 32 multi-mic rows, raw skew 0.00 on all 16 repeats, node delays 12.0–21.3 ms;
  the SDK now rebuilds a live input's source node 250 ms after another stream opens, and the taps saw one node per tape per
  repeat on 29 of 32 tapes, as on 0.0.179). 2026-10-29 (SDK 0.0.179 sweep: one janked repeat read −9.33 ms raw, 0.00 left over).

### Chrome — a `MediaStreamAudioDestinationNode` stream is re-timed once every source feeding it has ended

- **Tracker:** none; measured behaviour, not reported.
- **Symptom:** the delay from a sound scheduled into a destination node to its arrival in a worklet that
  captures the node's stream is constant while something is connected and playing into the node, and
  steps whenever every source into it has ended and a new one starts. Measured on a loopback probe
  (three MLS bursts scheduled into the destination node, captured through a `MediaStreamAudioSourceNode`
  on the same stream and cross-correlated; one measurement per set of bursts, each set spread 0 frames):
  four sets back to back, each started after the previous one's sources had ended, read 992, 864, 704 and
  576 frames at 48 kHz; a 16-click take afterwards sat at 865 frames on every click; the next set read 832.
  The steps are 128 and 160 frames, whole or near-whole render quanta. With a silent `ConstantSourceNode`
  kept connected to the destination node for the stream's lifetime, four sets read 992, 992, 992 and 992,
  the 16 clicks sat at 993, and the next set read 992. Under the idle stream the captured buffer also
  opened with a spurious onset 18 ms in, absent with the keep-alive. Chrome 156.0.8078.48, headless,
  48 kHz, 2026-10-23.
- **Where it bites here:** not in this repo's rows: `installLoopbackCapture`
  (`src/lib/audit/loopbackInjection.ts`) feeds the destination node from the engine tap, which never
  ends, so the stream never goes idle between a calibration and a take. It bites any probe or demo that
  feeds a destination node with scheduled sources alone (an oscillator click schedule, a one-shot buffer)
  and measures or records across the gap after they end: the loopback delay it was calibrated with no
  longer holds, by one quantum or more. A microphone's stream never goes idle like this.
- **Workaround:** keep a silent source connected to the destination node for as long as its stream is
  captured (`new ConstantSourceNode(ctx, { offset: 0 })`, started once, stopped on teardown); it
  contributes exact zeros, so onset detection and RMS are unchanged. Or feed the node continuously, as
  the engine tap does.
- **Evidence:** the figures above; no row in this repo's campaigns, since the harness path is not idle.
- **Last checked:** 2026-10-23 (probe measurement; not reproduced on this repo's own pages).

### A `MediaStreamAudioDestinationNode` stream from another `AudioContext` reads silent when captured

- **Tracker:** none; measured behaviour, not reported (measured in Chrome, not tried elsewhere).
- **Symptom:** a `getUserMedia` override returning a destination-node stream made in a different
  AudioContext than the engine's gives flat peaks (the oscillator taps fine directly); and a shared
  stream dies for every consumer once one of them calls `track.stop()` (a tape disarm or remove).
- **Where it bites here:** synthetic input for recording tests.
- **Workaround:** build the loopback in the SAME AudioContext the engine captures into (rms 0.0745 on a
  4 s take, 14.9× the threshold) and hand each `getUserMedia` call a `stream.clone()`; see
  `src/lib/audit/loopbackInjection.ts`. The real microphone otherwise.
- **Evidence:** `src/demos/recording/CLAUDE.md`, "Don't Synthesize Input to Verify Recording".
  The bare cross-context path without the SDK or a `getUserMedia` override (the Chromium 40103985
  probe's `&source=crosscontext`) reads the tone at full scale. It carries that issue's 441-frame start
  block and 30 s silence hole instead; see the 40103985 entry.
- **Last checked:** 2026-10-22 (every recording-alignment row runs through it).

### Chrome — after an `AudioContext` suspend / resume, the physical input-to-output round trip is about 42 ms longer

- **Tracker:** none; measured behaviour, not reported. It is not known whether Chrome or CoreAudio adds
  the delay, or whether the input or the output side moves.
- **Symptom:** a loopback calibration (MLS) through the MacBook Pro's built-in speakers and microphone
  (`echoCancellation`, `noiseSuppression` and `autoGainControl` all false, mono, a 48 kHz context on a
  48 kHz device) is measured; the context is `suspend()`ed for 2 s and `resume()`d; a take placed with the
  earlier calibration lands late by the step, and a calibration after the take confirms it. Four runs:

  | round trip before (frames) | after (frames) | step | take's audio offset |
  |---|---|---|---|
  | 3068.95 | 5112.02 | +2043 | +42.6 ms |
  | 3131.94 | 5170.04 | +2038 | +42.50 ms |
  | 3127.04 | 5238.96 | +2112 | +43.58 ms |
  | 3175.92 | 5175.94 | +2000 | +41.25 ms |

  The step is 41.7 to 44.0 ms, not an exact multiple of a render quantum or of 2048 frames, and it persists
  through a take of about 10 s. MIDI stamped through `getOutputTimestamp()` in the same take is unaffected.
  `outputLatency` reads 27 ms before and after (0 on the `'running'` event, 27 ms a moment later: the
  reading-0-after-`resume()` note in the Chromium 388871416 entry above). A digital loopback (destination
  node to source node, no physical device) shows 0 frames of change across the same suspend / resume, so the
  step is in the physical device path.
- **Where it bites here:** any measurement or recording that calibrates a round trip before a suspend and
  records after it. This repo's demos and the SDK never call `suspend()` (see the Chromium 560233271 entry
  above), so it bites only a page that adds a suspend / resume cycle, or the browser's own suspensions (iOS
  backgrounding, an autoplay-policy resume) if they behave the same; not measured.
- **Workaround:** recalibrate after every resume; treat a calibration taken before a suspend as stale. A
  recording paused without suspending the context is unaffected.
- **Evidence:** probe measurement on Chrome (stable), 2026-10-28, MacBook Pro built-in devices; not
  reproduced on this repo's own pages.
- **Last checked:** 2026-10-28.

# Hosting and tooling

## Measured here

### Cloudflare Pages — `NODE_VERSION=<major>` resolves to the build image's default, not the newest release

- **Tracker:** none; observed in the build logs of this project.
- **Symptom:** with `NODE_VERSION=24` the build installed Node 24.13.1 on 2026-10-22, nine minor releases
  behind the security release of the day before (v24.22.1), with four `EBADENGINE` warnings from jsdom 30
  and its dependencies. The image updates node-build at the start of each build, and node-build can lag
  a Node release by a day: v24.22.1 was absent on 2026-10-21 (the reason the override was set, [repo PR #164](https://github.com/naomiaro/opendaw-test/pull/164) having pinned `.nvmrc` to it) and present on 2026-10-22.
- **Where it bites here:** the deploy's Node is the override's, so a `.nvmrc` bump changes nothing while
  the variable is set; Node runs at build time only (tsc, vite, vitepress), nothing of it is deployed.
- **Workaround:** pin `.nvmrc` to the exact release and leave `NODE_VERSION` unset in both environments;
  when a build fails right after a `.nvmrc` bump because node-build lacks the version, wait a day or set
  `NODE_VERSION` to the exact version, never to a bare major, and remove it again. Verify in the build log
  ("Installing nodejs <version>").
- **Status:** `NODE_VERSION=24` is still set in Production and Preview; delete it in both to let
  `.nvmrc` drive the deploy.
- **Last checked:** 2026-10-22 (the override still set, the build on 24.13.1).

### TypeScript — DOM lib without `FileSystemSyncAccessHandle` and `AudioPlaybackStats`

- **Tracker:** none; the SDK's declaration files name DOM types the TypeScript lib does not have, and
  this repo checks declaration files (`skipLibCheck` off).
- **Workaround:** `types/sdk-dom-gaps.d.ts` declares the missing names, empty; add a name there when an
  SDK upgrade brings a new error of that kind (root CLAUDE.md, "Build & Verification").
- **Last checked:** 2026-10-22 (SDK 0.0.177, no new gap).

### Playwright — Chromium launches with `--mute-audio`, so a real-device spec hears only the room

- **Tracker:** none; Playwright's documented launch defaults (the Chromium default args in playwright-core
  1.64.1 include `--mute-audio`), not a defect.
- **Symptom:** a spec that plays through real speakers into a real microphone records only room noise
  unless it launches with `ignoreDefaultArgs: ['--mute-audio']`. On an MLS calibration the burst search
  "found" a peak 10.7–16.0 dB over its floor in four muted runs. That is not a weak signal: it is the
  largest |cross-correlation| over about 24 000 lags of pure noise against the median, which lands around
  4–6×. A peak-to-floor gate therefore needs clear headroom above ~16 dB to refuse an unheard path (an
  18 dB gate refused all four muted runs). `test.use({ launchOptions })` replaces the config's
  `launchOptions` rather than merging, so restate any config `args` there (e.g.
  `--autoplay-policy=no-user-gesture-required`).
- **Where it bites here:** any Playwright-driven page that plays to a real speaker and listens on a real
  microphone. There is no Playwright config or spec suite in this repo, and no script launches Chromium. The
  pages that play to a speaker (`midi-audio-combined-audit-debug-demo.html`,
  `input-latency-calibration-debug-demo.html`, the `output-latency` round trip of
  `chromium-watched-issues-debug-demo.html`) are run by hand in Chrome ("a real click on Run", root
  CLAUDE.md), so none is known to be hit. A run of one through the Playwright MCP's Chrome would be at risk
  (that Chrome's flags were not read here beyond `--disable-back-forward-cache`). The combined calibration's gate is
  `CALIBRATION_MIN_RATIO_DB = 20` (`src/lib/audit/combinedCalibration.ts`), a click's peak over the RMS
  of the capture's lead: a different statistic from the MLS search's, so the 10.7–16.0 dB figures do not
  transfer to it.
- **Workaround:** launch with `ignoreDefaultArgs: ['--mute-audio']`; check `chrome://version` for the flag
  before trusting a speaker-to-microphone figure.
- **Evidence:** a probe measurement (2026-10-28, MacBook Pro built-in devices, Chrome stable, 48 kHz): four
  muted runs, each "finding" a peak 10.7–16.0 dB over its floor.
- **Last checked:** 2026-10-28.
