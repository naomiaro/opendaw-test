import { describe, expect, it } from "vitest";
import { PPQN_QUARTER, QUANTUM_FRAMES } from "../modulationGrid";
import { MotionFloorError } from "../modulationJudges";
import type { TransportRender } from "../modulationTransport";
import type { ModelProbe } from "./fit";
import { laneValueAt, LFO_RATE_PULSES, lfoRaw, LFO_SHAPE } from "./model";
import { marksOf, RATES, renderOfStems, renderRowOf, synthFromPulse, synthStem } from "./testSynth";
import {
  describeOff, LOCATE_PULSE, LOOP, MACRO, MACRO_SETTLE_QUANTA, MARKER_REPEAT, measuredTickSpacing, PASSES, passFrames, RUNS, STOP_PLAY,
  TEMPO, tempoFrameOf, tempoModel, tempoPulseOf, tempoTicks, TRANSPORT_ROWS,
} from "./transport";
import type { ModRender } from "./types";

const IDS = [
  "runs-while-stopped", "macro-holds-while-stopped", "realign-on-stop-play", "realign-on-locate-playing", "realign-on-locate-paused",
  "realign-at-loop-jump", "loop-does-not-rephase-sync", "loop-does-not-rephase-free", "loop-via-marker-repeat", "sync-under-tempo-automation",
];

const row = (id: string) => renderRowOf(TRANSPORT_ROWS, id);
const TEMPO_FROM_TEST = 187.5;

/**
 * A script render from the textbook model. "anchors": every play, stop and locate lands the phase on the position
 * arrived at (a stop on 0), and a stopped transport runs on from there; "never": one turn from 0 that no op moves (a
 * modulator that keeps its phase whatever the transport does).
 */
function synthScript(spec: ModRender, rate: number, mode: "anchors" | "never"): TransportRender {
  const marks: TransportRender["marks"] = [];
  const segments: { anchor: number; frames: number }[] = [];
  let open: { anchor: number; frames: number } | null = null;
  let frame = 0;
  let position = 0;
  let playing = false;
  for (const step of spec.script!) {
    marks.push({ op: step.op, frame });
    if (step.op === "step") {
      if (open === null) segments.push((open = { anchor: mode === "anchors" ? position : 0, frames: 0 }));
      open.frames += step.frames;
      frame += step.frames;
      if (playing) position += step.frames * spec.scene.bpm * PPQN_QUARTER / (60 * rate);
      continue;
    }
    if (step.op === "play") playing = true;
    if (step.op === "stop") { playing = false; position = 0; }
    if (step.op === "setPosition") position = step.pulse;
    if (mode === "anchors") open = null;
  }
  const stems = (spec.probes as ModelProbe[]).map((probe) => {
    const out = new Float32Array(frame);
    let at = 0;
    for (const { anchor, frames } of segments) {
      out.set(synthStem({ ...spec, script: undefined, startPulse: anchor }, probe, rate, frames), at);
      at += frames;
    }
    return out;
  });
  return renderOfStems(stems, marks);
}

describe("TRANSPORT_ROWS", () => {
  it("lists the rows in order, in the transport family, each quoting the manual or citing source", () => {
    expect(TRANSPORT_ROWS.map((candidate) => candidate.id)).toEqual(IDS);
    for (const candidate of TRANSPORT_ROWS) {
      expect(candidate.family).toBe("transport");
      expect(candidate.expected).toBe(candidate.authority === "manual" ? "as-claimed" : "as-source");
      if (candidate.authority === "manual") expect(candidate.claim).toMatch(/^manual §\d+: ".+"/);
      else expect(candidate.claim).toMatch(/^source: \S+:\d+/);
    }
  });

  it("steps whole quanta only", () => {
    for (const candidate of TRANSPORT_ROWS) {
      for (const spec of row(candidate.id).renders) {
        for (const step of spec.script ?? []) if (step.op === "step") expect(step.frames % QUANTUM_FRAMES).toBe(0);
      }
    }
  });
});

