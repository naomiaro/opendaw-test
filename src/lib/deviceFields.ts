import { asInstanceOf, panic, type Class } from "@opendaw/lib-std";
import {
  BooleanField,
  Field,
  Float32Field,
  Int32Field,
  SchemaBox,
  StringField,
  type Box,
} from "@opendaw/lib-box";
import { PluginBoxes } from "@opendaw/studio-adapters";

// Every stock device is a plugin: its box is a schema box with no generated getters, and its fields are reached by
// name. A path is the field's name in the device's schema.json (camel cased), dotted through nested objects and
// array indices ("lowBell.gain", "patterns.3.groove"). A misnamed path or a field of another type throws, so a
// renamed schema field fails loudly at the first read instead of writing nowhere.

/** The box as a plugin's schema box. Throws for a box that is not a plugin device (a Tape, a Playfield, a script
 *  device, a placeholder for a plugin that is not installed). */
export const schemaBoxOf = (box: Box): SchemaBox =>
  box instanceof SchemaBox ? box : panic(`${box.name} is not a plugin device box`);

export const deviceField = <F extends Field>(box: Box, path: string, type: Class<F>): F =>
  asInstanceOf(PluginBoxes.fieldAt(schemaBoxOf(box), path), type);

export const floatField = (box: Box, path: string): Float32Field => deviceField(box, path, Float32Field);
export const intField = (box: Box, path: string): Int32Field => deviceField(box, path, Int32Field);
export const boolField = (box: Box, path: string): BooleanField => deviceField(box, path, BooleanField);
export const stringField = (box: Box, path: string): StringField => deviceField(box, path, StringField);
