// Readers and verdict of `dsp-load-clock-restart-debug-demo.html`
// (debug/2026-12-15-dsp-load-clock-restart/note.md). Plain Node must load this file: no SDK value imports.

/** The SDK sleeps the engine after this many over-budget blocks in a row (`EngineWorklet.ts` `#updateCpuLoad`). */
export const OVERLOAD_RUN = 30;
/** Blocks run one after another on one thread, so their sum cannot pass the wall time they ran in. */
export const SUM_TOLERANCE = 1.05;
/** Longest block a quiet machine is allowed in a clean window: a start-up spike, not a clock jump. */
export const CLEAN_MAX_MS = 100;
/** A window with fewer of its expected blocks than this has not been read. */
export const MIN_COVERAGE = 0.8;

export interface BlockStats {
  readonly wallMs: number;
  readonly blocks: number;
  /** blocks read / blocks the audio clock rendered while measuring was on */
  readonly coverage: number;
  readonly overBudget: number;
  /** longest run of consecutive over-budget blocks, in the order the SDK reads them */
  readonly longestRun: number;
  readonly maxMs: number;
  readonly sumMs: number;
  readonly medianMs: number;
}

/** `measuredMs`: the part of the window with the preference on, where blocks are expected. */
export function blockStats(blocks: readonly number[], wallMs: number, budgetMs: number, measuredMs = wallMs): BlockStats {
  let overBudget = 0, run = 0, longestRun = 0, maxMs = 0, sumMs = 0;
  for (const ms of blocks) {
    sumMs += ms;
    maxMs = Math.max(maxMs, ms);
    if (ms >= budgetMs) { overBudget++; run++; longestRun = Math.max(longestRun, run); } else run = 0;
  }
  const sorted = [...blocks].sort((a, b) => a - b);
  return {
    wallMs, blocks: blocks.length, coverage: blocks.length / (measuredMs / budgetMs), overBudget, longestRun, maxMs, sumMs,
    medianMs: sorted.length === 0 ? 0 : sorted[sorted.length >> 1],
  };
}

export type WindowKind = "impossible" | "clean" | "unclear";

/** impossible: the blocks add up to more time than passed. clean: they do not, and none is long. */
export function windowKind(stats: BlockStats): WindowKind {
  if (stats.sumMs > stats.wallMs * SUM_TOLERANCE) return "impossible";
  return stats.blocks > 0 && stats.maxMs < CLEAN_MAX_MS ? "clean" : "unclear";
}

/** Clean, fully read, and no block over budget: the test project fills a few percent of one. */
export const isNormal = (stats: BlockStats): boolean =>
  windowKind(stats) === "clean" && stats.coverage >= MIN_COVERAGE && stats.overBudget === 0;

/** One writer of the shared slot: worker clocks differ by their start, so `slot - now` names the writer. */
export interface ClockSeen { readonly offsetMs: number; readonly firstAt: number; lastAt: number }

const SAME_CLOCK_MS = 10;

/** Files one read of the slot under the clock that wrote it. 0 is the SDK's "no clock". */
export function fileSlotRead(clocks: ClockSeen[], slot: number, now: number): void {
  if (slot === 0) return;
  const offsetMs = slot - now;
  const known = clocks.find((clock) => Math.abs(clock.offsetMs - offsetMs) < SAME_CLOCK_MS);
  if (known === undefined) clocks.push({ offsetMs, firstAt: now, lastAt: now });
  else known.lastAt = now;
}

/** How long after `releasedAt` a clock that ran before it still wrote; null when none ran before it. */
export function lingerMs(clocks: readonly ClockSeen[], releasedAt: number): number | null {
  const old = clocks.filter((clock) => clock.firstAt < releasedAt);
  return old.length === 0 ? null : Math.max(0, Math.max(...old.map((clock) => clock.lastAt)) - releasedAt);
}

export type ArmKind = "left-on" | "overload" | "toggle" | "toggle-long-off" | "engine-gap" | "toggle-leased" | "toggle-burst"
  | "probe-short-off" | "probe-long-off";

export interface ArmResult {
  readonly arm: ArmKind;
  readonly before: BlockStats;
  readonly after: BlockStats;
  /** the last stretch of the arm, once the effect has had time to pass */
  readonly recovery: BlockStats;
  readonly overloadCalls: number;
}

export type Verdict = "BUG PRESENT" | "FIXED" | "INCONCLUSIVE";

/**
 * BUG PRESENT needs the whole signature in a `toggle` or `engine-gap` arm: normal blocks before, blocks that add up
 * to more time than passed right after, normal blocks again at the end. `toggle-long-off` and `toggle-burst` are
 * reported, not judged: they say why and how bad. A browser that stops a terminated worker at once reads FIXED on an
 * unfixed SDK, so only a run in a browser that has read BUG PRESENT (Chrome) says the SDK changed.
 */
