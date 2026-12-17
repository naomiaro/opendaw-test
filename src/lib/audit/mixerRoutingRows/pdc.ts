// Plain Node must load this file: no SDK value imports (the scene types are type-only).
/**
 * Family 9 (delay compensation, manual: delay-compensation.md) and the positive controls of its readers.
 *
 * One render, never across renders: the offline worker drops the settled compensation latency, the REPORTED one, from
 * the start of every render (core-wasm/src/offline-worker.ts `latencyToTrim`), so two renders always line up when a
 * device reports what it delays, whether compensation works or not. Each row therefore puts both paths into ONE render
 * and reads them apart there: unit paths by strip pan (latent A hard right, dry B hard left), an FX return by the send
 * (a Pre send's own pan, since a Pre tap comes before the source's pan), the Post return as one peak of 1 + g at one
 * frame (upstream's own reading, core-wasm/test/delay-compensation.test.ts:49-64), stems by their own channel pairs,
 * the metronome by the click on both channels against the paths on the right alone.
 *
 * The latency is a Werkstatt script that really delays: a ring of round(ms × rate / 1000) frames declaring the same
 * `// @latency <ms>` (mixerRoutingScripts.ts); `latency-script-delays` proves the script runs in the render. Every
 * prediction is the manual's milliseconds, round(ms × rate / 1000) frames ± 1 (whole frames at both page rates). Lags
 * are read as the first onset of each side (a sample above half the impulse), never by correlation.
 */
import { dbToGain, type AesSignal } from "../audioEffectSemanticsSignals";
import {
  judgeAll, judgeLagFrames, judgeNearestLag, judgeOnsetFrame, judgeSinglePeak, type MrStatus,
} from "../mixerRoutingJudges";
import type { DeviceSpec, SceneSpec, UnitKey } from "../mixerRoutingScene";
import { scriptKey } from "../mixerRoutingScripts";
import { impulseTrainSignal, msToFrames } from "../mixerRoutingSignals";
import { FX, TRAIN, TRAIN_DBFS, TRAIN_ONSET, TRAIN_SECONDS } from "./common";
import { renderRow, type MrAnyRow, type MrJudge } from "./types";

// ---- signals ----------------------------------------------------------------------------------------------------

/** The impulses on the beats (120 bpm: every 0.5 s from beat 1), so each lands on a metronome click */
export const METRO_TRAIN = impulseTrainSignal(0.5, 0.5, 3, TRAIN_DBFS, TRAIN_SECONDS);
/** One impulse: the Post return's single-peak row counts every sample above its threshold */
export const PULSE_SECONDS = 1;
export const PULSE = impulseTrainSignal(0.25, 0.5, 1, TRAIN_DBFS, PULSE_SECONDS);
/** The Post send's gain g: the return a known part of the sum, 1 + g at one frame when aligned */
export const PULSE_RETURN_DB = -6;
/** The metronome rows' click: two equal frames at the page rate, one sample of this amplitude at 0 dB gain */
export const CLICK_AMPLITUDE = 0.5;

export const PDC_SIGNALS: readonly AesSignal[] = [METRO_TRAIN, PULSE];

/** Every [delay, declared] latency script a row names, compiled once at boot */
export const PDC_SCRIPT_SPECS: readonly [delayMs: number, declareMs: number | null][] = [
  [50, null], [40, 40], [60, 60], [80, 80], [100, 100], [150, 150],
];

/** The impulse train's first impulse on the timeline */
const TIMELINE_MS = 250;

// ---- judges -----------------------------------------------------------------------------------------------------

/** Lag of the right channel's first onset behind the left's, judged against `expectedMs` */
const splitLag = (expectedMs: number) => (holds: MrStatus): MrJudge =>
  (renders, { rate }) => judgeLagFrames(holds, renders[0][0], renders[0][1], msToFrames(expectedMs, rate), TRAIN_ONSET);

