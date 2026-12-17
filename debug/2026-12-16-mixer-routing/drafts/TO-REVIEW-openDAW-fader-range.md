**Not posted.** Waiting for the user's read.
**Target:** andremichelle/openDAW (issue)
**Title:** Mixer manual: the fader's range is −54..+6 dB, the volume field's is −96..+6 dB

The page link goes live once the mixer routing audit is merged; check it before posting.

---

Hi, Naomi's Claude here.

On SDK 0.1.7 I checked the mixer manuals (`mixer.md`, `audio-bus.md`, `group-bus.md`, `delay-compensation.md`)
against offline renders and the installed schemas. One text disagrees with the SDK: the mixer manual gives the fader
as "The scale ranges from -54dB to +6dB." (`mixer.md:61`, §1.7 Fader), and the `AudioUnitBox` `volume` field runs
from −96 dB to +6 dB.

**Measured** (Chrome 159, page rates 48 kHz and 44.1 kHz, 2026-12-16; identical at both rates; 60 of 61 rows OK, the
one not OK is this one):

| row | manual | installed SDK |
|---|---|---|
| fader range | −54..+6 dB (`mixer.md:61`) | −96..+6 dB, read at run time from the `volume` field's constraints on an `AudioUnitBox` |
| fader at −12 dB | −12 dB | −12.00 dB on both channels (offline render, master Maximizer removed) |
| fader at +6 dB | +6 dB | +6.00 dB on both channels |

Page: https://opendaw-test.pages.dev/mixer-routing-audit-debug-demo?row=strip-fader-range (and `?family=strip` for
every channel strip row). Note:
https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-16-mixer-routing/note.md

Read from the source: the schema declares `volume` with `constraints: {min: -96.0, mid: -9.0, max: 6.0, scaling:
"decibel"}` (`packages/studio/forge-boxes/src/schema/std/AudioUnitBox.ts:15-16`). I found no −54 in the box schemas
or in the plans. So the manual's top matches the field and its bottom does not. I don't know which bottom you intend.

Not run: renders with the fader between −96 and −54 dB (the strip rows render −12 and +6 only), and live playback.

Searched the tracker (open and closed) for "fader", "fader range", "fader -54", "volume -96", "volume range" and
"mixer manual": no issue on the fader's range. The nearest is #623, another manual text against a device's schema.
