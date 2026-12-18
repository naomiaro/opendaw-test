// Instrument live tuning survey — unlisted page (debug/2026-12-18-tubular-live-tuning/note.md).
//
//   instrument-live-tuning-debug-demo.html[?rate=48000|44100]
//
// Plays every pitched instrument that follows the project's A4 offline on ONE live engine, key 60 each in a slot of two
// seconds, at A4 440 and again at 466.16 Hz with the same devices, the transport stopped in between. The engine's output
// is captured whole by a worklet and goes through a zero gain: nothing is heard. Plan and judge:
// src/lib/audit/liveTuningSurvey.ts; the rig is the instrument contract audit's, without its twins.
//
// DOM contract: #verdict[data-verdict] walks pending → running → ALL FOLLOW | SOME STAY | INCONCLUSIVE | HUNG | THREW,
// [data-stay] lists the instruments that kept their pitch; the rows go to the dev server's /__verify sink as
// instrument-live-tuning-<runToken>.json, [data-upload] then reads uploaded | no-sink | failed.
import React, { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { asInstanceOf, UUID } from "@opendaw/lib-std";
import type { ppqn } from "@opendaw/lib-dsp";
import { AudioUnitBox, NoteRegionBox } from "@opendaw/studio-boxes";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { DeadlineError, withDeadline } from "@/lib/deadline";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { uploadSummary } from "@/lib/audit/midiEffectBootstrap";
import { removeCopyMaximizer } from "@/lib/audit/midiEffectChain";
import { claimUploadState } from "@/lib/audit/instrumentClaims";
import { applyOverride, buildContractRig, rigKey } from "@/lib/audit/instrumentContractBuilders";
import { firstAboveFrame } from "@/lib/audit/instrumentContractReaders";
import type { StereoRender } from "@/lib/audit/instrumentContractTypes";
import { A4_BASE_HZ, A4_RAISED_HZ, EXPECTED_SHIFT_ST } from "@/lib/audit/tubularLiveTuning";
import { judgeSlot, SLOT_PULSES, SLOT_SECONDS, SURVEY, SURVEY_NOTE_PULSES, surveyVerdict, type SurveyRow } from "@/lib/audit/liveTuningSurvey";
import "@radix-ui/themes/styles.css";
import { Badge, Button, Callout, Card, Code, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import { InfoCircledIcon, PlayIcon } from "@radix-ui/react-icons";

let RATE: RenderRate = 48000;
let PARAM_ERROR: string | null = null;
try { RATE = resolveRate(new URLSearchParams(window.location.search).get("rate")); }
catch (error) { PARAM_ERROR = String(error); }

const BPM = 120;
const KEY = 60;
const SETTLE_MS = 300;
/** Over every idle instrument's own floor, under the control's first milliseconds */
const START_LEVEL = 10 ** (-50 / 20);
const PASS_SECONDS = SURVEY.length * SLOT_SECONDS + 0.5;
const CHUNK = 2048;
const CAPTURE_SOURCE = `registerProcessor("live-tuning-capture", class extends AudioWorkletProcessor {
  constructor() { super(); this.n = 0; this.c = [new Float32Array(${CHUNK}), new Float32Array(${CHUNK})]; }
  process([input]) {
    if (this.n === 0) this.frame = currentFrame;
    for (let k = 0; k < 2; k++) { const x = input[k] ?? input[0]; if (x) this.c[k].set(x, this.n); else this.c[k].fill(0, this.n, this.n + 128); }
    this.n += 128;
    if (this.n === ${CHUNK}) { this.port.postMessage({ frame: this.frame, channels: this.c.map((x) => x.slice()) }); this.n = 0; }
    return true;
  }
});`;

interface Chunk { frame: number; channels: [Float32Array, Float32Array] }
type Verdict = "pending" | "running" | ReturnType<typeof surveyVerdict> | "HUNG" | "THREW";
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The chunks as one capture starting where the first slot's note sounds; throws on a gap */
function captureOf(chunks: readonly Chunk[]): StereoRender {
  const all = [0, 1].map((k) => {
    const out = new Float32Array(chunks.length * CHUNK);
    chunks.forEach(({ frame, channels }, i) => {
      if (frame !== chunks[0].frame + i * CHUNK) throw new Error(`the capture has a gap at chunk ${i}`);
      out.set(channels[k], i * CHUNK);
    });
    return out;
  });
  const start = firstAboveFrame({ left: all[0], right: all[1], rate: RATE }, START_LEVEL);
  if (start === null) throw new Error("the capture is silent");
  return { left: all[0].subarray(start), right: all[1].subarray(start), rate: RATE };
}

async function measure(stage: (s: string) => void): Promise<SurveyRow[]> {
  stage("init");
  let tap: GainNode | null = null;
  const localAudioBuffers = new Map<string, AudioBuffer>();
  const { project, audioContext } = await withDeadline(initializeOpenDAW({
    bpm: BPM, audioContextSampleRate: RATE, localAudioBuffers,
    engineTap: (node) => {
      const gain = node.context.createGain();
      node.disconnect(node.context.destination);
      node.connect(gain, 0);
      tap = gain as GainNode;
    },
  }), 90_000, "init");
  if (tap === null) throw new Error("engineTap never ran");
  const source: GainNode = tap;
  if (audioContext.state !== "running") await withDeadline(audioContext.resume(), 10_000, "resume");
  if (audioContext.sampleRate !== RATE) throw new Error(`the context runs at ${audioContext.sampleRate} Hz, asked ${RATE}`);
  const url = URL.createObjectURL(new Blob([CAPTURE_SOURCE], { type: "text/javascript" }));
  try { await audioContext.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
  const recorder = new AudioWorkletNode(audioContext, "live-tuning-capture", { numberOfInputs: 1, numberOfOutputs: 1 });
  let chunks: Chunk[] = [];
  recorder.port.onmessage = (event: MessageEvent<Chunk>) => chunks.push(event.data);
  source.connect(recorder).connect(audioContext.destination); // the recorder writes nothing to its output

  stage("building the rig");
  const rig = await withDeadline(buildContractRig(project, localAudioBuffers, RATE), 60_000, "rig");
  const { editing, api, boxGraph, engine, rootBox } = project;
  const find = (uuid: string) => boxGraph.findBox(UUID.parse(uuid)).unwrap(`box ${uuid}`);
  const kept: ReadonlySet<string> = new Set(SURVEY.map(({ id }) => rigKey(id, "main")));
  editing.modify(() => {
    for (const [key, unit] of rig.units) if (!kept.has(key)) api.deleteAudioUnit(asInstanceOf(find(unit.audioUnitUuid), AudioUnitBox));
  });
  removeCopyMaximizer(project);
  editing.modify(() => SURVEY.forEach((profile, slot) => {
    const unit = rig.units.get(rigKey(profile.id, "main"));
    if (unit === undefined) throw new Error(`no unit for ${profile.id}`);
    for (const override of profile.overrides.tuning ?? []) applyOverride(find(unit.instrumentUuid), override);
    api.createNoteEvent({
      owner: asInstanceOf(find(unit.regionUuid), NoteRegionBox), position: slot * SLOT_PULSES as ppqn, duration: SURVEY_NOTE_PULSES as ppqn,
      pitch: KEY, velocity: profile.pitchVelocity?.velocity ?? 1,
    });
  }));

  const play = async (a4: number): Promise<StereoRender> => {
    stage(`A4 ${a4} Hz: ${SURVEY.length} instruments, ${PASS_SECONDS} s`);
    editing.modify(() => rootBox.baseFrequency.setValue(a4));
    if (!await withDeadline(engine.queryLoadingComplete(), 30_000, "loading")) throw new Error("queryLoadingComplete returned false");
    await sleep(SETTLE_MS);
    engine.setPosition(0 as ppqn);
    chunks = [];
    engine.play();
    try {
      const wanted = Math.ceil((PASS_SECONDS + 0.5) * RATE / CHUNK);
      await withDeadline((async () => { while (chunks.length < wanted) await sleep(50); })(), (PASS_SECONDS + 20) * 1000, `the pass at A4 ${a4}`);
    } finally {
      engine.stop(true);
    }
    const capture = captureOf(chunks);
    await sleep(SETTLE_MS);
    return capture;
  };
  const base = await play(A4_BASE_HZ);
  const raised = await play(A4_RAISED_HZ);
  stage("reading");
  return SURVEY.map((profile, slot) => judgeSlot(profile, slot, base, raised));
}

const App: React.FC = () => {
  const [verdict, setVerdict] = useState<Verdict>(PARAM_ERROR === null ? "pending" : "THREW");
  const [message, setMessage] = useState(PARAM_ERROR ?? "");
  const [stages, setStages] = useState<string[]>([]);
  const [rows, setRows] = useState<SurveyRow[]>([]);
  const [upload, setUpload] = useState("pending");
  const stay = rows.filter((row) => row.result === "stays").map((row) => row.id).join(",");

  const handleRun = useCallback(() => {
    setVerdict("running");
    measure((s) => { console.log(`[instrument-live-tuning] ${s}`); setStages((prev) => [...prev, s]); })
      .then(async (result) => {
        const settled = surveyVerdict(result);
        setRows(result);
        setVerdict(settled);
        const runToken = Date.now();
        try {
          await uploadSummary(`instrument-live-tuning-${runToken}.json`, {
            schemaVersion: 1, runToken, sdkVersion: OPENDAW_SDK_VERSION, rate: RATE, userAgent: navigator.userAgent, verdict: settled, rows: result,
          });
          setUpload(claimUploadState(null));
        } catch (error) {
          console.warn(`[instrument-live-tuning] summary not uploaded: ${String(error)}`);
          setUpload(claimUploadState(error));
        }
      })
      .catch((error: unknown) => {
        console.error(`[instrument-live-tuning] ${String(error)}`);
        setMessage(String(error));
        setVerdict(error instanceof DeadlineError ? "HUNG" : "THREW");
      });
  }, []);

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="3" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3"><MoisesLogo /><Heading size="7">Instruments: live project tuning</Heading></Flex>
          <DebugLinkBar links={[
            { label: "openDAW#641", href: "https://github.com/andremichelle/openDAW/issues/641", kind: "note" },
            { label: "Note: debug/2026-12-18-tubular-live-tuning/note.md", href: "https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-18-tubular-live-tuning/note.md", kind: "note" },
          ]} />
          <Text size="2" color="gray">
            Plays key {KEY} on {SURVEY.length} instruments, one after the other on one live engine, at A4 {A4_BASE_HZ} Hz and again at {A4_RAISED_HZ} Hz.
            An instrument that follows moves {EXPECTED_SHIFT_ST.toFixed(4)} semitones. {RATE} Hz, SDK {OPENDAW_SDK_VERSION}. Nothing is heard, no hardware,
            about 80 seconds, one run per load.
          </Text>
          <Callout.Root color="gray">
            <Callout.Icon><InfoCircledIcon /></Callout.Icon>
            <Callout.Text>
              <Badge id="verdict" data-verdict={verdict} data-stay={stay} data-upload={upload} size="2" color={verdict === "SOME STAY" ? "red" : verdict === "ALL FOLLOW" ? "green" : "gray"}>{verdict}</Badge>{" "}
              <span id="message">{stay === "" ? message : `kept its pitch: ${stay}`}</span>
            </Callout.Text>
          </Callout.Root>
          <Card>
            <Flex direction="column" gap="3">
              <Button onClick={handleRun} disabled={verdict !== "pending"} style={{ alignSelf: "flex-start" }}><PlayIcon /> Run</Button>
              <Table.Root size="1" variant="surface">
                <Table.Header>
                  <Table.Row>{["instrument", "result", "shift (st)", "read"].map((name) => <Table.ColumnHeaderCell key={name}>{name}</Table.ColumnHeaderCell>)}</Table.Row>
                </Table.Header>
                <Table.Body>
                  {rows.map((row) => (
                    <Table.Row key={row.id} data-instrument={row.id} data-result={row.result}>
                      <Table.RowHeaderCell>{row.id}</Table.RowHeaderCell>
                      <Table.Cell>{row.result}</Table.Cell>
                      <Table.Cell>{row.shift === null ? "—" : row.shift.toFixed(4)}</Table.Cell>
                      <Table.Cell>{row.detail}</Table.Cell>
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