export function judge(arms: readonly ArmResult[]): { verdict: Verdict; reason: string } {
  const of = (kind: ArmKind) => arms.filter(({ arm }) => arm === kind);
  const broken: string[] = [];
  const [leftOn] = of("left-on"), [overload] = of("overload"), [leased] = of("toggle-leased");
  if (leftOn === undefined || !isNormal(leftOn.after)) broken.push("the preference left on does not read normal");
  if (overload === undefined || windowKind(overload.after) !== "clean" || overload.after.longestRun < OVERLOAD_RUN || overload.overloadCalls === 0) {
    broken.push("a real overload does not read as one");
  }
  if (leased === undefined || !isNormal(leased.after)) broken.push("the toggle with a lease still held does not read clean");
  if (broken.length > 0) return { verdict: "INCONCLUSIVE", reason: `control: ${broken.join("; ")}` };

  const restarts = [...of("toggle"), ...of("engine-gap")];
  if (of("toggle").length === 0 || of("engine-gap").length === 0) return { verdict: "INCONCLUSIVE", reason: "a restart arm did not run" };
  const framed = restarts.filter((arm) => isNormal(arm.before) && isNormal(arm.recovery));
  const hit = framed.filter((arm) => windowKind(arm.after) === "impossible");
  if (hit.length > 0) {
    return { verdict: "BUG PRESENT", reason: `${hit.length} of ${restarts.length} clock restarts read blocks that add up to more time than passed, with normal blocks before and after` };
  }
  if (framed.length === restarts.length && restarts.every((arm) => isNormal(arm.after))) {
    return { verdict: "FIXED", reason: `all ${restarts.length} clock restarts read clean` };
  }
  return { verdict: "INCONCLUSIVE", reason: `the restarts read neither way (${framed.length} of ${restarts.length} framed by normal blocks)` };
}

/**
 * The `?probe=long-off` mode (debug/2026-12-21-cpuload-stale-clock-after-long-off/note.md). The clock writes
 * epoch time into one slot. A slot that keeps an old time while the preference is off is stale when it comes back on, and
 * a block that starts on the stale value before the clock's first write measures about that long (openDAW#652: the worker
 * was terminated and went on writing for two seconds, past the main thread's 0). A clock that pauses leaves 0, "no clock".
 */
export interface ProbeReading {
  readonly offMs: number;
  /** epoch now minus the slot, read just before the preference goes back on; null when the slot held 0 (no clock) */
  readonly slotAgeMs: number | null;
  /** from the preference going back on to the slot's first change; null when it did not change within the wait: no clock came back */
  readonly firstWriteMs: number | null;
  /** the longest block in the window after the toggle */
  readonly afterMaxMs: number;
  /** the share of that window's blocks that were measured: with none, no block was long because none was read */
  readonly afterCoverage: number;
}

/** A slot older than this is stale, not the old worker still writing. */
export const STALE_SLOT_MS = 1000;
/** A block within this fraction of the slot's age is the stale start, not a real stall. */
export const STALE_MATCH = 0.2;

export const blockMatchesStaleSlot = (reading: ProbeReading): boolean =>
  reading.slotAgeMs !== null && reading.slotAgeMs >= STALE_SLOT_MS
  && Math.abs(reading.afterMaxMs - reading.slotAgeMs) <= reading.slotAgeMs * STALE_MATCH;

export type ProbeVerdict = "STALE BLOCK" | "STALE SLOT ONLY" | "SLOT FRESH" | "INCONCLUSIVE";

/**
 * STALE BLOCK: at least one long arm read a block of about its stale slot's age. STALE SLOT ONLY: at least one long arm's slot
 * was stale, no block matched (the race never went that way). SLOT FRESH: no long arm's slot was stale, and no block was long.
 * The controls: the short arm's slot is not stale and its blocks are short, the clock writes again after every toggle and the
 * engine measures its blocks again.
 */
export function judgeProbe(short: readonly ProbeReading[], long: readonly ProbeReading[]): { verdict: ProbeVerdict; reason: string } {
  const broken: string[] = [];
  if (short.length === 0 || long.length === 0) return { verdict: "INCONCLUSIVE", reason: "a probe arm did not run" };
  if (short.some((r) => (r.slotAgeMs !== null && r.slotAgeMs >= STALE_SLOT_MS) || r.afterMaxMs >= CLEAN_MAX_MS)) {
    broken.push("the short-off control read a stale slot or a long block");
  }
  if ([...short, ...long].some((r) => r.firstWriteMs === null)) broken.push("the clock did not write again after a toggle");
  if ([...short, ...long].some((r) => !(r.afterCoverage >= MIN_COVERAGE))) broken.push("the engine measured too few blocks after a toggle");
  if (broken.length > 0) return { verdict: "INCONCLUSIVE", reason: `control: ${broken.join("; ")}` };
  const hits = long.filter(blockMatchesStaleSlot);
  const ages = long.map((r) => Math.round(r.slotAgeMs ?? 0)).join(", ");
  if (hits.length > 0) {
    return { verdict: "STALE BLOCK", reason: `${hits.length} of ${long.length} long arms read a block of the slot's age (slot ${ages} ms old)` };
  }
  const unexplained = long.filter((r) => r.afterMaxMs >= CLEAN_MAX_MS);
  if (unexplained.length > 0) return { verdict: "INCONCLUSIVE", reason: `${unexplained.length} of ${long.length} long arms read a long block that is not the slot's age` };
  const stale = long.filter((r) => r.slotAgeMs !== null && r.slotAgeMs >= STALE_SLOT_MS).length;
  if (stale > 0) return { verdict: "STALE SLOT ONLY", reason: `the slot was stale on ${stale} of ${long.length} long arms (${ages} ms) and no block matched` };
  const cleared = long.filter((r) => r.slotAgeMs === null).length;
  return { verdict: "SLOT FRESH", reason: `no slot was stale on ${long.length} long arms (${cleared} at 0, no clock) and no block was long` };
}
