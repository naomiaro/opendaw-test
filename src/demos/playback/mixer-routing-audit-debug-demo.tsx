// Mixer and Routing Audit — unlisted page.
//
//   mixer-routing-audit-debug-demo.html[?rate=48000|44100][&row=all|<id>][&family=all|<family>]
//
// The live project holds three Tapes (A, B, C), created once at boot with each latency script compiled once on a holder
// Tape that is deleted again (src/lib/audit/mixerRoutingScene.ts `buildLiveRig`). Each row is one mixer or routing
// claim (src/lib/audit/mixerRoutingRows.ts): its renders are offline renders of copies of the project, each copy given
// the render's scene (regions, buses, routes, strips, sends, devices; the master Maximizer removed) by `buildScene` in
// `mutateCopy`, so nothing a row builds reaches the live project. A row reads OK when its verdict is the status it
// expects; any throw (a scene that did not apply, a failed level floor) is an errored row.
// Register: debug/2026-12-16-mixer-routing/note.md. DOM contract: #audit-state carries data-audit-state walking
// idle → running:<row> → done | done:no-summary (a host without the /__verify sink) | done:upload-failed (the rows
// finished, the upload failed otherwise) | error:<message>, data-counts "ok,not-ok,errored" and data-elapsed-ms once the
// rows finished. The summary goes to the dev server's /__verify sink as mixer-routing-summary-<runToken>.json.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { asInstanceOf, Option, UUID } from "@opendaw/lib-std";
import { AudioData } from "@opendaw/lib-dsp";
import type { ExportConfiguration, ExportStemConfiguration } from "@opendaw/studio-adapters";
import { AudioUnitBox } from "@opendaw/studio-boxes";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import type { Project } from "@opendaw/studio-core";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { renderOfflineSlice } from "@/lib/offlineScan";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { uploadSummary } from "@/lib/audit/midiEffectBootstrap";
import { registerSource } from "@/lib/audit/exportRegressionProject";
import { auditStateAfterRun, isMissingSink } from "@/lib/audit/exportRegressionArtifacts";
import { buildLiveRig, buildScene, type LiveRig } from "@/lib/audit/mixerRoutingScene";
import {
  MR_FAMILIES, MR_SCRIPTS, MR_SIGNALS, resolveRows, type MrAnyRow, type MrFamily, type MrRangeRow, type MrRender, type MrRow,
} from "@/lib/audit/mixerRoutingRows";
import type { MrStatus, MrVerdict } from "@/lib/audit/mixerRoutingJudges";
import { CLICK_AMPLITUDE } from "@/lib/audit/mixerRoutingRows/pdc";
import type { Stereo } from "@/lib/audit/audioEffectSemanticsSignals";
import "@radix-ui/themes/styles.css";
import { Badge, Button, Callout, Card, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import { InfoCircledIcon, PlayIcon } from "@radix-ui/react-icons";

const params = new URLSearchParams(window.location.search);
let PARAM_ERROR: string | null = null;
let RATE: RenderRate = 48000;
let ROWS: readonly MrAnyRow[] = [];
try {
  RATE = resolveRate(params.get("rate"));
  ROWS = resolveRows(params.get("row"), params.get("family"));
} catch (error) {
  PARAM_ERROR = error instanceof Error ? error.message : String(error);
}

const BPM = 120;
const NOTE_URL = "https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-16-mixer-routing/note.md";
const MR_SCHEMA_VERSION = 1;
const LOG_TAG = "[mixer-routing]";

interface MrRowRecord {
  id: string;
  family: MrFamily;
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

interface MrSummary {
  schemaVersion: number;
  runToken: number;
  sdkVersion: string;
  rate: number;
  /** The run's selection as the URL gave it ("all" when absent), so a row or family run's file reads as one */
  selection: { row: string; family: string };
  elapsedMs: number;
  userAgent: string;
  counts: { ok: number; notOk: number; errored: number };
  rows: MrRowRecord[];
}

interface Boot {
  project: Project;
  rig: LiveRig;
  /** The content-addressed sample uuid of each signal the selected rows name, by signal key */
  sources: Map<string, UUID.Bytes>;
}

/** Every signal key the row's scenes name */
const signalKeys = (row: MrRow): Set<string> =>
  new Set(row.renders.flatMap((render) => Object.values(render.scene.regions).filter((key): key is string => key !== undefined)));

const signalOf = (key: string) => {
  const signal = MR_SIGNALS.get(key);
  if (signal === undefined) throw new Error(`no signal "${key}" in MR_SIGNALS`);
  return signal;
};

/** A click sound of two equal frames at the page rate: the metronome adds exactly one sample of its amplitude */
function impulseClick(): AudioData {
  const click = AudioData.create(RATE, 2, 1);
  click.frames[0].fill(CLICK_AMPLITUDE);
  return click;
}

/**
 * The render's export configuration. Stems: one entry per named unit, keyed by its uuid in the order named (the
 * renderer gives stem i as channels 2i / 2i+1), effects in, sends out, the strip applied. The metronome: in the
 * mixdown at 0 dB with impulse clicks. The two never mix: a stems render reads only the stem staging, so a metronome
 * asked for in the mixdown would not be in it.
 */
function exportConfigOf(boot: Boot, render: MrRender): Option<ExportConfiguration> {
  if (render.stems !== undefined && render.metronome === true) {
    throw new Error(`render "${render.label}" asks for stems and the metronome in the mixdown, which a stems render does not hold`);
  }
  if (render.stems !== undefined) {
    const stems: Record<string, ExportStemConfiguration> = {};
    for (const unit of render.stems) {
      stems[UUID.toString(boot.rig.units[unit])] = {
        includeAudioEffects: true, includeSends: false, useInstrumentOutput: false, fileName: `stem-${unit}`,
      };
    }
    return Option.wrap({ stems });
  }
  if (render.metronome === true) {
    return Option.wrap({
      metronome: {
        includeInMixdown: true,
        settings: { gain: 0, beatSubDivision: 1, monophonic: false },
        clickSounds: { downbeat: impulseClick(), beat: impulseClick() },
      },
    });
  }
  return Option.None;
}

async function renderScene(boot: Boot, row: MrRow, render: MrRender): Promise<Float32Array[]> {
  const stemCount = render.stems?.length ?? 0;
  const { channels } = await renderOfflineSlice(boot.project, 0, row.seconds, RATE, {
    exportConfig: exportConfigOf(boot, render),
    allChannels: stemCount > 0,
    mutateCopy: (copy) => buildScene(copy, boot.rig, render.scene, boot.sources, row.seconds),
  });
  if (stemCount > 0 && channels.length !== stemCount * 2) {
    throw new Error(`render "${render.label}" returned ${channels.length} channels for ${stemCount} stems`);
  }
  if (stemCount === 0 && channels.length < 2) {
    throw new Error(`render "${render.label}" returned ${channels.length} channel(s), not the mixdown's stereo pair`);
  }
  return channels;
}

/** A range row reads unit A's box on a throwaway copy (never the live project), the copy terminated afterwards */
function runRangeRow(boot: Boot, row: MrRangeRow): MrVerdict {
  const copy = boot.project.copy();
  try {
    const audioUnit = asInstanceOf(copy.boxGraph.findBox(boot.rig.units.A).unwrap("unit A is not on the copy"), AudioUnitBox);
    return row.check({ audioUnit });
  } finally {
    copy.terminate();
  }
}

async function runRenderRow(boot: Boot, row: MrRow): Promise<MrVerdict> {
  const renders: Float32Array[][] = [];
  for (const render of row.renders) renders.push(await renderScene(boot, row, render));
  const inputs = new Map<string, Stereo>();
  for (const key of signalKeys(row)) inputs.set(key, signalOf(key).make(RATE));
  return row.judge(renders, { rate: RATE, inputs });
}

const App: React.FC = () => {
  const [status, setStatus] = useState(PARAM_ERROR === null ? "Loading..." : `Error: ${PARAM_ERROR}`);
  const [auditState, setAuditState] = useState(PARAM_ERROR === null ? "idle" : `error:${PARAM_ERROR}`);
  const [counts, setCounts] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [boot, setBoot] = useState<Boot | null>(null);
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<MrRowRecord[]>([]);
  const buffersRef = useRef<Map<string, AudioBuffer>>(new Map());

  useEffect(() => {
    if (PARAM_ERROR !== null) return;
    let mounted = true;
    (async (): Promise<Boot> => {
      const { project, audioContext } = await initializeOpenDAW({
        localAudioBuffers: buffersRef.current, bpm: BPM, audioContextSampleRate: RATE, onStatusUpdate: setStatus,
      });
      const sources = new Map<string, UUID.Bytes>();
      for (const row of ROWS) {
        if (row.kind !== "render") continue;
        for (const key of signalKeys(row)) {
          if (sources.has(key)) continue;
          sources.set(key, await registerSource(audioContext, buffersRef.current, RATE, signalOf(key).make(RATE)));
        }
      }
      setStatus("Compiling the latency scripts...");
      const rig = await buildLiveRig(project, MR_SCRIPTS);
      return { project, rig, sources };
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
    const out: MrRowRecord[] = [];
    for (const row of ROWS) {
      setAuditState(`running:${row.id}`);
      setStatus(`Rendering: ${row.label}`);
      const started = performance.now();
      const base = { id: row.id, family: row.family, authority: row.authority, label: row.label, expected: row.expected };
      try {
        const verdict = row.kind === "render" ? await runRenderRow(b, row) : runRangeRow(b, row);
        out.push({
          ...base, status: verdict.status, ok: verdict.status === row.expected, figure: verdict.figure,
          values: verdict.values, renderMs: Math.round(performance.now() - started),
        });
      } catch (error) {
        // a scene, render, level floor or judge that threw: an errored row, never a pass; the later rows stand on their own
        const message = error instanceof Error ? `${error.name === "Error" ? "" : `${error.name}: `}${error.message}` : String(error);
        console.error(`${LOG_TAG} ${row.id}: ${message}`);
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
    const summary: MrSummary = {
      schemaVersion: MR_SCHEMA_VERSION, runToken, sdkVersion: OPENDAW_SDK_VERSION, rate: RATE,
      selection: { row: params.get("row") ?? "all", family: params.get("family") ?? "all" }, elapsedMs: elapsed,
      userAgent: navigator.userAgent, counts: tally, rows: out,
    };
    // the tally first, so a failed upload still leaves the counts readable on #audit-state
    setElapsedMs(elapsed);
    setCounts(`${tally.ok},${tally.notOk},${tally.errored}`);
    const fileName = `mixer-routing-summary-${runToken}.json`;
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

  const color = (record: MrRowRecord): "green" | "amber" | "red" => (record.status === "error" ? "red" : record.ok ? "green" : "amber");
  const families = MR_FAMILIES.filter((family) => ROWS.some((row) => row.family === family));

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="4" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3">
            <MoisesLogo />
            <Heading size="7">Mixer and Routing Audit</Heading>
          </Flex>
          <DebugLinkBar links={[
            { label: "Register: debug/2026-12-16-mixer-routing/note.md", href: NOTE_URL, kind: "note" },
            { label: "openDAW#624 (fader range)", href: "https://github.com/andremichelle/openDAW/issues/624", kind: "note" },
            { label: "openDAW#625 (solo questions)", href: "https://github.com/andremichelle/openDAW/issues/625", kind: "note" },
          ]} />
          <Text size="2" color="gray">
            Three Tapes play in-memory signals. Each row is one claim of the mixer manuals or the SDK source: its scenes
            (buses, routes, strip settings, sends, devices) are built on copies of the project and rendered offline, the master
            Maximizer removed. A row is OK when it reads what it expects: <Badge color="gray">as-claimed</Badge> for a manual
            row, <Badge color="gray">as-source</Badge> for a source row, <Badge color="gray">differs</Badge> for the positive
            controls. Offline render at {RATE} Hz, SDK {OPENDAW_SDK_VERSION}.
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
                                <Text size="1" weight="bold">{row.id}</Text>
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
