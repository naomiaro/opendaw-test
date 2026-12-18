// Instrument Claims — unlisted page.
//
//   instrument-claims-debug-demo.html[?row=all|cubed-env-mod|clap-room][&rate=48000|44100]
//
// Two instrument manual claims, each measured offline on its own scenes (src/lib/audit/instrumentClaims.ts; renders
// through the instrument contract audit's scene machinery, src/lib/audit/instrumentContractScene.ts: every other unit
// deleted on the copy, the scene's note and overrides written and read back, the master Maximizer removed).
//
// - cubed-env-mod (debug/2026-12-17-cubed-env-mod-residual/note.md): cubed.md:61, "At 0% a small sweep remains,
//   as on the original unit". FIXED here means the device does what the manual says. Harmonic 5 against harmonic 1 of a held key-36 note, every 20 ms.
// - clap-room (debug/2026-12-17-clap-room-ignores-key/note.md): opendrum-clap.md:17, "every key above or below moves
//   Tone by a semitone". Key 48 against Tone 500 Hz and key 72 against Tone 2000 Hz, the room off and on.
//
// DOM contract: #verdict[data-verdict] walks pending → running → the run's verdict (the first of HUNG, THREW,
// INCONCLUSIVE, BUG PRESENT, FIXED any row reads); each row's own verdict on data-cubed-env-mod / data-clap-room
// ("not-run" when left out, or after a HUNG row: a render past its deadline stops the run), settled before the next row
// starts. The summary goes to the dev server's /__verify sink as instrument-claims-<runToken>.json; #verdict[data-upload]
// walks pending → uploaded | no-sink (a host without the sink) | failed, after the verdict, which a failed upload keeps. Silent (offline renders only), no hardware, a real click on Run.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { asInstanceOf, UUID } from "@opendaw/lib-std";
import type { ppqn } from "@opendaw/lib-dsp";
import { SchemaBox } from "@opendaw/lib-box";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import { InstrumentFactories } from "@opendaw/studio-adapters";
import type { Project } from "@opendaw/studio-core";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { withDeadline } from "@/lib/deadline";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { uploadSummary } from "@/lib/audit/midiEffectBootstrap";
import { CONTRACT_REGION_PULSES, configurePlugin, rigKey, type ContractRig, type RigUnit } from "@/lib/audit/instrumentContractBuilders";
import { renderScene } from "@/lib/audit/instrumentContractScene";
import { renderSha256 } from "@/lib/audit/instrumentContractReaders";
import { noteFrame, type Scene, type StereoRender } from "@/lib/audit/instrumentContractTypes";
import {
  CLAIM_NOTE_PULSE, claimErrorVerdict, claimUploadState, CLAP_SCENE_IDS, CLAP_SCENES, clapPairReads, CUBED_F0_HZ, CUBED_HOP_SEC, CUBED_READ_FROM_SEC,
  CUBED_READ_TO_SEC, CUBED_SCENES, CUBED_WINDOW_PERIODS, harmonicTrack, judgeClapRoom, judgeCubedEnvMod, ratioSpan,
  readHitDb, readRoom, resolveClaimRows, runVerdict, stopsRun, type ClaimJudgement, type ClaimRowId, type ClaimVerdict, type ClapPairRead,
  type ClapSceneId, type CubedSceneId, type RatioSpan, type RoomRead,
} from "@/lib/audit/instrumentClaims";
import "@radix-ui/themes/styles.css";
import { Badge, Button, Callout, Card, Code, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import { InfoCircledIcon, PlayIcon } from "@radix-ui/react-icons";

const params = new URLSearchParams(window.location.search);
let PARAM_ERROR: string | null = null;
let RATE: RenderRate = 48000;
let ROWS: ClaimRowId[] = [];
try {
  RATE = resolveRate(params.get("rate"));
  ROWS = resolveClaimRows(params.get("row"));
} catch (error) {
  PARAM_ERROR = error instanceof Error ? error.message : String(error);
}

const LOG_TAG = "[instrument-claims]";
const SCHEMA_VERSION = 1;
const BPM = 120;
const RENDER_DEADLINE_MS = 30_000;
const NOTE_FRAME = noteFrame(CLAIM_NOTE_PULSE, BPM, RATE);
const NOTE_URL = (topic: string) => `https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-17-${topic}/note.md`;

type RowVerdict = ClaimVerdict | "HUNG" | "THREW";
type UploadState = "pending" | "uploaded" | "no-sink" | "failed";
type RunVerdict = "pending" | "running" | RowVerdict;

interface CubedResult {
  spans: Record<CubedSceneId, RatioSpan>;
  judgement: ClaimJudgement;
}
interface ClapResult {
  hashes: Record<ClapSceneId, string>;
  rooms: Partial<Record<ClapSceneId, RoomRead>>;
  pairs: ClapPairRead[];
  judgement: ClaimJudgement;
}
interface RowRecord {
  verdict: RowVerdict;
  error?: string;
  cubed?: CubedResult;
  clap?: ClapResult;
}

/** One unit of the instrument with an empty note region over the audit's region length */
function createUnit(project: Project, instrument: "cubed" | "drum-clap"): RigUnit {
  const { editing, api } = project;
  const name = rigKey(instrument, "main");
  const factory = instrument === "cubed" ? InstrumentFactories.Cubed : InstrumentFactories.OpenDrumClap;
  const created = editing.modify(() => api.createInstrument(factory, { name })).unwrap(`${name}: createInstrument`);
  if (instrument === "cubed") editing.modify(() => configurePlugin("cubed", asInstanceOf(created.instrumentBox, SchemaBox)));
  const region = editing.modify(() => api.createNoteRegion({
    trackBox: created.trackBox, position: 0 as ppqn, duration: CONTRACT_REGION_PULSES as ppqn,
    loopDuration: CONTRACT_REGION_PULSES as ppqn, name,
  })).unwrap(`${name}: createNoteRegion`);
  return {
    audioUnitUuid: UUID.toString(created.audioUnitBox.address.uuid),
    instrumentUuid: UUID.toString(created.instrumentBox.address.uuid),
    regionUuid: UUID.toString(region.address.uuid),
  };
}

async function boot(onStatus: (s: string) => void): Promise<{ project: Project; rig: ContractRig }> {
  const { project } = await initializeOpenDAW({
    localAudioBuffers: new Map(), bpm: BPM, audioContextSampleRate: RATE, onStatusUpdate: onStatus,
  });
  project.editing.modify(() => project.timelineBox.loopArea.enabled.setValue(false));
  const units = new Map<string, RigUnit>();
  units.set(rigKey("cubed", "main"), createUnit(project, "cubed"));
  units.set(rigKey("drum-clap", "main"), createUnit(project, "drum-clap"));
  return { project, rig: { units } };
}

/** The footing of a read: the page visible (its deadlines' timers not throttled) and the render the length asked */
async function render(project: Project, rig: ContractRig, scene: Scene): Promise<StereoRender> {
  if (document.visibilityState !== "visible") throw new Error("the document is hidden: the render deadline's timer may be throttled");
  const r = await withDeadline(renderScene(project, rig, scene, RATE), RENDER_DEADLINE_MS, `render of ${scene.instrument}`);
  const frames = Math.ceil(scene.seconds * RATE);
  if (r.rate !== RATE || r.left.length !== frames || r.right.length !== frames) {
    throw new Error(`the render is ${r.left.length} / ${r.right.length} frames at ${r.rate} Hz, asked ${frames} at ${RATE}`);
  }
  return r;
}

async function runCubed(project: Project, rig: ContractRig, stage: (s: string) => void): Promise<CubedResult> {
  const spans = {} as Record<CubedSceneId, RatioSpan>;
  for (const id of Object.keys(CUBED_SCENES) as CubedSceneId[]) {
    stage(`cubed-env-mod: ${id}`);
    const r = await render(project, rig, CUBED_SCENES[id]);
    spans[id] = ratioSpan(harmonicTrack(r, NOTE_FRAME, CUBED_F0_HZ, CUBED_READ_FROM_SEC, CUBED_READ_TO_SEC, CUBED_HOP_SEC, CUBED_WINDOW_PERIODS));
  }
  return { spans, judgement: judgeCubedEnvMod(spans) };
}

async function runClap(project: Project, rig: ContractRig, stage: (s: string) => void): Promise<ClapResult> {
  const hashes = {} as Record<ClapSceneId, string>;
  const hits: Partial<Record<ClapSceneId, number>> = {};
  const rooms: Partial<Record<ClapSceneId, RoomRead>> = {};
  for (const id of CLAP_SCENE_IDS) {
    stage(`clap-room: ${id}`);
    const r = await render(project, rig, CLAP_SCENES[id]);
    hashes[id] = await renderSha256(r);
    hits[id] = readHitDb(r, NOTE_FRAME);
    if (id.startsWith("on-")) rooms[id] = readRoom(r, NOTE_FRAME);
  }
  const reads = { hashes, hits, rooms };
  return { hashes, rooms, pairs: clapPairReads(reads), judgement: judgeClapRoom(reads) };
}

const signed = (x: number | undefined, digits = 2) => (x === undefined ? "—" : `${x >= 0 ? "+" : ""}${x.toFixed(digits)}`);

const App: React.FC = () => {
  const [status, setStatus] = useState(PARAM_ERROR === null ? "Loading..." : `Error: ${PARAM_ERROR}`);
  const [booted, setBooted] = useState<{ project: Project; rig: ContractRig } | null>(null);
  const [running, setRunning] = useState(false);
  const [verdict, setVerdict] = useState<RunVerdict>(PARAM_ERROR === null ? "pending" : "THREW");
  const [upload, setUpload] = useState<UploadState>("pending");
  const [records, setRecords] = useState<Partial<Record<ClaimRowId, RowRecord>>>({});
  const [stages, setStages] = useState<string[]>([]);
  const usedRef = useRef(false);

  useEffect(() => {
    if (PARAM_ERROR !== null) return;
    let mounted = true;
    boot(setStatus)
      .then((b) => {
        if (!mounted) return;
        setBooted(b);
        setStatus("Ready");
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`${LOG_TAG} init failed: ${message}`);
        if (mounted) { setStatus(`Error: ${message}`); setVerdict("THREW"); }
      });
    return () => { mounted = false; };
  }, []);

  const run = useCallback(async ({ project, rig }: { project: Project; rig: ContractRig }) => {
    const runToken = Date.now();
    const stage = (s: string) => { setStages((prev) => [...prev, s]); setStatus(s); };
    const settled: Partial<Record<ClaimRowId, RowRecord>> = {};
    for (const row of ROWS) {
      if (Object.values(settled).some((r) => stopsRun(r.verdict))) {
        stage(`${row}: not run, an earlier row hung (its render may still hold the renderer)`);
        continue;
      }
      let record: RowRecord;
      try {
        if (row === "cubed-env-mod") {
          const cubed = await runCubed(project, rig, stage);
          record = { verdict: cubed.judgement.verdict, cubed };
        } else {
          const clap = await runClap(project, rig, stage);
          record = { verdict: clap.judgement.verdict, clap };
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`${LOG_TAG} ${row} failed: ${message}`);
        record = { verdict: claimErrorVerdict(error), error: message };
      }
      settled[row] = record;
      setRecords({ ...settled });
      stage(`${row}: ${record.verdict}`);
    }
    const result = runVerdict(Object.values(settled).map((r) => r.verdict));
    setVerdict(result);
    stage(`verdict: ${result}`);
    const summary = {
      schemaVersion: SCHEMA_VERSION, runToken, sdkVersion: OPENDAW_SDK_VERSION, rate: RATE, rows: ROWS,
      userAgent: navigator.userAgent, verdict: result, records: settled,
    };
    // the verdict is settled above; a failed upload only marks data-upload, so it never takes the verdict away
    try {
      await uploadSummary(`instrument-claims-${runToken}.json`, summary);
      setUpload(claimUploadState(null));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const state = claimUploadState(error);
      setUpload(state);
      if (state === "no-sink") console.warn(`${LOG_TAG} summary not uploaded: no /__verify sink on this host (${message})`);
      else {
        console.error(`${LOG_TAG} summary upload failed after the rows settled: ${message}`);
        stage(`summary upload failed: ${message}`);
      }
    }
  }, []);

  const handleRun = useCallback(() => {
    if (booted === null || running || usedRef.current) return;
    usedRef.current = true;
    setRunning(true);
    setVerdict("running");
    run(booted)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`${LOG_TAG} run failed: ${message}`);
        setStatus(`Error: ${message}`);
        setStages((prev) => [...prev, `error: ${message}`]);
      })
      .finally(() => setRunning(false));
  }, [booted, running, run]);

  const settledRun = verdict !== "pending" && verdict !== "running";
  const rowVerdict = (row: ClaimRowId) =>
    ROWS.includes(row) ? records[row]?.verdict ?? (settledRun ? "not-run" : "pending") : "not-run";
  const cubed = records["cubed-env-mod"]?.cubed;
  const clap = records["clap-room"]?.clap;
  const pair = (key: "48" | "72") => clap?.pairs.find((p) => p.key === key);

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="3" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3">
            <MoisesLogo />
            <Heading size="7">Instrument Claims</Heading>
          </Flex>
          <DebugLinkBar links={[
            { label: "Note: debug/2026-12-17-cubed-env-mod-residual/note.md", href: NOTE_URL("cubed-env-mod-residual"), kind: "note" },
            { label: "Note: debug/2026-12-17-clap-room-ignores-key/note.md", href: NOTE_URL("clap-room-ignores-key"), kind: "note" },
            { label: "Instrument contract audit", href: "/instrument-contract-audit-debug-demo.html", kind: "demo" },
          ]} />
          <Text size="2" color="gray">
            Two manual claims, rendered offline. <b>cubed-env-mod</b>: Cubed holds key 36 for 2 s at velocity 0.5, Resonance 0;
            harmonic 5 is read against harmonic 1 every 20 ms from 10 ms to 1.8 s after the note. At Env Mod 0, Cutoff 0 the manual
            says a small sweep remains; the controls are Env Mod 1 (a sweep the reader must see) and Cutoff 1 (the cutoff far above
            both harmonics). <b>clap-room</b>: openDrum Clap with one hand, no Snap, Decay 2 ms; key 48 at Tone 1000 Hz against key
            60 at Tone 500 Hz, key 72 against Tone 2000 Hz. With the room off each pair must be bit-identical; with it on, the room
            is read from 10 to 200 ms after the note (level and band centroid). {RATE} Hz, SDK {OPENDAW_SDK_VERSION}. Silent, one
            run per load.
          </Text>
          <Callout.Root color="gray">
            <Callout.Icon><InfoCircledIcon /></Callout.Icon>
            <Callout.Text>
              Status: {status}{" "}
              <Badge
                id="verdict"
                data-verdict={verdict}
                data-upload={upload}
                data-cubed-env-mod={rowVerdict("cubed-env-mod")}
                data-clap-room={rowVerdict("clap-room")}
                data-cubed-span-db={cubed?.spans["env-mod-0"].spanDb.toFixed(2)}
                data-clap-key48-st={pair("48")?.centroidSt.toFixed(2)}
                data-clap-key72-st={pair("72")?.centroidSt.toFixed(2)}
                color={verdict === "BUG PRESENT" ? "red" : verdict === "FIXED" ? "green" : "gray"}
                size="2"
              >
                {verdict}
              </Badge>
            </Callout.Text>
          </Callout.Root>
          <Card>
            <Flex direction="column" gap="3">
              <Button onClick={handleRun} disabled={booted === null || running || usedRef.current} data-testid="run" style={{ alignSelf: "flex-start" }}>
                <PlayIcon /> {running ? "Running…" : "Run"}
              </Button>
              {ROWS.includes("cubed-env-mod") && (
                <>
                  <Heading size="3">cubed-env-mod: {rowVerdict("cubed-env-mod")}</Heading>
                  <Table.Root size="1" variant="surface">
                    <Table.Header>
                      <Table.Row>
                        <Table.ColumnHeaderCell>scene</Table.ColumnHeaderCell>
                        <Table.ColumnHeaderCell>h5 − h1 span dB</Table.ColumnHeaderCell>
                        <Table.ColumnHeaderCell>first dB</Table.ColumnHeaderCell>
                        <Table.ColumnHeaderCell>last dB</Table.ColumnHeaderCell>
                        <Table.ColumnHeaderCell>quietest h1 dBFS</Table.ColumnHeaderCell>
                      </Table.Row>
                    </Table.Header>
                    <Table.Body>
                      {(Object.keys(CUBED_SCENES) as CubedSceneId[]).map((id) => {
                        const s = cubed?.spans[id];
                        return (
                          <Table.Row key={id} data-scene={id} data-span-db={s?.spanDb.toFixed(3)}>
                            <Table.Cell>{id}</Table.Cell>
                            <Table.Cell>{s?.spanDb.toFixed(2) ?? "—"}</Table.Cell>
                            <Table.Cell>{s?.firstDb.toFixed(2) ?? "—"}</Table.Cell>
                            <Table.Cell>{s?.lastDb.toFixed(2) ?? "—"}</Table.Cell>
                            <Table.Cell>{s?.minH1Db.toFixed(1) ?? "—"}</Table.Cell>
                          </Table.Row>
                        );
                      })}
                    </Table.Body>
                  </Table.Root>
                  <Text size="1" color="gray" id="cubed-judgement">
                    {records["cubed-env-mod"]?.error ?? cubed?.judgement.reason}
                    {cubed !== undefined && cubed.judgement.failedControls.length > 0 ? `: ${cubed.judgement.failedControls.join("; ")}` : ""}
                  </Text>
                </>
              )}
              {ROWS.includes("clap-room") && (
                <>
                  <Heading size="3">clap-room: {rowVerdict("clap-room")}</Heading>
                  <Table.Root size="1" variant="surface">
                    <Table.Header>
                      <Table.Row>
                        <Table.ColumnHeaderCell>scene</Table.ColumnHeaderCell>
                        <Table.ColumnHeaderCell>SHA-256</Table.ColumnHeaderCell>
                        <Table.ColumnHeaderCell>room dBFS</Table.ColumnHeaderCell>
                        <Table.ColumnHeaderCell>room centroid Hz</Table.ColumnHeaderCell>
                      </Table.Row>
                    </Table.Header>
                    <Table.Body>
                      {CLAP_SCENE_IDS.map((id) => (
                        <Table.Row key={id} data-scene={id}>
                          <Table.Cell>{id}</Table.Cell>
                          <Table.Cell><Code size="1">{clap?.hashes[id]?.slice(0, 16) ?? "—"}</Code></Table.Cell>
                          <Table.Cell>{clap?.rooms[id]?.levelDb.toFixed(2) ?? "—"}</Table.Cell>
                          <Table.Cell>{clap?.rooms[id]?.centroidHz.toFixed(1) ?? "—"}</Table.Cell>
                        </Table.Row>
                      ))}
                    </Table.Body>
                  </Table.Root>
                  {clap !== undefined && (
                    <Text size="1" color="gray">
                      {clap.pairs.map((p) => `${p.label}: room off ${p.offIdentical ? "identical" : "differs"}, room on ${p.onIdentical ? "identical" : "differs"}, centroid ${signed(p.centroidSt)} st, level ${signed(p.levelDb)} dB`).join("; ")}
                    </Text>
                  )}
                  <Text size="1" color="gray" id="clap-judgement">
                    {records["clap-room"]?.error ?? clap?.judgement.reason}
                    {clap !== undefined && clap.judgement.failedControls.length > 0 ? `: ${clap.judgement.failedControls.join("; ")}` : ""}
                  </Text>
                </>
              )}
              <Text size="1" color="gray">
                <Badge color="red">BUG PRESENT</Badge> needs the whole signature and its controls: for Cubed, Env Mod 1 moves the ratio by 3 dB or more,
                Cutoff 1 by under 1 dB, and Env Mod 0 moves it by under 1 dB (no sweep remains) or by as much as Env Mod 1. For the clap, the room-off pairs are bit-identical,
                Tone 500 and 2000 read an octave from Tone 1000 within 3 semitones, every room stands over −70 dBFS, both room-on pairs differ,
                key 48's room centroid is 3 semitones or more over Tone 500's and key 72's 2 or more under Tone 2000's.{" "}
                <Badge color="green">FIXED</Badge>: Env Mod 0 moves the ratio by 3 dB or more, falling, and by less than Env Mod 1; each key's room is its Tone's (identical, or within
                0.5 semitone and 0.5 dB). Anything else reads INCONCLUSIVE.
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
