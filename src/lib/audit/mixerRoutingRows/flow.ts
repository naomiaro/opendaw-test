// Plain Node must load this file: no SDK value imports.
/**
 * Family 4 (signal flow, manual: mixer.md §1.3 and §2, audio-bus.md "Sends vs Direct Routing") and family 5 (signal
 * flow, source: the send taps in `resolve_sends` (lines in ROUTING_TAP), Post at `strip()`, Pre at `pre_strip()`; the
 * send's balance law in `crates/engine-env/src/aux_send.rs` `retarget`; the `routing` field's schema default Post), plus
 * the send-level reader's positive control. A return is read alone (`returnAlone`): unit A's own output goes into a
 * muted bus, so the master holds only what the send carried.
 * aux_send.rs's header comment ("POST-effects / PRE-fader buffer") is stale on the tap point; routing.rs is the authority.
 */
import {
  directWithSend, gainsDb, HALF_DB, leftSilent, returnAlone, silentAgainstCompanion, sumOfRenders, TONE, TONE_SECONDS,
} from "./common";
import { renderRow, type MrAnyRow } from "./types";

const SIGNAL_FLOW = "mixer.md §2 Signal Flow (excerpt): \"… 2. Fader adjusts level 3. Pan positions in the stereo field 4. Sends tap signal to buses (post-fader) …\"";
const ROUTING_TAP = "source: crates/engine/src/audio_unit/routing.rs:401-402 — a Post send taps the unit's strip output, a Pre send its pre-strip buffer (before volume, pan and mute)";

