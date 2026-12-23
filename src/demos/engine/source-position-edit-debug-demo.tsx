// Source Position Edit While Playing — unlisted page.
//
//   source-position-edit-debug-demo.html[?rate=48000|44100]
//
// Edits where a sounding audio region reads its sample (waveform offset, a warp marker) while the engine plays it, and
// reads the source second off the sound: the sample is a rising sweep, so the pitch names the place. Each row is also
// rendered from a project that held the edit from the start. BUG PRESENT: the region reads on from the old place until
// the next jump, while the same kind of edit is followed on every control. Judges: src/lib/audit/sourcePositionEdit.ts;
// note: debug/2026-12-22-live-source-position-edit/note.md.
// DOM contract: #verdict carries data-verdict idle | running:<row> | BUG PRESENT | FIXED | INCONCLUSIVE | THREW.
// The summary goes to the dev server's /__verify sink as source-position-edit-<runToken>.json.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import type { Project } from "@opendaw/studio-core";
import type { UUID } from "@opendaw/lib-std";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { uploadSummary } from "@/lib/audit/midiEffectBootstrap";
import { registerSource } from "@/lib/audit/exportRegressionProject";
import { isMissingSink } from "@/lib/audit/exportRegressionArtifacts";
import { buildProject, EDIT_QUANTUM, JUMP_QUANTUM, QUANTUM, renderLive, renderWorker } from "@/lib/audit/liveEditParityRun";
import { createBase } from "@/lib/audit/liveEditParityRowRun";
import { BASE_BPM, SAMPLE_PULSES, SAMPLE_SECONDS } from "@/lib/audit/liveEditParityRows/base";
import { region, setWaveformOffset } from "@/lib/audit/liveEditParityRows/regions";
import { markTransients, moveMarker, stretch } from "@/lib/audit/liveEditParityRows/stretch";
import { NO_SETUP, type Build } from "@/lib/audit/liveEditParityRows/types";
import { judgeRow, judgeRun, readSourceSeconds, sweepSample, type Reading, type RowOutcome, type Verdict } from "@/lib/audit/sourcePositionEdit";
import "@radix-ui/themes/styles.css";
import { Badge, Button, Callout, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import { InfoCircledIcon, PlayIcon } from "@radix-ui/react-icons";

const NOTE_URL = "https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-22-live-source-position-edit/note.md";
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

let PARAM_ERROR: string | null = null;
let RATE: RenderRate = 48000;
try {
  RATE = resolveRate(new URLSearchParams(window.location.search).get("rate"));
} catch (error) {
  PARAM_ERROR = messageOf(error);
}
const EDIT_AT = EDIT_QUANTUM * QUANTUM / RATE;
const JUMP_AT = JUMP_QUANTUM * QUANTUM / RATE;
/** The jump goes to the song's third second (pulse 3840 at 120 bpm) */
const JUMPED_BY = JUMP_AT - 2;
/** The readings after the edit stay 0.2 s short of the marker at two seconds: a stretcher's block smears the change of speed there */
const READ_AT = [EDIT_AT - 0.2, EDIT_AT + 0.3, EDIT_AT + 0.5, EDIT_AT + 0.7, JUMP_AT + 0.3, JUMP_AT + 0.7];

/** Signalsmith's block, `preset_default` in the engine's signalsmith crate */
const BLOCK_SECONDS = 4096 / RATE;

const NATURAL = [[0, 0], [SAMPLE_PULSES / 2, SAMPLE_SECONDS / 2], [SAMPLE_PULSES, SAMPLE_SECONDS]] as const;
const setLoopOffset = region(0, (box) => box.loopOffset.setValue(960));
const both = (...builds: readonly Build[]): Build => (project, refs) => builds.forEach((build) => build(project, refs));
const asRecorded = (seconds: number): number => seconds;
const moved = (by: number) => (seconds: number): number => seconds + by;
/** The marker at two seconds now names sample second 2.5 */
const warped = (seconds: number): number => (seconds < 2 ? 1.25 * seconds : 2.5 + 0.75 * (seconds - 2));

interface Row {
  id: string; mode: string; edit: string; control: boolean; setup: Build; apply: Build;
  after: (seconds: number) => number;
  /** Varispeed changes the pitch with the speed */
  speed?: (songSeconds: number) => number;
}
const ROWS: readonly Row[] = [
  { id: "plain-waveform-offset", mode: "no play mode", edit: "waveform offset 0 → 0.6 s", control: false, setup: NO_SETUP, apply: setWaveformOffset, after: moved(0.6) },
  { id: "signalsmith-waveform-offset", mode: "Signalsmith", edit: "waveform offset 0 → 0.6 s", control: false, setup: stretch("signalsmith", NATURAL), apply: setWaveformOffset, after: moved(0.6) },
  { id: "signalsmith-marker", mode: "Signalsmith", edit: "the warp marker at 2 s: sample second 2 → 2.5", control: false, setup: stretch("signalsmith", NATURAL), apply: moveMarker, after: warped },
  { id: "varispeed-waveform-offset", mode: "varispeed", edit: "waveform offset 0 → 0.6 s", control: true, setup: stretch("varispeed", NATURAL), apply: setWaveformOffset, after: moved(0.6) },
  { id: "varispeed-marker", mode: "varispeed", edit: "the warp marker at 2 s: sample second 2 → 2.5", control: true, setup: stretch("varispeed", NATURAL), apply: moveMarker, after: warped, speed: (seconds) => (seconds < 2 ? 1.25 : 0.75) },
  { id: "timestretch-waveform-offset", mode: "time stretch", edit: "waveform offset 0 → 0.6 s", control: true, setup: both(markTransients, stretch("timestretch", NATURAL)), apply: setWaveformOffset, after: moved(0.6) },
  { id: "plain-loop-offset", mode: "no play mode", edit: "loop offset 0 → 0.5 s", control: true, setup: NO_SETUP, apply: setLoopOffset, after: moved(0.5) },
  { id: "signalsmith-loop-offset", mode: "Signalsmith", edit: "loop offset 0 → 0.5 s", control: true, setup: stretch("signalsmith", NATURAL), apply: setLoopOffset, after: moved(0.5) },
];

interface RowRecord { id: string; control: boolean; outcome: RowOutcome; expected: Reading[]; live: Reading[]; fresh: Reading[] }
interface Boot { project: Project; samples: [UUID.Bytes, UUID.Bytes] }

const songAt = (at: number): number => (at < JUMP_AT ? at : at - JUMPED_BY);
const show = (readings: readonly Reading[]): string => readings.map(({ source }) => (source === null ? "–" : source.toFixed(2))).join("  ");

const App: React.FC = () => {
  const [status, setStatus] = useState(PARAM_ERROR === null ? "Loading..." : `Error: ${PARAM_ERROR}`);
  const [verdict, setVerdict] = useState(PARAM_ERROR === null ? "idle" : "THREW");
  const [boot, setBoot] = useState<Boot | null>(null);
  const [running, setRunning] = useState(false);
  const [records, setRecords] = useState<RowRecord[]>([]);
  const buffersRef = useRef<Map<string, AudioBuffer>>(new Map());

  const fail = useCallback((error: unknown): void => {
    console.error(`[source-position-edit] ${messageOf(error)}`);
    setStatus(`Error: ${messageOf(error)}`);
    setVerdict("THREW");
  }, []);

  useEffect(() => {
    if (PARAM_ERROR !== null) return;
    let mounted = true;
    (async (): Promise<Boot> => {
      const { project, audioContext } = await initializeOpenDAW({
        localAudioBuffers: buffersRef.current, bpm: BASE_BPM, audioContextSampleRate: RATE, onStatusUpdate: setStatus,
      });
      const sample = await registerSource(audioContext, buffersRef.current, RATE, sweepSample(RATE));
      return { project, samples: [sample, sample] };
    })().then((booted) => {
      if (!mounted) return;
      setBoot(booted);
      setStatus("Ready");
    }).catch((error: unknown) => { if (mounted) fail(error); });
    return () => { mounted = false; };
  }, [fail]);

  const run = useCallback(async ({ project, samples }: Boot): Promise<void> => {
    const base = createBase(project, "audio", samples);
    const out: RowRecord[] = [];
    try {
      for (const row of ROWS) {
        setVerdict(`running:${row.id}`);
        setStatus(`Rendering: ${row.mode}, ${row.edit}`);
        const setup = (target: Project): void => row.setup(target, base.refs);
        const edits = [{ quantum: EDIT_QUANTUM, apply: (target: Project): void => row.apply(target, base.refs) }];
        const live = await renderLive(base.project, RATE, setup, edits);
        live.dispose();
        const built = buildProject(base.project, setup, edits);
        const fresh = await renderWorker(built.project, RATE, live.latencyFrames).finally(() => built.project.terminate());
        const read = (channel: Float32Array, isFresh: boolean): Reading[] => READ_AT.map((at) => ({
          at, source: readSourceSeconds(channel, at, RATE, isFresh || at >= EDIT_AT ? row.speed?.(songAt(at)) : 1),
        }));
        // the edited unit is panned hard left
        const [heard, wanted] = [read(live.channels[0], false), read(fresh[0], true)];
        out.push({
          id: row.id, control: row.control, live: heard, fresh: wanted,
          expected: READ_AT.map((at) => ({ at, source: at < EDIT_AT ? at : row.after(songAt(at)) })),
          outcome: judgeRow({ before: asRecorded, after: row.after, editAt: EDIT_AT, takeUpSeconds: BLOCK_SECONDS, untilJump: JUMP_AT, jumpedBy: JUMPED_BY, live: heard, fresh: wanted }),
        });
        setRecords([...out]);
      }
    } finally {
      base.project.terminate();
    }
    const judged: Verdict = judgeRun(out);
    const fileName = `source-position-edit-${Date.now()}.json`;
    let uploaded = fileName;
    try {
      await uploadSummary(fileName, { schemaVersion: 1, sdkVersion: OPENDAW_SDK_VERSION, rate: RATE, userAgent: navigator.userAgent, verdict: judged, readAt: READ_AT, rows: out });
    } catch (error) {
      // the sink exists on the dev server only
      if (!isMissingSink(messageOf(error))) throw error;
      uploaded = "no /__verify sink on this host";
    }
    setStatus(`Done (${uploaded})`);
    setVerdict(judged);
  }, []);

  const handleRun = useCallback(() => {
    if (boot === null || running) return;
    setRunning(true);
    setRecords([]);
    run(boot).catch(fail).finally(() => setRunning(false));
  }, [boot, running, run, fail]);

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="4" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3">
            <MoisesLogo />
            <Heading size="7">Source Position Edit While Playing</Heading>
          </Flex>
          <DebugLinkBar links={[{ label: "Note: debug/2026-12-22-live-source-position-edit/note.md", href: NOTE_URL, kind: "note" }, { label: "openDAW#656", href: "https://github.com/andremichelle/openDAW/issues/656", kind: "note" }]} />
          <Text size="2" color="gray">
            The sample is a rising sweep, so the pitch heard names the sample second being read. Each row edits that place while the
            engine plays the region, at {EDIT_AT.toFixed(2)} s, and jumps the transport at {JUMP_AT.toFixed(2)} s. The numbers are sample
            seconds heard at {READ_AT.map((at) => at.toFixed(2)).join(", ")} s: the first before the edit, the last two after the jump.
            Offline and silent at {RATE} Hz, SDK {OPENDAW_SDK_VERSION}.
          </Text>
          <Callout.Root color="gray">
            <Callout.Icon><InfoCircledIcon /></Callout.Icon>
            <Callout.Text>
              Status: {status}{" "}
              <Badge id="verdict" data-verdict={verdict} color={verdict === "FIXED" ? "green" : verdict === "BUG PRESENT" || verdict === "THREW" ? "red" : "amber"}>
                {verdict}
              </Badge>
            </Callout.Text>
          </Callout.Root>
          <Button onClick={handleRun} disabled={boot === null || running} style={{ alignSelf: "flex-start" }}>
            <PlayIcon /> {running ? "Rendering…" : "Run"}
          </Button>
          <Table.Root size="1" variant="surface">
            <Table.Header>
              <Table.Row>
                {["play mode", "edit", "expected", "heard live", "outcome"].map((name) => <Table.ColumnHeaderCell key={name}>{name}</Table.ColumnHeaderCell>)}
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {ROWS.map((row) => {
                const record = records.find(({ id }) => id === row.id);
                return (
                  <Table.Row key={row.id} data-row={row.id} data-outcome={record?.outcome}>
                    <Table.Cell><Text size="1" weight="bold">{row.mode}</Text>{row.control && <Text size="1" color="gray"> (control)</Text>}</Table.Cell>
                    <Table.Cell><Text size="1">{row.edit}</Text></Table.Cell>
                    <Table.Cell><Text size="1" style={{ whiteSpace: "pre" }}>{record === undefined ? "–" : show(record.expected)}</Text></Table.Cell>
                    <Table.Cell><Text size="1" style={{ whiteSpace: "pre" }}>{record === undefined ? "–" : show(record.live)}</Text></Table.Cell>
                    <Table.Cell>
                      {record === undefined ? <Badge color="gray">pending</Badge>
                        : <Badge color={record.outcome === "follows" ? "green" : record.outcome === "reads-on" ? "red" : "amber"}>{record.outcome}</Badge>}
                    </Table.Cell>
                  </Table.Row>
                );
              })}
            </Table.Body>
          </Table.Root>
        </Flex>
      </Container>
    </Theme>
  );
};

createRoot(document.getElementById("root")!).render(<App />);
