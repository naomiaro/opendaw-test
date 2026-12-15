/**
 * The last passes heard in Varied (a pass heard in Written is skipped), newest on top: one thin strip per pass,
 * every row compressed, labelled with its pass, seed and moves. A strip is a button: the page jumps playback to that pass with its seed and moves.
 */
import { MOVES, slotsFor } from "@/lib/noteChance/moves";
import { SIXTEENTH } from "@/lib/noteChance/pattern";
import type { PassRecord } from "@/lib/noteChance/passQueue";
import { COLUMNS, ROWS, cellState, readOf } from "./NoteChanceGrid";

export const HISTORY_STYLES = `
.nc-history { display: flex; flex-direction: column; gap: 4px; }
.nc-strip { all: unset; box-sizing: border-box; display: grid; grid-template-columns: minmax(180px, 30%) 1fr;
  gap: 12px; align-items: center; padding: 6px 10px; border: 1px solid var(--mc-line); border-radius: 4px;
  background: var(--mc-panel); cursor: pointer; transition: border-color 120ms ease, transform 120ms ease; }
.nc-strip:hover { border-color: var(--mc-line-bright); background: var(--mc-panel-hover); }
.nc-strip:focus-visible { outline: 2px solid var(--mc-amber); outline-offset: 2px; }
.nc-strip-label { font-family: var(--mc-mono); font-size: 11px; color: var(--mc-muted);
  font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nc-strip-rows { display: flex; flex-direction: column; gap: 1px; }
.nc-strip-row { display: grid; grid-template-columns: repeat(${COLUMNS}, minmax(0, 1fr)); gap: 1px; height: 5px; }
.nc-strip-row .nc-cell { border-radius: 1px; }
.nc-strip-row .nc-cell[data-state="skipped"] { border-width: 1px; }
@media (prefers-reduced-motion: reduce) { .nc-strip { transition: none; } }
`;

export const movesText = (record: PassRecord): string => {
  const names = MOVES.filter((move) => record.state.moves.has(move.id)).map((move) => move.label);
  return names.length === 0 ? "no moves" : names.join(", ");
};

export const stripLabel = (record: PassRecord): string =>
  `pass ${record.pass + 1} · seed ${record.state.seed} · ${movesText(record)}`;

export interface PassHistoryProps {
  records: ReadonlyArray<PassRecord>;
  onJump(record: PassRecord): void;
}

export function PassHistory({ records, onJump }: PassHistoryProps) {
  if (records.length === 0) {
    return <p className="nc-history-empty" style={{ color: "var(--mc-muted)", fontSize: 13, margin: 0 }}>
      Play in Varied: each pass heard lands here.
    </p>;
  }
  return (
    <div className="nc-history">
      {records.map((record, index) => {
        const slots = slotsFor(record.state.moves);
        const label = stripLabel(record);
        return (
          <button key={`${index}:${record.pass}`} type="button" className="nc-strip"
            aria-label={`${label}${record.slots === null ? " (not read yet)" : ""}. Jump to this pass`}
            onClick={() => onJump(record)}>
            <span className="nc-strip-label">{label}</span>
            <span className="nc-strip-rows" aria-hidden="true">
              {ROWS.map(({ instrument }) => (
                <span key={instrument} className="nc-strip-row">
                  {slots.filter((slot) => slot.instrument === instrument).map((slot) => (
                    <span key={slot.id} className="nc-cell" data-kind={slot.kind}
                      data-state={cellState(slot, readOf(record.slots, slot.id), false)}
                      style={{ gridColumn: Math.round(slot.position / SIXTEENTH) + 1 }} />
                  ))}
                </span>
              ))}
            </span>
          </button>
        );
      })}
    </div>
  );
}
