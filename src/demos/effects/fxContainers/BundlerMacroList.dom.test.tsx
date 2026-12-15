// @vitest-environment jsdom
import "@/lib/testing/domSetup";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Theme } from "@radix-ui/themes";
import type { AudioFxBundlerBox } from "@opendaw/studio-boxes";
import { AudioFxBundlerDeviceBoxAdapter, Devices } from "@opendaw/studio-adapters";
import { fixtureWith } from "@/lib/testing/fxContainerFixture";
import { macroRows, mappingRangeInUnits } from "@/lib/fxBundlerMacros";
import { BundlerMacroList } from "./BundlerMacroList";

function show() {
  const fx = fixtureWith("bundler");
  const bundler = fx.container as AudioFxBundlerBox;
  const view = render(<Theme><BundlerMacroList project={fx.project} bundler={bundler} /></Theme>);
  return { fx, bundler, ...view };
}

const rowFor = (container: HTMLElement, target: string) =>
  container.querySelector<HTMLElement>(`[data-mapping-row="${target}"]`)!;
const mappingOf = (fx: ReturnType<typeof show>["fx"], bundler: AudioFxBundlerBox, target: string) =>
  macroRows(fx.project, bundler)[0].mappings.find(entry => `${entry.deviceLabel} ${entry.parameter.name}` === target)!;

