// Plain Node must load this file: no SDK value imports.
/**
 * The instrument contract audit's shared shapes: the instruments it covers, a render's scene, the scene key the
 * render cache uses, and the frame a note lands on.
 */

export const INSTRUMENT_IDS = [
  "vaporisateur", "neon", "tubular", "korpus", "apparat", "guitar", "cubed", "surgeon", "nano", "playfield", "sampler",
  "drum-bell", "drum-clap", "drum-cymbal", "drum-hat", "drum-kick", "drum-perc", "drum-rim", "drum-shaker",
  "drum-snare", "drum-tom", "composite",
] as const;

export type InstrumentId = (typeof INSTRUMENT_IDS)[number];

/**
 * One field write on the render copy. `path` is a dotted field path on the instrument box (`"drift"`,
 * `"oscillators.0.volume"`); containers prefix it: Composite `"layer.<cell field>"` (the layer's strip, e.g.
 * `"layer.gain"`) and `"layerDevice.<path>"` (the layer's instrument), Playfield `"pad.<cell field>"` and
 * `"padDevice.<path>"` (the pad's Nano), Apparat `"param.<label>"` (a script parameter).
 */
export interface Override {
  path: string;
  value: number | boolean;
  reason: string;
}

export interface SceneNote {
  positionPpqn: number;
  durationPpqn: number;
  key: number;
  velocity: number;
}

export interface Scene {
  instrument: InstrumentId;
  notes: readonly SceneNote[];
  bpm: number;
  /** The project's A4 in Hz (`rootBox.baseFrequency`) */
  baseFrequency: number;
  overrides: readonly Override[];
  seconds: number;
  variant: "main" | "twin" | "composite-bare";
  /** Render past the cache (determinism's second render); not part of the key */
  fresh?: boolean;
}

export interface StereoRender {
  left: Float32Array;
  right: Float32Array;
  rate: number;
}

/** JSON with every object's keys sorted, so two equal values serialise alike whatever their key order */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** The scene's cache key: every field but `fresh`, keys sorted */
export function sceneKey(scene: Scene): string {
  const { fresh: _fresh, ...keyed } = scene;
  return canonical(keyed);
}

/** The frame a note at `pulse` lands on from a render starting at pulse 0 at a constant `bpm`: the engine floors
 *  the fractional frame (`crates/dsp/src/ppqn.rs:50-52`). 960 pulses a quarter. */
export function noteFrame(pulse: number, bpm: number, rate: number): number {
  return Math.floor((pulse * rate * 60) / (bpm * 960));
}
