import { describe, expect, it, vi } from "vitest";
import { UUID } from "@opendaw/lib-std";
import type { Box } from "@opendaw/lib-box";
import { CaptureAudioBox, type AudioUnitBox, type FxBundlerMappingBox } from "@opendaw/studio-boxes";
import {
  AudioCompositeAdapter, AudioFxBundlerDeviceBoxAdapter, AudioUnitBoxAdapter, DeviceHost, FrequencySplitBoxAdapter,
  PluginAudioEffectAdapter, SchemaParameters,
} from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";
import { audioEffectHostFixture as bareHostFixture, transact } from "@/lib/testing/boxGraphFixtures";
import { boolField, floatField, intField } from "@/lib/deviceFields";
import { FX_ROWS, STEREO_TOOL_VOLUME, maximizerLookAheadFrames, maxAbsDiff, resolveRows, rmsDb, sampleExact } from "./fxContainers";

// The package index reaches for AudioWorkletNode, which Node does not have: the module under test gets the factories
// from their own file instead (vi.mock is hoisted above the imports)
vi.mock("@opendaw/studio-core", async () => ({
  EffectFactories: (await import("../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js")).EffectFactories,
}));

const ALL_IDS = [
  "empty-frequency-split-2", "empty-frequency-split-3", "empty-frequency-split-4", "empty-stereo-split",
  "empty-mid-side", "empty-fx-composite", "empty-bundler", "bundler-equals-chain", "macro-offset", "macro-clamp",
  "macro-reversed", "macro-switch", "composite-dry-wet", "solo-across-layers", "mid-side-latency-aligned",
  "crossover-out-of-order", "control-differs",
];

/** The shared fixture's unit has no capture, which the unit's adapter refuses; the page's Tape unit has one */
function audioEffectHostFixture() {
  const fx = bareHostFixture();
  transact(fx.boxGraph, () => fx.unit.capture.refer(CaptureAudioBox.create(fx.boxGraph, UUID.generate())));
  return fx;
}

const RATE = 48_000;
const SECONDS = 2;

const rowOf = (id: string) => {
  const row = FX_ROWS.find(candidate => candidate.id === id);
  if (row === undefined) throw new Error(`no row ${id}`);
  return row;
};

const sine = (hz: number, level: number, frames = RATE * SECONDS): Float32Array =>
  Float32Array.from({ length: frames }, (_, n) => level * Math.sin((2 * Math.PI * hz * n) / RATE));

/** Left a 997 Hz sine at 0.5, right impulses at 0.9 every 0.37 s: the probe's shape */
const probe = (): Float32Array[] => {
  const right = new Float32Array(RATE * SECONDS);
  for (let n = 4096; n < right.length; n += Math.round(0.37 * RATE)) right[n] = 0.9;
  return [sine(997, 0.5), right];
};

const scaled = (channels: Float32Array[], gain: number): Float32Array[] =>
  channels.map(channel => channel.map(value => value * gain));

const delayed = (channels: Float32Array[], frames: number): Float32Array[] =>
  channels.map(channel => {
    const out = new Float32Array(channel.length);
    out.set(channel.subarray(0, channel.length - frames), frames);
    return out;
  });

const dbToGain = (db: number): number => 10 ** (db / 20);

describe("sampleExact", () => {
  it("reads equal arrays as equal", () => {
    const a = [sine(440, 0.5), sine(660, 0.25)];
    const b = a.map(channel => channel.slice());
    expect(sampleExact(a, b)).toEqual({ equal: true, firstDiffFrame: null, maxAbs: 0 });
  });

  it("finds one frame off by 1e-7", () => {
    const a = [sine(440, 0.5), sine(660, 0.25)];
    const b = a.map(channel => channel.slice());
    b[1][1234] = b[1][1234] + 1e-7;
    expect(b[1][1234], "the change survived the float32 rounding").not.toBe(a[1][1234]);
    const read = sampleExact(a, b);
    expect(read.equal).toBe(false);
    expect(read.firstDiffFrame).toBe(1234);
    expect(read.maxAbs).toBeGreaterThan(0);
    expect(read.maxAbs).toBeLessThan(1e-6);
  });

  it("reads a NaN as a difference of infinity", () => {
    const a = [sine(440, 0.5)];
    const b = [a[0].slice()];
    b[0][10] = Number.NaN;
    expect(sampleExact(a, b)).toEqual({ equal: false, firstDiffFrame: 10, maxAbs: Number.POSITIVE_INFINITY });
  });

  it("refuses renders of different shapes", () => {
    expect(() => sampleExact([new Float32Array(4)], [new Float32Array(5)])).toThrow();
    expect(() => sampleExact([new Float32Array(4)], [new Float32Array(4), new Float32Array(4)])).toThrow();
  });
});

