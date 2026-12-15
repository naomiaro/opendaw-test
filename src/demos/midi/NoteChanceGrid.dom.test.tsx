// @vitest-environment jsdom
import "@/lib/testing/domSetup";
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { slotsFor, type MoveId } from "@/lib/noteChance/moves";
import type { PassRead } from "@/lib/noteChance/readPasses";
import type { PassRecord } from "@/lib/noteChance/passQueue";
import { NoteChanceGrid } from "./NoteChanceGrid";
import { PassHistory } from "./PassHistory";

const ALL: ReadonlySet<MoveId> = new Set<MoveId>(["ghost", "hatRolls", "fill", "alternates"]);
const slots = slotsFor(ALL);
const cell = (container: HTMLElement, id: string): HTMLElement => {
  const found = container.querySelector<HTMLElement>(`[data-slot-id="${id}"]`);
  if (found === null) throw new Error(`no cell ${id}`);
  return found;
};

// Every slot played once, then the named overrides
const readWith = (overrides: Record<string, Partial<PassRead[number]>>): PassRead =>
  slots.map((slot) => ({ id: slot.id, played: true, ...overrides[slot.id] }));

describe("NoteChanceGrid", () => {
  it("marks a skipped chance slot skipped, a roll as a burst with its hits and a pick with its pitch", () => {
    const read = readWith({
      "ghost-b1-2e": { played: false },
      "hat-b4-8": { played: true, hits: 6 },
      "bass-end-2": { played: true, pitch: 35 },
    });
    const { container } = render(<NoteChanceGrid slots={slots} read={read} written={false} />);
    expect(cell(container, "ghost-b1-2e").dataset.state).toBe("skipped");
    expect(cell(container, "ghost-b2-2e").dataset.state).toBe("played");
    expect(cell(container, "hat-b4-8").dataset.state).toBe("burst");
    expect(cell(container, "hat-b4-8").dataset.hits).toBe("6");
    expect(cell(container, "hat-b4-8").textContent).toContain("6");
    expect(cell(container, "bass-end-2").dataset.state).toBe("pick");
    expect(cell(container, "bass-end-2").dataset.pitch).toBe("35");
    expect(cell(container, "kick-b1-1").dataset.state).toBe("played");
  });

  it("marks a skipped roll skipped, not a burst", () => {
    const read = readWith({ "hat-b2-7": { played: false, hits: 0 } });
    const { container } = render(<NoteChanceGrid slots={slots} read={read} written={false} />);
    expect(cell(container, "hat-b2-7").dataset.state).toBe("skipped");
  });

  it("draws every cell pending until a read arrives", () => {
    const { container } = render(<NoteChanceGrid slots={slots} read={null} written={false} />);
    const states = [...container.querySelectorAll<HTMLElement>("[data-slot-id]")].map((el) => el.dataset.state);
    expect(states.length).toBe(slots.length);
    expect(new Set(states)).toEqual(new Set(["pending"]));
  });

  it("written hides the move-only slots and draws the written notes as played", () => {
    const { container } = render(<NoteChanceGrid slots={slots} read={null} written={true} />);
    expect(container.querySelector('[data-slot-id="ghost-b1-2e"]')).toBeNull();
    expect(container.querySelector('[data-slot-id="fill-1"]')).toBeNull();
    expect(cell(container, "hat-b4-8").dataset.state).toBe("played");
    expect(cell(container, "bass-end-2").dataset.state).toBe("played");
    const shown = container.querySelectorAll("[data-slot-id]").length;
    expect(shown).toBe(slots.filter((slot) => slot.kind !== "chance" && slot.kind !== "fill").length);
  });
});

describe("PassHistory", () => {
  it("labels each strip with its pass counted from 1 and calls onJump with that strip's record", () => {
    const records: PassRecord[] = [
      { pass: 6, state: { varied: true, moves: new Set<MoveId>(["ghost", "fill"]), seed: 4711 }, slots: null },
      { pass: 5, state: { varied: true, moves: ALL, seed: 12 }, slots: readWith({}) },
    ];
    const onJump = vi.fn();
    render(<PassHistory records={records} onJump={onJump} />);
    const strip = screen.getByRole("button", { name: /pass 7 · seed 4711 · Ghost notes, Fill/ });
    fireEvent.click(strip);
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(onJump).toHaveBeenCalledWith(records[0]);
    fireEvent.click(screen.getByRole("button", { name: /pass 6 · seed 12/ }));
    expect(onJump).toHaveBeenLastCalledWith(records[1]);
  });
});
