/**
 * The rows of the audio effect semantics audit (`audio-effect-semantics-audit-debug-demo.html`). A row is one claim of
 * a stock audio effect's manual (packages/app/manual/public/devices/audio/ in the openDAW checkout), with the manual
 * section in `claim`.
 *
 * - A render row is rendered offline like the FX containers audit (fxContainers.ts): its reference (`null` = the bare
 *   unit) and each of its renders go through `prepareRenderCopy`, the build running on the copy's own unit; `judge`
 *   receives them in order, with the row's signal as `ctx.input`.
 * - A range row renders nothing: the page inserts the row's factory and hands `check` the device's parameter
 *   descriptions as the installed SDK gives them (`SchemaParameters.describe`) and the device box itself (for a field
 *   `describe` leaves out, read through the box's run-time schema). The manual's numbers are constants
 *   here; the schema's are read at run time, never from the crates' schema.json.
 */
import type { StringResult } from "@opendaw/lib-std";
import { Constraints, SchemaFields, type SchemaBox } from "@opendaw/lib-box";
import type { AudioUnitBox } from "@opendaw/studio-boxes";
import type { SchemaParameters } from "@opendaw/studio-adapters";
import { EffectFactories, type EffectFactory, type Project } from "@opendaw/studio-core";
import { intField } from "@/lib/deviceFields";
import type { AesJudge, AesStatus, AesVerdict } from "./audioEffectSemanticsJudges";
import type { AesSignal } from "./audioEffectSemanticsSignals";
import { COLOUR_ROWS, TIDAL_FRACTIONS } from "./audioEffectSemanticsRows/colour";
import { BARE_UNIT_IDENTITY, CONTROL_ROWS } from "./audioEffectSemanticsRows/controls";
import { DYNAMICS_ROWS } from "./audioEffectSemanticsRows/dynamics";
import { DELAY_FRACTIONS, FILTERS_DELAY_ROWS } from "./audioEffectSemanticsRows/filtersDelay";
import { insertDevice } from "./audioEffectSemanticsRows/insertDevice";
export { BARE_UNIT_IDENTITY, COLOUR_ROWS, CONTROL_ROWS, DYNAMICS_ROWS, FILTERS_DELAY_ROWS, insertDevice };

export const AES_DEVICES = [
  "compressor", "gate", "maximizer", "revamp", "delay", "crusher", "stereo-tool", "tidal", "fold", "waveshaper",
  "harness",
] as const;
export type AesDevice = (typeof AES_DEVICES)[number];

/** Builds a row's graph on the render copy, on the copy's own unit */
export type AesBuild = (project: Project, unit: AudioUnitBox) => void;

interface AesRowBase {
  readonly id: string;
  readonly device: AesDevice;
  readonly label: string;
  /** The manual's claim, with its section */
  readonly claim: string;
  /** The status a healthy SDK and a correct manual give; a known finding keeps the claim's status and reads not OK */
  readonly expected: AesStatus;
}

export interface AesRenderRow extends AesRowBase {
  readonly kind: "render";
  readonly signal: AesSignal;
  /** Project tempo for the render; 120 when absent */
  readonly bpm?: number;
  /** The reference render's build; `null` renders the bare unit */
  readonly reference: AesBuild | null;
  readonly renders: readonly { readonly label: string; readonly build: AesBuild }[];
  readonly judge: AesJudge;
}

export interface AesRangeRow extends AesRowBase {
  readonly kind: "range";
  readonly factory: EffectFactory;
  /** Throws when a field it needs is missing: the page records `error` */
  readonly check: (descriptions: ReadonlyArray<SchemaParameters.Description>, box: SchemaBox) => AesVerdict;
}

export type AesRow = AesRenderRow | AesRangeRow;

// ---------------------------------------------------------------------------------------------------------------
// Range checks

type NumberDescription = Extract<SchemaParameters.Description, { type: "number" }>;

const { Compressor, Crusher, Delay, Fold, Gate, Maximizer, Revamp, StereoTool, Tidal, Waveshaper } =
  EffectFactories.AudioNamed;

