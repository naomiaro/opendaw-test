import type { RefObject } from "react";
import type { LaneRow } from "@/lib/freezeBounce/lanes";

export const LANES_STYLES = `
.fb-lanes { border: 1px solid var(--mc-line); border-top: none; border-radius: 0 0 4px 4px; background: var(--mc-bg);
  position: relative; }
.fb-lane { display: grid; grid-template-columns: 180px 1fr; border-top: 1px solid var(--mc-line); min-height: 52px; }
.fb-lane:first-child { border-top: none; }
.fb-lane-head { background: var(--mc-panel); padding: 8px 12px; display: flex; flex-direction: column; gap: 3px;
  justify-content: center; border-right: 1px solid var(--mc-line); }
.fb-lane-name { font-family: var(--mc-mono); font-size: 12px; font-weight: 600; color: var(--mc-text);
  display: flex; align-items: center; gap: 8px; }
.fb-lane-state { font-family: var(--mc-mono); font-size: 11px; color: var(--mc-label); padding-left: 18px; }
.fb-lane-state[data-word="frozen"] { color: var(--mc-cyan); }
.fb-lane-body { position: relative; }
.fb-region { position: absolute; top: 8px; bottom: 8px; border-radius: 3px; border: 1px solid; overflow: hidden;
  padding: 3px 6px; font-family: var(--mc-mono); font-size: 11px; color: var(--mc-text); white-space: nowrap;
  box-sizing: border-box; }
.fb-region[data-role="freeze"] { border-color: var(--mc-cyan); background: rgba(95, 180, 201, 0.16); }
.fb-region[data-role="bounce-source"], .fb-region[data-role="bounce-tape"], .fb-region[data-role="other"] {
  border-color: var(--mc-green); background: rgba(127, 191, 106, 0.16); }
.fb-region[data-mute="true"] { border-style: dashed; background: transparent; color: var(--mc-label); opacity: 0.7; }
.fb-region[data-frozen="true"]::after { content: ""; position: absolute; inset: 0;
  background: repeating-linear-gradient(135deg, transparent 0 6px, rgba(95, 180, 201, 0.14) 6px 8px); }
.fb-chip-lane { width: 10px; height: 10px; border-radius: 2px; flex: none; }
.fb-chip-lane[data-role="freeze"] { background: var(--mc-cyan); }
.fb-chip-lane[data-role="bounce-source"], .fb-chip-lane[data-role="bounce-tape"], .fb-chip-lane[data-role="other"] {
  background: var(--mc-green); }
.fb-playhead-layer { position: absolute; top: 0; bottom: 0; left: 180px; right: 0; pointer-events: none; }
.fb-playhead { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--mc-amber); left: 0; }
@media (max-width: 600px) {
  .fb-lane { grid-template-columns: 120px 1fr; }
  .fb-playhead-layer { left: 120px; }
}
`;

interface LanesProps {
  readonly lanes: readonly LaneRow[];
  /** The drawn timeline's end, in PPQN */
  readonly end: number;
  readonly playheadRef: RefObject<HTMLDivElement | null>;
}

const percent = (value: number, end: number): string => `${((value / end) * 100).toFixed(3)}%`;

/** The units as the SDK lists them, in index order: a header with the name, chip and state word, then the regions. */
export function FreezeBounceLanes({ lanes, end, playheadRef }: LanesProps) {
  return (
    <div className="fb-lanes" role="list" aria-label="Tracks">
      {lanes.map((lane) => (
        <div className="fb-lane" role="listitem" key={lane.key} data-lane-label={lane.label} data-lane-index={lane.index}
          data-lane-state={lane.stateWord}>
          <div className="fb-lane-head">
            <span className="fb-lane-name"><span className="fb-chip-lane" data-role={lane.role} aria-hidden />{lane.label}</span>
            <span className="fb-lane-state" data-word={lane.stateWord}>{lane.stateWord || " "}</span>
          </div>
          <div className="fb-lane-body">
            {lane.regions.map((region) => (
              <div key={region.key} className="fb-region" data-role={lane.role} data-mute={region.mute}
                data-frozen={lane.frozen && !region.mute}
                title={`${region.label} (${region.kind}${region.mute ? ", muted" : ""})`}
                style={{ left: percent(region.start, end), width: percent(Math.max(0, region.end - region.start), end) }}>
                {region.label} · {region.kind}{region.mute ? " · muted" : ""}
              </div>
            ))}
          </div>
        </div>
      ))}
      <div className="fb-playhead-layer" aria-hidden>
        <div className="fb-playhead" ref={playheadRef} />
      </div>
    </div>
  );
}