describe("script rows", () => {
  const scripts: Record<string, number> = { "realign-on-stop-play": 0, "realign-on-locate-playing": 0, "realign-on-locate-paused": 0 };
  for (const id of Object.keys(scripts)) {
    describe(id, () => {
      for (const rate of RATES) {
        it(`reads as-claimed when every op re-aligns, at ${rate} Hz`, () => {
          const target = row(id);
          const verdict = target.judge([synthScript(target.renders[0], rate, "anchors")], { rate });
          expect(verdict.status, verdict.figure).toBe("as-claimed");
        });
        it(`differs when the modulators keep their phase through the ops, at ${rate} Hz`, () => {
          const target = row(id);
          const verdict = target.judge([synthScript(target.renders[0], rate, "never")], { rate });
          expect(verdict.status, verdict.figure).toBe("differs");
          // each probe on its own: the sync and the free LFO are both off the position's phase
          expect(verdict.values).toBeDefined();
          expect(verdict.figure).toMatch(/A differs/);
          expect(verdict.figure).toMatch(/B differs/);
        });
      }
    });
  }

  it("puts the locate target half a turn into A's cycle", () => {
    expect((LOCATE_PULSE / LFO_RATE_PULSES[6]) % 1).toBe(0.5);
  });

  it("resumes realign-on-stop-play from the rewound position 0 without a locate (a locate would re-align by itself)", () => {
    expect(STOP_PLAY.script!.some((step) => step.op === "setPosition")).toBe(false);
  });
});

