import { Option } from "@opendaw/lib-std";
import { MidiKeys } from "@opendaw/lib-dsp";

// Cubed's pattern data as the demo reads and writes it. The SDK keeps these helpers inside Cubed's plugin editor and no
// longer exports them (crates/stock-devices/device-cubed/editor/ in openDAW: CubedStep, CubedPatternData,
// CubedRandomize, AblPattern); this is the repo's own version of the same rules. The bit layout of a step is the
// device's storage format and must match what the DSP reads.

/** One sixteenth step. `slide` ties the step into the next one. */
export interface CubedStep {
  note: number;
  active: boolean;
  slide: boolean;
  accent: boolean;
}

export namespace CubedStep {
  /** The note of an empty step */
  export const DefaultNote = 36;

  // Each step is one int32 field: bits 0-6 the MIDI note, bit 7 gate, bit 8 slide, bit 9 accent.
  const GATE = 1 << 7;
  const SLIDE = 1 << 8;
  const ACCENT = 1 << 9;

  export function pack({ note, active, slide, accent }: CubedStep): number {
    return (note & 0x7f) | (active ? GATE : 0) | (slide ? SLIDE : 0) | (accent ? ACCENT : 0);
  }

  export function unpack(bits: number): CubedStep {
    return { note: bits & 0x7f, active: (bits & GATE) !== 0, slide: (bits & SLIDE) !== 0, accent: (bits & ACCENT) !== 0 };
  }

  /** What a cleared step holds */
  export const Empty = pack({ note: DefaultNote, active: false, slide: false, accent: false });
}

export interface CubedPatternData {
  readonly length: number;
  readonly steps: ReadonlyArray<CubedStep>;
}

export namespace CubedPatternData {
  /** Steps a pattern holds, whatever its length */
  export const MaxSteps = 64;
  const TYPE = "cubed-pattern";
  const VERSION = 1;

  const SEMITONE_OF: Readonly<Record<string, number>> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

  /** A note as `60`, `C3` or `C#3`/`Db3`, with the octave numbered as `MidiKeys.toFullString` writes it (60 = C3). */
  export function parseNote(text: string): Option<number> {
    const value = text.trim();
    const inRange = (note: number) => (note >= 0 && note <= 127 ? Option.wrap(note) : Option.None);
    if (/^\d+$/.test(value)) return inRange(Number.parseInt(value, 10));
    const named = /^([A-Ga-g])([#b]?)(-?\d+)$/.exec(value);
    if (named === null) return Option.None;
    const [, letter, accidental, octave] = named;
    const shift = accidental === "#" ? 1 : accidental === "b" ? -1 : 0;
    return inRange(SEMITONE_OF[letter.toUpperCase()] + shift + (Number.parseInt(octave, 10) + 2) * 12);
  }

  /** The pattern as the JSON the demo exports: notes by name, the gate as `gate`. */
  export function toJSON({ length, steps }: CubedPatternData): string {
    const json = {
      type: TYPE,
      version: VERSION,
      length,
      steps: steps.map(step => ({ note: MidiKeys.toFullString(step.note), gate: step.active, slide: step.slide, accent: step.accent })),
    };
    return JSON.stringify(json, null, 2);
  }

  /**
   * Read a pattern from JSON. Notes may be names or numbers (rounded and kept in 0..127), the gate may be named `gate`
   * or `active`, a missing flag is off. Refused (None): not JSON, another `type`, no steps, or a step without a
   * readable note. Steps past 64 are dropped and the length is kept inside the steps given.
   */
  export function fromJSON(text: string): Option<CubedPatternData> {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return Option.None;
    }
    if (!isObject(value)) return Option.None;
    if (value.type !== undefined && value.type !== TYPE) return Option.None;
    if (!Array.isArray(value.steps)) return Option.None;
    const steps: CubedStep[] = [];
    for (const entry of value.steps.slice(0, MaxSteps)) {
      const step = readStep(entry);
      if (step === null) return Option.None;
      steps.push(step);
    }
    if (steps.length === 0) return Option.None;
    const length = typeof value.length === "number" && Number.isFinite(value.length)
      ? Math.min(Math.max(Math.round(value.length), 1), steps.length)
      : steps.length;
    return Option.wrap({ length, steps });
  }

  function readStep(entry: unknown): CubedStep | null {
    if (!isObject(entry)) return null;
    const note = readNote(entry.note);
    if (note === null) return null;
    const gate = entry.gate !== undefined && entry.gate !== null ? entry.gate : entry.active;
    return { note, active: gate === true, slide: entry.slide === true, accent: entry.accent === true };
  }

  function readNote(value: unknown): number | null {
    if (typeof value === "number") return Number.isFinite(value) ? Math.min(Math.max(Math.round(value), 0), 127) : null;
    if (typeof value === "string") return parseNote(value).unwrapOrNull();
    return null;
  }

  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
}

export type CubedContour = "free" | "walk" | "rise" | "fall";

export interface CubedRandomizeOptions {
  readonly root: number;
  readonly scale: MidiKeys.PredefinedScale;
  /** Lowest octave, numbered as note names are (60 = C3) */
  readonly octave: number;
  readonly octaves: number;
  /** Chances, 0..1 */
  readonly density: number;
  readonly accent: number;
  readonly slide: number;
  /** Steps after which the pattern repeats, 0 for none */
  readonly motif: number;
  readonly contour: CubedContour;
  /** The first step is the root and always sounds */
  readonly rootFirst: boolean;
}

export namespace CubedRandomize {
  export const Contours: ReadonlyArray<CubedContour> = ["free", "walk", "rise", "fall"];
  export const Motifs: ReadonlyArray<number> = [0, 2, 3, 4, 8];

