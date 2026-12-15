/**
 * The FX Bundler's macro list, after the manual: per macro its name (double-click renames), a large knob for its
 * value and a row per mapped parameter with Target, Min, Max and x. Min and Max are the parameter's values at each end
 * (`mappingRangeInUnits`), printed and parsed as the parameter prints itself (its string mapping: a feedback of 0.3
 * reads "30" beside "%"), and written back as offsets (`writeMappingEnd`). They take a typed value, committed on
 * Enter or blur, or arrow-key steps of 1 % of the parameter's range; there is no pointer drag. A range whose Min
 * offset is above its Max offset is marked reversed. Deleting a macro takes its mappings with it (the mapping's
 * pointer to the macro is mandatory).
 */
import React, { useRef, useState } from "react";
import { Box, Button, Flex, Text } from "@radix-ui/themes";
import { clamp, StringMapping } from "@opendaw/lib-std";
import type { AudioFxBundlerBox, FxBundlerMacroBox } from "@opendaw/studio-boxes";
import { FxBundler, type AutomatableParameterFieldAdapter } from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";
import { useEditVersion } from "@/hooks/useEditVersion";
import { macroRows, mappableParameters, mappingRangeInUnits, writeMappingEnd, type MacroRow } from "@/lib/fxBundlerMacros";

export type MacroListProject = Pick<Project, "editing" | "boxAdapters" | "parameterFieldAdapters">;

export interface BundlerMacroListProps {
  project: MacroListProject;
  bundler: AudioFxBundlerBox;
}

type Mapping = MacroRow["mappings"][number];

const KNOB_SIZE = 72;
const KNOB_STEP = 0.01;
const KNOB_PAGE = 0.1;
const DRAG_PIXELS_FOR_FULL_RANGE = 160;
const RANGE_STEP = 0.01;

const fieldStyle: React.CSSProperties = {
  fontFamily: "var(--mc-mono)", fontSize: 12, background: "var(--mc-panel)", color: "var(--mc-text)",
  border: "1px solid var(--mc-line-bright)", borderRadius: 4, padding: "2px 4px",
};

