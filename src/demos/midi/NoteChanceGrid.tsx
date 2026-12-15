/**
 * One pass of the Note Chance loop as the engine played it: four rows (kick, snare, hat, bass) of 64 sixteenths,
 * one cell per slot, its state read from the offline render's stems (`PassRead`), never predicted. Written draws
 * the written notes directly (nothing is random there).
 */
import type { Ref } from "react";
import { PASS_BARS, SIXTEENTH, type Instrument } from "@/lib/noteChance/pattern";
import type { Slot } from "@/lib/noteChance/moves";
import type { PassRead, SlotRead } from "@/lib/noteChance/readPasses";

export type CellState = "played" | "skipped" | "burst" | "pick" | "pending";

export const ROWS: ReadonlyArray<{ readonly instrument: Instrument; readonly label: string }> = [
  { instrument: "kick", label: "Kick" },
  { instrument: "snare", label: "Snare" },
  { instrument: "hat", label: "Hat" },
  { instrument: "bass", label: "Bass" },
];

export const COLUMNS = PASS_BARS * 16;

/** Slots a move adds; Written hides them */
const moveOnly = (slot: Slot): boolean => slot.kind === "chance" || slot.kind === "fill";

export const visibleSlots = (slots: ReadonlyArray<Slot>, written: boolean): ReadonlyArray<Slot> =>
  written ? slots.filter((slot) => !moveOnly(slot)) : slots;

export const readOf = (read: PassRead | null, id: string): SlotRead | null =>
  read === null ? null : (read.find((entry) => entry.id === id) ?? null);

export const cellState = (slot: Slot, slotRead: SlotRead | null, written: boolean): CellState => {
  if (written) return "played";
  if (slotRead === null) return "pending";
  if (!slotRead.played) return "skipped";
  if (slot.kind === "roll") return "burst";
  if (slot.kind === "pick" && slotRead.pitch !== undefined) return "pick";
  return "played";
};

const PICK_NAMES = ["root", "fifth", "octave"] as const;

/** Which of a Play One slot's three pitches sounded, by name */
export const pickName = (slot: Slot, pitch: number | undefined): string | null => {
  if (pitch === undefined || slot.pitches === undefined) return null;
  const index = slot.pitches.indexOf(pitch);
  return index < 0 ? null : PICK_NAMES[index] ?? null;
};

/** Shared by the grid and the history strips */
export const NOTE_CHANCE_STYLES = `
.nc-grid { display: grid; grid-template-columns: 52px 1fr; gap: 10px; }
.nc-labels, .nc-lanes { display: flex; flex-direction: column; gap: 6px; }
.nc-labels > div { height: 26px; display: flex; align-items: center; }
.nc-lanes { position: relative; }
.nc-row-label { font-family: var(--mc-mono); font-size: 11px; font-weight: 600; letter-spacing: 0.14em;
  text-transform: uppercase; color: var(--mc-label); }
.nc-lane { position: relative; display: grid; grid-template-columns: repeat(${COLUMNS}, minmax(0, 1fr)); gap: 2px;
  height: 26px; }
.nc-lane::before { content: ""; position: absolute; inset: 0; pointer-events: none;
  background-image: repeating-linear-gradient(to right, transparent 0, transparent calc(25% - 1px),
    var(--mc-line-bright) calc(25% - 1px), var(--mc-line-bright) 25%); }
.nc-cell { grid-row: 1; border-radius: 2px; display: flex; align-items: center; justify-content: center;
  font-family: var(--mc-mono); font-size: 10px; font-variant-numeric: tabular-nums; color: var(--mc-bg);
  min-width: 0; overflow: hidden; }
.nc-cell[data-state="played"] { background: #cfc8bc; }
.nc-cell[data-state="played"][data-kind="fill"] { background: var(--mc-violet); }
.nc-cell[data-state="skipped"] { border: 1px dashed var(--mc-muted); background: transparent; }
.nc-cell[data-state="skipped"][data-kind="fill"] { border-color: var(--mc-violet); }
.nc-cell[data-state="burst"] { background: repeating-linear-gradient(135deg, var(--mc-amber) 0 3px, #7a5520 3px 5px);
  font-weight: 600; }
.nc-cell[data-state="burst"] span { background: var(--mc-amber); padding: 0 1px; border-radius: 2px; }
.nc-cell[data-state="pick"] { background: var(--mc-cyan); font-weight: 600; }
.nc-cell[data-state="pending"] { background: var(--mc-shade); border: 1px solid var(--mc-line-bright); }
.nc-playhead { position: absolute; top: -4px; bottom: -4px; width: 2px; left: 0; background: var(--mc-amber);
  pointer-events: none; }
.nc-scroll { overflow-x: auto; }
.nc-scroll > .nc-grid { min-width: 560px; }
.nc-legend { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 12px; font-size: 12px; color: var(--mc-muted); }
.nc-legend .nc-cell { width: 14px; height: 14px; display: inline-flex; vertical-align: -2px; margin-right: 6px; }
@media (prefers-reduced-motion: reduce) { .nc-playhead { transition: none; } }
`;

