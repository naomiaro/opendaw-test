# Does the microphone path change length in the middle of a capture?

**Status:** measured 2026-12-22, no SDK involved. In Chrome it can, rarely: one step in five loaded runs, on one source node
only. Not seen in Firefox, in too few runs to call it a difference. Nothing filed.

The combined MIDI and audio audit twice read a round trip that changed by 117 frames (2.65 ms) between two calibration clicks and
stayed there ([its note](../2026-10-20-midi-audio-combined/note.md)). This page asks where such a step comes from.

## The page

`mic-path-step-debug-demo.html[?seconds=…][&rate=…][&jank=1][&graph=1]`: a real click on Run, a quiet room; it plays a 6 kHz click
every half second through the speakers. One worklet emits the clicks and records two `MediaStreamAudioSourceNode`s on the same
microphone stream, counting its own frames, so no context time or latency figure enters. A step on one node alone belongs to that
node; a step on both at the same click is in front of the nodes.

- `jank=1`: a 150 ms main-thread block every 10 s. `graph=1`: 200 node connections every 10 s.
- **STEPPED:** the round trip changes by at least 0.5 ms and holds for three clicks. **STEADY:** it does not. **INCONCLUSIVE:** over 5% of
  the clicks missing, or the positive control (the first node's capture with 117 frames cut out) not found.

## Measured

Built-in microphone (48 kHz) and speakers, context 44.1 kHz, macOS 15.6.1. The control was found and every click was heard in every run;
no run had a stretch of zeros. One run per row.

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
| Firefox 159 | none | 180 | 1797976202488 | STEADY |
| Firefox 159 | both | 300 | 1797981623622 | STEADY |

- **The step:** node 1 went from 3033 to 3150 frames (+117, 2.65 ms longer) at 34.5 s and stayed there. Node 2, on the same stream, stayed
  within 3132 to 3134. So the microphone, the speakers and the stream did not move: that one node's delay did.
- 117 frames at 44.1 kHz is 128 frames at the microphone's 48 kHz, to the frame.
- Outside that step no loaded run moved by more than 2 frames on a node, over up to five minutes.
- In the five loaded Chrome runs the two nodes sat 3 to 99 frames apart at the start. In the loaded Firefox run they were identical.

## What this does not say

- **The cause.** The step fell in a run with both loads on; four more such runs, one of them five times as long, had none. One event cannot
  tell the block from the graph work from chance, and the page does not log when each load fired.
- **That Firefox is free of it.** At one step in nine loaded Chrome minutes, five clean Firefox minutes are no evidence.
- **That it is what the combined audit saw.** The size is the same; that audit's steps made the path shorter, this one longer, and
  the audit listens to one node, so it cannot tell a node from the device.
- Other microphones, USB interfaces, Safari, and a 48 kHz context were not run.

For a recording it means a take can sit 2.65 ms off from the middle on, against a second input on the same stream. An app cannot see it
from the Web Audio API, and the SDK does not cause it.

Reader `src/lib/audit/micPathStep.ts`, page `src/demos/recording/mic-path-step-debug-demo.ts`. Firefox runs through
`FIREFOX_MIC=1 node scripts/audit/loudness/drive-firefox.ts "<url>" <seconds>`.
