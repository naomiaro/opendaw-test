import { describe, it, expect } from "vitest";
import {
  formatParameterPrint, observeParameter, readParameter, writeParameterUnit, type ParameterSnapshot,
} from "./parameterBinding";
import { stepIndexToUnit, unitToStepIndex } from "./parameterSteps";
import { NanoFields, SchemaParameters } from "@opendaw/studio-adapters";
import { samplerFixture } from "./testing/boxGraphFixtures";

describe("readParameter", () => {
  it("reads the unit value and the printed value of a parameter at its default", () => {
    const { adapter } = samplerFixture();
    expect(readParameter(SchemaParameters.knob(adapter.parameters, "octave"))).toEqual({ unit: 0.5, print: "0 oct" });
    expect(readParameter(SchemaParameters.knob(adapter.parameters, "sampleEnd"))).toEqual({ unit: 1, print: "100 %" });
  });

  it("prints a parameter that has no unit without a trailing space", () => {
    const { adapter } = samplerFixture();
    const print = formatParameterPrint(SchemaParameters.knob(adapter.parameters, "rootKey"));
    expect(print).toBe(print.trim());
    expect(print.length).toBeGreaterThan(0);
  });
});

describe("writeParameterUnit", () => {
  it("writes through the parameter's own mapping", () => {
    const { adapter, box, project } = samplerFixture();

    writeParameterUnit(project, SchemaParameters.knob(adapter.parameters, "tune"), 1);

    expect(NanoFields.of(box).tune.getValue()).toBeCloseTo(1200, 3);
    expect(readParameter(SchemaParameters.knob(adapter.parameters, "tune")).print).toBe("1200 ct");
  });

  it("commits one undo step per write", () => {
    const { adapter, box, project } = samplerFixture();
    const before = NanoFields.of(box).sampleStart.getValue();

    writeParameterUnit(project, SchemaParameters.knob(adapter.parameters, "sampleStart"), 0.4);
    expect(NanoFields.of(box).sampleStart.getValue()).toBeCloseTo(0.4, 6);

    project.editing.undo();
    expect(NanoFields.of(box).sampleStart.getValue()).toBeCloseTo(before, 6);
  });

  // The binding relies on the parameter's mapping for this. If a mapping ever
  // stops clamping, these fail and the binding needs a clamp of its own.
  it.each([
    ["above the range", 1.5, 1],
    ["below the range", -0.5, 0],
  ])("lands a unit value %s on the end of the range", (_label, unit, expected) => {
    const { adapter, box, project } = samplerFixture();
    writeParameterUnit(project, SchemaParameters.knob(adapter.parameters, "sampleStart"), 0.5);

    writeParameterUnit(project, SchemaParameters.knob(adapter.parameters, "sampleStart"), unit);

    expect(NanoFields.of(box).sampleStart.getValue()).toBe(expected);
  });

  it.each([
    ["tune", 1.5, 1200],
    ["tune", -0.5, -1200],
    ["octave", 1.5, 3],
    ["attack", -0.5, 0.001],
    ["volume", 1.5, 0],
  ] as const)("keeps %s inside its range for a unit value of %d", (name, unit, expected) => {
    const { adapter, box, project } = samplerFixture();

    writeParameterUnit(project, SchemaParameters.knob(adapter.parameters, name), unit);

    expect(NanoFields.of(box)[name].getValue()).toBeCloseTo(expected, 3);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "ignores a unit value of %d",
    unit => {
      const { adapter, box, project } = samplerFixture();
      writeParameterUnit(project, SchemaParameters.knob(adapter.parameters, "tune"), 0.75);

      writeParameterUnit(project, SchemaParameters.knob(adapter.parameters, "tune"), unit);

      expect(NanoFields.of(box).tune.getValue()).toBeCloseTo(600, 3);
    }
  );

  it("writes a boolean parameter", () => {
    const { adapter, box, project } = samplerFixture();

    writeParameterUnit(project, SchemaParameters.toggle(adapter.parameters, "loop"), 1);
    expect(NanoFields.of(box).loop.getValue()).toBe(true);

    writeParameterUnit(project, SchemaParameters.toggle(adapter.parameters, "loop"), 0);
    expect(NanoFields.of(box).loop.getValue()).toBe(false);
  });
});

describe("observeParameter", () => {
  it("reports the current value at once", () => {
    const { adapter } = samplerFixture();
    const seen: ParameterSnapshot[] = [];

    observeParameter(SchemaParameters.knob(adapter.parameters, "octave"), snapshot => seen.push(snapshot));

    expect(seen).toEqual([{ unit: 0.5, print: "0 oct" }]);
  });

  it("reports a write made through the binding", () => {
    const { adapter, project } = samplerFixture();
    const seen: ParameterSnapshot[] = [];
    observeParameter(SchemaParameters.knob(adapter.parameters, "tune"), snapshot => seen.push(snapshot));

    writeParameterUnit(project, SchemaParameters.knob(adapter.parameters, "tune"), 1);

    expect(seen[seen.length - 1]).toEqual({ unit: 1, print: "1200 ct" });
  });

  it("reports a write made elsewhere, such as a preset or an undo", () => {
    const { adapter, box, project } = samplerFixture();
    const seen: ParameterSnapshot[] = [];
    observeParameter(SchemaParameters.knob(adapter.parameters, "octave"), snapshot => seen.push(snapshot));

    project.editing.modify(() => NanoFields.of(box).octave.setValue(2));
    expect(seen[seen.length - 1].print).toBe("2 oct");

    project.editing.undo();
    expect(seen[seen.length - 1].print).toBe("0 oct");
  });

  it("reports nothing after it is terminated", () => {
    const { adapter, project } = samplerFixture();
    const seen: ParameterSnapshot[] = [];
    const observation = observeParameter(SchemaParameters.knob(adapter.parameters, "tune"), snapshot => seen.push(snapshot));
    const before = seen.length;

    observation.terminate();
    writeParameterUnit(project, SchemaParameters.knob(adapter.parameters, "tune"), 1);

    expect(seen.length).toBe(before);
  });
});

describe("integer parameters step by whole positions", () => {
  it.each([
    ["octave", 7, -3],
    ["rootKey", 128, 0],
  ] as const)("every position of %s is reachable and reads back as itself", (name, positions, lowest) => {
    const { adapter, box, project } = samplerFixture();
    const parameter = SchemaParameters.knob(adapter.parameters, name);

    for (let index = 0; index < positions; index++) {
      writeParameterUnit(project, parameter, stepIndexToUnit(index, positions));

      expect(NanoFields.of(box)[name].getValue()).toBe(lowest + index);
      expect(unitToStepIndex(readParameter(parameter).unit, positions)).toBe(index);
    }
  });

  it("steps down from every octave, one at a time", () => {
    const { adapter, box, project } = samplerFixture();
    const parameter = SchemaParameters.knob(adapter.parameters, "octave");
    writeParameterUnit(project, parameter, 1);

    for (let expected = 2; expected >= -3; expected--) {
      const here = unitToStepIndex(readParameter(parameter).unit, 7);
      writeParameterUnit(project, parameter, stepIndexToUnit(here - 1, 7));
      expect(NanoFields.of(box).octave.getValue()).toBe(expected);
    }
  });
});
