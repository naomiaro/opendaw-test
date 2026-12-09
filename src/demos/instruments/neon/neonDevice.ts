import { Float32Field, Int32Field, type Box } from "@opendaw/lib-box";
import { PluginBoxes, SchemaParameters } from "@opendaw/studio-adapters";
import { floatField, intField, schemaBoxOf } from "@/lib/deviceFields";
import type { CzEnvelope, CzTone } from "./czSysex";

// Neon is a plugin: its box is a schema box, its fields are reached by name, and the labels of its choice fields live
// in its schema. These helpers are what the demo needs of the Neon helpers the SDK no longer exports (they moved into
// the plugin's editor, crates/stock-devices/device-neon/editor/ in openDAW).

export type NeonEnvelopeKind = "pitch" | "dcw" | "dca";

/** The `envelopes` array holds each line's pitch, DCW and DCA envelopes in that order: line 1's three, then line 2's. */
export const neonEnvelopeIndex = (line: 0 | 1, kind: NeonEnvelopeKind): number =>
  line * 3 + (kind === "pitch" ? 0 : kind === "dcw" ? 1 : 2);

export const NEON_ENVELOPE_STAGES = 8;

/** Path of one envelope's field: `envelopes.<index>.<name>` */
export const neonEnvelopePath = (index: number, name: string): string => `envelopes.${index}.${name}`;

/** A Neon field that holds a number, whether the schema stores it as int32 or float32. */
export function neonNumberField(box: Box, path: string): Int32Field | Float32Field {
  const field = PluginBoxes.fieldAt(schemaBoxOf(box), path);
  if (field instanceof Int32Field || field instanceof Float32Field) return field;
  throw new Error(`Neon field ${path} does not hold a number`);
}

/**
 * Write a decoded CZ tone into a Neon's fields (raw hardware values). Call inside a transaction, so a preset load is
 * one undo step. The .syx note and fine pair folds into one cents value, 60 fine steps to a semitone, so the detune
 * the panel reads can be fractional.
 */
export function applyCzTone(box: Box, tone: CzTone): void {
  intField(box, "lineSelect").setValue(tone.lineSelect);
  intField(box, "modulation").setValue(tone.modulation);
  intField(box, "octave").setValue(tone.octave);
  const cents = tone.detuneNote * 100 + tone.detuneFine * (100 / 60);
  floatField(box, "detune").setValue(Math.max(-4800, Math.min(4800, cents)));
  intField(box, "vibrato.wave").setValue(tone.vibratoWave);
  floatField(box, "vibrato.delay").setValue(tone.vibratoDelay);
  floatField(box, "vibrato.rate").setValue(tone.vibratoRate);
  floatField(box, "vibrato.depth").setValue(tone.vibratoDepth);
  tone.lines.forEach((line, index) => {
    const lineIndex = index as 0 | 1;
    intField(box, `lines.${lineIndex}.wave1`).setValue(line.wave1);
    intField(box, `lines.${lineIndex}.wave2`).setValue(line.wave2);
    floatField(box, `lines.${lineIndex}.dcwKeyFollow`).setValue(line.dcwKeyFollow);
    floatField(box, `lines.${lineIndex}.dcaKeyFollow`).setValue(line.dcaKeyFollow);
    writeEnvelope(box, neonEnvelopeIndex(lineIndex, "pitch"), line.pitchEnv);
    writeEnvelope(box, neonEnvelopeIndex(lineIndex, "dcw"), line.dcwEnv);
    writeEnvelope(box, neonEnvelopeIndex(lineIndex, "dca"), line.dcaEnv);
  });
}

function writeEnvelope(box: Box, index: number, envelope: CzEnvelope): void {
  for (let stage = 1; stage <= NEON_ENVELOPE_STAGES; stage++) {
    floatField(box, neonEnvelopePath(index, `rate${stage}`)).setValue(envelope.rates[stage - 1] ?? 0);
    floatField(box, neonEnvelopePath(index, `level${stage}`)).setValue(envelope.levels[stage - 1] ?? 0);
  }
  intField(box, neonEnvelopePath(index, "sustain")).setValue(envelope.sustain);
  intField(box, neonEnvelopePath(index, "end")).setValue(envelope.end);
}

export interface NeonLabels {
  readonly lineSelect: ReadonlyArray<string>;
  readonly modulation: ReadonlyArray<string>;
  readonly vibratoWave: ReadonlyArray<string>;
  /** Wave 1's choices */
  readonly waves: ReadonlyArray<string>;
  /** Wave 2's choices: "Off", then the waves */
  readonly wave2: ReadonlyArray<string>;
}

/** The labels of a choice field, as its parameter prints each of its values. Read from the plugin's schema. */
export function choiceLabels(box: Box, path: string): ReadonlyArray<string> {
  const schemaBox = schemaBoxOf(box);
  const field = PluginBoxes.fieldAt(schemaBox, path);
  const description = SchemaParameters.describe(schemaBox).find(candidate => candidate.field === field);
  if (description === undefined || description.type !== "number" || description.valueMapping.floating()) {
    throw new Error(`Neon field ${path} is not a choice parameter`);
  }
  const { valueMapping, stringMapping } = description;
  const low = valueMapping.y(0);
  return Array.from({ length: valueMapping.y(1) - low + 1 }, (_, i) => stringMapping.x(low + i).value);
}

export function neonLabels(box: Box): NeonLabels {
  return {
    lineSelect: choiceLabels(box, "lineSelect"),
    modulation: choiceLabels(box, "modulation"),
    vibratoWave: choiceLabels(box, "vibrato.wave"),
    waves: choiceLabels(box, "lines.0.wave1"),
    wave2: choiceLabels(box, "lines.0.wave2"),
  };
}