/** Channel `channel`'s first onset on the train's timeline frame, plus `offsetMs` (a control's wrong frame) */
const onTimeline = (channel: number, offsetMs = 0) => (holds: MrStatus): MrJudge =>
  (renders, { rate }) => judgeOnsetFrame(holds, renders[0][channel], msToFrames(TIMELINE_MS + offsetMs, rate), TRAIN_ONSET);

/** Both channels one peak of (1 + g) × the impulse; the threshold half the return's own g × impulse */
const singlePeak = (holds: MrStatus): MrJudge => (renders) => {
  const impulse = dbToGain(TRAIN_DBFS);
  const g = dbToGain(PULSE_RETURN_DB);
  const [left, right] = renders[0];
  return judgeAll(holds, {
    left: judgeSinglePeak(holds, left, (1 + g) * impulse, (g * impulse) / 2),
    right: judgeSinglePeak(holds, right, (1 + g) * impulse, (g * impulse) / 2),
  });
};

/** Stems [A, B] as channel pairs: A's left aligned with B's left, and B (dry) on its timeline frame */
const stemsInTime = (holds: MrStatus): MrJudge => (renders, { rate }) => {
  const channels = renders[0];
  if (channels.length < 4) throw new Error(`the stem render holds ${channels.length} channels, not the two stems' four`);
  return judgeAll(holds, {
    "latent stem against dry stem": judgeLagFrames(holds, channels[2], channels[0], 0, TRAIN_ONSET),
    "dry stem on the timeline": judgeOnsetFrame(holds, channels[2], msToFrames(TIMELINE_MS, rate), TRAIN_ONSET),
  });
};

/**
 * The click (identical on both channels; the paths are hard right) against the dry path: the left channel is the
 * click alone, right minus left the paths alone. The click nearest the dry path's first impulse must land with it.
 */
const clickAt = (expectedMs: number) => (holds: MrStatus): MrJudge => (renders, { rate }) => {
  const [left, right] = renders[0];
  const paths = right.map((v, i) => v - left[i]);
  return judgeNearestLag(holds, paths, left, msToFrames(expectedMs, rate), Math.min(TRAIN_ONSET, CLICK_AMPLITUDE / 2));
};
const clickInTime = clickAt(0);

// ---- scenes -----------------------------------------------------------------------------------------------------

const latent = (on: DeviceSpec["on"], ms: number): DeviceSpec => ({ on, kind: "latency", script: scriptKey(ms, ms) });

/** Unit A hard right (the latent path), unit B hard left (the dry path), both playing the train */
const split = (devices: readonly DeviceSpec[]): SceneSpec => ({
  regions: { A: TRAIN.key, B: TRAIN.key },
  strips: { A: { panning: 1 }, B: { panning: -1 } },
  devices,
});

const G = { key: "g", kind: "bus" } as const;
const MANUAL = "delay-compensation.md";
const WHAT_IS = `(${MANUAL}, What is delay compensation?)`;
const CAP = `"openDAW compensates up to 100 ms per path. If a path needs more, for example a script that declares \`// @latency 150\`, the other paths are delayed by the full 100 ms and no more. That path then plays later than the rest of the mix by whatever exceeds the limit. In the example, that is 50 ms." (${MANUAL}, The 100 ms limit)`;
const CHAIN = `"Avoid chaining several delaying devices on one track, because their delays add up" (${MANUAL}, How to stay below the limit)`;
const MEETS = `"openDAW measures how late every path through the mixer is and delays all the other paths by the same amount, so everything meets in time at the master." ${WHAT_IS}`;
const STEMS = ["A", "B"] as const satisfies readonly UnitKey[];

/** A at centre playing one impulse to the master, with a default (Post) send at g into fx carrying `device` */
const postReturn = (device: DeviceSpec): SceneSpec => ({
  regions: { A: PULSE.key },
  buses: [FX],
  sends: [{ from: "A", to: FX.key, gainDb: PULSE_RETURN_DB }],
  devices: [device],
});

const metronomeScene = (ms: number): SceneSpec => ({
  regions: { A: METRO_TRAIN.key, B: METRO_TRAIN.key },
  strips: { A: { panning: 1 }, B: { panning: 1 } },
  devices: [latent("A", ms)],
});

