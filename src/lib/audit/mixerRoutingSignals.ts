// Plain Node must load this file: no SDK value imports.
import { dbToGain, type AesSignal, type Stereo } from "./audioEffectSemanticsSignals";

export const msToFrames = (ms: number, rate: number): number => Math.round((ms * rate) / 1000);

/** `count` impulses on both channels, the first at `firstSeconds`, one every `spacingSeconds`. */
export function impulseTrainSignal(
  firstSeconds: number,
  spacingSeconds: number,
  count: number,
  dbfs: number,
  seconds: number
): AesSignal {
  return {
    key: `impulse-train:${firstSeconds}:${spacingSeconds}:${count}:${dbfs}:${seconds}`,
    seconds,
    make: (rate): Stereo => {
      const out = new Float32Array(Math.round(rate * seconds));
      const gain = dbToGain(dbfs);
      for (let n = 0; n < count; n++) {
        const at = Math.round((firstSeconds + n * spacingSeconds) * rate);
        if (at < out.length) out[at] = gain;
      }
      return [out, out.slice()];
    }
  };
}

/** Frames where |sample| exceeds `threshold`, keeping the first of any run closer than `minGapFrames`. */
export function impulseOnsets(channel: Float32Array, threshold: number, minGapFrames: number): number[] {
  const onsets: number[] = [];
  for (let i = 0; i < channel.length; i++) {
    if (Math.abs(channel[i]) <= threshold) continue;
    if (onsets.length === 0 || i - onsets[onsets.length - 1] >= minGapFrames) onsets.push(i);
  }
  return onsets;
}
