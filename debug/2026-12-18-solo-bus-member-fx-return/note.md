# A soloed bus does not keep its members' FX returns

**Status:** answered in 0.1.10 (`2ff444681`): a soloed bus keeps its members' FX returns, and the manual says so. Measured 2026-12-21; see "Answered in 0.1.10". Was measured on SDK 0.1.9. A question, not a clear defect: the manual states the rule for a soloed track only. Filed
2026-12-18: [openDAW#643](https://github.com/andremichelle/openDAW/issues/643) ([as posted](./drafts/posted-openDAW-643-solo-bus-member-fx-return.md)).

## Repro

`mixer-routing-audit-debug-demo.html?row=solo-bus-drops-member-fx-return` (then `&rate=44100`): a real click on Run audit once
"Ready" shows; offline, silent, no hardware. Source read at the 0.1.9 tag.

## What happens

A track routed into a group bus, with a send to an FX bus that goes to the master. Solo the track: its return stays (openDAW#625). Solo the group: the
track stays audible through the group, its return goes silent.

## Measured (2026-12-18, Chrome 159 through Playwright, page rates 48 and 44.1 kHz)

A (440 Hz) into bus G with a Post send to an FX bus, B (660 Hz) to the master. G is at 0 dB, the FX bus
at −6 dB to the master, neither has effects, so the level that is left names its path.

| scene | A | B |
|---|---|---|
| nothing soloed | +3.53 dB (through G and through the FX bus) | 0.00 dB |
| G soloed | **0.00 dB** (through G; the FX path alone would read −6) | −331 dBFS (−216 at 44.1 kHz) |

Summaries `mixer-routing-summary-1797621247898.json` (48 kHz), `mixer-routing-summary-1797621248907.json` (44.1 kHz). For a soloed track the
row `solo-sender-keeps-fx-return` reads its return at 0 dB.

## Not measured

Live playback and toggling solo while playing; Sinks on a member; Pre sends; members two buses deep.

## Mechanism (read from the source)

`crates/engine/src/audio_unit/mod.rs` `update_solo`: the output walk starts at the soloed units only (`:943-944`) and keeps
their outputs, Sinks and sends (`:950-951`). The input walk from a soloed bus marks its feeders audible (`:975-979`) and
continues to THEIR feeders, not to what they send to. The SDK's `Mixer` walks the same way
(`packages/studio/core/src/Mixer.ts:107-139`).

## After a change

If members are meant to keep their returns, the row's main render reads A at +3.53 dB and the row `differs`: rewrite it to
the new rule.

## Fix idea (internal, not for the issue)

Start the output walk also at the units the input walk keeps.

## Answered in 0.1.10

`2ff444681`: the members of a soloed bus (routed into it, at any depth) start the output walk like a soloed unit, in the
engine (`update_solo`) and in the main-thread `Mixer`. A unit that only sends into the bus stays audible through it; its
other FX returns do not. `mixer.md` §1.9 now reads "A soloed bus keeps its members, the tracks and buses routed into it,
with their FX returns."

The audit row follows the manual: `solo-bus-drops-member-fx-return` is now `solo-bus-keeps-member-fx-return` (manual,
`as-claimed`), and `solo-bus-sender-drops-other-fx-return` (source) is new, for the sender's side of the rule.

**Measured (2026-12-21, Chrome 159 through Playwright, both page rates):** with g soloed A reads +3.53 dB (through g and
through fx) and B is silent (−328 dBFS at 48 kHz, −198 at 44.1); an aux sender into g reads 0 dB (through g alone) with its
fx return silent. The audit reads `data-counts="67,0,0"` at both rates.
