# A sounding region does not take up an edit of its source position (`waveformOffset`, a Signalsmith warp marker) until the next jump

**Status:** measured on SDK 0.1.10, 2026-12-22. Filed as [openDAW#656](https://github.com/andremichelle/openDAW/issues/656); as posted in `drafts/posted-openDAW-656-live-source-position-edit.md`.
Found by the [live edit parity audit](../2026-12-22-live-edit-parity/note.md).

## The page

`source-position-edit-debug-demo.html`, then `?rate=44100`: a real click on Run once "Ready" shows, a few seconds, offline
and silent, Chrome only. The sample is a sweep rising by 1000 Hz a second, so the pitch heard names the sample second being
read. Each row edits that place 375 quanta into playback and jumps the transport at quantum 1875. `#verdict[data-verdict]`
reads BUG PRESENT, FIXED, INCONCLUSIVE or THREW.

## What happens

While a region plays without a play mode or with Signalsmith, writing its `waveformOffset` changes nothing one can hear: the engine
reads on from the old place. Moving a warp marker under Signalsmith changes the speed but not the place, so playback stays off by
what the marker moved at that moment. After a transport jump the new place is read. A project that held the same edit before the
engine booted plays the new place from the start, so an export differs from what was heard.

Varispeed and time stretch follow the same edits while playing, and so does an edit of `loopOffset` in either affected mode.

## Measured

Chrome 159, macOS 15.6.1, two runs per rate with identical readings: 1797980552067 and 1797981523324 (48 kHz), 1797980566582 and
1797981537820 (44.1 kHz). Sample
seconds heard at 48 kHz, the edit at 1.00 s and the jump at 5.00 s to song second 2:

| play mode | edit | | 0.80 s | 1.30 s | 1.50 s | 1.70 s | 5.30 s | 5.70 s |
|---|---|---|---|---|---|---|---|---|
| none | `waveformOffset` 0 → 0.6 s | expected | 0.80 | 1.90 | 2.10 | 2.30 | 2.90 | 3.30 |
| | | **heard** | 0.80 | **1.30** | **1.50** | **1.70** | 2.90 | 3.30 |
| Signalsmith | `waveformOffset` 0 → 0.6 s | **heard** | 0.80 | **1.30** | **1.50** | **1.70** | 2.90 | 3.30 |
| Signalsmith | marker at 2 s: sample second 2 → 2.5 | expected | 0.80 | 1.63 | 1.88 | 2.13 | 2.73 | 3.03 |
| | | **heard** | 0.80 | **1.37** | **1.61** | **1.86** | 2.71 | 3.02 |
| varispeed (control) | `waveformOffset` 0 → 0.6 s | heard | 0.80 | 1.90 | 2.10 | 2.30 | 2.90 | 3.30 |
| varispeed (control) | the same marker | heard | 0.80 | 1.63 | 1.88 | 2.13 | 2.73 | 3.03 |
| time stretch (control) | `waveformOffset` 0 → 0.6 s | heard | 0.80 | 1.90 | 2.10 | 2.30 | 2.90 | 3.30 |
| none (control) | `loopOffset` 0 → 0.5 s | heard | 0.80 | 1.80 | 2.00 | 2.20 | 2.80 | 3.20 |
| Signalsmith (control) | `loopOffset` 0 → 0.5 s | heard | 0.80 | 1.80 | 2.00 | 2.20 | 2.80 | 3.20 |

44.1 kHz reads the same outcomes in all eight rows. In every row the project that held the edit from the start reads the
expected place at every point after 1 s. A row counts as "reads on" only when the live render was right before the edit, went on from
the old place after it (within 30 ms, and up to one 4096-frame stretcher block for a change of speed) and is right after the jump.

## Not measured

- A loop wrap, the region's own end, and a Stop and Play as the event that brings the new place in: read from the source only.
- A region in the Seconds time base; audio clips; a browser other than Chrome; a live (not offline) `AudioContext`. The engine is the
  shipped worklet, but it ran on an `OfflineAudioContext`.
- `AudioRegionBoxAdapter.moveContentStart`, which writes `waveformOffset` on a Seconds region together with the position.

## Mechanism (read from the source, openDAW at the 0.1.10 tag)

`crates/engine/src/audio_region_player.rs`:

- No play mode, `:857-867`: the read position is carried from block to block while the block is not discontinuous, the pulses are
  contiguous and the loop cycle's `raw_start` is unchanged. `waveform_offset` enters only when one of those fails.
- Signalsmith, `:567-578`: the stream is put at `source_pos` only on region entry, a discontinuous block or a changed `raw_start`. The
  speed is passed on every block, so a moved marker changes the speed at once.
- An edit of `loopOffset` changes `raw_start`, one of the conditions above; the controls that follow it fit that.
- Varispeed computes the read position from the warp markers and `waveform_offset` on every block, `:869-878`.

The comment at `:849-853` states the carried position as the intent, so a tempo ramp cannot make the read rate jitter. An edit of the
offset is not mentioned there.

## After a fix

The page reads FIXED, and the audit's status line names its three rows under "no longer reproducing": drop their `knownFinding` and
change the audit's expected counts to `85,0,0,0`.

## Fix ideas (internal, never in the issue)

Keep the `waveform_offset` (and for Signalsmith the warp markers) the carried position was reckoned with, and reseat with the
existing jump crossfade when they change.
