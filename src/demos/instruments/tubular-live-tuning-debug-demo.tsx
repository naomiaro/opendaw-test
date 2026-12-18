// Tubular live tuning — unlisted page (debug/2026-12-18-tubular-live-tuning/note.md).
//
//   tubular-live-tuning-debug-demo.html[?rate=48000|44100]
//
// Does a Tubular that already exists follow a change of the project's A4 (RootBox.baseFrequency)? Offline renders cannot
// tell: each one starts a fresh device at the A4 it is given. So this plays the live engine three times (A4 440, 466.16,
// 440 again), the transport stopped in between, and reads the pitch of one held key 60 per instrument off an analyser:
// Vaporisateur (the control), a Tubular created before the change, and a second Tubular created after A4 was raised.
// The engine's output is routed through a zero gain: nothing is heard. Judge: src/lib/audit/tubularLiveTuning.ts.
//
// DOM contract: #verdict[data-verdict] walks pending → running → BUG PRESENT | FIXED | INCONCLUSIVE | HUNG | THREW;
// the readings go to the dev server's /__verify sink as tubular-live-tuning-<runToken>.json, #verdict[data-upload] then
// reads uploaded | no-sink (a host without the sink) | failed.
import React, { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ppqn } from "@opendaw/lib-dsp";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import { InstrumentFactories } from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { DeadlineError, withDeadline } from "@/lib/deadline";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { uploadSummary } from "@/lib/audit/midiEffectBootstrap";
import { claimUploadState } from "@/lib/audit/instrumentClaims";
import { readF0WithClarity } from "@/lib/audit/instrumentContractReaders";
import {
  A4_BASE_HZ, A4_RAISED_HZ, EXPECTED_SHIFT_ST, judgeTubularTuning, PASSES, type Pass, type TuningJudgement, type TuningReads, type TuningVerdict,
} from "@/lib/audit/tubularLiveTuning";
import "@radix-ui/themes/styles.css";
import { Badge, Button, Callout, Card, Code, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import { InfoCircledIcon, PlayIcon } from "@radix-ui/react-icons";

let RATE: RenderRate = 48000;
let PARAM_ERROR: string | null = null;
try { RATE = resolveRate(new URLSearchParams(window.location.search).get("rate")); }
catch (error) { PARAM_ERROR = String(error); }

const BPM = 120;
const BEAT = 960;
const SLOT = 4 * BEAT; // each instrument has two seconds of its own, its note the first 1.5
const NOTE = 3 * BEAT;
const READ_AT = 2 * BEAT; // the analyser's 16384 frames then lie inside the note
const READ_LATEST = 2.6 * BEAT;
const FFT_SIZE = 16384;
const KEY = 60;
const MIN_PEAK = 1e-3; // −60 dBFS: the pitch reader does not see level
const SETTLE_MS = 300;

type Unit = keyof TuningReads;
const UNITS: readonly Unit[] = ["vaporisateur", "tubular", "tubularLate"];
const LABELS: Record<Unit, string> = {
  vaporisateur: "Vaporisateur (control)", tubular: "Tubular, created at A4 440", tubularLate: `Tubular, created at A4 ${A4_RAISED_HZ}`,
};
const A4_OF: Record<Pass, number> = { base: A4_BASE_HZ, raised: A4_RAISED_HZ, restored: A4_BASE_HZ };
type Verdict = "pending" | "running" | TuningVerdict | "HUNG" | "THREW";
type Reads = Partial<Record<`${Unit}:${Pass}`, number>>;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function addUnit(project: Project, unit: Unit): void {
  const { editing, api } = project;
  const slot = UNITS.indexOf(unit) * SLOT;
  const factory = unit === "vaporisateur" ? InstrumentFactories.Vaporisateur : InstrumentFactories.Tubular;
  const { trackBox } = editing.modify(() => api.createInstrument(factory, { name: unit })).unwrap(`createInstrument ${unit}`);
  editing.modify(() => {
    const region = api.createNoteRegion({ trackBox, position: slot as ppqn, duration: SLOT as ppqn, loopDuration: SLOT as ppqn, name: unit });
    api.createNoteEvent({ owner: region, position: 0 as ppqn, duration: NOTE as ppqn, pitch: KEY, velocity: 1 });
  });
}

async function measure(stage: (s: string) => void, onRead: (reads: Reads) => void): Promise<{ judgement: TuningJudgement; reads: Reads }> {
  stage("init");
  let tap: AnalyserNode | null = null;
  const { project, audioContext } = await withDeadline(initializeOpenDAW({
    bpm: BPM, audioContextSampleRate: RATE,
    engineTap: (node) => {
      const { context } = node;
      const analyser = context.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      const mute = context.createGain();
      mute.gain.value = 0;
      node.disconnect(context.destination);
      node.connect(analyser, 0);
      analyser.connect(mute);
      mute.connect(context.destination);
      tap = analyser;
    },
  }), 90_000, "init");
  if (tap === null) throw new Error("engineTap never ran");
  const analyser: AnalyserNode = tap;
  if (audioContext.state !== "running") await withDeadline(audioContext.resume(), 10_000, "resume");
  if (audioContext.sampleRate !== RATE) throw new Error(`the context runs at ${audioContext.sampleRate} Hz, asked ${RATE}`);
  const { engine, editing, rootBox, timelineBox } = project;
  editing.modify(() => timelineBox.loopArea.enabled.setValue(false));
  addUnit(project, "vaporisateur");
  addUnit(project, "tubular");

  const reads: Reads = {};
  const buffer = new Float32Array(FFT_SIZE);
  const assertFooting = () => {
    if (audioContext.state !== "running") throw new Error(`the AudioContext is ${audioContext.state}`);
    if (document.visibilityState !== "visible") throw new Error("the document is hidden: the engine's position stands still");
  };
  const play = async (pass: Pass, units: readonly Unit[]) => {
    stage(`pass ${pass}: A4 ${A4_OF[pass]} Hz`);
    editing.modify(() => rootBox.baseFrequency.setValue(A4_OF[pass]));
    if (rootBox.baseFrequency.getValue() !== Math.fround(A4_OF[pass])) throw new Error(`A4 reads ${rootBox.baseFrequency.getValue()}`);
    if (!await withDeadline(engine.queryLoadingComplete(), 30_000, "loading")) throw new Error("queryLoadingComplete returned false");
    await sleep(SETTLE_MS); // the edit reaches the engine's box graph
    engine.setPosition(0 as ppqn);
    engine.play();
    try {
      for (const unit of units) {
        const at = UNITS.indexOf(unit) * SLOT;
        await withDeadline((async () => { while (engine.position.getValue() < at + READ_AT) { assertFooting(); await sleep(10); } })(), 15_000, `${pass} ${unit}`);
        const position = engine.position.getValue() - at;
        if (position > READ_LATEST) throw new Error(`${pass} ${unit}: read too late, ${position} pulses into its slot`);
        analyser.getFloatTimeDomainData(buffer);
        const peak = buffer.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
        if (!(peak >= MIN_PEAK)) throw new Error(`${pass} ${unit}: peak ${peak.toExponential(1)}, nothing to read`);
        const { hz, clarity } = readF0WithClarity({ left: buffer, right: buffer, rate: RATE }, 0, FFT_SIZE);
        if (!Number.isFinite(hz)) throw new Error(`${pass} ${unit}: no pitch (clarity ${clarity.toFixed(3)})`);
        reads[`${unit}:${pass}`] = hz;
        onRead({ ...reads });
        stage(`${pass} ${unit}: ${hz.toFixed(3)} Hz, clarity ${clarity.toFixed(4)}`);
      }
    } finally {
      engine.stop(true);
    }
    await sleep(SETTLE_MS);
  };

  await play("base", ["vaporisateur", "tubular"]);
  // A4 is raised before the second Tubular exists, so its device is created at the raised value
  editing.modify(() => rootBox.baseFrequency.setValue(A4_RAISED_HZ));
  await sleep(SETTLE_MS);
  addUnit(project, "tubularLate");
  await play("raised", UNITS);
  await play("restored", UNITS);

  const of = (unit: Unit, pass: Pass): number => {
    const hz = reads[`${unit}:${pass}`];
    if (hz === undefined) throw new Error(`no read of ${unit} in pass ${pass}`);
    return hz;
  };
  const all = (unit: Unit) => ({ base: of(unit, "base"), raised: of(unit, "raised"), restored: of(unit, "restored") });
  const judgement = judgeTubularTuning({
    vaporisateur: all("vaporisateur"), tubular: all("tubular"),
    tubularLate: { raised: of("tubularLate", "raised"), restored: of("tubularLate", "restored") },
  });
  return { judgement, reads };
}

const App: React.FC = () => {
  const [verdict, setVerdict] = useState<Verdict>(PARAM_ERROR === null ? "pending" : "THREW");
  const [message, setMessage] = useState(PARAM_ERROR ?? "");
  const [stages, setStages] = useState<string[]>([]);
  const [reads, setReads] = useState<Reads>({});
  const [upload, setUpload] = useState("pending");
  const [judgement, setJudgement] = useState<TuningJudgement | null>(null);

  const handleRun = useCallback(() => {
    setVerdict("running");
    measure((s) => { console.log(`[tubular-live-tuning] ${s}`); setStages((prev) => [...prev, s]); }, setReads)
      .then(async ({ judgement: j, reads: hz }) => {
        setJudgement(j);
        setMessage(j.reason);
        setVerdict(j.verdict);
        const runToken = Date.now();
        // the verdict is settled above: a failed upload only marks data-upload
        try {
          await uploadSummary(`tubular-live-tuning-${runToken}.json`, {
            schemaVersion: 1, runToken, sdkVersion: OPENDAW_SDK_VERSION, rate: RATE, userAgent: navigator.userAgent, ...j, readsHz: hz,
          });
          setUpload(claimUploadState(null));
        } catch (error) {
          console.warn(`[tubular-live-tuning] summary not uploaded: ${String(error)}`);
          setUpload(claimUploadState(error));
        }
      })
      .catch((error: unknown) => {
        console.error(`[tubular-live-tuning] ${String(error)}`);
        setMessage(String(error));
        setVerdict(error instanceof DeadlineError ? "HUNG" : "THREW");
      });
  }, []);

  const shift = (unit: Unit, pass: Pass) => {
    if (judgement === null || pass === "base") return "";
    const value = judgement.shifts[unit][pass === "raised" ? 0 : 1];
    return ` (${value >= 0 ? "+" : ""}${value.toFixed(4)} st)`;
  };

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="3" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3"><MoisesLogo /><Heading size="7">Tubular: live project tuning</Heading></Flex>
          <DebugLinkBar links={[
            { label: "openDAW#641", href: "https://github.com/andremichelle/openDAW/issues/641", kind: "demo" },
            { label: "Note: debug/2026-12-18-tubular-live-tuning/note.md", href: "https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-18-tubular-live-tuning/note.md", kind: "note" },
          ]} />
          <Text size="2" color="gray">
            Plays one held key {KEY} per instrument on the live engine, three times: A4 440 Hz, {A4_RAISED_HZ} Hz, and 440 Hz again.
            An instrument that follows the project tuning moves {EXPECTED_SHIFT_ST.toFixed(4)} semitones up and back. {RATE} Hz, SDK {OPENDAW_SDK_VERSION}.
            Nothing is heard, no hardware, about 20 seconds, one run per load. Keep the tab visible.
          </Text>
          <Callout.Root color="gray">
            <Callout.Icon><InfoCircledIcon /></Callout.Icon>
            <Callout.Text>
              <Badge id="verdict" data-verdict={verdict} data-upload={upload} size="2" color={verdict === "BUG PRESENT" ? "red" : verdict === "FIXED" ? "green" : "gray"}>{verdict}</Badge>{" "}
              <span id="message">{message}</span>
            </Callout.Text>
          </Callout.Root>
          <Card>
            <Flex direction="column" gap="3">
              <Button onClick={handleRun} disabled={verdict !== "pending"} style={{ alignSelf: "flex-start" }}><PlayIcon /> Run</Button>
              <Table.Root size="1" variant="surface">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>instrument</Table.ColumnHeaderCell>
                    {PASSES.map((pass) => <Table.ColumnHeaderCell key={pass}>A4 {A4_OF[pass]} Hz ({pass})</Table.ColumnHeaderCell>)}
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {UNITS.map((unit) => (
                    <Table.Row key={unit} data-unit={unit}>
                      <Table.RowHeaderCell>{LABELS[unit]}</Table.RowHeaderCell>
                      {PASSES.map((pass) => {
                        const hz = reads[`${unit}:${pass}`];
                        return <Table.Cell key={pass}>{hz === undefined ? "—" : `${hz.toFixed(3)} Hz${shift(unit, pass)}`}</Table.Cell>;
                      })}
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table.Root>
              <Flex direction="column" gap="1">{stages.map((s, i) => <Code key={i} size="1">{s}</Code>)}</Flex>
            </Flex>
          </Card>
        </Flex>
      </Container>
    </Theme>
  );
};

createRoot(document.getElementById("root")!).render(<App />);
