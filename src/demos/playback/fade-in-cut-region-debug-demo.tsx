// Fade-in on a cut or copied region — unlisted page.
//
//   fade-in-cut-region-debug-demo.html[?rate=48000|44100][&row=all|<id>]
//
// Checks the claim, recorded in src/demos/playback/CLAUDE.md since the TypeScript engine, that a fade-in set on a
// region RegionEditing.cut() or copyTo() created may not apply. A steady sine plays through one Tape; every row
// leaves a right-hand region at 2 s with a one-beat linear fade-in and reads the level inside the fade against the
// level after it. `direct` is the control: the region is built with its fade. Rows and reader:
// src/lib/audit/fadeInCutRegion.ts; note: debug/2026-12-08-fade-in-cut-region/note.md. DOM contract: #audit-state
// carries data-audit-state walking idle → running:<row> → done | error:<message>.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { UUID } from "@opendaw/lib-std";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import type { Project } from "@opendaw/studio-core";
import { AudioRegionBoxAdapter, InstrumentFactories, RegionEditing, TrackBoxAdapter } from "@opendaw/studio-adapters";
import { AudioFileBox, AudioRegionBox, ValueEventCollectionBox, type TrackBox } from "@opendaw/studio-boxes";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { renderOfflineSlice } from "@/lib/offlineScan";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { awaitSampleLoaded } from "@/lib/audit/midiEffectBootstrap";
import { removeMasterMaximizer } from "@/lib/audit/midiEffectChain";
import {
  FADE_BPM, FADE_PULSES, judgeFadeIn, resolveFadeRows, sine, SOURCE_PULSES, SOURCE_SECONDS, SPLIT_PULSES,
  type FadeRow, type FadeVerdict,
} from "@/lib/audit/fadeInCutRegion";
import "@radix-ui/themes/styles.css";
import { Badge, Button, Callout, Card, Container, Flex, Heading, Table, Text, Theme } from "@radix-ui/themes";
import { InfoCircledIcon, PlayIcon } from "@radix-ui/react-icons";

const params = new URLSearchParams(window.location.search);
let PARAM_ERROR: string | null = null;
let RATE: RenderRate = 48000;
let ROWS: readonly FadeRow[] = [];
try {
  RATE = resolveRate(params.get("rate"));
  ROWS = resolveFadeRows(params.get("row"));
} catch (error) {
  PARAM_ERROR = error instanceof Error ? error.message : String(error);
}

interface Built {
  project: Project;
  trackBox: TrackBox;
  fileUuid: UUID.Bytes;
}

interface RowRecord extends FadeVerdict {
  id: string;
  expect: FadeRow["expect"];
}

async function build(localAudioBuffers: Map<string, AudioBuffer>, onStatus: (s: string) => void): Promise<Built> {
  const { project, audioContext } = await initializeOpenDAW({ localAudioBuffers, bpm: FADE_BPM, audioContextSampleRate: RATE, onStatusUpdate: onStatus });
  const tone = sine(RATE);
  const buffer = audioContext.createBuffer(2, tone.length, RATE);
  buffer.getChannelData(0).set(tone);
  buffer.getChannelData(1).set(tone);
  const fileUuid = UUID.generate();
  localAudioBuffers.set(UUID.toString(fileUuid), buffer);
  const { trackBox } = project.editing
    .modify(() => {
      project.timelineBox.loopArea.enabled.setValue(false);
      return project.api.createInstrument(InstrumentFactories.Tape);
    })
    .unwrap("createInstrument");
  const master = project.rootBoxAdapter.audioUnits.adapters().find((unit) => unit.isOutput);
  if (master === undefined) throw new Error("the project has no master unit");
  const removed = removeMasterMaximizer(project.editing, master.audioEffects.unwrap("the master hosts no audio-effect chain").adapters());
  if (removed !== 1) throw new Error(`expected one Maximizer on the master, removed ${removed}`);
  return { project, trackBox, fileUuid };
}

interface RegionSpec {
  position: number;
  duration: number;
  loopOffset: number;
  fadeIn: number;
}

/**
 * Deletes the track's regions and builds `specs` in their place, one transaction. Deleting the last region takes the
 * file box along (it must have a pointer), so the file box is rebuilt under the same uuid; returns the new uuids.
 */
