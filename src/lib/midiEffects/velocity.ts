import { clampUnit, Random } from "@opendaw/lib-std";
import { SchemaParameters } from "@opendaw/studio-adapters";

// The Velocity device's rule for one note-on, after the device's own (crates/stock-devices/device-velocity
// `compute_velocity`, itself a port of the adapter method the SDK exported before the device became a plugin): pull
// the velocity toward the magnet, add a random jitter reseeded from `randomSeed + position` (so it is locked to the
// note's position), add the offset, clamp to 0..1, and blend with the original by the mix. This helper samples the
// parameters at the note's position (the device uses the values last delivered to it), so automation counts here.

const random = Random.create();

export function computeVelocity(parameters: SchemaParameters.Parameters, position: number, original: number): number {
  const at = (name: string): number => SchemaParameters.knob(parameters, name).valueAt(position as never);
  random.setSeed(at("randomSeed") + position);
  const magnet = original + (at("magnetPosition") - original) * at("magnetStrength");
  const jitter = (random.uniform() * 2.0 - 1.0) * at("randomAmount");
  const wet = at("mix");
  return original * (1.0 - wet) + clampUnit(magnet + jitter + at("offset")) * wet;
}
