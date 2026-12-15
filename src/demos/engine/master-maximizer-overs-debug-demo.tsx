// Master Maximizer Overs — unlisted page.
//
//   master-maximizer-overs-debug-demo.html[?rate=48000|44100]
//
// Does the engine's main output pass sample peaks over 0 dBFS behind the master Maximizer the SDK creates? One Tape
// plays six 997 Hz sine bursts and a sustained stretch of the same sine (src/lib/audit/masterMaximizerOvers.ts). Five
// rows set the level (region gain +6 or −6 dB) and the master Maximizer (as created, look-ahead on, removed), each
// read twice: an offline render of a copy (`renderOfflineSlice`, the Maximizer left in unless the row removes it) and
// the live engine, tapped on output 0 of the engine worklet by a recorder worklet of this page's own. A row reads the
// overall peak, the peak in the first 10 ms of each burst and the peak in the sustain once it has run 50 ms. Verdict
// on #verdict[data-verdict]; note debug/2026-12-15-master-maximizer-overs/note.md. The live arm plays the bursts
// through the speakers at the level of each row (the hot rows near full scale): turn the output down.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { UUID } from "@opendaw/lib-std";
import { TimeBase } from "@opendaw/lib-dsp";
import { BooleanField, DeviceFields, Float32Field, type EffectDeviceSchemaBox } from "@opendaw/lib-box";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import type { Project } from "@opendaw/studio-core";
import { InstrumentFactories } from "@opendaw/studio-adapters";
import { AudioFileBox, AudioRegionBox, ValueEventCollectionBox } from "@opendaw/studio-boxes";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { renderOfflineSlice } from "@/lib/offlineScan";
import { withDeadline } from "@/lib/deadline";
import { getAllAudioRegions } from "@/lib/adapterUtils";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { awaitSampleLoaded, uploadSummary } from "@/lib/audit/midiEffectBootstrap";
import {
  judge, readPeaks, ROWS, SOURCE_SECONDS, sourceSignal, type Arm, type Judgement, type PeakRead, type RowSpec,
} from "@/lib/audit/masterMaximizerOvers";
import "@radix-ui/themes/styles.css";
import { Badge, Button, Callout, Card, Code, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import { InfoCircledIcon, PlayIcon } from "@radix-ui/react-icons";

const params = new URLSearchParams(window.location.search);
let PARAM_ERROR: string | null = null;
let RATE: RenderRate = 48000;
try {
  RATE = resolveRate(params.get("rate"));
} catch (error) {
  PARAM_ERROR = error instanceof Error ? error.message : String(error);
}

const NOTE_URL = "https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-15-master-maximizer-overs/note.md";
const SCHEMA_VERSION = 1;
const RENDER_SECONDS = SOURCE_SECONDS + 0.3;
const CAPTURE_SECONDS = SOURCE_SECONDS + 0.6;
const SETTLE_MS = 300;
const LIVE_DEADLINE_MS = 15_000;

/** Keeps every frame of output 0 from `arm` on, for the frames asked, then posts them (two channels). */
const RECORDER_SOURCE = `
class MaximizerOversRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.left = null; this.right = null; this.at = 0; this.frames = 0;
    this.port.onmessage = (event) => {
      if (event.data.type === "arm") {
        this.frames = event.data.frames; this.at = 0;
        this.left = new Float32Array(this.frames); this.right = new Float32Array(this.frames);
      }
    };
  }
  process(inputs) {
    if (this.left === null) return true;
    const input = inputs[0];
    const l = input[0], r = input[1] ?? input[0];
    const n = Math.min(128, this.frames - this.at);
    for (let i = 0; i < n; i++) {
      this.left[this.at + i] = l ? l[i] : 0;
      this.right[this.at + i] = r ? r[i] : 0;
    }
    this.at += n;
    if (this.at >= this.frames) {
      const left = this.left, right = this.right;
      this.left = null; this.right = null;
      this.port.postMessage({ type: "done", left, right, channels: input.length }, [left.buffer, right.buffer]);
    }
    return true;
  }
}
registerProcessor("maximizer-overs-recorder", MaximizerOversRecorder);
`;

interface Built {
  project: Project;
  audioContext: AudioContext;
  recorder: AudioWorkletNode;
  fileUuid: UUID.Bytes;
}

interface Footing {
  maximizers: number;
  lookahead: boolean;
  thresholdDb: number;
  masterVolumeDb: number;
  masterPanning: number;
  metronome: boolean;
}

interface RowRecord {
  arm: Arm;
  id: string;
  read: PeakRead | null;
  error?: string;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function masterMaximizers(project: Project): EffectDeviceSchemaBox[] {
  const master = project.rootBoxAdapter.audioUnits.adapters().find((unit) => unit.isOutput);
  if (master === undefined) throw new Error("the project has no master unit");
  return master.audioEffects.unwrap("the master hosts no audio-effect chain").adapters()
    .map((effect) => effect.box)
    .filter((box) => box.name === "MaximizerDeviceBox") as EffectDeviceSchemaBox[]; // a stock plugin: a schema box, no class of its own
}

function readFooting(project: Project): Footing {
  const master = project.rootBoxAdapter.audioUnits.adapters().find((unit) => unit.isOutput);
  if (master === undefined) throw new Error("the project has no master unit");
  const maximizers = masterMaximizers(project);
  const box = maximizers[0];
  return {
    maximizers: maximizers.length,
    lookahead: box === undefined ? false : DeviceFields.typed(box, "lookahead", BooleanField).getValue(),
    thresholdDb: box === undefined ? NaN : DeviceFields.typed(box, "threshold", Float32Field).getValue(),
    masterVolumeDb: master.box.volume.getValue(),
    masterPanning: master.box.panning.getValue(),
    metronome: project.engine.preferences.settings.metronome.enabled,
  };
}

/** The row's level and Maximizer, on the live project or a render's copy. "as-created" asserts it is untouched. */
function applyRow(project: Project, row: RowSpec): void {
  const regions = getAllAudioRegions(project);
  if (regions.length !== 1) throw new Error(`expected one audio region, found ${regions.length}`);
  const maximizers = masterMaximizers(project);
  if (row.maximizer === "as-created") {
    if (maximizers.length !== 1) throw new Error(`expected one master Maximizer, found ${maximizers.length}`);
    if (DeviceFields.typed(maximizers[0], "lookahead", BooleanField).getValue()) throw new Error("the master Maximizer's look-ahead is not as created");
  }
  if (row.maximizer === "lookahead-on" && maximizers.length !== 1) throw new Error(`expected one master Maximizer, found ${maximizers.length}`);
  const regionBox = regions[0].box;
  project.editing.modify(() => {
    regionBox.gain.setValue(row.levelDb);
    if (row.maximizer === "lookahead-on") DeviceFields.typed(maximizers[0], "lookahead", BooleanField).setValue(true);
    if (row.maximizer === "removed") maximizers.forEach((box) => box.delete());
  });
  if (row.maximizer === "removed" && masterMaximizers(project).length !== 0) throw new Error("the master Maximizer is still there");
}

async function build(localAudioBuffers: Map<string, AudioBuffer>, onStatus: (s: string) => void): Promise<Built> {
  let engineNode: AudioNode | null = null;
  const { project, audioContext } = await initializeOpenDAW({
    localAudioBuffers, bpm: 120, audioContextSampleRate: RATE, onStatusUpdate: onStatus,
    engineTap: (node) => { engineNode = node; },
  });
  if (engineNode === null) throw new Error("the engine tap was never called");
  const url = URL.createObjectURL(new Blob([RECORDER_SOURCE], { type: "application/javascript" }));
  try {
    await withDeadline(audioContext.audioWorklet.addModule(url), 10_000, "recorder worklet");
  } finally {
    URL.revokeObjectURL(url);
  }
  const recorder = new AudioWorkletNode(audioContext, "maximizer-overs-recorder", {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
    channelCount: 2, channelCountMode: "explicit", channelInterpretation: "discrete",
  });
  const sink = audioContext.createGain();
  sink.gain.value = 0;
  (engineNode as AudioNode).connect(recorder, 0, 0); // output 0: what the engine sends to the destination
  recorder.connect(sink).connect(audioContext.destination);

  const signal = sourceSignal(RATE);
  const buffer = audioContext.createBuffer(2, signal.length, RATE);
  buffer.getChannelData(0).set(signal);
  buffer.getChannelData(1).set(signal);
  const fileUuid = UUID.generate();
  localAudioBuffers.set(UUID.toString(fileUuid), buffer);
  const { trackBox } = project.editing
    .modify(() => {
      project.timelineBox.loopArea.enabled.setValue(false);
      return project.api.createInstrument(InstrumentFactories.Tape);
    })
    .unwrap("createInstrument");
  const { boxGraph } = project;
  project.editing.modify(() => {
    const fileBox = AudioFileBox.create(boxGraph, fileUuid, (box) => {
      box.fileName.setValue("bursts.wav");
      box.endInSeconds.setValue(SOURCE_SECONDS);
    });
    const events = ValueEventCollectionBox.create(boxGraph, UUID.generate());
    AudioRegionBox.create(boxGraph, UUID.generate(), (box) => {
      box.regions.refer(trackBox.regions);
      box.file.refer(fileBox);
      box.events.refer(events.owners);
      box.position.setValue(0);
      box.loopOffset.setValue(0);
      box.timeBase.setValue(TimeBase.Seconds);
      box.duration.setValue(SOURCE_SECONDS);
      box.loopDuration.setValue(SOURCE_SECONDS);
      box.label.setValue("bursts");
    });
  });
  onStatus("Loading the sample...");
  await awaitSampleLoaded(project, fileUuid);
  return { project, audioContext, recorder, fileUuid };
}

function checkFooting(context: AudioContext): void {
  if (context.state !== "running") throw new Error(`the AudioContext is ${context.state}, not running`);
  if (document.visibilityState !== "visible") throw new Error("the document is hidden: the main thread's view of the engine is not live");
}

async function liveCapture({ project, audioContext, recorder }: Built): Promise<Float32Array[]> {
  const frames = Math.round(CAPTURE_SECONDS * audioContext.sampleRate);
  const done = new Promise<Float32Array[]>((resolve) => {
    recorder.port.onmessage = (event: MessageEvent) => {
      if (event.data.type === "done") resolve([event.data.left, event.data.right]);
    };
  });
  recorder.port.postMessage({ type: "arm", frames });
  project.engine.setPosition(0);
  project.engine.play();
  try {
    return await withDeadline(done, LIVE_DEADLINE_MS, "live capture");
  } finally {
    project.engine.stop(true);
    recorder.port.onmessage = null;
  }
}

type VerdictState = "pending" | "running" | Judgement["verdict"] | "HUNG" | "THREW";

const fmt = (db: number | undefined) => (db === undefined ? "—" : Number.isFinite(db) ? `${db >= 0 ? "+" : ""}${db.toFixed(2)}` : "−∞");

const App: React.FC = () => {
  const [status, setStatus] = useState(PARAM_ERROR === null ? "Loading..." : `Error: ${PARAM_ERROR}`);
  const [built, setBuilt] = useState<Built | null>(null);
  const [running, setRunning] = useState(false);
  const [records, setRecords] = useState<RowRecord[]>([]);
  const [stages, setStages] = useState<string[]>([]);
  const [footing, setFooting] = useState<Footing | null>(null);
  const [verdict, setVerdict] = useState<VerdictState>(PARAM_ERROR === null ? "pending" : "THREW");
  const [judgement, setJudgement] = useState<Judgement | null>(null);
  const localAudioBuffersRef = useRef<Map<string, AudioBuffer>>(new Map());
  const usedRef = useRef(false);

  useEffect(() => {
    if (PARAM_ERROR !== null) return;
    let mounted = true;
    build(localAudioBuffersRef.current, setStatus)
      .then((result) => {
        if (!mounted) return;
        setBuilt(result);
        setFooting(readFooting(result.project));
        setStatus("Ready");
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error("[master-maximizer-overs] init failed: " + message);
        if (mounted) { setStatus(`Error: ${message}`); setVerdict("THREW"); }
      });
    return () => { mounted = false; };
  }, []);

  const run = useCallback(async (b: Built) => {
    const runToken = Date.now();
    const stage = (s: string) => { setStages((prev) => [...prev, s]); setStatus(s); };
    const out: RowRecord[] = [];
    const reads: Record<Arm, Record<string, PeakRead | null>> = { offline: {}, live: {} };
    const startFooting = readFooting(b.project);
    setFooting(startFooting);
    try {
      for (const row of ROWS) {
        stage(`offline: ${row.id}`);
        const { channels } = await renderOfflineSlice(b.project, 0, RENDER_SECONDS, RATE, { mutateCopy: (copy) => applyRow(copy, row) });
        reads.offline[row.id] = readPeaks(channels, RATE);
        out.push({ arm: "offline", id: row.id, read: reads.offline[row.id] });
        setRecords([...out]);
      }
      for (const row of ROWS) {
        stage(`live: ${row.id}`);
        checkFooting(b.audioContext);
        b.project.engine.stop(true);
        applyRow(b.project, row);
        await sleep(SETTLE_MS);
        const channels = await liveCapture(b);
        checkFooting(b.audioContext);
        reads.live[row.id] = readPeaks(channels, b.audioContext.sampleRate);
        out.push({ arm: "live", id: row.id, read: reads.live[row.id] });
        setRecords([...out]);
      }
      const result = judge(reads);
      setJudgement(result);
      setVerdict(result.verdict);
      stage(`verdict: ${result.verdict}`);
      const summary = {
        schemaVersion: SCHEMA_VERSION, runToken, sdkVersion: OPENDAW_SDK_VERSION, rate: RATE, contextRate: b.audioContext.sampleRate,
        userAgent: navigator.userAgent, footing: startFooting, rows: out, judgement: result,
      };
      try {
        await uploadSummary(`master-maximizer-overs-${runToken}.json`, summary);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/HTTP 40[45]\b/.test(message)) throw error;
        console.warn(`[master-maximizer-overs] summary not uploaded: no /__verify sink on this host (${message})`);
      }
    } finally {
      b.project.engine.stop(true);
    }
  }, []);

  const handleRun = useCallback(() => {
    if (built === null || running || usedRef.current) return;
    usedRef.current = true; // the live arm changes the master Maximizer and removes it: one run per load
    setRunning(true);
    setVerdict("running");
    run(built)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error("[master-maximizer-overs] run failed: " + message);
        setStatus(`Error: ${message}`);
        setStages((prev) => [...prev, `error: ${message}`]);
        setVerdict(/timed out/.test(message) ? "HUNG" : "THREW");
      })
      .finally(() => setRunning(false));
  }, [built, running, run]);

  const recordOf = (arm: Arm, id: string) => records.find((r) => r.arm === arm && r.id === id);
  const live = (id: string) => recordOf("live", id)?.read;
  const offline = (id: string) => recordOf("offline", id)?.read;

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="3" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3">
            <MoisesLogo />
            <Heading size="7">Master Maximizer Overs</Heading>
          </Flex>
          <DebugLinkBar links={[
            { label: "Note: debug/2026-12-15-master-maximizer-overs/note.md", href: NOTE_URL, kind: "note" },
            { label: "FX containers demo", href: "/fx-containers-demo.html", kind: "demo" },
          ]} />
          <Text size="2" color="gray">
            One Tape plays six 100 ms bursts of a 997 Hz sine and then 0.8 s of the same sine. Each row sets the level with the region's
            gain and the master Maximizer (as the SDK creates it, with look-ahead switched on, or removed) and reads the engine's main
            output twice: an offline render of a copy, and the live engine tapped on output 0 of its worklet. Peaks in dBFS: over
            everything, in the first 10 ms of each burst, and in the sustain after its first 50 ms; and how long the first burst stays over
            0 dBFS from its onset. The live arm plays the bursts aloud,
            the hot rows near full scale: turn the output down. {RATE} Hz, SDK {OPENDAW_SDK_VERSION}. One run per load.
          </Text>
          <Callout.Root color="gray">
            <Callout.Icon><InfoCircledIcon /></Callout.Icon>
            <Callout.Text>
              Status: {status}{" "}
              <Badge
                id="verdict"
                data-verdict={verdict}
                data-offline-as-created-hot-db={offline("as-created-hot")?.overallDb.toFixed(2)}
                data-live-as-created-hot-db={live("as-created-hot")?.overallDb.toFixed(2)}
                data-offline-lookahead-hot-db={offline("lookahead-hot")?.overallDb.toFixed(2)}
                data-live-lookahead-hot-db={live("lookahead-hot")?.overallDb.toFixed(2)}
                color={verdict === "OVERS-AS-CREATED" ? "amber" : "gray"}
                size="2"
              >
                {verdict}
              </Badge>
            </Callout.Text>
          </Callout.Root>
          {footing !== null && (
            <Text size="1" color="gray" id="footing">
              Master as created: {footing.maximizers} Maximizer, look-ahead {String(footing.lookahead)}, threshold {footing.thresholdDb} dB;
              master volume {footing.masterVolumeDb} dB, panning {footing.masterPanning}; metronome {String(footing.metronome)}.
            </Text>
          )}
          <Card>
            <Flex direction="column" gap="3">
              <Button onClick={handleRun} disabled={built === null || running || usedRef.current} data-testid="run" style={{ alignSelf: "flex-start" }}>
                <PlayIcon /> {running ? "Running…" : "Run"}
              </Button>
              <Table.Root size="1" variant="surface">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>row</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>arm</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>overall</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>onsets</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>sustain</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>over 0 dBFS</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>offset</Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {ROWS.flatMap((row) => (["offline", "live"] as const).map((arm) => {
                    const record = recordOf(arm, row.id);
                    const read = record?.read;
                    return (
                      <Table.Row key={`${row.id}-${arm}`} data-row={row.id} data-arm={arm}>
                        <Table.Cell><Text size="1">{row.label}</Text></Table.Cell>
                        <Table.Cell>{arm}</Table.Cell>
                        <Table.Cell data-overall-db={read?.overallDb.toFixed(3)}>{record === undefined ? "—" : read === null ? "nothing read" : fmt(read?.overallDb)}</Table.Cell>
                        <Table.Cell>{fmt(read?.onsetDb)}</Table.Cell>
                        <Table.Cell>{fmt(read?.steadyDb)}</Table.Cell>
                        <Table.Cell>{read === undefined || read === null ? "—" : `${read.firstBurstOverMs.toFixed(2)} ms`}</Table.Cell>
                        <Table.Cell>{read === undefined || read === null ? "—" : `${read.offsetFrames} fr`}</Table.Cell>
                      </Table.Row>
                    );
                  }))}
                </Table.Body>
              </Table.Root>
              {judgement !== null && (
                <Text size="1" color="gray" id="judgement">
                  {judgement.reason}{judgement.failedControls.length > 0 ? `: ${judgement.failedControls.join("; ")}` : ""}
                </Text>
              )}
              <Text size="1" color="gray">
                <Badge color="amber">OVERS-AS-CREATED</Badge> says what was read, not a defect (look-ahead off is the mode as created): past the master Maximizer as created, the burst onsets
                read over 0 dBFS in both arms while the sustain stays under it, and with look-ahead on no peak is over 0 dBFS.{" "}
                <Badge color="gray">NO-OVERS</Badge>: the master as created keeps every peak at or under 0 dBFS (the SDK's default changed). Either needs the controls: the
                removed rows read +6 and −6 dBFS and the −6 dBFS row through the Maximizer reads −6 (within 0.25 dB).
              </Text>
              <Flex direction="column" gap="1" id="stages">
                {stages.map((s, i) => <Code key={i} size="1">{s}</Code>)}
              </Flex>
            </Flex>
          </Card>
        </Flex>
      </Container>
    </Theme>
  );
};

createRoot(document.getElementById("root")!).render(<App />);
