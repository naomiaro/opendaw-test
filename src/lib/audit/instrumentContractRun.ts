// Plain Node must load this file: no SDK value imports.
/**
 * The instrument contract audit's run, apart from the page: the row order (each instrument's gate row before its
 * other rows), the row loop (renders through the caller's `render`, a thrown error marks only its row, a gate row
 * not OK marks every later row of its instrument `idle not silent` without rendering), the counts and the summary.
 */
import type { Authority } from "./instrumentContractProfiles/types";
import { withDeadline } from "../deadline";
import { gateAdded, type ContractRow } from "./instrumentContractRows";
import type { InstrumentId, Override, Scene, StereoRender } from "./instrumentContractTypes";
import type { MrStatus } from "./mixerRoutingJudges";

export const IC_SCHEMA_VERSION = 1;

/** The error of a row its instrument's gate stopped */
export const GATED_ERROR = "idle not silent";

export interface IcRowRecord {
  id: string;
  instrument: InstrumentId;
  check: string;
  expected: MrStatus;
  /** null when the row errored (or its gate stopped it) */
  status: MrStatus | null;
  ok: boolean;
  error: string | null;
  figure: string;
  values: Readonly<Record<string, number | string | null>>;
  /** Each scene's applied overrides, in the row's scene order */
  overrides: readonly (readonly Override[])[];
  renderMs: number;
}

export interface IcCounts {
  ok: number;
  notOk: number;
  errored: number;
}

export interface IcSummary {
  schemaVersion: number;
  runToken: number;
  sdkVersion: string;
  rate: number;
  /** The run's selection as the URL gave it ("all" when absent); `gateAdded`: the check filter left out the idle gate
   *  rows and the run added them back (`resolveContractRows`) */
  filters: { instrument: string; check: string; gateAdded: boolean };
  elapsedMs: number;
  userAgent: string;
  counts: IcCounts;
  rows: IcRowRecord[];
}

/** The rows with each instrument's gate row moved to where that instrument's first row stood; otherwise in order */
export function gateFirst(rows: readonly ContractRow[]): ContractRow[] {
  const gates = new Map<InstrumentId, ContractRow>();
  for (const row of rows) {
    if (row.gate !== true) continue;
    if (gates.has(row.instrument)) throw new Error(`instrument ${row.instrument} has two gate rows (${gates.get(row.instrument)!.id}, ${row.id})`);
    gates.set(row.instrument, row);
  }
  const seen = new Set<InstrumentId>();
  const out: ContractRow[] = [];
  for (const row of rows) {
    if (!seen.has(row.instrument)) {
      seen.add(row.instrument);
      const gate = gates.get(row.instrument);
      if (gate !== undefined) out.push(gate);
    }
    if (row.gate !== true) out.push(row);
  }
  return out;
}

/**
 * A scene render's deadline: SCENE_DEADLINE_BASE_MS plus SCENE_DEADLINE_PER_SECOND_MS per second of the scene. The
 * offline renderer runs far faster than real time (a full page run renders about 870 s of audio in about 34 s, the
 * note's Running part of the audit and Runs sections), so a render still running at twice its own length plus 30 s
 * for the copy and its loading has stopped, not slowed: generous by an order of magnitude, and never fitted to a run.
 */
export const SCENE_DEADLINE_BASE_MS = 30_000;
export const SCENE_DEADLINE_PER_SECOND_MS = 2_000;
export const sceneDeadlineMs = (scene: Scene): number => SCENE_DEADLINE_BASE_MS + SCENE_DEADLINE_PER_SECOND_MS * scene.seconds;

/**
 * One scene's render under its deadline (`DeadlineError`, "render timed out after N s"), refused on a hidden page,
 * where the deadline's timer may be throttled. Put it inside the `SceneCache`'s render, so the rows sharing a hung
 * scene error with it; the run goes on with the next row.
 */
export function renderWithinDeadline(
  scene: Scene,
  render: () => Promise<StereoRender>,
  visible: () => boolean = () => true,
): Promise<StereoRender> {
  if (!visible()) return Promise.reject(new Error("the document is hidden: the render deadline's timer may be throttled"));
  return withDeadline(render(), sceneDeadlineMs(scene), "render");
}

/** An error's message, its class named unless it is a plain Error */
export function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.name === "Error" ? error.message : `${error.name}: ${error.message}`;
}

const overridesOf = (row: ContractRow): Override[][] => row.scenes.map((scene) => [...scene.overrides]);

