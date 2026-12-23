# Does the microphone path change length in the middle of a capture?

**Status:** measured 2026-12-22, no SDK involved. In Chrome it can, rarely: one lasting step in six loaded runs, on one source node
only. The same one-block changes were then provoked on purpose, and they come from the buffer behind each source node, the one in
[Chromium 40103985](https://issues.chromium.org/issues/40103985). A silent page without a microphone shows it to the frame, a lasting
step without any stall included. Posted there as [comment #57](https://issues.chromium.org/issues/40103985#comment57).

The combined MIDI and audio audit twice read a round trip that changed by 117 frames (2.65 ms) between two calibration clicks and
stayed there ([its note](../2026-10-20-midi-audio-combined/note.md)). This page asks where such a step comes from.

## The page

`mic-path-step-debug-demo.html[?seconds=…][&rate=…][&jank=1][&graph=1]`: a real click on Run, a quiet room; it plays a 6 kHz click
every half second through the speakers. One worklet emits the clicks and records two `MediaStreamAudioSourceNode`s on the same
microphone stream, counting its own frames, so no context time or latency figure enters. A step on one node alone belongs to that
node; a step on both at the same click is in front of the nodes.

- `jank=1`: a 150 ms main-thread block every 10 s. `graph=1`: 200 node connections every 10 s.
- `stallMs=…&stallEvery=…`: a busy loop on the audio thread, every 5 s unless set.
- **STEPPED:** the round trip changes by at least 0.5 ms and holds for three clicks. **STEADY:** it does not. **INCONCLUSIVE:** over 5% of
  the clicks missing, or the positive control (the first node's capture with 117 frames cut out) not found.

## Measured

Built-in microphone (48 kHz) and speakers, context 44.1 kHz, macOS 15.6.1. The control was found and every click was heard in every run.
One run per row. All but 1797983036885 counted only zero runs of 64 frames and more, and had none; a missing block is shorter than that
(next section). That run counts from 16, logs audio-thread gaps and keeps the audio round a step: no gap, and no zeros after the start.

| Browser | Load | Seconds | Run | Verdict |
|---|---|---|---|---|
| Chrome 159 | none | 20 | 1797975937034 | STEADY |
| Chrome 159 | none | 180 | 1797976002777 | STEADY |
| Chrome 159 | block | 60 | 1797976732988 | STEADY |
| Chrome 159 | graph | 60 | 1797976803709 | STEADY |
| Chrome 159 | both | 60 | 1797976652139 | **STEPPED** |
| Chrome 159 | both | 60 | 1797976902661 | STEADY |
| Chrome 159 | both | 60 | 1797980824086 | STEADY |
| Chrome 159 | both | 60 | 1797980896459 | STEADY |
| Chrome 159 | both | 300 | 1797980979749 | STEADY |
| Chrome 159 | both | 300 | 1797983036885 | STEADY |
| Firefox 159 | none | 180 | 1797976202488 | STEADY |
| Firefox 159 | both | 300 | 1797981623622 | STEADY |

- **The step:** node 1 went from 3033 to 3150 frames (+117, 2.65 ms longer) at 34.5 s and stayed there. Node 2, on the same stream, stayed
  within 3132 to 3134. So the microphone, the speakers and the stream did not move: that one node's delay did.
- 117 frames at 44.1 kHz is 128 frames at the microphone's 48 kHz, to the frame.
- Outside that step no loaded run moved by more than 2 frames on a node, over up to five minutes.
- In the six runs with both loads the two nodes sat 3 to 99 frames apart at the start. In the loaded Firefox run they were identical.

## The buffer behind it

Each source node has its own buffer between the microphone and the audio graph (read in Chromium's `main`,
`modules/mediastream/webaudio_media_stream_audio_sink.cc`, 2026-12-22, `OnData` and `ProvideInput`). When it is full, a whole incoming block is dropped, and the path gets one block shorter. When it is empty, a block of silence is played, and the path
gets one block longer. A block is 128 frames at the microphone's 48 kHz: 117.6 frames at 44.1 kHz.

Stalling the audio thread on purpose, Chrome 159, idle page but for the last row:

| Stall | Every | Seconds | Run | Zero runs after a stall, node 1 / 2 | Round trip |
|---|---|---|---|---|---|
| 20 ms | 5 s | 60 | 1797982651314 | none | steady |
| 40 ms | 5 s | 60 | 1797982574804 | none | steady |
| 43 ms, with block and graph | 1.7 s | 40 | 1797982951926 | none | steady |
| 47 ms | 1.7 s | 40 | 1797982900189 | 25 / 26 | node 2: 3141 → 3023 → 3141 frames, twice; node 1 steady |
| 55 ms | 5 s | 60 | 1797982810750 | 32 / 32 | steady |
| 80 ms | 5 s | 60 | 1797982738776 | 30 / 30 | steady |

- **One missing block reads as 59 or 60 exact zeros,** not 117: the resampler smears its edges. The first runs above looked for 64, so they
  could not have seen one.
- **Drop and silence are two events, and between them the path is one block off.** At 47 ms, node 2 lost a block at the 34.46 s stall and
  its silence came at 34.63 s; the click at 34.5 s arrived 118 frames early and the next one was back in place. The same at 42.95 s and 43.16 s.
  Node 1's silence came at 34.53 s, before its click arrived, so it reads steady.
- After every provoked stall the path returned to its length. A step that lasts needs one of the two without the other; it was not
  provoked.
- The step rule asks for three clicks, so the 47 ms run's verdict is STEADY; its changes are read from the single arrivals.
- The page was covered by another window from 20 s on in the runs of 80, 55, 47 and 43 ms. The audio thread's log shows no gap but the
  planned ones.

## To the frame, without a microphone

`stream-source-fifo-debug-demo.html[?stallMs=…][&rate=…][&seconds=…]`: a real click on Run, silent, 20 s. One context plays a ramp whose
sample value is its own position into a `MediaStreamAudioDestinationNode`; two source nodes in another context read the stream and log
every change of "position minus frame". That context's audio thread is stalled every 1.5 s. The first four rows are from before the second
node was given its later start (both nodes started together, first stall at 2 s, and read the same).

| Browser | Rate | Stall | Runs | Before the first stall | After it |
|---|---|---|---|---|---|
| Chrome 159 | 48000 | 0 | 1797983954111 | 480 zeros at 0.505 s, +480 frames, lasting | nothing |
| Chrome 159 | 44100 | 0 | 1797983905376 | 441 zeros at 0.039 s, +441 frames, lasting | nothing |
| Chrome 159 | 48000 | 80 ms | 1797983880986 | 480 zeros at 0.505 s, +480 frames | 960 zeros at each stall, delay −480 or 0; later 480 zeros, +480 |
| Chrome 159 | 44100 | 80 ms | 1797983929856 | nothing | 882 zeros at each stall, or 441 (−441) and 441 (+441) |
| Firefox 159 | 48000 | 0, 80 ms | 1797984000870, 1797983978486 | nothing | nothing |
| Chrome 159, node 2 a second later | 48000 | 0 | 1797984062387 | node 1: 480 zeros at 0.505 s, +480, lasting; node 2: nothing | nothing |
| Chrome 159, node 2 a second later | 48000 | 80 ms | 1797984086791 | node 1: 480 zeros at 0.155 s; node 2: nothing | the nodes lose different amounts at different times |

- **A lasting step needs no stall:** one block of silence early in a node's life, and the rest of the run is 10 ms later. This is the shape of the
  441-frame step the recording campaign saw in a node's first second.
- **It is the node's:** node 2 read the same stream through node 1's step without one.
- A generated stream comes in 10 ms blocks (480 or 441 frames), the built-in microphone in 128-frame blocks, which is why the sizes differ.
- At 48 kHz the step came in every run, at 0.505 s or 0.155 s; at 44.1 kHz in one of two.
- `repro-snippet.js` is the one-node version for a console (its run with no stall: one line, 480 zeros at 0.155 s).

## What this does not say

- **What set off the lasting step.** Its run had no audio-thread log and kept no audio, so the missing or added block itself was not seen.
- **That Firefox is free of it.** At one step in fourteen Chrome minutes under both loads, five clean Firefox minutes are no evidence.
- **That it is what the combined audit saw.** Size and both directions fit, but that audit listens to one node, so it cannot tell a
  node from the device.
- Other microphones, USB interfaces, Safari, and a 48 kHz context were not run.

For a recording it means a take can sit 2.65 ms off from the middle on, against a second input on the same stream. An app cannot see it
from the Web Audio API, and the SDK does not cause it.

Reader `src/lib/audit/micPathStep.ts`, page `src/demos/recording/mic-path-step-debug-demo.ts`. Firefox runs through
`FIREFOX_MIC=1 node scripts/audit/loudness/drive-firefox.ts "<url>" <seconds>`.
