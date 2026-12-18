/** Does a running Tubular follow a change of the project's A4? Reads and judgement of tubular-live-tuning-debug-demo. */

export const A4_BASE_HZ = 440;
export const A4_RAISED_HZ = 466.16;
/** What A4 440 → 466.16 Hz asks of an instrument that follows it */
export const EXPECTED_SHIFT_ST = 12 * Math.log2(A4_RAISED_HZ / A4_BASE_HZ);
export const SHIFT_TOLERANCE_ST = 0.05;

/** Before the change, after it, and with A4 set back */
export const PASSES = ["base", "raised", "restored"] as const;
export type Pass = (typeof PASSES)[number];

/**
 * vaporisateur: the control, created before the change. tubular: created before the change.
 * tubularLate: a second Tubular, created after A4 was raised, so it has no "base" read.
 */
export interface TuningReads {
  vaporisateur: Readonly<Record<Pass, number>>;
  tubular: Readonly<Record<Pass, number>>;
  tubularLate: Readonly<Record<"raised" | "restored", number>>;
}

export type TuningVerdict = "BUG PRESENT" | "FIXED" | "INCONCLUSIVE";
export interface TuningJudgement {
  verdict: TuningVerdict;
  reason: string;
  /** Semitones against the same instrument type's "base" read */
  shifts: { vaporisateur: [number, number]; tubular: [number, number]; tubularLate: [number, number] };
}

const near = (value: number, expected: number): boolean => Math.abs(value - expected) <= SHIFT_TOLERANCE_ST;

/**
 * BUG PRESENT needs the whole signature: the control follows both changes, the Tubular that existed before keeps its
 * pitch through both, and the one created at the raised A4 sounds raised and stays so when A4 goes back. FIXED: both
 * Tubulars follow both changes. Anything else, a control that does not follow included, is INCONCLUSIVE.
 */
export function judgeTubularTuning(reads: TuningReads): TuningJudgement {
  const against = (hz: number, base: number) => 12 * Math.log2(hz / base);
  const { vaporisateur: v, tubular: t, tubularLate: l } = reads;
  const shifts: TuningJudgement["shifts"] = {
    vaporisateur: [against(v.raised, v.base), against(v.restored, v.base)],
    tubular: [against(t.raised, t.base), against(t.restored, t.base)],
    tubularLate: [against(l.raised, t.base), against(l.restored, t.base)],
  };
  const is = ([raised, restored]: [number, number], up: number, back: number) => near(raised, up) && near(restored, back);
  const up = EXPECTED_SHIFT_ST;
  if (!is(shifts.vaporisateur, up, 0)) {
    return { verdict: "INCONCLUSIVE", reason: "the control (Vaporisateur) does not follow A4 up and back", shifts };
  }
  if (is(shifts.tubular, up, 0) && is(shifts.tubularLate, up, 0)) {
    return { verdict: "FIXED", reason: "both Tubulars follow A4 up and back, as the control does", shifts };
  }
  if (is(shifts.tubular, 0, 0) && is(shifts.tubularLate, up, up)) {
    return { verdict: "BUG PRESENT", reason: "each Tubular keeps the A4 it was created with; the control follows both changes", shifts };
  }
  return { verdict: "INCONCLUSIVE", reason: "the control follows A4, the Tubulars read neither way", shifts };
}
