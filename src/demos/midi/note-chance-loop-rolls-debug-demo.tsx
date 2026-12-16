// Note Chance Loop Rolls — unlisted page.
//
//   note-chance-loop-rolls-debug-demo.html[?rate=48000|44100]
//
// One Nano holds a 40 ms 1 kHz click. One region holds sixteen sixteenth notes over four bars (one pass, 100 bpm,
// 9.6 s), every one written with chance 50. Rows, in order, each settled before the next starts:
//   control         — the same notes at chance 100, under a loop area of the pass, two passes rendered offline: every
//                     slot of both passes must sound (the reader's positive control). The notes go back to 50 after.
//   loop-area       — a loop area on the pass, two passes rendered offline: do the passes roll alike? identical/differs
//   long-region     — no loop area, the region two passes long looping its one-pass collection: differs expected
//   window          — the region twelve passes long; passes 5–12 rendered alone and 1–12 whole: matches/differs
//   subscribe-notes — the long region played LIVE for 4 s from the Run click, `project.engine.subscribeNotes` counted;
//                     the output (an analyser on the engine node) and the playhead are the control: silent/fires
//   live-loop       — LIVE, the loop area on the pass, played from 0 through the first wrap; the engine output recorded.
//                     Live pass 2 against the loop-area row's offline passes: "count-1" (its pass 2), "count-0" (its pass 1)
//   live-jump       — LIVE, no loop area, `setPosition(0)` half way through pass 1: the pass after the jump, same references
//   live-restart    — LIVE, right after live-jump (the pass count at 1): `stop(true)`, `setPosition(0)`, `play()` in one task;
//                     the pass after it ("count-0" = the count started over, "count-2" = one more jump back)
//   live-restart-stopped — LIVE, right after that: `stop(true)`, wait until `isPlaying` reads false and `?settleMs` (default 100) more, then
//                     `setPosition(0)`, `play()`: the pass after it
// The live references are a three-pass offline render under the loop area, renamed by the pass count each pass rolls at
// (count-0, count-1, count-2: every pass sits at the same positions, 0..one pass).
// DOM contract: #audit-state carries data-audit-state walking idle → running:<row> → done | error:<message>, and one
// data-<row> attribute per row as the row settles (inconclusive:<why> where the read cannot carry a verdict). The
// summary goes to the dev server's /__verify sink as note-chance-loop-rolls-<runToken>.json.
// Note: debug/2026-12-15-note-chance-loop-area-rolls/note.md.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import { NoteEventFeatures } from "@opendaw/studio-adapters";
import type { NoteEventBox } from "@opendaw/studio-boxes";
import { PPQN, type ppqn } from "@opendaw/lib-dsp";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { renderOfflineSlice } from "@/lib/offlineScan";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { buildNanoProject, uploadSummary, type NanoProject } from "@/lib/audit/midiEffectBootstrap";
import {
  CHANCE, NOTE_DURATION_PPQN, NOTE_PITCH, PASS_PPQN, ROLLS_BPM, SLOT_PPQN, SLOTS, clickSample, liveOnsets, livePassAt,
  liveVerdict, passPattern, passSeconds, readPasses, readProblem, samePasses, soundedCount, type PassesRead,
} from "@/lib/audit/noteChanceLoopRolls";
import "@radix-ui/themes/styles.css";
import { Badge, Button, Callout, Card, Code, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import { InfoCircledIcon, PlayIcon } from "@radix-ui/react-icons";
import { restartAt as restartPlayback, RESTART_SETTLE_MS } from "@/lib/noteChance/restart";

const params = new URLSearchParams(window.location.search);
let PARAM_ERROR: string | null = null;
let RATE: RenderRate = 48000;
/** `?settleMs=`: the wait after `isPlaying` reads false in the live-restart-stopped row (default the page's) */
let SETTLE_MS = RESTART_SETTLE_MS;
try {
  RATE = resolveRate(params.get("rate"));
  const settle = params.get("settleMs");
  if (settle !== null) {
    SETTLE_MS = Number(settle);
    if (settle.trim() === "" || !Number.isFinite(SETTLE_MS) || SETTLE_MS < 0) throw new Error(`?settleMs=${settle}: a number of ms, 0 or more`);
  }
} catch (error) {
  PARAM_ERROR = error instanceof Error ? error.message : String(error);
}

const NOTE_URL = "https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-15-note-chance-loop-area-rolls/note.md";
const LIVE_SECONDS = 4;
const LIVE_POLL_MS = 50;
/** The live output must peak over this for the count to mean anything (a velocity-1 click renders near 0.7). */
const LIVE_SOUNDED_PEAK = 0.1;
/** The playhead must have moved this far in the live window (3 of the 4 seconds). */
const LIVE_MIN_PPQN = PPQN.secondsToPulses(3, ROLLS_BPM);

type RowId = "control" | "loop-area" | "long-region" | "window" | "subscribe-notes" | "live-loop" | "live-jump" | "live-restart"
  | "live-restart-stopped";
const ROWS: readonly { id: RowId; label: string }[] = [
  { id: "control", label: "Chance 100 under the loop area, two passes: every slot sounds (the reader's control)" },
  { id: "loop-area", label: "Chance 50, loop area on the pass, two passes: identical or differs?" },
  { id: "long-region", label: "Chance 50, region two passes long looping its one-pass collection, no loop area" },
  { id: "window", label: "Chance 50, region twelve passes long: passes 5–12 rendered alone vs inside 1–12" },
  { id: "subscribe-notes", label: `engine.subscribeNotes while the long region plays live for ${LIVE_SECONDS} s` },
  { id: "live-loop", label: "Live: loop area on the pass, played through the first wrap: pass 2 rolls as count 1 or count 0?" },
  { id: "live-jump", label: "Live: setPosition(0) half way through pass 1: the pass after the jump rolls as count 1 or count 0?" },
  { id: "live-restart", label: "Live: stop, setPosition(0), play in one task after the jump: does the count start over?" },
  { id: "live-restart-stopped", label: `Live: stop, wait until stopped (+${SETTLE_MS} ms), setPosition(0), play: does the count start over?` },
];

/** Records input channel 0 of what it is connected to, from its first quantum until it is told "stop". */
const RECORDER_PROCESSOR = "note-chance-live-recorder";
const RECORDER_SOURCE = `registerProcessor("${RECORDER_PROCESSOR}", class extends AudioWorkletProcessor {
  constructor() {
    super(); this.buffer = new Float32Array(sampleRate * 60); this.count = 0; this.first = -1; this.on = true;
    this.port.onmessage = (event) => {
      if (event.data !== "stop") return;
      this.on = false;
      this.port.postMessage({ first: this.first, samples: this.buffer.slice(0, this.count) });
    };
  }
  process(inputs) {
    if (!this.on) return false;
    if (this.first < 0) this.first = currentFrame;
    const channel = inputs[0] && inputs[0][0];
    const frames = channel ? channel.length : 128;
    const room = Math.min(frames, this.buffer.length - this.count);
    if (channel) this.buffer.set(channel.subarray(0, room), this.count);
    this.count += room;
    return true;
  }
});`;

/** One main-thread read: the context time and the engine's position then. */
interface Poll { time: number; position: number }

interface RowRecord {
  id: RowId;
  verdict: string;
  figure: string;
  passes?: string[];
  values?: Record<string, number | string | boolean | null>;
  ms: number;
}

const App: React.FC = () => {
  const [status, setStatus] = useState(PARAM_ERROR === null ? "Loading..." : `Error: ${PARAM_ERROR}`);
  const [auditState, setAuditState] = useState(PARAM_ERROR === null ? "idle" : `error:${PARAM_ERROR}`);
  const [built, setBuilt] = useState<NanoProject | null>(null);
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<RowRecord[]>([]);
  const localAudioBuffersRef = useRef<Map<string, AudioBuffer>>(new Map());
  const notesRef = useRef<NoteEventBox[]>([]);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const engineNodeRef = useRef<AudioNode | null>(null);

  useEffect(() => {
    if (PARAM_ERROR !== null) return;
    let mounted = true;
    buildNanoProject({
      localAudioBuffers: localAudioBuffersRef.current, bpm: ROLLS_BPM, rate: RATE, sample: clickSample(RATE), fileName: "click-1k.wav",
      rootKey: NOTE_PITCH, attackSeconds: 0.001, releaseSeconds: 0.001, regionPositionPpqn: 0, regionDurationPpqn: PASS_PPQN,
      removeMaximizer: true, onStatus: setStatus,
      engineTap: (node) => {
        const analyser = node.context.createAnalyser();
        analyser.fftSize = 2048;
        node.connect(analyser, 0);
        analyserRef.current = analyser;
        engineNodeRef.current = node;
      },
    })
      .then((result) => {
        const { project, regionBox } = result;
        // the sixteen notes, at chance 100 for the control row; the run writes 50 after it
        notesRef.current = project.editing
          .modify(() => Array.from({ length: SLOTS }, (_, s) => project.api.createNoteEvent({
            owner: regionBox, position: (s * SLOT_PPQN) as ppqn, duration: NOTE_DURATION_PPQN as ppqn, pitch: NOTE_PITCH, velocity: 1,
          })))
          .unwrap("createNoteEvent");
        if (!mounted) return;
        setBuilt(result);
        setStatus("Ready");
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error("Failed to initialize: " + message);
        if (mounted) {
          setStatus(`Error: ${message}`);
          setAuditState(`error:${message}`);
        }
      });
    return () => { mounted = false; };
  }, []);

  const runAudit = useCallback(async (b: NanoProject, settle: (row: RowRecord) => void): Promise<RowRecord[]> => {
    const { project, regionBox, audioContext } = b;
    const out: RowRecord[] = [];
    const pass = passSeconds();
    const done = (row: RowRecord) => { out.push(row); settle(row); };
    const shape = (passes: number, loopArea: boolean) => project.editing.modify(() => {
      regionBox.duration.setValue(passes * PASS_PPQN);
      regionBox.loopOffset.setValue(0);
      regionBox.loopDuration.setValue(PASS_PPQN);
      const { loopArea: area, durationInPulses } = project.timelineBox;
      area.from.setValue(0);
      area.to.setValue(PASS_PPQN);
      area.enabled.setValue(loopArea);
      durationInPulses.setValue(passes * PASS_PPQN);
    });
    const writeChance = (value: number) => project.editing.modify(() => {
      for (const note of notesRef.current) NoteEventFeatures.writeChance(note, value);
    });
    const patterns = (read: PassesRead) => read.passes.map(passPattern);
    const readValues = (read: PassesRead) => ({
      maxHitPeak: Number(read.maxHitPeak.toFixed(4)), maxTailPeak: Number(read.maxTailPeak.toFixed(5)),
      sounded: read.passes.map(soundedCount).join(","),
    });
    const twoPassRow = async (id: RowId, loopArea: boolean, expectRandom: boolean): Promise<{ read: PassesRead; ms: number }> => {
      setAuditState(`running:${id}`);
      setStatus(`Rendering: ${id}`);
      const started = performance.now();
      shape(loopArea ? 1 : 2, loopArea);
      const { channels } = await renderOfflineSlice(project, 0, 2 * pass, RATE, { keepLoopEnabled: loopArea });
      const read = readPasses(channels, RATE, 0, 0, 2);
      const problem = readProblem(read, expectRandom);
      if (problem !== null) console.warn(`[note-chance-loop-rolls] ${id}: ${problem}`);
      return { read, ms: Math.round(performance.now() - started) };
    };

    // control: chance 100, the loop area on, both passes full
    {
      const { read, ms } = await twoPassRow("control", true, false);
      const problem = readProblem(read, false);
      const full = read.passes.every((slots) => soundedCount(slots) === SLOTS);
      done({
        id: "control", verdict: problem !== null ? `inconclusive:${problem}` : full ? "ok" : "failed",
        figure: `sounded ${read.passes.map(soundedCount).join(" / ")} of ${SLOTS}`, passes: patterns(read), values: readValues(read), ms,
      });
      if (problem !== null || !full) throw new Error(`the control row did not read every slot (${read.passes.map(soundedCount).join(", ")} of ${SLOTS}); later rows would read nothing`);
    }
    writeChance(CHANCE);

    let loopPass1: boolean[] | null = null;
    let loopAreaPasses: boolean[][] | null = null;
    for (const [id, loopArea] of [["loop-area", true], ["long-region", false]] as const) {
      const { read, ms } = await twoPassRow(id, loopArea, true);
      const problem = readProblem(read, true);
      const same = samePasses(read.passes[0], read.passes[1]);
      const values: Record<string, number | string | boolean | null> = { ...readValues(read) };
      if (id === "loop-area") { loopPass1 = read.passes[0]; if (problem === null) loopAreaPasses = read.passes; }
      if (id === "long-region" && loopPass1 !== null) values.pass1SameAsLoopAreaPass1 = samePasses(loopPass1, read.passes[0]);
      done({
        id, verdict: problem !== null ? `inconclusive:${problem}` : same ? "identical" : "differs",
        figure: `pass 1 ${passPattern(read.passes[0])} · pass 2 ${passPattern(read.passes[1])}`, passes: patterns(read), values, ms,
      });
    }

    // window: passes 5–12 rendered alone vs inside a render of 1–12
    {
      setAuditState("running:window");
      setStatus("Rendering: window (passes 1–12, then 5–12)");
      const started = performance.now();
      shape(12, false);
      const whole = await renderOfflineSlice(project, 0, 12 * pass, RATE);
      const wholeRead = readPasses(whole.channels, RATE, 0, 0, 12);
      const part = await renderOfflineSlice(project, 4 * pass, 12 * pass, RATE, { startPositionPpqn: 4 * PASS_PPQN });
      const partRead = readPasses(part.channels, RATE, 4 * PASS_PPQN, 4, 8);
      const problem = readProblem(wholeRead, true) ?? readProblem(partRead, true);
      const mismatched: string[] = [];
      for (let p = 0; p < 8; p++) {
        wholeRead.passes[4 + p].forEach((on, s) => { if (on !== partRead.passes[p][s]) mismatched.push(`p${5 + p}s${s + 1}`); });
      }
      const distinct = new Set(wholeRead.passes.map(passPattern)).size;
      done({
        id: "window", verdict: problem !== null ? `inconclusive:${problem}` : mismatched.length === 0 ? "matches" : "differs",
        figure: `${mismatched.length} of ${8 * SLOTS} slots differ; ${distinct} distinct patterns in 12 passes`,
        passes: patterns(wholeRead),
        values: { ...readValues(wholeRead), partSounded: partRead.passes.map(soundedCount).join(","), mismatched: mismatched.join(" ") || null, distinct },
        ms: Math.round(performance.now() - started),
      });
    }

    // subscribe-notes: live, from the Run click
    {
      setAuditState("running:subscribe-notes");
      setStatus(`Playing live for ${LIVE_SECONDS} s`);
      const started = performance.now();
      shape(2, false);
      const analyser = analyserRef.current;
      if (analyser === null) throw new Error("no engine tap");
      const engine = project.engine;
      let callbacks = 0;
      const kinds = new Map<string, number>();
      const subscription = engine.subscribeNotes((signal) => {
        callbacks++;
        kinds.set(signal.type, (kinds.get(signal.type) ?? 0) + 1);
      });
      let peak = 0;
      let maxPosition = 0;
      let footing: string | null = null;
      const buffer = new Float32Array(analyser.fftSize);
      try {
        engine.stop(true);
        engine.setPosition(0 as ppqn);
        engine.play();
        const until = performance.now() + LIVE_SECONDS * 1000;
        while (performance.now() < until) {
          await new Promise((resolve) => setTimeout(resolve, LIVE_POLL_MS));
          if (audioContext.state !== "running") footing = `AudioContext ${audioContext.state}`;
          if (document.visibilityState !== "visible") footing = "document hidden";
          analyser.getFloatTimeDomainData(buffer);
          for (let i = 0; i < buffer.length; i++) peak = Math.max(peak, Math.abs(buffer[i]));
          maxPosition = Math.max(maxPosition, engine.position.getValue());
        }
      } finally {
        subscription.terminate();
        engine.stop(true);
      }
      const played = peak >= LIVE_SOUNDED_PEAK && maxPosition >= LIVE_MIN_PPQN;
      const verdict = footing !== null ? `inconclusive:${footing}`
        : callbacks > 0 ? "fires"
        : played ? "silent"
        : `inconclusive:output peak ${peak.toFixed(3)}, playhead ${Math.round(maxPosition)} PPQN`;
      done({
        id: "subscribe-notes", verdict,
        figure: `${callbacks} callback(s); output peak ${peak.toFixed(3)}; playhead reached ${Math.round(maxPosition)} PPQN`,
        values: { callbacks, kinds: [...kinds].map(([k, n]) => `${k}:${n}`).join(",") || null, outputPeak: Number(peak.toFixed(4)), maxPositionPpqn: Math.round(maxPosition) },
        ms: Math.round(performance.now() - started),
      });
    }

    // the live rows: the engine output recorded while the transport plays, each pass read against the loop-area
    // row's offline passes (pass 1 rolled at pass count 0, pass 2 at count 1, the same positions)
    {
      const node = engineNodeRef.current;
      if (node === null) throw new Error("no engine tap");
      if (loopAreaPasses === null) throw new Error("the loop-area row did not read; the live rows have no reference");
      setAuditState("running:live-references");
      setStatus("Rendering the live rows' references: three passes under the loop area");
      shape(1, true);
      const referenceRender = await renderOfflineSlice(project, 0, 3 * pass, RATE, { keepLoopEnabled: true });
      const referenceRead = readPasses(referenceRender.channels, RATE, 0, 0, 3);
      const referenceProblem = readProblem(referenceRead, true);
      if (referenceProblem !== null) throw new Error(`the live references did not read: ${referenceProblem}`);
      const [count0, count1, count2] = referenceRead.passes;
      if (!samePasses(count0, (loopAreaPasses as boolean[][])[0]) || !samePasses(count1, (loopAreaPasses as boolean[][])[1])) {
        throw new Error("the three-pass reference does not repeat the loop-area row's two passes");
      }
      const references = { "count-0": count0, "count-1": count1, "count-2": count2 };
      await audioContext.audioWorklet.addModule(URL.createObjectURL(new Blob([RECORDER_SOURCE], { type: "text/javascript" })));
      const engine = project.engine;
      const slotSeconds = PPQN.pulsesToSeconds(SLOT_PPQN, ROLLS_BPM);
      const seconds = (pulses: number) => PPQN.pulsesToSeconds(pulses, ROLLS_BPM);
      const record = async (work: (polls: Poll[], mark: (name: string) => void) => Promise<void>) => {
        const recorder = new AudioWorkletNode(audioContext, RECORDER_PROCESSOR, { numberOfInputs: 1, numberOfOutputs: 0 });
        node.connect(recorder, 0);
        const polls: Poll[] = [];
        const marks = new Map<string, number>();
        let footing: string | null = null;
        const timer = setInterval(() => {
          polls.push({ time: audioContext.currentTime, position: engine.position.getValue() });
          if (audioContext.state !== "running") footing = `AudioContext ${audioContext.state}`;
          if (document.visibilityState !== "visible") footing = "document hidden";
        }, 10);
        try {
          await work(polls, (name) => marks.set(name, audioContext.currentTime));
        } finally {
          clearInterval(timer);
          engine.stop(true);
        }
        const result = await new Promise<{ first: number; samples: Float32Array }>((resolve) => {
          recorder.port.onmessage = (event) => resolve(event.data);
          recorder.port.postMessage("stop");
        });
        node.disconnect(recorder);
        // context seconds → seconds into the recording
        const at = (contextSeconds: number) => contextSeconds - result.first / audioContext.sampleRate;
        let peak = 0;
        for (let i = 0; i < result.samples.length; i++) peak = Math.max(peak, Math.abs(result.samples[i]));
        const sorted = Float32Array.from(result.samples, Math.abs).sort();
        const floor = sorted.length === 0 ? 0 : sorted[Math.floor(sorted.length * 0.5)];
        return {
          onsets: liveOnsets(result.samples, audioContext.sampleRate), polls, marks, at, footing,
          recorded: result.samples.length / audioContext.sampleRate, peak, floor,
        };
      };
      const waitUntil = async (test: () => boolean, deadlineMs: number, what: string) => {
        const until = performance.now() + deadlineMs;
        while (!test()) {
          if (performance.now() > until) throw new Error(`timed out waiting for ${what}`);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      // Slot 0 of the pass that starts at position 0 after the context time `after`: the first poll past it whose
      // position is above 0 and below `below` (the new pass), moved back by its position. The read lags the render by
      // up to a frame, so the estimate is late by that much; livePassAt looks from half a slot before it.
      const passStart = (polls: readonly Poll[], after: number, below: number): number | null => {
        const poll = polls.find((p) => p.time >= after && p.position > 0 && p.position < below);
        return poll === undefined ? null : poll.time - seconds(poll.position);
      };
      // `actionContext`: the context time of the command that started the pass (a jump, a restart); the cut pass's
      // onsets before it are left out
      const settleLive = (id: RowId, taken: Awaited<ReturnType<typeof record>>, slotZeroContext: number | null, started: number,
        extra: Record<string, number | string | boolean | null> = {}, actionContext?: number) => {
        const read = slotZeroContext === null ? null
          : livePassAt(taken.onsets, taken.at(slotZeroContext) - slotSeconds / 2, actionContext === undefined ? -Infinity : taken.at(actionContext));
        const verdict = taken.footing !== null ? `inconclusive:${taken.footing}`
          : read === null ? "inconclusive:no pass found"
          : read.offGrid > 0 ? `inconclusive:${read.offGrid} onset(s) off the slot grid`
          : liveVerdict(read.slots, references);
        done({
          id, verdict,
          figure: read === null ? "no pass read"
            : `live ${passPattern(read.slots)} · count-0 ${passPattern(count0)} · count-1 ${passPattern(count1)} · count-2 ${passPattern(count2)}`,
          passes: read === null ? [] : [passPattern(read.slots)],
          values: {
            ...extra, onsets: taken.onsets.length, recordedSeconds: Number(taken.recorded.toFixed(2)),
            recordedPeak: Number(taken.peak.toFixed(4)), recordedMedianAbs: Number(taken.floor.toExponential(2)),
            slotZeroSeconds: read === null ? null : Number(read.slotZeroSeconds.toFixed(4)),
            estimateSeconds: slotZeroContext === null ? null : Number(taken.at(slotZeroContext).toFixed(4)),
            notBeforeSeconds: actionContext === undefined ? null : Number(taken.at(actionContext).toFixed(4)),
            // every onset within a slot of slot 0, unfiltered: tells a first note the engine did not play from one
            // the notBefore filter left out
            onsetsNearSlotZero: read === null ? null : taken.onsets
              .filter((t) => Math.abs(t - read.slotZeroSeconds) <= slotSeconds)
              .map((t) => t.toFixed(4)).join(" "),
          },
          ms: Math.round(performance.now() - started),
        });
      };

      // live-loop: the loop area on the pass, from 0 through the first wrap
      {
        setAuditState("running:live-loop");
        setStatus("Playing live: the loop area through its first wrap");
        const started = performance.now();
        shape(1, true);
        engine.stop(true);
        engine.setPosition(0 as ppqn);
        const taken = await record(async (polls, mark) => {
          mark("play");
          engine.play();
          await waitUntil(() => polls.some((p, i) => i > 0 && p.position < polls[i - 1].position - PASS_PPQN / 2), (passSeconds() + 5) * 1000, "the loop wrap");
          await new Promise((resolve) => setTimeout(resolve, (passSeconds() + 0.5) * 1000));
        });
        const wrap = taken.polls.findIndex((p, i) => i > 0 && p.position < taken.polls[i - 1].position - PASS_PPQN / 2);
        const pass1 = passStart(taken.polls, taken.marks.get("play") ?? Number.NaN, PASS_PPQN / 4);
        const pass1Read = pass1 === null ? null : livePassAt(taken.onsets, taken.at(pass1) - slotSeconds / 2);
        settleLive("live-loop", taken, wrap < 0 ? null : taken.polls[wrap].time - seconds(taken.polls[wrap].position), started, {
          livePass1: pass1Read === null ? null : passPattern(pass1Read.slots),
          livePass1IsCount0: pass1Read === null ? null : samePasses(pass1Read.slots, count0),
        });
      }

      // live-jump, then live-restart in the same recording
      {
        setAuditState("running:live-jump");
        setStatus("Playing live: a jump back half way through pass 1, then stop / play");
        const started = performance.now();
        shape(2, false);
        engine.stop(true);
        engine.setPosition(0 as ppqn);
        let restartAt = 0;
        const taken = await record(async (polls, mark) => {
          engine.play();
          await waitUntil(() => polls.length > 0 && polls[polls.length - 1].position >= PASS_PPQN / 2, (passSeconds() + 5) * 1000, "half a pass");
          mark("jump");
          engine.setPosition(0 as ppqn);
          await new Promise((resolve) => setTimeout(resolve, (passSeconds() + 0.5) * 1000));
          mark("restart");
          restartAt = audioContext.currentTime;
          engine.stop(true);
          engine.setPosition(0 as ppqn);
          engine.play();
          await new Promise((resolve) => setTimeout(resolve, (passSeconds() + 0.5) * 1000));
          // the Note Chance page's own restart: stop, wait until stopped, settle, seek, play
          // marked when play is sent (restartPlayback then waits for the engine to report playing)
          await restartPlayback({
            isPlaying: engine.isPlaying, stop: (reset) => engine.stop(reset), setPosition: (p) => engine.setPosition(p),
            play: () => { mark("restart-stopped"); engine.play(); },
          }, 0, () => false, { settleMs: SETTLE_MS });
          await new Promise((resolve) => setTimeout(resolve, (passSeconds() + 0.5) * 1000));
        });
        const jump = taken.marks.get("jump") ?? Number.NaN;
        const jumpStart = passStart(taken.polls, jump, PASS_PPQN / 4);
        settleLive("live-jump", taken, jumpStart, started, {}, jump);
        setAuditState("running:live-restart");
        const restartStart = passStart(taken.polls, restartAt, PASS_PPQN / 4);
        settleLive("live-restart", taken, restartStart, started, {}, restartAt);
        setAuditState("running:live-restart-stopped");
        const stoppedStart = passStart(taken.polls, taken.marks.get("restart-stopped") ?? Number.NaN, PASS_PPQN / 4);
        settleLive("live-restart-stopped", taken, stoppedStart, started, {}, taken.marks.get("restart-stopped"));
      }
    }
    return out;
  }, []);

  const handleRun = useCallback(() => {
    if (built === null || running) return;
    setRunning(true);
    setRows([]);
    const runToken = Date.now();
    const settled: RowRecord[] = [];
    runAudit(built, (row) => { settled.push(row); setRows([...settled]); })
      .then(async (out) => {
        const summary = {
          schemaVersion: 1, runToken, sdkVersion: OPENDAW_SDK_VERSION, rate: RATE, bpm: ROLLS_BPM,
          seed: built.project.timelineBox.seed.getValue(), userAgent: navigator.userAgent, rows: out,
        };
        try {
          await uploadSummary(`note-chance-loop-rolls-${runToken}.json`, summary);
          setStatus(`Done — note-chance-loop-rolls-${runToken}.json`);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!/HTTP 40[45]\b/.test(message)) throw error;
          setStatus(`Done (no /__verify sink on this host: ${message})`);
        }
        setAuditState("done");
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error("[note-chance-loop-rolls] run failed: " + message);
        setStatus(`Error: ${message}`);
        setAuditState(`error:${message}`);
      })
      .finally(() => setRunning(false));
  }, [built, running, runAudit]);

  const dataAttributes: Record<string, string> = {};
  for (const row of rows) dataAttributes[`data-${row.id}`] = row.verdict;
  const color = (verdict: string): "green" | "amber" | "red" | "gray" =>
    verdict.startsWith("inconclusive") ? "amber" : verdict === "failed" ? "red" : "green";

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="3" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3">
            <MoisesLogo />
            <Heading size="7">Note Chance Loop Rolls</Heading>
          </Flex>
          <DebugLinkBar links={[{ label: "Note: debug/2026-12-15-note-chance-loop-area-rolls/note.md", href: NOTE_URL, kind: "note" }, { label: "openDAW#615 (loop area rolls alike)", href: "https://github.com/andremichelle/openDAW/issues/615", kind: "note" }, { label: "openDAW#616 (subscribeNotes never fires)", href: "https://github.com/andremichelle/openDAW/issues/616", kind: "note" }]} />
          <Text size="2" color="gray">
            One Nano plays a 40 ms click. One region holds sixteen sixteenth notes over four bars ({ROLLS_BPM} bpm, one pass is{" "}
            {passSeconds().toFixed(1)} s), each written with chance {CHANCE}. The engine rolls each note from the seed, the note's
            timeline position and the note box's UUID. Does a transport loop area replay the same rolls on every pass? Offline renders
            at {RATE} Hz, then {LIVE_SECONDS} s played live (audible clicks) to count <Code>engine.subscribeNotes</Code> callbacks,
            then about a minute more played live and recorded off the engine output: a loop wrap, a jump back, two restarts. SDK{" "}
            {OPENDAW_SDK_VERSION}.
          </Text>
          <Callout.Root color="gray">
            <Callout.Icon><InfoCircledIcon /></Callout.Icon>
            <Callout.Text>
              Status: {status}{" "}
              <Badge id="audit-state" data-audit-state={auditState} {...dataAttributes}
                color={auditState.startsWith("error") ? "red" : auditState === "done" ? "green" : "amber"}>
                {auditState}
              </Badge>
            </Callout.Text>
          </Callout.Root>
          <Card>
            <Flex direction="column" gap="3">
              <Button onClick={handleRun} disabled={built === null || running} data-testid="run" style={{ alignSelf: "flex-start" }}>
                <PlayIcon /> {running ? "Running…" : "Run"}
              </Button>
              <Table.Root size="1" variant="surface">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>row</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>verdict</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>figure</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>time</Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {ROWS.map((row) => {
                    const record = rows.find((r) => r.id === row.id);
                    return (
                      <Table.Row key={row.id}>
                        <Table.Cell>
                          <Flex direction="column">
                            <Text size="1" weight="bold">{row.id}</Text>
                            <Text size="1" color="gray">{row.label}</Text>
                          </Flex>
                        </Table.Cell>
                        <Table.Cell>{record === undefined ? <Badge color="gray">pending</Badge> : <Badge color={color(record.verdict)}>{record.verdict}</Badge>}</Table.Cell>
                        <Table.Cell><Text size="1" style={{ fontFamily: "monospace" }}>{record?.figure ?? "—"}</Text></Table.Cell>
                        <Table.Cell>{record === undefined ? "—" : `${record.ms} ms`}</Table.Cell>
                      </Table.Row>
                    );
                  })}
                </Table.Body>
              </Table.Root>
            </Flex>
          </Card>
        </Flex>
      </Container>
    </Theme>
  );
};

createRoot(document.getElementById("root")!).render(<App />);
