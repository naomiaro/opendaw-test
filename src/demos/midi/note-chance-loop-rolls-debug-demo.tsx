// Note Chance Loop Rolls — unlisted page.
//
//   note-chance-loop-rolls-debug-demo.html[?rate=48000|44100]
//
// One Nano holds a 40 ms 1 kHz click. One region holds sixteen sixteenth notes over four bars (one pass, 100 bpm,
// 9.6 s), every one written with chance 50. Rows, in order, each settled before the next starts:
//   control         — the same notes at chance 100, under a loop area of the pass, two passes rendered offline: every
//                     slot of both passes must sound (the reader's positive control). The notes go back to 50 after.
//   loop-area       — a loop area on the pass, two passes rendered offline: do the passes roll alike? identical/differs
//   long-region     — no loop area, the region two passes long looping its one-pass collection: differs expected
//   window          — the region twelve passes long; passes 5–12 rendered alone and 1–12 whole: matches/differs
//   subscribe-notes — the long region played LIVE for 4 s from the Run click, `project.engine.subscribeNotes` counted;
//                     the output (an analyser on the engine node) and the playhead are the control: silent/fires
// DOM contract: #audit-state carries data-audit-state walking idle → running:<row> → done | error:<message>, and one
// data-<row> attribute per row as the row settles (inconclusive:<why> where the read cannot carry a verdict). The
// summary goes to the dev server's /__verify sink as note-chance-loop-rolls-<runToken>.json.
// Note: debug/2026-12-15-note-chance-loop-area-rolls/note.md.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import { NoteEventFeatures } from "@opendaw/studio-adapters";
import type { NoteEventBox } from "@opendaw/studio-boxes";
import { PPQN, type ppqn } from "@opendaw/lib-dsp";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { renderOfflineSlice } from "@/lib/offlineScan";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { buildNanoProject, uploadSummary, type NanoProject } from "@/lib/audit/midiEffectBootstrap";
import {
  CHANCE, NOTE_DURATION_PPQN, NOTE_PITCH, PASS_PPQN, ROLLS_BPM, SLOT_PPQN, SLOTS, clickSample, passPattern, passSeconds,
  readPasses, readProblem, samePasses, soundedCount, type PassesRead,
} from "@/lib/audit/noteChanceLoopRolls";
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

const NOTE_URL = "https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-15-note-chance-loop-area-rolls/note.md";
const LIVE_SECONDS = 4;
const LIVE_POLL_MS = 50;
/** The live output must peak over this for the count to mean anything (a velocity-1 click renders near 0.7). */
const LIVE_SOUNDED_PEAK = 0.1;
/** The playhead must have moved this far in the live window (3 of the 4 seconds). */
const LIVE_MIN_PPQN = PPQN.secondsToPulses(3, ROLLS_BPM);

type RowId = "control" | "loop-area" | "long-region" | "window" | "subscribe-notes";
const ROWS: readonly { id: RowId; label: string }[] = [
  { id: "control", label: "Chance 100 under the loop area, two passes: every slot sounds (the reader's control)" },
  { id: "loop-area", label: "Chance 50, loop area on the pass, two passes: identical or differs?" },
  { id: "long-region", label: "Chance 50, region two passes long looping its one-pass collection, no loop area" },
  { id: "window", label: "Chance 50, region twelve passes long: passes 5–12 rendered alone vs inside 1–12" },
  { id: "subscribe-notes", label: `engine.subscribeNotes while the long region plays live for ${LIVE_SECONDS} s` },
];

interface RowRecord {
  id: RowId;
  verdict: string;
  figure: string;
  passes?: string[];
  values?: Record<string, number | string | boolean | null>;
  ms: number;
}