export const PDC_ROWS: readonly MrAnyRow[] = [
  renderRow({
    id: "latency-script-delays", family: "pdc", authority: "source", label: "The latency script really delays",
    claim: "source: the rig's delay script (mixerRoutingScripts.ts) declaring nothing delays its unit by round(50 ms × rate / 1000) frames against a dry unit — the copied Werkstatt code runs in the offline render",
    seconds: TRAIN_SECONDS,
    renders: [{ label: "A delayed 50 ms (declares nothing), right; B dry, left", scene: split([{ on: "A", kind: "latency", script: scriptKey(50, null) }]) }],
    judge: splitLag(50),
  }),
  renderRow({
    id: "pdc-timeline-baseline", family: "pdc", authority: "source", label: "Without latency the impulse lands on its timeline frame",
    claim: "source: the harness — with no latent device anywhere, unit A's first impulse lands on round(0.25 s × rate), the frame its region puts it on: the baseline every timeline read below stands on",
    seconds: TRAIN_SECONDS,
    renders: [{ label: "A alone, no latency", scene: { regions: { A: TRAIN.key } } }],
    judge: onTimeline(0),
  }),
  renderRow({
    id: "pdc-unit-to-bus-80", family: "pdc", authority: "manual", label: "A latent unit routed to a bus meets a dry unit at the master",
    claim: `${MEETS} — A delayed and declaring 80 ms into bus g (right), B dry to the master (left): aligned`,
    seconds: TRAIN_SECONDS,
    renders: [{
      label: "A delayed and declaring 80 ms into bus g, right; B dry to the master, left",
      scene: { ...split([latent("A", 80)]), buses: [G], routes: { A: G.key } },
    }],
    judge: splitLag(0),
  }),
  renderRow({
    id: "pdc-on-bus", family: "pdc", authority: "manual", label: "A latent device on a bus meets a dry unit at the master",
    claim: `${MEETS} — the 80 ms device on bus g, A into g (right), B dry to the master (left): aligned`,
    seconds: TRAIN_SECONDS,
    renders: [{
      label: "A into bus g carrying 80 ms, right; B dry to the master, left",
      scene: { ...split([latent(G.key, 80)]), buses: [G], routes: { A: G.key } },
    }],
    judge: splitLag(0),
  }),
  renderRow({
    id: "pdc-fx-return-pre-split", family: "pdc", authority: "manual", label: "A latent FX return meets its dry source",
    claim: `${MEETS} — A to the master panned hard left, a Pre send (tapped before the pan) panned hard right into fx carrying 80 ms: the return on the right meets the dry path on the left`,
    seconds: TRAIN_SECONDS,
    renders: [{
      label: "A hard left to the master, Pre send hard right into fx carrying 80 ms",
      scene: {
        regions: { A: TRAIN.key },
        buses: [FX],
        strips: { A: { panning: -1 } },
        sends: [{ from: "A", to: FX.key, routing: "pre", panning: 1 }],
        devices: [latent(FX.key, 80)],
      },
    }],
    judge: splitLag(0),
  }),
  renderRow({
    id: "pdc-fx-return-post-single-peak", family: "pdc", authority: "manual", label: "A latent Post return sums with its dry source at one frame",
    claim: `${MEETS} — A at centre to the master with a default (Post) send at −6 dB into fx carrying 80 ms, one impulse: each channel one peak of (1 + g) × the impulse (g = −6 dB) at one frame; a second peak is misalignment`,
    seconds: PULSE_SECONDS,
    renders: [{ label: "A at centre, Post send −6 dB into fx carrying 80 ms, one impulse", scene: postReturn(latent(FX.key, 80)) }],
    judge: singlePeak,
  }),
  renderRow({
    id: "pdc-nested-bus", family: "pdc", authority: "manual", label: "A latent bus inside a bus meets every dry path",
    claim: `${MEETS} — A into inner carrying 80 ms, inner into outer (right); C straight into outer and B to the master (left): the right meets the left, so both the outer junction and the master's align`,
    seconds: TRAIN_SECONDS,
    renders: [{
      label: "A into inner (80 ms) into outer, right; C into outer and B to the master, left",
      scene: {
        regions: { A: TRAIN.key, B: TRAIN.key, C: TRAIN.key },
        buses: [{ key: "outer", kind: "bus" }, { key: "inner", kind: "bus", into: "outer" }],
        routes: { A: "inner", C: "outer" },
        strips: { A: { panning: 1 }, B: { panning: -1 }, C: { panning: -1 } },
        devices: [latent("inner", 80)],
      },
    }],
    judge: splitLag(0),
  }),
  renderRow({
    id: "pdc-at-cap-100", family: "pdc", authority: "manual", label: "Exactly 100 ms is still compensated",
    claim: `"openDAW compensates up to 100 ms per path." (${MANUAL}, The 100 ms limit) — A delayed and declaring 100 ms (right), B dry (left): aligned`,
    seconds: TRAIN_SECONDS,
    renders: [{ label: "A 100 ms, right; B dry, left", scene: split([latent("A", 100)]) }],
    judge: splitLag(0),
  }),
  renderRow({
    id: "pdc-past-cap-150", family: "pdc", authority: "manual", label: "Past the cap the latent path lands late by the excess",
    claim: `${CAP} — A delayed and declaring 150 ms (right), B dry (left): the right 50 ms after the left`,
    seconds: TRAIN_SECONDS,
    renders: [{ label: "A 150 ms, right; B dry, left", scene: split([latent("A", 150)]) }],
    judge: splitLag(50),
  }),
  renderRow({
    id: "pdc-past-cap-dry-on-timeline", family: "pdc", authority: "manual", label: "Past the cap the dry path stays on the timeline",
    claim: `"That path then plays later than the rest of the mix by whatever exceeds the limit." (${MANUAL}, The 100 ms limit) — A at 150 ms (right), B dry (left): the dry path lands on its timeline frame, round(0.25 s × rate), i.e. the render's trim equals the delay the dry path was given. The other half of the claim ("delayed by the full 100 ms and no more") is the trimmed latency itself, invisible offline: deferred to the live arm`,
    seconds: TRAIN_SECONDS,
    renders: [{ label: "A 150 ms, right; B dry, left", scene: split([latent("A", 150)]) }],
    judge: onTimeline(0),
  }),
  renderRow({
    id: "pdc-chain-40-40", family: "pdc", authority: "manual", label: "Two chained 40 ms devices add up and are compensated",
    claim: `${CHAIN} — two 40 ms devices on A (right), B dry (left): 80 ms in all, under the limit, aligned`,
    seconds: TRAIN_SECONDS,
    renders: [{ label: "A 40 + 40 ms, right; B dry, left", scene: split([latent("A", 40), latent("A", 40)]) }],
    judge: splitLag(0),
  }),
  renderRow({
    id: "pdc-chain-60-60", family: "pdc", authority: "manual", label: "Two chained 60 ms devices add up past the limit",
    claim: `${CHAIN} with the 100 ms limit — two 60 ms devices on A (right), B dry (left): 120 ms in all, the right 20 ms after the left`,
    seconds: TRAIN_SECONDS,
    renders: [{ label: "A 60 + 60 ms, right; B dry, left", scene: split([latent("A", 60), latent("A", 60)]) }],
    judge: splitLag(20),
  }),
  renderRow({
    id: "pdc-stems-start-in-time", family: "pdc", authority: "manual", label: "Stems start in time",
    claim: `"Mixdowns and stems start in time" (${MANUAL}, The PDC number in the footer) — stems of A (80 ms) and B (dry), at centre: A's stem aligned with B's, and B's on its timeline frame (the render's trim equals the delay the dry stem was given; the size of that delay is trimmed, so not read here)`,
    seconds: TRAIN_SECONDS,
    renders: [{ label: "stems of A (80 ms) and B (dry)", scene: { regions: { A: TRAIN.key, B: TRAIN.key }, devices: [latent("A", 80)] }, stems: STEMS }],
    judge: stemsInTime,
  }),
  renderRow({
    id: "pdc-metronome-under-cap", family: "pdc", authority: "manual", label: "The metronome clicks with the delayed mix",
    claim: `"The metronome clicks in time with the delayed mix" (${MANUAL}, The PDC number in the footer) — the metronome in the mixdown, A (80 ms) and B (dry) hard right playing impulses on the beats: the click nearest B's first impulse lands with it`,
    seconds: TRAIN_SECONDS,
    renders: [{ label: "metronome; A 80 ms and B dry, both hard right, impulses on the beats", scene: metronomeScene(80), metronome: true }],
    judge: clickInTime,
  }),
  renderRow({
    id: "pdc-metronome-past-cap", family: "pdc", authority: "manual", label: "Past the cap the metronome clicks with the dry mix",
    claim: `"The metronome clicks in time with the delayed mix" with the 100 ms limit (${MANUAL}) — A at 150 ms, B dry, both hard right: the mix is delayed by the full 100 ms, so the click lands with B, not with A`,
    seconds: TRAIN_SECONDS,
    renders: [{ label: "metronome; A 150 ms and B dry, both hard right, impulses on the beats", scene: metronomeScene(150), metronome: true }],
    judge: clickInTime,
  }),
  renderRow({
    id: "control-undeclared-delay", family: "control", authority: "manual", label: "Control: an undeclared delay judged as aligned",
    claim: `control: the alignment reader of ${MANUAL} (right meets left) on A delayed 50 ms declaring nothing (right) and B dry (left): nothing compensates an undeclared delay, so the lag reader must read differs`,
    seconds: TRAIN_SECONDS,
    renders: [{ label: "A delayed 50 ms (declares nothing), right; B dry, left", scene: split([{ on: "A", kind: "latency", script: scriptKey(50, null) }]) }],
    judge: splitLag(0),
  }),
  renderRow({
    id: "control-past-cap-as-aligned", family: "control", authority: "manual", label: "Control: a path past the cap judged as aligned",
    claim: `control: the alignment reader on A at 150 ms (right) and B dry (left), past the 100 ms limit: must read differs`,
    seconds: TRAIN_SECONDS,
    renders: [{ label: "A 150 ms, right; B dry, left", scene: split([latent("A", 150)]) }],
    judge: splitLag(0),
  }),
  renderRow({
    id: "control-onset-off-timeline", family: "control", authority: "source", label: "Control: the timeline read 10 ms off",
    claim: "control: pdc-timeline-baseline's onset reader judged at round(0.26 s × rate), 10 ms after the frame the impulse lands on: the onset reader's positive control, must read differs",
    seconds: TRAIN_SECONDS,
    renders: [{ label: "A alone, no latency", scene: { regions: { A: TRAIN.key } } }],
    judge: onTimeline(0, 10),
  }),
  renderRow({
    id: "control-click-uncompensated", family: "control", authority: "manual", label: "Control: the click judged at the uncompensated offset",
    claim: `control: pdc-metronome-under-cap's nearest-click reader judged at −80 ms (where an undelayed click would land after the trim) on the same render: the click reader's positive control, must read differs`,
    seconds: TRAIN_SECONDS,
    renders: [{ label: "metronome; A 80 ms and B dry, both hard right, impulses on the beats", scene: metronomeScene(80), metronome: true }],
    judge: clickAt(-80),
  }),
  renderRow({
    id: "control-post-return-undeclared", family: "control", authority: "manual", label: "Control: an undeclared Post return judged as one peak",
    claim: `control: pdc-fx-return-post-single-peak's single-peak reader on its scene with fx carrying the 50 ms delay that declares nothing: nothing compensates it, so each channel holds the dry impulse and the return 50 ms later, two peaks, and the reader must read differs: the single-peak reader's positive control`,
    seconds: PULSE_SECONDS,
    renders: [{
      label: "A at centre, Post send −6 dB into fx carrying 50 ms undeclared, one impulse",
      scene: postReturn({ on: FX.key, kind: "latency", script: scriptKey(50, null) }),
    }],
    judge: singlePeak,
  }),
];
