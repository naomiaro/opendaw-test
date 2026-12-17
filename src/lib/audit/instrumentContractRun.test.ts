import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContractRow } from "./instrumentContractRows";
import { CONTRACT_ROWS, SceneCache } from "./instrumentContractRows";
import {
  buildSummary, countsAttribute, renderWithinDeadline, SCENE_DEADLINE_BASE_MS, SCENE_DEADLINE_PER_SECOND_MS,
  sceneDeadlineMs, gateFirst, GATED_ERROR, overridesText, runContractRows, summaryFileName, tally,
} from "./instrumentContractRun";
import type { InstrumentId, Scene, StereoRender } from "./instrumentContractTypes";

const scene = (instrument: InstrumentId, tag: number, overrides: Scene["overrides"] = []): Scene => ({
  instrument, notes: [], bpm: 120 + tag, baseFrequency: 440, overrides, seconds: 1, variant: "main",
});

const render = (scene: Scene): StereoRender => ({ left: new Float32Array([scene.bpm]), right: new Float32Array([scene.bpm]), rate: 48000 });

function row(id: string, instrument: InstrumentId, opts: Partial<ContractRow> & { status?: ContractRow["expected"]; throws?: string } = {}): ContractRow {
  return {
    id, instrument, check: opts.check ?? "onset", claim: id, authority: { kind: "source", where: "x" },
    expected: opts.expected ?? "as-source", scenes: opts.scenes ?? [scene(instrument, 0)],
    gate: opts.gate,
    judge: () => {
      if (opts.throws !== undefined) throw new Error(opts.throws);
      return { status: opts.status ?? "as-source", figure: `${id} figure`, values: { v: 1 } };
    },
  };
}

describe("gateFirst", () => {
  it("moves each instrument's gate row before that instrument's first row, the rest in order", () => {
    const rows = [row("onset-nano", "nano"), row("idle-neon", "neon", { gate: true }), row("pitch-nano", "nano"),
      row("idle-nano", "nano", { gate: true }), row("onset-neon", "neon")];
    expect(gateFirst(rows).map((r) => r.id)).toEqual(["idle-nano", "onset-nano", "idle-neon", "pitch-nano", "onset-neon"]);
  });

  it("refuses two gate rows for one instrument", () => {
    expect(() => gateFirst([row("a", "nano", { gate: true }), row("b", "nano", { gate: true })])).toThrow(/two gate rows/);
  });

  it("leaves the real rows' order unchanged: each instrument's gate row already comes first", () => {
    expect(gateFirst(CONTRACT_ROWS).map((r) => r.id)).toEqual(CONTRACT_ROWS.map((r) => r.id));
    expect(CONTRACT_ROWS.filter((r) => r.gate === true).length).toBeGreaterThan(0);
  });
});

describe("runContractRows", () => {
  const renderAsync = async (s: Scene) => render(s);

  it("marks a row OK when its status is the expected one, not OK otherwise", async () => {
    const out = await runContractRows([row("a", "nano"), row("b", "nano", { status: "differs" })], renderAsync, 48000);
    expect(out.map((r) => [r.id, r.status, r.ok, r.error])).toEqual([["a", "as-source", true, null], ["b", "differs", false, null]]);
    expect(tally(out)).toEqual({ ok: 1, notOk: 1, errored: 0 });
  });

  it("a thrown judge marks only its row errored and the run goes on", async () => {
    const out = await runContractRows([row("a", "nano", { throws: "boom" }), row("b", "nano")], renderAsync, 48000);
    expect(out[0]).toMatchObject({ status: null, ok: false, error: "boom" });
    expect(out[1]).toMatchObject({ status: "as-source", ok: true });
  });

  it("a thrown render marks only its row errored", async () => {
    const failing = async (s: Scene) => {
      if (s.bpm === 121) throw new TypeError("render failed");
      return render(s);
    };
    const out = await runContractRows([row("a", "nano", { scenes: [scene("nano", 1)] }), row("b", "nano")], failing, 48000);
    expect(out[0].error).toBe("TypeError: render failed");
    expect(out[1].ok).toBe(true);
  });

  it("a gate row not OK stops that instrument's later rows without rendering; other instruments run", async () => {
    const rendered: number[] = [];
    const counting = async (s: Scene) => { rendered.push(s.bpm); return render(s); };
    const rows = [
      row("idle-nano", "nano", { gate: true, status: "differs", scenes: [scene("nano", 1)] }),
      row("onset-nano", "nano", { scenes: [scene("nano", 2)] }),
      row("onset-neon", "neon", { scenes: [scene("neon", 3)] }),
    ];
    const out = await runContractRows(rows, counting, 48000);
    expect(rendered).toEqual([121, 123]);
    expect(out[1]).toMatchObject({ id: "onset-nano", status: null, ok: false, error: GATED_ERROR });
    expect(out[1].figure).toMatch(/idle-nano read differs/);
    expect(out[2].ok).toBe(true);
    expect(tally(out)).toEqual({ ok: 1, notOk: 1, errored: 1 });
  });

  it("passes Cubed's real gate on a hum under its idle floor, so its later rows run", async () => {
    const cubedRows = CONTRACT_ROWS.filter((r) => r.instrument === "cubed" && (r.check === "idle" || r.check === "determinism"));
    const hum = async (s: Scene): Promise<StereoRender> => {
      const frames = Math.floor(s.seconds * 48000);
      const left = new Float32Array(frames);
      for (let i = 0; i < frames; i++) left[i] = 10 ** (-88.69 / 20) * Math.sin((2 * Math.PI * 65.4 * i) / 48000);
      return { left, right: Float32Array.from(left), rate: 48000 };
    };
    const out = await runContractRows(cubedRows, hum, 48000);
    expect(out.map((r) => [r.id, r.ok])).toEqual([["idle-cubed", true], ["determinism-cubed", false]]);
    // determinism ran (the hum alone is under its level floor) rather than being stopped by the gate
    expect(out[1].error).toMatch(/^LevelFloorError/);
    expect(out[1].error).not.toBe(GATED_ERROR);
  });

  it("an errored gate row stops its instrument too", async () => {
    const out = await runContractRows([row("onset-nano", "nano"), row("idle-nano", "nano", { gate: true, throws: "no" })], renderAsync, 48000);
    expect(out.map((r) => r.id)).toEqual(["idle-nano", "onset-nano"]);
    expect(out[1].error).toBe(GATED_ERROR);
  });

  it("passes the renders in scene order and the rate to the judge, and records each scene's overrides", async () => {
    let seen: number[] = [];
    let seenRate = 0;
    const o = { path: "drift", value: 0, reason: "r" };
    const r: ContractRow = {
      ...row("a", "nano", { scenes: [scene("nano", 1, [o]), scene("nano", 2)] }),
      judge: async (renders, rate) => {
        seen = renders.map((x) => x.left[0]);
        seenRate = rate;
        return { status: "as-source", figure: "", values: {} };
      },
    };
    const out = await runContractRows([r], renderAsync, 44100);
    expect(seen).toEqual([121, 122]);
    expect(seenRate).toBe(44100);
    expect(out[0].overrides).toEqual([[o], []]);
    expect(overridesText(out[0].overrides)).toBe("drift=0 | none");
  });

  it("calls the hooks: onStart per rendered row, onRecord after every row", async () => {
    const started: string[] = [];
    const lengths: number[] = [];
    await runContractRows(
      [row("idle-nano", "nano", { gate: true, status: "differs" }), row("b", "nano")], renderAsync, 48000,
      { onStart: (r) => started.push(r.id), onRecord: (records) => lengths.push(records.length) },
    );
    expect(started).toEqual(["idle-nano"]);
    expect(lengths).toEqual([1, 2]);
  });

  it("calls onDone after every row, a gated and an errored one included", async () => {
    const done: string[] = [];
    await runContractRows(
      [row("idle-nano", "nano", { gate: true, status: "differs" }), row("b", "nano"), row("c", "neon", { throws: "x" })],
      renderAsync, 48000, { onDone: (r) => done.push(r.id) },
    );
    expect(done).toEqual(["idle-nano", "b", "c"]);
  });
});

