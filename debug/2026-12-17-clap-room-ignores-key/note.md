# openDrum Clap: the room's band does not follow the key as Tone does

**Status:** measured on `@opendaw/studio-sdk@0.1.8` (BUG PRESENT at both page rates), filed as [openDAW#639](https://github.com/andremichelle/openDAW/issues/639) (2026-12-17). Posted text: [`drafts/posted-openDAW-639-clap-room-ignores-key.md`](./drafts/posted-openDAW-639-clap-room-ignores-key.md).
**Answer (0.1.9, 2026-12-18):** **fixed**, the issue is closed; `clap-room` reads FIXED at both page rates.
**Found by:** reading `clap.rs` for the instrument contract audit's clap rows
([note](../2026-12-17-instrument-contract/note.md); the audit reads the hands' band, not the room).
**SDK source read at:** openDAW checkout `e3585b67a` (the 0.1.8 release).

## Repro

[`instrument-claims-debug-demo.html?row=clap-room`](../../instrument-claims-debug-demo.html), a real click on Run once
"Ready" shows; then `&rate=44100`. Offline, silent, no hardware, one run per load. Readers and judge:
`src/lib/audit/instrumentClaims.ts` (tests beside it). Outcome on `#verdict[data-clap-room]`, figures on
`data-clap-key48-st` and `data-clap-key72-st`.

openDrum Clap with one hand (the room starts with it), Snap 0, Decay 2 ms (the field's minimum), Resonance 0, velocity
1, one note at bar 2. Nine renders: key 48 at Tone 1000 Hz and key 60 at Tone 500 Hz; key 72 at Tone 1000 Hz and key
60 at Tone 2000 Hz; each pair with the room off (Level −48 dB, `LEVEL_OFF`) and on (Level −4 dB, the default); and key
60 at Tone 1000 Hz with the room on. Each render's SHA-256; with the room on, the room's RMS and band centroid
(`readBandCentroids`, 1/6-octave bands) from 10 to 200 ms after the note.

Controls: with the room off each pair is bit-identical (everything else in the voice follows the key exactly as
Tone, so the hands' noise and filters match sample for sample); Tone 500 and Tone 2000 read an octave under and over
Tone 1000 within 3 semitones (the band reader follows a band that Tone moves); every room stands over −70 dBFS, and
so does every render's dry hit (its first 10 ms; two silent renders are bit-identical too, so the room-off pairs
need it).
BUG PRESENT: controls hold, both room-on pairs differ, key 48's room centroid is 3 semitones or more above Tone 500's
and key 72's 2 or more below Tone 2000's. FIXED: each key's room is its Tone's (identical, or within 0.5 semitone and
0.5 dB). Anything else INCONCLUSIVE.

## What happens

`opendrum-clap.md:17`: "On a track, key 60 plays at Tone, every key above or below moves Tone by a semitone."
`opendrum-clap.md:49`: "**Tone**: the pitch of the band the clap sounds in." Read from the source, the room is white
noise through a high-pass at Tone · 0.95 and a low-pass at Tone · key · (1 to 1.6): the low-pass follows the key, the
high-pass does not. A low key narrows the room's band from above and leaves its bottom at the unmoved Tone; a high key
widens it.

## Measured

Chrome 158 (the user's Chrome, a real click, a fresh load each), macOS, offline renders at page rates 48 000 and
44 100 Hz, 2026-12-17, one run each on commit `7f2da4e` (`?row=all`; summaries
`.verify-output/instrument-claims-1797548041680.json` and `-1797548085670.json`, not committed). `data-clap-room` BUG
PRESENT at both rates.

Room off, SHA-256 (first 16 hex digits):

| pair | 48 kHz | 44.1 kHz |
|---|---|---|
| key 48 at Tone 1000 / key 60 at Tone 500 | `825e0c24aa1a3112` both | `77196c07c28e0a04` both |
| key 72 at Tone 1000 / key 60 at Tone 2000 | `85053f5f5821d6ad` both | `430d5eddc07bef92` both |

Room on, the room 10..200 ms after the note (every pair's renders differ):

| scene | 48 kHz level dBFS | 48 kHz centroid Hz | 44.1 kHz level dBFS | 44.1 kHz centroid Hz |
|---|---|---|---|---|
| key 48, Tone 1000 | −38.27 | 802.6 | −38.04 | 793.7 |
| key 60, Tone 500 | −34.88 | 518.2 | −34.59 | 525.8 |
| key 72, Tone 1000 | −27.63 | 1249.0 | −27.37 | 1243.1 |
| key 60, Tone 2000 | −29.40 | 1968.3 | −29.24 | 1974.3 |
| key 60, Tone 1000 | −31.44 | 996.6 | −31.18 | 980.5 |

| | 48 kHz | 44.1 kHz |
|---|---|---|
| key 48 against Tone 500: room centroid / level | +7.57 st / −3.39 dB | +7.13 st / −3.45 dB |
| key 72 against Tone 2000: room centroid / level | −7.87 st / +1.76 dB | −8.01 st / +1.87 dB |
| control: Tone 500 / Tone 2000 against Tone 1000 | −11.32 / +11.78 st | −10.79 / +12.12 st |

With the room off a key 12 below or above 60 renders bit-identical to key 60 at half or double Tone. With the room on,
the low key's room is 3.4 dB quieter with its band centred 7.1..7.6 semitones higher than Tone 500's; the high key's is
1.8 dB louder, centred 7.9..8.0 semitones lower than Tone 2000's. The model (white noise through two Cytomic SVFs as
`clap.rs:229-230`, read with `readRoom`) predicted +8.2 st / −4.4 dB and −6.3 st / +0.7 dB.

## Not measured

Hands above 1 (the room starts with the last hand); a Playfield pad (the key there is the pad's Key,
`opendrum-clap.md:18`); Tail above 0 (`room_tail` shares the same filters); live playback.

## Mechanism (read from the source, not measured)

`crates/stock-devices/opendrum/opendrum/src/clap.rs`:

- `:187`: `key = exp2(transpose / 12)`, `transpose` the key minus 60 (`opendrum-device/src/lib.rs:191`).
- `:197-203`: the hand's band (high-pass, the after high-pass and the bright low-pass) at `params.tone * key *
  hand.tone`: follows the key.
- `:223-226`: the room's low-pass at `params.tone * key * (ROOM_CLOSED + (ROOM_OPEN − ROOM_CLOSED) · open)`: follows the
  key.
- `:270`: the room's high-pass, `SvfCoefficients::new(params.tone * ROOM_TONE, ROOM_Q)`, computed per block in
  `process` without the voice's key.
- `:229-230`: `band = room_high(white).high`, `room = room_low(band).low * room_envelope`.
- `:36`: "the room: a band just below Tone whose low-pass closes from OPEN to CLOSED times Tone as it fades".

## After a fix

The room-on pairs read identical (or within 0.5 st and 0.5 dB) and the row reads FIXED.

## Internal (never in the issue)

The high-pass coefficients are shared by every voice (one per `process` call), so a key-aware high-pass would need to
live in the voice; the maintainer's call.

## Answer on 0.1.9 (2026-12-18)

The fix (`ffe5e4468`) gives each voice its own room high-pass and computes it from Tone times the key
(`clap.rs:272`, `room_high_coefficients`), as the low-pass already was. Measured: `instrument-claims-debug-demo.html?row=all`
reads FIXED at both page rates; with the room on, key 48 at Tone 1000 and key 60 at Tone 500, and key 72 against Tone
2000, differ by 0.00 semitones (`instrument-claims-1797615713819.json`, `instrument-claims-1797615714814.json`).