const NO_RANGE = { manualMin: null, schemaMin: null, manualMax: null, schemaMax: null };

/** The number parameters named `fields` (schema field names), `count` of them in all; anything else throws */
function numberFields(
  descriptions: ReadonlyArray<SchemaParameters.Description>, fields: readonly string[], count: number,
): NumberDescription[] {
  const found = descriptions.filter(description => fields.includes(description.field.fieldName));
  if (found.length !== count) {
    throw new Error(`expected ${count} parameter(s) named ${fields.join(" / ")}, found ${found.length}`);
  }
  return found.map(description => {
    if (description.type !== "number") throw new Error(`${description.name} is not a number parameter`);
    return description;
  });
}

const show = (value: number, unit: string): string => {
  if (!Number.isFinite(value)) return value > 0 ? "+∞" : "−∞";
  return unit === "%" ? `${+(value * 100).toFixed(6)}` : `${value}`;
};

interface RangeSpec {
  readonly id: string;
  readonly device: AesDevice;
  readonly factory: EffectFactory;
  readonly label: string;
  readonly claim: string;
  readonly fields: readonly string[];
  /** How many parameters the fields name in all (Revamp's seven "frequency" bands); `fields.length` when absent */
  readonly count?: number;
  /** The manual's range in the field's own unit (a percent as a fraction, a manual "−∞" as -Infinity) */
  readonly min: number;
  readonly max: number;
  /** For the figure only; "%" shows the fraction as a percent */
  readonly unit: string;
  /** The manual says integer steps */
  readonly integer?: boolean;
}

/**
 * The lowest finite value of a mapping. A decibel mapping's y(0) is −∞ by definition (silence at knob 0, whatever its
 * minimum: lib-std `Decibel.y`), and it keeps its minimum private (`#min`), so the curve is read just above 0:
 * y(Number.MIN_VALUE) is its limit a − b/c, which lands on the minimum within float noise (measured on the installed
 * lib-std: −72 exactly for decibel(−72, −12, 0), −60.000000000000014 for decibel(−60, −12, 0)); rounded to 1e-9.
 * Any other mapping's minimum is y(0) itself.
 */
function finiteMinimum(mapping: NumberDescription["valueMapping"]): number {
  const bottom = snap(mapping.y(0));
  if (bottom !== Number.NEGATIVE_INFINITY) return bottom;
  return snap(mapping.y(Number.MIN_VALUE));
}

/** A mapped read rounded to 1e-9, so float noise in a mapping's arithmetic does not read as a different range;
 *  an infinity passes as it is */
const snap = (value: number): number => (Number.isFinite(value) ? Math.round(value * 1e9) / 1e9 : value);

/**
 * max = `valueMapping.y(1)`; min = `y(0)` (the silent bottom, −∞ on a decibel mapping) when the manual says "−∞",
 * else the mapping's finite minimum (`finiteMinimum`). Every mapped read is rounded to 1e-9 (`snap`), then compared
 * with the manual's numbers exactly.
 */
