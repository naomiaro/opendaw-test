/** Harness rows that check the audit itself rather than a manual claim. */
import { maxAbsDiff } from "../audioEffectSemanticsReaders";
import {
  judge, judgeBitIdentical, judgeLevelChange, judgeRenderEqual, requireLevel, type AesJudge,
} from "../audioEffectSemanticsJudges";
import { sineSignal, stereoProbeSignal, type AesSignal } from "../audioEffectSemanticsSignals";
import type { AesRenderRow } from "../audioEffectSemanticsRows";
import {
  CRUSHER_HZ, DRIVE_DB, NEAR_FULL, SHAPER_DRIVEN, SHAPER_HZ, crusher, judgeHarmonic, judgeOnGrid, judgeTidalPeriod,
  rateSeconds, stereoTool, tidal, tidalSine, waveshaper,
} from "./colour";
import { judgeEchoAt, ms, MS_SIGNAL } from "./filtersDelay";

/** Per-sample tolerance of the bare unit against its source (a float32 round trip through the engine) */
const BARE_UNIT_TOLERANCE = 1e-6;

/** Every device row's reference is the bare unit: it must play the source as generated, each channel its own */
export const BARE_UNIT_IDENTITY: AesRenderRow = {
  kind: "render",
  id: "bare-unit-identity",
  device: "harness",
  label: "Bare unit plays its source",
  claim: "Harness (no manual): the Tape unit with no effect renders the in-memory source unchanged, L and R apart",
  expected: "as-claimed",
  // Different tone and level per channel, so a swap or a mix-down cannot pass
  signal: stereoProbeSignal(2),
  reference: null,
  renders: [],
  judge: judge("custom", (reference, _renders, ctx) => {
    reference.forEach((channel, index) => requireLevel(channel, 0, channel.length, `bare unit, channel ${index}`));
    const maxAbs = maxAbsDiff(reference, ctx.input);
    return {
      status: maxAbs <= BARE_UNIT_TOLERANCE ? "as-claimed" : "differs",
      figure: `max |out − source| ${maxAbs.toExponential(2)} (tolerance ${BARE_UNIT_TOLERANCE.toExponential(0)})`,
      values: { maxAbs: Number.isFinite(maxAbs) ? maxAbs : null, tolerance: BARE_UNIT_TOLERANCE },
    };
  }),
};

// ---------------------------------------------------------------------------------------------------------------
// Positive controls: one per judge kind except `custom`, `renders-differ` and `reported`, each built to fail it on a
// correct engine. The judge is the SAME exported
// factory the guarded rows use (imported, never re-implemented), the claim it is held to is wrong by a wide margin, and
// the output carries signal (a floor failure would read `error`, which proves nothing). A control that reads
// `as-claimed` means its judge cannot fail. No control for `custom` (many different functions), `renders-differ` (its
// guarded rows are themselves the controls of a bit-identical claim) or `reported` (it never fails).

const control = (spec: {
  id: string; device: AesRenderRow["device"]; label: string; claim: string; signal: AesSignal; bpm?: number;
  renders: AesRenderRow["renders"]; judge: AesJudge;
}): AesRenderRow => ({ kind: "render", expected: "differs", reference: null, ...spec });

const LEVEL_SIGNAL = sineSignal(CRUSHER_HZ, -6, 2);
const cut = (db: number) => ({ label: `volume ${db}`, build: stereoTool({ volume: db }) });

export const CONTROL_ROWS: readonly AesRenderRow[] = [
  control({
    id: "control-sample-exact", device: "crusher", label: "Control: sample-exact",
    claim: "Control (no manual): Crusher at 4 bits on a −1 dBFS sine judged bit-identical to the bare unit; it must"
      + " read differs, or the sample-exact judge cannot fail",
    signal: NEAR_FULL, renders: [{ label: "bits 4", build: crusher({ bits: 4 }) }], judge: judgeBitIdentical,
  }),
  control({
    id: "control-level", device: "stereo-tool", label: "Control: level",
    claim: "Control (no manual): Stereo Tool at −6 dB judged as a 0 dB change (0.1 dB); it must read differs, or the"
      + " level judge cannot fail",
    signal: LEVEL_SIGNAL, renders: [cut(-6)], judge: judgeLevelChange(0, 0.1),
  }),
  control({
    id: "control-lag", device: "delay", label: "Control: lag",
    claim: "Control (no manual): a 100 ms Delay judged as an echo at lag 0; it must read differs, or the lag judge"
      + " cannot fail",
    signal: MS_SIGNAL, renders: [{ label: "100 ms", build: ms(100) }], judge: judgeEchoAt(0),
  }),
  control({
    id: "control-grid", device: "crusher", label: "Control: grid",
    claim: "Control (no manual): Crusher at 16 bits judged on the 4-bit grid; it must read differs, or the grid judge"
      + " cannot fail",
    signal: NEAR_FULL, renders: [{ label: "bits 16", build: crusher({ bits: 16 }) }], judge: judgeOnGrid(4),
  }),
  control({
    id: "control-harmonic", device: "waveshaper", label: "Control: harmonic",
    claim: "Control (no manual): Waveshaper Asymmetric at input gain +12 judged by the symmetric equations' rule (second"
      + " harmonic under −80 dB); it must read differs, or the harmonic judge cannot fail",
    signal: SHAPER_DRIVEN,
    renders: [{ label: "asymmetric +12", build: waveshaper({ equation: "asymmetric", inputGain: DRIVE_DB }) }],
    judge: judgeHarmonic(2, -80, "below", SHAPER_HZ),
  }),
  control({
    id: "control-period", device: "tidal", label: "Control: period",
    claim: "Control (no manual): Tidal at 1/4 judged as 1/8 at 120 bpm; it must read differs, or the period judge"
      + " cannot fail",
    signal: tidalSine(rateSeconds("1/4", 120)), renders: [{ label: "rate 1/4", build: tidal() }],
    judge: judgeTidalPeriod("1/8", 120),
  }),
  control({
    id: "control-render-equal", device: "stereo-tool", label: "Control: render-equal",
    claim: "Control (no manual): Stereo Tool at −6 dB and at 0 dB judged identical; it must read differs, or the"
      + " render-equal judge cannot fail",
    signal: LEVEL_SIGNAL, renders: [cut(-6), cut(0)], judge: judgeRenderEqual([0, 1]),
  }),
];