const App: React.FC = () => {
  const [status, setStatus] = useState(PARAM_ERROR === null ? "Loading..." : `Error: ${PARAM_ERROR}`);
  const [auditState, setAuditState] = useState(PARAM_ERROR === null ? "idle" : `error:${PARAM_ERROR}`);
  const [built, setBuilt] = useState<NanoProject | null>(null);
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<RowRecord[]>([]);
  const localAudioBuffersRef = useRef<Map<string, AudioBuffer>>(new Map());
  const notesRef = useRef<NoteEventBox[]>([]);
  const analyserRef = useRef<AnalyserNode | null>(null);

  useEffect(() => {
    if (PARAM_ERROR !== null) return;
    let mounted = true;
    buildNanoProject({
      localAudioBuffers: localAudioBuffersRef.current, bpm: ROLLS_BPM, rate: RATE, sample: clickSample(RATE), fileName: "click-1k.wav",
      rootKey: NOTE_PITCH, attackSeconds: 0.001, releaseSeconds: 0.001, regionPositionPpqn: 0, regionDurationPpqn: PASS_PPQN,
      removeMaximizer: true, onStatus: setStatus,
      engineTap: (node) => {
        const analyser = node.context.createAnalyser();
        analyser.fftSize = 2048;
        node.connect(analyser, 0);
        analyserRef.current = analyser;
      },
    })
      .then((result) => {
        const { project, regionBox } = result;
        // the sixteen notes, at chance 100 for the control row; the run writes 50 after it
        notesRef.current = project.editing
          .modify(() => Array.from({ length: SLOTS }, (_, s) => project.api.createNoteEvent({
            owner: regionBox, position: (s * SLOT_PPQN) as ppqn, duration: NOTE_DURATION_PPQN as ppqn, pitch: NOTE_PITCH, velocity: 1,
          })))
          .unwrap("createNoteEvent");
        if (!mounted) return;
        setBuilt(result);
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

  const runAudit = useCallback(async (b: NanoProject, settle: (row: RowRecord) => void): Promise<RowRecord[]> => {
    const { project, regionBox, audioContext } = b;
    const out: RowRecord[] = [];
    const pass = passSeconds();
    const done = (row: RowRecord) => { out.push(row); settle(row); };
    const shape = (passes: number, loopArea: boolean) => project.editing.modify(() => {
      regionBox.duration.setValue(passes * PASS_PPQN);
      regionBox.loopOffset.setValue(0);
      regionBox.loopDuration.setValue(PASS_PPQN);
      const { loopArea: area, durationInPulses } = project.timelineBox;
      area.from.setValue(0);
      area.to.setValue(PASS_PPQN);
      area.enabled.setValue(loopArea);
      durationInPulses.setValue(passes * PASS_PPQN);
    });
    const writeChance = (value: number) => project.editing.modify(() => {
      for (const note of notesRef.current) NoteEventFeatures.writeChance(note, value);
    });
    const patterns = (read: PassesRead) => read.passes.map(passPattern);
    const readValues = (read: PassesRead) => ({
      maxHitPeak: Number(read.maxHitPeak.toFixed(4)), maxTailPeak: Number(read.maxTailPeak.toFixed(5)),
      sounded: read.passes.map(soundedCount).join(","),
    });
    const twoPassRow = async (id: RowId, loopArea: boolean, expectRandom: boolean): Promise<{ read: PassesRead; ms: number }> => {
      setAuditState(`running:${id}`);
      setStatus(`Rendering: ${id}`);
      const started = performance.now();
      shape(loopArea ? 1 : 2, loopArea);
      const { channels } = await renderOfflineSlice(project, 0, 2 * pass, RATE, { keepLoopEnabled: loopArea });
      const read = readPasses(channels, RATE, 0, 0, 2);
      const problem = readProblem(read, expectRandom);
      if (problem !== null) console.warn(`[note-chance-loop-rolls] ${id}: ${problem}`);
      return { read, ms: Math.round(performance.now() - started) };
    };

    // control: chance 100, the loop area on, both passes full
    {
      const { read, ms } = await twoPassRow("control", true, false);
      const problem = readProblem(read, false);
      const full = read.passes.every((slots) => soundedCount(slots) === SLOTS);
      done({
        id: "control", verdict: problem !== null ? `inconclusive:${problem}` : full ? "ok" : "failed",
        figure: `sounded ${read.passes.map(soundedCount).join(" / ")} of ${SLOTS}`, passes: patterns(read), values: readValues(read), ms,
      });
      if (problem !== null || !full) throw new Error(`the control row did not read every slot (${read.passes.map(soundedCount).join(", ")} of ${SLOTS}); later rows would read nothing`);
    }
    writeChance(CHANCE);

    let loopPass1: boolean[] | null = null;
    for (const [id, loopArea] of [["loop-area", true], ["long-region", false]] as const) {
      const { read, ms } = await twoPassRow(id, loopArea, true);
      const problem = readProblem(read, true);
      const same = samePasses(read.passes[0], read.passes[1]);
      const values: Record<string, number | string | boolean | null> = { ...readValues(read) };
      if (id === "loop-area") loopPass1 = read.passes[0];
      if (id === "long-region" && loopPass1 !== null) values.pass1SameAsLoopAreaPass1 = samePasses(loopPass1, read.passes[0]);
      done({
        id, verdict: problem !== null ? `inconclusive:${problem}` : same ? "identical" : "differs",
        figure: `pass 1 ${passPattern(read.passes[0])} · pass 2 ${passPattern(read.passes[1])}`, passes: patterns(read), values, ms,
      });
    }

    // window: passes 5–12 rendered alone vs inside a render of 1–12
    {
      setAuditState("running:window");
      setStatus("Rendering: window (passes 1–12, then 5–12)");
      const started = performance.now();
      shape(12, false);
      const whole = await renderOfflineSlice(project, 0, 12 * pass, RATE);
      const wholeRead = readPasses(whole.channels, RATE, 0, 0, 12);
      const part = await renderOfflineSlice(project, 4 * pass, 12 * pass, RATE, { startPositionPpqn: 4 * PASS_PPQN });
      const partRead = readPasses(part.channels, RATE, 4 * PASS_PPQN, 4, 8);
      const problem = readProblem(wholeRead, true) ?? readProblem(partRead, true);
      const mismatched: string[] = [];
      for (let p = 0; p < 8; p++) {
        wholeRead.passes[4 + p].forEach((on, s) => { if (on !== partRead.passes[p][s]) mismatched.push(`p${5 + p}s${s + 1}`); });
      }
      const distinct = new Set(wholeRead.passes.map(passPattern)).size;
      done({
        id: "window", verdict: problem !== null ? `inconclusive:${problem}` : mismatched.length === 0 ? "matches" : "differs",
        figure: `${mismatched.length} of ${8 * SLOTS} slots differ; ${distinct} distinct patterns in 12 passes`,
        passes: patterns(wholeRead),
        values: { ...readValues(wholeRead), partSounded: partRead.passes.map(soundedCount).join(","), mismatched: mismatched.join(" ") || null, distinct },
        ms: Math.round(performance.now() - started),
      });
    }

    // subscribe-notes: live, from the Run click
    {
      setAuditState("running:subscribe-notes");
      setStatus(`Playing live for ${LIVE_SECONDS} s`);
      const started = performance.now();
      shape(2, false);
      const analyser = analyserRef.current;
      if (analyser === null) throw new Error("no engine tap");
      const engine = project.engine;
      let callbacks = 0;
      const kinds = new Map<string, number>();
      const subscription = engine.subscribeNotes((signal) => {
        callbacks++;
        kinds.set(signal.type, (kinds.get(signal.type) ?? 0) + 1);
      });
      let peak = 0;
      let maxPosition = 0;
      let footing: string | null = null;
      const buffer = new Float32Array(analyser.fftSize);
      try {
        engine.stop(true);
        engine.setPosition(0 as ppqn);
        engine.play();
        const until = performance.now() + LIVE_SECONDS * 1000;
        while (performance.now() < until) {
          await new Promise((resolve) => setTimeout(resolve, LIVE_POLL_MS));
          if (audioContext.state !== "running") footing = `AudioContext ${audioContext.state}`;
          if (document.visibilityState !== "visible") footing = "document hidden";
          analyser.getFloatTimeDomainData(buffer);
          for (let i = 0; i < buffer.length; i++) peak = Math.max(peak, Math.abs(buffer[i]));
          maxPosition = Math.max(maxPosition, engine.position.getValue());
        }
      } finally {
        subscription.terminate();
        engine.stop(true);
      }
      const played = peak >= LIVE_SOUNDED_PEAK && maxPosition >= LIVE_MIN_PPQN;
      const verdict = footing !== null ? `inconclusive:${footing}`
        : callbacks > 0 ? "fires"
        : played ? "silent"
        : `inconclusive:output peak ${peak.toFixed(3)}, playhead ${Math.round(maxPosition)} PPQN`;
      done({
        id: "subscribe-notes", verdict,
        figure: `${callbacks} callback(s); output peak ${peak.toFixed(3)}; playhead reached ${Math.round(maxPosition)} PPQN`,
        values: { callbacks, kinds: [...kinds].map(([k, n]) => `${k}:${n}`).join(",") || null, outputPeak: Number(peak.toFixed(4)), maxPositionPpqn: Math.round(maxPosition) },
        ms: Math.round(performance.now() - started),
      });
    }
    return out;
  }, []);

  const handleRun = useCallback(() => {
    if (built === null || running) return;
    setRunning(true);
    setRows([]);
    const runToken = Date.now();
    const settled: RowRecord[] = [];
    runAudit(built, (row) => { settled.push(row); setRows([...settled]); })
      .then(async (out) => {
        const summary = {
          schemaVersion: 1, runToken, sdkVersion: OPENDAW_SDK_VERSION, rate: RATE, bpm: ROLLS_BPM,
          seed: built.project.timelineBox.seed.getValue(), userAgent: navigator.userAgent, rows: out,
        };
        try {
          await uploadSummary(`note-chance-loop-rolls-${runToken}.json`, summary);
          setStatus(`Done — note-chance-loop-rolls-${runToken}.json`);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!/HTTP 40[45]\b/.test(message)) throw error;
          setStatus(`Done (no /__verify sink on this host: ${message})`);
        }
        setAuditState("done");
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error("[note-chance-loop-rolls] run failed: " + message);
        setStatus(`Error: ${message}`);
        setAuditState(`error:${message}`);
      })
      .finally(() => setRunning(false));
  }, [built, running, runAudit]);

  const dataAttributes: Record<string, string> = {};
  for (const row of rows) dataAttributes[`data-${row.id}`] = row.verdict;
  const color = (verdict: string): "green" | "amber" | "red" | "gray" =>
    verdict.startsWith("inconclusive") ? "amber" : verdict === "failed" ? "red" : "green";

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="3" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3">
            <MoisesLogo />
            <Heading size="7">Note Chance Loop Rolls</Heading>
          </Flex>
          <DebugLinkBar links={[{ label: "Note: debug/2026-12-15-note-chance-loop-area-rolls/note.md", href: NOTE_URL, kind: "note" }, { label: "openDAW#615 (loop area rolls alike)", href: "https://github.com/andremichelle/openDAW/issues/615", kind: "note" }, { label: "openDAW#616 (subscribeNotes never fires)", href: "https://github.com/andremichelle/openDAW/issues/616", kind: "note" }]} />
          <Text size="2" color="gray">
            One Nano plays a 40 ms click. One region holds sixteen sixteenth notes over four bars ({ROLLS_BPM} bpm, one pass is{" "}
            {passSeconds().toFixed(1)} s), each written with chance {CHANCE}. The engine rolls each note from the seed, the note's
            timeline position and the note box's UUID. Does a transport loop area replay the same rolls on every pass? Offline renders
            at {RATE} Hz, then {LIVE_SECONDS} s played live (audible clicks) to count <Code>engine.subscribeNotes</Code> callbacks. SDK{" "}
            {OPENDAW_SDK_VERSION}.
          </Text>
          <Callout.Root color="gray">
            <Callout.Icon><InfoCircledIcon /></Callout.Icon>
            <Callout.Text>
              Status: {status}{" "}
              <Badge id="audit-state" data-audit-state={auditState} {...dataAttributes}
                color={auditState.startsWith("error") ? "red" : auditState === "done" ? "green" : "amber"}>
                {auditState}
              </Badge>
            </Callout.Text>
          </Callout.Root>
          <Card>
            <Flex direction="column" gap="3">
              <Button onClick={handleRun} disabled={built === null || running} data-testid="run" style={{ alignSelf: "flex-start" }}>
                <PlayIcon /> {running ? "Running…" : "Run"}
              </Button>
              <Table.Root size="1" variant="surface">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>row</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>verdict</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>figure</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>time</Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {ROWS.map((row) => {
                    const record = rows.find((r) => r.id === row.id);
                    return (
                      <Table.Row key={row.id}>
                        <Table.Cell>
                          <Flex direction="column">
                            <Text size="1" weight="bold">{row.id}</Text>
                            <Text size="1" color="gray">{row.label}</Text>
                          </Flex>
                        </Table.Cell>
                        <Table.Cell>{record === undefined ? <Badge color="gray">pending</Badge> : <Badge color={color(record.verdict)}>{record.verdict}</Badge>}</Table.Cell>
                        <Table.Cell><Text size="1" style={{ fontFamily: "monospace" }}>{record?.figure ?? "—"}</Text></Table.Cell>
                        <Table.Cell>{record === undefined ? "—" : `${record.ms} ms`}</Table.Cell>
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
