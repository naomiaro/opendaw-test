// @vitest-environment jsdom
import "@/lib/testing/domSetup";
import { describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Theme } from "@radix-ui/themes";
import type { AudioFxBundlerBox } from "@opendaw/studio-boxes";
import { AudioFxBundlerDeviceBoxAdapter } from "@opendaw/studio-adapters";
import type { EffectBox } from "@opendaw/studio-core";
// by path: the package index reaches for AudioWorkletNode, which the DOM tests do not have
import { EffectFactories } from "../../../../node_modules/@opendaw/studio-core/dist/EffectFactories.js";
import { fixtureWith } from "@/lib/testing/fxContainerFixture";
import { insertEffectAt } from "@/lib/fxContainers";
import { macroRows } from "@/lib/fxBundlerMacros";
import { EffectSidePanel } from "./EffectSidePanel";

function setup() {
  const fx = fixtureWith("bundler");
  const bundler = fx.container as AudioFxBundlerBox;
  const adapter = fx.boxAdapters.adapterFor(bundler as never, AudioFxBundlerDeviceBoxAdapter as never) as
    AudioFxBundlerDeviceBoxAdapter;
  const device = (label: string) =>
    adapter.audioEffects.unwrap().adapters().find(entry => entry.labelField.getValue() === label)!.box as EffectBox;
  return { fx, bundler, device };
}

const panel = (
  fx: ReturnType<typeof setup>["fx"], box: EffectBox | null, bundler: AudioFxBundlerBox | null, onGone?: () => void,
) => <Theme><EffectSidePanel project={fx.project} box={box} bundler={bundler} onGone={onGone} /></Theme>;

describe("EffectSidePanel", () => {
  it("shows the empty state with nothing selected", () => {
    const { fx, bundler } = setup();
    const { container } = render(panel(fx, null, bundler));

    expect(container.querySelector("[data-side-panel-empty]")).not.toBeNull();
    expect(container.querySelector("[data-side-panel]")).toBeNull();
  });

  it("shows every parameter of the selected device as a bound control", async () => {
    const user = userEvent.setup();
    const { fx, device } = setup();
    render(panel(fx, device("Reverb"), null));

    const wet = screen.getByRole("slider", { name: "Wet" });
    const before = wet.getAttribute("aria-valuenow");
    wet.focus();
    await user.keyboard("{Home}");

    expect(wet.getAttribute("aria-valuenow")).not.toBe(before);
    expect(wet.getAttribute("aria-valuenow")).toBe("0");
    expect(screen.queryByLabelText(/^Map .* to macro/)).toBeNull();
  });

  it("maps a parameter to an existing macro from its menu", async () => {
    const user = userEvent.setup();
    const { fx, bundler, device } = setup();
    render(panel(fx, device("Reverb"), bundler));
    // Reverb's Wet is mapped already: its menu offers Space as taken; Room-Size is free
    const wetMenu = screen.getByLabelText("Map Wet to macro") as HTMLSelectElement;
    expect([...wetMenu.options].find(option => option.textContent?.startsWith("Space"))!.disabled).toBe(true);
    const before = macroRows(fx.project, bundler)[0].mappings.map(entry => entry.parameter.name);
    expect(before).not.toContain("Room-Size");

    await user.selectOptions(screen.getByLabelText("Map Room-Size to macro"), "Space");

    const after = macroRows(fx.project, bundler)[0].mappings.map(entry => entry.parameter.name);
    expect(after).toEqual([...before, "Room-Size"]);
    expect((screen.getByLabelText("Map Room-Size to macro") as HTMLSelectElement).options[1].disabled).toBe(true);
  });

  it("maps a parameter to a new macro", async () => {
    const user = userEvent.setup();
    const { fx, bundler, device } = setup();
    render(panel(fx, device("Reverb"), bundler));
    expect(macroRows(fx.project, bundler)).toHaveLength(1);

    await user.selectOptions(screen.getByLabelText("Map Wet to macro"), "New macro");

    const rows = macroRows(fx.project, bundler);
    expect(rows).toHaveLength(2);
    expect(rows[1].mappings).toHaveLength(1);
    expect(rows[1].mappings[0].parameter.name).toBe("Wet");
  });

  it("labels a nested parameter with its group, so Revamp's high-pass switch is one control", async () => {
    const user = userEvent.setup();
    const fx = fixtureWith("mid-side");
    const revamp = [...fx.boxGraph.boxes()].find(box => box.name === "RevampDeviceBox") as unknown as EffectBox;
    render(panel(fx, revamp, null));

    const highPass = screen.getByRole("switch", { name: "High Pass · Enabled" });
    const lowPass = screen.getByRole("switch", { name: "Low Pass · Enabled" });
    expect(screen.queryAllByRole("switch", { name: "Enabled" })).toHaveLength(0);
    // the recipe turned the high pass on and left the low pass off: the label names the field it writes
    expect(highPass.getAttribute("aria-checked")).toBe("true");
    expect(lowPass.getAttribute("aria-checked")).toBe("false");
    await user.click(highPass);
    expect(highPass.getAttribute("aria-checked")).toBe("false");
    // a name that already names its group keeps it
    expect(screen.getByRole("slider", { name: "High-Pass Freq" })).not.toBeNull();
  });

  it("falls back to the empty state and reports it when an undo deletes the device it shows", () => {
    const { fx, bundler } = setup();
    const inserted = fx.editing.modify(() => insertEffectAt(fx.project, bundler.audioEffects, EffectFactories.AudioNamed.Delay))
      .unwrap() as EffectBox;
    const onGone = vi.fn();
    const { container } = render(panel(fx, inserted, bundler, onGone));
    expect(container.querySelector("[data-side-panel]")).not.toBeNull();
    expect(onGone).not.toHaveBeenCalled();

    act(() => { fx.editing.undo(); });

    expect(container.querySelector("[data-side-panel-empty]")).not.toBeNull();
    expect(container.querySelector("[data-side-panel]")).toBeNull();
    expect(onGone).toHaveBeenCalled();
  });
});
