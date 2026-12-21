// Plain Node must load this file: no SDK value imports (the scene types are type-only).
/**
 * Family 7 (solo, manual: mixer.md §1.9) and family 8 (solo, source: `crates/engine/src/audio_unit/mod.rs`
 * `update_solo`, lines in UPDATE_SOLO), plus the positive controls of the tone-silence and the tone-gain readers.
 *
 * Each unit plays its own tone (A 440 Hz, B 660 Hz, C 990 Hz, each −20 dBFS), so one render tells which units are
 * heard: every tone is read on its own DFT bin over the settled window (0.25–0.75 s, 0.5 s: 220, 330 and 495 whole
 * cycles at both page rates, so the bins are orthogonal and no tone leaks into another's). A heard unit is judged by
 * its tone's gain against its input (`differs` when it is gone, never an error); a silenced unit by its tone under
 * −120 dBFS, floored on the loudest tone of the same channel (a passing silence is floored on another unit's tone). Every judged channel must peak at −60 dBFS or more, so a
 * render that carried nothing throws instead of reading every unit silent.
 *
 * What the source predicts (`update_solo`): while any unit is soloed, a strip is forced silent unless it is soloed,
 * the output unit, or virtually soloed. Virtual solo comes from two walks: from each soloed unit along everything it
 * feeds (its output, its audio sinks and its sends) recursively, and from each soloed BUS to all its feeders (routed
 * units, aux senders, sinks), recursively. The members of a soloed bus (the units routed into it, at any depth) start
 * the first walk too, so they keep their FX returns; a unit that only sends into the bus does not. The master's own solo does not count. A silenced unit's sends and sinks are
 * silenced with it (`SendParams.silent`), a Pre send included, which taps `pre_strip()` (`audio_unit/routing.rs`
 * `resolve_sends`, flow.ts ROUTING_TAP) before the strip whose `forced_silent` applies. The `solo-sink-*` rows render the sink half.
 */
import { sineSignal, type AesSignal } from "../audioEffectSemanticsSignals";
import { peakDb } from "../audioEffectSemanticsReaders";
import { fmt, LEVEL_FLOOR_DB, LevelFloorError } from "../audioEffectSemanticsJudges";
import { judgeAll, judgeToneGainDb, judgeToneSilent, type MrStatus, type MrVerdict } from "../mixerRoutingJudges";
import type { SceneSpec, StripSettings, UnitKey } from "../mixerRoutingScene";
import { CHANNELS, DRY, FX, G, inputOf, settled, TONE_SECONDS } from "./common";
import { renderRow, type MrAnyRow, type MrContext, type MrJudge } from "./types";

const SOLO_DBFS = -20;
const tone = (hz: number) => ({ hz, signal: sineSignal(hz, SOLO_DBFS, TONE_SECONDS) });

/** Each unit's own tone */
export const SOLO_TONES: Readonly<Record<UnitKey, { hz: number; signal: AesSignal }>> = {
  A: tone(440),
  B: tone(660),
  C: tone(990),
};

export const SOLO_SIGNALS: readonly AesSignal[] = Object.values(SOLO_TONES).map(({ signal }) => signal);

/** Each named unit playing its own tone */
const regionsOf = (...units: UnitKey[]): SceneSpec["regions"] =>
  Object.fromEntries(units.map((unit) => [unit, SOLO_TONES[unit].signal.key]));

const SOLO: StripSettings = { solo: true };
/** A tone heard twice in phase: its own output and a send at unity */
export const TWO_PATHS_DB = 20 * Math.log10(2);
/** The FX path's level in the solo-bus-*-fx-return rows: off unity, so the level that is left names its path */
export const FX_PATH_DB = -6;
/** A's two paths there: its group at 0 dB plus the FX bus at FX_PATH_DB */
export const GROUP_AND_FX_DB = 20 * Math.log10(1 + 10 ** (FX_PATH_DB / 20));

/** What a render should hold: each unit's tone at a gain in dB against its input, or silent */
type Heard = Partial<Record<UnitKey, number | "silent">>;

