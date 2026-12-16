/**
 * One FX container as a compact device box: a row per layer or band (a bundler has one row, its chain), each with the
 * effect chips in index order, a level meter, gain / pan / mute / solo, an "Add effect" menu and, on a container that
 * does not own its rows, "+ layer" and a row x. Dry/Wet sits on the bottom line.
 *
 * Dependencies: `project` is the narrowest slice the edits need (`editing` for transactions, `boxGraph` and
 * `rootBoxAdapter` for the stock effect factories, which read the project groove); `meters` is the live stream
 * (`project.liveStreamReceiver` satisfies it as it is), a prop so a test can stand one in.
 */
import React, { useEffect, useRef, useState } from "react";
import { Box, Button, Flex, Text } from "@radix-ui/themes";
import { Option } from "@opendaw/lib-std";
import type { Address, Field } from "@opendaw/lib-box";
import type { AudioEffectCompositeBox } from "@opendaw/studio-boxes";
import {
  AudioFxBundlerDeviceBoxAdapter, Devices, type AudioCompositeAdapter, type AudioEffectCompositeCellBoxAdapter,
  type AudioEffectDeviceAdapter, type AutomatableParameterFieldAdapter, type EffectPointerType, type IndexedBoxAdapter, type IndexedBoxAdapterCollection,
} from "@opendaw/studio-adapters";
import type { EffectBox, Project } from "@opendaw/studio-core";
import type { LiveStreamReceiver } from "@opendaw/lib-fusion";
import type { Pointers } from "@opendaw/studio-enums";
// by path: the package index reaches for AudioWorkletNode, which the DOM tests do not have
import { EffectFactories } from "../../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js";
import { ParamSlider } from "@/components/ParamSlider";
import { useParameterUnit } from "@/hooks/useParameterUnit";
import { ADD_EFFECT_MENU } from "@/lib/fxContainerRecipes";
import { insertEffectAt } from "@/lib/fxContainers";

export type ContainerProject = Pick<Project, "api" | "boxGraph" | "editing" | "rootBoxAdapter">;
export type MeterSource = Pick<LiveStreamReceiver, "subscribeFloats">;
export type ContainerAdapter = AudioCompositeAdapter | AudioFxBundlerDeviceBoxAdapter;

export interface ContainerDeviceProps {
  project: ContainerProject;
  adapter: ContainerAdapter;
  selected: Option<EffectBox>;
  onSelect: (box: EffectBox | null) => void;
  meters: MeterSource;
}

type Chain = IndexedBoxAdapterCollection<AudioEffectDeviceAdapter, Pointers.AudioEffectHost>;
/** What a row needs of its host: the cell of a layer and the bundler both have a chain */
interface ChainHost {
  readonly audioEffects: Option<Chain>;
  readonly audioEffectsField: Option<Field<EffectPointerType>>;
}

const isSelected = (selected: Option<EffectBox>, box: unknown): boolean =>
  selected.nonEmpty() && selected.unwrap() === box;

/** The collection's adapters in index order, kept current through its own subscription */
function useAdapters<A extends IndexedBoxAdapter, P extends Pointers>(
  collection: IndexedBoxAdapterCollection<A, P> | null,
): ReadonlyArray<A> {
  const [adapters, setAdapters] = useState<ReadonlyArray<A>>(() => collection?.adapters() ?? []);
  useEffect(() => {
    if (collection === null) return setAdapters([]);
    const read = () => setAdapters([...collection.adapters()]);
    const subscription = collection.catchupAndSubscribe({ onAdd: read, onRemove: read, onReorder: read });
    return () => subscription.terminate();
  }, [collection]);
  return adapters;
}

const METER_FLOOR_DB = -60;
const METER_CEILING_DB = 6;