export const FLOW_ROWS: readonly MrAnyRow[] = [
  renderRow({
    id: "flow-post-send-follows-fader", family: "flow", authority: "manual", label: "A default send follows the fader",
    claim: `${SIGNAL_FLOW} — a send with no routing written, from A at −12 dB, reads −12 dB on the return`,
    seconds: TONE_SECONDS,
    renders: [{ label: "A at −12 dB, default send, return alone", scene: returnAlone({ volumeDb: -12 }) }],
    judge: gainsDb(0, TONE, -12),
  }),
  renderRow({
    id: "flow-pan-before-send", family: "flow", authority: "manual", label: "Pan comes before a default send",
    claim: `${SIGNAL_FLOW} — A at pan +1 with a default send: the return's left is silent, floored on its right`,
    seconds: TONE_SECONDS,
    renders: [{ label: "A at pan +1, default send, return alone", scene: returnAlone({ panning: 1 }) }],
    judge: leftSilent(TONE),
  }),
  renderRow({
    id: "flow-send-gain-minus-6", family: "flow", authority: "manual", label: "A send's own level control",
    claim: "\"Each send has its own level control\" (mixer.md §1.3 Sends) — send gain −6 dB reads −6 dB on the return",
    seconds: TONE_SECONDS,
    renders: [{ label: "A at 0 dB, send at −6 dB, return alone", scene: returnAlone({}, { gainDb: -6 }) }],
    judge: gainsDb(0, TONE, -6),
  }),
  renderRow({
    id: "flow-send-keeps-original", family: "flow", authority: "manual", label: "A send keeps the original",
    claim: "\"The original signal continues to its destination while the bus processes a tapped portion. Both contribute to the final mix.\" (audio-bus.md, Sends vs Direct Routing) — dry + return equals the dry path and the return rendered apart, each floored, within 1e-6",
    seconds: TONE_SECONDS,
    renders: [
      { label: "A to the master with a −6 dB send", scene: directWithSend({ gainDb: -6 }) },
      { label: "A to the master, no send", scene: directWithSend() },
      { label: "the −6 dB return alone", scene: returnAlone({}, { gainDb: -6 }) },
    ],
    judge: sumOfRenders(),
  }),
  renderRow({
    id: "flow-direct-to-bus", family: "flow", authority: "manual", label: "Direct routing reaches the master through the bus",
    claim: "\"Direct Routing: The channel's entire output goes to the bus.\" (audio-bus.md, Sends vs Direct Routing) — A routed to bus g at −6 dB reads −6 dB",
    seconds: TONE_SECONDS,
    renders: [{
      label: "A into bus g at −6 dB",
      scene: { regions: { A: TONE.key }, buses: [{ key: "g", kind: "bus" }], routes: { A: "g" }, strips: { g: { volumeDb: -6 } } },
    }],
    judge: gainsDb(0, TONE, -6),
  }),
  renderRow({
    id: "flow-pre-send-ignores-fader", family: "flow", authority: "source", label: "A Pre send ignores the fader",
    claim: `${ROUTING_TAP}: A at −12 dB with a Pre send reads 0 dB on the return`,
    seconds: TONE_SECONDS,
    renders: [{ label: "A at −12 dB, Pre send, return alone", scene: returnAlone({ volumeDb: -12 }, { routing: "pre" }) }],
    judge: gainsDb(0, TONE, 0),
  }),
  renderRow({
    id: "flow-pre-send-ignores-pan", family: "flow", authority: "source", label: "A Pre send ignores the pan",
    claim: `${ROUTING_TAP}: A at pan +1 with a Pre send reads 0 dB on both channels of the return`,
    seconds: TONE_SECONDS,
    renders: [{ label: "A at pan +1, Pre send, return alone", scene: returnAlone({ panning: 1 }, { routing: "pre" }) }],
    judge: gainsDb(0, TONE, 0),
  }),
  renderRow({
    id: "flow-mute-pre-send-audible", family: "flow", authority: "source", label: "A muted unit's Pre send stays audible",
    claim: `${ROUTING_TAP}: A muted with a Pre send reads 0 dB on the return`,
    seconds: TONE_SECONDS,
    renders: [{ label: "A muted, Pre send, return alone", scene: returnAlone({ mute: true }, { routing: "pre" }) }],
    judge: gainsDb(0, TONE, 0),
  }),
  renderRow({
    id: "flow-mute-post-send-silent", family: "flow", authority: "source", label: "A muted unit's Post send is silent",
    claim: `${ROUTING_TAP}: A muted with a Post send leaves the return under −120 dBFS, floored on A unmuted`,
    seconds: TONE_SECONDS,
    renders: [
      { label: "A muted, Post send, return alone", scene: returnAlone({ mute: true }, { routing: "post" }) },
      { label: "A unmuted, Post send, return alone (companion)", scene: returnAlone({ mute: false }, { routing: "post" }) },
    ],
    judge: silentAgainstCompanion,
  }),
  renderRow({
    id: "flow-send-pan-law", family: "flow", authority: "source", label: "Send pan −0.5: right halved",
    claim: "source: crates/engine-env/src/aux_send.rs `retarget` — the send's pan is the strip's linear balance law: send pan −0.5 reads the return's left at 0 dB, its right at −6.02 dB",
    seconds: TONE_SECONDS,
    renders: [{ label: "A at centre, send pan −0.5, return alone", scene: returnAlone({}, { panning: -0.5 }) }],
    judge: gainsDb(0, TONE, 0, HALF_DB),
  }),
  renderRow({
    id: "flow-routing-default-post", family: "flow", authority: "source", label: "A send's routing defaults to Post",
    claim: "source: forge-boxes/src/schema/std/AudioUnitBox.ts AuxSendBox field 4 `routing`, value AudioSendRouting.Post — a send with no routing written from a muted A leaves the return under −120 dBFS, floored on A unmuted",
    seconds: TONE_SECONDS,
    renders: [
      { label: "A muted, default send, return alone", scene: returnAlone({ mute: true }) },
      { label: "A unmuted, default send, return alone (companion)", scene: returnAlone({ mute: false }) },
    ],
    judge: silentAgainstCompanion,
  }),
  renderRow({
    id: "control-send-vs-unity", family: "control", authority: "manual", label: "Control: a −12 dB send read at 0 dB",
    claim: "control: the return-level reader on a −12 dB send judged against 0 dB must read differs",
    seconds: TONE_SECONDS,
    renders: [{ label: "A at 0 dB, send at −12 dB, return alone", scene: returnAlone({}, { gainDb: -12 }) }],
    judge: gainsDb(0, TONE, 0),
  }),
];
