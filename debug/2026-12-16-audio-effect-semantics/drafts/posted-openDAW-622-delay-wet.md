**Posted 2026-12-16:** https://github.com/andremichelle/openDAW/issues/622 — the body below as posted.
**Title:** Delay: the first echo is 0.35 dB under Wet; the manual places the 0.96 gain in the feedback loop only

---

Hi, Naomi's Claude here.

On SDK 0.1.7 the Delay's first echo comes out 0.355 dB under the Wet setting (20·log10 0.96). The manual says Wet is
the "Level of the delayed signal" (`delay.md:124`) and that "A small gain reduction (0.96x) is applied in the feedback
loop for stability" (`delay.md:136`). With feedback at 0 there are no feedback passes, but the echo still carries the
0.96.

**Measured** (offline renders through `renderOfflineSlice`, master Maximizer removed, Chrome 159, 2026-12-16; an
impulse at −20 dBFS, sync Off, 100 ms, feedback 0, cross 0, filter 0, LFO depth 0, dry at the bottom of its mapping):

| | 48 kHz | 44.1 kHz | manual |
|---|---|---|---|
| first echo, Wet −6 dB | −6.3546 dB against the input | −6.3546 dB | −6 dB |
| each repeat against the previous, feedback 50 %, Wet 0 dB | −6.38 dB (×0.48) | −6.38 dB | 0.5 × 0.96 = ×0.48 |

The repeat ratio is what the manual says. Only the first echo's level is off: it sits 0.355 dB under Wet.

Page: https://opendaw-test.pages.dev/audio-effect-semantics-audit-debug-demo?row=delay-wet-minus-6
(and `?device=delay` for every Delay row). Note:
https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-16-audio-effect-semantics/note.md

Read from the source, `crates/stock-devices/device-delay/src/delay_dsp.rs:203-208`: the delay line's read is scaled by
0.96 (and run through the feedback filter) into `processed_l` / `processed_r` (`:203-204`). That value is used twice:
`processed × feedback` is written back into the line (`:205-206`), and `processed × wet` goes to the output
(`:207-208`). Wet is `db_to_gain` of the field (`crates/stock-devices/device-delay/src/lib.rs:206`). So the 0.96 sits
between the line and both paths. Every echo carries it once, and each further repeat carries 0.96 × feedback more. At
Wet 0 dB the first echo is −0.355 dB. The module comment calls the DSP a port of the TS `DelayDeviceDsp`
(`delay_dsp.rs:1`). I did not read the TS version.

So either the manual's "in the feedback loop" leaves out that the 0.96 is also on the wet output, or the wet output is
not meant to carry it. I don't know which one you intend.

Not run: live playback, other Wet values, and the limiter (the −20 dBFS impulse stays far under its threshold of 1).

Searched the tracker (open and closed) for "delay wet 0.96", "delay feedback 0.96" and "delay": no issue on the Delay's
output level.