/**
 * One render's parts. With `floorChannels` (a companion render of the same units) the level floor and every silence's
 * floor are read there instead: a main render that went silent as a whole then reads its heard tones at −inf,
 * `differs`, rather than throwing for want of a floor.
 */
function judgeRender(
  holds: MrStatus, channels: readonly Float32Array[], expect: Heard, ctx: MrContext, label: string,
  floorChannels?: readonly Float32Array[],
): Record<string, MrVerdict> {
  const window = settled(ctx.rate);
  const entries = Object.entries(expect) as [UnitKey, number | "silent"][];
  // every tone of the render: a silence can only pass on another tone (its own reads under −120 dBFS), and a tone
  // that is there reads differs instead of throwing for want of a floor
  const floorHz = entries.map(([unit]) => SOLO_TONES[unit].hz);
  const parts: Record<string, MrVerdict> = {};
  CHANNELS.forEach((name, c) => {
    const out = channels[c];
    if (out === undefined) throw new Error(`${label} has no ${name} channel`);
    const floorOut = floorChannels === undefined ? out : floorChannels[c];
    if (floorOut === undefined) throw new Error(`the floor render of ${label} has no ${name} channel`);
    const peak = peakDb(floorOut, window[0], window[1]);
    if (!(peak >= LEVEL_FLOOR_DB)) {
      throw new LevelFloorError(`${floorChannels === undefined ? label : `the floor render of ${label}`}, ${name}, peaks at ${fmt(peak)} dBFS, under the ${LEVEL_FLOOR_DB} dBFS floor`);
    }
    for (const [unit, e] of entries) {
      const { hz, signal } = SOLO_TONES[unit];
      const input = inputOf(ctx, signal.key);
      parts[`${label}${unit} ${name}`] = e === "silent"
        ? judgeToneSilent(holds, out, hz, floorHz, window, ctx.rate, floorOut)
        : judgeToneGainDb(holds, out, input[c], hz, e, window, ctx.rate);
    }
  });
  return parts;
}

/** Render i holds `expect[i]`; the first render's parts are named by unit alone, later ones with a "companion " prefix */
const heard = (...expect: Heard[]) => (holds: MrStatus): MrJudge => (renders, ctx) =>
  judgeAll(holds, Object.assign({}, ...expect.map((e, i) =>
    judgeRender(holds, renders[i], e, ctx, i === 0 ? "" : i === 1 ? "companion " : `render ${i} `))));

/**
 * The main render (render 0) holds `main`, floored on the companion (render 1, the same scene with nothing soloed),
 * which holds `companion` on its own floor: for rows whose likeliest break silences the whole master.
 */
const heardAgainstCompanion = (main: Heard, companion: Heard) => (holds: MrStatus): MrJudge => (renders, ctx) => {
  const [first, second] = renders;
  if (second === undefined) throw new Error("the row has no companion render");
  return judgeAll(holds, {
    ...judgeRender(holds, first, main, ctx, "", second),
    ...judgeRender(holds, second, companion, ctx, "companion "),
  });
};

const UPDATE_SOLO = "source: crates/engine/src/audio_unit/mod.rs update_solo (~899-1005)";

/** solo-mutes-others' scene: A and B straight to the master, A soloed when `solo` */
const twoUnits = (solo: boolean): SceneSpec => ({ regions: regionsOf("A", "B"), strips: { A: { solo } } });

/** A soloed and B unsoloed, each with a Post send to fx, A's own output into the muted dry bus; B to the master */
const senderScene = (solo: boolean): SceneSpec => ({
  regions: regionsOf("A", "B", "C"),
  buses: [FX, DRY],
  routes: { A: DRY.key },
  strips: { A: { solo }, B: { solo }, [DRY.key]: { mute: true } },
  sends: [{ from: "A", to: FX.key }],
});

/** A and B into g, C to the master; A soloed when `solo` */
const memberScene = (solo: boolean): SceneSpec =>
  ({ regions: regionsOf("A", "B", "C"), buses: [G], routes: { A: G.key, B: G.key }, strips: { A: { solo } } });
