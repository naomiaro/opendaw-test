# openDrum Clap: the room's band does not follow the key as Tone does

**Status:** SDK `@opendaw/studio-sdk@0.1.8`; the page is built, **not yet run**. Not filed. Draft, NOT READY until the
page has run: [`drafts/TO-REVIEW-openDAW-clap-room-ignores-key.md`](./drafts/TO-REVIEW-openDAW-clap-room-ignores-key.md).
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
Tone 1000 within 3 semitones (the band reader follows a band that Tone moves); every room stands over −70 dBFS.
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

**Not yet run.** URLs, a real click on Run each, a fresh load each:

- `https://localhost:5180/instrument-claims-debug-demo.html?row=clap-room`
- `https://localhost:5180/instrument-claims-debug-demo.html?row=clap-room&rate=44100`

(`?row=all` runs this row and `cubed-env-mod` in one load.)

What a model predicts (white noise through two Cytomic SVFs as `clap.rs:229-230`, an approximate room envelope, read
with the page's `readRoom`; not a render): key 48 against Tone 500, room centroid +8.2 st, level −4.4 dB; key 72 against
Tone 2000, −6.3 st, +0.7 dB; Tone 500 and Tone 2000 against Tone 1000, −13.1 and +11.2 st (44.1 kHz within 0.15 st
of these).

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
