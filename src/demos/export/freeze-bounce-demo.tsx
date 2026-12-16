/**
 * Freeze vs Bounce: two identical synth tracks (a Vaporisateur pad into a Reverb), Freeze acting on Synth A and Bounce
 * on Synth B, one transport. The lanes are read from the box graph and `audioUnitFreeze`; the changes table rebuilds
 * the baseline "A frozen, B bounced" from a fresh project before each change and shows what the SDK reports after it;
 * the sound check records the engine's output live and compares the passes against a live-versus-live control; the
 * CPU line is `engine.cpuLoad` (engine-wide).
 *
 *   freeze-bounce-demo.html[?rate=48000|44100]   (absent: the output device's rate)
 *
 * A "fresh project" is a new `Project.new(env)` on the same AudioContext and environment with its own engine node: the
 * old project's engine is released and the project terminated, and the new engine node is wired into the same tap.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AnimationFrame } from "@opendaw/lib-dom";
import { UUID, type Terminable } from "@opendaw/lib-std";
import { AudioBounce, Project } from "@opendaw/studio-core";
import { AudioUnitBoxAdapter, NoteRegionBoxAdapter, type AnyRegionBoxAdapter } from "@opendaw/studio-adapters";
import { NoteEventBox } from "@opendaw/studio-boxes";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { withDeadline } from "@/lib/deadline";
import { waitForLoadingComplete } from "@/lib/engineLoading";
import { resolveRate } from "@/lib/audit/midiEffectScenarios";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { CONSOLE_STYLES } from "@/lib/design/consoleTheme";
import { buildFreezeBounceProject, padNoteUuid, type TwinUnits } from "@/lib/freezeBounce/project";
import { BAR_PPQN, BPM, CHANGED_BPM, PAD_NOTES, REGION_PPQN } from "@/lib/freezeBounce/pattern";
import {
  conversionLabel, cpuLine, cpuWindowFigure, describeSides, pageBusy, snapshotSides, type ChangeId, type SideSnapshot,
} from "@/lib/freezeBounce/readers";
import { barsBeats, readLanes, timelineEnd, type LaneRow } from "@/lib/freezeBounce/lanes";
import {
  comparePasses, differencePeakDbAfter, guardLevel, passPeakDb, readChannels, soundChangeLine, trimAfterAnchor, type PassComparison,
} from "@/lib/freezeBounce/soundCheck";
import { StereoTap } from "@/lib/freezeBounce/stereoTap";
import type { LaidOutRecording } from "@/lib/audit/nodeTap";
import { COMMAND_STRIP_STYLES, CommandStrip } from "./CommandStrip";
import { FreezeBounceLanes, LANES_STYLES } from "./FreezeBounceLanes";
import { ChangesTable, changeLabel, type ChangeRow } from "./ChangesTable";
import { SoundCheckTable, type SoundCheckRow } from "./SoundCheckTable";
import "@radix-ui/themes/styles.css";
import { Button, Callout, Container, Flex, Text, Theme } from "@radix-ui/themes";
import { PlayIcon, StopIcon } from "@radix-ui/react-icons";

const params = new URLSearchParams(window.location.search);
let PARAM_ERROR: string | null = null;
let RATE: number | undefined;
try {
  const rate = params.get("rate");
  RATE = rate === null ? undefined : resolveRate(rate);
} catch (error) {
  PARAM_ERROR = error instanceof Error ? error.message : String(error);
}

/** A CPU window: `cpuLoad` reports once a second, so four seconds give three reports after the first */
const CPU_WINDOW_SECONDS = 4;
const TAIL_SECONDS = 2;
/** Recorded past the compared span, so the stop's fade never falls inside it */
const STOP_MARGIN_SECONDS = 1;
const RENDER_DEADLINE_MS = 90_000;
const BOOT_DEADLINE_MS = 30_000;
const DEFAULT_BOUNCE: AudioBounce.Options = { ...AudioBounce.DefaultOptions, tail: true };
/** "Move a note": the first chord's top note, an octave up, on both tracks */
const MOVED_NOTE_INDEX = 3;
const MOVE_SEMITONES = 12;

