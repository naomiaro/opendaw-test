// Repro for debug/2026-12-18-engine-sleep-is-playing/note.md (openDAW#645).
//
// `engine.sleep()` is how the SDK stops playback on an overload (`Project.handleCpuOverload`,
// `BufferUnderrunDetector`). It sets `isPlaying` to false, stops the transport and halts the DSP. This page puts a
// playing engine to sleep and reads what `engine.isPlaying` says once the engine's next state has arrived, beside the
// position and the output level. Then it presses a play/stop button the way an app wires one
// (`isPlaying ? stop() : play()`) three times. Then it sleeps the engine again and calls `engine.wake()` alone, which
// lets it render, and last calls `wake()` in the same task as an overload.
//
// Controls: playing; a plain stop; a sleep while already stopped; `engine.play()` called directly, which must wake the
// engine. `Project.handleCpuOverload()` is called directly; a real overload reaching it is measured on
// `dsp-load-clock-restart-debug-demo.html`. Verdict: `judge` in sleepTransport.ts. The output goes to an analyser and
// a muted gain, so nothing is heard.
import React, { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { Badge, Button, Card, Code, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import "@radix-ui/themes/styles.css";
import type { ppqn } from "@opendaw/lib-dsp";
import { InstrumentFactories } from "@opendaw/studio-adapters";
import { StudioPreferences } from "@opendaw/studio-core";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { DeadlineError, withDeadline } from "@/lib/deadline";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { uploadSummary } from "@/lib/audit/midiEffectBootstrap";
import { judge, type StepId, type StepRead, type Verdict } from "@/lib/audit/sleepTransport";

const WINDOW_MS = 1200;
const LABELS: Record<StepId, string> = {
  playing: "engine.play() (control)",
  stop: "engine.stop(true) (control)",
  "sleep-while-stopped": "engine.sleep() while stopped (control)",
  sleep: "engine.sleep() while playing",
  "toggle-1": "play/stop button, press 1",
  "toggle-2": "play/stop button, press 2",
  "toggle-3": "play/stop button, press 3",
  play: "engine.play() (control: wakes the engine)",
  "sleep-2": "engine.sleep() while playing, again",
  wake: "engine.wake(), nothing called in between",
  overload: "project.handleCpuOverload() while playing",
  "play-again": "engine.play() (control: wakes the engine)",
  "overload-wake": "project.handleCpuOverload(), then engine.wake() at once",
};
type Final = { verdict: Verdict | "HUNG" | "THREW"; reason: string };
/** `isPlaying` changes within the step, as ms after the call */
type Row = StepRead & { readonly changes: readonly string[] };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function measure(stage: (name: string) => void, onRow: (row: Row) => void): Promise<Final> {
  const cleanup: Array<() => void> = [];
  try {
    stage("init");
    let tap: AnalyserNode | null = null;
    const { project, audioContext } = await withDeadline(initializeOpenDAW({
      bpm: 120,
      engineTap: (node) => {
        const { context } = node;
        const analyser = context.createAnalyser();
        analyser.fftSize = 8192;
        const mute = context.createGain();
        mute.gain.value = 0;
        node.disconnect(context.destination);
        node.connect(analyser, 0);
        analyser.connect(mute).connect(context.destination);
        tap = analyser;
      },
    }), 90_000, "init");
    if (tap === null) throw new Error("engineTap never ran");
    const analyser: AnalyserNode = tap;
    if (audioContext.state !== "running") await withDeadline(audioContext.resume(), 10_000, "resume");
    const { api, editing, engine, timelineBox } = project;
    const { metronome } = engine.preferences.settings;
    const { engine: studio } = StudioPreferences.settings;
    const before = { metronome: metronome.enabled, stop: studio["stop-playback-when-overloading"] };
    cleanup.push(() => {
      engine.wake();
      engine.stop(true);
      metronome.enabled = before.metronome;
      studio["stop-playback-when-overloading"] = before.stop;
    });
    metronome.enabled = false;
    studio["stop-playback-when-overloading"] = true;

    stage("build");
    const { trackBox } = editing.modify(() => api.createInstrument(InstrumentFactories.Vaporisateur)).unwrap("createInstrument");
    editing.modify(() => {
      timelineBox.loopArea.enabled.setValue(false);
      const region = api.createNoteRegion({ trackBox, position: 0 as ppqn, duration: 3840 * 64 as ppqn, loopDuration: 3840 as ppqn, name: "tone" });
      api.createNoteEvent({ owner: region, position: 0 as ppqn, duration: 3840 as ppqn, pitch: 60, velocity: 0.8 });
    });
    if (!await withDeadline(engine.queryLoadingComplete(), 30_000, "queryLoadingComplete")) throw new Error("queryLoadingComplete returned false");

    const buffer = new Float32Array(analyser.fftSize);
    const reads = new Map<StepId, StepRead>();
    const step = async (id: StepId, act: () => StepRead["called"] | void) => {
      stage(LABELS[id]);
      const started = performance.now();
      const changes: string[] = [];
      const subscription = engine.isPlaying.subscribe((owner) => changes.push(`${owner.getValue()} after ${(performance.now() - started).toFixed(1)} ms`));
      try {
        const called = act() ?? null;
        const atOnce = engine.isPlaying.getValue();
        await sleep(WINDOW_MS / 2);
        const from = engine.position.getValue();
        await sleep(WINDOW_MS / 2);
        if (audioContext.state !== "running") throw new Error(`the AudioContext is ${audioContext.state}`);
        if (document.visibilityState !== "visible") throw new Error("the document is hidden: the engine's view stands still");
        analyser.getFloatTimeDomainData(buffer);
        const row: Row = {
          step: id, atOnce, settled: engine.isPlaying.getValue(), moved: engine.position.getValue() - from,
          rms: Math.sqrt(buffer.reduce((sum, x) => sum + x * x, 0) / buffer.length), called, changes,
        };
        reads.set(id, row);
        onRow(row);
        console.log(`[engine-sleep] ${LABELS[id]}: ${JSON.stringify(row)}`);
      } finally {
        subscription.terminate();
      }
    };
    const press = (): "play" | "stop" => {
      if (engine.isPlaying.getValue()) { engine.stop(true); return "stop"; }
      engine.play();
      return "play";
    };

    await step("playing", () => engine.play());
    await step("stop", () => engine.stop(true));
    await step("sleep-while-stopped", () => engine.sleep());
    engine.play();
    await sleep(500);
    await step("sleep", () => engine.sleep());
    await step("toggle-1", press);
    await step("toggle-2", press);
    await step("toggle-3", press);
    await step("play", () => engine.play());
    await step("sleep-2", () => engine.sleep());
    await step("wake", () => engine.wake());
    engine.play();
    await sleep(500);
    await step("overload", () => project.handleCpuOverload());
    await step("play-again", () => engine.play());
    await step("overload-wake", () => { project.handleCpuOverload(); engine.wake(); });
    return judge(reads);
  } finally {
    for (const undo of cleanup.reverse()) { try { undo(); } catch (error) { console.warn(`[engine-sleep] cleanup: ${String(error)}`); } }
  }
}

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
      .catch((error: unknown): Final => ({ verdict: error instanceof DeadlineError ? "HUNG" : "THREW", reason: `${at}: ${String(error)}` }))
      .then(async (result) => {
        console.log(`[engine-sleep] ${result.verdict}: ${result.reason}`);
        setFinal(result);
        setState("done");
        const runToken = Date.now();
        try {
          await uploadSummary(`engine-sleep-is-playing-${runToken}.json`, { runToken, sdkVersion: OPENDAW_SDK_VERSION, userAgent: navigator.userAgent, ...result, rows: collected });
          setUpload("uploaded");
        } catch (error) {
          console.warn(`[engine-sleep] summary not uploaded: ${String(error)}`);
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
          <Flex align="center" gap="3"><MoisesLogo /><Heading size="7">isPlaying on a sleeping engine</Heading></Flex>
          <DebugLinkBar links={[{ label: "openDAW#645", href: "https://github.com/andremichelle/openDAW/issues/645", kind: "note" }, {
            label: "Note: debug/2026-12-18-engine-sleep-is-playing/note.md", kind: "note",
            href: "https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-18-engine-sleep-is-playing/note.md",
          }]} />
          <Text size="2" color="gray">
            Puts a playing engine to sleep, as the SDK does on an overload, and compares <Code>engine.isPlaying</Code> with the
            position and the output. SDK {OPENDAW_SDK_VERSION}. Nothing is heard, no hardware, about 20 seconds, one run per
            load. Keep the tab visible.
          </Text>
          <Flex gap="3" align="center">
            <Button id="run" onClick={run} disabled={state !== "idle"}>Run</Button>
            {state === "running" && <Badge color="amber">running: {current}</Badge>}
            {final !== null && (
              <Badge id="verdict" data-verdict={final.verdict} data-upload={upload} size="2"
                color={final.verdict === "BUG PRESENT" ? "red" : final.verdict === "FIXED" ? "green" : "gray"}>{final.verdict}</Badge>
            )}
          </Flex>
          {final !== null && <Text size="2" id="message">{final.reason}</Text>}
          <Card>
            <Table.Root size="1">
              <Table.Header>
                <Table.Row>
                  {["step", "button called", "isPlaying at once", "isPlaying settled", "changes", "position moved, pulses", "output RMS"]
                    .map((title) => <Table.ColumnHeaderCell key={title}>{title}</Table.ColumnHeaderCell>)}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {rows.map((row) => (
                  <Table.Row key={row.step} data-step={row.step}>
                    <Table.RowHeaderCell>{LABELS[row.step]}</Table.RowHeaderCell>
                    <Table.Cell>{row.called ?? ""}</Table.Cell>
                    <Table.Cell>{String(row.atOnce)}</Table.Cell>
                    <Table.Cell><Badge color={row.settled === row.moved > 0 ? "gray" : "red"}>{String(row.settled)}</Badge></Table.Cell>
                    <Table.Cell>{row.changes.join(", ")}</Table.Cell>
                    <Table.Cell>{Math.round(row.moved)}</Table.Cell>
                    <Table.Cell>{row.rms.toExponential(1)}</Table.Cell>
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
