// Audio Effect Semantics Audit — unlisted page.
//
//   audio-effect-semantics-audit-debug-demo.html[?rate=48000|44100][&row=all|<id>][&device=all|<device>]
//
// One Tape unit plays an in-memory signal. Each row is one claim of a stock audio effect's manual
// (src/lib/audit/audioEffectSemanticsRows.ts). A render row's reference and renders are offline renders of copies of the
// project, each copy set to the row's tempo, given the row's signal as one region from 0, and the row's build
// (`prepareRenderCopy`, the master Maximizer removed); rows whose reference is the bare unit share one bare render per
// signal and tempo within a run. A range row renders nothing: the device is inserted on a `project.copy()` (terminated
// afterwards, so the live project never holds it) and its `check` reads `SchemaParameters.describe` and the box. A row
// reads OK when its verdict is the status it expects; any throw (a failed level floor included) is an errored row.
// Register: debug/2026-12-16-audio-effect-semantics/note.md. DOM contract: #audit-state carries data-audit-state walking
// idle → running:<row> → done | error:<message>, data-counts "ok,not-ok,errored" and data-elapsed-ms once done. The
// summary goes to the dev server's /__verify sink as audio-effect-semantics-summary-<runToken>.json.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { asInstanceOf, UUID } from "@opendaw/lib-std";
import { PPQN } from "@opendaw/lib-dsp";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import { AudioFileBox, AudioRegionBox, AudioUnitBox, TrackBox, ValueEventCollectionBox } from "@opendaw/studio-boxes";
import { InstrumentFactories, SchemaParameters } from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { renderOfflineSlice } from "@/lib/offlineScan";
import { schemaBoxOf } from "@/lib/deviceFields";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { uploadSummary } from "@/lib/audit/midiEffectBootstrap";
import { sourceUuid } from "@/lib/audit/exportRegressionProject";
import { prepareRenderCopy } from "@/lib/audit/fxContainers";
import {
  AES_DEVICES, insertDevice, resolveRows, type AesBuild, type AesDevice, type AesRangeRow, type AesRenderRow, type AesRow,
} from "@/lib/audit/audioEffectSemanticsRows";
import type { AesStatus, AesVerdict } from "@/lib/audit/audioEffectSemanticsJudges";
import type { AesSignal } from "@/lib/audit/audioEffectSemanticsSignals";
import "@radix-ui/themes/styles.css";
import { Badge, Button, Callout, Card, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import { InfoCircledIcon, PlayIcon } from "@radix-ui/react-icons";

const params = new URLSearchParams(window.location.search);
let PARAM_ERROR: string | null = null;
let RATE: RenderRate = 48000;
let ROWS: readonly AesRow[] = [];
try {
  RATE = resolveRate(params.get("rate"));
  ROWS = resolveRows(params.get("row"), params.get("device"));
} catch (error) {
  PARAM_ERROR = error instanceof Error ? error.message : String(error);
}

const DEFAULT_BPM = 120;
const NOTE_URL = "https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-16-audio-effect-semantics/note.md";
const AES_SCHEMA_VERSION = 1;

interface AesRowRecord {
  id: string;
  device: AesDevice;
  label: string;
  expected: AesStatus;
  status: AesStatus | "error";
  ok: boolean;
  figure: string;
  values: Readonly<Record<string, number | null>>;
  renderMs: number;
  error?: string;
}

interface AesSummary {
  schemaVersion: number;
  runToken: number;
  sdkVersion: string;
  rate: number;
  elapsedMs: number;
  userAgent: string;
  counts: { ok: number; notOk: number; errored: number };
  rows: AesRowRecord[];
}

interface Boot {
  project: Project;
  /** The Tape's unit and track on the live project; a copy holds boxes under the same uuids */
  unitUuid: UUID.Bytes;
  trackUuid: UUID.Bytes;
  /** The content-addressed sample uuid of each selected row's signal, by `signal.key` */
  sources: Map<string, UUID.Bytes>;
}

const rowBpm = (row: AesRenderRow): number => row.bpm ?? DEFAULT_BPM;

/** The row's tempo, then its signal on the copy's Tape track: one file, one region from 0 for the signal's length */
function placeSource(copy: Project, trackUuid: UUID.Bytes, sampleUuid: UUID.Bytes, signal: AesSignal, bpm: number): void {
  const { boxGraph, editing } = copy;
  editing.modify(() => copy.timelineBox.bpm.setValue(bpm));
  const duration = Math.round(PPQN.secondsToPulses(signal.seconds, bpm));
  editing.modify(() => {
    const track = asInstanceOf(boxGraph.findBox(trackUuid).unwrap("the Tape's track is not on the copy"), TrackBox);
    const file = AudioFileBox.create(boxGraph, sampleUuid, (box) => {
      box.fileName.setValue(signal.key);
      box.endInSeconds.setValue(signal.seconds);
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
      box.label.setValue(signal.key);
    });
  });
}

async function renderWith(boot: Boot, row: AesRenderRow, build: AesBuild | null): Promise<Float32Array[]> {
  const sample = boot.sources.get(row.signal.key);
  if (sample === undefined) throw new Error(`no source registered for ${row.signal.key}`);
  const { channels } = await renderOfflineSlice(boot.project, 0, row.signal.seconds, RATE, {
    mutateCopy: (copy) => {
      placeSource(copy, boot.trackUuid, sample, row.signal, rowBpm(row));
      prepareRenderCopy(copy, boot.unitUuid, build);
    },
  });
  return channels;
}

async function runRenderRow(
  boot: Boot, row: AesRenderRow, bareCache: Map<string, Promise<Float32Array[]>>,
): Promise<AesVerdict> {
  let reference: Float32Array[];
  if (row.reference === null) {
    // rows judged against the bare unit on the same signal and tempo share one render per run
    const key = `${row.signal.key}@${rowBpm(row)}`;
    let cached = bareCache.get(key);
    if (cached === undefined) {
      cached = renderWith(boot, row, null);
      bareCache.set(key, cached);
      // a failed bare render leaves the cache, so a later row renders it anew; the awaiting row rethrows the failure
      cached.catch(() => bareCache.delete(key));
    }
    reference = await cached;
  } else {
    reference = await renderWith(boot, row, row.reference);
  }
  const renders: Float32Array[][] = [];
  for (const render of row.renders) renders.push(await renderWith(boot, row, render.build));
  return row.judge(reference, renders, { rate: RATE, bpm: rowBpm(row), input: row.signal.make(RATE) });
}

/** The device inserted on a throwaway copy (never the live project), its descriptions read, the copy terminated */
function runRangeRow(boot: Boot, row: AesRangeRow): AesVerdict {
  const copy = boot.project.copy();
  try {
    const unit = asInstanceOf(copy.boxGraph.findBox(boot.unitUuid).unwrap("the unit is not on the copy"), AudioUnitBox);
    const box = schemaBoxOf(insertDevice(copy, unit, row.factory, () => {}));
    return row.check(SchemaParameters.describe(box), box);
  } finally {
    copy.terminate();
  }
}

const App: React.FC = () => {
  const [status, setStatus] = useState(PARAM_ERROR === null ? "Loading..." : `Error: ${PARAM_ERROR}`);
  const [auditState, setAuditState] = useState(PARAM_ERROR === null ? "idle" : `error:${PARAM_ERROR}`);
  const [counts, setCounts] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [boot, setBoot] = useState<Boot | null>(null);
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<AesRowRecord[]>([]);
  const buffersRef = useRef<Map<string, AudioBuffer>>(new Map());

  useEffect(() => {
    if (PARAM_ERROR !== null) return;
    let mounted = true;
    (async (): Promise<Boot> => {
      const { project, audioContext } = await initializeOpenDAW({
        localAudioBuffers: buffersRef.current, bpm: DEFAULT_BPM, audioContextSampleRate: RATE, onStatusUpdate: setStatus,
      });
      const sources = new Map<string, UUID.Bytes>();
      for (const row of ROWS) {
        if (row.kind !== "render" || sources.has(row.signal.key)) continue;
        const samples = row.signal.make(RATE);
        const uuid = await sourceUuid(RATE, samples);
        const buffer = audioContext.createBuffer(2, samples[0].length, RATE);
        buffer.getChannelData(0).set(samples[0]);
        buffer.getChannelData(1).set(samples[1]);
        buffersRef.current.set(UUID.toString(uuid), buffer);
        sources.set(row.signal.key, uuid);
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
    const runStarted = performance.now();
    const bareCache = new Map<string, Promise<Float32Array[]>>();
    const out: AesRowRecord[] = [];
    for (const row of ROWS) {
      setAuditState(`running:${row.id}`);
      setStatus(`Rendering: ${row.label}`);
      const started = performance.now();
      const base = { id: row.id, device: row.device, label: row.label, expected: row.expected };
      try {
        const verdict = row.kind === "render" ? await runRenderRow(b, row, bareCache) : runRangeRow(b, row);
        out.push({
          ...base, status: verdict.status, ok: verdict.status === row.expected, figure: verdict.figure,
          values: verdict.values, renderMs: Math.round(performance.now() - started),
        });
      } catch (error) {
        // a build, render, level floor or judge that threw: an errored row, never a pass; the later rows stand on their own
        const message = error instanceof Error ? `${error.name === "Error" ? "" : `${error.name}: `}${error.message}` : String(error);
        console.error(`[audio-effect-semantics] ${row.id}: ${message}`);
        out.push({
          ...base, status: "error", ok: false, figure: message, values: {},
          renderMs: Math.round(performance.now() - started), error: message,
        });
      }
      setRows([...out]);
    }
    const elapsed = Math.round(performance.now() - runStarted);
    const tally = {
      ok: out.filter((r) => r.ok).length,
      notOk: out.filter((r) => !r.ok && r.status !== "error").length,
      errored: out.filter((r) => r.status === "error").length,
    };
    const summary: AesSummary = {
      schemaVersion: AES_SCHEMA_VERSION, runToken, sdkVersion: OPENDAW_SDK_VERSION, rate: RATE, elapsedMs: elapsed,
      userAgent: navigator.userAgent, counts: tally, rows: out,
    };
    // the tally first, so a failed upload still leaves the counts readable on #audit-state
    setElapsedMs(elapsed);
    setCounts(`${tally.ok},${tally.notOk},${tally.errored}`);
    const fileName = `audio-effect-semantics-summary-${runToken}.json`;
    try {
      await uploadSummary(fileName, summary);
      setStatus(`Done — ${fileName}`);
    } catch (error) {
      // the sink exists on the dev server only: the public host answers 404 or 405 and the run still stands
      const message = error instanceof Error ? error.message : String(error);
      if (!/HTTP 40[45]\b/.test(message)) throw error;
      console.warn(`[audio-effect-semantics] summary not uploaded: no /__verify sink on this host (${message})`);
      setStatus(`Done (no /__verify sink on this host: ${message})`);
    }
    setAuditState("done");
  }, []);

  const handleRun = useCallback(() => {
    if (boot === null || running) return;
    setRunning(true);
    setRows([]);
    setCounts(null);
    setElapsedMs(null);
    runAudit(boot)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error("[audio-effect-semantics] run failed: " + message);
        setStatus(`Error: ${message}`);
        setAuditState(`error:${message}`);
      })
      .finally(() => setRunning(false));
  }, [boot, running, runAudit]);

  const color = (record: AesRowRecord): "green" | "amber" | "red" => (record.status === "error" ? "red" : record.ok ? "green" : "amber");
  const devices = AES_DEVICES.filter((device) => ROWS.some((row) => row.device === device));

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="4" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3">
            <MoisesLogo />
            <Heading size="7">Audio Effect Semantics Audit</Heading>
          </Flex>
          <DebugLinkBar links={[
            { label: "Register: debug/2026-12-16-audio-effect-semantics/note.md", href: NOTE_URL, kind: "note" },
            { label: "Upstream: openDAW#622 (Delay wet level)", href: "https://github.com/andremichelle/openDAW/issues/622", kind: "note" },
            { label: "Upstream: openDAW#623 (Gate, Fold, Crusher manual text)", href: "https://github.com/andremichelle/openDAW/issues/623", kind: "note" },
          ]} />
          <Text size="2" color="gray">
            One Tape plays an in-memory signal. Each row is one claim of a stock audio effect's manual: a render row is built on a
            copy of the project and rendered offline against a reference render (the bare unit or a build of its own), the master
            Maximizer removed; a range row reads the device's parameter descriptions. A row is OK when it reads what it expects:
            {" "}<Badge color="gray">as-claimed</Badge>, <Badge color="gray">differs</Badge> for the positive controls,
            {" "}<Badge color="gray">reported</Badge> where the manual gives no figure. Offline render at {RATE} Hz, SDK
            {" "}{OPENDAW_SDK_VERSION}.
          </Text>
          <Callout.Root color="gray">
            <Callout.Icon><InfoCircledIcon /></Callout.Icon>
            <Callout.Text>
              Status: {status}{" "}
              <Badge id="audit-state" data-audit-state={auditState} data-counts={counts ?? undefined}
                data-elapsed-ms={elapsedMs ?? undefined}
                color={auditState.startsWith("error") ? "red" : auditState === "done" ? "green" : "amber"}>
                {auditState}
              </Badge>
              {counts !== null && ` ok / not ok / errored: ${counts.split(",").join(" / ")}`}
              {elapsedMs !== null && ` in ${(elapsedMs / 1000).toFixed(1)} s`}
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
                    <Table.ColumnHeaderCell>time</Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {devices.map((device) => (
                    <React.Fragment key={device}>
                      <Table.Row data-device={device}>
                        <Table.Cell colSpan={5}><Text size="2" weight="bold">{device}</Text></Table.Cell>
                      </Table.Row>
                      {ROWS.filter((row) => row.device === device).map((row) => {
                        const record = rows.find((r) => r.id === row.id);
                        return (
                          <Table.Row key={row.id} data-row={row.id} data-status={record?.status}
                            data-ok={record === undefined ? undefined : String(record.ok)}>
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
                    </React.Fragment>
                  ))}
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
