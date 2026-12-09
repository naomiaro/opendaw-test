import { SchemaFields, SchemaRegistry, type AnyField, type ParameterSchema, type PointerTypes } from "@opendaw/lib-box";

// What a stock device's schema says about one of its fields: the parameter's labels, the integer range. The schemas
// are registered when the plugin catalogue is installed (`SdkAssets.install()` in a page, the Vitest setup file in
// Node), so these read lazily, never at module load.

type NamedField = AnyField<PointerTypes> & { readonly name: string };

/** The schema of `boxType`'s top-level field `name` (the camel-cased name code uses, "modeIndex"). */
export function fieldSchemaOf(boxType: string, name: string): NamedField {
  const schema = SchemaRegistry.find(boxType).unwrap(`no schema for '${boxType}': is the plugin catalogue installed?`);
  const fields = Object.values(schema.class.fields) as NamedField[];
  const field = fields.find((each) => SchemaFields.identifierOf(each.name) === name);
  if (field === undefined) throw new Error(`${boxType} has no field '${name}'`);
  return field;
}

/** The labels the device prints for an indexed parameter, in index order ("Up", "Down", …). */
export function parameterLabelsOf(boxType: string, name: string): readonly string[] {
  const field = fieldSchemaOf(boxType, name);
  const parameter = "parameter" in field ? (field.parameter as ParameterSchema | undefined) : undefined;
  const labels = parameter?.labels;
  if (labels === undefined) throw new Error(`${boxType}.${name} has no parameter labels`);
  return labels;
}

/** The inclusive range of an int32 field, from its constraints (`{min, max}` or `{length}`, which counts from 0). */
export function intRangeOf(boxType: string, name: string): { readonly min: number; readonly max: number } {
  const field = fieldSchemaOf(boxType, name);
  if (field.type !== "int32") throw new Error(`${boxType}.${name} is a ${field.type}, not an int32`);
  const constraints = field.constraints;
  if (typeof constraints !== "object") throw new Error(`${boxType}.${name} has named constraints '${String(constraints)}'`);
  if ("length" in constraints) return { min: 0, max: constraints.length - 1 };
  if ("min" in constraints) return { min: constraints.min, max: constraints.max };
  throw new Error(`${boxType}.${name} has no integer range`);
}