describe("summary", () => {
  it("has the agreed shape", async () => {
    const rows = await runContractRows([row("a", "nano"), row("b", "nano", { throws: "x" })], async (s) => render(s), 48000);
    const summary = buildSummary({
      runToken: 7, sdkVersion: "0.1.8", rate: 48000, instrument: "nano", check: null, elapsedMs: 5, userAgent: "ua", rows,
    });
    expect(summary).toMatchObject({
      schemaVersion: 1, runToken: 7, sdkVersion: "0.1.8", rate: 48000,
      filters: { instrument: "nano", check: "all", gateAdded: false },
      elapsedMs: 5, counts: { ok: 1, notOk: 0, errored: 1 },
    });
    expect(Object.keys(summary.rows[0]).sort()).toEqual(
      ["check", "error", "expected", "figure", "id", "instrument", "ok", "overrides", "renderMs", "status", "values"],
    );
    expect(countsAttribute(summary.counts)).toBe("1,0,1");
    expect(summaryFileName(7)).toBe("instrument-contract-summary-7.json");
    const filtered = buildSummary({
      runToken: 8, sdkVersion: "0.1.8", rate: 48000, instrument: null, check: "onset", elapsedMs: 5, userAgent: "ua", rows,
    });
    expect(filtered.filters).toEqual({ instrument: "all", check: "onset", gateAdded: true });
  });
});

describe("render deadline", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("grows with the scene's length", () => {
    expect(sceneDeadlineMs({ ...scene("nano", 1), seconds: 28 })).toBe(SCENE_DEADLINE_BASE_MS + 28 * SCENE_DEADLINE_PER_SECOND_MS);
  });

  it("refuses a hidden page without rendering", async () => {
    let rendered = false;
    const r = renderWithinDeadline(scene("nano", 1), async () => { rendered = true; return render(scene("nano", 1)); }, () => false);
    await expect(r).rejects.toThrow(/document is hidden/);
    expect(rendered).toBe(false);
  });

  it("errors the hung row and the rows sharing its scene, and the run goes on", async () => {
    const hung = scene("nano", 1), other = scene("nano", 2);
    const rows = [row("a", "nano"), row("b", "nano"), row("c", "nano")];
    rows[0] = { ...rows[0], scenes: [hung] };
    rows[1] = { ...rows[1], scenes: [hung] };
    rows[2] = { ...rows[2], scenes: [other] };
    const cache = new SceneCache();
    const running = runContractRows(
      rows,
      (s) => cache.get(s, () => renderWithinDeadline(s, () => (s === hung ? new Promise<never>(() => {}) : Promise.resolve(render(s))))),
      48000,
    );
    await vi.advanceTimersByTimeAsync(sceneDeadlineMs(hung));
    const out = await running;
    const seconds = sceneDeadlineMs(hung) / 1000;
    expect(out.map((r) => r.error)).toEqual([`DeadlineError: render timed out after ${seconds}s`, `DeadlineError: render timed out after ${seconds}s`, null]);
    expect(out[2].ok).toBe(true);
  });
});