function rangeRow(spec: RangeSpec): AesRangeRow {
  const { id, device, factory, label, claim, fields, min, max, unit } = spec;
  return {
    kind: "range", id, device, factory, label, claim, expected: "as-claimed",
    check: descriptions => {
      const read = numberFields(descriptions, fields, spec.count ?? fields.length).map(description => {
        const schemaMin = snap(description.valueMapping.y(0));
        const schemaFiniteMin = finiteMinimum(description.valueMapping);
        const schemaMax = snap(description.valueMapping.y(1));
        const integer = !description.valueMapping.floating();
        const judgedMin = min === Number.NEGATIVE_INFINITY ? schemaMin : schemaFiniteMin;
        const ok = judgedMin === min && schemaMax === max && (spec.integer !== true || integer);
        return { description, schemaMin, schemaFiniteMin, schemaMax, integer, ok };
      });
      const bad = read.filter(entry => !entry.ok);
      const shown = bad[0] ?? read[0];
      const manual = `${show(min, unit)}..${show(max, unit)} ${unit}${spec.integer === true ? " integer" : ""}`.trim();
      const schemaOf = (entry: (typeof read)[number]): string =>
        `${entry.schemaMin === entry.schemaFiniteMin ? show(entry.schemaMin, unit)
          : `${show(entry.schemaMin, unit)} (lowest finite ${show(entry.schemaFiniteMin, unit)})`}`
        + `..${show(entry.schemaMax, unit)}${spec.integer === true && !entry.integer ? " continuous" : ""}`;
      return {
        status: bad.length === 0 ? "as-claimed" : "differs",
        figure: bad.length === 0
          ? `${manual} (${read.length} field${read.length === 1 ? "" : "s"}; schema ${schemaOf(read[0])})`
          : `manual ${manual}; ${bad.map(entry => `${entry.description.name} ${schemaOf(entry)}`).join("; ")}`,
        values: {
          manualMin: min, schemaMin: shown.schemaMin, schemaFiniteMin: shown.schemaFiniteMin, manualMax: max,
          schemaMax: shown.schemaMax,
          ...(spec.integer === true ? { integer: shown.integer ? 1 : 0 } : {}),
        },
      };
    },
  };
}

interface ChoiceSpec {
  readonly id: string;
  readonly device: AesDevice;
  readonly factory: EffectFactory;
  readonly label: string;
  readonly claim: string;
  readonly fields: readonly string[];
  readonly count?: number;
  /** The manual's choices in the manual's order */
  readonly choices: readonly string[];
  /** A choice the manual names without placing it in the list ("Off"): present once, left out of the order */
  readonly unplaced?: string;
  /** A schema label as the manual writes it */
  readonly read: (label: StringResult) => string;
}

/** Every index of an indexed field labelled, compared with the manual's list */
function choiceRow(spec: ChoiceSpec): AesRangeRow {
  const { id, device, factory, label, claim, fields, choices, unplaced, read } = spec;
  return {
    kind: "range", id, device, factory, label, claim, expected: "as-claimed",
    check: descriptions => {
      const lists = numberFields(descriptions, fields, spec.count ?? fields.length).map(description => {
        const from = description.valueMapping.y(0);
        const to = description.valueMapping.y(1);
        const labels = Array.from({ length: to - from + 1 }, (_, index) => read(description.stringMapping.x(from + index)));
        const placed = labels.filter(text => text !== unplaced);
        const unplacedOk = unplaced === undefined || labels.length - placed.length === 1;
        const firstMismatch = Array.from({ length: Math.max(placed.length, choices.length) }, (_, index) => index)
          .find(index => placed[index] !== choices[index]) ?? null;
        return { description, labels, placed, ok: unplacedOk && firstMismatch === null, firstMismatch };
      });
      const bad = lists.filter(entry => !entry.ok);
      const shown = bad[0] ?? lists[0];
      return {
        status: bad.length === 0 ? "as-claimed" : "differs",
        figure: bad.length === 0
          ? `${choices.length} choices as the manual lists them${unplaced === undefined ? "" : ` plus ${unplaced}`} (${lists.length} field${lists.length === 1 ? "" : "s"})`
          : bad.map(entry => `${entry.description.name}: ${entry.labels.join(", ")}`).join("; "),
        values: {
          ...NO_RANGE, manualCount: choices.length, schemaCount: shown.placed.length, firstMismatch: shown.firstMismatch,
        },
      };
    },
  };
}

/**
 * A manual claim on a field `SchemaParameters.describe` leaves out (not automatable, or deprecated), so it cannot be
 * read here. Reported; if the field ever shows up in the descriptions the check throws, to be turned into a real check.
 */