export interface RunHooks {
  /** Before a row renders (not called for a row its gate stopped) */
  onStart?: (row: ContractRow, index: number) => void;
  /** After every row, with every record so far */
  onRecord?: (records: readonly IcRowRecord[]) => void;
  /** A row's thrown error, for the console */
  onError?: (row: ContractRow, message: string) => void;
  /** After every row (run, errored or gated), before onRecord: the scene cache's `done` */
  onDone?: (row: ContractRow) => void;
}

/**
 * Runs `rows` in `gateFirst` order. Each scene goes through `render` in the row's scene order (the caller caches);
 * the judge reads the renders at `rate`. A row is OK when its verdict's status is the row's `expected`.
 */
export async function runContractRows(
  rows: readonly ContractRow[],
  render: (scene: Scene) => Promise<StereoRender>,
  rate: number,
  hooks: RunHooks = {},
  now: () => number = () => performance.now(),
): Promise<IcRowRecord[]> {
  const ordered = gateFirst(rows);
  const stopped = new Map<InstrumentId, IcRowRecord>();
  const out: IcRowRecord[] = [];
  for (const [index, row] of ordered.entries()) {
    const base = { id: row.id, instrument: row.instrument, check: row.check, expected: row.expected, overrides: overridesOf(row) };
    const gate = stopped.get(row.instrument);
    let record: IcRowRecord;
    if (gate !== undefined) {
      record = {
        ...base, status: null, ok: false, error: GATED_ERROR, values: {}, renderMs: 0,
        figure: `not run: the gate row ${gate.id} read ${gate.status ?? `error (${gate.error})`}, not ${gate.expected}`,
      };
    } else {
      hooks.onStart?.(row, index);
      const started = now();
      try {
        const renders: StereoRender[] = [];
        for (const scene of row.scenes) renders.push(await render(scene));
        const verdict = await row.judge(renders, rate);
        record = {
          ...base, status: verdict.status, ok: verdict.status === row.expected, error: null, figure: verdict.figure,
          values: verdict.values, renderMs: Math.round(now() - started),
        };
      } catch (error) {
        const message = errorMessage(error);
        hooks.onError?.(row, message);
        record = { ...base, status: null, ok: false, error: message, figure: message, values: {}, renderMs: Math.round(now() - started) };
      }
      if (row.gate === true && !record.ok) stopped.set(row.instrument, record);
    }
    out.push(record);
    hooks.onDone?.(row);
    hooks.onRecord?.(out);
  }
  return out;
}

export function tally(records: readonly IcRowRecord[]): IcCounts {
  return {
    ok: records.filter((r) => r.ok).length,
    notOk: records.filter((r) => !r.ok && r.error === null).length,
    errored: records.filter((r) => r.error !== null).length,
  };
}

/** `data-counts`: "ok,notOk,errored" */
export const countsAttribute = (counts: IcCounts): string => `${counts.ok},${counts.notOk},${counts.errored}`;

export function buildSummary(args: {
  runToken: number;
  sdkVersion: string;
  rate: number;
  instrument: string | null;
  check: string | null;
  elapsedMs: number;
  userAgent: string;
  rows: IcRowRecord[];
}): IcSummary {
  return {
    schemaVersion: IC_SCHEMA_VERSION,
    runToken: args.runToken,
    sdkVersion: args.sdkVersion,
    rate: args.rate,
    filters: { instrument: args.instrument ?? "all", check: args.check ?? "all", gateAdded: gateAdded(args.check) },
    elapsedMs: args.elapsedMs,
    userAgent: args.userAgent,
    counts: tally(args.rows),
    rows: args.rows,
  };
}

export const summaryFileName = (runToken: number): string => `instrument-contract-summary-${runToken}.json`;

/** The authority as one line: `manual (where): "quote"` or `source: where` */
export function authorityText(authority: Authority): string {
  return authority.kind === "manual" ? `manual (${authority.where}): "${authority.quote}"` : `source: ${authority.where}`;
}

/** A scene's overrides as `path=value` pairs, scenes split by " | ", "—" when none applies */
export function overridesText(overrides: readonly (readonly Override[])[]): string {
  if (overrides.every((scene) => scene.length === 0)) return "—";
  return overrides.map((scene) => (scene.length === 0 ? "none" : scene.map((o) => `${o.path}=${String(o.value)}`).join(", "))).join(" | ");
}
