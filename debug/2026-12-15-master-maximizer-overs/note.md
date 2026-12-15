# The master Maximizer lets onsets over 0 dBFS through (look-ahead off as created)

**Status:** measured on SDK 0.1.4 (2026-12-15). **Not a defect, not filed.** The master Maximizer that `Project.new`
creates has its look-ahead switched off on purpose, and with look-ahead off the Maximizer's crate applies its gain
without the hard clamp and without the delay that lets the gain arrive before a peak. Overs at onsets are what that
mode does. Recorded in `docs/known-sdk-limitations.md` ("The master Maximizer as created is not a brick wall"). This
explains the overs read on the FX containers demo (`debug/2026-12-15-fx-containers/note.md`); the "+1.5 to +2.0 dBFS" figure first written there was a narrower, unrecorded window, superseded by the figures below.

## Repro page

`master-maximizer-overs-debug-demo.html` (`?rate=44100` for the other page rate). Unlisted. A real click on Run,
about 25 seconds, one run per load. The live arm plays the bursts aloud, the hot rows near full scale: turn the
output down. Verdict on `#verdict[data-verdict]`, with `data-offline-as-created-hot-db`, `data-live-as-created-hot-db`,
`data-offline-lookahead-hot-db`, `data-live-lookahead-hot-db`. Rows and readers: `src/lib/audit/masterMaximizerOvers.ts`
(tests beside it). The envelope goes to `.verify-output/master-maximizer-overs-<runToken>.json`.

One Tape plays a generated source: six 100 ms bursts of a 997 Hz sine at amplitude 1.0 (half a second apart from
0.25 s), then 0.8 s of the same sine (3.0 to 3.8 s). Each row sets the region's gain (+6 or −6 dB) and the master
Maximizer (as created, look-ahead switched on, removed) and reads the engine's main output twice: an offline render of
a copy (`renderOfflineSlice`, the Maximizer left in unless the row removes it), and the live engine, tapped on output 0
of the engine worklet (what goes to the destination) by a recorder worklet of the page's own that keeps every frame.
Per row: the overall sample peak, the peak in the first 10 ms of each burst, the peak in the sustain after its first
50 ms, and how long the first burst stays over 0 dBFS from its onset.

The outcome words say what was read, not a defect. OVERS-AS-CREATED: overs past the master as created (look-ahead
off) at the onsets in both arms, the sustain held under 0 dBFS, no over with look-ahead on. NO-OVERS: the master as
created keeps every peak at or under 0 dBFS (the SDK's default or the look-ahead-off mode changed). INCONCLUSIVE, HUNG
and THREW as on the other pages. Either outcome needs the controls: the two removed rows read +6 and −6 dBFS, the
−6 dBFS row through the Maximizer reads −6 (each within 0.25 dB), and every row was read at all.

SDK source read at the checkout pinned to `@opendaw/studio-sdk@0.1.4` (`dacf5d3a1`).

## What happens

The master Maximizer, as the SDK creates it, holds a sustained hot signal at −0.001 dBFS, but the first ~4.8 ms of every
onset pass at nearly their full level: a +6 dBFS burst comes out at +6.00 dBFS. Switched to look-ahead, the same device
keeps every sample at or under −0.001 dBFS. Nothing after the Maximizer adds gain: with it removed the output reads the
source's level exactly.

## Measured

Chrome 159 (Playwright), macOS, the default output (MacBook Pro Speakers) at 48 kHz during both runs (not the 44.1 kHz
the root CLAUDE.md asks between sessions; the page's figures are taken before the destination, in floats, so the device
rate does not enter them). Page rate = context rate in each run. One run per rate, both read OVERS-AS-CREATED (the page then wrote BUG PRESENT, renamed since, same judge), offline
and live identical to the fourth decimal.

| row | arm | 48 kHz overall / onsets / sustain (dBFS) | over 0 dBFS, first burst | 44.1 kHz overall / onsets / sustain | over, first burst |
| --- | --- | --- | --- | --- | --- |
| −6 dBFS, as created | offline, live | −6.0010 / −6.0010 / −6.0010 | 0 ms | −6.0010 / −6.0010 / −6.0010 | 0 ms |
| +6 dBFS, as created | offline, live | **+5.9981 / +5.9981 / −0.0010** | **4.79 ms** | **+5.9978 / +5.9978 / −0.0010** | **4.79 ms** |
| +6 dBFS, look-ahead on | offline, live | −0.0010 / −0.0010 / −0.0010 | 0 ms | −0.0010 / −0.0010 / −0.0010 | 0 ms |
| +6 dBFS, removed (control) | offline, live | +6.0000 / +6.0000 / +6.0000 | 100 ms (whole burst) | +6.0000 / +6.0000 / +6.0000 | 100 ms |
| −6 dBFS, removed (control) | offline, live | −6.0000 / −6.0000 / −6.0000 | 0 ms | −6.0000 / −6.0000 / −6.0000 | 0 ms |

Footing read off the project before the run, both rates: one Maximizer on the master, look-ahead `false`, threshold
0 dB, master volume 0 dB, panning 0, metronome off. The live look-ahead row came out 240 frames (48 kHz) / 221 frames
(44.1 kHz, plus a 128-frame start offset) later than the others, the look-ahead's latency; the offline render shows no
such offset (the renderer compensates it, not looked into further).

**On the FX containers demo itself** (a console probe, not kept: `AudioNode.prototype.connect` patched before load to
tee output 0 of the engine worklet into a channel splitter and two 32768-frame analysers, read every 100 ms and
max-held, so no sample is missed; the project taken from the React fiber), Frequency Split tab, Playwright Chrome,
48 kHz, three spans of 25 s each, the read reset 1.5 s after each switch so no earlier sample is in the window:

| master Maximizer | L / R peak |
| --- | --- |
| as created (look-ahead off) | +4.50 / +4.65 dBFS (a first, shorter span: +4.96 / +5.03) |
| look-ahead switched on | −0.001 / −0.001 dBFS |
| back to off | +4.50 / +4.65 dBFS |

So the demo's overs are this behaviour. The figure differs from the earlier "+1.5 to +2.0 dBFS" of the demo's
verification; that probe's read windows are not recorded, and the peak depends on which onsets a window catches.
A first attempt here reset the max 0.5 s after the switch, inside the analyser's 0.68 s window, and read +1.8 dBFS
"with look-ahead on" from samples before the switch; the table above is the corrected read.

## Not measured

- The Stereo Split tab's +0.45 dBFS was not re-measured; it is put down to the same mechanism by reading only.
- Firefox and Safari: not run. The figures are the engine's own samples, so the browser should not enter them.
- Inter-sample (true) peaks: not looked at; everything here is sample peak.
- Thresholds other than 0 dB: not run.

## Mechanism (read from the source, `@opendaw/studio-sdk@0.1.4`)

- `ProjectSkeleton` creates the output Maximizer with look-ahead off:
  `DeviceFields.typed(box, "lookahead", BooleanField).setValue(false)`
  (`packages/studio/adapters/src/project/ProjectSkeleton.ts:68-74`). It has been off since the master compressor was
  replaced by the Maximizer (`21716c1d3`, "replace master compressor with maximizer", `box.lookahead.setValue(false)`).
- The crate's header opens by calling the device "a brick-wall limiter with automatic makeup gain"
  (`crates/stock-devices/device-maximizer/src/lib.rs:1`), and then says what each mode does: "With look-ahead on, the signal is delayed by the look-ahead window (so
  reduction lands before the transient) and the output is hard-clamped; with it off, the gain is applied directly"
  (`crates/stock-devices/device-maximizer/src/lib.rs:4-5`). Line 1 reads as a ceiling; lines 4-5 limit the clamp
  to look-ahead on. The not-a-defect reading rests on lines 4-5 and on the master's mode being set explicitly; the
  user decides with both in view.