function unreadableRow(spec: {
  id: string; device: AesDevice; factory: EffectFactory; label: string; claim: string; expected: AesStatus; why: string;
  /** True once the SDK describes the field after all */
  described: (descriptions: ReadonlyArray<SchemaParameters.Description>) => boolean;
}): AesRangeRow {
  const { id, device, factory, label, claim, expected, why, described } = spec;
  return {
    kind: "range", id, device, factory, label, claim, expected,
    check: descriptions => {
      if (described(descriptions)) throw new Error(`the SDK now describes this field: make ${id} a real check`);
      return { status: "reported", figure: `not exposed by SchemaParameters.describe: ${why}`, values: { ...NO_RANGE } };
    },
  };
}

/**
 * Fold §1 Oversampling: "2x, 4x or 8x", "2x ... (default)". `overSampling` is no automatable parameter, so `describe`
 * leaves it out; the box's run-time schema gives its choice count (constraints) and labels (if the schema has any),
 * the live field its default. The manual lists 2x first and calls it the default, so its default index is 0. The schema
 * has no labels, so the choices are read from its description of the field ("0 = 2x, 1 = 4x, 2 = 8x"). Without either a
 * matching count and default cannot tell 2x from another first choice: then the row is `reported`.
 */
const FOLD_OVERSAMPLING_CHOICES = ["2x", "4x", "8x"];
const FOLD_OVERSAMPLING_DEFAULT = 0;

/** The choices a field's description lists as "index = name", in index order; undefined when it does not list 0, 1, 2, … */
export function choicesInDescription(text: string | undefined): string[] | undefined {
  const listed = [...(text ?? "").matchAll(/(\d+) = ([^,)]+)/g)];
  return listed.length > 0 && listed.every((match, index) => Number(match[1]) === index) ? listed.map(match => match[2].trim()) : undefined;
}

const foldOversamplingRow: AesRangeRow = {
  kind: "range", id: "range-fold-oversampling", device: "fold", factory: Fold,
  label: "Oversampling choices", claim: "Fold §1 Oversampling: 2x, 4x or 8x, 2x the default", expected: "as-claimed",
  check: (descriptions, box) => {
    if (descriptions.some(description => description.field.fieldName === "overSampling")) {
      throw new Error("the SDK now describes overSampling: judge its labels through the description");
    }
    const schema = Object.values(box.schema.class.fields)
      .find(field => SchemaFields.identifierOf(field.name) === "overSampling");
    if (schema === undefined || schema.type !== "int32") throw new Error("Fold has no int32 field overSampling");
    const kind = Constraints.int32Kind(schema.constraints);
    const count = kind.type === "length" ? kind.length : kind.type === "values" ? kind.values.length
      : kind.type === "range" ? kind.max - kind.min + 1 : null;
    const defaultIndex = intField(box, "overSampling").getValue();
    const described = schema.parameter?.description ?? schema.description;
    const labels = schema.parameter?.labels ?? choicesInDescription(described);
    const values = {
      ...NO_RANGE, manualCount: FOLD_OVERSAMPLING_CHOICES.length, schemaCount: count,
      manualDefaultIndex: FOLD_OVERSAMPLING_DEFAULT, schemaDefaultIndex: defaultIndex,
    };
    const read = `${count ?? "an open number of"} choices, default index ${defaultIndex}`;
    if (count !== FOLD_OVERSAMPLING_CHOICES.length || defaultIndex !== FOLD_OVERSAMPLING_DEFAULT) {
      return { status: "differs", figure: `manual 3 choices, default index 0 (2x); schema ${read}`, values };
    }
    if (labels !== undefined) {
      const same = labels.length === FOLD_OVERSAMPLING_CHOICES.length
        && labels.every((text, index) => text.toLowerCase() === FOLD_OVERSAMPLING_CHOICES[index]);
      return { status: same ? "as-claimed" : "differs", figure: `schema ${read}, labels ${labels.join(", ")}`, values };
    }
    return {
      status: "reported",
      figure: `schema ${read} as the manual; its labels are not readable at run time, so whether index 0 is 2x is open`
        + (described === undefined ? "" : ` (the schema describes the field as "${described}")`),
      values,
    };
  },
};

const fraction = (label: StringResult): string => `${label.value}${label.unit}`;