/** Two peak bars (left, right) written from the stream's callback: no state, no render per frame */
const PeakMeter: React.FC<{ meters: MeterSource; address: Address }> = ({ meters, address }) => {
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const subscription = meters.subscribeFloats(address, values => {
      [left.current, right.current].forEach((bar, channel) => {
        if (bar === null) return;
        const db = 20 * Math.log10(Math.max(values[channel], 1e-6));
        const ratio = Math.min(1, Math.max(0, (db - METER_FLOOR_DB) / (METER_CEILING_DB - METER_FLOOR_DB)));
        bar.style.height = `${ratio * 100}%`;
      });
    });
    return () => subscription.terminate();
  }, [meters, address]);
  const bar = (ref: React.RefObject<HTMLDivElement | null>) => (
    <div style={{ width: 4, height: "100%", background: "var(--mc-shade)", display: "flex", alignItems: "flex-end" }}>
      <div ref={ref} data-meter-bar="" style={{ width: "100%", height: "0%", background: "var(--mc-green)" }} />
    </div>
  );
  return (
    <div aria-hidden="true" style={{ display: "flex", gap: 2, height: 36, flexShrink: 0 }}>{bar(left)}{bar(right)}</div>
  );
};

const ToggleButton: React.FC<{
  project: Pick<Project, "editing">;
  parameter: AutomatableParameterFieldAdapter<boolean>;
  name: string;
  glyph: string;
  /** Replaces the plain write; Solo uses it to release the other layers in the same step */
  set?: (on: boolean) => void;
}> = ({ project, parameter, name, glyph, set }) => {
  const [unit, , write] = useParameterUnit(project, parameter);
  const on = unit >= 0.5;
  return (
    <Button size="1" variant={on ? "solid" : "outline"} color={on ? "amber" : "gray"} aria-pressed={on} aria-label={name}
            onClick={() => (set ? set(!on) : write(on ? 0 : 1))}>
      {glyph}
    </Button>
  );
};

const chipStyle: React.CSSProperties = { fontFamily: "var(--mc-mono)", fontSize: 12 };

const Chip: React.FC<{
  project: ContainerProject; device: AudioEffectDeviceAdapter; selected: Option<EffectBox>;
  onSelect: (box: EffectBox | null) => void;
}> = ({ project, device, selected, onSelect }) => {
  const [label, setLabel] = useState(() => device.labelField.getValue());
  useEffect(() => {
    const subscription = device.labelField.catchupAndSubscribe(field => setLabel(field.getValue()));
    return () => subscription.terminate();
  }, [device]);
  const active = isSelected(selected, device.box);
  const remove = () => {
    if (active) onSelect(null);
    project.editing.modify(() => Devices.deleteEffectDevices([device]));
  };
  return (
    <Flex align="center" data-chip="">
      <Button size="1" variant={active ? "solid" : "soft"} color={active ? "amber" : "gray"} aria-pressed={active}
              aria-label={`Select ${label}`} style={{ ...chipStyle, borderTopRightRadius: 0, borderBottomRightRadius: 0 }}
              onClick={() => onSelect(device.box as EffectBox)}>
        {label}
      </Button>
      <Button size="1" variant={active ? "solid" : "soft"} color={active ? "amber" : "gray"} aria-label={`Remove ${label}`}
              style={{ borderTopLeftRadius: 0, borderBottomLeftRadius: 0 }} onClick={remove}>
        ×
      </Button>
    </Flex>
  );
};

const AddEffect: React.FC<{ project: ContainerProject; host: ChainHost; label: string }> = ({ project, host, label }) => (
  <select
    aria-label={`Add effect to ${label}`} value=""
    style={{ ...chipStyle, background: "var(--mc-panel)", color: "var(--mc-text)", border: "1px solid var(--mc-line-bright)",
      borderRadius: 4, padding: "2px 4px" }}
    onChange={event => {
      const factory = EffectFactories.AudioNamed[event.target.value as (typeof ADD_EFFECT_MENU)[number]];
      const field = host.audioEffectsField.unwrap("this row has no effect chain");
      project.editing.modify(() => insertEffectAt(project, field, factory));
    }}>
    <option value="" disabled>Add effect</option>
    {ADD_EFFECT_MENU.map(key => <option key={key} value={key}>{key}</option>)}
  </select>
);