describe("BundlerMacroList", () => {
  it("lists the recipe's macro with a row per mapping, the Crusher's range marked reversed", () => {
    const { container } = show();

    expect(container.querySelectorAll("[data-macro]")).toHaveLength(1);
    expect(screen.getByText("Space")).toBeDefined();
    const targets = [...container.querySelectorAll<HTMLElement>("[data-mapping-row]")].map(row => row.dataset.mappingRow);
    expect(targets).toEqual(["Delay Feedback", "Reverb Wet", "Crusher Mix"]);
    expect(rowFor(container, "Crusher Mix").dataset.reversed).toBe("");
    expect(rowFor(container, "Reverb Wet").dataset.reversed).toBeUndefined();
    const min = within(rowFor(container, "Reverb Wet")).getByLabelText("Reverb Wet Min") as HTMLInputElement;
    expect(Number(min.value)).toBeCloseTo(-30, 1);
  });

  it("stores the typed Min of Reverb Wet on Enter, readable back in the parameter's unit", async () => {
    const user = userEvent.setup();
    const { fx, bundler, container } = show();
    const entry = mappingOf(fx, bundler, "Reverb Wet");
    const input = within(rowFor(container, "Reverb Wet")).getByLabelText("Reverb Wet Min") as HTMLInputElement;

    await user.clear(input);
    await user.type(input, "-45{Enter}");
    expect(mappingRangeInUnits(entry.parameter, entry.mapping).min).toBeCloseTo(-45, 1);
    expect(Number(input.value)).toBeCloseTo(-45, 1);

    await user.clear(input);
    await user.type(input, "-30");
    await user.tab();
    expect(mappingRangeInUnits(entry.parameter, entry.mapping).min).toBeCloseTo(-30, 1);
    expect(mappingRangeInUnits(entry.parameter, entry.mapping).max).toBeCloseTo(-6, 1);
  });

  it("shows a percent parameter's ends as printed (30 %, not 0.3) and reads a typed percent back", async () => {
    const user = userEvent.setup();
    const { fx, bundler, container } = show();
    const entry = mappingOf(fx, bundler, "Delay Feedback");
    const row = rowFor(container, "Delay Feedback");
    const min = within(row).getByLabelText("Delay Feedback Min") as HTMLInputElement;
    const max = within(row).getByLabelText("Delay Feedback Max") as HTMLInputElement;

    expect(Number(min.value)).toBeCloseTo(30, 0);
    expect(Number(max.value)).toBeCloseTo(80, 0);
    expect(within(row).getByText("%")).toBeDefined();

    await user.clear(min);
    await user.type(min, "50{Enter}");
    expect(mappingRangeInUnits(entry.parameter, entry.mapping).min).toBeCloseTo(0.5, 3);
    expect(Number(min.value)).toBeCloseTo(50, 0);
  });

  it("marks a range reversed when a typed Min goes above the Max,", async () => {
    const user = userEvent.setup();
    const { container } = show();
    const row = rowFor(container, "Reverb Wet");
    expect(row.dataset.reversed).toBeUndefined();

    const min = within(row).getByLabelText("Reverb Wet Min");
    await user.clear(min);
    await user.type(min, "-2{Enter}");

    expect(rowFor(container, "Reverb Wet").dataset.reversed).toBe("");
  });

  it("steps a Max with the arrow keys, by one percent of the parameter's range", async () => {
    const user = userEvent.setup();
    const { fx, bundler, container } = show();
    const entry = mappingOf(fx, bundler, "Reverb Wet");
    const before = mappingRangeInUnits(entry.parameter, entry.mapping).max;
    const max = within(rowFor(container, "Reverb Wet")).getByLabelText("Reverb Wet Max");

    max.focus();
    await user.keyboard("{ArrowUp}");

    expect(mappingRangeInUnits(entry.parameter, entry.mapping).max).toBeGreaterThan(before);
  });

  it("removes a mapping with its x: the row and the box", async () => {
    const user = userEvent.setup();
    const { fx, bundler, container } = show();
    const mapping = mappingOf(fx, bundler, "Delay Feedback").mapping;

    await user.click(screen.getByRole("button", { name: "Remove mapping Delay Feedback" }));

    expect(rowFor(container, "Delay Feedback")).toBeNull();
    expect(mapping.isAttached()).toBe(false);
    expect(macroRows(fx.project, bundler)[0].mappings).toHaveLength(2);
  });

  it("drops a row when the mapped device is deleted", () => {
    const { fx, bundler, container } = show();
    const adapter = fx.boxAdapters.adapterFor(bundler as never, AudioFxBundlerDeviceBoxAdapter as never) as
      AudioFxBundlerDeviceBoxAdapter;
    const reverb = adapter.audioEffects.unwrap().adapters().find(device => device.labelField.getValue() === "Reverb")!;
    expect(rowFor(container, "Reverb Wet")).not.toBeNull();

    act(() => { fx.editing.modify(() => Devices.deleteEffectDevices([reverb])); });

    expect(rowFor(container, "Reverb Wet")).toBeNull();
    expect(container.querySelectorAll("[data-mapping-row]")).toHaveLength(2);
  });

  it("adds a macro with Add Macro, and undo removes it", async () => {
    const user = userEvent.setup();
    const { fx, bundler, container } = show();
    expect(container.querySelectorAll("[data-macro]")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Add Macro" }));
    expect(container.querySelectorAll("[data-macro]")).toHaveLength(2);
    expect(macroRows(fx.project, bundler)).toHaveLength(2);

    act(() => { fx.editing.undo(); });
    expect(container.querySelectorAll("[data-macro]")).toHaveLength(1);
    expect(macroRows(fx.project, bundler)).toHaveLength(1);
  });

  it("adds a parameter to a macro from Add Parameter and no longer offers it", async () => {
    const user = userEvent.setup();
    const { fx, bundler, container } = show();
    await user.click(screen.getByRole("button", { name: "Add Macro" }));
    const second = container.querySelectorAll<HTMLElement>("[data-macro]")[1];
    const menu = within(second).getByLabelText(/^Add Parameter/) as HTMLSelectElement;
    const offered = [...menu.options].map(option => option.textContent);
    expect(offered).toContain("Reverb · Wet");

    await user.selectOptions(menu, "Reverb · Wet");

    expect(within(second).getByLabelText("Reverb Wet Min")).toBeDefined();
    expect(macroRows(fx.project, bundler)[1].mappings).toHaveLength(1);
    expect([...(within(second).getByLabelText(/^Add Parameter/) as HTMLSelectElement).options].map(o => o.textContent))
      .not.toContain("Reverb · Wet");
  });

  it("renames a macro by double-click, Enter commits", async () => {
    const user = userEvent.setup();
    const { fx, bundler } = show();

    await user.dblClick(screen.getByText("Space"));
    const field = screen.getByLabelText("Macro name");
    await user.clear(field);
    await user.type(field, "Ambience{Enter}");

    expect(macroRows(fx.project, bundler)[0].macro.label.getValue()).toBe("Ambience");
    expect(screen.getByText("Ambience")).toBeDefined();
  });

  it("keeps the old name when the rename is cancelled with Escape", async () => {
    const user = userEvent.setup();
    const { fx, bundler } = show();

    await user.dblClick(screen.getByText("Space"));
    await user.type(screen.getByLabelText("Macro name"), "X{Escape}");

    expect(macroRows(fx.project, bundler)[0].macro.label.getValue()).toBe("Space");
    expect(screen.getByText("Space")).toBeDefined();
  });

  it("removes a macro with its x, and its mappings go with it", async () => {
    const user = userEvent.setup();
    const { fx, bundler, container } = show();
    const mappings = macroRows(fx.project, bundler)[0].mappings.map(entry => entry.mapping);
    expect(mappings).toHaveLength(3);
    expect(mappings.every(mapping => mapping.isAttached())).toBe(true);

    await user.click(screen.getByRole("button", { name: "Remove macro Space" }));

    expect(container.querySelectorAll("[data-macro]")).toHaveLength(0);
    expect(mappings.map(mapping => mapping.isAttached())).toEqual([false, false, false]);
  });

  it("moves the macro value from the knob's keys", async () => {
    const user = userEvent.setup();
    const { fx, bundler } = show();
    const macro = macroRows(fx.project, bundler)[0].macro;
    const before = macro.value.getValue();
    const knob = screen.getByRole("slider", { name: "Space value" });

    knob.focus();
    await user.keyboard("{End}");
    expect(macro.value.getValue()).toBe(1);
    await user.keyboard("{PageDown}");

    expect(before).not.toBe(1);
    expect(macro.value.getValue()).toBeCloseTo(0.9, 5);
    expect(knob.getAttribute("aria-valuenow")).toBe("90");
  });

  it.each(["pointerUp", "pointerCancel", "lostPointerCapture"] as const)(
    "makes a knob drag one undo step, ended by %s", end => {
      const { fx, bundler } = show();
      const macro = macroRows(fx.project, bundler)[0].macro;
      const before = macro.value.getValue();
      const knob = screen.getByRole("slider", { name: "Space value" });

      act(() => {
        fireEvent.pointerDown(knob, { pointerId: 1, clientY: 200 });
        fireEvent.pointerMove(knob, { pointerId: 1, clientY: 190 });
        fireEvent.pointerMove(knob, { pointerId: 1, clientY: 180 });
        fireEvent.pointerMove(knob, { pointerId: 1, clientY: 170 });
        fireEvent[end](knob, { pointerId: 1 });
      });
      const dragged = macro.value.getValue();
      expect(dragged).toBeCloseTo(before + 30 / 160, 5);

      act(() => { fx.editing.undo(); });
      expect(macro.value.getValue()).toBe(before);

      // the drag is over: a move after the end writes nothing
      act(() => { fireEvent.pointerMove(knob, { pointerId: 1, clientY: 100 }); });
      expect(macro.value.getValue()).toBe(before);
    });

  describe("blur after the edit is over", () => {
    it("does not write cancelled text when a blur follows Escape (name and Min)", async () => {
      const user = userEvent.setup();
      const { fx, bundler, container } = show();
      await user.dblClick(screen.getByText("Space"));
      const name = screen.getByLabelText("Macro name");
      await user.type(name, "X");
      act(() => { fireEvent.keyDown(name, { key: "Escape" }); fireEvent.blur(name); });
      expect(macroRows(fx.project, bundler)[0].macro.label.getValue()).toBe("Space");

      const entry = mappingOf(fx, bundler, "Reverb Wet");
      const input = within(rowFor(container, "Reverb Wet")).getByLabelText("Reverb Wet Min");
      await user.clear(input);
      await user.type(input, "-45");
      act(() => { fireEvent.keyDown(input, { key: "Escape" }); fireEvent.blur(input); });
      expect(mappingRangeInUnits(entry.parameter, entry.mapping).min).toBeCloseTo(-30, 1);
    });

    it("commits once when a blur follows Enter: one undo step per edit", async () => {
      const user = userEvent.setup();
      const { fx, bundler, container } = show();
      const entry = mappingOf(fx, bundler, "Reverb Wet");
      const input = within(rowFor(container, "Reverb Wet")).getByLabelText("Reverb Wet Min");
      await user.clear(input);
      await user.type(input, "-45");
      const modify = vi.spyOn(fx.editing, "modify");
      act(() => { fireEvent.keyDown(input, { key: "Enter" }); fireEvent.blur(input); });
      expect(modify).toHaveBeenCalledTimes(1);
      modify.mockRestore();
      expect(mappingRangeInUnits(entry.parameter, entry.mapping).min).toBeCloseTo(-45, 1);

      act(() => { fx.editing.undo(); });
      expect(mappingRangeInUnits(entry.parameter, entry.mapping).min).toBeCloseTo(-30, 1);

      await user.dblClick(screen.getByText("Space"));
      const name = screen.getByLabelText("Macro name");
      await user.clear(name);
      await user.type(name, "Air");
      const renames = vi.spyOn(fx.editing, "modify");
      act(() => { fireEvent.keyDown(name, { key: "Enter" }); fireEvent.blur(name); });
      expect(renames).toHaveBeenCalledTimes(1);
      renames.mockRestore();
      act(() => { fx.editing.undo(); });
      expect(macroRows(fx.project, bundler)[0].macro.label.getValue()).toBe("Space");
    });
  });
});