- Per sample, the envelope jumps to the held peak at once (`lib.rs:212-217`), but the reduction in dB passes through
  three moving averages (`lib.rs:220-222`), each a third of the 5 ms look-ahead long (`lib.rs:37`, `45`, `158-161`), so
  the reduction reaches its full depth about 5 ms after a peak. With look-ahead on, the signal is read 5 ms late from
  the ring, so the full reduction meets it, and the result is clamped to ±1 (`lib.rs:233-234`). With look-ahead off the
  current sample gets the reduction as it stands (`lib.rs:231-232`), unclamped; the output is the crossfade of the two
  by the look-ahead mix (`lib.rs:240-241`). Hence the 4.79 ms over at an onset and the full +6 dB on its first cycle.
- The headroom: `MAGIC_HEADROOM = -1e-3` dB (`lib.rs:38`, applied at `lib.rs:183`, `226-227`): −0.0010 dBFS on every
  held row, measured.
- Nothing after the master chain adds gain: the master's strip follows its effects (`crates/engine/src/audio_unit/wiring.rs:157-176`,
  the strip output is `output_bus`), its gains are `(1 − max(pan, 0)) · gain` and `(1 + min(pan, 0)) · gain`
  (`crates/engine-env/src/channel_strip.rs:120-121`, unity at 0 dB and centre), and `render` adds `output_bus` and the
  metronome into the output (`crates/engine/src/lib.rs:2312-2343`); the metronome is off by default. Measured: the
  removed rows read the source exactly.

## After a change upstream

If the SDK created the master with look-ahead on, or clamped in the look-ahead-off mode, the page reads NO-OVERS (the
as-created hot row at or under 0 dBFS in both arms).

## Upstream search (2026-12-15)

`gh search issues maximizer --repo andremichelle/openDAW`: #482 (look-ahead delay compensation), #303 (threshold
mapping), #605, #530, #537; none about overs. Upstream `plans/` (grep "maximizer"): `delay-compensation.md` (look-ahead
latency), `wasm-audio/diary.md` (a voice spike "which the master Maximizer clamped"); nothing states the master's mode
or its overs.

## Fix ideas (internal, not for an issue)

- A page that needs a ceiling at 0 dBFS (a demo whose recipe drives the master hot, an export meant to be
  distributed) switches the master Maximizer's look-ahead on (`DeviceFields.typed(box, "lookahead", BooleanField)`),
  paying 5 ms of latency, or lowers its own levels. The FX containers demo keeps its levels: the overs are short and
  the page is about the containers.
