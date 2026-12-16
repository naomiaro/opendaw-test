// @vitest-environment jsdom
import "@/lib/testing/domSetup";
import { describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import type { AudioFxBundlerBox } from "@opendaw/studio-boxes";
import type { Address } from "@opendaw/lib-box";
import { FrequencySplitBoxAdapter } from "@opendaw/studio-adapters";
import { fixtureWith } from "@/lib/testing/fxContainerFixture";
import { driveFrames, installFakeContext2d, layOut } from "@/lib/testing/domSetup";
import { SplitSpectrum } from "./SplitSpectrum";

const { CROSSOVER_GAP } = FrequencySplitBoxAdapter;

type Listener = (values: Float32Array) => void;

function show() {
  const frames = driveFrames();
  const context = installFakeContext2d();
  const fx = fixtureWith("frequency-split");
  const adapter = fx.boxAdapters.adapterFor(fx.container as AudioFxBundlerBox, FrequencySplitBoxAdapter);
  const listeners: Listener[] = [];
  const subscribed: Address[] = [];
  const spectrum = {
    subscribeFloats: (address: Address, listener: Listener) => {
      subscribed.push(address);
      listeners.push(listener);
      return { terminate: () => { listeners.splice(listeners.indexOf(listener), 1); } };
    },
  };
  const view = render(
    <Theme><SplitSpectrum project={fx.project} adapter={adapter} spectrum={spectrum} sampleRate={48000} /></Theme>,
  );
  const plot = view.container.querySelector<HTMLElement>("[data-spectrum-plot]")!;
  layOut(plot, { left: 100, top: 0, width: 1000, height: 200 });
  const canvas = view.container.querySelector<HTMLCanvasElement>("canvas")!;
  layOut(canvas, { left: 100, top: 0, width: 1000, height: 200 });
  return { fx, adapter, listeners, subscribed, frames, context, plot, canvas, ...view };
}

const lines = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[data-crossover]")];

describe("SplitSpectrum", () => {
  it("draws a slider per crossover at its unit position, valued in Hz", () => {
    const { container, adapter } = show();
    const found = lines(container);
    expect(found).toHaveLength(2);
    found.forEach((line, index) => {
      const unit = adapter.crossover[index].getUnitValue();
      expect(line.getAttribute("role")).toBe("slider");
      expect(line.style.left).toBe(`${unit * 100}%`);
      expect(Number(line.getAttribute("aria-valuenow"))).toBeCloseTo(20 * Math.pow(1000, unit), 0);
    });
  });

  it("stops crossover 0 dragged past crossover 1 at crossover 1 minus the gap", () => {
    const { container, adapter } = show();
    const [first] = lines(container);
    const second = adapter.crossover[1].getUnitValue();
    expect(adapter.crossover[0].getUnitValue()).toBeLessThan(second - 0.2);
    fireEvent.pointerDown(first, { pointerId: 1, clientX: 100 + 300 });
    fireEvent.pointerMove(first, { pointerId: 1, clientX: 100 + 1000 });
    fireEvent.pointerUp(first, { pointerId: 1, clientX: 100 + 1000 });
    expect(adapter.crossover[0].getUnitValue()).toBeCloseTo(second - CROSSOVER_GAP, 5);
    expect(lines(container)[0].style.left).toBe(`${adapter.crossover[0].getUnitValue() * 100}%`);
  });

  it.each(["pointerCancel", "lostPointerCapture"] as const)("a drag ended by %s is one undo step, closed", (ending) => {
    const { container, adapter, fx } = show();
    const [first] = lines(container);
    const original = adapter.crossover[0].getUnitValue();
    fireEvent.pointerDown(first, { pointerId: 1, clientX: 100 + 300 });
    fireEvent.pointerMove(first, { pointerId: 1, clientX: 100 + 350 });
    fireEvent.pointerMove(first, { pointerId: 1, clientX: 100 + 400 });
    fireEvent[ending](first, { pointerId: 1 });
    const dragged = adapter.crossover[0].getUnitValue();
    expect(dragged).not.toBeCloseTo(original, 3);
    fireEvent.keyDown(first, { key: "ArrowRight" });
    const nudged = adapter.crossover[0].getUnitValue();
    expect(nudged).not.toBeCloseTo(dragged, 3);
    act(() => { fx.editing.undo(); });
    expect(adapter.crossover[0].getUnitValue(), "the nudge is a step of its own").toBeCloseTo(dragged, 5);
    act(() => { fx.editing.undo(); });
    expect(adapter.crossover[0].getUnitValue(), "the whole drag is one step").toBeCloseTo(original, 5);
  });

  it("moves a crossover 0.01 per arrow key, through the clamp", () => {
    const { container, adapter } = show();
    const [first] = lines(container);
    const before = adapter.crossover[0].getUnitValue();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(adapter.crossover[0].getUnitValue()).toBeCloseTo(before + 0.01, 5);
    fireEvent.keyDown(first, { key: "ArrowLeft" });
    fireEvent.keyDown(first, { key: "ArrowLeft" });
    expect(adapter.crossover[0].getUnitValue()).toBeCloseTo(before - 0.01, 5);
    for (let i = 0; i < 100; i++) fireEvent.keyDown(first, { key: "ArrowLeft" });
    expect(adapter.crossover[0].getUnitValue()).toBeCloseTo(CROSSOVER_GAP, 5);
  });

  it("adds a line when 4 bands is chosen and undo returns to 3", () => {
    const { container, fx, adapter } = show();
    expect(lines(container)).toHaveLength(2);
    fireEvent.click(screen.getByRole("radio", { name: "4" }));
    expect(lines(container)).toHaveLength(3);
    expect(adapter.crossoverCount).toBe(3);
    act(() => { fx.editing.undo(); });
    expect(lines(container)).toHaveLength(2);
    expect(screen.getByRole("radio", { name: "3" }).getAttribute("aria-checked")).toBe("true");
  });

  it("paints the spectrum on a stream message and releases the stream on unmount", () => {
    const { listeners, subscribed, adapter, frames, context, unmount } = show();
    expect(subscribed[0].toString()).toBe(adapter.spectrum.toString());
    frames.tick();
    const before = context.calls.length;
    const bins = new Float32Array(512).fill(0.1);
    act(() => { listeners[0](bins); });
    frames.tick();
    expect(context.calls.length).toBeGreaterThan(before);
    expect(context.calls.some(call => call.startsWith("lineTo"))).toBe(true);
    unmount();
    expect(listeners).toHaveLength(0);
  });

  it("keeps one stream subscription across edits", () => {
    const { container, subscribed, listeners } = show();
    expect(subscribed).toHaveLength(1);
    fireEvent.keyDown(lines(container)[0], { key: "ArrowRight" });
    fireEvent.keyDown(lines(container)[0], { key: "ArrowRight" });
    expect(subscribed).toHaveLength(1);
    expect(listeners).toHaveLength(1);
  });
});
