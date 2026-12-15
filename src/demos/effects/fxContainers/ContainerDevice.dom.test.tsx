// @vitest-environment jsdom
import "@/lib/testing/domSetup";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Theme } from "@radix-ui/themes";
import { Option, UUID, type Subscription } from "@opendaw/lib-std";
import type { Address } from "@opendaw/lib-box";
import { CaptureAudioBox, type AudioUnitBox } from "@opendaw/studio-boxes";
import {
  AudioCompositeAdapter, AudioEffectCompositeBoxAdapter, AudioFxBundlerDeviceBoxAdapter, FrequencySplitBoxAdapter,
  MidSideCompositeBoxAdapter,
} from "@opendaw/studio-adapters";
import type { EffectBox } from "@opendaw/studio-core";
import { audioEffectHostFixture as bareHostFixture, transact } from "@/lib/testing/boxGraphFixtures";
import { buildRecipe, type SectionId } from "@/lib/fxContainerRecipes";
import { ContainerDevice, type MeterSource } from "./ContainerDevice";

/** The shared fixture's unit has no capture, which the unit's adapter refuses; the page's Tape unit has one */
function fixtureWith(id: SectionId) {
  const fx = bareHostFixture();
  transact(fx.boxGraph, () => fx.unit.capture.refer(CaptureAudioBox.create(fx.boxGraph, UUID.generate())));
  const { container } = transact(fx.boxGraph, () => buildRecipe(fx.project, id, fx.unit as AudioUnitBox));
  return { ...fx, container };
}

const NO_METERS: MeterSource = { subscribeFloats: () => ({ terminate() {} }) as Subscription };

function show(fx: ReturnType<typeof fixtureWith>, adapter: React.ComponentProps<typeof ContainerDevice>["adapter"],
              overrides: Partial<React.ComponentProps<typeof ContainerDevice>> = {}) {
  const onSelect = vi.fn();
  const view = render(
    <Theme>
      <ContainerDevice project={fx.project} adapter={adapter} selected={Option.None} onSelect={onSelect}
                       meters={NO_METERS} {...overrides} />
    </Theme>);
  return { ...view, onSelect };
}

const compositeAdapter = (fx: ReturnType<typeof fixtureWith>) =>
  fx.boxAdapters.adapterFor(fx.container as never, AudioEffectCompositeBoxAdapter as never) as AudioEffectCompositeBoxAdapter;

const rows = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[data-container-row]")];