describe("maxAbsDiff and rmsDb", () => {
  it("reads the largest difference", () => {
    const a = [new Float32Array([0, 0.5, -0.25]), new Float32Array([0, 0, 0])];
    const b = [new Float32Array([0, 0.25, -0.25]), new Float32Array([0, -0.5, 0])];
    expect(maxAbsDiff(a, b)).toBe(0.5);
  });

  it("reads a 0.5 sine at -9.03 dB and silence at -infinity", () => {
    const tone = sine(1000, 0.5);
    expect(rmsDb(tone, 0, tone.length)).toBeCloseTo(20 * Math.log10(0.5 / Math.SQRT2), 3);
    expect(rmsDb(new Float32Array(100), 0, 100)).toBe(Number.NEGATIVE_INFINITY);
  });

  it("refuses an empty or out-of-range window", () => {
    expect(() => rmsDb(new Float32Array(10), 5, 5)).toThrow();
    expect(() => rmsDb(new Float32Array(10), 0, 11)).toThrow();
  });
});

describe("the row table", () => {
  it("holds every claim row and the control, each id once", () => {
    expect(FX_ROWS.map(row => row.id).sort()).toEqual([...ALL_IDS].sort());
  });

  it("resolves all or one row and refuses an unknown id", () => {
    expect(resolveRows("all").length).toBe(FX_ROWS.length);
    expect(resolveRows(null).length).toBe(FX_ROWS.length);
    expect(resolveRows("macro-clamp").map(row => row.id)).toEqual(["macro-clamp"]);
    expect(() => resolveRows("nope")).toThrow(/nope/);
  });

  it("expects the control to differ, the out-of-order crossover to be reported and every other row as claimed", () => {
    expect(rowOf("control-differs").expected).toBe("differs");
    expect(rowOf("crossover-out-of-order").expected).toBe("reported");
    for (const row of FX_ROWS.filter(row => row.id !== "control-differs" && row.id !== "crossover-out-of-order")) {
      expect(row.expected, row.id).toBe("as-claimed");
    }
  });

  it("gives every row a label, a claim, a source and at least one render", () => {
    for (const row of FX_ROWS) {
      expect(row.label.length, row.id).toBeGreaterThan(0);
      expect(row.claim.length, row.id).toBeGreaterThan(0);
      expect(["sweep", "probe"], row.id).toContain(row.source);
      expect(row.renders.length, row.id).toBeGreaterThan(0);
    }
  });
});

describe("the Stereo Tool volume mapping the macro rows predict with", () => {
  it("is the mapping the SDK builds from the device's schema", () => {
    const fx = audioEffectHostFixture();
    const project = fx.project as unknown as Project;
    rowOf("macro-offset").reference!(project, fx.unit);
    const tool = deviceBoxes(project, fx.unit).find(box => box.name === "StereoToolDeviceBox")!;
    const volume = SchemaParameters.knob(fx.boxAdapters.adapterFor(tool, PluginAudioEffectAdapter).parameters, "volume");
    for (const unit of [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1]) {
      expect(STEREO_TOOL_VOLUME.y(unit), `unit ${unit}`).toBeCloseTo(volume.valueMapping.y(unit), 6);
    }
    expect(STEREO_TOOL_VOLUME.y(0.5), "the knob the macro rows start from is 0 dB").toBeCloseTo(0, 6);
  });
});

