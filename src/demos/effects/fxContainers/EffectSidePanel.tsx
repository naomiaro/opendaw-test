/**
 * The parameters of the selected effect as bound sliders and switches. Inside a bundler's chain each parameter also
 * has a "Map to macro" menu: an existing macro of the bundler, or a new one. When an edit (an undo of the insert, a
 * delete) removes the device shown, the panel falls back to its empty state and calls `onGone`.
 */
import React, { useEffect, useMemo } from "react";
import { Flex, Text } from "@radix-ui/themes";
import { asInstanceOf, isInstanceOf } from "@opendaw/lib-std";
import { EffectDeviceSchemaBox } from "@opendaw/lib-box";
import type { AudioFxBundlerBox } from "@opendaw/studio-boxes";
import { FxBundler, PluginAudioEffectAdapter, SchemaParameters } from "@opendaw/studio-adapters";
import type { EffectBox, Project } from "@opendaw/studio-core";
import { ParamSlider } from "@/components/ParamSlider";
import { ParamSwitch } from "@/components/ParamSwitch";
import { useEditVersion } from "@/hooks/useEditVersion";
import { macroRows } from "@/lib/fxBundlerMacros";
import { parameterLabel } from "@/lib/parameterLabel";

export type SidePanelProject = Pick<Project, "editing" | "boxGraph" | "boxAdapters" | "parameterFieldAdapters">;

export interface EffectSidePanelProps {
  project: SidePanelProject;
  box: EffectBox | null;
  bundler: AudioFxBundlerBox | null;
  onGone?: () => void;
}

const NEW_MACRO = "new";

const MapToMacro: React.FC<{
  project: SidePanelProject; bundler: AudioFxBundlerBox; parameter: Parameter; name: string;
}> = ({ project, bundler, parameter, name }) => {
  const rows = macroRows(project, bundler);
  return (
    <select
      aria-label={`Map ${name} to macro`} value=""
      style={{ fontFamily: "var(--mc-mono)", fontSize: 12, background: "var(--mc-panel)", color: "var(--mc-text)",
        border: "1px solid var(--mc-line-bright)", borderRadius: 4, padding: "2px 4px" }}
      onChange={event => {
        const choice = event.target.value;
        project.editing.modify(() => {
          const macro = choice === NEW_MACRO
            ? FxBundler.createMacro(bundler)
            : rows.find(row => row.macro.address.toString() === choice)?.macro;
          if (macro !== undefined) FxBundler.map(macro, parameter.field);
        });
      }}>
      <option value="" disabled>Map to macro</option>
      {rows.map(({ macro }) => (
        <option key={macro.address.toString()} value={macro.address.toString()}
                disabled={FxBundler.isMapped(macro, parameter.field)}>
          {macro.label.getValue()}{FxBundler.isMapped(macro, parameter.field) ? " (mapped)" : ""}
        </option>
      ))}
      <option value={NEW_MACRO}>New macro</option>
    </select>
  );
};

type Parameter = ReturnType<typeof SchemaParameters.create>["knobs"][number];

export const EffectSidePanel: React.FC<EffectSidePanelProps> = ({ project, box, bundler, onGone }) => {
  useEditVersion(project);
  const live = box !== null && box.isAttached() && project.boxGraph.findBox(box.address.uuid).unwrapOrNull() === box;
  useEffect(() => {
    if (box !== null && !live) onGone?.();
  }, [box, live, onGone]);

  const device = useMemo(() => {
    if (box === null || !live || !isInstanceOf(box, EffectDeviceSchemaBox)) return null;
    const schemaBox = asInstanceOf(box, EffectDeviceSchemaBox);
    const { parameters } = project.boxAdapters.adapterFor(schemaBox, PluginAudioEffectAdapter);
    return { schemaBox, parameters, descriptions: SchemaParameters.describe(schemaBox) };
  }, [box, live, project]);

  if (device === null) {
    return <Text size="2" color="gray" data-side-panel-empty="">Select an effect to edit its parameters.</Text>;
  }
  const mappable = bundler !== null && FxBundler.enclosingBundlerOf(device.schemaBox).unwrapOrNull() === bundler;
  return (
    <Flex direction="column" gap="2" data-side-panel="">
      {device.descriptions.map(description => {
        const parameter = description.type === "number"
          ? SchemaParameters.knobOf(device.parameters, description.field)
          : SchemaParameters.toggleOf(device.parameters, description.field);
        const label = parameterLabel(description);
        return (
          <Flex key={description.field.address.toString()} align="end" gap="2" data-parameter={label}>
            {description.type === "number"
              ? <ParamSlider project={project} parameter={parameter} label={label} />
              : <ParamSwitch project={project} parameter={parameter} label={label} />}
            {mappable && bundler !== null && (
              <MapToMacro project={project} bundler={bundler} parameter={parameter as Parameter} name={label} />
            )}
          </Flex>
        );
      })}
    </Flex>
  );
};