const compressor = (id: string, field: string, label: string, claim: string, min: number, max: number, unit: string) =>
  rangeRow({ id: `range-compressor-${id}`, device: "compressor", factory: Compressor, label, claim, fields: [field], min, max, unit });

const COMPRESSOR_RANGES: readonly AesRangeRow[] = [
  compressor("threshold", "threshold", "Threshold range", "Compressor §2.1 Threshold: −60 dB to 0 dB", -60, 0, "dB"),
  compressor("ratio", "ratio", "Ratio range", "Compressor §2.2 Ratio: 1:1 to 24:1", 1, 24, ":1"),
  compressor("knee", "knee", "Knee range", "Compressor §2.3 Knee: 0 dB to 24 dB", 0, 24, "dB"),
  compressor("makeup", "makeup", "Makeup range", "Compressor §2.4 Makeup Gain: −40 dB to +40 dB", -40, 40, "dB"),
  compressor("attack", "attack", "Attack range", "Compressor §3.1 Attack Time: 0 ms to 100 ms", 0, 100, "ms"),
  compressor("release", "release", "Release range", "Compressor §3.2 Release Time: 5 ms to 1500 ms", 5, 1500, "ms"),
  compressor("input-gain", "inputgain", "Input gain range", "Compressor §4.1 Input Gain: −30 dB to +30 dB", -30, 30, "dB"),
  compressor("mix", "mix", "Dry/wet range", "Compressor §4.2 Dry/Wet: 0% to 100%", 0, 1, "%"),
];

const GATE_RANGES: readonly AesRangeRow[] = [
  rangeRow({ id: "range-gate-attack", device: "gate", factory: Gate, label: "Attack range",
    claim: "Gate §2.1 Attack: 0 ms to 1000 ms", fields: ["attack"], min: 0, max: 1000, unit: "ms" }),
  rangeRow({ id: "range-gate-hold", device: "gate", factory: Gate, label: "Hold range",
    claim: "Gate §2.2 Hold: 0 ms to 500 ms", fields: ["hold"], min: 0, max: 500, unit: "ms" }),
  rangeRow({ id: "range-gate-release", device: "gate", factory: Gate, label: "Release range",
    claim: "Gate §2.3 Release: 1 ms to 2000 ms", fields: ["release"], min: 1, max: 2000, unit: "ms" }),
  rangeRow({ id: "range-gate-threshold", device: "gate", factory: Gate, label: "Threshold range",
    claim: "Gate §3.1 Threshold: −80 dB to 0 dB", fields: ["threshold"], min: -80, max: 0, unit: "dB" }),
  rangeRow({ id: "range-gate-return", device: "gate", factory: Gate, label: "Return range",
    claim: "Gate §3.2 Return: 0 dB to 24 dB", fields: ["return"], min: 0, max: 24, unit: "dB" }),
  rangeRow({ id: "range-gate-floor", device: "gate", factory: Gate, label: "Floor range",
    claim: "Gate §3.3 Floor: −∞ to 0 dB", fields: ["floor"], min: Number.NEGATIVE_INFINITY, max: 0, unit: "dB" }),
];

const MAXIMIZER_RANGES: readonly AesRangeRow[] = [
  rangeRow({ id: "range-maximizer-threshold", device: "maximizer", factory: Maximizer, label: "Threshold range",
    claim: "Maximizer §2 Threshold: −24 dB to 0 dB", fields: ["threshold"], min: -24, max: 0, unit: "dB" }),
];

