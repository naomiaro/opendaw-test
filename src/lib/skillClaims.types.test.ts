// API shapes the opendaw skill states, pinned at compile time: `npm run typecheck` fails when one stops holding
// (a `@ts-expect-error` whose line compiles is itself an error). The runtime test only keeps vitest from calling
// the file empty.
import { describe, expect, it } from "vitest";
import type { AudioRegionBoxAdapter, AudioUnitBoxAdapter } from "@opendaw/studio-adapters";
import { PresetDecoder, PresetEncoder, TransferAudioUnits } from "@opendaw/studio-adapters";
import type { CaptureAudio, Project } from "@opendaw/studio-core";
import type { WasmEngine } from "@opendaw/studio-core-wasm";
import type { AudioUnitBox } from "@opendaw/studio-boxes";

export function regionSetters(region: AudioRegionBoxAdapter): void {
  region.position = 0;
  region.duration = 960;
  region.loopOffset = 0;
  region.loopDuration = 960;
  // @ts-expect-error offset is a getter only
  region.offset = 0;
  // @ts-expect-error complete is a getter only
  region.complete = 0;
  // @ts-expect-error mute is a getter only (write region.box.mute inside a transaction)
  region.mute = true;
  // @ts-expect-error label is a getter only
  region.label = "x";
}

export function automationTrack(project: Project, unit: AudioUnitBoxAdapter, box: AudioUnitBox): void {
  project.api.createAutomationTrack(box, unit.namedParameter.volume.field);
  // @ts-expect-error the raw box field is not typed as an automation target
  project.api.createAutomationTrack(box, box.volume);
}

export function captureReads(capture: CaptureAudio): void {
  const channels = capture.requestChannels; // Option<1 | 2>
  channels.isEmpty();
  // @ts-expect-error gainDb is read-only on the capture (write captureBox.gainDb)
  capture.gainDb = 0;
}

export type WasmEngineHasProbe = typeof WasmEngine.probe;
export type TransferOptions = NonNullable<Parameters<typeof TransferAudioUnits.transfer>[2]>;
export const transferOptions: TransferOptions = { layoutOrder: true, includeGroupDescendants: true, preserveExternalConnections: true };
export const decodeArity: Parameters<typeof PresetDecoder.decode>["length"] = 4;
export const layerApis = [PresetEncoder.encodeLayerInstrument, PresetDecoder.replaceLayerInstrument];

describe("skill API shapes", () => {
  it("compile (see npm run typecheck)", () => { expect(layerApis.length).toBe(2); });
});