function replaceRegions({ project, trackBox, fileUuid }: Built, specs: readonly RegionSpec[]): UUID.Bytes[] {
  const { boxGraph } = project;
  const track = project.boxAdapters.adapterFor(trackBox, TrackBoxAdapter);
  return project.editing
    .modify(() => {
      for (const region of [...track.regions.adapters.values()]) region.box.delete();
      const fileBox = boxGraph.findBox<AudioFileBox>(fileUuid).unwrapOrElse(() =>
        AudioFileBox.create(boxGraph, fileUuid, (box) => {
          box.fileName.setValue("sine.wav");
          box.endInSeconds.setValue(SOURCE_SECONDS);
        }));
      return specs.map((spec) => {
        const events = ValueEventCollectionBox.create(boxGraph, UUID.generate());
        return AudioRegionBox.create(boxGraph, UUID.generate(), (box) => {
          box.regions.refer(trackBox.regions);
          box.file.refer(fileBox);
          box.events.refer(events.owners);
          box.position.setValue(spec.position);
          box.duration.setValue(spec.duration);
          box.loopOffset.setValue(spec.loopOffset);
          box.loopDuration.setValue(SOURCE_PULSES);
          box.fading.in.setValue(spec.fadeIn);
          box.fading.inSlope.setValue(0.5);
        }).address.uuid;
      });
    })
    .unwrap("regions not built");
}

const regionAdapter = (project: Project, uuid: UUID.Bytes): AudioRegionBoxAdapter =>
  project.boxAdapters.adapterFor(project.boxGraph.findBox<AudioRegionBox>(uuid).unwrap("region gone"), AudioRegionBoxAdapter);

function setFadeIn(adapter: AudioRegionBoxAdapter): void {
  adapter.fading.inField.setValue(FADE_PULSES);
  adapter.fading.inSlopeField.setValue(0.5);
}

/** Lays out the row's regions; the fade-in ends up on the region that starts at SPLIT_PULSES. */
function layOut(b: Built, row: FadeRow): void {
  const { project } = b;
  switch (row.id) {
    case "direct":
      replaceRegions(b, [
        { position: 0, duration: SPLIT_PULSES, loopOffset: 0, fadeIn: 0 },
        { position: SPLIT_PULSES, duration: SOURCE_PULSES - SPLIT_PULSES, loopOffset: SPLIT_PULSES, fadeIn: FADE_PULSES },
      ]);
      return;
    case "cut-then-fade": {
      const [whole] = replaceRegions(b, [{ position: 0, duration: SOURCE_PULSES, loopOffset: 0, fadeIn: 0 }]);
      const right = project.editing
        .modify(() => RegionEditing.cut(regionAdapter(project, whole), SPLIT_PULSES, true).unwrap("cut made no region").address.uuid)
        .unwrap("cut");
      project.editing.modify(() => setFadeIn(regionAdapter(project, right)));
      return;
    }
    case "cut-and-fade": {
      const [whole] = replaceRegions(b, [{ position: 0, duration: SOURCE_PULSES, loopOffset: 0, fadeIn: 0 }]);
      project.editing.modify(() => setFadeIn(RegionEditing.cut(regionAdapter(project, whole), SPLIT_PULSES, true).unwrap("cut made no region")));
      return;
    }
    case "cut-no-fade": {
      const [whole] = replaceRegions(b, [{ position: 0, duration: SOURCE_PULSES, loopOffset: 0, fadeIn: 0 }]);
      project.editing.modify(() => { RegionEditing.cut(regionAdapter(project, whole), SPLIT_PULSES, true).unwrap("cut made no region"); });
      return;
    }
    case "copy-then-fade": {
      const [left] = replaceRegions(b, [{ position: 0, duration: SPLIT_PULSES, loopOffset: 0, fadeIn: 0 }]);
      const copy = project.editing
        .modify(() => regionAdapter(project, left).copyTo({ position: SPLIT_PULSES, loopOffset: SPLIT_PULSES }).address.uuid)
        .unwrap("copy");
      project.editing.modify(() => setFadeIn(regionAdapter(project, copy)));
      return;
    }
  }
}

/** The right-hand region's fade-in as the box graph holds it, so a row cannot pass on a fade it never wrote. */
function fadeInOnRight({ project, trackBox }: Built): number {
  const track = project.boxAdapters.adapterFor(trackBox, TrackBoxAdapter);
  const right = track.regions.adapters.values().find((r) => r.position === SPLIT_PULSES);
  if (right === undefined || !right.isAudioRegion()) throw new Error("no audio region at the split");
  return right.fading.in;
}

