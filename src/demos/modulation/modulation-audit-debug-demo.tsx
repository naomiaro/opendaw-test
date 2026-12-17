// Modulation Audit — unlisted page.
//
//   modulation-audit-debug-demo.html[?rate=48000|44100][&row=all|<id>][&family=all|<family>]
//
// The live project holds six Tapes, one per probe key, each playing a constant 0.1 source registered at boot; five
// carry a probe Werkstatt (its output is the value its parameter receives), compiled once, and S a StereoTool
// (src/lib/audit/modulationScene.ts `buildModulationRig`). Each row is one modulation claim
// (src/lib/audit/modulationRows.ts): a render row's renders are offline renders of copies of the project, each copy
// given the render's scene (modulators, assignments, lanes, bpm; the master Maximizer removed) by `applyModScene`, as a
// slice (`renderOfflineSlice`) or driven op by op (`renderTransportScript`); a graph row checks the box graph of
// throwaway copies (`modGraphIO`), each terminated afterwards, and may render one as it stands. Nothing a row builds
// reaches the live project. A row reads OK when its verdict is the status it expects; any throw is an errored row. A
// gate row (probe-reference, edge-saw) that does not read OK stops the run: every later row is recorded as not run.
// DOM contract: #audit-state carries data-audit-state walking idle → running:<row> → done | done:no-summary (a host
// without the /__verify sink) | done:upload-failed (the rows finished, the upload failed otherwise) | error:<message>,
// data-counts "ok,not-ok,errored" and data-elapsed-ms once the rows finished. The summary goes to the dev server's
// /__verify sink as modulation-summary-<runToken>.json.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Option, UUID } from "@opendaw/lib-std";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import type { Project } from "@opendaw/studio-core";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { renderOfflineSlice } from "@/lib/offlineScan";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { uploadSummary } from "@/lib/audit/midiEffectBootstrap";
import { registerSource } from "@/lib/audit/exportRegressionProject";
import { auditStateAfterRun, isMissingSink } from "@/lib/audit/exportRegressionArtifacts";
import { applyModScene, buildModulationRig, modSourceSamples, stemsConfig, type ModRig, type ProbeKey } from "@/lib/audit/modulationScene";
import { modGraphIO } from "@/lib/audit/modulationGraphIO";
import { renderTransportScript, type TransportRender } from "@/lib/audit/modulationTransport";
import { MODULATOR_EDGE } from "@/lib/audit/modulationGrid";
import {
  DEFAULT_RENDER_SECONDS, MOD_FAMILIES, resolveRows, type ModAnyRow, type ModFamily, type ModGraphRow, type ModRender, type ModRow,
} from "@/lib/audit/modulationRows";
import type { MrStatus, MrVerdict } from "@/lib/audit/mixerRoutingJudges";
import "@radix-ui/themes/styles.css";
import { Badge, Button, Callout, Card, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import { InfoCircledIcon, PlayIcon } from "@radix-ui/react-icons";

const params = new URLSearchParams(window.location.search);
let PARAM_ERROR: string | null = null;
let RATE: RenderRate = 48000;
let ROWS: readonly ModAnyRow[] = [];
try {
  RATE = resolveRate(params.get("rate"));
  ROWS = resolveRows(params.get("row"), params.get("family"));
} catch (error) {
  PARAM_ERROR = error instanceof Error ? error.message : String(error);
}

const BPM = 120;
const MOD_SCHEMA_VERSION = 1;
const LOG_TAG = "[modulation-audit]";

interface ModRowRecord {
  id: string;
  family: ModFamily;
  authority: "manual" | "source";
  label: string;
  expected: MrStatus;
  status: MrStatus | "error";
  ok: boolean;
  figure: string;
  values: Readonly<Record<string, number | null>>;
  renderMs: number;
  error?: string;
}

interface ModSummary {
  schemaVersion: number;
  runToken: number;
  sdkVersion: string;
  rate: number;
  /** The edge the judges assumed (`modulationGrid.ts`), so a run reads against the model it was judged by */
  modulatorEdge: "start" | "end";
  /** The run's selection as the URL gave it ("all" when absent), so a row or family run's file reads as one */
  selection: { row: string; family: string };
  elapsedMs: number;
  userAgent: string;
  counts: { ok: number; notOk: number; errored: number };
  rows: ModRowRecord[];
}

interface Boot {
  project: Project;
  rig: ModRig;
}

async function renderOne(boot: Boot, render: ModRender): Promise<TransportRender> {
  const config = stemsConfig(boot.rig, render.probes);
  const mutate = (copy: Project): void => { applyModScene(copy, boot.rig, render.scene); };
  let result: TransportRender;
  if (render.script !== undefined) {
    result = await renderTransportScript(boot.project, RATE, config, mutate, render.script);
  } else {
    const { channels } = await renderOfflineSlice(boot.project, 0, render.seconds ?? DEFAULT_RENDER_SECONDS, RATE, {
      exportConfig: Option.wrap(config),
      allChannels: true,
      keepLoopEnabled: render.keepLoop === true,
      startPositionPpqn: render.startPulse,
      mutateCopy: mutate,
    });
    result = { channels, marks: [] };
  }
  // a script with no step returns no channels: the judge decides what that means
  if (result.channels.length !== 0 && result.channels.length !== render.probes.length * 2) {
    throw new Error(`render "${render.label}" returned ${result.channels.length} channels for ${render.probes.length} stems`);
  }
  return result;
}

async function runRenderRow(boot: Boot, row: ModRow): Promise<MrVerdict> {
  const renders: TransportRender[] = [];
  for (const render of row.renders) renders.push(await renderOne(boot, render));
  return row.judge(renders, { rate: RATE });
}

/** A graph row's renders: a slice of the project as it stands, from pulse 0, the probes' stems */
async function renderAsItStands(project: Project, rig: ModRig, probes: readonly ProbeKey[], seconds: number): Promise<TransportRender> {
  const { channels } = await renderOfflineSlice(project, 0, seconds, RATE, {
    exportConfig: Option.wrap(stemsConfig(rig, probes)),
    allChannels: true,
  });
  if (channels.length !== probes.length * 2) throw new Error(`a graph row's render returned ${channels.length} channels for ${probes.length} stems`);
  return { channels, marks: [] };
}

/** A graph row checks throwaway copies (never the live project), each terminated once the row is done with it */
function runGraphRow(boot: Boot, row: ModGraphRow): Promise<MrVerdict> {
  return row.check(modGraphIO(() => ({ copy: boot.project.copy(), rig: boot.rig }), renderAsItStands, RATE));
}

const App: React.FC = () => {
  const [status, setStatus] = useState(PARAM_ERROR === null ? "Loading..." : `Error: ${PARAM_ERROR}`);
  const [auditState, setAuditState] = useState(PARAM_ERROR === null ? "idle" : `error:${PARAM_ERROR}`);
  const [counts, setCounts] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [boot, setBoot] = useState<Boot | null>(null);
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<ModRowRecord[]>([]);
  const buffersRef = useRef<Map<string, AudioBuffer>>(new Map());

  useEffect(() => {
    if (PARAM_ERROR !== null) return;
    let mounted = true;
    (async (): Promise<Boot> => {
      const { project, audioContext } = await initializeOpenDAW({
        localAudioBuffers: buffersRef.current, bpm: BPM, audioContextSampleRate: RATE, onStatusUpdate: setStatus,
      });
      const source: UUID.Bytes = await registerSource(audioContext, buffersRef.current, RATE, modSourceSamples(RATE));
      setStatus("Compiling the probes...");
      const rig = await buildModulationRig(project, source);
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

  const runAudit = useCallback(async (b: Boot): Promise<void> => {
    const runToken = Date.now();
    const runStarted = performance.now();
    const out: ModRowRecord[] = [];
    let stoppedBy: ModRowRecord | null = null;
    for (const row of ROWS) {
      const base = { id: row.id, family: row.family, authority: row.authority, label: row.label, expected: row.expected };
      if (stoppedBy !== null) {
        const message = `not run: the gate row ${stoppedBy.id} read ${stoppedBy.status}, not ${stoppedBy.expected}`;
        out.push({ ...base, status: "error", ok: false, figure: message, values: {}, renderMs: 0, error: message });
        continue;
      }
      setAuditState(`running:${row.id}`);
      setStatus(`Rendering: ${row.label}`);
      const started = performance.now();
      let record: ModRowRecord;
      try {
        const verdict = row.kind === "render" ? await runRenderRow(b, row) : await runGraphRow(b, row);
        record = {
          ...base, status: verdict.status, ok: verdict.status === row.expected, figure: verdict.figure,
          values: verdict.values, renderMs: Math.round(performance.now() - started),
        };
      } catch (error) {
        // a scene, render, motion floor or judge that threw: an errored row, never a pass; the later rows stand on their own
        const message = error instanceof Error ? `${error.name === "Error" ? "" : `${error.name}: `}${error.message}` : String(error);
        console.error(`${LOG_TAG} ${row.id}: ${message}`);
        record = {
          ...base, status: "error", ok: false, figure: message, values: {},
          renderMs: Math.round(performance.now() - started), error: message,
        };
      }
      out.push(record);
      if (row.gate === true && !record.ok) {
        console.error(`${LOG_TAG} gate row ${row.id} read ${record.status}: the run stops here`);
        stoppedBy = record;
      }
      setRows([...out]);
    }
    setRows([...out]);
    const elapsed = Math.round(performance.now() - runStarted);
    const tally = {
      ok: out.filter((r) => r.ok).length,
      notOk: out.filter((r) => !r.ok && r.status !== "error").length,
      errored: out.filter((r) => r.status === "error").length,
    };
    const summary: ModSummary = {
      schemaVersion: MOD_SCHEMA_VERSION, runToken, sdkVersion: OPENDAW_SDK_VERSION, rate: RATE, modulatorEdge: MODULATOR_EDGE,
      selection: { row: params.get("row") ?? "all", family: params.get("family") ?? "all" }, elapsedMs: elapsed,
      userAgent: navigator.userAgent, counts: tally, rows: out,
    };
    // the tally first, so a failed upload still leaves the counts readable on #audit-state
    setElapsedMs(elapsed);
    setCounts(`${tally.ok},${tally.notOk},${tally.errored}`);
    const fileName = `modulation-summary-${runToken}.json`;
    try {
      await uploadSummary(fileName, summary);
      setStatus(`Done — ${fileName}`);
      setAuditState(auditStateAfterRun(true));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isMissingSink(message)) {
        // the sink exists on the dev server only: the public host answers 404 or 405 and the run still stands
        console.warn(`${LOG_TAG} summary not uploaded: no /__verify sink on this host (${message})`);
        setStatus(`Done, no summary uploaded: this host has no /__verify sink (${message})`);
        setAuditState(auditStateAfterRun(false));
      } else {
        // the rows finished and stand on the page; only the file is missing, so not error:, which would hide the run
        console.error(`${LOG_TAG} summary upload failed after the rows finished: ${message}`);
        setStatus(`Done, but the summary upload failed: ${message}`);
        setAuditState("done:upload-failed");
      }
    }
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
        console.error(`${LOG_TAG} run failed: ${message}`);
        setStatus(`Error: ${message}`);
        setAuditState(`error:${message}`);
      })
      .finally(() => setRunning(false));
  }, [boot, running, runAudit]);

  const color = (record: ModRowRecord): "green" | "amber" | "red" => (record.status === "error" ? "red" : record.ok ? "green" : "amber");
  const families = MOD_FAMILIES.filter((family) => ROWS.some((row) => row.family === family));

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="4" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3">
            <MoisesLogo />
            <Heading size="7">Modulation Audit</Heading>
          </Flex>
          <Text size="2" color="gray">
            Six Tapes play a constant source into probe devices whose output is the value their parameter receives. Each row
            is one claim of the modulation manual or the engine source: its modulators and assignments are built on copies of
            the project and rendered offline, the master Maximizer removed, and the probes are read at the engine's 10-pulse
            update ticks. A row is OK when it reads what it expects: <Badge color="gray">as-claimed</Badge> for a manual
            row, <Badge color="gray">as-source</Badge> for a source row, <Badge color="gray">differs</Badge> for the positive
            controls. Offline render at {RATE} Hz, SDK{" "}
            {OPENDAW_SDK_VERSION}, modulator edge model: {MODULATOR_EDGE}.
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
                    <Table.ColumnHeaderCell>authority</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>expected</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>status</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>figure</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>time</Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {families.map((family) => (
                    <React.Fragment key={family}>
                      <Table.Row data-family={family}>
                        <Table.Cell colSpan={6}><Text size="2" weight="bold">{family}</Text></Table.Cell>
                      </Table.Row>
                      {ROWS.filter((row) => row.family === family).map((row) => {
                        const record = rows.find((r) => r.id === row.id);
                        return (
                          <Table.Row key={row.id} data-row={row.id} data-status={record?.status}
                            data-ok={record === undefined ? undefined : String(record.ok)}>
                            <Table.Cell>
                              <Flex direction="column" gap="1">
                                <Text size="1" weight="bold">{row.id}{row.gate === true ? " (gate)" : ""}</Text>
                                <Text size="1" color="gray">{row.claim}</Text>
                              </Flex>
                            </Table.Cell>
                            <Table.Cell><Text size="1">{row.authority}</Text></Table.Cell>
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