  export const Default: CubedRandomizeOptions = {
    root: 0,
    scale: MidiKeys.StockScales[1],
    octave: 1,
    octaves: 3,
    density: 0.6,
    accent: 0.3,
    slide: 0.2,
    motif: 0,
    contour: "free",
    rootFirst: true,
  };

  const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high);
  /** A whole number between -amount and +amount */
  const wobble = (amount: number): number => Math.round((Math.random() * 2 - 1) * amount);

  /**
   * `count` packed steps: a melody over the scale's degrees in the chosen octaves, shaped by the contour, repeated
   * every `motif` steps when a motif is set. Each step's gate, slide and accent are drawn with their own chances.
   */
  export function steps(options: CubedRandomizeOptions, count: number): ReadonlyArray<number> {
    const pitchClasses = Array.from({ length: 12 }, (_, key) => key).filter(key => options.scale.has(key));
    const degreesPerOctave = pitchClasses.length === 0 ? 1 : pitchClasses.length;
    const classes = pitchClasses.length === 0 ? [0] : pitchClasses;
    const top = degreesPerOctave * Math.max(1, options.octaves) - 1;
    const lowest = (options.octave + 2) * 12 + options.root;
    const noteOf = (degree: number): number => {
      const d = clamp(degree, 0, top);
      return clamp(lowest + classes[d % degreesPerOctave] + Math.floor(d / degreesPerOctave) * 12, 0, 127);
    };

    const period = options.motif > 0 ? Math.min(options.motif, count) : count;
    const degrees: number[] = [];
    for (let i = 0; i < period; i++) {
      if (options.rootFirst && i === 0) {
        degrees.push(0);
        continue;
      }
      const ramp = period < 2 ? 0 : (i / (period - 1)) * top;
      let degree: number;
      switch (options.contour) {
        case "walk": degree = i === 0 ? (top + 1) >> 1 : degrees[i - 1] + wobble(2); break;
        case "rise": degree = Math.round(ramp) + wobble(1); break;
        case "fall": degree = Math.round(top - ramp) + wobble(1); break;
        default: degree = Math.floor(Math.random() * (top + 1));
      }
      degrees.push(clamp(degree, 0, top));
    }

    const motif = degrees.map((degree, i) => CubedStep.pack({
      note: noteOf(degree),
      active: (options.rootFirst && i === 0) || Math.random() < options.density,
      slide: Math.random() < options.slide,
      accent: Math.random() < options.accent,
    }));
    return Array.from({ length: count }, (_, i) => motif[i % period]);
  }
}

export namespace AblPattern {
  /** The note of ABL3 pitch 0 */
  export const BASE_NOTE = 36;

  const SEMITONE_OF: Readonly<Record<string, number>> = {
    c: 0, "c#": 1, d: 2, "d#": 3, e: 4, f: 5, "f#": 6, g: 7, "g#": 8, a: 9, "a#": 10, b: 11,
  };

  /** ABL2's note names: `a#3`, or `c-5` where `-` stands for no accidental. The octave is 12 × the number. */
  function noteName(text: string): number | null {
    const named = /^([a-g][#-]?)(-?\d+)$/.exec(text.toLowerCase());
    if (named === null) return null;
    const semitone = SEMITONE_OF[named[1].replace("-", "")];
    if (semitone === undefined) return null;
    const note = semitone + Number.parseInt(named[2], 10) * 12;
    return note >= 0 && note <= 127 ? note : null;
  }

  const on = (column: string | undefined): boolean => column !== undefined && Number.parseInt(column, 10) !== 0;

  /**
   * Read an AudioRealism ABL `.pat` file, both dialects: lines starting with `;` are comments, every other line is one
   * step. ABL2 lines start with a note name (`note gate accent slide`), ABL3 lines with a pitch above BASE_NOTE
   * (`pitch down up accent slide gate`, down and up moving it an octave). Unreadable lines are skipped.
   */
  export function parse(text: string): CubedPatternData {
    const steps: CubedStep[] = [];
    for (const line of text.split(/\r?\n/).map(raw => raw.trim())) {
      if (line === "" || line.startsWith(";")) continue;
      const columns = line.split(/\s+/);
      const named = noteName(columns[0]);
      if (named !== null) {
        steps.push({ note: named, active: on(columns[1]), accent: on(columns[2]), slide: on(columns[3]) });
        continue;
      }
      const pitch = Number.parseInt(columns[0], 10);
      if (!Number.isFinite(pitch)) continue;
      const octaveShift = (on(columns[2]) ? 12 : 0) - (on(columns[1]) ? 12 : 0);
      steps.push({
        note: Math.min(Math.max(BASE_NOTE + pitch + octaveShift, 0), 127),
        accent: on(columns[3]), slide: on(columns[4]), active: on(columns[5]),
      });
    }
    return { length: steps.length, steps };
  }
}
