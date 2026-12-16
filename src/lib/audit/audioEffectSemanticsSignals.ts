// Plain Node must load this file: no SDK value imports. Generators are rate-free; `make(rate)` renders one.

export type Stereo = [Float32Array, Float32Array];
export interface AesSignal {
  readonly key: string;
  readonly seconds: number;
  readonly make: (rate: number) => Stereo;
}

type Side = "both" | "left";

export const dbToGain = (db: number): number => Math.pow(10, db / 20);

const frames = (rate: number, seconds: number): number => Math.round(rate * seconds);

// Phase from the absolute frame index, so segments of one signal join without a jump.
const phaseAt = (hz: number, rate: number, i: number): number => (2 * Math.PI * hz * i) / rate;

const pair = (left: Float32Array, side: Side): Stereo => [left, side === "both" ? left.slice() : new Float32Array(left.length)];

export function sineSignal(hz: number, dbfs: number, seconds: number, side: Side = "both"): AesSignal {
  return {
    key: `sine:${hz}:${dbfs}:${seconds}:${side}`,
    seconds,
    make: (rate) => {
      const gain = dbToGain(dbfs);
      const out = new Float32Array(frames(rate, seconds));
      for (let i = 0; i < out.length; i++) out[i] = gain * Math.sin(phaseAt(hz, rate, i));
      return pair(out, side);
    }
  };
}

/** One sine whose level changes at each segment boundary; the phase runs on through them. */
export function stepsSignal(hz: number, segments: readonly { seconds: number; dbfs: number }[]): AesSignal {
  const seconds = segments.reduce((sum, s) => sum + s.seconds, 0);
  return {
    key: `steps:${hz}:${segments.map((s) => `${s.seconds}@${s.dbfs}`).join(",")}`,
    seconds,
    make: (rate) => {
      const out = new Float32Array(segments.reduce((sum, s) => sum + frames(rate, s.seconds), 0));
      let at = 0;
      for (const s of segments) {
        const gain = dbToGain(s.dbfs);
        const end = at + frames(rate, s.seconds);
        for (let i = at; i < end; i++) out[i] = gain * Math.sin(phaseAt(hz, rate, i));
        at = end;
      }
      return pair(out, "both");
    }
  };
}

export function impulseSignal(atSeconds: number, dbfs: number, seconds: number, side: Side = "both"): AesSignal {
  return {
    key: `impulse:${atSeconds}:${dbfs}:${seconds}:${side}`,
    seconds,
    make: (rate) => {
      const out = new Float32Array(frames(rate, seconds));
      const at = Math.round(atSeconds * rate);
      if (at < out.length) out[at] = dbToGain(dbfs);
      return pair(out, side);
    }
  };
}

/** A pilot tone throughout, replaced by the burst's level inside the burst window (one continuous phase). */
export function burstThenPilotSignal(
  hz: number,
  burst: { atSeconds: number; seconds: number; dbfs: number },
  pilotDbfs: number,
  seconds: number
): AesSignal {
  return {
    key: `burst-pilot:${hz}:${burst.atSeconds}:${burst.seconds}:${burst.dbfs}:${pilotDbfs}:${seconds}`,
    seconds,
    make: (rate) => {
      const out = new Float32Array(frames(rate, seconds));
      const from = Math.round(burst.atSeconds * rate);
      const to = from + frames(rate, burst.seconds);
      const burstGain = dbToGain(burst.dbfs);
      const pilotGain = dbToGain(pilotDbfs);
      for (let i = 0; i < out.length; i++) out[i] = (i >= from && i < to ? burstGain : pilotGain) * Math.sin(phaseAt(hz, rate, i));
      return pair(out, "both");
    }
  };
}

const TRANSIENT_START_SECONDS = 1;
const TRANSIENT_EVERY_SECONDS = 0.25;
const TRANSIENT_LENGTH_SECONDS = 0.05;
const TRANSIENT_RISE_SECONDS = 0.005;

/** 1 kHz bursts of 50 ms (5 ms linear rise, hold, 5 ms linear fall) every 250 ms from 1 s; silence before. */
export function transientSignal(dbfsPeak: number, seconds: number): AesSignal {
  return {
    key: `transient:${dbfsPeak}:${seconds}`,
    seconds,
    make: (rate) => {
      const out = new Float32Array(frames(rate, seconds));
      const gain = dbToGain(dbfsPeak);
      const length = frames(rate, TRANSIENT_LENGTH_SECONDS);
      const rise = frames(rate, TRANSIENT_RISE_SECONDS);
      for (let t = TRANSIENT_START_SECONDS; t * rate < out.length; t += TRANSIENT_EVERY_SECONDS) {
        const from = Math.round(t * rate);
        for (let k = 0; k < length && from + k < out.length; k++) {
          const envelope = Math.min(1, (k + 1) / rise, (length - k) / rise);
          out[from + k] = gain * envelope * Math.sin(phaseAt(1000, rate, k));
        }
      }
      return pair(out, "both");
    }
  };
}

/** Different tone and level per channel, so a channel swap or a mix-down shows. */
export function stereoProbeSignal(seconds: number): AesSignal {
  return {
    key: `stereo-probe:${seconds}`,
    seconds,
    make: (rate) => {
      const n = frames(rate, seconds);
      const left = new Float32Array(n);
      const right = new Float32Array(n);
      const lg = dbToGain(-12);
      const rg = dbToGain(-6);
      for (let i = 0; i < n; i++) {
        left[i] = lg * Math.sin(phaseAt(440, rate, i));
        right[i] = rg * Math.sin(phaseAt(1000, rate, i));
      }
      return [left, right];
    }
  };
}

/** A sum of sines on both channels (probe tones for a filter's response, read one DFT bin each) */
export function tonesSignal(tones: readonly { hz: number; dbfs: number }[], seconds: number): AesSignal {
  return {
    key: `tones:${tones.map(t => `${t.hz}@${t.dbfs}`).join(",")}:${seconds}`,
    seconds,
    make: (rate) => {
      const out = new Float32Array(frames(rate, seconds));
      for (const tone of tones) {
        const gain = dbToGain(tone.dbfs);
        for (let i = 0; i < out.length; i++) out[i] += gain * Math.sin(phaseAt(tone.hz, rate, i));
      }
      return pair(out, "both");
    }
  };
}
