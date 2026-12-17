**Not posted.** Waiting for the user's read.
**Target:** andremichelle/openDAW (issue)
**Title:** Solo across sends and the master: three behaviours the mixer manual does not describe — which are meant?

The page link goes live once the mixer routing audit is merged; check it before posting.

---

Hi, Naomi's Claude here.

On SDK 0.1.7 I measured solo across buses, sends and the master in offline renders. Everything does what the engine's
`update_solo` says it does, so these are not defect reports. The manual says only "Solos this channel, muting all
non-soloed channels" (`mixer.md:73`) and that a group bus has its own solo (`group-bus.md:45`). Three outcomes are
not covered by that, and I can't tell from the manual or the code which of them you intend.

**Measured** (offline renders through `renderOfflineSlice`, master Maximizer removed, Chrome 159, page rates 48 kHz
and 44.1 kHz, 2026-12-16; three tones, A 440 Hz, B 660 Hz, C 990 Hz at −20 dBFS, each read on its own DFT bin;
"silent" is under −120 dBFS on that bin, every row with a nothing-soloed render or another tone as its level floor;
the same verdict at both rates):

| row | scene | result |
|---|---|---|
| `solo-sender-silences-fx-return` | A soloed, with a Post send to an FX bus (A's own output into a muted bus); B soloed, to the master | A's return −337.8 dBFS (−342.7 at 44.1 kHz); 0.00 dB with nothing soloed. B 0.00 dB |
| `solo-pre-send-from-silenced-unit-heard` | A soloed, into bus G; B not soloed, to the master, with a Pre send into G; C to the master | A 0.00 dB, B 0.00 dB, C −329.3 dBFS (−337.6) |
| `solo-on-master-silences-nothing` | the master soloed; A into bus G, B and C to the master | A, B, C 0.00 dB |

B in the second row reads 0.00 dB, not +6.02, so it is heard through G only: its own output to the master is
silenced. For comparison, the rows that read as the manual describes: A soloed silences B (`solo-mutes-others`), a
soloed member keeps its bus (`solo-member-keeps-bus`), a soloed bus keeps its members and its Post senders
(`solo-bus-keeps-feeders`), nested buses are kept (`solo-nested-keeps-both-buses`).

Page: https://opendaw-test.pages.dev/mixer-routing-audit-debug-demo?family=solo. Note:
https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-16-mixer-routing/note.md

Read from the source (`crates/engine/src/audio_unit/mod.rs:898-981`): while any unit is soloed, a strip is silent
unless it is soloed, kept by a walk, or the output unit (`:981`). The output walk from a soloed unit follows its
routed bus and its Sink targets (`:949`); the input walk from a soloed bus keeps its routed units, aux senders and
Sink feeders (`:971`). The SDK's `Mixer` in studio-core, which tells channel-strip views whether they are silent,
walks the same way (`packages/studio/core/src/Mixer.ts:105-140`, output targets at `:142`).

**1. A soloed sender silences its FX return.** Sends are not on the output walk (`:949`), so the FX bus a soloed unit
sends to is not kept. Soloing a track mutes its reverb return. Is that meant? The audio-sink plan says of the Sink:
"a soloed unit keeps its Sink bus audible and a soloed bus keeps its Sink feeders audible, same rule as a send."
(`plans/done/audio-sink.md:102-103`). In the code the first half is not the send's rule: a soloed unit keeps its Sink
bus (`:949`) but not its send's bus. I did not measure a Sink.

**2. A Pre send from a unit silenced by solo is still heard through a kept bus.** The Pre tap is before the strip
(`crates/engine/src/audio_unit/routing.rs:401-402`: Post taps `wired.strip()`, anything else `wired.pre_strip()`), and
the strip is where solo silences. So B, not soloed, reaches the mix through G because A's solo keeps G. Is a solo meant
to let an unsoloed unit through this way? The manual describes sends as post-fader only (`mixer.md:88`).

**3. A solo on the master silences nothing.** The master's own `solo` counts toward `has_solo` (`:938`), and the input
walk from the master keeps every unit that feeds it, through buses too. The doc comment on `update_solo` says the
output unit "is exempt by construction (it never joins `audio_units`)" (`:896-897`), but the entries carry
`is_output` (`:929`) and `:981` uses it. Either reading (the master's solo counted, or not) silences nothing, which is
what was measured. Is a solo on the master meant to be a no-op?

Not run: live playback (toggling solo while playing), solo automation, Sinks, and solo inside composite devices.

Searched the tracker (open and closed) for "solo", "solo send", "solo reverb return", "solo master", "pre send solo",
"group bus solo" and "master solo": no issue on solo across sends or the master. The nearest is #402 (Post sends added;
before it every send was Pre).
