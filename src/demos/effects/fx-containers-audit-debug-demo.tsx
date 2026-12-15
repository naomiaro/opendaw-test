// FX Containers Audit — unlisted page.
//
//   fx-containers-audit-debug-demo.html[?rate=48000|44100][&row=all|<id>]
//
// One Tape unit plays an in-memory source (a log sweep, or the probe: a 997 Hz sine left, impulses right). Each row is
// one claim of the container manuals (FX Bundler, FX Composite, Frequency Split, Mid/Side Split, Stereo Split): its
// reference and its renders are offline renders of copies of the project, each copy given the row's source region and
// the row's build (src/lib/audit/fxContainers.ts, `prepareRenderCopy`), with the master Maximizer removed. A row reads
// OK when its verdict is the status the row expects (`as-claimed`, `differs` for the positive control, `reported` for
// the row with no claim). Register: debug/2026-12-15-fx-containers/note.md. DOM contract: #audit-state carries
// data-audit-state walking idle → running:<row> → done | error:<message>, and data-counts "ok,not-ok,errored" once
// done; a row that failed on its own is an errored row under `done`. The summary goes to the dev server's /__verify
// sink as fx-containers-summary-<runToken>.json.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { asInstanceOf, UUID } from "@opendaw/lib-std";
import { PPQN } from "@opendaw/lib-dsp";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import { AudioFileBox, AudioRegionBox, TrackBox, ValueEventCollectionBox } from "@opendaw/studio-boxes";
import { InstrumentFactories } from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { renderOfflineSlice } from "@/lib/offlineScan";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { uploadSummary } from "@/lib/audit/midiEffectBootstrap";
import { sourceUuid } from "@/lib/audit/exportRegressionProject";
import {
  FX_RENDER_SECONDS, FX_SOURCES, prepareRenderCopy, resolveRows, type FxBuild, type FxRow, type FxSource, type FxStatus,
} from "@/lib/audit/fxContainers";
import "@radix-ui/themes/styles.css";
import { Badge, Button, Callout, Card, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import { InfoCircledIcon, PlayIcon } from "@radix-ui/react-icons";

const params = new URLSearchParams(window.location.search);
let PARAM_ERROR: string | null = null;
let RATE: RenderRate = 48000;
let ROWS: readonly FxRow[] = [];
try {
  RATE = resolveRate(params.get("rate"));
  ROWS = resolveRows(params.get("row"));
} catch (error) {
  PARAM_ERROR = error instanceof Error ? error.message : String(error);
}

const BPM = 120;
const NOTE_URL = "https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-15-fx-containers/note.md";
export const FX_SCHEMA_VERSION = 1;

export interface FxRowRecord {
  id: string;
  label: string;
  expected: FxStatus;
  status: FxStatus | "error";
  ok: boolean;
  figure: string;
  values: Readonly<Record<string, number | null>>;
  renderMs: number;
  error?: string;
}

export interface FxSummary {
  schemaVersion: number;
  runToken: number;
  sdkVersion: string;
  rate: number;
  bpm: number;
  renderSeconds: number;
  userAgent: string;
  counts: { ok: number; notOk: number; errored: number };
  rows: FxRowRecord[];
}

interface Boot {
  project: Project;
  /** The Tape's unit and track on the live project; a copy holds boxes under the same uuids */
  unitUuid: UUID.Bytes;
  trackUuid: UUID.Bytes;
  /** The content-addressed sample uuid of each source, its buffer registered with the sample manager */
  sources: Record<FxSource, UUID.Bytes>;
}

/** The row's source on the copy's Tape track: one file, one region from 0 for the whole render */
function placeSource(copy: Project, trackUuid: UUID.Bytes, sampleUuid: UUID.Bytes, source: FxSource): void {
  const { boxGraph, editing } = copy;
  const duration = Math.round(PPQN.secondsToPulses(FX_RENDER_SECONDS, BPM));
  editing.modify(() => {
    const track = asInstanceOf(boxGraph.findBox(trackUuid).unwrap("the Tape's track is not on the copy"), TrackBox);
    const file = AudioFileBox.create(boxGraph, sampleUuid, (box) => {
      box.fileName.setValue(source);
      box.endInSeconds.setValue(FX_RENDER_SECONDS);
    });
    const events = ValueEventCollectionBox.create(boxGraph, UUID.generate());
    AudioRegionBox.create(boxGraph, UUID.generate(), (box) => {
      box.regions.refer(track.regions);
      box.file.refer(file);
      box.events.refer(events.owners);
      box.position.setValue(0);
      box.duration.setValue(duration);
      box.loopOffset.setValue(0);
      box.loopDuration.setValue(duration);
      box.label.setValue(source);
    });
  });
}

async function renderWith(boot: Boot, row: FxRow, build: FxBuild | null): Promise<Float32Array[]> {
  const { channels } = await renderOfflineSlice(boot.project, 0, FX_RENDER_SECONDS, RATE, {
    mutateCopy: (copy) => {
      placeSource(copy, boot.trackUuid, boot.sources[row.source], row.source);
      prepareRenderCopy(copy, boot.unitUuid, build);
    },
  });
  return channels;
}

const App: React.FC = () => {
  const [status, setStatus] = useState(PARAM_ERROR === null ? "Loading..." : `Error: ${PARAM_ERROR}`);
  const [auditState, setAuditState] = useState(PARAM_ERROR === null ? "idle" : `error:${PARAM_ERROR}`);
  const [counts, setCounts] = useState<string | null>(null);
  const [boot, setBoot] = useState<Boot | null>(null);
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<FxRowRecord[]>([]);
  const buffersRef = useRef<Map<string, AudioBuffer>>(new Map());

  useEffect(() => {
    if (PARAM_ERROR !== null) return;
    let mounted = true;
    (async (): Promise<Boot> => {
      const { project, audioContext } = await initializeOpenDAW({
        localAudioBuffers: buffersRef.current, bpm: BPM, audioContextSampleRate: RATE, onStatusUpdate: setStatus,
      });
      const sources = {} as Record<FxSource, UUID.Bytes>;
      for (const source of Object.keys(FX_SOURCES) as FxSource[]) {
        const samples = FX_SOURCES[source](RATE, FX_RENDER_SECONDS);
        const uuid = await sourceUuid(RATE, samples);
        const buffer = audioContext.createBuffer(2, samples[0].length, RATE);
        buffer.getChannelData(0).set(samples[0]);
        buffer.getChannelData(1).set(samples[1]);
        buffersRef.current.set(UUID.toString(uuid), buffer);
        sources[source] = uuid;
      }
      const { audioUnitBox, trackBox } = project.editing
        .modify(() => project.api.createInstrument(InstrumentFactories.Tape))
        .unwrap("no Tape was created");
      return { project, unitUuid: audioUnitBox.address.uuid, trackUuid: trackBox.address.uuid, sources };
    })()
      .then((booted) => {
        if (!mounted) return;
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

  const runAudit = useCallback(async (b: Boot): Promise<void> => {
    const runToken = Date.now();
    const out: FxRowRecord[] = [];
    for (const row of ROWS) {
      setAuditState(`running:${row.id}`);
      setStatus(`Rendering: ${row.label}`);
      const started = performance.now();
      try {
        const reference = await renderWith(b, row, row.reference);
        const renders: Float32Array[][] = [];
        for (const render of row.renders) renders.push(await renderWith(b, row, render.build));
        const verdict = row.judge(reference, renders, RATE);
        out.push({
          id: row.id, label: row.label, expected: row.expected, status: verdict.status, ok: verdict.status === row.expected,
          figure: verdict.figure, values: verdict.values, renderMs: Math.round(performance.now() - started),
        });
      } catch (error) {
        // a row whose build, render or judge threw: an errored row, never a pass; the later rows stand on their own
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[fx-containers] ${row.id}: ${message}`);
        out.push({
          id: row.id, label: row.label, expected: row.expected, status: "error", ok: false, figure: message, values: {},
          renderMs: Math.round(performance.now() - started), error: message,
        });
      }
      setRows([...out]);
    }
    const tally = {
      ok: out.filter((r) => r.ok).length,
      notOk: out.filter((r) => !r.ok && r.status !== "error").length,
      errored: out.filter((r) => r.status === "error").length,
    };
    const summary: FxSummary = {
      schemaVersion: FX_SCHEMA_VERSION, runToken, sdkVersion: OPENDAW_SDK_VERSION, rate: RATE, bpm: BPM,
      renderSeconds: FX_RENDER_SECONDS, userAgent: navigator.userAgent, counts: tally, rows: out,
    };
    const fileName = `fx-containers-summary-${runToken}.json`;
    try {
      await uploadSummary(fileName, summary);
      setStatus(`Done — ${fileName}`);
    } catch (error) {
      // the sink exists on the dev server only: the public host answers 404 or 405 and the run still stands
      const message = error instanceof Error ? error.message : String(error);
      if (!/HTTP 40[45]\b/.test(message)) throw error;
      console.warn(`[fx-containers] summary not uploaded: no /__verify sink on this host (${message})`);
      setStatus(`Done (no /__verify sink on this host: ${message})`);
    }
    setCounts(`${tally.ok},${tally.notOk},${tally.errored}`);
    setAuditState("done");
  }, []);

  const handleRun = useCallback(() => {
    if (boot === null || running) return;
    setRunning(true);
    setRows([]);
    setCounts(null);
    runAudit(boot)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error("[fx-containers] run failed: " + message);
        setStatus(`Error: ${message}`);
        setAuditState(`error:${message}`);
      })
      .finally(() => setRunning(false));
  }, [boot, running, runAudit]);

  const color = (record: FxRowRecord): "green" | "amber" | "red" => (record.status === "error" ? "red" : record.ok ? "green" : "amber");

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="4" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3">
            <MoisesLogo />
            <Heading size="7">FX Containers Audit</Heading>
          </Flex>
          <DebugLinkBar links={[
            { label: "Register: debug/2026-12-15-fx-containers/note.md", href: NOTE_URL, kind: "note" },
          ]} />
          <Text size="2" color="gray">
            One Tape plays an in-memory source: a 20 Hz–20 kHz log sweep, or the probe (a 997 Hz sine on the left, impulses on the
            right). Each row is one claim of the container manuals, built on a copy of the project and rendered offline against a
            reference render of the same unit, the master Maximizer removed. A row is OK when it reads what the row expects:
            {" "}<Badge color="gray">as-claimed</Badge>, <Badge color="gray">differs</Badge> for the positive control,
            {" "}<Badge color="gray">reported</Badge> for the row with no claim. Offline render at {RATE} Hz, {FX_RENDER_SECONDS} s,
            {" "}SDK {OPENDAW_SDK_VERSION}.
          </Text>
          <Callout.Root color="gray">
            <Callout.Icon><InfoCircledIcon /></Callout.Icon>
            <Callout.Text>
              Status: {status}{" "}
              <Badge id="audit-state" data-audit-state={auditState} data-counts={counts ?? undefined}
                color={auditState.startsWith("error") ? "red" : auditState === "done" ? "green" : "amber"}>
                {auditState}
              </Badge>
              {counts !== null && ` ok / not ok / errored: ${counts.split(",").join(" / ")}`}
            </Callout.Text>
          </Callout.Root>
          <Card>
            <Flex direction="column" gap="3">
              <Button onClick={handleRun} disabled={boot === null || running} data-testid="run" style={{ alignSelf: "flex-start" }}>
                <PlayIcon /> {running ? "Rendering…" : "Run audit"}
              </Button>
              <Table.Root size="1" variant="surface">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>row</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>expected</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>status</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>figure</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>render</Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {ROWS.map((row) => {
                    const record = rows.find((r) => r.id === row.id);
                    return (
                      <Table.Row key={row.id} data-row={row.id} data-status={record?.status} data-ok={record === undefined ? undefined : String(record.ok)}>
                        <Table.Cell>
                          <Flex direction="column" gap="1">
                            <Text size="1" weight="bold">{row.id}</Text>
                            <Text size="1" color="gray">{row.claim}</Text>
                          </Flex>
                        </Table.Cell>
                        <Table.Cell><Text size="1">{row.expected}</Text></Table.Cell>
                        <Table.Cell>{record === undefined ? <Badge color="gray">pending</Badge> : <Badge color={color(record)}>{record.status}</Badge>}</Table.Cell>
                        <Table.Cell><Text size="1">{record?.figure ?? "—"}</Text></Table.Cell>
                        <Table.Cell><Text size="1">{record === undefined ? "—" : `${record.renderMs} ms`}</Text></Table.Cell>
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
