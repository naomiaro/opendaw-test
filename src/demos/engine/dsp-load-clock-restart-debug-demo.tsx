// Repro for debug/2026-12-15-dsp-load-clock-restart/note.md (openDAW#644).
//
// With `debug.dspLoadMeasurement` on, the engine times every block on a clock that a worker writes into shared memory
// (`HRClockWorker`). Releasing the last lease stops the clock; the next lease starts it again (one worker that pauses since
// openDAW#652's fix; before it, each lease terminated the worker and the next made another). This page
// restarts the clock in several ways while a project plays, reads the engine's own per-block milliseconds
// (`engine.perfBuffer`) in the order the SDK reads them, and judges them against the wall time: blocks run one after
// another, so a window whose blocks add up to more time than passed was not timed by one clock.
//
// It also reads the shared slot itself. Before openDAW#644's fix each worker wrote its own `performance.now()`, so
// `slot - now` named the worker that wrote it and said how long a terminated worker goes on writing; every worker now
// writes epoch time, so that column reads nothing and the probe's slot age replaces it. The slot and the workers'
// births and terminations are seen through a wrapped `Worker` constructor; nothing in the SDK is changed.
//
// Arms: the preference left on (control); a Werkstatt that burns more than a block (positive control: a real overload
// reads as one and reaches `Project.handleCpuOverload`); the preference off for 300 ms, three times; off for 1.5 s; off
// for 3 s; one engine released before the next starts, twice; the 300 ms toggle again while a second project's engine
// holds a lease (control: the clock never restarts); eight quick toggles. `handleCpuOverload` is counted and passed
// through, with "stop-playback-when-overloading" at its default, true. Verdict: `judge` in dspLoadClock.ts.
//
// `?probe=long-off` runs only the control, one 300 ms toggle and `&repeats=` (default 5) toggles of `&offMs=` (default
// 10 000) ms, and reads the shared slot's age just before the preference comes back on, the delay to the clock's
// next write, and the longest block after (debug/2026-12-21-cpuload-stale-clock-after-long-off/note.md). Verdict:
// `judgeProbe`. The standing run is unchanged.
import React, { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { Badge, Button, Card, Code, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import "@radix-ui/themes/styles.css";
import { AnimationFrame } from "@opendaw/lib-dom";
import type { ppqn } from "@opendaw/lib-dsp";
import { InstrumentFactories, ScriptCompiler } from "@opendaw/studio-adapters";
import type { WerkstattDeviceBox } from "@opendaw/studio-boxes";
import { EffectFactories, StudioPreferences } from "@opendaw/studio-core";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { audioEffectsFieldOf } from "@/lib/adapterUtils";
import { DeadlineError, withDeadline } from "@/lib/deadline";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { uploadSummary } from "@/lib/audit/midiEffectBootstrap";
import {
  blockStats, blockMatchesStaleSlot, fileSlotRead, judge, judgeProbe, lingerMs, windowKind,
  type ArmKind, type ArmResult, type ClockSeen, type ProbeReading, type ProbeVerdict, type Verdict,
} from "@/lib/audit/dspLoadClock";

const BEFORE_MS = 1000;
// past the two seconds a terminated worker goes on writing, with a `cpuLoad` update to spare
const AFTER_MS = 3200;
const RECOVERY_MS = 1000;
const SHORT_OFF_MS = 300;
const MIDDLE_OFF_MS = 1500;
const LONG_OFF_MS = 3000;
const LOAD_UNITS = 4;
const params = new URLSearchParams(location.search);
const PROBE = params.get("probe") === "long-off";
const PROBE_REPEATS = Math.max(1, Number(params.get("repeats") ?? 5) || 5);
const PROBE_OFF_MS = Math.max(3000, Number(params.get("offMs") ?? 10_000) || 10_000);
const FIRST_WRITE_WAIT_MS = 1000;
// probe only: a Werkstatt that burns this long per block (Date.now() resolution: between ms − 1 and ms), so the new
// worker's first write more often lands inside a render. 0 leaves the project as it is.
const PROBE_RENDER_MS = Math.max(0, Math.min(2, Number(params.get("renderMs") ?? 0) || 0));
const SLOT_BURST_MS = 1;
const CLOCK_BUFFER_BYTES = [8, 16];
const BURN_MS = 4;
const burnScript = (ms: number) => `class Processor {
  process({src, out}, {s0, s1}) {
    const until = Date.now() + ${ms}
    while (Date.now() < until) {}
    for (let i = s0; i < s1; i++) { out[0][i] = src[0][i]; out[1][i] = src[1][i] }
  }
}`;
const BURN_SCRIPT = burnScript(BURN_MS);

type ClockWorker = { readonly createdAt: number; terminatedAt: number | null };
type Row = ArmResult & {
  readonly label: string;
  /** the lease to lease gap: last worker terminated → next worker made; null when the clock did not restart */
  readonly gapMs: number | null;
  /** how long the terminated worker's clock still appeared in the slot */
  readonly lingerMs: number | null;
  /** `engine.cpuLoad` values reported from the restart to the end of the arm */
  readonly cpuLoad: readonly number[];
  /** the position still advanced at the end of the window after the restart */
  readonly playingAtEnd: boolean;
  /** what `engine.isPlaying` said at that moment */
  readonly isPlayingAtEnd: boolean;
  /** the probe's slot readings, on a probe arm only */
  readonly probe: ProbeReading | null;
};
type Final = { verdict: Verdict | ProbeVerdict | "HUNG" | "THREW"; reason: string };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function measure(stage: (name: string) => void, onRow: (row: Row) => void): Promise<{ final: Final; footing: object }> {
  if (navigator.hardwareConcurrency < 4) {
    return { final: { verdict: "INCONCLUSIVE", reason: "fewer than four hardware threads: the SDK never starts its clock" }, footing: {} };
  }
  const cleanup: Array<() => void> = [];
  try {
    const NativeWorker = window.Worker;
    const workers: ClockWorker[] = [];
    let slot: Float64Array | null = null;
    window.Worker = class extends NativeWorker {
      #clock: { createdAt: number; terminatedAt: number | null } | null = null;
      override postMessage(message: unknown, ...rest: unknown[]): void {
        // the clock worker's only message is its shared buffer: the slot, and since openDAW#652's fix a run flag behind it
        if (message instanceof SharedArrayBuffer && CLOCK_BUFFER_BYTES.includes(message.byteLength)) {
          slot = new Float64Array(message, 0, 1);
          this.#clock = { createdAt: performance.now(), terminatedAt: null };
          workers.push(this.#clock);
        }
        (super.postMessage as (...args: unknown[]) => void)(message, ...rest);
      }
      override terminate(): void {
        if (this.#clock !== null) this.#clock.terminatedAt = performance.now();
        super.terminate();
      }
    };
    cleanup.push(() => { window.Worker = NativeWorker; });

    stage("init");
    const { project, audioContext } = await withDeadline(initializeOpenDAW({ bpm: 120 }), 90_000, "init");
    if (audioContext.state !== "running") await withDeadline(audioContext.resume(), 10_000, "resume");
    const { api, editing, engine, timelineBox } = project;
    const budgetMs = 128 / audioContext.sampleRate * 1000;

    const { debug, metronome } = engine.preferences.settings;
    const before = { measure: debug.dspLoadMeasurement, metronome: metronome.enabled, stop: StudioPreferences.settings.engine["stop-playback-when-overloading"] };
    cleanup.push(() => {
      engine.stop(true);
      debug.dspLoadMeasurement = before.measure;
      metronome.enabled = before.metronome;
      StudioPreferences.settings.engine["stop-playback-when-overloading"] = before.stop;
    });
    metronome.enabled = false;
    StudioPreferences.settings.engine["stop-playback-when-overloading"] = true;

    let overloadCalls = 0;
    const passThrough = project.handleCpuOverload.bind(project);
    project.handleCpuOverload = () => { overloadCalls++; passThrough(); };

    stage("build");
    const master = project.rootBoxAdapter.audioUnits.adapters().find((unit) => unit.isOutput);
    if (master === undefined) throw new Error("no output unit");
    editing.modify(() => {
      master.box.volume.setValue(-200); // nothing is heard, whatever engine is connected to the speakers
      timelineBox.loopArea.enabled.setValue(false);
    });
    const units = Array.from({ length: LOAD_UNITS }, () => {
      const { audioUnitBox, trackBox } = editing.modify(() => api.createInstrument(InstrumentFactories.Vaporisateur)).unwrap("createInstrument");
      editing.modify(() => {
        const region = api.createNoteRegion({ trackBox, position: 0 as ppqn, duration: 3840 * 400 as ppqn, loopDuration: 3840 as ppqn, name: "load" });
        [48, 55, 60, 64].forEach((pitch) => api.createNoteEvent({ owner: region, position: 0 as ppqn, duration: 3600 as ppqn, pitch, velocity: 0.8 }));
      });
      const effects = audioEffectsFieldOf(project, audioUnitBox);
      editing.modify(() => api.insertEffect(effects, EffectFactories.AudioNamed.Reverb));
      return audioUnitBox;
    });
    const awaitLoaded = async () => {
      if (!await withDeadline(engine.queryLoadingComplete(), 30_000, "queryLoadingComplete")) throw new Error("queryLoadingComplete returned false");
    };
    await awaitLoaded();

    // One frame loop reads the blocks, in order, and a millisecond of the slot.
    let blocks: number[] = [];
    let clocks: ClockSeen[] = [];
    let readIndex = engine.perfIndex;
    let lastFrame = performance.now();
    let longestFrameGap = 0;
    const workletSubscription = engine.subscribeWorkletChanged(() => { readIndex = 0; });
    cleanup.push(() => workletSubscription.terminate());
    const frames = AnimationFrame.add(() => {
      const now = performance.now();
      longestFrameGap = Math.max(longestFrameGap, now - lastFrame);
      lastFrame = now;
      const { perfBuffer, perfIndex } = engine;
      while (perfBuffer.length > 0 && readIndex !== perfIndex) {
        blocks.push(perfBuffer[readIndex]);
        readIndex = (readIndex + 1) % perfBuffer.length;
      }
      if (slot === null) return;
      const first = slot[0];
      let moved = false;
      const reads: Array<[number, number]> = [];
      while (performance.now() - now < SLOT_BURST_MS) {
        const value = slot[0];
        moved ||= value !== first;
        reads.push([value, performance.now()]);
      }
      // a slot that stands still is written by nobody
      if (moved) reads.forEach(([value, at]) => fileSlotRead(clocks, value, at));
    });
    cleanup.push(() => frames.terminate());

    const loads: number[] = [];
    const loadSubscription = engine.cpuLoad.subscribe((owner) => loads.push(owner.getValue()));
    cleanup.push(() => loadSubscription.terminate());

    const assertFooting = () => {
      if (audioContext.state !== "running") throw new Error(`the AudioContext is ${audioContext.state}`);
      if (document.visibilityState !== "visible") throw new Error("the document is hidden: the engine's view stands still");
      // the ring holds 512 blocks; past that the order is lost
      if (longestFrameGap > 400 * budgetMs) throw new Error(`no frame for ${Math.round(longestFrameGap)} ms: blocks were overwritten unread`);
    };
    const collect = async (ms: number, carriedMs = 0, offMs = 0) => {
      const started = performance.now();
      await sleep(ms);
      assertFooting();
      const wallMs = performance.now() - started + carriedMs;
      return blockStats(blocks, wallMs, budgetMs, wallMs - offMs);
    };
    const openWindow = () => { blocks = []; longestFrameGap = 0; };
    const play = async () => {
      engine.play();
      await withDeadline((async () => { while (!engine.isPlaying.getValue()) await sleep(10); })(), 10_000, "play");
    };

    // `isPlaying` can still read true on an engine an overload put to sleep, so the transport is judged by its position
    const advancing = async () => {
      const from = engine.position.getValue();
      await sleep(200);
      return engine.position.getValue() !== from;
    };
    const ensurePlaying = async () => {
      if (await advancing()) return;
      await play();
      await sleep(500);
      if (!await advancing()) throw new Error("the transport does not advance after play()");
    };

    const arms: Row[] = [];
    /** `act` restarts the clock (or not); the window after it starts at its call, so its own duration counts as wall time. It returns
     *  how much of that the engine was not measuring. */
    const runArm = async (arm: ArmKind, label: string, act: () => Promise<number>, afterwards?: () => Promise<void>) => {
      stage(label);
      await ensurePlaying();
      clocks = [];
      openWindow();
      const beforeStats = await collect(BEFORE_MS);
      const workersBefore = workers.length;
      const callsBefore = overloadCalls;
      openWindow();
      loads.length = 0;
      const actedAt = performance.now();
      const offMs = await act();
      const after = await collect(AFTER_MS, performance.now() - actedAt, offMs);
      const playingAtEnd = await advancing();
      const isPlayingAtEnd = engine.isPlaying.getValue();
      const calls = overloadCalls - callsBefore;
      if (afterwards !== undefined) await afterwards();
      await ensurePlaying();
      openWindow();
      const recovery = await collect(RECOVERY_MS);
      const last = workersBefore > 0 ? workers[workersBefore - 1] : undefined;
      const next = workers[workersBefore];
      const probe = slotOnToggle === null ? null : { ...slotOnToggle, afterMaxMs: after.maxMs, afterCoverage: after.coverage };
      slotOnToggle = null;
      const row: Row = {
        arm, label, before: beforeStats, after, recovery, overloadCalls: calls, playingAtEnd, isPlayingAtEnd, cpuLoad: [...loads], probe,
        gapMs: next === undefined || last === undefined || last.terminatedAt === null ? null : next.createdAt - last.terminatedAt,
        lingerMs: last === undefined || last.terminatedAt === null ? null : lingerMs(clocks, last.terminatedAt),
      };
      arms.push(row);
      onRow(row);
      console.log(`[dsp-load-clock] ${label}: ${windowKind(after)} ${JSON.stringify(row)}`);
    };
    const toggle = async (offMs: number) => {
      debug.dspLoadMeasurement = false;
      await sleep(offMs);
      debug.dspLoadMeasurement = true;
      return offMs;
    };
    // The clock's slot (`HRClockWorker.sab`): its age just before the preference comes back on is the stale
    // start the next block can read, whichever way the race between the flag and the clock's next write goes.
    let slotOnToggle: Pick<ProbeReading, "offMs" | "slotAgeMs" | "firstWriteMs"> | null = null;
    const probeToggle = async (offMs: number) => {
      debug.dspLoadMeasurement = false;
      await sleep(offMs);
      const held = slot === null ? 0 : slot[0];
      const slotAgeMs = held === 0 ? null : performance.timeOrigin + performance.now() - held;
      debug.dspLoadMeasurement = true;
      const flippedAt = performance.now();
      let firstWriteMs: number | null = null;
      while (performance.now() - flippedAt < FIRST_WRITE_WAIT_MS) {
        if (slot !== null && slot[0] !== held) { firstWriteMs = performance.now() - flippedAt; break; }
        await sleep(1);
      }
      slotOnToggle = { offMs, slotAgeMs, firstWriteMs };
      return offMs;
    };

    debug.dspLoadMeasurement = true;
    await play();
    await sleep(3000);

    await runArm("left-on", "preference left on (control)", async () => 0);

    if (PROBE) {
      if (PROBE_RENDER_MS > 0) {
        stage(`a Werkstatt burning up to ${PROBE_RENDER_MS} ms per block`);
        const box = editing.modify(() => api.insertEffect(audioEffectsFieldOf(project, units[0]), EffectFactories.AudioNamed.Werkstatt) as WerkstattDeviceBox).unwrap("insertEffect");
        const probeCompiler = ScriptCompiler.create({ headerTag: "werkstatt", registryName: "werkstattProcessors", functionName: "werkstatt" });
        await withDeadline(probeCompiler.compile(audioContext, editing, box, burnScript(PROBE_RENDER_MS)), 10_000, "compile");
        await sleep(1000);
      }
      await runArm("probe-short-off", `probe: preference off ${SHORT_OFF_MS} ms, then on (control)`, () => probeToggle(SHORT_OFF_MS));
      for (let i = 1; i <= PROBE_REPEATS; i++) {
        await runArm("probe-long-off", `probe: preference off ${PROBE_OFF_MS / 1000} s, then on (${i})`, () => probeToggle(PROBE_OFF_MS));
      }
      const readings = (kind: ArmKind) => arms.filter((row) => row.arm === kind).flatMap((row) => row.probe === null ? [] : [row.probe]);
      const [leftOn] = arms;
      const probeFinal = leftOn === undefined || windowKind(leftOn.after) !== "clean"
        ? { verdict: "INCONCLUSIVE" as const, reason: "control: the preference left on does not read clean" }
        : judgeProbe(readings("probe-short-off"), readings("probe-long-off"));
      return { final: probeFinal, footing: { mode: "probe-long-off", offMs: PROBE_OFF_MS, repeats: PROBE_REPEATS, renderMs: PROBE_RENDER_MS, sampleRate: audioContext.sampleRate, budgetMs } };
    }

    const compiler = ScriptCompiler.create({ headerTag: "werkstatt", registryName: "werkstattProcessors", functionName: "werkstatt" });
    const effects = audioEffectsFieldOf(project, units[0]);
    let burner: WerkstattDeviceBox | null = null;
    await runArm("overload", `a real overload, ${BURN_MS} ms of work per block (positive control)`, async () => {
      const box = editing.modify(() => api.insertEffect(effects, EffectFactories.AudioNamed.Werkstatt) as WerkstattDeviceBox).unwrap("insertEffect");
      burner = box;
      await withDeadline(compiler.compile(audioContext, editing, box, BURN_SCRIPT), 10_000, "compile");
      return 0;
    }, async () => {
      editing.modify(() => burner?.delete());
      await sleep(500);
    });

    for (let i = 1; i <= 3; i++) await runArm("toggle", `preference off ${SHORT_OFF_MS} ms, then on (${i})`, () => toggle(SHORT_OFF_MS));
    await runArm("toggle", `preference off ${MIDDLE_OFF_MS / 1000} s, then on`, () => toggle(MIDDLE_OFF_MS));
    await runArm("toggle-long-off", `preference off ${LONG_OFF_MS / 1000} s, then on`, () => toggle(LONG_OFF_MS));

    const startEngine = async () => {
      const worklet = project.startAudioWorklet();
      await withDeadline(worklet.isReady(), 30_000, "the new engine's isReady");
      await awaitLoaded();
      await play();
    };
    for (let i = 1; i <= 2; i++) {
      await runArm("engine-gap", `engine released, then the next one started (${i})`, async () => {
        const released = performance.now();
        engine.releaseWorklet();
        await startEngine();
        return performance.now() - released;
      });
    }

    stage("a second engine");
    const holder = project.copy();
    cleanup.push(() => holder.terminate());
    const holderWorklet = holder.startAudioWorklet();
    await withDeadline(holderWorklet.isReady(), 30_000, "the second engine's isReady");
    holder.engine.preferences.settings.debug.dspLoadMeasurement = true;
    await sleep(500);
    const workersHeld = workers.length;
    await runArm("toggle-leased", `preference off ${SHORT_OFF_MS} ms, then on, a second engine holding a lease (control)`, () => toggle(SHORT_OFF_MS));
    // The SDK keeps one paused worker, so this holds with or without the lease.
    if (workers.length !== workersHeld) throw new Error("the clock restarted although a second engine held a lease");
    holder.engine.releaseWorklet();
    holder.terminate();
    await sleep(500);

    // restarts in quick succession: a run of over-budget blocks is what could stop playback
    await runArm("toggle-burst", "eight toggles, 100 ms off, 100 ms on", async () => {
      for (let n = 0; n < 8; n++) { await toggle(100); await sleep(100); }
      return 800;
    });

    return {
      final: judge(arms),
      footing: { sampleRate: audioContext.sampleRate, budgetMs, hardwareConcurrency: navigator.hardwareConcurrency, crossOriginIsolated },
    };
  } finally {
    for (const undo of cleanup.reverse()) { try { undo(); } catch (error) { console.warn(`[dsp-load-clock] cleanup: ${String(error)}`); } }
  }
}

const num = (value: number) => (value >= 100 ? Math.round(value).toString() : value.toFixed(2));

const App: React.FC = () => {
  const [state, setState] = useState<"idle" | "running" | "done">("idle");
  const [current, setCurrent] = useState("");
  const [final, setFinal] = useState<Final | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [upload, setUpload] = useState("pending");

  const run = useCallback(() => {
    setState("running");
    const collected: Row[] = [];
    let at = "";
    measure((name) => { at = name; setCurrent(name); }, (row) => { collected.push(row); setRows([...collected]); })
      .catch((error: unknown) => ({
        final: { verdict: error instanceof DeadlineError ? "HUNG" : "THREW", reason: `${at}: ${String(error)}` } satisfies Final, footing: {},
      }))
      .then(async ({ final: result, footing }) => {
        console.log(`[dsp-load-clock] ${result.verdict}: ${result.reason}`);
        setFinal(result);
        setState("done");
        const runToken = Date.now();
        try {
          await uploadSummary(`dsp-load-clock-restart${PROBE ? "-probe" : ""}-${runToken}.json`, { runToken, sdkVersion: OPENDAW_SDK_VERSION, userAgent: navigator.userAgent, ...footing, ...result, rows: collected });
          setUpload("uploaded");
        } catch (error) {
          console.warn(`[dsp-load-clock] summary not uploaded: ${String(error)}`);
          setUpload("failed");
        }
      });
  }, []);

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="4" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3"><MoisesLogo /><Heading size="7">DSP load across a clock restart</Heading></Flex>
          <DebugLinkBar links={[{ label: "openDAW#644", href: "https://github.com/andremichelle/openDAW/issues/644", kind: "note" }, {
            label: "openDAW#652 (?probe=long-off)", href: "https://github.com/andremichelle/openDAW/issues/652", kind: "note" }, {
            label: "Note: debug/2026-12-15-dsp-load-clock-restart/note.md", kind: "note",
            href: "https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-15-dsp-load-clock-restart/note.md",
          }]} />
          <Text size="2" color="gray">
            Plays a synth with <Code>debug.dspLoadMeasurement</Code> on, restarts the clock behind it and reads every block's
            measured milliseconds. Blocks that add up to more time than passed were not timed by one clock. SDK {OPENDAW_SDK_VERSION}.
            Nothing is heard, no hardware, about 80 seconds, one run per load. Keep the tab visible.
            {PROBE && ` Probe mode: one ${SHORT_OFF_MS} ms toggle and ${PROBE_REPEATS} toggles of ${PROBE_OFF_MS / 1000} s, reading the clock slot's age when measurement comes back on.`}
          </Text>
          <Flex gap="3" align="center">
            <Button id="run" onClick={run} disabled={state !== "idle"}>Run</Button>
            {state === "running" && <Badge color="amber">running: {current}</Badge>}
            {final !== null && (
              <Badge id="verdict" data-verdict={final.verdict} data-upload={upload} size="2"
                color={final.verdict === "BUG PRESENT" ? "red" : final.verdict === "FIXED" || final.verdict === "SLOT FRESH" ? "green" : "gray"}>{final.verdict}</Badge>
            )}
          </Flex>
          {final !== null && <Text size="2" id="message">{final.reason}</Text>}
          <Card>
            <Table.Root size="1">
              <Table.Header>
                <Table.Row>
                  {["arm", "before: median / max ms", "after: over budget / blocks", "longest run", "max ms", "sum / wall ms", "cpuLoad % reported", "old clock still written, ms", "overload handler", "end: max ms", ...(PROBE ? ["slot age at on, ms", "first write, ms"] : [])]
                    .map((title) => <Table.ColumnHeaderCell key={title}>{title}</Table.ColumnHeaderCell>)}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {rows.map((row) => (
                  <Table.Row key={row.label} data-arm={row.arm} data-after={windowKind(row.after)}
                    data-stale-block={row.probe === null ? undefined : String(blockMatchesStaleSlot(row.probe))}>
                    <Table.RowHeaderCell>{row.label}</Table.RowHeaderCell>
                    <Table.Cell>{num(row.before.medianMs)} / {num(row.before.maxMs)}</Table.Cell>
                    <Table.Cell>{row.after.overBudget} / {row.after.blocks}</Table.Cell>
                    <Table.Cell>{row.after.longestRun}</Table.Cell>
                    <Table.Cell>{num(row.after.maxMs)}</Table.Cell>
                    <Table.Cell>
                      <Badge color={windowKind(row.after) === "impossible" ? "red" : "gray"}>{num(row.after.sumMs)} / {num(row.after.wallMs)}</Badge>
                    </Table.Cell>
                    <Table.Cell>{row.cpuLoad.join(", ")}</Table.Cell>
                    <Table.Cell>{row.lingerMs === null ? "—" : Math.round(row.lingerMs)}</Table.Cell>
                    <Table.Cell>{row.overloadCalls === 0 ? "not called" : `called ${row.overloadCalls}×${row.playingAtEnd ? "" : ", playback stopped"}`}</Table.Cell>
                    <Table.Cell>{num(row.recovery.maxMs)}</Table.Cell>
                    {PROBE && <Table.Cell>{row.probe === null ? "—" : row.probe.slotAgeMs === null ? "0 (no clock)" : num(row.probe.slotAgeMs)}</Table.Cell>}
                    {PROBE && <Table.Cell>{row.probe?.firstWriteMs == null ? "—" : num(row.probe.firstWriteMs)}</Table.Cell>}
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Root>
          </Card>
        </Flex>
      </Container>
    </Theme>
  );
};

createRoot(document.getElementById("root")!).render(<App />);
