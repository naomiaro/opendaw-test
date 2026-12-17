// Instrument Contract Audit — unlisted page (probe mode only for now).
//
//   instrument-contract-audit-debug-demo.html?probe=1[&rate=48000|44100]
//
// The live project holds every instrument the audit covers twice (`main`, `twin`) plus a bare Vaporisateur, each on
// its own unit with an empty note region over bars 1–4 (src/lib/audit/instrumentContractBuilders.ts). The probe renders
// five scenes per instrument offline (src/lib/audit/instrumentContractScene.ts: every other unit deleted on the copy,
// the scene's note written, the master Maximizer removed): no note; key 60 for one beat at bar 2; key 72; key 60 with
// the project's A4 at 466.16 Hz; key 60 at velocity 0.5. It reports the facts the later rows set their limits from
// (onset, the −120 dBFS and exact-zero tails, a zero-crossing f0, the velocity step) and every number or boolean field
// path an override can name on each instrument. Nothing is judged.
// DOM contract: #audit-state carries data-audit-state walking idle → running:<instrument> → done | done:no-summary (a
// host without the /__verify sink) | done:upload-failed | error:<message>; data-elapsed-ms once done. The table goes to
// the dev server's /__verify sink as instrument-contract-probe-<rate>.json.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { UUID } from "@opendaw/lib-std";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import type { Project } from "@opendaw/studio-core";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { uploadSummary } from "@/lib/audit/midiEffectBootstrap";
import { auditStateAfterRun, isMissingSink } from "@/lib/audit/exportRegressionArtifacts";
import {
  buildContractRig, FACTORY_KEYS, overridePaths, rigKey, type ContractRig, type FieldPath,
} from "@/lib/audit/instrumentContractBuilders";
import { renderScene } from "@/lib/audit/instrumentContractScene";
import { INSTRUMENT_IDS, noteFrame, type InstrumentId, type Scene, type StereoRender } from "@/lib/audit/instrumentContractTypes";
import "@radix-ui/themes/styles.css";
import { Badge, Button, Callout, Card, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import { InfoCircledIcon, PlayIcon } from "@radix-ui/react-icons";

const params = new URLSearchParams(window.location.search);
let PARAM_ERROR: string | null = null;
let RATE: RenderRate = 48000;
try {
  RATE = resolveRate(params.get("rate"));
  if (params.get("probe") !== "1") throw new Error("this page has only the probe for now: open it with ?probe=1");
} catch (error) {
  PARAM_ERROR = error instanceof Error ? error.message : String(error);
}

const LOG_TAG = "[instrument-contract]";
const PROBE_SCHEMA_VERSION = 1;
const BPM = 120;
const NOTE_PULSE = 3840; // bar 2
const NOTE_PULSES = 960; // one beat
const SECONDS = 4;
const RAISED_A4 = 466.16;
/** −120 dBFS as a linear level */
const LEVEL_120 = 1e-6;
/** The f0 window starts this long after the note frame (past an attack) and ends at the note-off */
const F0_SKIP_SECONDS = 0.05;

const NOTE_FRAME = noteFrame(NOTE_PULSE, BPM, RATE);
const NOTE_OFF_FRAME = noteFrame(NOTE_PULSE + NOTE_PULSES, BPM, RATE);

interface F0Read { hz: number | null; crossings: number }

interface ProbeLine {
  instrument: InstrumentId;
  factory: string;
  error?: string;
  noteFrame: number;
  noteOffFrame: number;
  /** Peak of key 60 over both channels, dBFS */
  peakDb?: number;
  idle?: { exactZero: boolean; firstNonZeroFrame: number | null; value: number | null };
  /** First frame of key 60 with a sample != 0, and above 1e-6 */
  firstNonZeroFrame?: number | null;
  firstAbove1e6Frame?: number | null;
  /** First frame after which the output stays below −120 dBFS / exactly zero to the end (null: never) */
  below120FromFrame?: number | null;
  exactZeroFromFrame?: number | null;
  f0?: { key60: F0Read; key72: F0Read; a466: F0Read };
  velocity?: { peakDb1: number; peakDb05: number; stepDb: number };
  fieldPaths: FieldPath[];
  renderMs: number;
}

interface ProbeSummary {
  schemaVersion: number;
  runToken: number;
  sdkVersion: string;
  rate: number;
  scene: { bpm: number; notePulse: number; notePulses: number; seconds: number; raisedA4: number; f0SkipSeconds: number };
  elapsedMs: number;
  userAgent: string;
  lines: ProbeLine[];
}

const sceneOf = (instrument: InstrumentId, notes: Scene["notes"], baseFrequency = 440): Scene => ({
  instrument, notes, bpm: BPM, baseFrequency, overrides: [], seconds: SECONDS, variant: "main",
});
const note = (key: number, velocity = 1): Scene["notes"][number] => ({ positionPpqn: NOTE_PULSE, durationPpqn: NOTE_PULSES, key, velocity });

const absAt = (r: StereoRender, i: number): number => Math.max(Math.abs(r.left[i]), Math.abs(r.right[i]));

function peakDb(r: StereoRender): number {
  let peak = 0;
  for (let i = 0; i < r.left.length; i++) peak = Math.max(peak, absAt(r, i));
  return peak === 0 ? -Infinity : 20 * Math.log10(peak);
}

function firstFrame(r: StereoRender, above: number): number | null {
  for (let i = 0; i < r.left.length; i++) if (absAt(r, i) > above) return i;
  return null;
}

/** The first frame after which every frame is at or below `level` (0: exact zero); null when the last frame is not */
function quietFrom(r: StereoRender, level: number): number | null {
  for (let i = r.left.length - 1; i >= 0; i--) {
    if (absAt(r, i) > level) return i === r.left.length - 1 ? null : i + 1;
  }
  return 0;
}

/** Mean period of linearly interpolated rising zero crossings of the mid signal over [from, to) */
function zeroCrossingF0(r: StereoRender, from: number, to: number): F0Read {
  const crossings: number[] = [];
  let prev = (r.left[from] + r.right[from]) / 2;
  for (let i = from + 1; i < Math.min(to, r.left.length); i++) {
    const x = (r.left[i] + r.right[i]) / 2;
    if (prev < 0 && x >= 0) crossings.push(i - 1 + -prev / (x - prev));
    prev = x;
  }
  if (crossings.length < 3) return { hz: null, crossings: crossings.length };
  return { hz: (r.rate * (crossings.length - 1)) / (crossings[crossings.length - 1] - crossings[0]), crossings: crossings.length };
}

const f0Window = (r: StereoRender): F0Read => zeroCrossingF0(r, NOTE_FRAME + Math.round(F0_SKIP_SECONDS * RATE), NOTE_OFF_FRAME);

async function probeInstrument(project: Project, rig: ContractRig, instrument: InstrumentId): Promise<ProbeLine> {
  const started = performance.now();
  const unit = rig.units.get(rigKey(instrument, "main"));
  const box = unit === undefined ? undefined : project.boxGraph.findBox(UUID.parse(unit.instrumentUuid)).unwrapOrUndefined();
  const line: ProbeLine = {
    instrument, factory: FACTORY_KEYS[instrument], noteFrame: NOTE_FRAME, noteOffFrame: NOTE_OFF_FRAME,
    fieldPaths: box === undefined ? [] : overridePaths(box), renderMs: 0,
  };
  try {
    const idle = await renderScene(project, rig, sceneOf(instrument, []), RATE);
    const first = firstFrame(idle, 0);
    line.idle = { exactZero: first === null, firstNonZeroFrame: first, value: first === null ? null : idle.left[first] || idle.right[first] };
    const k60 = await renderScene(project, rig, sceneOf(instrument, [note(60)]), RATE);
    line.peakDb = peakDb(k60);
    line.firstNonZeroFrame = firstFrame(k60, 0);
    line.firstAbove1e6Frame = firstFrame(k60, LEVEL_120);
    line.below120FromFrame = quietFrom(k60, LEVEL_120);
    line.exactZeroFromFrame = quietFrom(k60, 0);
    const k72 = await renderScene(project, rig, sceneOf(instrument, [note(72)]), RATE);
    const a466 = await renderScene(project, rig, sceneOf(instrument, [note(60)], RAISED_A4), RATE);
    line.f0 = { key60: f0Window(k60), key72: f0Window(k72), a466: f0Window(a466) };
    const v05 = await renderScene(project, rig, sceneOf(instrument, [note(60, 0.5)]), RATE);
    const peakDb05 = peakDb(v05);
    line.velocity = { peakDb1: line.peakDb, peakDb05, stepDb: line.peakDb - peakDb05 };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`${LOG_TAG} ${instrument}: ${message}`);
    line.error = message;
  }
  line.renderMs = Math.round(performance.now() - started);
  return line;
}