/** A soloed into g; B, not soloed, to the master with a Pre send into g; C to the master; A soloed when `solo` */
const preSendScene = (solo: boolean): SceneSpec => ({
  regions: regionsOf("A", "B", "C"),
  buses: [G],
  routes: { A: G.key },
  strips: { A: { solo } },
  sends: [{ from: "B", to: G.key, routing: "pre" }],
});
/** A into g with a Post send to fx (its strip at FX_PATH_DB, to the master), B to the master; g soloed when `solo` */
const groupSendScene = (solo: boolean): SceneSpec => ({
  regions: regionsOf("A", "B"),
  buses: [G, FX],
  routes: { A: G.key },
  strips: { [G.key]: { solo }, [FX.key]: { volumeDb: FX_PATH_DB } },
  sends: [{ from: "A", to: FX.key }],
});
/** A's output into the muted dry bus, a Post send into g and one to fx (its strip at FX_PATH_DB), C to the master; g soloed when `solo` */
const senderOnlyScene = (solo: boolean): SceneSpec => ({
  regions: regionsOf("A", "C"),
  buses: [G, FX, DRY],
  routes: { A: DRY.key },
  strips: { [G.key]: { solo }, [FX.key]: { volumeDb: FX_PATH_DB }, [DRY.key]: { mute: true } },
  sends: [{ from: "A", to: G.key }, { from: "A", to: FX.key }],
});
/** The Sink rows' bus level: off unity, so a unit heard at it came through its Sink and g */
export const SINK_BUS_DB = -6;
/** A with a Sink into g (g at SINK_BUS_DB), B to the master; `solo` soloed, or nothing */
const sinkScene = (solo: "A" | "g" | null): SceneSpec => ({
  regions: regionsOf("A", "B"),
  buses: [G],
  strips: { A: { solo: solo === "A" }, [G.key]: { volumeDb: SINK_BUS_DB, solo: solo === "g" } },
  devices: [{ on: "A", kind: "sink", into: G.key }],
});
/** A into g, B with a Sink into g, C to the master; A soloed when `solo` */
const silencedSinkScene = (solo: boolean): SceneSpec => ({
  regions: regionsOf("A", "B", "C"),
  buses: [G],
  routes: { A: G.key },
  strips: { A: { solo }, [G.key]: { volumeDb: SINK_BUS_DB } },
  devices: [{ on: "B", kind: "sink", into: G.key }],
});
/** A and the master soloed, B to the master */
const masterAndMemberScene: SceneSpec = { regions: regionsOf("A", "B"), strips: { A: SOLO, master: SOLO } };
/** A into g, B and C to the master; the master soloed when `solo` */
const masterSoloScene = (solo: boolean): SceneSpec =>
  ({ regions: regionsOf("A", "B", "C"), buses: [G], routes: { A: G.key }, strips: { master: { solo } } });
/** A into inner into outer, C into outer, B to the master; A soloed when `solo` */
const nestedScene = (solo: boolean): SceneSpec => ({
  regions: regionsOf("A", "B", "C"),
  buses: [{ key: "outer", kind: "bus" }, { key: "inner", kind: "bus", into: "outer" }],
  routes: { A: "inner", C: "outer" },
  strips: { A: { solo } },
});
/** The master at −6 dB, A and B to the master; A soloed when `solo` */
const masterStripScene = (solo: boolean): SceneSpec =>
  ({ regions: regionsOf("A", "B"), strips: { A: { solo }, master: { volumeDb: -6 } } });