const REVAMP_RANGES: readonly AesRangeRow[] = [
  rangeRow({ id: "range-revamp-frequency", device: "revamp", factory: Revamp, label: "Frequency range, every band",
    claim: "Revamp §2.1 Frequency: all bands 20 Hz to 20,000 Hz", fields: ["frequency"], count: 7,
    min: 20, max: 20_000, unit: "Hz" }),
  rangeRow({ id: "range-revamp-gain", device: "revamp", factory: Revamp, label: "Gain range, shelves and bells",
    claim: "Revamp §2.2 Gain: shelf and bell filters −24 dB to +24 dB", fields: ["gain"], count: 5,
    min: -24, max: 24, unit: "dB" }),
  rangeRow({ id: "range-revamp-q", device: "revamp", factory: Revamp, label: "Q range, pass filters and bells",
    claim: "Revamp §2.3 Q: pass and bell filters 0.01 to 10.0", fields: ["q"], count: 5, min: 0.01, max: 10, unit: "" }),
  choiceRow({ id: "range-revamp-order", device: "revamp", factory: Revamp, label: "Pass-filter orders",
    claim: "Revamp §2.4 Order: 12, 24, 36, 48 dB/oct (pass filters only)", fields: ["order"], count: 2,
    choices: ["12 db", "24 db", "36 db", "48 db"],
    read: label => `${label.value} ${label.unit}`.trim().toLowerCase() }),
  unreadableRow({ id: "range-revamp-output-gain", device: "revamp", factory: Revamp, label: "Output gain (deprecated)",
    claim: "Revamp: no manual section documents an output gain; the schema keeps one (±18 dB) marked deprecated",
    // Five band gains are described; a sixth would be the output gain
    described: descriptions => descriptions.filter(description => description.field.fieldName === "gain").length > 5,
    expected: "reported",
    why: "the schema's top-level output gain is deprecated (describe leaves deprecated fields out) and no manual documents it" }),
];

const DELAY_RANGES: readonly AesRangeRow[] = [
  rangeRow({ id: "range-delay-pre-ms", device: "delay", factory: Delay, label: "Pre-delay ms range, L and R",
    claim: "Delay §1 Pre-Delay: milliseconds 0 to 1000 ms", fields: ["preMillisTimeLeft", "preMillisTimeRight"],
    min: 0, max: 1000, unit: "ms" }),
  choiceRow({ id: "range-delay-pre-sync", device: "delay", factory: Delay, label: "Pre-delay fractions, L and R",
    claim: "Delay §1 Pre-Delay: sync as a musical fraction, \"Off\" for milliseconds (the fractions of §2's table)",
    fields: ["preSyncTimeLeft", "preSyncTimeRight"], choices: DELAY_FRACTIONS, unplaced: "Off", read: fraction }),
  rangeRow({ id: "range-delay-ms", device: "delay", factory: Delay, label: "Delay ms range",
    claim: "Delay §2 Delay Time: milliseconds 0 to 1000 ms", fields: ["delayMillis"], min: 0, max: 1000, unit: "ms" }),
  choiceRow({ id: "range-delay-fractions", device: "delay", factory: Delay, label: "Delay fractions",
    claim: "Delay §2 Delay Time: the musical fractions of the table, ascending, \"Off\" for milliseconds",
    fields: ["delayMusical"], choices: DELAY_FRACTIONS, unplaced: "Off", read: fraction }),
  rangeRow({ id: "range-delay-feedback", device: "delay", factory: Delay, label: "Feedback range",
    claim: "Delay §3 Feedback: 0% to 100%", fields: ["feedback"], min: 0, max: 1, unit: "%" }),
  rangeRow({ id: "range-delay-cross", device: "delay", factory: Delay, label: "Cross range",
    claim: "Delay §4 Cross: 0% to 100%", fields: ["cross"], min: 0, max: 1, unit: "%" }),
  rangeRow({ id: "range-delay-lfo-speed", device: "delay", factory: Delay, label: "LFO speed range",
    claim: "Delay §5 LFO Speed: 0.1 Hz to 5.0 Hz", fields: ["lfoSpeed"], min: 0.1, max: 5, unit: "Hz" }),
  rangeRow({ id: "range-delay-lfo-depth", device: "delay", factory: Delay, label: "LFO depth range",
    claim: "Delay §5 LFO Depth: 0 to 50 ms", fields: ["lfoDepth"], min: 0, max: 50, unit: "ms" }),
  rangeRow({ id: "range-delay-filter", device: "delay", factory: Delay, label: "Filter range",
    claim: "Delay §6 Filter: −100% to +100%", fields: ["filter"], min: -1, max: 1, unit: "%" }),
  rangeRow({ id: "range-delay-dry", device: "delay", factory: Delay, label: "Dry range",
    claim: "Delay §7 Dry: −72 dB to 0 dB", fields: ["dry"], min: -72, max: 0, unit: "dB" }),
  rangeRow({ id: "range-delay-wet", device: "delay", factory: Delay, label: "Wet range",
    claim: "Delay §8 Wet: −72 dB to 0 dB", fields: ["wet"], min: -72, max: 0, unit: "dB" }),
];

