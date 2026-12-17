// Plain Node must load this file: no SDK value imports.
/**
 * Family 6 (buses, manual: group-bus.md §1 and §4, mixer.md §3) and the bus-effect sum's positive control. Units go
 * into a bus `g` by their output (`routes`); the bus goes to the master unless the row says otherwise.
 *
 * The bus effect: a Waveshaper on `g` at input gain +12 dB, its other settings at the schema's defaults (equation
 * "hardclip", output gain 0 dB, mix 100 %). TONE and TONE_B each peak at −12 dBFS, so driven by +12 dB each alone
 * stays just inside ±1 (0.998) and passes the hard clip untouched, while their sum reaches about 2 and is clipped.
 * Processing the sum and summing the separately processed parts then differ by 2.70 dB RMS (computed in Node at
 * 48 kHz on these two signals before the first run: the parts' sum over the clipped sum); the control row reports the
 * rendered figure as `rmsDiffDb`. The sum row is judged sample by sample within 10 × SUM_TOLERANCE_ABS (1e-5): the
 * bus sums in float32 and so does TONE_SUM, but a device in the path leaves room for its own float noise. The row also
 * reads both renders' peaks at the hard clip's 0 dBFS, so an inert device (both renders the unprocessed sum) cannot pass.
 */
import { judgeAll, judgePeakRange, SUM_TOLERANCE_ABS, type MrStatus } from "../mixerRoutingJudges";
import type { DeviceSpec, SceneSpec } from "../mixerRoutingScene";
import {
  DRY, FX, gainsDb, leftSilent, returnAlone, rmsDiffDb, silentAgainstCompanion, sumOfRenders, TONE, TONE_B,
  TONE_SECONDS, TONE_SUM, withValue,
} from "./common";
import { renderRow, type MrAnyRow } from "./types";

export const SHAPER_INPUT_GAIN_DB = 12;
const SHAPER: DeviceSpec = { on: "g", kind: "waveshaper", settings: { inputGain: SHAPER_INPUT_GAIN_DB } };
const G = { key: "g", kind: "bus" } as const;

/** Units with these signals routed into bus g, with g's strip and devices */
const intoG = (regions: SceneSpec["regions"], g: SceneSpec["strips"] = {}, devices: readonly DeviceSpec[] = []): SceneSpec => ({
  regions,
  buses: [G],
  routes: Object.fromEntries(Object.keys(regions).map((unit) => [unit, G.key])),
  strips: g,
  devices,
});

/**
 * Both renders peak at the hard clip's 0 dBFS (within 0.1 dB): the device is active. An inert Waveshaper would leave
 * the two renders equal at the unprocessed sum's −6 dBFS, and the sum alone would pass on it.
 */
const clipped = (holds: MrStatus, renders: readonly Float32Array[][]) => ({
  "clipped whole": judgePeakRange(holds, renders[0], -0.1, 0.1),
  "clipped reference": judgePeakRange(holds, renders[1], -0.1, 0.1),
});

const GROUP_MIXING = "group-bus.md §4 Mixing: \"A group bus is a channel like any other. It has its own effects, volume, pan, mute, solo, sends and output.\"";
const SUM_TOLERANCE_DEVICE = SUM_TOLERANCE_ABS * 10;

