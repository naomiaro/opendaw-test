// Plain Node must load this file: no SDK value imports.
/**
 * Family 2 (strip, manual: mixer.md §1.5–§1.9) and family 3 (strip, source: the balance law of
 * `crates/engine-env/src/channel_strip.rs` `retarget` (lines in PAN_LAW), left × (1 − max(pan, 0)), right × (1 + min(pan, 0))), plus the
 * positive controls of the pan reader and of the peak-silence reader. Unit A plays TONE straight to the master; every level is read against the input.
 */
import type { Constraints } from "@opendaw/lib-box";
import { fmt } from "../audioEffectSemanticsJudges";
import type { MrStatus, MrVerdict } from "../mixerRoutingJudges";
import { gainsDb, HALF_DB, leftSilent, sidesEqual, silentAgainstCompanion, TONE, TONE_SECONDS, unitA } from "./common";
import { rangeRow, renderRow, type MrAnyRow, type MrRangeContext } from "./types";

const MANUAL_FADER = { min: -96, max: 6 } as const;

/** The volume field's numeric range, or a throw: a field without one has nothing to compare */
function numericRange(constraints: Constraints.Float32): { min: number; max: number } {
  if (typeof constraints === "string") throw new Error(`the volume field has no numeric range: its constraint is "${constraints}"`);
  return { min: constraints.min, max: constraints.max };
}

const faderRange = (holds: MrStatus) =>
  ({ audioUnit }: MrRangeContext): MrVerdict => {
    const schema = numericRange(audioUnit.volume.constraints);
    const ok = schema.min === MANUAL_FADER.min && schema.max === MANUAL_FADER.max;
    return {
      status: ok ? holds : "differs",
      figure: `schema ${fmt(schema.min)}..${fmt(schema.max)} dB, manual ${fmt(MANUAL_FADER.min)}..${fmt(MANUAL_FADER.max)} dB`,
      values: { schemaMin: schema.min, schemaMax: schema.max, manualMin: MANUAL_FADER.min, manualMax: MANUAL_FADER.max },
    };
  };

const PAN_LAW = "source: crates/engine-env/src/channel_strip.rs:120-121 — the strip's pan is a linear balance law";

export const STRIP_ROWS: readonly MrAnyRow[] = [
  renderRow({
    id: "strip-volume-minus-12", family: "strip", authority: "manual", label: "Fader at −12 dB",
    claim: "\"Adjusts the channel volume in dB.\" (mixer.md §1.7 Fader) — the fader at −12 dB reads −12 dB on both channels",
    seconds: TONE_SECONDS,
    renders: [{ label: "A at −12 dB", scene: unitA({ volumeDb: -12 }) }],
    judge: gainsDb(0, TONE, -12),
  }),
  renderRow({
    id: "strip-volume-plus-6", family: "strip", authority: "manual", label: "Fader at +6 dB",
    claim: "\"Adjusts the channel volume in dB. The scale ranges from -96dB to +6dB.\" (mixer.md §1.7 Fader) — the fader at +6 dB reads +6 dB on both channels",
    seconds: TONE_SECONDS,
    renders: [{ label: "A at +6 dB", scene: unitA({ volumeDb: 6 }) }],
    judge: gainsDb(0, TONE, 6),
  }),
  rangeRow({
    id: "strip-fader-range", family: "strip", authority: "manual", label: "Fader range",
    claim: "\"The scale ranges from -96dB to +6dB.\" (mixer.md §1.7 Fader) — against the installed AudioUnitBox volume field's range",
    check: faderRange,
  }),
  renderRow({
    id: "strip-pan-centre-equal", family: "strip", authority: "manual", label: "Pan centre: left equals right",
    claim: "\"Center position outputs equally to left and right channels.\" (mixer.md §1.5 Pan) — left against right at 0 dB",
    seconds: TONE_SECONDS,
    renders: [{ label: "A at pan 0", scene: unitA({ panning: 0 }) }],
    judge: sidesEqual,
  }),
  renderRow({
    id: "strip-mute-silences", family: "strip", authority: "manual", label: "Mute silences the channel",
    claim: "\"Silences this channel\" (mixer.md §1.9 Mute / Solo) — A muted under −120 dBFS on both channels, floored on A unmuted",
    seconds: TONE_SECONDS,
    renders: [
      { label: "A muted", scene: unitA({ mute: true }) },
      { label: "A unmuted (companion)", scene: unitA({ mute: false }) },
    ],
    judge: silentAgainstCompanion,
  }),
  renderRow({
    id: "strip-pan-law-plus-1", family: "strip", authority: "source", label: "Pan +1: left silent, right at unity",
    claim: `${PAN_LAW}: at +1 the left is silent (floored on the right) and the right at 0 dB`,
    seconds: TONE_SECONDS,
    renders: [{ label: "A at pan +1", scene: unitA({ panning: 1 }) }],
    judge: leftSilent(TONE, 0),
  }),
  renderRow({
    id: "strip-pan-law-minus-half", family: "strip", authority: "source", label: "Pan −0.5: right halved",
    claim: `${PAN_LAW}: at −0.5 the left at 0 dB, the right at −6.02 dB`,
    seconds: TONE_SECONDS,
    renders: [{ label: "A at pan −0.5", scene: unitA({ panning: -0.5 }) }],
    judge: gainsDb(0, TONE, 0, HALF_DB),
  }),
  renderRow({
    id: "strip-pan-law-plus-half", family: "strip", authority: "source", label: "Pan +0.5: left halved",
    claim: `${PAN_LAW}: at +0.5 the left at −6.02 dB, the right at 0 dB`,
    seconds: TONE_SECONDS,
    renders: [{ label: "A at pan +0.5", scene: unitA({ panning: 0.5 }) }],
    judge: gainsDb(0, TONE, HALF_DB, 0),
  }),
  renderRow({
    id: "control-pan-vs-centre", family: "control", authority: "manual", label: "Control: a panned unit read as centred",
    claim: "control: strip-pan-centre-equal's reader on A at pan +0.5 (left −6.02 dB under the balance law) must read differs; +0.5 rather than +1 keeps both sides above the level floor, so the reader fails instead of erroring",
    seconds: TONE_SECONDS,
    renders: [{ label: "A at pan +0.5", scene: unitA({ panning: 0.5 }) }],
    judge: sidesEqual,
  }),
  renderRow({
    id: "control-mute-as-if-off", family: "control", authority: "manual", label: "Control: an unmuted unit read as muted",
    claim: "control: strip-mute-silences' reader (each channel under −120 dBFS by peak, floored on the companion) on A unmuted in both renders, the render mute would give if it did nothing, must read differs: the peak-silence reader's positive control (judgeSilent, which the mute rows and the pan +1 rows share)",
    seconds: TONE_SECONDS,
    renders: [
      { label: "A unmuted", scene: unitA({ mute: false }) },
      { label: "A unmuted (companion)", scene: unitA({ mute: false }) },
    ],
    judge: silentAgainstCompanion,
  }),
];
