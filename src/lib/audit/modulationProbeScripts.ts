// Plain Node must load this file: no SDK value imports.
import { delayScript } from "./mixerRoutingScripts";

export type ProbeKind = "linear" | "int" | "bool" | "exp";

/** The script parameter's label: the value `paramChanged` receives under it is what the probe outputs */
export const PROBE_PARAM = "p";

export const PROBE_KINDS: readonly ProbeKind[] = ["linear", "int", "bool", "exp"];

/** Each kind's declaration and its default in the parameter's mapped units (the value held until the first change) */
const DECLARATIONS: Record<ProbeKind, { line: string; initial: number }> = {
  linear: { line: `// @param ${PROBE_PARAM} 0.5`, initial: 0.5 },
  int: { line: `// @param ${PROBE_PARAM} 0 0 7 int`, initial: 0 },
  bool: { line: `// @param ${PROBE_PARAM} false`, initial: 0 },
  // 10..1000 stays inside the bridge's guard, which mutes a device whose output is NaN or |x| > 1000
  exp: { line: `// @param ${PROBE_PARAM} 100 10 1000 exp`, initial: 100 },
};

/**
 * A Werkstatt processor whose output IS the value its parameter receives: `paramChanged("p", v)` stores `v` and
 * `process` writes it to both channels over `s0..s1`. Until the first change it holds the declared default, since
 * `paramChanged` may not be called before the first `process`. The audit reads a modulated parameter through it.
 */
export function probeScript(kind: ProbeKind): string {
  const { line, initial } = DECLARATIONS[kind];
  return `${line}
class Processor {
  constructor() {
    this.held = ${initial}
  }
  reset() {}
  paramChanged(label, value) {
    if (label === "${PROBE_PARAM}") this.held = value
  }
  process({out}, {s0, s1}) {
    const [outL, outR] = out
    for (let i = s0; i < s1; i++) {
      outL[i] = this.held
      outR[i] = this.held
    }
  }
}`;
}

/**
 * The declared latency of the delay-compensation row's latent device: 8 ms is 384 frames (three quanta) at 48 kHz and
 * 353 frames (2.76 quanta) at 44.1 kHz, inside the engine's 100 ms compensation cap
 */
export const PDC_LATENCY_MS = 8;

/** The latent device: the mixer audit's real delay ring, declaring the delay it makes (`mixerRoutingScripts.ts`) */
export const latencyScript = (): string => delayScript(PDC_LATENCY_MS, PDC_LATENCY_MS);

/** The latency in frames the engine compensates at `rate`: a declared `// @latency` rounded to frames, as the ring is */
export const latencyFrames = (rate: number): number => Math.round(PDC_LATENCY_MS * rate / 1000);
