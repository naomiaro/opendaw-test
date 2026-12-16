// Plain Node must load this file: no SDK value imports.

/** The key the rig keeps a compiled script under: `delay-<ms>-declare-<ms|none>` */
export const scriptKey = (delayMs: number, declareMs: number | null): string =>
  `delay-${delayMs}-declare-${declareMs ?? "none"}`;

/**
 * A Werkstatt processor that really delays: a stereo ring of `Math.round(delayMs * sampleRate / 1000)` frames, the
 * rounding the SDK applies to a declared `// @latency` (core-wasm/src/script-bridge.ts `declaredLatency`). The ring
 * keeps its state across blocks. `sampleRate` is the worklet scope's global, which the offline worker also assigns
 * before it loads a script (core-wasm/src/offline-worker.ts). With `declareMs` null the script declares nothing, so
 * the engine does not compensate its delay. Not the export audit's pass-through script, which declares without
 * delaying.
 */
export function delayScript(delayMs: number, declareMs: number | null): string {
  if (!(delayMs > 0)) throw new RangeError(`a delay script needs a positive delay, not ${delayMs} ms`);
  const declaration = declareMs === null ? "" : `// @latency ${declareMs}\n`;
  return `${declaration}class Processor {
  constructor() {
    this.ringFrames = Math.round(${delayMs} * sampleRate / 1000)
    this.ringL = new Float32Array(this.ringFrames)
    this.ringR = new Float32Array(this.ringFrames)
    this.head = 0
  }
  reset() {
    this.ringL.fill(0)
    this.ringR.fill(0)
    this.head = 0
  }
  process({src, out}, {s0, s1}) {
    const [inL, inR] = src
    const [outL, outR] = out
    for (let i = s0; i < s1; i++) {
      const at = this.head
      const l = inL[i]
      const r = inR[i]
      outL[i] = this.ringL[at]
      outR[i] = this.ringR[at]
      this.ringL[at] = l
      this.ringR[at] = r
      this.head = at + 1 === this.ringFrames ? 0 : at + 1
    }
  }
}`;
}