/** A rotary control: drag vertically (one undo step per drag), or arrow / page / Home / End keys (one per key). */
const MacroKnob: React.FC<{ project: MacroListProject; macro: FxBundlerMacroBox }> = ({ project, macro }) => {
  const value = macro.value.getValue();
  const drag = useRef<{ y: number; from: number } | null>(null);
  // a drag's moves share one undo step: unmarked writes, marked when the drag ends; a key press is a step of its own
  const write = (next: number, mark = true) => {
    const clamped = clamp(next, 0, 1);
    if (clamped !== macro.value.getValue()) project.editing.modify(() => macro.value.setValue(clamped), mark);
  };
  const endDrag = () => {
    if (drag.current === null) return;
    drag.current = null;
    project.editing.mark();
  };
  const angle = -135 + value * 270;
  const label = `${macro.label.getValue()} value`;
  return (
    <svg
      role="slider" tabIndex={0} aria-label={label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)} aria-valuetext={`${Math.round(value * 100)} %`}
      width={KNOB_SIZE} height={KNOB_SIZE} viewBox="-50 -50 100 100" style={{ cursor: "ns-resize", touchAction: "none" }}
      onPointerDown={event => {
        drag.current = { y: event.clientY, from: macro.value.getValue() };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={event => {
        if (drag.current === null) return;
        write(drag.current.from + (drag.current.y - event.clientY) / DRAG_PIXELS_FOR_FULL_RANGE, false);
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onKeyDown={event => {
        const delta = ({ ArrowUp: KNOB_STEP, ArrowRight: KNOB_STEP, ArrowDown: -KNOB_STEP, ArrowLeft: -KNOB_STEP,
          PageUp: KNOB_PAGE, PageDown: -KNOB_PAGE } as Record<string, number>)[event.key];
        if (delta !== undefined) write(macro.value.getValue() + delta);
        else if (event.key === "Home") write(0);
        else if (event.key === "End") write(1);
        else return;
        event.preventDefault();
      }}>
      <circle r="44" fill="var(--mc-panel)" stroke="var(--mc-line-bright)" strokeWidth="3" />
      <g transform={`rotate(${angle})`}>
        <line x1="0" y1="-14" x2="0" y2="-40" stroke="var(--mc-amber)" strokeWidth="6" strokeLinecap="round" />
      </g>
    </svg>
  );
};

const MacroName: React.FC<{ project: MacroListProject; macro: FxBundlerMacroBox }> = ({ project, macro }) => {
  const [draft, setDraft] = useState<string | null>(null);
  // set once the edit is over: a blur the browser fires on the unmounting input must not commit again or revive a cancel
  const finished = useRef(true);
  const name = macro.label.getValue();
  const cancel = () => { finished.current = true; setDraft(null); };
  const commit = () => {
    if (finished.current) return;
    finished.current = true;
    if (draft !== null && draft.trim() !== "" && draft !== name) {
      project.editing.modify(() => macro.label.setValue(draft));
    }
    setDraft(null);
  };
  return draft === null ? (
    <Text size="3" weight="medium" title="Double-click to rename" data-macro-name="" onDoubleClick={() => { finished.current = false; setDraft(name); }}>
      {name}
    </Text>
  ) : (
    <input
      autoFocus aria-label="Macro name" value={draft} style={fieldStyle} onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={event => {
        if (event.key === "Enter") commit();
        else if (event.key === "Escape") cancel();
      }} />
  );
};

/**
 * One end of a mapping, printed and parsed through the parameter's string mapping (what its own display uses), stored
 * as the field value. A switch's end is shown, not typed: it is On or Off.
 */
const MappingEnd: React.FC<{
  project: MacroListProject; mapping: Mapping["mapping"]; parameter: AutomatableParameterFieldAdapter; end: "min" | "max";
  label: string;
}> = ({ project, mapping, parameter, end, label }) => {
  const [draft, setDraft] = useState<string | null>(null);
  const finished = useRef(true);
  const range = mappingRangeInUnits(parameter as AutomatableParameterFieldAdapter<number>, mapping);
  const value: number | boolean = range[end];
  const write = (next: number) => {
    if (!Number.isFinite(next)) return;
    project.editing.modify(() => writeMappingEnd(parameter as AutomatableParameterFieldAdapter<number>, mapping, end, next));
  };
  if (typeof value === "boolean") {
    return <Text size="1" style={{ fontFamily: "var(--mc-mono)" }} data-mapping-end={end}>{value ? "On" : "Off"}</Text>;
  }
  const mapping01 = parameter.valueMapping as { x(v: number): number; y(u: number): number };
  // shown and typed as the parameter prints itself (a percent parameter's 0.3 is "30" with "%")
  const strings = parameter.stringMapping as StringMapping<number>;
  const printed = strings.x(value);
  const shown = printed.value;
  const parse = (text: string): number | null => {
    const result = strings.y(StringMapping.withDisplayUnit(text, printed.unit));
    if (result.type === "unitValue") return mapping01.y(clamp(result.value, 0, 1));
    if (result.type === "explicit") return result.value;
    return null;
  };
  const commit = () => {
    if (finished.current) return;
    finished.current = true;
    const next = draft !== null && draft.trim() !== "" ? parse(draft) : null;
    if (next !== null) write(next);
    setDraft(null);
  };
  const cancel = () => { finished.current = true; setDraft(null); };
  const step = (direction: 1 | -1) =>
    write(mapping01.y(clamp(mapping01.x(value) + direction * RANGE_STEP, 0, 1)));
  return (
    <input
      aria-label={label} data-mapping-end={end} inputMode="decimal" value={draft ?? shown}
      style={{ ...fieldStyle, width: 72, textAlign: "right" }}
      onChange={event => { finished.current = false; setDraft(event.target.value); }} onBlur={commit}
      onKeyDown={event => {
        if (event.key === "Enter") commit();
        else if (event.key === "Escape") cancel();
        else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          cancel();
          step(event.key === "ArrowUp" ? 1 : -1);
        }
      }} />
  );
};

const MappingRow: React.FC<{ project: MacroListProject; entry: Mapping }> = ({ project, entry }) => {
  const { mapping, parameter, deviceLabel } = entry;
  const target = `${deviceLabel} ${parameter.name}`.trim();
  const reversed = mapping.min.getValue() > mapping.max.getValue();
  const unit = parameter.getPrintValue().unit;
  return (
    <Flex align="center" gap="3" data-mapping-row={target} data-reversed={reversed ? "" : undefined}>
      <Text size="1" style={{ flex: 1, minWidth: 0 }}>{target}</Text>
      <MappingEnd project={project} mapping={mapping} parameter={parameter} end="min" label={`${target} Min`} />
      <MappingEnd project={project} mapping={mapping} parameter={parameter} end="max" label={`${target} Max`} />
      <Text size="1" color="gray" style={{ width: 28 }}>{unit}</Text>
      <Text size="1" color="amber" style={{ width: 64 }}>{reversed ? "reversed" : ""}</Text>
      <Button size="1" variant="ghost" color="gray" aria-label={`Remove mapping ${target}`}
              onClick={() => project.editing.modify(() => mapping.delete())}>
        ×
      </Button>
    </Flex>
  );
};

const AddParameter: React.FC<{ project: MacroListProject; bundler: AudioFxBundlerBox; macro: FxBundlerMacroBox }> = (
  { project, bundler, macro }) => {
  const options = mappableParameters(project, bundler, macro);
  return (
    <select
      aria-label={`Add Parameter to ${macro.label.getValue()}`} value="" style={fieldStyle} disabled={options.length === 0}
      onChange={event => {
        const choice = options.find(({ parameter }) => parameter.field.address.toString() === event.target.value);
        if (choice !== undefined) project.editing.modify(() => FxBundler.map(macro, choice.parameter.field));
      }}>
      <option value="" disabled>Add Parameter</option>
      {options.map(({ deviceLabel, parameter }) => (
        <option key={parameter.field.address.toString()} value={parameter.field.address.toString()}>
          {deviceLabel} · {parameter.name}
        </option>
      ))}
    </select>
  );
};

export const BundlerMacroList: React.FC<BundlerMacroListProps> = ({ project, bundler }) => {
  useEditVersion(project);
  const rows = macroRows(project, bundler);
  return (
    <Flex direction="column" gap="4" data-macro-list="">
      {rows.map(({ macro, mappings }) => (
        <Flex key={macro.address.toString()} gap="4" align="start" data-macro={macro.label.getValue()}
              style={{ borderTop: "1px solid var(--mc-line)", paddingTop: 12 }}>
          <MacroKnob project={project} macro={macro} />
          <Flex direction="column" gap="2" style={{ flex: 1, minWidth: 0 }}>
            <Flex align="center" justify="between" gap="2">
              <MacroName project={project} macro={macro} />
              <Button size="1" variant="ghost" color="gray" aria-label={`Remove macro ${macro.label.getValue()}`}
                      onClick={() => project.editing.modify(() => macro.delete())}>
                ×
              </Button>
            </Flex>
            {mappings.map(entry => <MappingRow key={entry.mapping.address.toString()} project={project} entry={entry} />)}
            <Box><AddParameter project={project} bundler={bundler} macro={macro} /></Box>
          </Flex>
        </Flex>
      ))}
      <Box>
        <Button size="1" variant="soft" color="gray" onClick={() => project.editing.modify(() => FxBundler.createMacro(bundler))}>
          Add Macro
        </Button>
      </Box>
    </Flex>
  );
};
