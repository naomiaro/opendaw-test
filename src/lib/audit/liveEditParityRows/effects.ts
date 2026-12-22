import { IndexedBox, type Box } from "@opendaw/lib-box";
import { EffectFactories, type EffectBox, type EffectFactory, type Project } from "@opendaw/studio-core";
import { audioEffectsFieldOf } from "@/lib/adapterUtils";
import { boolField, floatField, intField } from "@/lib/deviceFields";
import { insertEffectAt } from "@/lib/fxContainers";
import { unitOf } from "./base";
import { exact, single, type BaseRefs, type Build, type ParityRow } from "./types";

export type Settings = (box: Box) => void;
export interface Device { factory: () => EffectFactory; settings: Settings }

const floats = (values: Readonly<Record<string, number>>): Settings => (box) =>
  Object.entries(values).forEach(([path, value]) => floatField(box, path).setValue(value));

/** The factories are read when a row runs: `@opendaw/studio-core` has no index to import in Node */
export const DEVICES = {
  // bits only: with `crush` the sample hold counts from the device's first frame for good, so no edit made later can line up
  crusher: { factory: () => EffectFactories.Crusher, settings: (box) => intField(box, "bits").setValue(4) },
  compressor: { factory: () => EffectFactories.Compressor, settings: floats({ threshold: -30, ratio: 6, attack: 5, release: 60 }) },
  lookahead: { factory: () => EffectFactories.Compressor, settings: (box) => { floats({ threshold: -30, ratio: 6 })(box); boolField(box, "lookahead").setValue(true); } },
  // free time of 100 ms, both sides, a short feedback: the line forgets what it held before the edit
  delay: { factory: () => EffectFactories.Delay, settings: floats({ delayMusical: 0, delayMillis: 100, preSyncTimeLeft: 0, feedback: 0.1, wet: -6 }) },
  reverb: { factory: () => EffectFactories.Reverb, settings: floats({ decay: 0, wet: -6 }) },
  revamp: { factory: () => EffectFactories.Revamp, settings: (box) => { boolField(box, "lowBell.enabled").setValue(true); floats({ "lowBell.frequency": 300, "lowBell.gain": -12 })(box); } },
  fold: { factory: () => EffectFactories.Fold, settings: floats({ drive: 12 }) },
} satisfies Readonly<Record<string, Device>>;
type DeviceId = keyof typeof DEVICES;

export const insert = (id: DeviceId, index?: number, extra: Settings = () => {}): Build => (project, refs) => {
  const field = audioEffectsFieldOf(project, unitOf(project, refs));
  project.editing.modify(() => {
    const box = insertEffectAt(project, field, DEVICES[id].factory(), index);
    DEVICES[id].settings(box);
    extra(box);
  });
};
export const effectAt = (project: Project, refs: BaseRefs, index: number): EffectBox => {
  const box = IndexedBox.collectIndexedBoxes(audioEffectsFieldOf(project, unitOf(project, refs)))[index];
  if (box === undefined) throw new Error(`no effect at place ${index}`);
  return box as unknown as EffectBox;
};
export const change = (index: number, settings: Settings): Build => (project, refs) =>
  void project.editing.modify(() => settings(effectAt(project, refs, index)));
export const enable = (index: number, enabled: boolean): Build => change(index, (box) => boolField(box, "enabled").setValue(enabled));
export const remove = (index: number): Build => (project, refs) =>
  void project.editing.modify(() => effectAt(project, refs, index).delete());
export const move = (from: number, to: number): Build => (project, refs) => {
  const field = audioEffectsFieldOf(project, unitOf(project, refs));
  project.editing.modify(() => project.api.moveEffects(field, [effectAt(project, refs, from)], to));
};
export const all = (...builds: Build[]): Build => (project, refs) => builds.forEach((build) => build(project, refs));

const CHAIN = all(insert("crusher"), insert("compressor"));
const DETECTOR = "the compressor's envelope still holds the level it had before the edit";
const LINE = "the delay line holds other echoes than a project that had the edit from the start";
const ROOM = "the reverb's tail holds other sound than a project that had the edit from the start";
const FILTER = "the filter's memory of the sound before the edit rings out";
const row = (id: string, label: string, apply: Build, settleSeconds: number, reason: string, setup?: Build, affected = false): ParityRow =>
  single("effects", "audio", id, label, apply, exact(reason, { settleSeconds, bystander: affected ? "affected" : "untouched" }), setup);

export const EFFECT_ROWS: readonly ParityRow[] = [
  row("insert-crusher", "Crusher inserted into an empty chain", insert("crusher"), 0.05, "the anti-alias filter is a few samples long"),
  row("insert-compressor", "Compressor inserted", insert("compressor"), 2, DETECTOR),
  row("insert-lookahead", "Compressor with lookahead inserted: latency appears", insert("lookahead"), 2, DETECTOR, undefined, true),
  row("insert-fold", "Fold inserted: latency appears", insert("fold"), 0.05, "the oversampling filter is a few samples long", undefined, true),
  row("insert-delay", "Delay inserted", insert("delay"), 2, LINE),
  row("insert-reverb", "Reverb inserted", insert("reverb"), 2.7, ROOM),
  row("insert-first", "Revamp inserted before Crusher and Compressor", insert("revamp", 0), 2, DETECTOR, CHAIN),
  row("insert-middle", "Revamp inserted between Crusher and Compressor", insert("revamp", 1), 2, DETECTOR, CHAIN),
  row("insert-last", "Revamp inserted after Crusher and Compressor", insert("revamp", 2), 0.5, FILTER, CHAIN),
  row("delete", "Crusher deleted from in front of the Compressor", remove(0), 2, DETECTOR, CHAIN),
  row("delete-lookahead", "Compressor with lookahead deleted: latency goes", remove(0), 0.05, "the delay compensation is one lookahead long", insert("lookahead"), true),
  row("reorder", "Compressor moved in front of the Crusher", move(1, 0), 2, DETECTOR, CHAIN),
  row("bypass", "Compressor bypassed", enable(1, false), 0.05, "a bypassed device is passed by", CHAIN),
  row("unbypass", "Compressor un-bypassed", enable(1, true), 2, DETECTOR, all(CHAIN, enable(1, false))),
  row("unbypass-reverb", "Reverb un-bypassed", enable(0, true), 2.7, ROOM, all(insert("reverb"), enable(0, false))),
  row("change-compressor", "Compressor threshold −30 → −45 dB", change(0, floats({ threshold: -45 })), 2, DETECTOR, insert("compressor")),
  row("change-delay", "Delay time 100 → 60 ms", change(0, floats({ delayMillis: 60 })), 2, LINE, insert("delay")),
  row("change-revamp", "Revamp bell −12 → +9 dB", change(0, floats({ "lowBell.gain": 9 })), 0.5, FILTER, insert("revamp")),
];