const STATE_WORDS: Record<CellState, string> = {
  played: "played", skipped: "skipped", burst: "ratchet burst", pick: "Play One pick", pending: "not read yet",
};

const barBeat = (position: number): string => {
  const sixteenth = Math.round(position / SIXTEENTH);
  return `bar ${Math.floor(sixteenth / 16) + 1}, beat ${Math.floor((sixteenth % 16) / 4) + 1}`;
};

export interface NoteChanceGridProps {
  slots: ReadonlyArray<Slot>;
  read: PassRead | null;
  written: boolean;
  /** The page moves this element from its frame loop (style.left), never through React state */
  playheadRef?: Ref<HTMLDivElement>;
}

export function NoteChanceGrid({ slots, read, written, playheadRef }: NoteChanceGridProps) {
  const shown = visibleSlots(slots, written);
  return (
    <div className="nc-scroll">
      <div className="nc-grid" role="group" aria-label="The current pass, as the engine played it">
        <div className="nc-labels">
          {ROWS.map(({ instrument, label }) => <div key={instrument} className="nc-row-label">{label}</div>)}
        </div>
        <div className="nc-lanes">
          {ROWS.map(({ instrument, label }) => (
            <Lane key={instrument} label={label} slots={shown.filter((slot) => slot.instrument === instrument)}
              read={read} written={written} />
          ))}
          {playheadRef !== undefined && <div ref={playheadRef} className="nc-playhead" aria-hidden="true" />}
        </div>
      </div>
    </div>
  );
}

function Lane({ label, slots, read, written }: {
  label: string; slots: ReadonlyArray<Slot>; read: PassRead | null; written: boolean;
}) {
  return (
    <div className="nc-lane">
      {slots.map((slot) => {
        const slotRead = readOf(read, slot.id);
        const state = cellState(slot, slotRead, written);
        const hits = state === "burst" ? slotRead?.hits : undefined;
        const pick = state === "pick" ? pickName(slot, slotRead?.pitch) : null;
        const detail = hits !== undefined ? ` · ${hits} hits` : pick !== null ? ` · ${pick}` : "";
        return (
          <div key={slot.id} className="nc-cell" data-slot-id={slot.id} data-state={state} data-kind={slot.kind}
            data-hits={hits} data-pitch={state === "pick" ? slotRead?.pitch : undefined}
            title={`${label} · ${barBeat(slot.position)} · ${STATE_WORDS[state]}${detail}`}
            style={{ gridColumn: Math.round(slot.position / SIXTEENTH) + 1 }}>
            {hits !== undefined && <span>{hits}</span>}
            {pick !== null && pick[0].toUpperCase()}
          </div>
        );
      })}
    </div>
  );
}

/** What the colours mean */
export function NoteChanceLegend() {
  const item = (state: CellState, kind: Slot["kind"], text: string) => (
    <span><span className="nc-cell" data-state={state} data-kind={kind} aria-hidden="true" />{text}</span>
  );
  return (
    <div className="nc-legend">
      {item("played", "plain", "played")}
      {item("skipped", "chance", "skipped (the dice said no)")}
      {item("burst", "roll", "ratchet burst, with its hits")}
      {item("pick", "pick", "Play One pick (R, F, O: root, fifth, octave)")}
      {item("played", "fill", "fill group")}
      {item("pending", "plain", "rolling the dice…")}
    </div>
  );
}
