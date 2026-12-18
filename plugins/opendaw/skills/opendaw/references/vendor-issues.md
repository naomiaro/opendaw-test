# Vendor issues: browser, platform and tooling behaviours that look like SDK bugs

Browser, OS and tooling behaviours outside the SDK that bite an openDAW app: worklet clocks, `getUserMedia`
channels and gaps, output latency, OPFS, Web MIDI, back/forward cache. Read the matching entry before
debugging a symptom as an SDK defect. Each entry: the symptom, the browsers, the workaround in a line or two.
Full write-ups (figures, probes, history) are linked per entry in [References](#references).

Three kinds of entry:
- **Measured**: reproduced and worked around. A matching symptom is this entry until shown otherwise.
- **Watched**: an open upstream tracker issue, read but NOT reproduced. A candidate, not an attribution:
  reproduce it first (an SDK regression can look the same), then attribute.
- **Observation**: measured platform behaviour with no tracker (by design, or not known to be a defect). Treat
  like measured: account for it in any timing or recording measurement.

Contents: Chromium (measured, watched) · Firefox · WebKit · Across vendors · Observations · Tooling · References

## Chromium (Chrome, Edge, Brave) — measured

**Worklet clock stands still while the main thread changes the audio graph.** While the main thread connects or
disconnects nodes or builds a worklet node, some quanta's `process()` calls read the previous quantum's
`currentFrame` / `currentTime` (never a later one). Chrome only. The SDK's processors keep time on `QuantumClock`
(`@opendaw/lib-dsp`: a 128-frame lattice anchored at the largest `currentFrame − calls·128` seen), so the engine is
immune. A worklet you write that stamps quanta must repair its own stamps: the clock is only ever behind, so
never let a stamp come less than one quantum after the previous one. (upstream: packages/lib/dsp/src/quantum-clock.ts)

**A worklet processor made right after its module loads reads a stale first clock.** Constructor and first
`process()` read the frame from when `addModule()` STARTED (lag grows with module load time: ~6 ms to 110 ms
measured); true from the second `process()`. Chrome only. Never seed a counter from the constructor's
`currentFrame`; re-read it in `process()`. `QuantumClock` corrects it on the first true read.

**OPFS usage written through sync access handles is not counted; a delete drives the saved figure negative.**
`navigator.storage.estimate()` under-reports OPFS written through `FileSystemSyncAccessHandle` (the SDK's OPFS
worker writes samples that way: 40 MB reported against 8.7 GB on disk), and after a restart a negative saved
figure reads as ~4 GB used (2³² + value), which can look over quota on a hard per-site quota. Sum file sizes
yourself; truncate a file to 0 through a sync handle before `removeEntry()` (the SDK's OPFS worker already does).

**No input-latency figure in the Web Audio API** (spec gap, every engine). A take is placed by `outputLatency` plus
an input latency the page must supply; `MediaStreamTrack.getSettings().latency` is nominal (2.67 ms reported
against 35–63 ms measured). Use the SDK's measured round trip (`CaptureAudio.measureRoundTrip()`) or set
`captureBox.inputLatency` / the `recording.inputLatency` engine preference per device.

**Worklet clock at half speed after a back/forward-cache restore.** A restored page keeps `state: "running"` but
renders at 0.5× (lower-pitched, distorted); `suspend()`/`resume()` does not repair it, a reload does. Chrome (macOS
measured); reported also after a Page Lifecycle freeze → resume (not reproduced). Workaround: reload on
`pageshow` with `event.persisted`; after a `resume` lifecycle event, compare `audioContext.currentTime` against the
wall clock for a second or two and offer a reload when it runs under ~0.75×.

**A page that has requested MIDI access is never put in the back/forward cache.** Back gives a fresh load
(`notRestoredReasons` lists `midi`). In your favour: such a page cannot hit the half-speed restore above.

**Worklet playback stays at half rate after `suspend()` / `resume()` that follows a worklet-thread stall.**
An ~80 ms synchronous task on the worklet thread (long WASM compile, large message, heavy `process()`) before a
suspend/resume cycle halves the render rate until reload; audible. Chrome on macOS. Never add a suspend/resume
cycle; a new context or a reload recovers, another cycle does not.

**`outputLatency` is wrong for Bluetooth headsets and follows the default device.** A headset reported a fixed
161 ms where the measured extra latency was 200–280 ms, varying per stream; `outputLatency` reports the system
default device, not the context's sink, and reads 0 the instant after `resume()`. Takes recorded over Bluetooth
land 70–150 ms early. Measure the round trip per stream; read `outputLatency` a second after `resume()`.

**A render-thread stall leaves zeros in `getUserMedia` input.** An ~80 ms stall on the worklet thread leaves a
~32 ms zero run in microphone input (the sink's FIFO underruns); a context whose output is exact zeros for more
than 30 s gets one short hole. A same-context loopback does not show it (its producer stalls too), so test
stall-prone changes on a real input. Keep the worklet thread free of long tasks during a take; a tiny dither on
the output (`(n & 1) / 10000`) removed the 30 s hole.

**`getOutputTimestamp()`'s context ↔ performance relation wanders.** On a context at a rate other than the
device's (Chrome resamples) the relation saw-tooths by one device buffer (~5.8 ms) every 1.6–4.5 s; at the device
rate, occasional single steps. The SDK's MIDI output maps engine time to `performance.now()` time through this pair,
so hardware MIDI timing follows it. Bridge clocks with a FRESH pair (per frame, not once per run) and run the
context at the device's rate when timing matters. (upstream: packages/studio/core/src/midi/MIDIReceiver.ts)

**A `MediaStreamAudioSourceNode` delivers two channels for a one-channel track.** Chrome delivers two identical
channels (spec: as many as the track); Firefox and Safari deliver one. A following `StereoPannerNode` then takes its
stereo algorithm in Chrome (centre ×1, hard ×2) and its mono one elsewhere (×0.71 / ×1). Force the count after the
source (a `GainNode` with `channelCount` and `channelCountMode: "explicit"`); take the input's channel count from
`track.getSettings()`, not from the node.
- **`createSyncAccessHandle()`'s promise never settles if its `FileSystemFileHandle` is garbage-collected in
  flight** (Chrome 158 and 159; Chromium 598654578). In your own worker, keep the handle in a field, a collection, or a local that is
  read after the promise settles; a local that is not read again is dropped once the function is optimized. The
  SDK's OPFS worker keeps its handle (measured: no open lost in 11 000 with a collection forced in each).

## Chromium — watched

- **OPFS: slow `flush()` on Mac; a quota overrun returns a sentinel.** A write past quota comes back as a short
  write count, not a `QuotaExceededError`. Flush measured fast here (under 2 ms per 16 MiB).
- **The macOS Web MIDI backend was rewritten onto CoreMIDI's UMP API.** Every `MIDIMessageEvent.timeStamp` is the
  new backend's; no regression is filed. Read a MIDI timing change after a Chrome update against this first.
- **Other Web MIDI issues** do not reach macOS pages: Windows WinMM deadlocks (one with a SysEx request), Android and
  Linux enumeration, unimplemented `MIDIOutput.clear()` (a scheduled send cannot be recalled; send note-offs
  instead, as `MidiDevices.panic()` does), `PermissionStatus` change not firing for `midi`.

## Firefox — measured

**Graph calls queue on the render thread, which renders late under churn.** ~21 000 connect/disconnect pairs in
8 ms rendered 2.98 s of audio in 5 s; ~12 000 gain nodes stopped rendering, and later contexts did not resume
until a browser restart. 1000 pairs or 50 nodes at a time keep real time. Cap graph churn in stress tests.

## Firefox — watched

- **`inputs[0]` is empty for the first `process()` calls** until the source is actively processing (by spec). A
  worklet that stamps its first input must wait until `inputs[0].length` equals the expected channel count (the
  SDK's recording processor does).
- **`suspend` / `resume` / `close` promises can settle out of order.** Watch close-on-unmount during a pending
  resume (hot reload, navigation).
- **OPFS:** after an unclean shutdown with a handle open, every `createSyncAccessHandle()` in the origin fails with
  `UnknownError` until site data is cleared; ~21 fsyncs per file create/delete; per-`write()` overhead; a write past
  quota does not throw.
- **`renderQuantumSize` is not implemented.** Harmless: the engine assumes 128 frames anyway.
- **Web MIDI: no hot-plug; access behind a site-permission add-on prompt.** A device switched on after browser
  start is invisible until restart; a refusal and a missing add-on reject `requestMIDIAccess` alike.

## WebKit (Safari, iOS, WKWebView) — measured

**`decodeAudioData` does not decode Ogg Opus; iOS re-suspends the AudioContext.** `canPlayType` answers "maybe",
the decode fails: serve AAC (m4a) to Apple devices, chosen by user agent, not feature detection. On iOS the
context returns to `suspended` after backgrounding or locking and is not `running` right after `resume()` resolves:
check `audioContext.state` before `play()` and wait for `statechange`.

**A mono microphone opened without echo cancellation arrives as two channels, the signal on the left only.**
Safari. The SDK opens its capture with `echoCancellation: false`, so a mono microphone would be monitored and
recorded left-only (not measured through the SDK). With echo cancellation on: one channel. When the device is
known mono, sum it (a `GainNode` with `channelCount: 1`, `channelCountMode: "explicit"`); Safari's track does not
report `channelCount`.

## WebKit — watched

- **A worklet's thread and heap outlive the page**, so reloads leak until `WebAssembly.Memory` allocation fails
  (the engine's WASM memory lives in a worklet). Fixed on WebKit trunk, not yet in a shipping Safari: open a new
  tab rather than reloading many times.
- **Previously played audio is heard on `resume()` of a context with a worklet.** Fixed on trunk.
- **A background tab with a Web Audio context glitches audio system-wide** (Safari 27, macOS 27). Related: a
  step after an underrun, a click on context creation after reload, iOS output distorted after an AirPlay switch.
- **iOS: output crackles while an echo-cancelled microphone capture is open**; with it off the output moves to
  the receiver. Related: all Web Audio output mono after capturing, no stereo `getUserMedia`, no Bluetooth
  output while recording.
- **OPFS and workers:** worker OPFS and fetch complete only when the page's main thread runs (a long main-thread
  task stalls the SDK's OPFS worker on Safari); ~252 open sync access handles at most; an OPFS deadlock;
  `Worker.terminate()` does not stop a running WASM function (its locks and handles stay held).
- **"Enhanced Security" disables `SharedArrayBuffer`.** The SDK needs it (sync stream, recording ring buffer), so
  boot fails at the worker install (`SdkAssets.install`). Fixed on trunk.
- **No Web MIDI API** (Safari, iOS, WKWebView). `MidiDevices.canRequestMidiAccess()` is false; the software input
  (`MidiDevices.softwareMIDIInput`) still works.

## Across vendors

- **`AudioContext.setSinkId` is Chrome and Edge only** in shipping browsers. Gate on
  `"setSinkId" in AudioContext.prototype`; list outputs with `enumerateDevices()` filtered to `audiooutput`.
- **No `performance.now()` in `AudioWorkletGlobalScope`** (agreed upstream, filed with every engine).
- **No input-latency figure** anywhere (see the Chromium entry).
- **Web MIDI is Chromium's alone in practice.** Firefox: add-on prompt, device list fixed at start. Safari: none.
  Gate hardware MIDI on `MidiDevices.canRequestMidiAccess()` and say which browsers have it.

## Observations (measured, no tracker)

- **Animation frames stop for a hidden document and a fully covered window** (Chrome; by design). The SDK's
  main-thread view of the engine runs on them: see `limitations.md`.
- **On a resampled context, `outputLatency` can step by whole milliseconds mid-session** (Chrome), moving take
  placement by the same amount. Run at the device's rate.
- **A context takes the rate of the DEFAULT output at creation.** Plugging in headphones (or a USB device with an
  output) changes the next page load's rate; `setSinkId` back to the speakers does not, so the page then plays
  resampled (a round trip measured 8–9 ms longer). Before a live measurement, record `audioContext.sampleRate`,
  the default output and each device's own format.
- **Each `MediaStreamAudioSourceNode` delivers its stream with a delay of its own** (Chrome): two inputs recorded
  together carry 0–4 quanta of skew that is the browser's; a node's delay can step by 10 ms in its first second at
  44.1 kHz. The SDK cannot see it. Load worklet modules before the first take (a load still running delayed a
  take's first frame by 117 ms).
- **A `MediaStreamAudioDestinationNode` stream is re-timed once every source feeding it has ended** (Chrome):
  the delay steps by a quantum or more. Keep a silent `new ConstantSourceNode(ctx, { offset: 0 })` connected and
  started for the stream's lifetime.
- **A destination-node stream from another `AudioContext`, handed out as a fake microphone, reads silent** in the
  engine; a shared stream dies for every consumer once one calls `track.stop()` (a capture disarm does). Build the
  fake input in the SAME context the engine uses and return `stream.clone()` per `getUserMedia` call.
- **After `suspend()` / `resume()`, the physical round trip is ~42 ms longer** (Chrome, built-in devices; a
  digital loopback is unchanged). Treat a round-trip calibration taken before a suspend as stale.

## Tooling

- **TypeScript's DOM lib lacks `FileSystemSyncAccessHandle` and `AudioPlaybackStats`**, which SDK declaration
  files name. With `skipLibCheck` off, declare both as empty interfaces in a global `.d.ts`
  (`interface FileSystemSyncAccessHandle {}`); interfaces merge, so this stays harmless once the lib has them.
- **Playwright launches Chromium with `--mute-audio`** (and `--disable-back-forward-cache`). A speaker-to-microphone
  spec hears only the room unless launched with `ignoreDefaultArgs: ["--mute-audio"]`; `test.use({ launchOptions })`
  replaces the config's `launchOptions`, so restate its `args`. A cross-correlation peak 10–16 dB over its floor
  was found in pure noise: gate such a search well above 16 dB. A bfcache test there always reads "not cached".

## References

Each write-up is the entry in the full register (figures, probes, last-checked browser versions).

| Entry | Write-up | Tracker |
|---|---|---|
| Worklet clock stands still | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-442866743--a-worklets-clock-stands-still-while-the-main-thread-changes-the-audio-graph) | https://issues.chromium.org/issues/442866743 · https://github.com/andremichelle/openDAW/issues/424 |
| Stale first clock | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-571344687--a-worklet-processor-made-right-after-its-module-loads-reads-a-stale-first-clock) | https://issues.chromium.org/issues/571344687 |
| OPFS usage not counted | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-436552046--401692415--opfs-usage-written-through-sync-access-handles-is-not-counted-and-a-delete-drives-the-saved-figure-negative) | https://issues.chromium.org/issues/436552046 · https://issues.chromium.org/issues/401692415 · https://github.com/andremichelle/openDAW/issues/527 |
| No input-latency figure | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-516995393--no-input-latency-figure-in-the-web-audio-api-a-spec-gap) | https://issues.chromium.org/issues/516995393 |
| Half speed after bfcache restore | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-575891839--the-worklet-clock-runs-at-half-speed-after-a-backforward-cache-restore) | https://issues.chromium.org/issues/575891839 |
| MIDI pages not cached | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-40635109--a-page-that-has-requested-midi-access-is-not-put-in-the-backforward-cache) | https://issues.chromium.org/issues/40635109 |
| Half rate after suspend/resume | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-560233271--worklet-playback-stays-at-half-rate-distorted-after-an-audiocontext-suspend--resume-that-follows-a-worklet-thread-stall) | https://issues.chromium.org/issues/560233271 · https://issues.chromium.org/issues/528653884 |
| Bluetooth `outputLatency` | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-388871416--outputlatency-reports-a-fixed-161-ms-for-a-bluetooth-headset-whose-real-extra-output-latency-is-200-to-280-ms) | https://issues.chromium.org/issues/388871416 |
| Zeros in `getUserMedia` input | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-40103985--a-render-thread-stall-leaves-zeros-in-getusermedia-input-the-sinks-fifo-underruns) | https://issues.chromium.org/issues/40103985 |
| `getOutputTimestamp()` wander | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-40726491--getoutputtimestamps-context--performance-relation-wanders-a-sawtooth-of-one-device-buffer-on-a-context-at-the-other-rate-than-the-devices-single-early-steps-at-the-devices-rate) | https://issues.chromium.org/issues/40726491 · https://issues.chromium.org/issues/40693959 · https://issues.chromium.org/issues/41399279 |
| Two channels for a mono track | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-589817009--40774165--a-mediastreamaudiosourcenode-delivers-two-channels-for-a-one-channel-track) | https://issues.chromium.org/issues/589817009 · https://issues.chromium.org/issues/40774165 |
| OPFS flush / quota sentinel | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-40909520--541725401--40068799--opfs-slow-flush-on-mac-and-a-quota-overrun-that-returns-a-sentinel) | https://issues.chromium.org/issues/40909520 · https://issues.chromium.org/issues/541725401 · https://issues.chromium.org/issues/40068799 |
| macOS Web MIDI on UMP | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-327611574--the-macos-web-midi-backend-was-rewritten-onto-coremidis-ump-api-and-the-legacy-path-is-gone) | https://issues.chromium.org/issues/327611574 |
| Other Chromium Web MIDI | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-web-midi--read-and-not-reaching-here) | https://issues.chromium.org/issues/566965142 · https://issues.chromium.org/issues/40411677 · https://issues.chromium.org/issues/352700376 |
| Firefox graph churn | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#firefox--graph-calls-queue-on-the-render-thread-which-renders-late-under-churn) | https://bugzilla.mozilla.org/show_bug.cgi?id=1945316 · https://bugzilla.mozilla.org/show_bug.cgi?id=2044891 · https://bugzilla.mozilla.org/show_bug.cgi?id=2044952 · https://bugzilla.mozilla.org/show_bug.cgi?id=2044896 |
| Firefox empty `inputs[0]` | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#firefox-1629478--inputs0-is-empty-for-the-first-process-calls-until-the-source-is-actively-processing-by-spec) | https://bugzilla.mozilla.org/show_bug.cgi?id=1629478 |
| Firefox promise order | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#firefox-2070740--suspend--resume--close-promise-settlement-can-get-out-of-order) | https://bugzilla.mozilla.org/show_bug.cgi?id=2070740 |
| Firefox OPFS | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#firefox-opfs--2076609-2072928-2072923-2060133) | https://bugzilla.mozilla.org/show_bug.cgi?id=2076609 · https://bugzilla.mozilla.org/show_bug.cgi?id=2072928 · https://bugzilla.mozilla.org/show_bug.cgi?id=2072923 · https://bugzilla.mozilla.org/show_bug.cgi?id=2060133 |
| Firefox `renderQuantumSize` | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#firefox-2034508--renderquantumsize-not-implemented) | https://bugzilla.mozilla.org/show_bug.cgi?id=2034508 |
| Firefox Web MIDI hot-plug | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#firefox-1798742--1802149--a-virtual-midi-device-switched-on-or-off-is-not-seen-until-the-browser-restarts-no-hot-plug) | https://bugzilla.mozilla.org/show_bug.cgi?id=1798742 · https://bugzilla.mozilla.org/show_bug.cgi?id=1802149 · https://bugzilla.mozilla.org/show_bug.cgi?id=1742635 |
| Safari Opus / iOS suspension | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#safari--decodeaudiodata-does-not-decode-ogg-opus-and-ios-re-suspends-the-audiocontext) | https://bugs.webkit.org/show_bug.cgi?id=327697 · https://bugs.webkit.org/show_bug.cgi?id=281566 (related: 202846, 263627, 274954, 276016, 240646, 206695, 276687, 232640, 291892) |
| Safari mono mic left only | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#webkit-259193--281978--a-mono-microphone-opened-without-echo-cancellation-arrives-as-two-channels-the-signal-on-the-left-only) | https://bugs.webkit.org/show_bug.cgi?id=259193 · https://bugs.webkit.org/show_bug.cgi?id=281978 |
| WebKit worklet heap leak | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#webkit-256023--a-worklets-thread-and-heap-outlive-the-page-so-reloads-leak-until-webassemblymemory-fails) | https://bugs.webkit.org/show_bug.cgi?id=256023 · https://bugs.webkit.org/show_bug.cgi?id=272813 |
| WebKit stale audio on resume | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#webkit-327552--previously-played-audio-is-heard-when-resuming-a-context-that-has-a-worklet) | https://bugs.webkit.org/show_bug.cgi?id=327552 |
| WebKit background-tab glitch | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#webkit-327275--a-background-tab-holding-a-web-audio-context-glitches-audio-system-wide-macos-27) | https://bugs.webkit.org/show_bug.cgi?id=327275 · https://bugs.webkit.org/show_bug.cgi?id=328063 · https://bugs.webkit.org/show_bug.cgi?id=319504 · https://bugs.webkit.org/show_bug.cgi?id=325501 |
| iOS crackle with echo cancellation | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#webkit-326286--ios-262-to-27-output-crackles-while-an-echo-cancelled-microphone-capture-is-open) | https://bugs.webkit.org/show_bug.cgi?id=326286 · https://bugs.webkit.org/show_bug.cgi?id=211959 · https://bugs.webkit.org/show_bug.cgi?id=210231 · https://bugs.webkit.org/show_bug.cgi?id=283037 |
| WebKit OPFS and workers | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#webkit-opfs-and-workers--326901--326345-293955-279739) | https://bugs.webkit.org/show_bug.cgi?id=326901 · https://bugs.webkit.org/show_bug.cgi?id=326345 · https://bugs.webkit.org/show_bug.cgi?id=293955 · https://bugs.webkit.org/show_bug.cgi?id=279739 · https://bugs.webkit.org/show_bug.cgi?id=328618 |
| Enhanced Security, no SAB | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#webkit-328462--enhanced-security-disables-sharedarraybuffer) | https://bugs.webkit.org/show_bug.cgi?id=328462 · https://bugs.webkit.org/show_bug.cgi?id=327924 |
| No Web MIDI in WebKit | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#webkit-107250--no-web-midi-api) | https://bugs.webkit.org/show_bug.cgi?id=107250 |
| Across vendors | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#across-vendors) | setSinkId: https://bugzilla.mozilla.org/show_bug.cgi?id=1942786 · https://bugs.webkit.org/show_bug.cgi?id=280303; worklet `performance.now()`: https://github.com/WebAudio/web-audio-api/issues/2413 · https://issues.chromium.org/issues/392542574 · https://bugzilla.mozilla.org/show_bug.cgi?id=2001624 · https://bugs.webkit.org/show_bug.cgi?id=326586 |
| Sync handle promise never settles | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chromium-598654578--createsyncaccesshandles-promise-does-not-settle-when-its-handle-is-collected-in-flight) | https://issues.chromium.org/issues/598654578 |
| Frames stop when hidden | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chrome--animation-frames-stop-for-a-hidden-document-and-a-fully-covered-window) | none (by design) |
| `outputLatency` steps | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chrome--on-a-context-resampled-to-the-device-the-reported-outputlatency-can-step-by-whole-milliseconds-mid-session) | none |
| Rate of the default output | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chrome--a-context-takes-the-rate-of-the-default-output-when-it-is-created-so-plugging-in-headphones-changes-the-next-page-loads-rate) | none (by design) |
| Per-node stream delay | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chrome--each-mediastreamaudiosourcenode-delivers-its-stream-with-a-delay-of-its-own) | none |
| Destination stream re-timed | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chrome--a-mediastreamaudiodestinationnode-stream-is-re-timed-once-every-source-feeding-it-has-ended) | none |
| Cross-context fake mic silent | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#a-mediastreamaudiodestinationnode-stream-from-another-audiocontext-reads-silent-when-captured) | none |
| Round trip after suspend | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#chrome--after-an-audiocontext-suspend--resume-the-physical-input-to-output-round-trip-is-about-42-ms-longer) | none |
| TypeScript DOM gaps | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#typescript--dom-lib-without-filesystemsyncaccesshandle-and-audioplaybackstats) | none |
| Playwright `--mute-audio` | [write-up](https://github.com/naomiaro/opendaw-test/blob/main/docs/known-vendor-issues.md#playwright--chromium-launches-with---mute-audio-so-a-real-device-spec-hears-only-the-room) | none (documented default) |
