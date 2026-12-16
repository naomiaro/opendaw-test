// Pure judges for the Freeze vs Bounce audit page (freeze-bounce-audit-debug-demo.html). The page reads the box graph
// and the renders; these say whether what it read is what the SDK's source says (AudioBounce.ts, AudioUnitFreeze.ts).
// Note: debug/2026-12-15-freeze-vs-bounce/note.md.

export type AuditRowId =
  | "bounce-edit" | "bounce-undo-redo" | "bounce-lanes" | "bounced-plays-as-rendered"
  | "range-preroll" | "range-no-preroll-control" | "range-two-units"
  | "freeze-flag" | "freeze-bpm-unfreezes" | "freeze-tempo-automation-unfreezes" | "freeze-delete-drops"
  | "freeze-refuses-sink" | "level";

export type AuditVerdict = "as-source" | "differs" | "error";

export interface Judgement {
  verdict: AuditVerdict;
  detail: string;
}

export interface GraphSnapshot {
  /** `instrument`: the box name of the unit's input adapter (`TapeDeviceBox`, `VaporisateurDeviceBox`), "none" without one. */
  units: { uuid: string; label: string; index: number; instrument: string }[];
  regions: { uuid: string; unit: string; position: number; mute: boolean }[];
}

/** Two frames further apart than this differ (about −120 dBFS). A sample-exact path reads 0. */
export const FRAME_TOLERANCE = 1e-6;
/** The frames of a range's head that a warm start must match: one AudioBounce chunk is 48000 (the control row measured a cold head silent where the warm one is audible within this span). */
export const WARM_FRAMES = 4096;

/** The live project's offline render must peak inside this span (dBFS): a quiet mix makes every comparison pass. */
export const LEVEL_MIN_DB = -20;
export const LEVEL_MAX_DB = -1;

/** The input box a bounce's unit carries (`AudioBounce.applyEdit` creates a Tape). */
export const TAPE_INSTRUMENT = "TapeDeviceBox";

const asSource = (detail: string): Judgement => ({ verdict: "as-source", detail });
const differs = (detail: string): Judgement => ({ verdict: "differs", detail });

const byIndex = (snapshot: GraphSnapshot) => [...snapshot.units].sort((a, b) => a.index - b.index);

/**
 * `AudioBounce.applyEdit` for one job: one new Tape unit at the source's index + 1, one region on it at the job's start
 * (the earliest source region), the source regions muted, every other region and the other units' order untouched.
 */
export function judgeBounceEdit(before: GraphSnapshot, after: GraphSnapshot): Judgement {
  const beforeUnits = new Set(before.units.map((u) => u.uuid));
  const added = after.units.filter((u) => !beforeUnits.has(u.uuid));
  if (added.length !== 1) return differs(`${added.length} new unit(s), expected 1`);
  const unit = added[0];
  if (unit.instrument !== TAPE_INSTRUMENT) return differs(`new unit '${unit.label}' holds ${unit.instrument}, expected ${TAPE_INSTRUMENT}`);
  const afterRegions = new Map(after.regions.map((r) => [r.uuid, r]));
  const muted = before.regions.filter((r) => !r.mute && afterRegions.get(r.uuid)?.mute === true);
  if (muted.length === 0) return differs("no source region was muted");
  const sources = new Set(muted.map((r) => r.unit));
  if (sources.size !== 1) return differs(`regions of ${sources.size} units were muted, expected one source unit`);
  const source = after.units.find((u) => u.uuid === muted[0].unit);
  if (source === undefined) return differs("the source unit is gone");
  if (unit.index !== source.index + 1) {
    return differs(`new unit '${unit.label}' at index ${unit.index}, the source '${source.label}' at ${source.index}`);
  }
  const beforeRegions = new Set(before.regions.map((r) => r.uuid));
  const created = after.regions.filter((r) => !beforeRegions.has(r.uuid));
  if (created.length !== 1) return differs(`${created.length} new region(s), expected 1`);
  const region = created[0];
  if (region.unit !== unit.uuid) return differs(`the new region sits on unit ${region.unit}, not on '${unit.label}'`);
  const jobStart = Math.min(...muted.map((r) => r.position));
  if (region.position !== jobStart) return differs(`the new region at ${region.position}, the job starts at ${jobStart}`);
  const mutedSet = new Set(muted.map((r) => r.uuid));
  for (const r of before.regions) {
    if (mutedSet.has(r.uuid)) continue;
    const now = afterRegions.get(r.uuid);
    if (now === undefined) return differs(`region ${r.uuid} is gone`);
    if (now.unit !== r.unit || now.position !== r.position || now.mute !== r.mute) {
      return differs(`region ${r.uuid} changed: ${JSON.stringify(r)} → ${JSON.stringify(now)}`);
    }
  }
  const order = (s: GraphSnapshot) => byIndex(s).map((u) => u.uuid).filter((id) => id !== unit.uuid).join(",");
  if (order(before) !== order(after)) return differs(`the other units' order changed: ${order(before)} → ${order(after)}`);
  return asSource(
    `new ${unit.instrument} unit '${unit.label}' at index ${unit.index} (source '${source.label}' at ${source.index}), ` +
      `one region at ${region.position}, ${muted.length} source region(s) muted`,
  );
}