export const SOLO_ROWS: readonly MrAnyRow[] = [
  renderRow({
    id: "solo-mutes-others", family: "solo", authority: "manual", label: "Solo mutes the other channels",
    claim: "\"Solos this channel, muting all non-soloed channels\" (mixer.md §1.9 Mute / Solo) — A and B straight to the master, A soloed: A at 0 dB, B silent",
    seconds: TONE_SECONDS,
    renders: [{ label: "A soloed, B not, both to the master", scene: twoUnits(true) }],
    judge: heard({ A: 0, B: "silent" }),
  }),
  renderRow({
    id: "solo-member-keeps-bus", family: "solo", authority: "source", label: "A soloed bus member keeps its bus",
    claim: `${UPDATE_SOLO}: the output walk from a soloed unit keeps its bus audible — A and B into g, C to the master, A soloed: A at 0 dB, B and C silent; the same scene with nothing soloed (companion) carries the floor, so a master gone silent as a whole reads differs`,
    seconds: TONE_SECONDS,
    renders: [
      { label: "A and B into g, C to the master, A soloed", scene: memberScene(true) },
      { label: "nothing soloed (companion, the floor)", scene: memberScene(false) },
    ],
    judge: heardAgainstCompanion({ A: 0, B: "silent", C: "silent" }, { A: 0, B: 0, C: 0 }),
  }),
  renderRow({
    id: "solo-bus-keeps-feeders", family: "solo", authority: "source", label: "A soloed bus keeps its members and its senders",
    claim: `${UPDATE_SOLO}: the input walk from a soloed bus keeps its routed units and its aux senders — A into g, B with a Post send to g (its own output into the muted dry bus), C to the master, g soloed: A and B at 0 dB, C silent`,
    seconds: TONE_SECONDS,
    renders: [{
      label: "A into g, B's send to g, C to the master, g soloed",
      scene: {
        regions: regionsOf("A", "B", "C"),
        buses: [G, DRY],
        routes: { A: G.key, B: DRY.key },
        strips: { [G.key]: SOLO, [DRY.key]: { mute: true } },
        sends: [{ from: "B", to: G.key }],
      },
    }],
    judge: heard({ A: 0, B: 0, C: "silent" }),
  }),
  renderRow({
    id: "solo-sender-keeps-fx-return", family: "solo", authority: "manual", label: "A soloed sender keeps its FX return",
    claim: "\"The buses it feeds, through its output or its sends, stay audible, so a soloed track keeps its FX returns.\" (mixer.md §1.9 Mute / Solo) — A soloed with a Post send to fx (its own output into the muted dry bus), B soloed to the master as the floor: A's return and B at 0 dB, C (to the master, not soloed) silent; with nothing soloed (companion) all three at 0 dB",
    seconds: TONE_SECONDS,
    renders: [
      { label: "A and B soloed, A's send to fx, return beside B", scene: senderScene(true) },
      { label: "nothing soloed (companion)", scene: senderScene(false) },
    ],
    judge: heard({ A: 0, B: 0, C: "silent" }, { A: 0, B: 0, C: 0 }),
  }),
  renderRow({
    id: "solo-silences-pre-send", family: "solo", authority: "manual",
    label: "A unit silenced by solo feeds no bus, its Pre send included",
    claim: `"Solos this channel, muting all non-soloed channels, their sends included." (mixer.md §1.9 Mute / Solo) — A soloed into G keeps G audible; B, not soloed, to the master with a Pre send into G: A at 0 dB, B and C silent; with nothing soloed (companion) B reads ${fmt(TWO_PATHS_DB)} dB, its own output plus the Pre send, so the send is proven to reach G`,
    seconds: TONE_SECONDS,
    renders: [
      { label: "A soloed into G, B to the master with a Pre send to G, C to the master", scene: preSendScene(true) },
      { label: "nothing soloed (companion)", scene: preSendScene(false) },
    ],
    judge: heard({ A: 0, B: "silent", C: "silent" }, { A: 0, B: TWO_PATHS_DB, C: 0 }),
  }),
  renderRow({
    id: "solo-bus-keeps-member-fx-return", family: "solo", authority: "manual", label: "A soloed bus keeps its members' FX returns",
    claim: `"A soloed bus keeps its members, the tracks and buses routed into it, with their FX returns." (mixer.md §1.9 Mute / Solo) — A into g with a Post send to fx, fx at ${FX_PATH_DB} dB to the master, B to the master, g soloed: A at ${fmt(GROUP_AND_FX_DB)} dB (through g and through fx), B silent; the same with nothing soloed (companion), B at 0 dB. A at 0 dB is the return dropped (openDAW#643)`,
    seconds: TONE_SECONDS,
    renders: [
      { label: "A into g with a send to fx, B to the master, g soloed", scene: groupSendScene(true) },
      { label: "nothing soloed (companion)", scene: groupSendScene(false) },
    ],
    judge: heard({ A: GROUP_AND_FX_DB, B: "silent" }, { A: GROUP_AND_FX_DB, B: 0 }),
  }),
  renderRow({
    id: "solo-bus-sender-drops-other-fx-return", family: "solo", authority: "source", label: "A unit that only sends into a soloed bus does not keep its other FX returns",
    claim: `${UPDATE_SOLO}: only a soloed unit and the members of a soloed bus start the output walk, so an aux sender kept by the bus does not keep the other buses it sends to — A's own output into the muted dry bus, a Post send into g and one to fx (fx at ${FX_PATH_DB} dB), C to the master, g soloed: A at 0 dB (through g alone), C silent; with nothing soloed (companion) A reads ${fmt(GROUP_AND_FX_DB)} dB, both sends`,
    seconds: TONE_SECONDS,
    renders: [
      { label: "A sends into g and fx, C to the master, g soloed", scene: senderOnlyScene(true) },
      { label: "nothing soloed (companion)", scene: senderOnlyScene(false) },
    ],
    judge: heard({ A: 0, C: "silent" }, { A: GROUP_AND_FX_DB, C: 0 }),
  }),
  renderRow({
    id: "solo-sink-track-keeps-bus", family: "solo", authority: "manual", label: "A soloed track keeps the bus its Sink feeds",
    claim: `"Solo treats the Sink like a routing: soloing the track keeps its bus audible" (sink.md §4) — A with a Sink into g (g at ${SINK_BUS_DB} dB), B to the master, A soloed: A at ${SINK_BUS_DB} dB (through g), B silent; with nothing soloed (companion) A at ${SINK_BUS_DB} dB, B at 0 dB`,
    seconds: TONE_SECONDS,
    renders: [
      { label: "A sunk into g, B to the master, A soloed", scene: sinkScene("A") },
      { label: "nothing soloed (companion, the floor)", scene: sinkScene(null) },
    ],
    judge: heardAgainstCompanion({ A: SINK_BUS_DB, B: "silent" }, { A: SINK_BUS_DB, B: 0 }),
  }),
  renderRow({
    id: "solo-sink-bus-keeps-track", family: "solo", authority: "manual", label: "A soloed bus keeps the track whose Sink feeds it",
    claim: `"soloing the bus keeps the track audible" (sink.md §4) — A with a Sink into g (g at ${SINK_BUS_DB} dB), B to the master, g soloed: A at ${SINK_BUS_DB} dB (through g), B silent; with nothing soloed (companion) A at ${SINK_BUS_DB} dB, B at 0 dB`,
    seconds: TONE_SECONDS,
    renders: [
      { label: "A sunk into g, B to the master, g soloed", scene: sinkScene("g") },
      { label: "nothing soloed (companion, the floor)", scene: sinkScene(null) },
    ],
    judge: heardAgainstCompanion({ A: SINK_BUS_DB, B: "silent" }, { A: SINK_BUS_DB, B: 0 }),
  }),
  renderRow({
    id: "solo-silences-sink", family: "solo", authority: "source", label: "A unit silenced by solo feeds no bus through its Sink",
    claim: `${UPDATE_SOLO}: a silenced unit's sinks are silenced with its strip — A soloed into g (at ${SINK_BUS_DB} dB) keeps g audible; B, not soloed, has a Sink into g; C to the master: A at ${SINK_BUS_DB} dB, B and C silent; with nothing soloed (companion) B reads ${SINK_BUS_DB} dB, so its Sink is proven to reach g`,
    seconds: TONE_SECONDS,
    renders: [
      { label: "A soloed into g, B sunk into g, C to the master", scene: silencedSinkScene(true) },
      { label: "nothing soloed (companion, the floor)", scene: silencedSinkScene(false) },
    ],
    judge: heardAgainstCompanion({ A: SINK_BUS_DB, B: "silent", C: "silent" }, { A: SINK_BUS_DB, B: SINK_BUS_DB, C: 0 }),
  }),
  renderRow({
    id: "solo-on-master-does-not-count", family: "solo", authority: "manual", label: "The master's solo keeps no channel audible",
    claim: "\"The master has no solo.\" (mixer.md §1.9 Mute / Solo) — A and the master soloed, B to the master: A at 0 dB, B silent (a master solo that counted would keep every unit that feeds the master)",
    seconds: TONE_SECONDS,
    renders: [{ label: "A and the master soloed, B to the master", scene: masterAndMemberScene }],
    judge: heard({ A: 0, B: "silent" }),
  }),
  renderRow({
    id: "solo-on-master-silences-nothing", family: "solo", authority: "source", label: "Solo on the master silences nothing",
    claim: `${UPDATE_SOLO}: "The master has no solo" (mixer.md §1.9), its own solo field does not count — master soloed, A into g, B and C to the master: all at 0 dB; the same scene with nothing soloed (companion) carries the floor, so a master gone silent as a whole reads differs`,
    seconds: TONE_SECONDS,
    renders: [
      { label: "master soloed, A into g, B and C to the master", scene: masterSoloScene(true) },
      { label: "nothing soloed (companion, the floor)", scene: masterSoloScene(false) },
    ],
    judge: heardAgainstCompanion({ A: 0, B: 0, C: 0 }, { A: 0, B: 0, C: 0 }),
  }),
  renderRow({
    id: "solo-nested-keeps-both-buses", family: "solo", authority: "source", label: "A soloed member two buses deep keeps both buses",
    claim: `${UPDATE_SOLO}: the output walk recurses — A into inner, inner into outer, C into outer, B to the master, A soloed: A at 0 dB, B and C silent; the same scene with nothing soloed (companion) carries the floor, so a master gone silent as a whole reads differs`,
    seconds: TONE_SECONDS,
    renders: [
      { label: "A soloed into inner into outer, C into outer, B to the master", scene: nestedScene(true) },
      { label: "nothing soloed (companion, the floor)", scene: nestedScene(false) },
    ],
    judge: heardAgainstCompanion({ A: 0, B: "silent", C: "silent" }, { A: 0, B: 0, C: 0 }),
  }),
  renderRow({
    id: "solo-master-strip-applied", family: "solo", authority: "source", label: "Solo leaves the master's strip applied",
    claim: `${UPDATE_SOLO}: the output unit is exempt from solo silencing (is_output) and its strip still applies — master at −6 dB, A soloed, B to the master: A at −6 dB, B silent; the same scene with nothing soloed (companion) carries the floor, so a master gone silent as a whole reads differs`,
    seconds: TONE_SECONDS,
    renders: [
      { label: "master at −6 dB, A soloed, B to the master", scene: masterStripScene(true) },
      { label: "master at −6 dB, nothing soloed (companion, the floor)", scene: masterStripScene(false) },
    ],
    judge: heardAgainstCompanion({ A: -6, B: "silent" }, { A: -6, B: -6 }),
  }),
  renderRow({
    id: "control-solo-as-if-off", family: "control", authority: "manual", label: "Control: solo read as if it did nothing",
    claim: "control: solo-mutes-others' reader (A at 0 dB, B silent) on its scene with nothing soloed, the render solo would give if it did nothing, must read differs on B's silence: the silence reader's positive control",
    seconds: TONE_SECONDS,
    renders: [{ label: "A and B to the master, nothing soloed", scene: twoUnits(false) }],
    judge: heard({ A: 0, B: "silent" }),
  }),
  renderRow({
    id: "control-master-strip-at-unity", family: "control", authority: "source", label: "Control: the master strip's −6 dB read at 0 dB",
    claim: "control: solo-master-strip-applied's renders and reader with A judged at 0 dB instead of the master's −6 dB (B silent and the companion at −6 dB, as in the row): must read differs on A's gain alone: the tone-gain reader's positive control",
    seconds: TONE_SECONDS,
    renders: [
      { label: "master at −6 dB, A soloed, B to the master", scene: masterStripScene(true) },
      { label: "master at −6 dB, nothing soloed (companion, the floor)", scene: masterStripScene(false) },
    ],
    judge: heardAgainstCompanion({ A: 0, B: "silent" }, { A: -6, B: -6 }),
  }),
];