const App: React.FC = () => {
  const [status, setStatus] = useState(PARAM_ERROR === null ? "Loading..." : `Error: ${PARAM_ERROR}`);
  const [auditState, setAuditState] = useState(PARAM_ERROR === null ? "idle" : `error:${PARAM_ERROR}`);
  const [built, setBuilt] = useState<Built | null>(null);
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<RowRecord[]>([]);
  const localAudioBuffersRef = useRef<Map<string, AudioBuffer>>(new Map());

  useEffect(() => {
    if (PARAM_ERROR !== null) return;
    let mounted = true;
    build(localAudioBuffersRef.current, setStatus)
      .then((result) => {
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

  const runAudit = useCallback(async (b: Built): Promise<void> => {
    const out: RowRecord[] = [];
    for (const row of ROWS) {
      setAuditState(`running:${row.id}`);
      setStatus(`Rendering: ${row.label}`);
      layOut(b, row);
      const written = fadeInOnRight(b);
      const wanted = row.expect === "applied" ? FADE_PULSES : 0;
      if (written !== wanted) throw new Error(`${row.id}: the right region holds fade-in ${written}, not ${wanted}`);
      await awaitSampleLoaded(b.project, b.fileUuid);
      const { channels } = await renderOfflineSlice(b.project, 0, SOURCE_SECONDS, RATE);
      out.push({ id: row.id, expect: row.expect, ...judgeFadeIn(channels[0], RATE) });
      setRows([...out]);
    }
    console.log("[fade-in-cut-region] " + JSON.stringify({ sdk: OPENDAW_SDK_VERSION, rate: RATE, rows: out }));
    const off = out.filter((r) => r.status !== r.expect).map((r) => r.id);
    setStatus(off.length === 0 ? `Done: every row as expected (${out.length})` : `Done: NOT as expected — ${off.join(", ")}`);
    setAuditState("done");
  }, []);

  const handleRun = useCallback(() => {
    if (built === null || running) return;
    setRunning(true);
    setRows([]);
    runAudit(built)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error("[fade-in-cut-region] run failed: " + message);
        setStatus(`Error: ${message}`);
        setAuditState(`error:${message}`);
      })
      .finally(() => setRunning(false));
  }, [built, running, runAudit]);

  const color = (r: RowRecord): "green" | "amber" | "red" => (r.status === r.expect ? "green" : r.status === "investigate" ? "amber" : "red");

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="3" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3">
            <MoisesLogo />
            <Heading size="7">Fade-In on a Cut or Copied Region</Heading>
          </Flex>
          <Text size="2" color="gray">
            A steady 440 Hz sine plays through one Tape. Each row leaves a region at 2 s with a one-beat (0.5 s) linear fade-in,
            made a different way (plus one cut with no fade, which must read unfaded), renders offline and reads the level inside the fade against the level after it: a fade that
            applies reads about 0.08 early and 0.5 at its midpoint, one that does not reads about 1. Offline render at {RATE} Hz,{" "}
            {FADE_BPM} bpm, SDK {OPENDAW_SDK_VERSION}.
          </Text>
          <Callout.Root color="gray">
            <Callout.Icon><InfoCircledIcon /></Callout.Icon>
            <Callout.Text>
              Status: {status}{" "}
              <Badge id="audit-state" data-audit-state={auditState} color={auditState.startsWith("error") ? "red" : auditState === "done" ? "green" : "amber"}>
                {auditState}
              </Badge>
            </Callout.Text>
          </Callout.Root>
          <Card>
            <Flex direction="column" gap="3">
              <Button onClick={handleRun} disabled={built === null || running} data-testid="run" style={{ alignSelf: "flex-start" }}>
                <PlayIcon /> {running ? "Rendering…" : "Run audit"}
              </Button>
              <Table.Root size="1" variant="surface">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>row</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>status</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>figure</Table.ColumnHeaderCell>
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
                        <Table.Cell>
                          {record === undefined ? <Badge color="gray">pending</Badge> : <Badge data-row={row.id} data-status={record.status} data-expect={row.expect} color={color(record)}>{record.status}</Badge>}
                        </Table.Cell>
                        <Table.Cell>{record?.figure ?? "—"}</Table.Cell>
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
