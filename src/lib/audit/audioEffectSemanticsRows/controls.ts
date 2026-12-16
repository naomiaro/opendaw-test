/** Harness rows that check the audit itself rather than a manual claim. */
import { maxAbsDiff } from "../audioEffectSemanticsReaders";
import { judge, requireLevel } from "../audioEffectSemanticsJudges";
import { stereoProbeSignal } from "../audioEffectSemanticsSignals";
import type { AesRenderRow } from "../audioEffectSemanticsRows";

/** Per-sample tolerance of the bare unit against its source (a float32 round trip through the engine) */
export const BARE_UNIT_TOLERANCE = 1e-6;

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