const PAGE_STYLES = `
.fb-panel { border: 1px solid var(--mc-line); border-radius: 4px; background: var(--mc-panel); padding: 18px 20px; }
.fb-head { font-family: var(--mc-mono); font-size: 11px; font-weight: 600; letter-spacing: 0.18em;
  text-transform: uppercase; color: var(--mc-label); margin: 0 0 10px; }
.fb-note { font-size: 13px; line-height: 1.55; color: var(--mc-muted); margin: 0 0 12px; max-width: 72ch; }
.fb-num { font-family: var(--mc-mono); font-variant-numeric: tabular-nums; }
.fb-transport { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; border: 1px solid var(--mc-line);
  border-radius: 4px; background: var(--mc-panel); padding: 10px 14px; margin-bottom: 12px; }
.fb-position { font-family: var(--mc-mono); font-size: 14px; color: var(--mc-text); font-variant-numeric: tabular-nums;
  min-width: 7ch; }
.fb-cpu { margin-left: auto; display: flex; align-items: center; gap: 10px; font-family: var(--mc-mono); font-size: 12px;
  color: var(--mc-text); }
.fb-cpu-label { font-size: 10px; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase; color: var(--mc-label); }
.fb-meter { width: 120px; height: 8px; border: 1px solid var(--mc-line-bright); border-radius: 2px; position: relative;
  overflow: hidden; }
.fb-meter-fill { position: absolute; top: 0; bottom: 0; left: 0; background: var(--mc-amber); }
.fb-cpu-stages { font-family: var(--mc-mono); font-size: 11px; color: var(--mc-label); width: 100%; text-align: right; }
`;

interface Session {
  readonly project: Project;
  readonly units: TwinUnits;
  readonly generation: number;
}

/** The live baseline, and one figure per conversion state measured since (labelled by `conversionLabel`) */
interface CpuFigures {
  readonly live: number | null;
  readonly stages: readonly { readonly label: string; readonly value: number | null }[];
}

const NO_FIGURES: CpuFigures = { live: null, stages: [] };

const withStage = (figures: CpuFigures, label: string, value: number | null): CpuFigures =>
  ({ ...figures, stages: [...figures.stages.filter((stage) => stage.label !== label), { label, value }] });

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const unitByUuid = (project: Project, uuid: UUID.Bytes): AudioUnitBoxAdapter | null =>
  project.rootBoxAdapter.audioUnits.adapters().find((unit) => UUID.equals(unit.uuid, uuid)) ?? null;

const regionsOf = (unit: AudioUnitBoxAdapter): AnyRegionBoxAdapter[] =>
  unit.tracks.values().flatMap((track) => track.regions.collection.asArray());

const figure = (value: number | null): string => (value === null ? "no reading" : `${value} %`);

