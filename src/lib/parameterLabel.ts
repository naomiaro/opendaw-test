/**
 * A parameter's label in a panel that lists every parameter of a device. `SchemaParameters.describe` names a nested
 * field by its schema's parameter name when it has one, and those names repeat across groups (Revamp's seven bands
 * each have an "Enabled"). A nested parameter whose name does not already name its group gets the group path in
 * front: "High Pass · Enabled"; "High-Pass Freq" stays as it is.
 */
import { Strings } from "@opendaw/lib-std";
import { ArrayField, ObjectField, type Field } from "@opendaw/lib-box";

const displayName = (name: string): string => Strings.hyphenToCamelCase(name)
  .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
  .replace(/^./, first => first.toUpperCase());

const letters = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, "");

export function groupPathOf(field: Field): string[] {
  const groups: string[] = [];
  let vertex: unknown = field.parent;
  while (vertex instanceof ObjectField && !(vertex.parent instanceof ArrayField)) {
    groups.unshift(displayName(vertex.fieldName));
    vertex = vertex.parent;
  }
  return groups;
}

export function parameterLabel(description: { readonly name: string; readonly field: Field }): string {
  const groups = groupPathOf(description.field);
  if (groups.length === 0 || letters(description.name).includes(letters(groups[groups.length - 1]))) {
    return description.name;
  }
  return [...groups, description.name].join(" · ");
}
