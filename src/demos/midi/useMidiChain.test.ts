import { describe, expect, it } from "vitest";
import { Option } from "@opendaw/lib-std";
import { AudioUnitFactory, PluginDevices, ProjectSkeleton } from "@opendaw/studio-adapters";
import { AudioUnitType } from "@opendaw/studio-enums";
import { transact } from "@/lib/testing/boxGraphFixtures";
import { chainBoxes } from "@/lib/midiEffects/chain";
import { entriesFrom } from "./useMidiChain";

describe("entriesFrom", () => {
  it("maps the chain's boxes to entries in index order with their enabled state", () => {
    const skeleton = ProjectSkeleton.empty({ createOutputMaximizer: false, createDefaultUser: false });
    const { boxGraph } = skeleton;
    const unit = transact(boxGraph, () => {
      const unit = AudioUnitFactory.create(skeleton, AudioUnitType.Instrument, Option.None);
      PluginDevices.createStockEffect(boxGraph, "ArpeggioDeviceBox", unit.midiEffects, 1, "Arpeggio", {}).enabled.setValue(false);
      PluginDevices.createStockEffect(boxGraph, "PitchDeviceBox", unit.midiEffects, 0, "Pitch", {});
      return unit;
    });
    const entries = entriesFrom(chainBoxes(unit.midiEffects));
    expect(entries.map((e) => [e.id, e.enabled])).toEqual([["pitch", true], ["arpeggio", false]]);
  });
});