function FreezeBounceDemo() {
  const [session, setSession] = useState<Session | null>(null);
  const [status, setStatus] = useState(PARAM_ERROR === null ? "Starting engine…" : `Error: ${PARAM_ERROR}`);
  const [error, setError] = useState<string | null>(PARAM_ERROR);
  const [rebuilding, setRebuilding] = useState(false);
  const [checking, setChecking] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [cpuNow, setCpuNow] = useState<number | null>(null);
  const [cpu, setCpu] = useState<CpuFigures>(NO_FIGURES);
  const [bounceOptions, setBounceOptions] = useState<AudioBounce.Options>(DEFAULT_BOUNCE);
  const [changes, setChanges] = useState<ChangeRow[]>([]);
  const [checkRows, setCheckRows] = useState<SoundCheckRow[]>([]);
  const [checkState, setCheckState] = useState("idle");

  const sessionRef = useRef<Session | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const tapRef = useRef<StereoTap | null>(null);
  const busyRef = useRef(false);
  const cpuRef = useRef<CpuFigures>(NO_FIGURES);
  const changeIdRef = useRef(0);
  /** Whether this session's meter has reported at all: until it does, its value is the facade's initial 0 */
  const cpuReportedRef = useRef(false);
  const playheadRef = useRef<HTMLDivElement>(null);
  const positionRef = useRef<HTMLSpanElement>(null);

  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  // dev only: the live session, for a browser probe (the debug note's DSP-clock rows read it)
  if (import.meta.env.DEV) (window as unknown as { __freezeBounce?: typeof sessionRef }).__freezeBounce = sessionRef;
  const putCpu = useCallback((next: CpuFigures) => { cpuRef.current = next; setCpu(next); }, []);

  // Boot: the first project comes from initializeOpenDAW; its engine node is tapped through the engineTap option.
  useEffect(() => {
    if (PARAM_ERROR !== null) return undefined;
    let mounted = true;
    let restoreDsp: (() => void) | null = null;
    (async () => {
      let engineNode: AudioNode | null = null;
      const { project, audioContext } = await initializeOpenDAW({
        bpm: BPM, audioContextSampleRate: RATE, onStatusUpdate: setStatus, engineTap: (node) => { engineNode = node; },
      });
      if (engineNode === null) throw new Error("initializeOpenDAW did not hand over the engine node");
      const tap = await StereoTap.create(audioContext);
      (engineNode as AudioNode).connect(tap.input, 0);
      // DSP load measurement is a stored engine preference shared by every page of the site: put it back on leave.
      const wasMeasuring = project.engine.preferences.settings.debug.dspLoadMeasurement;
      restoreDsp = () => {
        const current = sessionRef.current?.project ?? project;
        current.engine.preferences.settings.debug.dspLoadMeasurement = wasMeasuring;
      };
      window.addEventListener("pagehide", restoreDsp);
      const units = buildFreezeBounceProject(project);
      project.engine.preferences.settings.debug.dspLoadMeasurement = true;
      contextRef.current = audioContext;
      tapRef.current = tap;
      return { project, units, generation: 0 };
    })()
      .then((first) => {
        if (!mounted) return;
        sessionRef.current = first;
        setSession(first);
        setStatus("Ready");
      })
      .catch((reason: unknown) => {
        console.error("Failed to initialize: " + message(reason));
        if (mounted) { setError(message(reason)); setStatus("Error"); }
      });
    return () => {
      mounted = false;
      if (restoreDsp !== null) window.removeEventListener("pagehide", restoreDsp);
    };
  }, []);

  // Per session: the transport flag, the CPU meter, lane refreshes on every commit and freeze change, the playhead.
  useEffect(() => {
    if (session === null) return undefined;
    const { project } = session;
    setCpuNow(null);
    cpuReportedRef.current = false;
    const subs: Terminable[] = [
      project.engine.isPlaying.catchupAndSubscribe((owner) => setIsPlaying(owner.getValue())),
      // subscribe, not catchup: the facade starts at 0 before the meter has reported anything
      project.engine.cpuLoad.subscribe((owner) => { cpuReportedRef.current = true; setCpuNow(owner.getValue()); }),
      project.editing.subscribe(() => refresh()),
      project.audioUnitFreeze.subscribe(() => refresh()),
    ];
    let lastPosition = "";
    subs.push(AnimationFrame.add(() => {
      const position = project.engine.position.getValue();
      const playhead = playheadRef.current;
      const end = Number(playhead?.dataset.end ?? 0);
      if (playhead !== null && end > 0) {
        playhead.style.left = `${(Math.min(1, Math.max(0, position / end)) * 100).toFixed(3)}%`;
      }
      const text = barsBeats(position);
      if (text !== lastPosition && positionRef.current !== null) {
        lastPosition = text;
        positionRef.current.textContent = text;
      }
    }));
    refresh();
    return () => subs.forEach((sub) => sub.terminate());
  }, [session, refresh]);

  // ---- the work -------------------------------------------------------------------------------------------------

  /** A new project on the same context and environment, its engine wired into the tap; the old one is released. */
  const freshSession = useCallback(async (): Promise<Session> => {
    const old = sessionRef.current;
    const tap = tapRef.current;
    if (old === null || tap === null) throw new Error("the page has not booted");
    old.project.engine.stop(true);
    const project = Project.new(old.project.env);
    let units: TwinUnits;
    let worklet: ReturnType<Project["startAudioWorklet"]> | null = null;
    try {
      units = buildFreezeBounceProject(project);
      worklet = project.startAudioWorklet();
      worklet.connect(tap.input, 0);
      await withDeadline(project.engine.isReady(), BOOT_DEADLINE_MS, "engine boot");
      project.engine.preferences.settings.debug.dspLoadMeasurement = true;
    } catch (reason) {
      // the new project must not stay wired to the tap beside a stopped old session
      try { worklet?.disconnect(tap.input); } catch { /* not connected to the tap */ }
      project.engine.releaseWorklet();
      project.terminate();
      throw reason;
    }
    // Released only now, after the new engine has leased the DSP-load clock: a fresh engine reads one or more absurd
    // `cpuLoad` figures (a block measured in seconds) when the old engine's clock lease is released first
    // (debug/2026-12-15-dsp-load-clock-restart/note.md).
    old.project.engine.releaseWorklet();
    old.project.terminate();
    const next = { project, units, generation: old.generation + 1 };
    sessionRef.current = next;
    setSession(next);
    return next;
  }, []);

  /** Plays from bar 1 for a CPU window and returns the median of the CPU reports (the first left out). */
  const measureCpu = useCallback(async (s: Session): Promise<number | null> => {
    const { engine } = s.project;
    // Read once a second, half a second off the start: `cpuLoad` notifies only when its value changes, so a steady
    // load would send one report for the whole window.
    const readings: number[] = [];
    let reported = false;
    engine.stop(true);
    engine.setPosition(0);
    const sub = engine.cpuLoad.subscribe(() => { reported = true; });
    engine.play();
    await sleep(500);
    for (let second = 0; second < CPU_WINDOW_SECONDS; second++) {
      readings.push(engine.cpuLoad.getValue());
      if (second < CPU_WINDOW_SECONDS - 1) await sleep(1000);
    }
    engine.stop(true);
    sub.terminate();
    // a meter that never reported (fewer than four hardware threads) holds the facade's initial 0: no reading
    if (!reported && !cpuReportedRef.current) readings.length = 0;
    const value = cpuWindowFigure(readings);
    console.info(`[freeze-bounce] cpu window readings ${readings.join(",")} -> ${String(value)}`);
    return value;
  }, []);

  const freezeA = useCallback(async (s: Session): Promise<void> => {
    const unit = unitByUuid(s.project, s.units.freeze.address.uuid);
    if (unit === null) throw new Error("Synth A is not in the project");
    await withDeadline(s.project.audioUnitFreeze.freeze(unit), RENDER_DEADLINE_MS, "audioUnitFreeze.freeze");
    if (!s.project.audioUnitFreeze.isFrozen(unit)) throw new Error("Synth A did not freeze (a notice at the bottom says why)");
  }, []);

  const bounceB = useCallback(async (s: Session, options: AudioBounce.Options): Promise<void> => {
    const unit = unitByUuid(s.project, s.units.bounce.address.uuid);
    if (unit === null) throw new Error("Synth B is not in the project");
    const regions = regionsOf(unit).filter((region) => region instanceof NoteRegionBoxAdapter);
    await withDeadline(AudioBounce.bounce(s.project, s.project.env.sampleService, regions, options),
      RENDER_DEADLINE_MS, "AudioBounce.bounce");
    await waitForLoadingComplete(s.project);
    console.info("[freeze-bounce] units after bounce: " + s.project.rootBoxAdapter.audioUnits.adapters()
      .map((u) => `${u.label}@${u.indexField.getValue()}`).join(", "));
  }, []);

  /** Runs one piece of work with every button disabled; a second press while it runs is ignored. */
  const runBusy = useCallback(async (kind: "rebuilding" | "checking", work: () => Promise<void>): Promise<void> => {
    if (busyRef.current) return;
    const context = contextRef.current;
    if (context === null) return;
    busyRef.current = true;
    (kind === "rebuilding" ? setRebuilding : setChecking)(true);
    setError(null);
    try {
      if (context.state !== "running") await context.resume();
      await work();
    } catch (reason) {
      console.error("[freeze-bounce] " + message(reason));
      setError(message(reason));
    } finally {
      busyRef.current = false;
      (kind === "rebuilding" ? setRebuilding : setChecking)(false);
      setStage(null);
      refresh();
    }
  }, [refresh]);

  // ---- command strip ----

  const onFreezeToggle = useCallback(() => runBusy("rebuilding", async () => {
    const s = sessionRef.current;
    if (s === null) return;
    const unit = unitByUuid(s.project, s.units.freeze.address.uuid);
    if (unit === null) return;
    if (s.project.audioUnitFreeze.isFrozen(unit)) {
      s.project.audioUnitFreeze.unfreeze(unit);
      return;
    }
    if (cpuRef.current.live === null) {
      setStage(`Measuring the live CPU (${CPU_WINDOW_SECONDS} s of playback)…`);
      putCpu({ ...cpuRef.current, live: await measureCpu(s) });
    }
    setStage("Freezing Synth A…");
    await freezeA(s);
    setStage(`Measuring the CPU after Freeze (${CPU_WINDOW_SECONDS} s)…`);
    const value = await measureCpu(s);
    putCpu(withStage(cpuRef.current, conversionLabel(snapshotSides(s.project, s.units)), value));
  }), [runBusy, measureCpu, freezeA, putCpu]);

  const onBounce = useCallback(() => runBusy("rebuilding", async () => {
    const s = sessionRef.current;
    if (s === null) return;
    if (cpuRef.current.live === null) {
      setStage(`Measuring the live CPU (${CPU_WINDOW_SECONDS} s of playback)…`);
      putCpu({ ...cpuRef.current, live: await measureCpu(s) });
    }
    setStage("Bouncing Synth B…");
    await bounceB(s, bounceOptions);
    setStage(`Measuring the CPU after Bounce (${CPU_WINDOW_SECONDS} s)…`);
    const value = await measureCpu(s);
    putCpu(withStage(cpuRef.current, conversionLabel(snapshotSides(s.project, s.units)), value));
  }), [runBusy, measureCpu, bounceB, bounceOptions, putCpu]);

  // ---- changes ----

  const recordPass = useCallback(async (s: Session, name: string): Promise<[LaidOutRecording, LaidOutRecording]> => {
    const tap = tapRef.current;
    if (tap === null) throw new Error("no tap");
    const { engine } = s.project;
    const seconds = s.project.tempoMap.ppqnToSeconds(REGION_PPQN) + TAIL_SECONDS + STOP_MARGIN_SECONDS;
    setStage(`Recording ${name} (${seconds.toFixed(1)} s)…`);
    engine.stop(true);
    engine.setPosition(0);
    await sleep(300);
    tap.start();
    await sleep(100);
    engine.play();
    await sleep(seconds * 1000);
    engine.stop(true);
    const pass = await tap.stop();
    console.info(`[freeze-bounce] pass ${name}: ${pass[0].samples.length} frames, missing quanta ${pass[0].missingQuanta}/${pass[1].missingQuanta}, visibility ${document.visibilityState}`);
    return pass;
  }, []);


  /** Fresh project, live CPU, freeze A, CPU, bounce B, CPU: the state every change starts from. */
  const rebuildBaseline = useCallback(async (): Promise<{ s: Session; before: SideSnapshot }> => {
    setStage("Building a fresh project…");
    const s = await freshSession();
    setStage(`Measuring the live CPU (${CPU_WINDOW_SECONDS} s of playback)…`);
    const live = await measureCpu(s);
    setStage("Freezing Synth A…");
    await freezeA(s);
    setStage(`Measuring the CPU after Freeze (${CPU_WINDOW_SECONDS} s)…`);
    const afterFreeze = await measureCpu(s);
    setStage("Bouncing Synth B…");
    await bounceB(s, bounceOptions);
    setStage(`Measuring the CPU after Bounce (${CPU_WINDOW_SECONDS} s)…`);
    const afterBounce = await measureCpu(s);
    putCpu({ live, stages: [{ label: "A frozen", value: afterFreeze }, { label: "A frozen + B bounced", value: afterBounce }] });
    console.info(`[freeze-bounce] baseline cpu live ${String(live)} afterFreeze ${String(afterFreeze)} afterBounce ${String(afterBounce)}`);
    return { s, before: snapshotSides(s.project, s.units) };
  }, [freshSession, measureCpu, freezeA, bounceB, bounceOptions, putCpu]);

  const applyChange = useCallback((s: Session, id: Exclude<ChangeId, "save-reopen">): void => {
    const { project, units } = s;
    const { editing, api, boxGraph } = project;
    switch (id) {
      case "tempo":
        editing.modify(() => project.timelineBox.bpm.setValue(CHANGED_BPM));
        return;
      case "move-note":
        editing.modify(() => {
          for (const side of ["freeze", "bounce"] as const) {
            const box = boxGraph.findBox(padNoteUuid(side, MOVED_NOTE_INDEX)).unwrap(`the ${side} side's note`);
            if (!(box instanceof NoteEventBox)) throw new Error(`the ${side} side's note is not a note event`);
            box.pitch.setValue(PAD_NOTES[MOVED_NOTE_INDEX].pitch + MOVE_SEMITONES);
          }
        });
        return;
      case "undo":
        if (!editing.undo()) throw new Error("undo had nothing to undo");
        return;
      case "delete-source": {
        const a = unitByUuid(project, units.freeze.address.uuid);
        const b = unitByUuid(project, units.bounce.address.uuid);
        if (a === null || b === null) throw new Error("a source unit is already gone");
        editing.modify(() => { api.deleteAudioUnit(a.box); api.deleteAudioUnit(b.box); });
        return;
      }
    }
  }, []);

  const nowWords = (lanes: readonly LaneRow[], roles: readonly LaneRow["role"][]): string =>
    lanes.filter((lane) => roles.includes(lane.role))
      .map((lane) => `${lane.label}: ${lane.stateWord || "—"} (lane ${lane.index})`).join(" · ");

  const onChange = useCallback((id: ChangeId) => {
    void runBusy("rebuilding", async () => {
      const { s, before } = await rebuildBaseline();
      if (id === "save-reopen") {
        // the project's own save path into a second project on the same env; that project runs no engine
        setStage("Saving the project and loading it into a second project…");
        // `toArrayBuffer` is typed ArrayBufferLike; a project's bytes are a plain ArrayBuffer
        const reopened = Project.load(s.project.env, s.project.toArrayBuffer() as ArrayBuffer);
        try {
          const after = snapshotSides(reopened, s.units);
          const described = describeSides(before, after);
          const lanes = readLanes(reopened, s.units);
          const row: ChangeRow = {
            id: ++changeIdRef.current, change: id, freeze: described.freeze, bounce: described.bounce,
            freezeNow: after.freeze.unitExists ? nowWords(lanes, ["freeze"]) : "Synth A: not in the project",
            bounceNow: nowWords(lanes, ["bounce-source", "bounce-tape"]) || "no Synth B tracks",
            cpu: null, cpuNote: "not played: the reopened project runs no engine", sound: null,
          };
          const regions = lanes.filter((lane) => lane.role === "bounce-tape").flatMap((lane) => lane.regions)
            .map((region) => `${region.label}:${region.kind}${region.mute ? ":muted" : ""}`).join(",");
          console.info(`[freeze-bounce] change ${id}: freeze "${row.freeze}" [${row.freezeNow}] bounce "${row.bounce}" [${row.bounceNow}] tape regions ${regions || "none"}`);
          setChanges((rows) => [row, ...rows]);
        } finally {
          reopened.terminate();
        }
        return;
      }
      // Move a note: the mix before the move, after it, and after Unfreeze (the control: the live unit plays the edit)
      const beforePass = id === "move-note" ? await recordPass(s, "the mix before the move") : null;
      setStage(`${changeLabel(id)}…`);
      applyChange(s, id);
      await sleep(100);
      const after = snapshotSides(s.project, s.units);
      const described = describeSides(before, after);
      const lanes = readLanes(s.project, s.units);
      setStage(`Measuring the CPU after the change (${CPU_WINDOW_SECONDS} s)…`);
      const value = await measureCpu(s);
      let sound: string | null = null;
      if (beforePass !== null) {
        const rate = s.project.engine.sampleRate;
        const frames = Math.round((s.project.tempoMap.ppqnToSeconds(REGION_PPQN) + TAIL_SECONDS) * rate);
        const compare = (candidate: readonly LaidOutRecording[]): PassComparison[] => [0, 1].map((ch) =>
          comparePasses(trimAfterAnchor(beforePass[ch], frames), trimAfterAnchor(candidate[ch], frames), rate));
        const frozenAfter = await recordPass(s, "the mix after the move (still frozen)");
        const unit = unitByUuid(s.project, s.units.freeze.address.uuid);
        if (unit === null) throw new Error("Synth A is not in the project");
        s.project.audioUnitFreeze.unfreeze(unit);
        await sleep(300);
        const liveAfter = await recordPass(s, "the mix after Unfreeze (control)");
        const frozenLine = soundChangeLine(compare(frozenAfter));
        const controlLine = soundChangeLine(compare(liveAfter));
        sound = `sound, frozen, against before the move: ${frozenLine} · control, unfrozen: ${controlLine}`;
      }
      const row: ChangeRow = {
        id: ++changeIdRef.current, change: id,
        freeze: described.freeze, bounce: described.bounce,
        freezeNow: after.freeze.unitExists ? nowWords(lanes, ["freeze"]) : "Synth A: not in the project",
        bounceNow: nowWords(lanes, ["bounce-source", "bounce-tape"]) || "no Synth B tracks",
        cpu: cpuLine(cpuRef.current.live, value), cpuNote: null, sound,
      };
      console.info(`[freeze-bounce] change ${id}: freeze "${row.freeze}" [${row.freezeNow}] bounce "${row.bounce}" [${row.bounceNow}] cpu ${String(row.cpu)} sound ${String(row.sound)}`);
      setChanges((rows) => [row, ...rows]);
    });
  }, [runBusy, rebuildBaseline, applyChange, measureCpu, recordPass]);

  // ---- sound check ----


  const onRunCheck = useCallback(() => runBusy("checking", async () => {
    setCheckRows([]);
    setCheckState("running");
    try {
      setStage("Building a fresh project…");
      const s = await freshSession();
      putCpu(NO_FIGURES);
      const rate = s.project.engine.sampleRate;
      const live1 = await recordPass(s, "live pass 1");
      const live2 = await recordPass(s, "live pass 2");
      setStage("Freezing Synth A…");
      await freezeA(s);
      await sleep(300);
      const frozen = await recordPass(s, "the pass after Freeze");
      setStage("Bouncing Synth B…");
      await bounceB(s, bounceOptions);
      await sleep(300);
      const bounced = await recordPass(s, "the pass after Bounce");
      // compared from each pass's first sound: over the region alone, and over the region and two seconds of its tail
      const regionSeconds = s.project.tempoMap.ppqnToSeconds(REGION_PPQN);
      const compare = (reference: readonly LaidOutRecording[], candidate: readonly LaidOutRecording[], seconds: number): PassComparison[] => {
        const frames = Math.round(seconds * rate);
        return [0, 1].map((ch) => comparePasses(trimAfterAnchor(reference[ch], frames), trimAfterAnchor(candidate[ch], frames), rate));
      };
      const row = (id: SoundCheckRow["id"], label: string, reference: readonly LaidOutRecording[],
        candidate: readonly LaidOutRecording[], control: SoundCheckRow | null): SoundCheckRow => {
        const channels = compare(reference, candidate, regionSeconds + TAIL_SECONDS);
        const regionChannels = compare(reference, candidate, regionSeconds);
        const differences = channels.flatMap((c) => (c.kind === "measured" && c.firstDifferenceMs !== null ? [c.firstDifferenceMs] : []));
        const tailFrames = Math.round((regionSeconds + TAIL_SECONDS) * rate);
        const peaks = differences.length === 0 ? [] : [0, 1].flatMap((ch) => {
          const c = channels[ch];
          const peak = c.kind !== "measured" ? null : differencePeakDbAfter(trimAfterAnchor(reference[ch], tailFrames),
            trimAfterAnchor(candidate[ch], tailFrames), c.offsetFrames, Math.min(...differences), rate);
          return peak === null ? [] : [peak];
        });
        const referencePeakDb = passPeakDb(reference);
        return {
          id, label, channels, regionChannels, regionEndMs: regionSeconds * 1000, referencePeakDb,
          reading: guardLevel(control === null ? "control" : readChannels(channels, control.channels), referencePeakDb),
          regionReading: guardLevel(control === null ? "control" : readChannels(regionChannels, control.regionChannels), referencePeakDb),
          differencePeakDb: peaks.length === 0 ? null : Math.max(...peaks),
        };
      };
      const control = row("control", "Live vs live (control)", live1, live2, null);
      const rows: SoundCheckRow[] = [
        control,
        row("frozen", "Live vs frozen (Synth A frozen)", live2, frozen, control),
        row("bounced", "Frozen vs frozen + bounced (Synth B bounced)", frozen, bounced, control),
      ];
      for (const r of rows) console.info(`[freeze-bounce] check ${r.id} @${rate}: region ${JSON.stringify(r.regionChannels)} -> ${r.regionReading}; tail ${JSON.stringify(r.channels)} -> ${r.reading}; difference peak after ${String(r.differencePeakDb)}; reference peak ${r.referencePeakDb.toFixed(1)} dBFS`);
      setCheckRows(rows);
      setCheckState("done");
    } catch (reason) {
      setCheckState(`error:${message(reason)}`);
      throw reason;
    }
  }), [runBusy, freshSession, recordPass, freezeA, bounceB, bounceOptions, putCpu]);

  // ---- transport ----

  const onPlay = useCallback(async () => {
    const s = sessionRef.current;
    const context = contextRef.current;
    if (s === null || context === null || busyRef.current) return;
    try {
      if (context.state !== "running") await context.resume();
      s.project.engine.play();
    } catch (reason) {
      console.error("[freeze-bounce] play: " + message(reason));
      setError(message(reason));
    }
  }, []);
  const onStop = useCallback(() => sessionRef.current?.project.engine.stop(true), []);

  // ---- reads for the view ----

  // version: a commit, a freeze change or a finished action changes what the SDK reports
  const lanes = useMemo(() => (session === null ? [] : readLanes(session.project, session.units)), [session, version]);
  const sides = useMemo(() => (session === null ? null : snapshotSides(session.project, session.units)), [session, version]);
  const end = timelineEnd(lanes, REGION_PPQN + 2 * BAR_PPQN);
  const busy = pageBusy({ rebuilding, checking });
  const bpm = session === null ? BPM : session.project.timelineBox.bpm.getValue();
  const shownCpu = cpuLine(cpu.live, cpuNow);
  const meterPercent = cpuNow === null ? 0 : Math.min(100, Math.max(0, cpuNow));

  useEffect(() => {
    if (playheadRef.current !== null) playheadRef.current.dataset.end = String(end);
  }, [end]);

  return (
    <Theme appearance="dark" accentColor="amber" radius="medium" style={{ background: "var(--mc-bg)" }}>
      <style>{CONSOLE_STYLES + COMMAND_STRIP_STYLES + LANES_STYLES + PAGE_STYLES}</style>
      <GitHubCorner />
      <Container size="4" style={{ padding: "48px 16px 64px" }}>
        <BackLink />
        <header style={{ marginBottom: 24 }}>
          <div className="mc-kicker">Export — Freeze vs Bounce · OpenDAW SDK</div>
          <h1 className="mc-title" style={{ fontSize: "clamp(28px, 4.5vw, 44px)" }}>Freeze vs Bounce</h1>
          <p className="mc-intro">
            Two ways to turn a live synth into audio, side by side on two identical tracks: a Vaporisateur pad into a
            Reverb, four bars at {BPM} bpm. <strong>Freeze</strong> (on Synth A) has the engine play a rendered copy
            in place of the unit; nothing in the project changes. <strong>Bounce</strong> (on Synth B) writes the audio
            to a new Tape track and mutes the source. Try a change to see how each one reacts, and run the sound check to
            hear whether either sounds any different from the live track. The tracks below are read from the SDK, not
            drawn from a script. The CPU figure is the whole engine's (DSP-load measurement is on for this page).
          </p>
        </header>

        {error !== null && (
          <Callout.Root color="red" style={{ marginBottom: 12 }}><Callout.Text>{error}</Callout.Text></Callout.Root>
        )}

        <div className="fb-transport" id="fb-state" data-busy={busy} data-session={session?.generation ?? -1}
          data-cpu-live={cpu.live ?? ""} data-cpu-stages={cpu.stages.map((stage) => `${stage.label}=${stage.value ?? ""}`).join(";")}>
          <Button onClick={onPlay} disabled={session === null || busy || isPlaying} data-testid="play"><PlayIcon /> Play</Button>
          <Button variant="soft" onClick={onStop} disabled={session === null || busy} data-testid="stop"><StopIcon /> Stop</Button>
          <span className="fb-position" ref={positionRef} aria-label="Position">1.1.1</span>
          <Text size="2" color="gray" className="fb-num">{bpm} bpm</Text>
          {session === null && error === null && <Text size="1" color="gray">{status}</Text>}
          <div className="fb-cpu" aria-live="off">
            <span className="fb-cpu-label">Engine CPU</span>
            <span className="fb-meter" aria-hidden><span className="fb-meter-fill" style={{ width: `${meterPercent}%` }} /></span>
            <span className="fb-num" data-testid="cpu-line">{shownCpu}</span>
          </div>
          <div className="fb-cpu-stages fb-num" data-testid="cpu-stages">
            {[`both live ${figure(cpu.live)}`, ...cpu.stages.map((stage) => `${stage.label} ${figure(stage.value)}`)].join(" · ")}
            {" "}(median over {CPU_WINDOW_SECONDS} s from bar 1, the whole engine)
          </div>
        </div>
        {stage !== null && <Text size="1" color="amber" as="p" style={{ margin: "0 0 8px" }} aria-live="polite">{stage}</Text>}

        <CommandStrip
          busy={busy || session === null}
          frozen={sides?.freeze.frozen ?? false}
          freezeUnitExists={sides?.freeze.unitExists ?? false}
          onFreezeToggle={onFreezeToggle}
          canBounce={sides !== null && sides.bounce.sourceExists && sides.bounce.tapeUnit === null && !sides.bounce.sourceMuted}
          onBounce={onBounce}
          options={bounceOptions}
          onOptionsChange={setBounceOptions}
        />
        <FreezeBounceLanes lanes={lanes} end={end} playheadRef={playheadRef} />

        <Flex direction="column" gap="4" style={{ marginTop: 20 }}>
          <ChangesTable busy={busy} ready={session !== null} onChange={onChange} rows={changes} />
          <SoundCheckTable busy={busy} ready={session !== null} onRun={onRunCheck} rows={checkRows} state={checkState} />
        </Flex>

        <div style={{ marginTop: 40 }}><MoisesLogo /></div>
      </Container>
    </Theme>
  );
}

createRoot(document.getElementById("root")!).render(<FreezeBounceDemo />);