interface RowProps extends Omit<ContainerDeviceProps, "adapter"> {
  label: string;
  host: ChainHost;
  /** A layer or band; absent on a bundler's chain row */
  cell?: AudioEffectCompositeCellBoxAdapter;
  /** A row the container does not own can be removed */
  removable: boolean;
}

const Row: React.FC<RowProps> = ({ project, label, host, cell, removable, selected, onSelect, meters }) => {
  const devices = useAdapters(host.audioEffects.unwrapOrNull());
  const soloOnly = (on: boolean) => {
    if (cell === undefined) return;
    project.editing.modify(() => {
      cell.namedParameter.solo.setUnitValue(on ? 1 : 0);
      if (on) cell.siblings().filter(other => other !== cell).forEach(other => other.namedParameter.solo.setUnitValue(0));
    });
  };
  const removeRow = () => {
    if (cell === undefined) return;
    const selectedHere = devices.some(device => isSelected(selected, device.box));
    if (selectedHere) onSelect(null);
    project.editing.modify(() => project.api.deleteAudioCompositeLayer(cell.box));
  };
  return (
    <Flex align="center" gap="3" wrap="wrap" data-container-row="" data-row-label={label}
          style={{ padding: "8px 0", borderTop: "1px solid var(--mc-line)" }}>
      <Text size="1" style={{ ...chipStyle, width: 72, color: "var(--mc-label)", textTransform: "uppercase", letterSpacing: "0.14em" }}>
        {label}
      </Text>
      {cell !== undefined && <PeakMeter meters={meters} address={cell.address} />}
      <Flex align="center" gap="2" wrap="wrap" flexGrow="1" style={{ minWidth: 160 }}>
        {devices.map(device => (
          <Chip key={device.address.toString()} project={project} device={device} selected={selected} onSelect={onSelect} />
        ))}
        {host.audioEffectsField.nonEmpty() && <AddEffect project={project} host={host} label={label} />}
      </Flex>
      {cell !== undefined && (
        <Flex align="center" gap="2" style={{ minWidth: 260 }}>
          <ParamSlider project={project} parameter={cell.namedParameter.gain} label={`${label} gain`} />
          <ParamSlider project={project} parameter={cell.namedParameter.pan} label={`${label} pan`} />
          <ToggleButton project={project} parameter={cell.namedParameter.mute} name={`Mute ${label}`} glyph="M" />
          <ToggleButton project={project} parameter={cell.namedParameter.solo} name={`Solo ${label}`} glyph="S" set={soloOnly} />
        </Flex>
      )}
      {removable && cell !== undefined && (
        <Button size="1" variant="ghost" color="gray" aria-label={`Remove layer ${label}`} onClick={removeRow}>×</Button>
      )}
    </Flex>
  );
};

export const ContainerDevice: React.FC<ContainerDeviceProps> = ({ project, adapter, selected, onSelect, meters }) => {
  const isBundler = adapter instanceof AudioFxBundlerDeviceBoxAdapter;
  const cells = useAdapters(isBundler ? null : adapter.entries);
  const shared = { project, selected, onSelect, meters };
  return (
    <Box data-container-device="" style={{ background: "var(--mc-panel)", border: "1px solid var(--mc-line)", padding: "4px 12px 12px" }}>
      {isBundler ? (
        <Row {...shared} label="Chain" host={adapter} removable={false} />
      ) : cells.map((cell, index) => (
        <Row key={cell.address.toString()} {...shared} label={adapter.entryLabelAt(index)} host={cell} cell={cell}
             removable={!adapter.entriesFixed} />
      ))}
      <Flex align="end" gap="3" style={{ borderTop: "1px solid var(--mc-line)", paddingTop: 8 }}>
        <ParamSlider project={project} parameter={adapter.namedParameter.dry} label="Dry" />
        <ParamSlider project={project} parameter={adapter.namedParameter.wet} label="Wet" />
        {!isBundler && !adapter.entriesFixed && (
          <Button size="1" variant="soft" onClick={() => project.editing.modify(() => project.api.createAudioCompositeLayer(adapter.box as AudioEffectCompositeBox))}>
            + layer
          </Button>
        )}
      </Flex>
    </Box>
  );
};