describe("runs-while-stopped", () => {
  const target = row("runs-while-stopped");
  for (const rate of RATES) {
    it(`reads as-claimed when both keep moving after the stop, at ${rate} Hz`, () => {
      const verdict = target.judge([synthScript(RUNS, rate, "anchors")], { rate });
      expect(verdict.status, verdict.figure).toBe("as-claimed");
    });
    it(`differs when the modulators stand still once stopped, at ${rate} Hz`, () => {
      const moving = synthScript(RUNS, rate, "anchors");
      const stop = moving.marks.find((mark) => mark.op === "stop")!.frame;
      const still = renderOfStems([0, 2].map((channel) => {
        const stem = moving.channels[channel].slice();
        stem.fill(stem[stop - 1], stop);
        return stem;
      }), moving.marks);
      const verdict = target.judge([still], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
    });
  }
  it("throws MotionFloorError when the probe does not move while playing (the path is not proven)", () => {
    const frames = RUNS.script!.reduce((sum, step) => sum + (step.op === "step" ? step.frames : 0), 0);
    const flat = renderOfStems([new Float32Array(frames).fill(0.5), new Float32Array(frames).fill(0.5)], synthScript(RUNS, 48000, "anchors").marks);
    expect(() => target.judge([flat], { rate: 48000 })).toThrow(MotionFloorError);
  });
});

describe("macro-holds-while-stopped", () => {
  const target = row("macro-holds-while-stopped");
  const lane = MACRO.scene.lanes![0].points;
  const value = (pulse: number) => 0.5 + 0.4 * (2 * laneValueAt(lane, pulse) - 1);
  const render = (rate: number, stoppedMoves: boolean): TransportRender => {
    const marks = marksOf(MACRO);
    const stop = marks.find((mark) => mark.op === "stop")!.frame;
    const frames = MACRO.script!.reduce((sum, step) => sum + (step.op === "step" ? step.frames : 0), 0);
    const playing = synthFromPulse(rate, MACRO.scene.bpm, frames, value);
    const stem = stoppedMoves ? playing : playing.slice();
    if (!stoppedMoves) stem.fill(Math.fround(value(0)), stop + QUANTUM_FRAMES);
    return renderOfStems([stem], marks);
  };
  for (const rate of RATES) {
    it(`reads as-claimed when A holds after the stop, at ${rate} Hz`, () => {
      const verdict = target.judge([render(rate, false)], { rate });
      expect(verdict.status, verdict.figure).toBe("as-claimed");
    });
    it(`differs when the Macro keeps following its lane on a running clock, at ${rate} Hz`, () => {
      const verdict = target.judge([render(rate, true)], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
    });
  }
  for (const rate of RATES) {
    it(`differs when A goes silent on the stop (still, but not at the stopped position's value), at ${rate} Hz`, () => {
      const rendered = render(rate, false);
      const stop = rendered.marks.find((mark) => mark.op === "stop")!.frame;
      for (const channel of rendered.channels) channel.fill(0, stop + QUANTUM_FRAMES);
      const verdict = target.judge([rendered], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
      expect(verdict.figure).toMatch(/at the stopped position's value differs/);
    });
    it(`differs when A holds the value it had at the stop instead of the stopped position's, at ${rate} Hz`, () => {
      const rendered = render(rate, false);
      const stop = rendered.marks.find((mark) => mark.op === "stop")!.frame;
      for (const channel of rendered.channels) channel.fill(channel[stop - 1], stop + QUANTUM_FRAMES);
      expect(target.judge([rendered], { rate }).status).toBe("differs");
    });
  }
  it("leaves out fewer quanta than it judges", () => {
    expect(MACRO_SETTLE_QUANTA * QUANTUM_FRAMES).toBeLessThan((MACRO.script!.at(-1) as { frames: number }).frames / 4);
  });
});

describe("loop and marker rows", () => {
  /** Each pass the first again (re-aligned at every wrap), or one turn on from 0 across all passes (free-running) */
  const passes = (spec: ModRender, rate: number, mode: "repeat" | "drift"): TransportRender => {
    const frames = passFrames(rate);
    return renderOfStems((spec.probes as ModelProbe[]).map((probe) => {
      if (mode === "drift") return synthStem(spec, probe, rate, PASSES * frames);
      const pass = synthStem(spec, probe, rate, frames);
      const out = new Float32Array(PASSES * frames);
      for (let k = 0; k < PASSES; k++) out.set(pass, k * frames);
      return out;
    }));
  };

  it("makes a pass a whole number of quanta at both rates", () => {
    for (const rate of RATES) expect(passFrames(rate) % QUANTUM_FRAMES).toBe(0);
  });

  for (const rate of RATES) {
    for (const [id, spec] of [["realign-at-loop-jump", LOOP], ["loop-via-marker-repeat", MARKER_REPEAT]] as const) {
      it(`${id} holds on repeated passes and differs on drifting ones at ${rate} Hz`, () => {
        const target = row(id);
        expect(target.judge([passes(spec, rate, "repeat")], { rate }).status).toBe(target.expected);
        const drift = target.judge([passes(spec, rate, "drift")], { rate });
        expect(drift.status, drift.figure).toBe("differs");
      });
    }
    for (const [id, probe] of [["loop-does-not-rephase-sync", "A"], ["loop-does-not-rephase-free", "B"]] as const) {
      it(`${id} holds on drifting passes of ${probe} and differs on repeated ones at ${rate} Hz`, () => {
        const target = row(id);
        const drift = target.judge([passes(LOOP, rate, "drift")], { rate });
        expect(drift.status, drift.figure).toBe("as-claimed");
        expect(target.judge([passes(LOOP, rate, "repeat")], { rate }).status).toBe("differs");
      });
    }
  }

  it("realign-at-loop-jump differs at 48 kHz on one float ulp past the tolerance in pass 3", () => {
    const render = passes(LOOP, 48000, "repeat");
    const at = 2 * passFrames(48000) + 30000;
    for (const channel of [0, 1]) render.channels[channel][at] += 1e-5;
    expect(row("realign-at-loop-jump").judge([render], { rate: 48000 }).status).toBe("differs");
  });

  it("leaves out only the first quantum of each pass at 44.1 kHz, and nothing at 48 kHz", () => {
    // a pre-wrap value held through the first quantum is allowed at 44.1 kHz, not at 48 kHz
    for (const rate of RATES) {
      const render = passes(LOOP, rate, "repeat");
      const frames = passFrames(rate);
      for (const channel of [0, 1]) render.channels[channel].fill(0.123, frames, frames + QUANTUM_FRAMES);
      expect(row("realign-at-loop-jump").judge([render], { rate }).status).toBe(rate === 48000 ? "differs" : "as-claimed");
      const late = passes(LOOP, rate, "repeat");
      for (const channel of [0, 1]) late.channels[channel].fill(0.123, frames + QUANTUM_FRAMES, frames + 2 * QUANTUM_FRAMES + 200);
      expect(row("realign-at-loop-jump").judge([late], { rate }).status).toBe("differs");
    }
  });
});

describe("realign-on-stop-play's figure", () => {
  const target = row("realign-on-stop-play");
  const secondPlay = (render: TransportRender) => render.marks.filter((mark) => mark.op === "play")[1].frame;
  /** The textbook render with B's first `quanta` quanta after the second play replaced by a wrong value */
  const staleB = (rate: number, quanta: number): TransportRender => {
    const render = synthScript(target.renders[0], rate, "anchors");
    const from = secondPlay(render);
    for (const channel of [2, 3]) render.channels[channel].fill(0.5 + 0.4 * 0.75, from, from + quanta * QUANTUM_FRAMES);
    return render;
  };
  for (const rate of RATES) {
    it(`counts the off ticks and names the first quantum after play for a one-quantum stale B, at ${rate} Hz`, () => {
      const verdict = target.judge([staleB(rate, 1)], { rate });
      expect(verdict.status).toBe("differs");
      const ticksInQuantum = Math.ceil(QUANTUM_FRAMES / (10 * 60 * rate / (240 * PPQN_QUARTER)));
      const count = Number(/(\d+) of \d+ ticks off/.exec(verdict.figure)![1]);
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(ticksInQuantum);
      expect(verdict.figure).toContain("quantum 0)");
      expect(verdict.figure).not.toMatch(/quantum [1-9]/);
    });
    it(`counts many off ticks for a lasting phase error, at ${rate} Hz`, () => {
      const verdict = target.judge([synthScript(target.renders[0], rate, "never")], { rate });
      expect(Number(/B: [^;]*; (\d+) of \d+ ticks off/.exec(verdict.figure)?.[1] ?? /(\d+) of \d+ ticks off/.exec(verdict.figure)![1])).toBeGreaterThan(20);
    });
  }
  it("leaves the figure alone when it holds", () => {
    const verdict = target.judge([synthScript(target.renders[0], 48000, "anchors")], { rate: 48000 });
    expect(verdict.figure).not.toContain("ticks off");
  });
  it("describes no off ticks plainly", () => {
    expect(describeOff([], 10)).toBe("0 of 10 ticks off");
  });
});

describe("sync-under-tempo-automation", () => {
  const target = row("sync-under-tempo-automation");
  const frames = (rate: number) => Math.round(tempoFrameOf(2 * 3840, rate));
  /** `turnOf(quantum-start frame)` → A at every tick of the piecewise grid */
  const synth = (rate: number, turnOf: (frame: number) => number): TransportRender => {
    const stem = new Float32Array(frames(rate));
    for (const tick of tempoTicks(new Float32Array(frames(rate)), rate)) {
      const start = Math.floor(tick.frame / QUANTUM_FRAMES) * QUANTUM_FRAMES;
      stem.fill(0.5 + 0.4 * lfoRaw(LFO_SHAPE.sine, turnOf(start)), Math.ceil(tick.frame));
    }
    return renderOfStems([stem]);
  };

  it("lands the tempo step on a whole quantum at both rates", () => {
    for (const rate of RATES) expect(tempoFrameOf(3840, rate) % QUANTUM_FRAMES).toBeCloseTo(0, 6);
  });
  it("maps pulses to frames and back", () => {
    for (const rate of RATES) for (const pulse of [0, 1000, 3840, 5000]) expect(tempoPulseOf(tempoFrameOf(pulse, rate), rate)).toBeCloseTo(pulse, 9);
  });
  for (const rate of RATES) {
    it(`reads as-claimed when the turn follows the pulses, at ${rate} Hz`, () => {
      const verdict = target.judge([synth(rate, (frame) => tempoPulseOf(frame, rate) / 960)], { rate });
      expect(verdict.status, verdict.figure).toBe("as-claimed");
    });
    it(`differs when the turn keeps the first tempo's seconds, at ${rate} Hz`, () => {
      const verdict = target.judge([synth(rate, (frame) => frame / (60 * rate / (TEMPO.scene.bpm * 960)) / 960)], { rate });
      expect(verdict.status, verdict.figure).toBe("differs");
    });
  }
  for (const rate of RATES) {
    it(`errors when the render ran at the first tempo throughout (the lane not played), at ${rate} Hz`, () => {
      const stem = synthFromPulse(rate, TEMPO_FROM_TEST, frames(rate), (pulse) => 0.5 + 0.4 * lfoRaw(LFO_SHAPE.sine, pulse / 960));
      expect(() => target.judge([renderOfStems([stem])], { rate })).toThrow(/did not play as written/);
    });
    it(`measures each bar's tick spacing from the stem, at ${rate} Hz`, () => {
      const render = synth(rate, (frame) => tempoPulseOf(frame, rate) / 960);
      const barFrames = tempoFrameOf(3840, rate);
      expect(Math.abs(measuredTickSpacing(render.channels[0], 0, barFrames) - 10 * 60 * rate / (187.5 * 960))).toBeLessThanOrEqual(1);
      expect(Math.abs(measuredTickSpacing(render.channels[0], barFrames + 128, render.channels[0].length) - 10 * 60 * rate / (240 * 960))).toBeLessThanOrEqual(1);
    });
  }
  it("names the off ticks when it differs", () => {
    const rate = 48000;
    const verdict = target.judge([synth(rate, (frame) => frame / (60 * rate / (TEMPO.scene.bpm * 960)) / 960)], { rate });
    expect(verdict.figure).toMatch(/\d+ of \d+ ticks off, first tick \d+/);
    expect(verdict.figure).toContain("frames per tick at 240 bpm");
  });
  it("uses the model the synthesis uses (a sanity pin)", () => {
    const rate = 48000;
    const tick = { pulse: 3850, frame: tempoFrameOf(3850, rate), value: 0 };
    expect(tempoModel(tick, rate)).toBeCloseTo(0.5 + 0.4 * Math.sin(2 * Math.PI * tempoPulseOf(Math.floor(tick.frame / 128) * 128, rate) / 960), 12);
  });
});
