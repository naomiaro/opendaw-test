// Verdict of `engine-sleep-is-playing-debug-demo.html` (debug/2026-12-18-engine-sleep-is-playing/note.md).
// Plain Node must load this file: no SDK value imports.

export type StepId =
  | "playing" | "stop" | "sleep-while-stopped" | "sleep" | "toggle-1" | "toggle-2" | "toggle-3" | "play"
  | "sleep-2" | "wake" | "overload" | "play-again" | "overload-wake";

/** One step: an action, then a window whose second half and end are read. */
export interface StepRead {
  readonly step: StepId;
  /** `engine.isPlaying` right after the call, in the same task */
  readonly atOnce: boolean;
  /** `engine.isPlaying` at the window's end */
  readonly settled: boolean;
  /** pulses the position moved in the second half of the window */
  readonly moved: number;
  /** output RMS at the window's end, the engine's main output before the speakers */
  readonly rms: number;
  /** what a play/stop button that follows `isPlaying` called in this step */
  readonly called: "play" | "stop" | null;
}

export const SILENT_RMS = 1e-5;
export const SOUND_RMS = 1e-3;

/** The transport really runs: the position moves and there is sound. */
export const runs = (read: StepRead): boolean => read.moved > 0 && read.rms > SOUND_RMS;
/** The transport really stands: the position does not move and there is no sound. */
export const stands = (read: StepRead): boolean => read.moved === 0 && read.rms < SILENT_RMS;

export type Verdict = "BUG PRESENT" | "FIXED" | "INCONCLUSIVE";

/**
 * BUG PRESENT: after `sleep()` and after `handleCpuOverload()` the transport stands while `isPlaying` settles on true,
 * and the button calls stop three times without starting playback. FIXED: it settles on false both times and the
 * button's first press plays. `wake` (right after `sleep-2`, no stop called in between) is reported, not judged:
 * false there says that the stop of `sleep()` itself had reached the engine and only its report was old. `overload-wake`,
 * reported too, is the workaround: `wake()` in the same task as the overload. The controls: playing, a plain stop, a sleep while stopped, and `play()` waking the engine.
 */
export function judge(reads: ReadonlyMap<StepId, StepRead>): { verdict: Verdict; reason: string } {
  const of = (step: StepId): StepRead => {
    const read = reads.get(step);
    if (read === undefined) throw new Error(`step "${step}" was not read`);
    return read;
  };
  const broken: string[] = [];
  for (const step of ["playing", "play", "play-again"] as const) {
    if (!runs(of(step)) || !of(step).settled) broken.push(`"${step}" does not play`);
  }
  for (const step of ["stop", "sleep-while-stopped"] as const) {
    if (!stands(of(step)) || of(step).settled) broken.push(`"${step}" does not read as stopped`);
  }
  const slept = [of("sleep"), of("overload")];
  if (!slept.every(stands)) broken.push("a sleeping engine still runs");
  if (broken.length > 0) return { verdict: "INCONCLUSIVE", reason: `control: ${broken.join("; ")}` };

  const presses = [of("toggle-1"), of("toggle-2"), of("toggle-3")];
  if (slept.every((read) => read.settled) && presses.every((read) => read.called === "stop" && stands(read) && read.settled)) {
    return { verdict: "BUG PRESENT", reason: "a sleeping engine reports isPlaying true, and a play/stop button that follows it calls stop every time and never wakes it" };
  }
  if (slept.every((read) => !read.settled) && presses[0].called === "play" && runs(presses[0])) {
    return { verdict: "FIXED", reason: "a sleeping engine reports isPlaying false, and a play/stop button that follows it plays on the first press" };
  }
  return { verdict: "INCONCLUSIVE", reason: "the sleeping engine reads neither way" };
}