const CRUSHER_RANGES: readonly AesRangeRow[] = [
  rangeRow({ id: "range-crusher-crush", device: "crusher", factory: Crusher, label: "Crush range",
    claim: "Crusher §1 Crush: 0% to 100%", fields: ["crush"], min: 0, max: 1, unit: "%" }),
  rangeRow({ id: "range-crusher-bits", device: "crusher", factory: Crusher, label: "Bits range",
    claim: "Crusher §2 Bits: 1 to 16 bits (integer)", fields: ["bits"], min: 1, max: 16, unit: "bits", integer: true }),
  rangeRow({ id: "range-crusher-boost", device: "crusher", factory: Crusher, label: "Boost range",
    claim: "Crusher §3 Boost: 0 dB to 24 dB", fields: ["boost"], min: 0, max: 24, unit: "dB" }),
  rangeRow({ id: "range-crusher-mix", device: "crusher", factory: Crusher, label: "Mix range",
    claim: "Crusher §4 Mix: 0% to 100%", fields: ["mix"], min: 0, max: 1, unit: "%" }),
];

const STEREO_TOOL_RANGES: readonly AesRangeRow[] = [
  rangeRow({ id: "range-stereo-tool-volume", device: "stereo-tool", factory: StereoTool, label: "Volume range",
    claim: "Stereo Tool §1 Volume: −72 dB to +12 dB", fields: ["volume"], min: -72, max: 12, unit: "dB" }),
  rangeRow({ id: "range-stereo-tool-panning", device: "stereo-tool", factory: StereoTool, label: "Panning range",
    claim: "Stereo Tool §3 Panning: −100% to +100%", fields: ["panning"], min: -1, max: 1, unit: "%" }),
  rangeRow({ id: "range-stereo-tool-stereo", device: "stereo-tool", factory: StereoTool, label: "Stereo width range",
    claim: "Stereo Tool §4 Stereo: −100% to +100%", fields: ["stereo"], min: -1, max: 1, unit: "%" }),
  unreadableRow({ id: "range-stereo-tool-panning-modes", device: "stereo-tool", factory: StereoTool,
    label: "Panning modes", claim: "Stereo Tool §3 Panning modes: Linear and Equal Power",
    described: descriptions => descriptions.some(description => description.field.fieldName === "panningMixing"),
    expected: "reported", why: "the panning law (panningMixing) is not an automatable parameter, so its two modes cannot be read" }),
];

const TIDAL_RANGES: readonly AesRangeRow[] = [
  choiceRow({ id: "range-tidal-rate", device: "tidal", factory: Tidal, label: "Rates",
    claim: "Tidal §1 Rate: the tempo-synced fractions of the table, in its order", fields: ["rate"],
    choices: TIDAL_FRACTIONS, read: fraction }),
  rangeRow({ id: "range-tidal-slope", device: "tidal", factory: Tidal, label: "Slope range",
    claim: "Tidal §2 Slope: −100.0% to +100.0%", fields: ["slope"], min: -1, max: 1, unit: "%" }),
  rangeRow({ id: "range-tidal-offset", device: "tidal", factory: Tidal, label: "Offset range",
    claim: "Tidal §3 Offset: −180° to +180°", fields: ["offset"], min: -180, max: 180, unit: "°" }),
  rangeRow({ id: "range-tidal-depth", device: "tidal", factory: Tidal, label: "Depth range",
    claim: "Tidal §4 Depth: 0.0% to 100.0%", fields: ["depth"], min: 0, max: 1, unit: "%" }),
  rangeRow({ id: "range-tidal-symmetry", device: "tidal", factory: Tidal, label: "Symmetry range",
    claim: "Tidal §5 Symmetry: −100.0% to +100.0% (internally 0 to 1)", fields: ["symmetry"], min: 0, max: 1, unit: "" }),
  rangeRow({ id: "range-tidal-channel-offset", device: "tidal", factory: Tidal, label: "Ch. offset range",
    claim: "Tidal §6 Ch. Offset: −180° to +180°", fields: ["channelOffset"], min: -180, max: 180, unit: "°" }),
];