/** Every device box in the unit's chain, depth first, containers before their contents */
function deviceBoxes(project: Project, unit: AudioUnitBox): Box[] {
  const chainOf = (host: DeviceHost): Box[] => DeviceHost.chainOf(host, "audio")
    .mapOr(chain => chain.adapters(), []).flatMap(device => [device.box, ...nested(device.box)]);
  const nested = (box: Box): Box[] => {
    if (box.name === "AudioFxBundlerBox") return chainOf(project.boxAdapters.adapterFor(box, AudioFxBundlerDeviceBoxAdapter));
    if (["AudioEffectCompositeBox", "StereoCompositeBox", "MidSideCompositeBox", "FrequencySplitBox"].includes(box.name)) {
      return project.boxAdapters.adapterFor(box, AudioCompositeAdapter).entries.adapters().flatMap(cell => chainOf(cell));
    }
    return [];
  };
  return chainOf(project.boxAdapters.adapterFor(unit, AudioUnitBoxAdapter));
}

/** The unit's chain as a tree of box names: a container lists its cells, each cell its devices */
function chainTree(project: Project, unit: AudioUnitBox): unknown[] {
  const describe = (box: Box): unknown => {
    if (box.name === "AudioFxBundlerBox") {
      const adapter = project.boxAdapters.adapterFor(box, AudioFxBundlerDeviceBoxAdapter);
      return { [box.name]: DeviceHost.chainOf(adapter, "audio").mapOr(chain => chain.adapters(), []).map(d => describe(d.box)) };
    }
    if (["AudioEffectCompositeBox", "StereoCompositeBox", "MidSideCompositeBox", "FrequencySplitBox"].includes(box.name)) {
      const cells = project.boxAdapters.adapterFor(box, AudioCompositeAdapter).entries.adapters();
      return { [box.name]: cells.map(cell => DeviceHost.chainOf(cell, "audio").mapOr(chain => chain.adapters(), []).map(d => describe(d.box))) };
    }
    return box.name;
  };
  return DeviceHost.chainOf(project.boxAdapters.adapterFor(unit, AudioUnitBoxAdapter), "audio")
    .mapOr(chain => chain.adapters(), []).map(device => describe(device.box));
}

/** Runs the row's reference build (or the render build at `renderIndex`) on a fresh fixture */
function built(id: string, which: "reference" | number) {
  const fx = audioEffectHostFixture();
  const project = fx.project as unknown as Project;
  const row = rowOf(id);
  const build = which === "reference" ? row.reference : row.renders[which].build;
  if (build === null) throw new Error(`${id} has no reference build`);
  build(project, fx.unit);
  return { ...fx, project, tree: chainTree(project, fx.unit), boxes: deviceBoxes(project, fx.unit) };
}

const splitAdapter = (project: Project, boxes: Box[]) =>
  project.boxAdapters.adapterFor(boxes.find(box => box.name === "FrequencySplitBox")!, FrequencySplitBoxAdapter);

const mappingsOf = (project: Project, boxes: Box[]): FxBundlerMappingBox[] => {
  const bundler = project.boxAdapters.adapterFor(boxes.find(box => box.name === "AudioFxBundlerBox")!, AudioFxBundlerDeviceBoxAdapter);
  return bundler.macros.adapters().flatMap(macro => macro.mappings.adapters().map(mapping => mapping.box));
};

const macroValueOf = (project: Project, boxes: Box[]): number => {
  const bundler = project.boxAdapters.adapterFor(boxes.find(box => box.name === "AudioFxBundlerBox")!, AudioFxBundlerDeviceBoxAdapter);
  const macros = bundler.macros.adapters();
  expect(macros).toHaveLength(1);
  return macros[0].box.value.getValue();
};

