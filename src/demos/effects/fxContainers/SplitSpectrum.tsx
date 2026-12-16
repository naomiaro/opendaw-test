/**
 * The Frequency Split's spectrum (manual sections 1 and 3): the input's spectrum on a log 20 Hz..20 kHz axis, a
 * draggable line per crossover and a 2/3/4 band control. The canvas paints only the spectrum; the crossover lines are
 * DOM sliders over it (drag, or arrow keys of 0.01 unit), every write through `clampCrossoverUnit`.
 *
 * The bins and the axis follow the studio's `SpectrumPlot` (studio/src/ui/devices/SpectrumPlot.ts): the stream's
 * Float32Array holds linear energies for bins of `sampleRate / (2 * length)` Hz, drawn as dB on a -60..-3 dB scale,
 * the highest bin under each pixel column winning. A crossover's unit value is already its log position on the axis
 * (FrequencySplitGraph.tsx puts the line at `unit * 100 %`), so the DOM line's `left` is the unit value.
 */
import React, { useEffect, useRef } from "react";
import { Box, Flex, Text } from "@radix-ui/themes";
import { asInstanceOf, clamp, type Terminable } from "@opendaw/lib-std";
import { LogScale } from "@opendaw/lib-dom";
import { gainToDb } from "@opendaw/lib-dsp";
import type { FrequencySplitBoxAdapter } from "@opendaw/studio-adapters";
import type { LiveStreamReceiver } from "@opendaw/lib-fusion";
import { FrequencySplitBox } from "@opendaw/studio-boxes";
import type { Project } from "@opendaw/studio-core";
import { CanvasPainter } from "@/lib/CanvasPainter";
import { CANVAS_COLORS } from "@/lib/design/consoleTheme";
import { clampCrossoverUnit } from "@/lib/fxContainers";
import { useEditVersion } from "@/hooks/useEditVersion";

export type SplitSpectrumProject = Pick<Project, "api" | "editing">;
export type SpectrumSource = Pick<LiveStreamReceiver, "subscribeFloats">;

export interface SplitSpectrumProps {
  project: SplitSpectrumProject;
  adapter: FrequencySplitBoxAdapter;
  spectrum: SpectrumSource;
  sampleRate: number;
}

const FREQUENCY_AXIS = new LogScale(20, 20_000);
const FLOOR_DB = -60;
const CEILING_DB = -3;
const KEY_STEP = 0.01;
const BAND_COUNTS = [2, 3, 4] as const;
const AXIS_LABELS = [20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 20_000] as const;

function paintSpectrum(context: CanvasRenderingContext2D, width: number, height: number, bins: Float32Array, sampleRate: number): void {
  const binWidth = sampleRate / (bins.length << 1);
  const levelY = (energy: number) => {
    const norm = clamp((gainToDb(energy) - FLOOR_DB) / (CEILING_DB - FLOOR_DB), 0, 1);
    return (1 - norm) * height;
  };
  context.beginPath();
  context.moveTo(0, height);
  let column = 0;
  let peak = 0;
  for (let bin = 1; bin < bins.length; bin++) {
    peak = Math.max(peak, bins[bin]);
    const x = Math.round(FREQUENCY_AXIS.unitToNorm(bin * binWidth) * width);
    if (x > width) break;
    if (x > column) {
      context.lineTo(x, levelY(peak));
      column = x;
      peak = 0;
    }
  }
  context.lineTo(width, height);
  context.closePath();
  context.fillStyle = CANVAS_COLORS.shade;
  context.fill();
  context.lineWidth = 1;
  context.strokeStyle = CANVAS_COLORS.cyan;
  context.stroke();
}

const hzLabel = (hz: number) => hz >= 1000 ? `${hz / 1000}k` : `${hz}`;
const formatHz = (hz: number) => hz >= 1000 ? `${(hz / 1000).toFixed(2)} kHz` : `${Math.round(hz)} Hz`;