describe("ContainerDevice", () => {
  it("draws a row per layer, labelled by the adapter, with the chips of each", () => {
    const fx = fixtureWith("composite");
    const adapter = compositeAdapter(fx);
    const { container } = show(fx, adapter);

    const drawn = rows(container);
    expect(drawn).toHaveLength(2);
    expect(drawn[0].dataset.rowLabel).toBe(adapter.entryLabelAt(0));
    expect(drawn[1].dataset.rowLabel).toBe(adapter.entryLabelAt(1));
    expect(within(drawn[0]).queryAllByRole("button", { name: /^Select / })).toHaveLength(0);
    expect(within(drawn[1]).getAllByRole("button", { name: /^Select / }).map(chip => chip.textContent)).toEqual(["Compressor"]);
  });

  it("adds a Delay from a row's menu as a chip, in the box graph and in the row", async () => {
    const user = userEvent.setup();
    const fx = fixtureWith("composite");
    const adapter = compositeAdapter(fx);
    const { container } = show(fx, adapter);
    const first = rows(container)[0];
    const cell = adapter.entries.adapters()[0];
    expect(cell.audioEffects.unwrap().size()).toBe(0);

    await user.selectOptions(within(first).getByRole("combobox", { name: /^Add effect/ }), "Delay");

    expect(cell.audioEffects.unwrap().adapters().map(device => device.box.name)).toEqual(["DelayDeviceBox"]);
    expect(within(first).getAllByRole("button", { name: /^Select / }).map(chip => chip.textContent)).toEqual(["Delay"]);
  });

  it("selects a chip's device when the chip is clicked", async () => {
    const user = userEvent.setup();
    const fx = fixtureWith("composite");
    const adapter = compositeAdapter(fx);
    const { container, onSelect } = show(fx, adapter);

    await user.click(within(rows(container)[1]).getByRole("button", { name: "Select Compressor" }));

    const compressor = adapter.entries.adapters()[1].audioEffects.unwrap().adapters()[0].box;
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0]).toBe(compressor);
  });

  it("removes the selected chip and tells the parent nothing is selected", async () => {
    const user = userEvent.setup();
    const fx = fixtureWith("composite");
    const adapter = compositeAdapter(fx);
    const compressor = adapter.entries.adapters()[1].audioEffects.unwrap().adapters()[0].box as EffectBox;
    const { container, onSelect } = show(fx, adapter, { selected: Option.wrap(compressor) });
    const second = rows(container)[1];
    expect(within(second).getByRole("button", { name: "Select Compressor" }).getAttribute("aria-pressed")).toBe("true");

    await user.click(within(second).getByRole("button", { name: "Remove Compressor" }));

    expect(onSelect).toHaveBeenCalledWith(null);
    expect(within(second).queryByRole("button", { name: "Select Compressor" })).toBeNull();
    expect(adapter.entries.adapters()[1].audioEffects.unwrap().size()).toBe(0);
  });

  it("leaves the selection alone when a chip other than the selected one goes", async () => {
    const user = userEvent.setup();
    const fx = fixtureWith("composite");
    const adapter = compositeAdapter(fx);
    const { container, onSelect } = show(fx, adapter);

    await user.click(within(rows(container)[1]).getByRole("button", { name: "Remove Compressor" }));

    expect(onSelect).not.toHaveBeenCalled();
  });

  it("adds a layer with + layer, and undo removes the row again", async () => {
    const user = userEvent.setup();
    const fx = fixtureWith("composite");
    const adapter = compositeAdapter(fx);
    const { container } = show(fx, adapter);
    expect(rows(container)).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "+ layer" }));
    expect(rows(container)).toHaveLength(3);
    expect(adapter.entries.size()).toBe(3);

    act(() => { fx.editing.undo(); });
    expect(adapter.entries.size()).toBe(2);
    expect(rows(container)).toHaveLength(2);
  });

  it("removes a layer with the row's x, and tells the parent when the selected chip went with it", async () => {
    const user = userEvent.setup();
    const fx = fixtureWith("composite");
    const adapter = compositeAdapter(fx);
    const compressor = adapter.entries.adapters()[1].audioEffects.unwrap().adapters()[0].box as EffectBox;
    const { container, onSelect } = show(fx, adapter, { selected: Option.wrap(compressor) });

    await user.click(within(rows(container)[1]).getByRole("button", { name: /^Remove layer/ }));

    expect(adapter.entries.size()).toBe(1);
    expect(rows(container)).toHaveLength(1);
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it("offers neither + layer nor a row x on a split that owns its rows", () => {
    for (const id of ["mid-side", "frequency-split"] as const) {
      const fx = fixtureWith(id);
      const adapterClass = id === "mid-side" ? MidSideCompositeBoxAdapter : FrequencySplitBoxAdapter;
      const adapter = fx.boxAdapters.adapterFor(fx.container as never, adapterClass as never) as AudioCompositeAdapter;
      const { container, unmount } = show(fx, adapter);

      expect(adapter.entriesFixed).toBe(true);
      expect(rows(container).length).toBe(adapter.entries.size());
      expect(screen.queryByRole("button", { name: "+ layer" })).toBeNull();
      expect(screen.queryAllByRole("button", { name: /^Remove layer/ })).toHaveLength(0);
      unmount();
    }
  });

  it("draws one row for a bundler's chain, with Dry/Wet and no layer controls", () => {
    const fx = fixtureWith("bundler");
    const adapter = fx.boxAdapters.adapterFor(fx.container as never, AudioFxBundlerDeviceBoxAdapter as never) as
      AudioFxBundlerDeviceBoxAdapter;
    const { container } = show(fx, adapter);

    expect(rows(container)).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Select / }).map(chip => chip.textContent))
      .toEqual(["Crusher", "Delay", "Reverb"]);
    expect(screen.queryByRole("button", { name: "+ layer" })).toBeNull();
    expect(screen.getByRole("slider", { name: "Dry" })).toBeDefined();
    expect(screen.getByRole("slider", { name: "Wet" })).toBeDefined();
  });

  it("writes mute to the cell and shows it pressed", async () => {
    const user = userEvent.setup();
    const fx = fixtureWith("composite");
    const adapter = compositeAdapter(fx);
    const { container } = show(fx, adapter);
    const cell = adapter.entries.adapters()[0];
    const mute = within(rows(container)[0]).getByRole("button", { name: /^Mute/ });
    expect(cell.namedParameter.mute.getValue()).toBe(false);
    expect(mute.getAttribute("aria-pressed")).toBe("false");

    await user.click(mute);

    expect(cell.namedParameter.mute.getValue()).toBe(true);
    expect(mute.getAttribute("aria-pressed")).toBe("true");
  });

  it("releases the other layers' solo when one is soloed", async () => {
    const user = userEvent.setup();
    const fx = fixtureWith("composite");
    const adapter = compositeAdapter(fx);
    const { container } = show(fx, adapter);
    const [one, two] = adapter.entries.adapters();

    await user.click(within(rows(container)[0]).getByRole("button", { name: /^Solo/ }));
    expect([one.namedParameter.solo.getValue(), two.namedParameter.solo.getValue()]).toEqual([true, false]);
    await user.click(within(rows(container)[1]).getByRole("button", { name: /^Solo/ }));

    expect([one.namedParameter.solo.getValue(), two.namedParameter.solo.getValue()]).toEqual([false, true]);
  });

  it("moves a layer's gain and the container's Wet from their sliders", async () => {
    const user = userEvent.setup();
    const fx = fixtureWith("composite");
    const adapter = compositeAdapter(fx);
    const { container } = show(fx, adapter);
    const cell = adapter.entries.adapters()[0];
    const gainBefore = cell.namedParameter.gain.getUnitValue();
    const wetBefore = adapter.namedParameter.wet.getUnitValue();

    const gain = within(rows(container)[0]).getByRole("slider", { name: /gain$/ });
    gain.focus();
    await user.keyboard("{Home}");
    const wet = screen.getByRole("slider", { name: "Wet" });
    wet.focus();
    await user.keyboard("{Home}");

    expect(cell.namedParameter.gain.getUnitValue()).toBe(0);
    expect(gainBefore).toBeGreaterThan(0);
    expect(adapter.namedParameter.wet.getUnitValue()).toBe(0);
    expect(wetBefore).toBeGreaterThan(0);
  });

  describe("meters", () => {
    function stub() {
      const subscriptions: { address: Address; observer: (values: Float32Array) => void; terminated: boolean }[] = [];
      const meters: MeterSource = {
        subscribeFloats: (address, observer) => {
          const entry = { address, observer, terminated: false };
          subscriptions.push(entry);
          return { terminate: () => { entry.terminated = true; } };
        },
      };
      return { meters, subscriptions };
    }

    it("subscribes each layer's address and writes the bars from the callback, without rendering again", () => {
      const fx = fixtureWith("composite");
      const adapter = compositeAdapter(fx);
      const { meters, subscriptions } = stub();
      const { container } = show(fx, adapter, { meters });
      const cells = adapter.entries.adapters();
      expect(subscriptions.map(entry => entry.address.toString())).toEqual(cells.map(cell => cell.address.toString()));
      const bars = [...rows(container)[0].querySelectorAll<HTMLElement>("[data-meter-bar]")];
      expect(bars).toHaveLength(2);
      const before = bars.map(bar => bar.style.height);

      act(() => { subscriptions[0].observer(Float32Array.from([1, 0.001])); });

      const after = bars.map(bar => parseFloat(bar.style.height));
      expect(before).toEqual(["0%", "0%"]);
      expect(after[0]).toBeGreaterThan(80);
      expect(after[1]).toBeGreaterThan(0);
      expect(after[1]).toBeLessThan(after[0]);
      expect(bars[0].isConnected).toBe(true);
    });

    it("lets go of the stream when the row goes", async () => {
      const user = userEvent.setup();
      const fx = fixtureWith("composite");
      const adapter = compositeAdapter(fx);
      const { meters, subscriptions } = stub();
      const { container } = show(fx, adapter, { meters });
      const gone = adapter.entries.adapters()[1].address.toString();

      await user.click(within(rows(container)[1]).getByRole("button", { name: /^Remove layer/ }));

      expect(subscriptions.find(entry => entry.address.toString() === gone)!.terminated).toBe(true);
    });
  });
});
