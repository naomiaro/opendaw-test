// Live Edit Parity Audit — unlisted page.
//
//   live-edit-parity-audit-debug-demo.html[?rate=48000|44100][&row=all|<id>][&family=all|<family>]
//
// Each row edits a project while the engine plays it (the engine worklet on an OfflineAudioContext, suspended on the
// edit's frame) and compares what is heard afterwards with two offline renders: a copy of the edited project (save and
// load) and a fresh project that held the edit from the start. Sample for sample, once the edit has settled and again
// after a jump. Rows: src/lib/audit/liveEditParityRows.ts; judges: src/lib/audit/liveEditParity.ts; note:
// debug/2026-12-22-live-edit-parity/note.md. The controls always run and must fail in their own way, or the run is void.
// DOM contract: #audit-state carries data-audit-state walking idle → running:<row> → done | error:<message>, data-counts
// "ok,not-ok,errored,known" and data-elapsed-ms once done. The summary goes to the dev server's /__verify sink as
// live-edit-parity-summary-<runToken>.json.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { UUID } from "@opendaw/lib-std";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import type { Project } from "@opendaw/studio-core";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { uploadSummary } from "@/lib/audit/midiEffectBootstrap";
import { registerSource } from "@/lib/audit/exportRegressionProject";
import { isMissingSink } from "@/lib/audit/exportRegressionArtifacts";
import { isKnownFinding, type Fault, type RowJudgement } from "@/lib/audit/liveEditParity";
import { workletBudget } from "@/lib/audit/liveEditParityRun";
import { resolveRows, type BaseId, type ParityRow } from "@/lib/audit/liveEditParityRows";
import { BASE_BPM, burstSample } from "@/lib/audit/liveEditParityRows/base";
import { checkBase, createBase, isOk, runRow, type Base } from "@/lib/audit/liveEditParityRowRun";
import "@radix-ui/themes/styles.css";
import { Badge, Button, Callout, Card, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import { InfoCircledIcon, PlayIcon } from "@radix-ui/react-icons";

const params = new URLSearchParams(window.location.search);
let PARAM_ERROR: string | null = null;
let RATE: RenderRate = 48000;
let ROWS: readonly ParityRow[] = [];
try {
  RATE = resolveRate(params.get("rate"));
  ROWS = resolveRows(params.get("row"), params.get("family"));
} catch (error) {
  PARAM_ERROR = error instanceof Error ? error.message : String(error);
}

const NOTE_URL = "https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-22-live-edit-parity/note.md";
const BASES: readonly BaseId[] = ["notes", "audio"];
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

interface RowRecord {
  id: string;
  family: string;
  label: string;
  expected: string;
  status: RowJudgement["verdict"];
  ok: boolean;
  fault: Fault | null;
  detail: string;
  untilJump?: RowJudgement["untilJump"];
  known: boolean;
  knownFinding?: string;
  renderMs: number;
}

interface Boot { project: Project; samples: [UUID.Bytes, UUID.Bytes] }

const App: React.FC = () => {
  const [status, setStatus] = useState(PARAM_ERROR === null ? "Loading..." : `Error: ${PARAM_ERROR}`);
  const [auditState, setAuditState] = useState(PARAM_ERROR === null ? "idle" : `error:${PARAM_ERROR}`);
  const [counts, setCounts] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [boot, setBoot] = useState<Boot | null>(null);
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<RowRecord[]>([]);
  const buffersRef = useRef<Map<string, AudioBuffer>>(new Map());

  const fail = useCallback((error: unknown): void => {
    console.error(`[live-edit-parity] ${messageOf(error)}`);
    setStatus(`Error: ${messageOf(error)}`);
    setAuditState(`error:${messageOf(error)}`);
  }, []);

  useEffect(() => {
    if (PARAM_ERROR !== null) return;
    let mounted = true;
    (async (): Promise<Boot> => {
      const { project, audioContext } = await initializeOpenDAW({
        localAudioBuffers: buffersRef.current, bpm: BASE_BPM, audioContextSampleRate: RATE, onStatusUpdate: setStatus,
      });
      const register = (hz: number) => registerSource(audioContext, buffersRef.current, RATE, burstSample(RATE, hz));
      return { project, samples: [await register(220), await register(330)] };
    })().then((booted) => {
      if (!mounted) return;
      setBoot(booted);
      setStatus("Ready");
    }).catch((error: unknown) => { if (mounted) fail(error); });
    return () => { mounted = false; };
  }, [fail]);

  const runAudit = useCallback(async ({ project, samples }: Boot): Promise<void> => {
    const runToken = Date.now();
    const runStarted = performance.now();
    if (!workletBudget.allows(0, BASES.length + ROWS.length)) throw new Error("too few worklet renders are left on this page load: reload the page to run again");
    const bases = new Map<BaseId, Base>();
    const gates: Record<string, string> = {};
    const out: RowRecord[] = [];
    try {
      for (const id of BASES) {
        setStatus(`Checking the ${id} base`);
        const base = createBase(project, id, samples);
        bases.set(id, base);
        gates[id] = await checkBase(base, RATE).catch((error: unknown) => { throw new Error(`gate, ${id} base: ${messageOf(error)}`); });
      }
      for (const [index, row] of ROWS.entries()) {
        setAuditState(`running:${row.id}`);
        setStatus(`Rendering: ${row.label}`);
        const started = performance.now();
        let judged: RowJudgement;
        try {
          judged = await runRow(row, bases.get(row.base)!, RATE, ROWS.length - index - 1);
        } catch (error) {
          console.error(`[live-edit-parity] ${row.id}: ${messageOf(error)}`);
          judged = { verdict: "error", fault: null, detail: messageOf(error) };
        }
        out.push({
          id: row.id, family: row.family, label: row.label, expected: row.control?.expect.verdict ?? "same",
          status: judged.verdict, ok: isOk(row, judged), fault: judged.fault, detail: judged.detail,
          ...(judged.untilJump === undefined ? {} : { untilJump: judged.untilJump }),
          known: isKnownFinding(row.knownFinding, judged),
          ...(row.knownFinding === undefined ? {} : { knownFinding: row.knownFinding.note }),
          renderMs: Math.round(performance.now() - started),
        });
        setRows([...out]);
      }
    } finally {
      bases.forEach((base) => base.project.terminate());
    }
    const elapsed = Math.round(performance.now() - runStarted);
    const failing = out.filter((record) => !record.ok);
    const tally = {
      ok: out.length - failing.length,
      notOk: failing.filter(({ status, known }) => status !== "error" && !known).length,
      errored: failing.filter(({ status }) => status === "error").length,
      known: failing.filter(({ known }) => known).length,
    };
    setElapsedMs(elapsed);
    setCounts(`${tally.ok},${tally.notOk},${tally.errored},${tally.known}`);
    const fileName = `live-edit-parity-summary-${runToken}.json`;
    let uploaded = fileName;
    try {
      await uploadSummary(fileName, {
        schemaVersion: 1, runToken, sdkVersion: OPENDAW_SDK_VERSION, rate: RATE, elapsedMs: elapsed, userAgent: navigator.userAgent,
        visibility: document.visibilityState, filters: { row: params.get("row"), family: params.get("family") }, gates, counts: tally, rows: out,
      });
    } catch (error) {
      // the sink exists on the dev server only
      if (!isMissingSink(messageOf(error))) throw error;
      uploaded = "no /__verify sink on this host";
    }
    const broken = failing.filter(({ family }) => family === "control").map(({ id }) => id);
    if (broken.length > 0) throw new Error(`the run is void: ${broken.join(", ")} did not fail as it must`);
    // a recorded finding that reads same is its fix landing, or a row that stopped exposing it: either way someone must look
    const gone = out.filter(({ knownFinding, status }) => knownFinding !== undefined && status === "same").map(({ id }) => id);
    setStatus(`Done (${uploaded})${gone.length === 0 ? "" : `. Known findings no longer reproducing: ${gone.join(", ")}`}`);
    setAuditState("done");
  }, []);

  const handleRun = useCallback(() => {
    if (boot === null || running) return;
    setRunning(true);
    setRows([]);
    setCounts(null);
    setElapsedMs(null);
    runAudit(boot).catch(fail).finally(() => setRunning(false));
  }, [boot, running, runAudit, fail]);

  const families = [...new Set(ROWS.map(({ family }) => family))];

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="4" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3">
            <MoisesLogo />
            <Heading size="7">Live Edit Parity Audit</Heading>
          </Flex>
          <DebugLinkBar links={[{ label: "Register: debug/2026-12-22-live-edit-parity/note.md", href: NOTE_URL, kind: "note" }]} />
          <Text size="2" color="gray">
            Each row edits a project while it plays and compares the sound with a render of its copy and with a project that held
            the edit from the start: <Badge color="gray">same</Badge> means sample for sample, once the edit has settled and again
            after a jump. The controls break the comparison on purpose and must not read same. Offline and silent at {RATE} Hz,
            SDK {OPENDAW_SDK_VERSION}.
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
              {counts !== null && ` ok / not ok / errored / known: ${counts.split(",").join(" / ")}`}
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
                    {["row", "expected", "status", "detail", "time"].map((name) => <Table.ColumnHeaderCell key={name}>{name}</Table.ColumnHeaderCell>)}
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {families.map((family) => (
                    <React.Fragment key={family}>
                      <Table.Row><Table.Cell colSpan={5}><Text size="2" weight="bold">{family}</Text></Table.Cell></Table.Row>
                      {ROWS.filter((row) => row.family === family).map((row) => {
                        const record = rows.find(({ id }) => id === row.id);
                        return (
                          <Table.Row key={row.id} data-row={row.id} data-status={record?.status}
                            data-ok={record === undefined ? undefined : String(record.ok)}>
                            <Table.Cell>
                              <Flex direction="column" gap="1">
                                <Text size="1" weight="bold">{row.id}</Text>
                                <Text size="1" color="gray">{row.label}</Text>
                              </Flex>
                            </Table.Cell>
                            <Table.Cell><Text size="1">{row.control?.expect.verdict ?? "same"}</Text></Table.Cell>
                            <Table.Cell>
                              {record === undefined ? <Badge color="gray">pending</Badge> : (
                                <Badge color={record.ok ? "green" : record.status === "error" ? "red" : "amber"}>
                                  {record.status}{record.fault === null ? "" : ` (${record.fault})`}{record.known ? ", known" : ""}
                                </Badge>
                              )}
                            </Table.Cell>
                            <Table.Cell><Text size="1">{record?.detail ?? "—"}</Text></Table.Cell>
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