const fmtDb = (db: number | undefined): string => (db === undefined ? "—" : Number.isFinite(db) ? db.toFixed(1) : "−∞");
const fmtFrame = (frame: number | null | undefined, ref: number): string =>
  frame === undefined ? "—" : frame === null ? "never" : `${frame} (${frame - ref >= 0 ? "+" : ""}${frame - ref})`;
const fmtHz = (f: F0Read | undefined): string => (f === undefined ? "—" : f.hz === null ? `— (${f.crossings})` : f.hz.toFixed(2));

const App: React.FC = () => {
  const [status, setStatus] = useState(PARAM_ERROR === null ? "Loading..." : `Error: ${PARAM_ERROR}`);
  const [auditState, setAuditState] = useState(PARAM_ERROR === null ? "idle" : `error:${PARAM_ERROR}`);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [boot, setBoot] = useState<{ project: Project; rig: ContractRig } | null>(null);
  const [running, setRunning] = useState(false);
  const [lines, setLines] = useState<ProbeLine[]>([]);
  const buffersRef = useRef<Map<string, AudioBuffer>>(new Map());

  useEffect(() => {
    if (PARAM_ERROR !== null) return;
    let mounted = true;
    (async () => {
      const { project } = await initializeOpenDAW({
        localAudioBuffers: buffersRef.current, bpm: BPM, audioContextSampleRate: RATE, onStatusUpdate: setStatus,
      });
      setStatus("Building the instruments...");
      const rig = await buildContractRig(project, buffersRef.current, RATE);
      return { project, rig };
    })()
      .then((booted) => {
        if (!mounted) {
          console.warn(`${LOG_TAG} boot finished after the page unmounted: its project is not used`);
          return;
        }
        setBoot(booted);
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

  const runProbe = useCallback(async (b: { project: Project; rig: ContractRig }): Promise<void> => {
    const runToken = Date.now();
    const runStarted = performance.now();
    const out: ProbeLine[] = [];
    for (const instrument of INSTRUMENT_IDS) {
      setAuditState(`running:${instrument}`);
      setStatus(`Rendering: ${instrument}`);
      out.push(await probeInstrument(b.project, b.rig, instrument));
      setLines([...out]);
    }
    const elapsed = Math.round(performance.now() - runStarted);
    setElapsedMs(elapsed);
    const summary: ProbeSummary = {
      schemaVersion: PROBE_SCHEMA_VERSION, runToken, sdkVersion: OPENDAW_SDK_VERSION, rate: RATE,
      scene: { bpm: BPM, notePulse: NOTE_PULSE, notePulses: NOTE_PULSES, seconds: SECONDS, raisedA4: RAISED_A4, f0SkipSeconds: F0_SKIP_SECONDS },
      elapsedMs: elapsed, userAgent: navigator.userAgent, lines: out,
    };
    const fileName = `instrument-contract-probe-${RATE}.json`;
    try {
      await uploadSummary(fileName, summary);
      setStatus(`Done — ${fileName}`);
      setAuditState(auditStateAfterRun(true));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isMissingSink(message)) {
        console.warn(`${LOG_TAG} probe not uploaded: no /__verify sink on this host (${message})`);
        setStatus(`Done, no probe file uploaded: this host has no /__verify sink (${message})`);
        setAuditState(auditStateAfterRun(false));
      } else {
        console.error(`${LOG_TAG} probe upload failed after the renders finished: ${message}`);
        setStatus(`Done, but the probe upload failed: ${message}`);
        setAuditState("done:upload-failed");
      }
    }
  }, []);

  const handleRun = useCallback(() => {
    if (boot === null || running) return;
    setRunning(true);
    setLines([]);
    setElapsedMs(null);
    runProbe(boot)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`${LOG_TAG} run failed: ${message}`);
        setStatus(`Error: ${message}`);
        setAuditState(`error:${message}`);
      })
      .finally(() => setRunning(false));
  }, [boot, running, runProbe]);

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="4" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3">
            <MoisesLogo />
            <Heading size="7">Instrument Contract Audit — probe</Heading>
          </Flex>
          <Text size="2" color="gray">
            Every instrument plays one beat at bar 2 ({BPM} bpm, note frame {NOTE_FRAME}, note-off {NOTE_OFF_FRAME}) in
            offline renders of {SECONDS} s with the master Maximizer removed: no note, key 60, key 72, key 60 with A4 at{" "}
            {RAISED_A4} Hz, and key 60 at velocity 0.5. Nothing is judged; the figures set the limits of the audit's rows.
            Offline render at {RATE} Hz, SDK {OPENDAW_SDK_VERSION}.
          </Text>
          <Callout.Root color="gray">
            <Callout.Icon><InfoCircledIcon /></Callout.Icon>
            <Callout.Text>
              Status: {status}{" "}
              <Badge id="audit-state" data-audit-state={auditState} data-elapsed-ms={elapsedMs ?? undefined}
                color={auditState.startsWith("error") ? "red" : auditState === "done" ? "green" : "amber"}>
                {auditState}
              </Badge>
              {elapsedMs !== null && ` in ${(elapsedMs / 1000).toFixed(1)} s`}
            </Callout.Text>
          </Callout.Root>
          <Card>
            <Flex direction="column" gap="3">
              <Button onClick={handleRun} disabled={boot === null || running} data-testid="run" style={{ alignSelf: "flex-start" }}>
                <PlayIcon /> {running ? "Rendering…" : "Run"}
              </Button>
              <Table.Root size="1" variant="surface">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>instrument</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>peak dBFS</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>idle</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>first ≠ 0</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>first &gt; 1e-6</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>&lt; −120 dB from</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>exact 0 from</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>f0 60 / 72 / A4 466</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>vel 1 / 0.5 dB</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>fields</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>time</Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {INSTRUMENT_IDS.map((instrument) => {
                    const line = lines.find((l) => l.instrument === instrument);
                    return (
                      <Table.Row key={instrument} data-instrument={instrument} data-error={line?.error}>
                        <Table.Cell><Text size="1" weight="bold">{instrument}</Text></Table.Cell>
                        {line?.error !== undefined ? (
                          <Table.Cell colSpan={10}><Badge color="red">error</Badge> <Text size="1">{line.error}</Text></Table.Cell>
                        ) : (
                          <>
                            <Table.Cell><Text size="1">{fmtDb(line?.peakDb)}</Text></Table.Cell>
                            <Table.Cell><Text size="1">{line?.idle === undefined ? "—" : line.idle.exactZero ? "exact 0" : `${line.idle.firstNonZeroFrame}: ${line.idle.value}`}</Text></Table.Cell>
                            <Table.Cell><Text size="1">{fmtFrame(line?.firstNonZeroFrame, NOTE_FRAME)}</Text></Table.Cell>
                            <Table.Cell><Text size="1">{fmtFrame(line?.firstAbove1e6Frame, NOTE_FRAME)}</Text></Table.Cell>
                            <Table.Cell><Text size="1">{fmtFrame(line?.below120FromFrame, NOTE_OFF_FRAME)}</Text></Table.Cell>
                            <Table.Cell><Text size="1">{fmtFrame(line?.exactZeroFromFrame, NOTE_OFF_FRAME)}</Text></Table.Cell>
                            <Table.Cell><Text size="1">{`${fmtHz(line?.f0?.key60)} / ${fmtHz(line?.f0?.key72)} / ${fmtHz(line?.f0?.a466)}`}</Text></Table.Cell>
                            <Table.Cell><Text size="1">{line?.velocity === undefined ? "—" : `${fmtDb(line.velocity.peakDb1)} / ${fmtDb(line.velocity.peakDb05)}`}</Text></Table.Cell>
                            <Table.Cell><Text size="1">{line === undefined ? "—" : line.fieldPaths.length}</Text></Table.Cell>
                            <Table.Cell><Text size="1">{line === undefined ? "—" : `${line.renderMs} ms`}</Text></Table.Cell>
                          </>
                        )}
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
