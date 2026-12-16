/**
 * Build and window helpers shared by the audio effect semantics row modules (dynamics, filtersDelay, colour,
 * controls): device settings written by field type, one device build per factory and baseline, judged windows in
 * seconds, and the level floor over every channel of a window.
 */
import { Int32Field } from "@opendaw/lib-box";
import type { AudioUnitBox } from "@opendaw/studio-boxes";
import { PluginBoxes } from "@opendaw/studio-adapters";
import type { EffectBox, EffectFactory, Project } from "@opendaw/studio-core";
import { boolField, floatField, intField, schemaBoxOf, stringField } from "@/lib/deviceFields";
import { requireLevel, type Window } from "../audioEffectSemanticsJudges";
import type { AesBuild } from "../audioEffectSemanticsRows";
import { insertDevice } from "./insertDevice";

export type { Window };

/** Silent means a peak under this: how the audit reads a manual's "complete silence" (far under 24-bit resolution) */
export const SILENT_DBFS = -100;

/** Device settings by schema path (camel cased, dotted through a band): booleans, strings, ints (by the field's own
 *  type) and floats */
export type DeviceSettings = Readonly<Record<string, number | boolean | string>>;

const applySettings = (box: EffectBox, settings: DeviceSettings): void => {
  for (const [path, value] of Object.entries(settings)) {
    if (typeof value === "boolean") boolField(box, path).setValue(value);
    else if (typeof value === "string") stringField(box, path).setValue(value);
    else if (PluginBoxes.fieldAt(schemaBoxOf(box), path) instanceof Int32Field) intField(box, path).setValue(value);
    else floatField(box, path).setValue(value);
  }
};

/** A build of one `factory` device at `baseline`, a row's own settings on top */
export const deviceBuild = (factory: EffectFactory, baseline: DeviceSettings) =>
  (settings: DeviceSettings = {}): AesBuild => (project: Project, unit: AudioUnitBox) => {
    insertDevice(project, unit, factory, box => applySettings(box, { ...baseline, ...settings }));
  };

export const framesOf = (window: Window, rate: number, length: number): [number, number] =>
  [Math.round(window.fromSeconds * rate), Math.min(Math.round(window.toSeconds * rate), length)];

export const floorAll = (channels: readonly Float32Array[], window: Window, rate: number, what: string): void =>
  channels.forEach((channel, index) => {
    const [from, to] = framesOf(window, rate, channel.length);
    requireLevel(channel, from, to, `${what}, channel ${index}`);
  });

/** The frame of the largest |sample| */
export const argMax = (channel: Float32Array): number => {
  let at = 0;
  for (let i = 1; i < channel.length; i++) if (Math.abs(channel[i]) > Math.abs(channel[at])) at = i;
  return at;
};