export const BUS_ROWS: readonly MrAnyRow[] = [
  renderRow({
    id: "bus-sum", family: "bus", authority: "manual", label: "A bus sums its members",
    claim: "\"A group bus mixes several tracks into one channel.\" (group-bus.md, intro) — A and B into g equal A alone into g plus B alone into g, each floored, within 1e-6",
    seconds: TONE_SECONDS,
    renders: [
      { label: "A and B into g", scene: intoG({ A: TONE.key, B: TONE_B.key }) },
      { label: "A alone into g", scene: intoG({ A: TONE.key }) },
      { label: "B alone into g", scene: intoG({ B: TONE_B.key }) },
    ],
    judge: sumOfRenders(),
  }),
  renderRow({
    id: "bus-effect-on-sum", family: "bus", authority: "manual", label: "Effects on a bus process the sum",
    claim: "\"Effects on the group bus process the sum of its tracks.\" (group-bus.md §4 Mixing) — A and B into g with a Waveshaper (hardclip, input +12 dB) equal one unit carrying A + B pre-summed through the same device, within 1e-5",
    seconds: TONE_SECONDS,
    renders: [
      { label: "A and B into g, Waveshaper on g", scene: intoG({ A: TONE.key, B: TONE_B.key }, {}, [SHAPER]) },
      { label: "A carrying A + B into g, Waveshaper on g", scene: intoG({ A: TONE_SUM.key }, {}, [SHAPER]) },
    ],
    judge: (holds) => (renders, ctx) => judgeAll(holds, {
      sum: sumOfRenders(SUM_TOLERANCE_DEVICE)(holds)(renders, ctx),
      ...clipped(holds, renders),
    }),
  }),
  renderRow({
    id: "bus-volume", family: "bus", authority: "manual", label: "A bus's own volume",
    claim: `${GROUP_MIXING} — A into g, g at −12 dB, reads −12 dB`,
    seconds: TONE_SECONDS,
    renders: [{ label: "A into g at −12 dB", scene: intoG({ A: TONE.key }, { g: { volumeDb: -12 } }) }],
    judge: gainsDb(0, TONE, -12),
  }),
  renderRow({
    id: "bus-mute-silences-members", family: "bus", authority: "manual", label: "A bus's mute silences its members",
    claim: `${GROUP_MIXING} — A and B into g, g muted, under −120 dBFS on both channels, floored on g unmuted`,
    seconds: TONE_SECONDS,
    renders: [
      { label: "A and B into g, g muted", scene: intoG({ A: TONE.key, B: TONE_B.key }, { g: { mute: true } }) },
      { label: "A and B into g, g unmuted (companion)", scene: intoG({ A: TONE.key, B: TONE_B.key }, { g: { mute: false } }) },
    ],
    judge: silentAgainstCompanion,
  }),
  renderRow({
    id: "bus-pan", family: "bus", authority: "manual", label: "A bus's own pan",
    claim: `${GROUP_MIXING} — A into g, g at pan +1: the left silent, floored on the right`,
    seconds: TONE_SECONDS,
    renders: [{ label: "A into g at pan +1", scene: intoG({ A: TONE.key }, { g: { panning: 1 } }) }],
    judge: leftSilent(TONE),
  }),
  renderRow({
    id: "bus-send-from-bus", family: "bus", authority: "manual", label: "A send from a bus reaches its FX bus",
    claim: `${GROUP_MIXING} — A into g, g with a default send to fx and its own output into a muted bus: the return reads 0 dB`,
    seconds: TONE_SECONDS,
    renders: [{
      label: "A into g, g's send to fx, g into the muted dry bus",
      scene: {
        ...returnAlone(),
        buses: [FX, DRY, { ...G, into: DRY.key }],
        routes: { A: G.key },
        sends: [{ from: G.key, to: FX.key }],
      },
    }],
    judge: gainsDb(0, TONE, 0),
  }),
  renderRow({
    id: "bus-nested-volumes", family: "bus", authority: "manual", label: "Nested buses: volumes add",
    claim: "\"Group buses can sit inside other group buses\" (group-bus.md §1) with \"its own … volume\" (§4) — A into inner (−6 dB), inner into outer (−6 dB), reads −12 dB",
    seconds: TONE_SECONDS,
    renders: [{
      label: "A into inner at −6 dB, inner into outer at −6 dB",
      scene: {
        regions: { A: TONE.key },
        buses: [{ key: "outer", kind: "bus" }, { key: "inner", kind: "bus", into: "outer" }],
        routes: { A: "inner" },
        strips: { inner: { volumeDb: -6 }, outer: { volumeDb: -6 } },
      },
    }],
    judge: gainsDb(0, TONE, -12),
  }),
  renderRow({
    id: "control-bus-effect-not-sum-of-parts", family: "control", authority: "manual",
    label: "Control: a bus effect is not the sum of the processed parts",
    claim: "control: A and B into g through the Waveshaper judged equal to A alone plus B alone, each through it, must read differs (the setting's RMS difference is reported as rmsDiffDb)",
    seconds: TONE_SECONDS,
    renders: [
      { label: "A and B into g, Waveshaper on g", scene: intoG({ A: TONE.key, B: TONE_B.key }, {}, [SHAPER]) },
      { label: "A alone into g, Waveshaper on g", scene: intoG({ A: TONE.key }, {}, [SHAPER]) },
      { label: "B alone into g, Waveshaper on g", scene: intoG({ B: TONE_B.key }, {}, [SHAPER]) },
    ],
    judge: (holds) => (renders, ctx) => {
      const diff = rmsDiffDb(renders, ctx.rate);
      return withValue(sumOfRenders(SUM_TOLERANCE_DEVICE)(holds)(renders, ctx), "rmsDiffDb", diff,
        `parts' sum ${diff.toFixed(2)} dB RMS against the whole`);
    },
  }),
];