/** Undo (or redo) gives back exactly the snapshot it should: the same units with their labels and order, the same regions. */
export function judgeRestored(expected: GraphSnapshot, actual: GraphSnapshot): Judgement {
  const actualUnits = new Map(actual.units.map((u) => [u.uuid, u]));
  const expectedUnits = new Set(expected.units.map((u) => u.uuid));
  for (const u of actual.units) if (!expectedUnits.has(u.uuid)) return differs(`unit '${u.label}' (${u.uuid}) is still there`);
  for (const u of expected.units) {
    const now = actualUnits.get(u.uuid);
    if (now === undefined) return differs(`unit '${u.label}' (${u.uuid}) is missing`);
    if (now.label !== u.label || now.index !== u.index) {
      return differs(`unit '${u.label}' reads '${now.label}' at index ${now.index}, expected index ${u.index}`);
    }
  }
  const actualRegions = new Map(actual.regions.map((r) => [r.uuid, r]));
  const expectedRegions = new Set(expected.regions.map((r) => r.uuid));
  for (const r of actual.regions) if (!expectedRegions.has(r.uuid)) return differs(`region ${r.uuid} is still there`);
  for (const r of expected.regions) {
    const now = actualRegions.get(r.uuid);
    if (now === undefined) return differs(`region ${r.uuid} is missing`);
    if (now.mute !== r.mute) return differs(`region ${r.uuid} mute ${now.mute}, expected ${r.mute}`);
    if (now.unit !== r.unit || now.position !== r.position) {
      return differs(`region ${r.uuid} on ${now.unit} at ${now.position}, expected on ${r.unit} at ${r.position}`);
    }
  }
  return asSource(`${expected.units.length} units and ${expected.regions.length} regions as expected`);
}

const peakOf = (channels: readonly Float32Array[], from = 0, to = Infinity): number => {
  let peak = 0;
  for (const c of channels) for (let i = from; i < Math.min(to, c.length); i++) peak = Math.max(peak, Math.abs(c[i]));
  return peak;
};

const db = (value: number): string => (value === 0 ? "−∞" : (20 * Math.log10(value)).toFixed(1));

/** Compare `count` frames of `a` from 0 with `b` from `startFrame`. */
function compare(a: readonly Float32Array[], b: readonly Float32Array[], startFrame: number, count: number, what: string): Judgement {
  if (a.length !== b.length) return differs(`${a.length} channel(s) against ${b.length}`);
  // Silence on both sides is what a dead harness reads too; silence on one side only is a difference.
  if (peakOf(a, 0, count) === 0 && peakOf(b, startFrame, startFrame + count) === 0) {
    return { verdict: "error", detail: `the ${what} and the other side are both silent: nothing to compare` };
  }
  let maxDiff = 0;
  let firstFrame = -1;
  let firstChannel = -1;
  for (let ch = 0; ch < a.length; ch++) {
    if (b[ch].length < startFrame + count) {
      return differs(`the other side holds ${b[ch].length} frames, ${startFrame + count} needed`);
    }
    for (let i = 0; i < count; i++) {
      const diff = Math.abs(a[ch][i] - b[ch][startFrame + i]);
      if (diff > maxDiff) maxDiff = diff;
      if (diff > FRAME_TOLERANCE && (firstFrame === -1 || i < firstFrame)) {
        firstFrame = i;
        firstChannel = ch;
      }
    }
  }
  const figures = `${count} frames from ${startFrame}, max diff ${maxDiff.toExponential(2)} (${db(maxDiff)} dBFS), ` +
    `peak ${peakOf(a, 0, count).toFixed(4)} against ${peakOf(b, startFrame, startFrame + count).toFixed(4)}`;
  if (firstFrame !== -1) return differs(`first difference at frame ${firstFrame} (channel ${firstChannel}); ${figures}`);
  return asSource(figures);
}

/** Every frame of `a` equals `b` from `startFrame` on, within `FRAME_TOLERANCE`. Both sides silent reads `error`. */
export function judgeSameFrames(a: Float32Array[], b: Float32Array[], startFrame: number): Judgement {
  return compare(a, b, startFrame, a[0]?.length ?? 0, "reference");
}

/** The range's first `WARM_FRAMES` frames equal the full render at `atFrame`: whatever rang into the range was rendered. */
export function judgeWarmStart(range: Float32Array[], full: Float32Array[], atFrame: number): Judgement {
  return compare(range, full, atFrame, Math.min(WARM_FRAMES, range[0]?.length ?? 0), "range head");
}

/**
 * Each bounced region (in start order) sits on the lane `AudioBounce.assignLanes` gives its span. The row exists to
 * read more than one lane: when `assignLanes` puts every span on lane 0 the spans did not overlap and the row has
 * nothing to test, so it reads `error`.
 */
export function judgeLanes(actual: readonly number[], expected: readonly number[]): Judgement {
  if (!expected.includes(1)) return { verdict: "error", detail: `no overlap: precondition missing (assignLanes gives ${expected.join(", ")})` };
  if (actual.length !== expected.length) return differs(`${actual.length} region(s), expected ${expected.length}`);
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== expected[i]) return differs(`region ${i + 1} on lane ${actual[i]}, assignLanes gives ${expected[i]}`);
  }
  return asSource(`lanes ${actual.join(", ")} as assignLanes gives`);
}

/**
 * The project's own level: the peak of its offline render over every channel lies within `LEVEL_MIN_DB` and
 * `LEVEL_MAX_DB`. Every other row compares one render with another, so without this one a near-silent project passes
 * them all. An empty render reads `error`.
 */
export function judgeLevel(channels: readonly Float32Array[]): Judgement {
  if (channels.length === 0 || channels.every((c) => c.length === 0)) return { verdict: "error", detail: "the render holds no frames" };
  const peak = peakOf(channels);
  const peakDb = peak === 0 ? -Infinity : 20 * Math.log10(peak);
  const figures = `peak ${db(peak)} dBFS over ${channels.length} channel(s), expected ${LEVEL_MIN_DB} to ${LEVEL_MAX_DB} dBFS`;
  if (peakDb < LEVEL_MIN_DB) return differs(`too quiet: ${figures}`);
  if (peakDb > LEVEL_MAX_DB) return differs(`too loud: ${figures}`);
  return asSource(figures);
}