const CrossoverLine: React.FC<{
  project: SplitSpectrumProject; adapter: FrequencySplitBoxAdapter; index: number; plot: React.RefObject<HTMLDivElement | null>;
}> = ({ project, adapter, index, plot }) => {
  const parameter = adapter.crossover[index];
  const unit = parameter.getUnitValue();
  const hz = FREQUENCY_AXIS.normToUnit(unit);
  const dragging = useRef(false);
  const write = (next: number, mark: boolean) => {
    const clamped = clampCrossoverUnit(adapter, index, next);
    if (clamped !== parameter.getUnitValue()) project.editing.modify(() => parameter.setUnitValue(clamped), mark);
  };
  const endDrag = () => {
    if (!dragging.current) return;
    dragging.current = false;
    project.editing.mark();
  };
  return (
    <div
      role="slider" tabIndex={0} data-crossover={index}
      aria-label={`Crossover ${index + 1}`} aria-orientation="horizontal"
      aria-valuemin={20} aria-valuemax={20_000} aria-valuenow={Math.round(hz)} aria-valuetext={formatHz(hz)}
      style={{
        position: "absolute", top: 0, bottom: 0, left: `${unit * 100}%`, width: 12, marginLeft: -6,
        cursor: "ew-resize", touchAction: "none", display: "flex", justifyContent: "center",
      }}
      onPointerDown={event => {
        event.stopPropagation();
        dragging.current = true;
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={event => {
        const rect = plot.current?.getBoundingClientRect();
        if (!dragging.current || rect === undefined || rect.width === 0) return;
        write((event.clientX - rect.left) / rect.width, false);
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onKeyDown={event => {
        const step = event.key === "ArrowRight" || event.key === "ArrowUp" ? KEY_STEP
          : event.key === "ArrowLeft" || event.key === "ArrowDown" ? -KEY_STEP : 0;
        if (step === 0) return;
        event.preventDefault();
        write(parameter.getUnitValue() + step, true);
      }}
    >
      <div style={{ width: 2, height: "100%", background: CANVAS_COLORS.amber }} />
    </div>
  );
};

export const SplitSpectrum: React.FC<SplitSpectrumProps> = ({ project, adapter, spectrum, sampleRate }) => {
  useEditVersion(project);
  const plot = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const bins = useRef<Float32Array | null>(null);
  const bandCount = adapter.crossoverCount + 1;

  useEffect(() => {
    const element = canvas.current;
    if (element === null) return;
    const painter = new CanvasPainter(element, (_painter, context) => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      context.clearRect(0, 0, width, height);
      if (bins.current !== null) paintSpectrum(context, width, height, bins.current, sampleRate);
    });
    const subscription: Terminable = spectrum.subscribeFloats(adapter.spectrum, values => {
      bins.current = values;
      painter.requestUpdate();
    });
    return () => {
      subscription.terminate();
      painter.terminate();
    };
  }, [spectrum, adapter, sampleRate]);

  return (
    <Box>
      <Flex align="center" gap="3" mb="2">
        <Text size="1" style={{ color: "var(--mc-label)" }}>Bands</Text>
        <Flex role="radiogroup" aria-label="Band count" gap="1">
          {BAND_COUNTS.map(count => (
            <button
              key={count} type="button" role="radio" aria-checked={count === bandCount} aria-label={String(count)}
              onClick={() => { if (count !== bandCount) project.editing.modify(() => project.api.setFrequencySplitBandCount(asInstanceOf(adapter.box, FrequencySplitBox), count)); }}
              style={{
                fontFamily: "var(--mc-mono)", fontSize: 12, padding: "2px 10px", borderRadius: 4, cursor: "pointer",
                color: count === bandCount ? "var(--mc-bg)" : "var(--mc-text)",
                background: count === bandCount ? "var(--mc-amber)" : "var(--mc-panel)",
                border: "1px solid var(--mc-line-bright)",
              }}
            >
              {count}
            </button>
          ))}
        </Flex>
      </Flex>
      <div
        ref={plot} data-spectrum-plot=""
        style={{ position: "relative", height: 200, background: CANVAS_COLORS.bg, border: "1px solid var(--mc-line)" }}
      >
        <canvas ref={canvas} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", boxSizing: "border-box" }} />
        {Array.from({ length: adapter.crossoverCount }, (_, index) => (
          <CrossoverLine key={index} project={project} adapter={adapter} index={index} plot={plot} />
        ))}
      </div>
      <div style={{ position: "relative", height: 16 }} aria-hidden="true">
        {AXIS_LABELS.map(hz => (
          <span
            key={hz}
            style={{
              position: "absolute", left: `${FREQUENCY_AXIS.unitToNorm(hz) * 100}%`, fontSize: 10,
              fontFamily: "var(--mc-mono)", color: CANVAS_COLORS.label,
              transform: hz === 20 ? "none" : hz === 20_000 ? "translateX(-100%)" : "translateX(-50%)",
            }}
          >
            {hzLabel(hz)}
          </span>
        ))}
      </div>
    </Box>
  );
};