const FOLD_RANGES: readonly AesRangeRow[] = [
  foldOversamplingRow,
  rangeRow({ id: "range-fold-drive", device: "fold", factory: Fold, label: "Drive range",
    claim: "Fold §2 Drive: 0 dB to 30 dB", fields: ["drive"], min: 0, max: 30, unit: "dB" }),
  rangeRow({ id: "range-fold-volume", device: "fold", factory: Fold, label: "Volume range",
    claim: "Fold §3 Volume: −18 dB to 0 dB", fields: ["volume"], min: -18, max: 0, unit: "dB" }),
];

const WAVESHAPER_RANGES: readonly AesRangeRow[] = [
  rangeRow({ id: "range-waveshaper-input-gain", device: "waveshaper", factory: Waveshaper, label: "Input gain range",
    claim: "Waveshaper §2 Input Gain: 0 dB to 40 dB", fields: ["inputGain"], min: 0, max: 40, unit: "dB" }),
  rangeRow({ id: "range-waveshaper-mix", device: "waveshaper", factory: Waveshaper, label: "Mix range",
    claim: "Waveshaper §3 Mix: 0% to 100%", fields: ["mix"], min: 0, max: 1, unit: "%" }),
  rangeRow({ id: "range-waveshaper-output-gain", device: "waveshaper", factory: Waveshaper, label: "Output gain range",
    claim: "Waveshaper §4 Output Gain: −24 dB to 24 dB", fields: ["outputGain"], min: -24, max: 24, unit: "dB" }),
];

export const RANGE_ROWS: readonly AesRangeRow[] = [
  ...COMPRESSOR_RANGES, ...GATE_RANGES, ...MAXIMIZER_RANGES, ...REVAMP_RANGES, ...DELAY_RANGES, ...CRUSHER_RANGES,
  ...STEREO_TOOL_RANGES, ...TIDAL_RANGES, ...FOLD_RANGES, ...WAVESHAPER_RANGES,
];

export const AES_ROWS: readonly AesRow[] = [
  BARE_UNIT_IDENTITY, ...RANGE_ROWS, ...DYNAMICS_ROWS, ...FILTERS_DELAY_ROWS, ...COLOUR_ROWS, ...CONTROL_ROWS,
];

const isDevice = (value: string): value is AesDevice => (AES_DEVICES as readonly string[]).includes(value);

/** `?row=` all | <id> and `?device=` all | <device>, both optional; an unknown value throws naming the valid ones */
export function resolveRows(row: string | null, device: string | null): readonly AesRow[] {
  const allRows = row === null || row === "all";
  const allDevices = device === null || device === "all";
  if (!allRows && !AES_ROWS.some(candidate => candidate.id === row)) {
    throw new Error(`unknown row '${row}'; valid: all, ${AES_ROWS.map(candidate => candidate.id).join(", ")}`);
  }
  if (!allDevices && !isDevice(device)) {
    throw new Error(`unknown device '${device}'; valid: all, ${AES_DEVICES.join(", ")}`);
  }
  if (allRows && allDevices) return AES_ROWS;
  const rows = AES_ROWS.filter(candidate => (allRows || candidate.id === row) && (allDevices || candidate.device === device));
  if (rows.length === 0) throw new Error(`row '${row}' is not a ${device} row: the two select nothing together`);
  return rows;
}