describe("every build runs on a box graph and leaves the row's devices", () => {
  it("leaves nothing on the bare fixture before a build", () => {
    const fx = audioEffectHostFixture();
    expect(chainTree(fx.project as unknown as Project, fx.unit)).toEqual([]);
  });

  it.each([2, 3, 4])("empty-frequency-split-%i: a split with that many empty bands", count => {
    const { tree, project, boxes } = built(`empty-frequency-split-${count}`, 0);
    expect(tree).toEqual([{ FrequencySplitBox: Array.from({ length: count }, () => []) }]);
    expect(splitAdapter(project, boxes).crossoverCount).toBe(count - 1);
  });

  it("empty-stereo-split, empty-mid-side, empty-fx-composite, empty-bundler", () => {
    expect(built("empty-stereo-split", 0).tree).toEqual([{ StereoCompositeBox: [[], []] }]);
    expect(built("empty-mid-side", 0).tree).toEqual([{ MidSideCompositeBox: [[], []] }]);
    expect(built("empty-fx-composite", 0).tree).toEqual([{ AudioEffectCompositeBox: [] }]);
    expect(built("empty-bundler", 0).tree).toEqual([{ AudioFxBundlerBox: [] }]);
  });

  it("bundler-equals-chain: the same devices, set the same, direct and in a bundler", () => {
    const direct = built("bundler-equals-chain", "reference");
    const bundled = built("bundler-equals-chain", 0);
    const devices = ["CrusherDeviceBox", "StereoToolDeviceBox", "DelayDeviceBox"];
    expect(direct.tree).toEqual(devices);
    expect(bundled.tree).toEqual([{ AudioFxBundlerBox: devices }]);
    const settings = (boxes: Box[]) => {
      const crusher = boxes.find(box => box.name === "CrusherDeviceBox")!;
      const tool = boxes.find(box => box.name === "StereoToolDeviceBox")!;
      return [intField(crusher, "bits").getValue(), floatField(crusher, "crush").getValue(),
        floatField(tool, "volume").getValue(), floatField(tool, "stereo").getValue()];
    };
    expect(settings(bundled.boxes)).toEqual(settings(direct.boxes));
    expect(settings(direct.boxes), "the devices are set away from their defaults").not.toEqual([16, 0, 0, 0]);
  });

  it("macro rows: a Stereo Tool in a bundler, one macro mapped to its volume", () => {
    const reference = built("macro-offset", "reference");
    expect(reference.tree).toEqual([{ AudioFxBundlerBox: ["StereoToolDeviceBox"] }]);
    expect(mappingsOf(reference.project, reference.boxes), "the reference maps nothing").toHaveLength(0);
    const expectations: ReadonlyArray<readonly [string, number, number, number, number]> = [
      // id, render, knob unit, min, max
      ["macro-offset", 0, 0.5, -0.2, 0.2],
      ["macro-offset", 1, 0.5, -0.2, 0.2],
      ["macro-offset", 2, 0.5, -0.2, 0.2],
      ["macro-clamp", 0, 0.9, 0, 0.5],
      ["macro-reversed", 0, 0.5, 0.2, -0.2],
      ["macro-reversed", 1, 0.5, 0.2, -0.2],
    ];
    const macros: Record<string, number[]> = { "macro-offset": [0, 0.5, 1], "macro-clamp": [1], "macro-reversed": [0, 1] };
    for (const [id, render, knob, min, max] of expectations) {
      const { tree, project, boxes, boxAdapters } = built(id, render);
      expect(tree, id).toEqual([{ AudioFxBundlerBox: ["StereoToolDeviceBox"] }]);
      const tool = boxes.find(box => box.name === "StereoToolDeviceBox")!;
      const volume = SchemaParameters.knob(boxAdapters.adapterFor(tool, PluginAudioEffectAdapter).parameters, "volume");
      expect(volume.getUnitValue(), `${id} knob`).toBeCloseTo(knob, 6);
      const mappings = mappingsOf(project, boxes);
      expect(mappings, id).toHaveLength(1);
      expect(mappings[0].target.targetAddress.unwrap().equals(volume.field.address), `${id} target`).toBe(true);
      expect(mappings[0].min.getValue(), `${id} min`).toBeCloseTo(min, 6);
      expect(mappings[0].max.getValue(), `${id} max`).toBeCloseTo(max, 6);
      expect(macroValueOf(project, boxes), `${id} macro`).toBeCloseTo(macros[id][render], 6);
    }
  });

  it("macro-switch: the Stereo Tool's swap mapped by FxBundler.map, macro at 0.49 and 0.51", () => {
    expect(rowOf("macro-switch").renders).toHaveLength(2);
    [0.49, 0.51].forEach((value, render) => {
      const { tree, project, boxes } = built("macro-switch", render);
      expect(tree).toEqual([{ AudioFxBundlerBox: ["StereoToolDeviceBox"] }]);
      const tool = boxes.find(box => box.name === "StereoToolDeviceBox")!;
      const swap = boolField(tool, "swap");
      expect(swap.getValue(), "the switch's own position stays off").toBe(false);
      const mappings = mappingsOf(project, boxes);
      expect(mappings).toHaveLength(1);
      expect(mappings[0].target.targetAddress.unwrap().equals(swap.address)).toBe(true);
      expect(mappings[0].max.getValue(), "FxBundler.map gives an off switch a full step up").toBe(1);
      expect(macroValueOf(project, boxes)).toBeCloseTo(value, 6);
    });
  });

  it("composite-dry-wet: two empty layers at -6 and -12 dB, dry -6 dB, wet 0 dB", () => {
    const { tree, project, boxes } = built("composite-dry-wet", 0);
    expect(tree).toEqual([{ AudioEffectCompositeBox: [[], []] }]);
    const composite = project.boxAdapters.adapterFor(boxes[0], AudioCompositeAdapter);
    expect(composite.entries.adapters().map(cell => cell.namedParameter.gain.getValue())).toEqual([-6, -12]);
    expect(composite.namedParameter.dry.getValue()).toBe(-6);
    expect(composite.namedParameter.wet.getValue()).toBe(0);
  });

  it("solo-across-layers: a +6 dB Stereo Tool layer soloed over an empty one; the reference holds that layer alone", () => {
    const soloed = built("solo-across-layers", 0);
    expect(soloed.tree).toEqual([{ AudioEffectCompositeBox: [["StereoToolDeviceBox"], []] }]);
    const cells = soloed.project.boxAdapters.adapterFor(soloed.boxes[0], AudioCompositeAdapter).entries.adapters();
    expect(cells.map(cell => cell.namedParameter.solo.getValue())).toEqual([true, false]);
    const reference = built("solo-across-layers", "reference");
    expect(reference.tree).toEqual([{ AudioEffectCompositeBox: [["StereoToolDeviceBox"]] }]);
    const referenceCells = reference.project.boxAdapters.adapterFor(reference.boxes[0], AudioCompositeAdapter).entries.adapters();
    expect(referenceCells.map(cell => cell.namedParameter.solo.getValue())).toEqual([false]);
    for (const { boxes } of [soloed, reference]) {
      const tool = boxes.find(box => box.name === "StereoToolDeviceBox")!;
      expect(floatField(tool, "volume").getValue()).toBe(6);
    }
  });

  it("mid-side-latency-aligned: a look-ahead Maximizer in Mid, Side empty; the same Maximizer direct beside it", () => {
    expect(rowOf("mid-side-latency-aligned").renders).toHaveLength(2);
    const split = built("mid-side-latency-aligned", 0);
    expect(split.tree).toEqual([{ MidSideCompositeBox: [["MaximizerDeviceBox"], []] }]);
    const direct = built("mid-side-latency-aligned", 1);
    expect(direct.tree).toEqual(["MaximizerDeviceBox"]);
    for (const { boxes } of [split, direct]) {
      const maximizer = boxes.find(box => box.name === "MaximizerDeviceBox")!;
      expect(boolField(maximizer, "lookahead").getValue()).toBe(true);
      expect(floatField(maximizer, "threshold").getValue()).toBe(0);
    }
  });

  it("crossover-out-of-order: three bands, the second crossover below the first", () => {
    const { tree, project, boxes } = built("crossover-out-of-order", 0);
    expect(tree).toEqual([{ FrequencySplitBox: [[], [], []] }]);
    const split = splitAdapter(project, boxes);
    expect(split.crossover[1].getValue()).toBeLessThan(split.crossover[0].getValue());
  });

  it("control-differs: a crushing Crusher in band 2 of a split", () => {
    const { tree, boxes } = built("control-differs", 0);
    expect(tree).toEqual([{ FrequencySplitBox: [[], ["CrusherDeviceBox"], [], []] }]);
    const crusher = boxes.find(box => box.name === "CrusherDeviceBox")!;
    expect(intField(crusher, "bits").getValue()).toBeLessThan(16);
    expect(floatField(crusher, "mix").getValue()).toBe(1);
  });
});

describe("the judges", () => {
  const judge = (id: string, reference: Float32Array[], renders: Float32Array[][]) => rowOf(id).judge(reference, renders, RATE);

  it("a pass-through row: as claimed only when sample-exact", () => {
    const reference = probe();
    expect(judge("empty-stereo-split", reference, [reference.map(c => c.slice())]).status).toBe("as-claimed");
    const off = reference.map(c => c.slice());
    off[0][5000] += 1e-6;
    const verdict = judge("empty-stereo-split", reference, [off]);
    expect(verdict.status).toBe("differs");
    expect(verdict.values.firstDiffFrame).toBe(5000);
    expect(judge("control-differs", reference, [off]).status, "the control uses the same rule").toBe("differs");
  });

  it("empty-mid-side: as claimed within 1e-6, differs beyond", () => {
    const reference = probe();
    const near = reference.map(c => c.slice());
    near[1][100] += 5e-7;
    expect(judge("empty-mid-side", reference, [near]).status).toBe("as-claimed");
    near[1][100] += 5e-6;
    const verdict = judge("empty-mid-side", reference, [near]);
    expect(verdict.status).toBe("differs");
    expect(verdict.figure).toMatch(/dB/);
  });

  it("macro-offset: each level within 0.1 dB of the mapping's prediction", () => {
    const reference = probe();
    const predicted = [0.3, 0.5, 0.7].map(unit => STEREO_TOOL_VOLUME.y(unit) - STEREO_TOOL_VOLUME.y(0.5));
    expect(predicted[0], "the prediction is a real level change").toBeLessThan(-1);
    const exact = predicted.map(db => scaled(reference, dbToGain(db)));
    expect(judge("macro-offset", reference, exact).status).toBe("as-claimed");
    const offByHalf = [exact[0], exact[1], scaled(reference, dbToGain(predicted[2] + 0.5))];
    expect(judge("macro-offset", reference, offByHalf).status).toBe("differs");
    const unmoved = [reference, reference, reference];
    expect(judge("macro-offset", reference, unmoved).status, "a macro that does nothing").toBe("differs");
  });

  it("macro-clamp: the level at the parameter's maximum, not beyond", () => {
    const reference = probe();
    expect(judge("macro-clamp", reference, [scaled(reference, dbToGain(12))]).status).toBe("as-claimed");
    expect(judge("macro-clamp", reference, [scaled(reference, dbToGain(14))]).status).toBe("differs");
  });

  it("macro-reversed: the level falls by the predicted amount", () => {
    const reference = probe();
    const up = STEREO_TOOL_VOLUME.y(0.7);
    const down = STEREO_TOOL_VOLUME.y(0.3);
    const asClaimed = [scaled(reference, dbToGain(up)), scaled(reference, dbToGain(down))];
    expect(judge("macro-reversed", reference, asClaimed).status).toBe("as-claimed");
    expect(judge("macro-reversed", reference, [asClaimed[1], asClaimed[0]]).status, "not reversed").toBe("differs");
  });

  it("macro-switch: unswapped at 0.49, swapped at 0.51", () => {
    const reference = probe();
    const swapped = [reference[1], reference[0]];
    expect(judge("macro-switch", reference, [reference, swapped]).status).toBe("as-claimed");
    expect(judge("macro-switch", reference, [reference, reference]).status, "never flips").toBe("differs");
    expect(judge("macro-switch", reference, [swapped, swapped]).status, "flips early").toBe("differs");
  });

  it("composite-dry-wet: in times the sum of the gains, within 1e-5", () => {
    const reference = probe();
    const gain = dbToGain(-6) + dbToGain(-6) + dbToGain(-12);
    expect(judge("composite-dry-wet", reference, [scaled(reference, gain)]).status).toBe("as-claimed");
    expect(judge("composite-dry-wet", reference, [scaled(reference, dbToGain(-6) + dbToGain(-6))]).status, "a layer lost")
      .toBe("differs");
  });

  it("solo-across-layers: sample-exact against the layer alone", () => {
    const reference = probe();
    expect(judge("solo-across-layers", reference, [reference.map(c => c.slice())]).status).toBe("as-claimed");
    expect(judge("solo-across-layers", reference, [scaled(reference, 1.5)]).status).toBe("differs");
  });

  it("mid-side-latency-aligned: aligned on the direct Maximizer's lag, processed, no comb", () => {
    const reference = probe();
    const lag = maximizerLookAheadFrames(RATE);
    expect(lag).toBe(240);
    // the Maximizer's -0.001 dB headroom: every processed render differs a little from the input
    const processed = (frames: number) => delayed(scaled(reference, 0.999885), frames);
    const verdict = judge("mid-side-latency-aligned", reference, [processed(lag), processed(lag)]);
    expect(verdict.status).toBe("as-claimed");
    expect(verdict.values.lag).toBe(lag);
    expect(judge("mid-side-latency-aligned", reference, [processed(0), processed(0)]).status,
      "the offline path took the output latency off").toBe("as-claimed");
    expect(judge("mid-side-latency-aligned", reference, [reference, reference]).status, "no Maximizer ran").toBe("differs");
    expect(judge("mid-side-latency-aligned", reference, [delayed(reference, lag), processed(lag)]).status,
      "the Mid/Side output is the untouched input").toBe("differs");
    expect(judge("mid-side-latency-aligned", reference, [processed(120), processed(lag)]).status, "another lag").toBe("differs");
    expect(judge("mid-side-latency-aligned", reference, [processed(100), processed(100)]).status, "not the look-ahead").toBe("differs");
    // Mid delayed, Side not: what an uncompensated look-ahead in Mid gives
    const [left, right] = reference;
    const mid = delayed([left.map((l, n) => (l + right[n]) / 2)], lag)[0];
    const comb = [mid.map((m, n) => m + (left[n] - right[n]) / 2), mid.map((m, n) => m - (left[n] - right[n]) / 2)];
    expect(judge("mid-side-latency-aligned", reference, [comb, processed(lag)]).status).toBe("differs");
  });

  it("a silent reference is no pass-through", () => {
    const silent = probe().map(channel => new Float32Array(channel.length));
    for (const id of ["empty-stereo-split", "empty-fx-composite", "empty-bundler", "bundler-equals-chain",
      "solo-across-layers", "empty-mid-side", "empty-frequency-split-3", "composite-dry-wet"]) {
      const verdict = judge(id, silent, [silent.map(channel => channel.slice())]);
      expect(verdict, id).toMatchObject({ status: "differs", figure: "reference silent" });
    }
    const quiet = scaled(probe(), 0.005); // the sine at about -55 dBFS
    expect(judge("empty-stereo-split", quiet, [quiet]).figure).toBe("reference silent");
    expect(judge("empty-stereo-split", probe(), [probe()]).status, "the probe itself sounds").toBe("as-claimed");
    expect(() => judge("control-differs", silent, [silent]), "the control refuses to judge").toThrow(/silent/);
  });

  it("crossover-out-of-order: reports what came out", () => {
    const reference = [sine(200, 0.4), sine(200, 0.4)];
    const report = (render: Float32Array[]) => judge("crossover-out-of-order", reference, [render]);
    expect(report(reference.map(c => c.slice()))).toMatchObject({ status: "reported", figure: "sum-equals-input" });
    expect(report(reference.map(c => new Float32Array(c.length)))).toMatchObject({ status: "reported", figure: "silence" });
    const nan = reference.map(c => c.slice());
    nan[0][7] = Number.NaN;
    expect(() => report(nan), "a NaN figure is an instrument failure, not a report").toThrow(/not finite/);
    const silentRef = reference.map(c => new Float32Array(c.length));
    expect(() => judge("crossover-out-of-order", silentRef, [silentRef]), "a silent reference reads nothing").toThrow(/silent/);
    expect(() => judge("crossover-out-of-order", silentRef, [reference]), "a silent reference throws whatever came out").toThrow(/silent/);
    const other = report(scaled(reference, 0.5));
    expect(other.status).toBe("reported");
    expect(other.values.maxAbs).toBeCloseTo(0.2, 3);
  });
});
