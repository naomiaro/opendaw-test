// Freeze vs Bounce Audit — unlisted page.
//
//   freeze-bounce-audit-debug-demo.html[?rate=48000|44100]
//
// The twin-unit project of the Freeze vs Bounce demo (`buildFreezeBounceProject`: Synth A and Synth B, a Vaporisateur
// pad into a Reverb, one four-bar region each, 112 bpm, the master Maximizer removed). A real click on Run reads each
// claim of the SDK's source (AudioBounce.ts, AudioUnitFreeze.ts) against what the project and the renders show. Rows
// run in this order, each settled before the next:
//   level                     the project rendered offline from 0 over the region and two bars of tail peaks between
//                             LEVEL_MIN_DB and LEVEL_MAX_DB (−20 and −1 dBFS): every other row compares one render with
//                             another, so a near-silent project would pass them all
//   range-preroll             AudioBounce.renderRange on Synth A, a range half a bar into the reverb tail with a pre-roll
//                             back to 0: its first 4096 frames equal the same frames of a render from 0
//   range-no-preroll-control  the same range with preRoll 0: its head must differ (the effect starts cold)
//   range-two-units           a range over A and B equals A's stem plus B's; with only A's track in range, the sum equals A's stem alone
//   bounce-edit               AudioBounce.bounce on Synth B's region, {tap pre-fader, tail}: one Tape unit (its input a TapeDeviceBox) at B's index + 1,
//                             one region at the job's start, B's region muted, nothing else touched
//   bounce-undo-redo          one undo restores the snapshot before; redo restores the bounce
//   bounced-plays-as-rendered the project rendered offline with only the bounce's Tape playing equals the bounced file
//                             frame for frame, from the region's position: at the job's start (bar 1), then with the
//                             region moved to bar 2 (BAR_PPQN: frame 102857.14 at 48 kHz, 94500 at 44.1 kHz; undone after)
//   bounce-lanes              Synth C (two one-bar regions back to back, the first one's tail overlapping the second):
//                             unmerged, each region on the lane assignLanes gives (error unless a span goes to lane 1);
//                             merged, one region at the first start. Both undone after.
//   freeze-flag               audioUnitFreeze.freeze(A): isFrozen, and the notifier names A
//   freeze-bpm-unfreezes      a bpm change unfreezes A (then the bpm is undone and A frozen again)
//   freeze-tempo-automation-unfreezes  a tempo event created unfreezes A (undone, A frozen again)
//   freeze-delete-drops       deleting A drops its frozen entry (undone after; A stays unfrozen)
//   freeze-refuses-sink       a Sink on B: freeze refuses through the RuntimeNotifier ("Cannot Freeze" bar, clicked)
// DOM contract: #audit-state[data-audit-state] walks idle → running:<row> → done | error:<message>, and carries one
// data-row-<id> attribute per row (as-source | differs | error) as it settles. The summary goes to the dev server's
// /__verify sink as freeze-bounce-audit-<runToken>.json.
// Note: debug/2026-12-15-freeze-vs-bounce/note.md.
import React, { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { UUID } from "@opendaw/lib-std";
import { Interpolation, type ppqn } from "@opendaw/lib-dsp";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import { AudioBounce, EffectFactories, type Project } from "@opendaw/studio-core";
import {
  AudioRegionBoxAdapter, AudioUnitBoxAdapter, InstrumentFactories, NoteRegionBoxAdapter, type AnyRegionBoxAdapter,
  type TrackBoxAdapter,
} from "@opendaw/studio-adapters";
import type { AudioUnitBox, NoteRegionBox } from "@opendaw/studio-boxes";
import { GitHubCorner } from "@/components/GitHubCorner";
import { MoisesLogo } from "@/components/MoisesLogo";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { withDeadline } from "@/lib/deadline";
import { renderOfflineSlice } from "@/lib/offlineScan";
import { audioEffectsFieldOf } from "@/lib/adapterUtils";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { uploadSummary } from "@/lib/audit/midiEffectBootstrap";
import { SDK_NOTICES_ID } from "@/lib/runtimeNotifier";
import { buildFreezeBounceProject, type TwinUnits } from "@/lib/freezeBounce/project";
import { BAR_PPQN, BPM, CHANGED_BPM, PAD_NOTES, REGION_PPQN } from "@/lib/freezeBounce/pattern";
import {
  judgeBounceEdit, judgeLanes, judgeLevel, judgeRestored, LEVEL_MAX_DB, LEVEL_MIN_DB, judgeSameFrames, judgeWarmStart, type AuditRowId, type AuditVerdict,
  type GraphSnapshot, type Judgement,
} from "@/lib/audit/freezeBounce";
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

const NOTE_URL = "https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-15-freeze-vs-bounce/note.md";
const RENDER_DEADLINE_MS = 90_000;
const STEP_DEADLINE_MS = 30_000;
/** The range rows' range: from half a bar into the reverb tail after the region, one bar long. */
const RANGE_START = (REGION_PPQN + BAR_PPQN / 2) as ppqn;
const RANGE_END = (RANGE_START + BAR_PPQN) as ppqn;
/** The two-unit range: the region and two bars of its tail. */
const SPAN_END = (REGION_PPQN + 2 * BAR_PPQN) as ppqn;
const BOUNCE_OPTIONS: AudioBounce.Options = { ...AudioBounce.DefaultOptions, tail: true };

const ROWS: readonly { id: AuditRowId; label: string }[] = [
  { id: "level", label: `the live project, rendered offline, peaks between ${LEVEL_MIN_DB} and ${LEVEL_MAX_DB} dBFS` },
  { id: "bounce-edit", label: "bounce: one Tape unit at the source's index + 1, one region at the job start, source muted, nothing else touched" },
  { id: "bounce-undo-redo", label: "one undo restores the project exactly; redo restores the bounce" },
  { id: "bounce-lanes", label: "overlapping jobs land on the lanes assignLanes gives; merge makes one region" },
  { id: "bounced-plays-as-rendered", label: "the bounce's Tape, rendered offline, plays the bounced file frame for frame at the region's position (bar 1, then moved to bar 2)" },
  { id: "range-preroll", label: "renderRange inside a reverb tail with a pre-roll to 0: the head equals a render from 0" },
  { id: "range-no-preroll-control", label: "the same range with preRoll 0: the head differs (positive control)" },
  { id: "range-two-units", label: "a range over two units equals the sum of their stems; a track outside the range is silent" },
  { id: "freeze-flag", label: "freeze: isFrozen, and subscribe names the unit" },
  { id: "freeze-bpm-unfreezes", label: "a bpm change unfreezes" },
  { id: "freeze-tempo-automation-unfreezes", label: "a tempo automation change unfreezes" },
  { id: "freeze-delete-drops", label: "deleting the unit drops its frozen entry" },
  { id: "freeze-refuses-sink", label: "a unit holding a Sink is refused through the RuntimeNotifier" },
];

interface RowRecord {
  id: AuditRowId;
  verdict: AuditVerdict;
  detail: string;
  ms: number;
}

interface Boot {
  project: Project;
  units: TwinUnits;
  audioContext: AudioContext;
}

// ---- reads -----------------------------------------------------------------------------------------------------------

const unitAdapter = (project: Project, box: AudioUnitBox): AudioUnitBoxAdapter => project.boxAdapters.adapterFor(box, AudioUnitBoxAdapter);
const unitByUuid = (project: Project, uuid: string): AudioUnitBoxAdapter => {
  const found = project.rootBoxAdapter.audioUnits.adapters().find((u) => UUID.toString(u.uuid) === uuid);
  if (found === undefined) throw new Error(`no unit ${uuid}`);
  return found;
};
const regionsOf = (unit: AudioUnitBoxAdapter): AnyRegionBoxAdapter[] =>
  unit.tracks.values().flatMap((track) => track.regions.collection.asArray());
const tracksOf = (unit: AudioUnitBoxAdapter): TrackBoxAdapter[] =>
  [...unit.tracks.values()].sort((a, b) => a.indexField.getValue() - b.indexField.getValue());

function snapshot(project: Project): GraphSnapshot {
  const units = project.rootBoxAdapter.audioUnits.adapters();
  return {
    units: units.map((u) => ({
      uuid: UUID.toString(u.uuid), label: u.label, index: u.indexField.getValue(),
      instrument: u.inputAdapter.match({ none: () => "none", some: (input) => input.box.name }),
    })),
    regions: units.flatMap((u) => regionsOf(u).map((r) => ({
      uuid: UUID.toString(r.uuid), unit: UUID.toString(u.uuid), position: r.position, mute: r.box.mute.getValue(),
    }))),
  };
}

/** The unit the last snapshot did not have. */
function addedUnit(project: Project, before: GraphSnapshot): AudioUnitBoxAdapter {
  const known = new Set(before.units.map((u) => u.uuid));
  const added = project.rootBoxAdapter.audioUnits.adapters().filter((u) => !known.has(UUID.toString(u.uuid)));
  if (added.length !== 1) throw new Error(`${added.length} new unit(s) after the bounce (a failed bounce shows "Bounce failed." at the bottom)`);
  return added[0];
}

const frameCount = (project: Project, from: ppqn, to: ppqn): number => AudioBounce.frameCount(project, from, to, RATE);

async function range(project: Project, units: AudioUnitBoxAdapter[], tracks: TrackBoxAdapter[], start: ppqn, end: ppqn, preRoll: ppqn): Promise<Float32Array[]> {
  const audio = await withDeadline(AudioBounce.renderRange(project, { units, tracks, start, end, preRoll }, RATE), RENDER_DEADLINE_MS, "renderRange");
  return [...audio.frames];
}

const peakDb = (channels: readonly Float32Array[], frames = Infinity): string => {
  let peak = 0;
  for (const c of channels) for (let i = 0; i < Math.min(frames, c.length); i++) peak = Math.max(peak, Math.abs(c[i]));
  return peak === 0 ? "−∞" : (20 * Math.log10(peak)).toFixed(1);
};

const merge = (...judgements: Judgement[]): Judgement => ({
  verdict: judgements.some((j) => j.verdict === "error") ? "error" : judgements.some((j) => j.verdict === "differs") ? "differs" : "as-source",
  detail: judgements.map((j) => j.detail).join(" · "),
});

/** The most undo steps a row's cleanup takes to get back to its starting graph. */
const CLEANUP_UNDO_CAP = 8;

/** Undoes until the graph reads as `target` again (or nothing is left to undo); throws when it cannot get there. */
function undoBackTo(project: Project, target: GraphSnapshot, what: string): void {
  let steps = 0;
  let back = judgeRestored(target, snapshot(project));
  while (back.verdict !== "as-source" && steps < CLEANUP_UNDO_CAP && project.editing.undo()) {
    steps++;
    back = judgeRestored(target, snapshot(project));
  }
  if (back.verdict !== "as-source") throw new Error(`cleanup after ${what} did not restore the graph after ${steps} undo(s): ${back.detail}`);
}

/** The notifier bar showing a headline, if any (src/lib/runtimeNotifier.ts). */
function noticeBar(headline: string): HTMLElement | null {
  const stack = document.getElementById(SDK_NOTICES_ID);
  if (stack === null) return null;
  return [...stack.children].find((c): c is HTMLElement => c instanceof HTMLElement && (c.getAttribute("aria-label") ?? "").startsWith(`${headline}.`)) ?? null;
}

// ---- the page --------------------------------------------------------------------------------------------------------

const App: React.FC = () => {
  const [status, setStatus] = useState(PARAM_ERROR === null ? "Loading..." : `Error: ${PARAM_ERROR}`);
  const [auditState, setAuditState] = useState(PARAM_ERROR === null ? "idle" : `error:${PARAM_ERROR}`);
  const [boot, setBoot] = useState<Boot | null>(null);
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<RowRecord[]>([]);

  useEffect(() => {
    if (PARAM_ERROR !== null) return;
    let mounted = true;
    (async () => {
      const { project, audioContext } = await initializeOpenDAW({ bpm: BPM, audioContextSampleRate: RATE, onStatusUpdate: setStatus });
      const units = buildFreezeBounceProject(project);
      return { project, audioContext, units };
    })()
      .then((b) => { if (mounted) { setBoot(b); setStatus("Ready"); } })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error("Failed to initialize: " + message);
        if (mounted) { setStatus(`Error: ${message}`); setAuditState(`error:${message}`); }
      });
    return () => { mounted = false; };
  }, []);

  const runAudit = useCallback(async (b: Boot, settle: (row: RowRecord) => void): Promise<RowRecord[]> => {
    const { project, units } = b;
    const { editing } = project;
    const sampleService = project.env.sampleService;
    const out: RowRecord[] = [];
    const row = async (id: AuditRowId, work: () => Promise<Judgement>): Promise<Judgement> => {
      setAuditState(`running:${id}`);
      setStatus(`Running: ${id}`);
      const started = performance.now();
      let judgement: Judgement;
      try {
        judgement = await work();
      } catch (error) {
        judgement = { verdict: "error", detail: error instanceof Error ? error.message : String(error) };
      }
      const record = { id, ...judgement, ms: Math.round(performance.now() - started) };
      console.info(`[freeze-bounce-audit] ${id}: ${record.verdict} — ${record.detail}`);
      out.push(record);
      settle(record);
      return judgement;
    };
    const footing = () => {
      if (b.audioContext.state === "closed") throw new Error("the AudioContext is closed");
    };
    const synthA = unitAdapter(project, units.freeze);
    const synthB = unitAdapter(project, units.bounce);
    const uuidA = UUID.toString(synthA.uuid);
    const uuidB = UUID.toString(synthB.uuid);

    // ---- the project's own level, before anything else touches it ----
    await row("level", async () => {
      footing();
      const seconds = project.tempoMap.ppqnToSeconds(SPAN_END);
      const { channels } = await withDeadline(renderOfflineSlice(project, 0, seconds, RATE), RENDER_DEADLINE_MS, "the level render");
      const judgement = judgeLevel(channels);
      return { ...judgement, detail: `0–${seconds.toFixed(3)} s (the region and two bars of tail); ${judgement.detail}` };
    });

    // ---- range rows, on the project before any bounce ----
    const atFrame = frameCount(project, 0 as ppqn, RANGE_START);
    let warmHead: Float32Array[] | null = null;
    await row("range-preroll", async () => {
      footing();
      const full = await range(project, [synthA], tracksOf(synthA), 0 as ppqn, RANGE_END, 0 as ppqn);
      const warm = await range(project, [synthA], tracksOf(synthA), RANGE_START, RANGE_END, RANGE_START);
      warmHead = warm;
      const judgement = judgeWarmStart(warm, full, atFrame);
      return { ...judgement, detail: `range ${RANGE_START}–${RANGE_END} PPQN, pre-roll ${RANGE_START}; head peak ${peakDb(warm, 4096)} dBFS; ${judgement.detail}` };
    });
    await row("range-no-preroll-control", async () => {
      footing();
      const full = await range(project, [synthA], tracksOf(synthA), 0 as ppqn, RANGE_END, 0 as ppqn);
      const cold = await range(project, [synthA], tracksOf(synthA), RANGE_START, RANGE_END, 0 as ppqn);
      const judgement = judgeWarmStart(cold, full, atFrame);
      const warmDb = warmHead === null ? "n/a" : peakDb(warmHead, 4096);
      const figures = `cold head peak ${peakDb(cold, 4096)} dBFS against warm ${warmDb}; ${judgement.detail}`;
      // the control only separates when the warm head carries the tail the cold one lacks
      if (warmDb === "n/a" || warmDb === "−∞") return { verdict: "error", detail: `the warm head is silent or missing: ${figures}` };
      if (judgement.verdict === "differs") return { verdict: "as-source", detail: `the cold head differs, as without a pre-roll it must: ${figures}` };
      if (judgement.verdict === "as-source") return { verdict: "differs", detail: `the cold head equals the warm one: the control does not separate; ${figures}` };
      return { verdict: "error", detail: figures };
    });
    await row("range-two-units", async () => {
      footing();
      const stemA = await range(project, [synthA], tracksOf(synthA), 0 as ppqn, SPAN_END, 0 as ppqn);
      const stemB = await range(project, [synthB], tracksOf(synthB), 0 as ppqn, SPAN_END, 0 as ppqn);
      const both = await range(project, [synthA, synthB], [...tracksOf(synthA), ...tracksOf(synthB)], 0 as ppqn, SPAN_END, 0 as ppqn);
      const onlyA = await range(project, [synthA, synthB], tracksOf(synthA), 0 as ppqn, SPAN_END, 0 as ppqn);
      const sum = stemA.map((channel, ch) => {
        const target = new Float32Array(channel.length);
        target.set(channel);
        for (let i = 0; i < target.length; i++) target[i] += stemB[ch][i];
        return target;
      });
      const sumJudgement = judgeSameFrames(sum, both, 0);
      const silentJudgement = judgeSameFrames(stemA, onlyA, 0);
      return merge(
        { ...sumJudgement, detail: `A+B range = A stem + B stem: ${sumJudgement.detail}` },
        { ...silentJudgement, detail: `A+B range with only A's track = A stem (B silent): ${silentJudgement.detail}` },
      );
    });

    // ---- bounce rows ----
    const sourceRegion = units.bounceRegions[0] as NoteRegionBox;
    const before = snapshot(project);
    let bounced: GraphSnapshot | null = null;
    let tapeUuid: string | null = null;
    await row("bounce-edit", async () => {
      footing();
      const region = project.boxAdapters.adapterFor(sourceRegion, NoteRegionBoxAdapter);
      await withDeadline(AudioBounce.bounce(project, sampleService, [region], BOUNCE_OPTIONS), RENDER_DEADLINE_MS, "AudioBounce.bounce");
      tapeUuid = UUID.toString(addedUnit(project, before).uuid);
      bounced = snapshot(project);
      return judgeBounceEdit(before, bounced);
    });
    await row("bounce-undo-redo", async () => {
      if (bounced === null) throw new Error("no bounce to undo (bounce-edit failed)");
      const undone = editing.undo();
      const afterUndo = judgeRestored(before, snapshot(project));
      const redone = editing.redo();
      const afterRedo = judgeRestored(bounced, snapshot(project));
      return merge(
        { ...afterUndo, detail: `undo (${undone ? "ran" : "had nothing"}): ${afterUndo.detail}` },
        { ...afterRedo, detail: `redo (${redone ? "ran" : "had nothing"}): ${afterRedo.detail}` },
      );
    });
    await row("bounced-plays-as-rendered", async () => {
      footing();
      if (tapeUuid === null) throw new Error("no bounce (bounce-edit failed)");
      const tape = unitByUuid(project, tapeUuid);
      const regions = regionsOf(tape);
      if (regions.length !== 1) throw new Error(`the bounce unit holds ${regions.length} regions`);
      const region = regions[0];
      if (!(region instanceof AudioRegionBoxAdapter)) throw new Error("the bounce region is not an audio region");
      const file = await withDeadline(region.file.audioData, STEP_DEADLINE_MS, "the bounced file's audio data");
      if (file.sampleRate !== RATE) throw new Error(`the bounced file is at ${file.sampleRate} Hz, the page at ${RATE}`);
      const frames = [...file.frames];
      const playsAt = async (): Promise<Judgement> => {
        const exact = project.tempoMap.ppqnToSeconds(region.position) * RATE;
        const positionFrame = Math.round(exact);
        const seconds = (positionFrame + file.numberOfFrames + RATE / 2) / RATE;
        const { channels } = await renderOfflineSlice(project, 0, seconds, RATE, {
          mutateCopy: (copy) => copy.editing.modify(() => {
            for (const unit of copy.rootBoxAdapter.audioUnits.adapters()) {
              if (!unit.isOutput && UUID.toString(unit.uuid) !== tapeUuid) unit.box.mute.setValue(true);
            }
          }),
        });
        const judgement = judgeSameFrames(frames, channels, positionFrame);
        return { ...judgement, detail: `at ${region.position} PPQN = frame ${exact.toFixed(3)}, compared from frame ${positionFrame}; ${judgement.detail}` };
      };
      const atStart = await playsAt();
      // the same region moved to bar 2: a PPQN-to-frame placement error cannot show at position 0
      const bouncedBefore = snapshot(project);
      editing.modify(() => region.box.position.setValue(BAR_PPQN as ppqn));
      let moved: Judgement;
      try {
        if (region.position !== BAR_PPQN) throw new Error(`the region reads ${region.position} after the move to ${BAR_PPQN}`);
        moved = await playsAt();
      } finally {
        editing.undo();
      }
      const restored = judgeRestored(bouncedBefore, snapshot(project));
      return merge(
        { ...atStart, detail: `file ${file.numberOfFrames} frames (${(file.numberOfFrames / RATE).toFixed(3)} s); bar 1: ${atStart.detail}` },
        { ...moved, detail: `moved to bar 2: ${moved.detail}` },
        { ...restored, detail: `undo of the move: ${restored.detail}` },
      );
    });
    await row("bounce-lanes", async () => {
      footing();
      // Synth C and both bounces are undone in the finally, so the later rows start from the graph before the row
      const beforeC = snapshot(project);
      try {
        // Synth C: two one-bar regions back to back, a chord each; the first one's tail runs into the second.
        const { audioUnitBox, trackBox } = editing.modify(() => project.api.createInstrument(InstrumentFactories.Vaporisateur, { name: "Synth C" }))
          .unwrap("Synth C was not created");
        const effects = audioEffectsFieldOf(project, audioUnitBox);
        const sources = editing.modify(() => {
          project.api.insertEffect(effects, EffectFactories.AudioNamed.Reverb);
          return [0, BAR_PPQN].map((position) => {
            const regionBox = project.api.createNoteRegion({
              trackBox, position: position as ppqn, duration: BAR_PPQN as ppqn, loopDuration: BAR_PPQN as ppqn, name: `C${position === 0 ? 1 : 2}`,
            });
            for (const note of PAD_NOTES.filter((n) => n.position === 0)) {
              project.api.createNoteEvent({ owner: regionBox, position: 0 as ppqn, duration: (BAR_PPQN / 2) as ppqn, pitch: note.pitch, velocity: note.velocity });
            }
            return regionBox;
          });
        }).unwrap("Synth C's regions were not created");
        const adapters = () => sources.map((box) => project.boxAdapters.adapterFor(box, NoteRegionBoxAdapter));
        const withC = snapshot(project);

        // unmerged: two jobs on one unit
        await withDeadline(AudioBounce.bounce(project, sampleService, adapters(), BOUNCE_OPTIONS), RENDER_DEADLINE_MS, "bounce (unmerged)");
        const tape = addedUnit(project, withC);
        const tracks = tracksOf(tape);
        const placed = tracks.flatMap((track, lane) => track.regions.collection.asArray().map((r) => ({ lane, start: r.position, end: r.complete })))
          .sort((x, y) => x.start - y.start);
        const expected = AudioBounce.assignLanes(placed);
        const lanes = judgeLanes(placed.map((p) => p.lane), expected);
        const starts = placed.map((p) => p.start).join(", ");
        const sourcesMuted = adapters().every((r) => r.box.mute.getValue());
        // judgeLanes reads error first when no span went to lane 1: without an overlap the row tests one lane only
        const unmerged: Judgement = lanes.verdict === "error" ? lanes
          : !sourcesMuted ? { verdict: "differs", detail: "a source region was left unmuted" }
          : starts !== `0, ${BAR_PPQN}` ? { verdict: "differs", detail: `bounced regions start at ${starts}, expected 0, ${BAR_PPQN}` }
          : lanes;
        const spans = placed.map((p) => `${p.start}–${Math.round(p.end)}`).join(", ");
        editing.undo();
        const restored = judgeRestored(withC, snapshot(project));

        // merged: one job spanning both
        await withDeadline(AudioBounce.bounce(project, sampleService, adapters(), { ...BOUNCE_OPTIONS, merge: true }), RENDER_DEADLINE_MS, "bounce (merged)");
        const mergedJudgement = judgeBounceEdit(withC, snapshot(project));
        const mergedTape = addedUnit(project, withC);
        const mergedTracks = tracksOf(mergedTape).length;
        editing.undo();
        const mergedRestored = judgeRestored(withC, snapshot(project));
        return merge(
          { ...unmerged, detail: `unmerged: spans ${spans} PPQN on ${tracks.length} lane(s); ${unmerged.detail}` },
          { ...restored, detail: `undo: ${restored.detail}` },
          { ...mergedJudgement, detail: `merged (${mergedTracks} lane): ${mergedJudgement.detail}` },
          { ...mergedRestored, detail: `undo: ${mergedRestored.detail}` },
        );
      } finally {
        undoBackTo(project, beforeC, "bounce-lanes");
      }
    });

    // ---- freeze rows ----
    const freeze = project.audioUnitFreeze;
    const notified: string[] = [];
    const subscription = freeze.subscribe((uuid) => notified.push(UUID.toString(uuid)));
    const freezeA = async (): Promise<void> => {
      await withDeadline(freeze.freeze(unitByUuid(project, uuidA)), RENDER_DEADLINE_MS, "audioUnitFreeze.freeze");
      if (!freeze.isFrozenUuid(synthA.uuid)) throw new Error("A did not freeze");
    };
    const unfreezeRow = (what: string, change: () => void): Promise<Judgement> => (async () => {
      await freezeA();
      notified.length = 0;
      let changed = false;
      let frozen: boolean;
      let named: boolean;
      try {
        change();
        changed = true;
        frozen = freeze.isFrozenUuid(synthA.uuid);
        named = notified.includes(uuidA);
      } finally {
        if (changed) editing.undo();
      }
      return frozen ? { verdict: "differs", detail: `A still frozen after ${what}` }
        : !named ? { verdict: "differs", detail: `A unfrozen after ${what}, but subscribe was not told (${notified.length} notice(s))` }
        : { verdict: "as-source", detail: `A unfrozen after ${what}; subscribe named A (${notified.length} notice(s))` };
    })();
    try {
      await row("freeze-flag", async () => {
        footing();
        notified.length = 0;
        if (freeze.isFrozenUuid(synthA.uuid)) throw new Error("A is frozen before the row");
        const started = performance.now();
        await withDeadline(freeze.freeze(unitByUuid(project, uuidA)), RENDER_DEADLINE_MS, "audioUnitFreeze.freeze");
        const ms = Math.round(performance.now() - started);
        const frozen = freeze.isFrozen(unitByUuid(project, uuidA));
        const others = [uuidB, tapeUuid].filter((u): u is string => u !== null && freeze.isFrozenUuid(UUID.parse(u)));
        if (!frozen) return { verdict: "differs", detail: "isFrozen reads false after freeze" };
        if (!notified.includes(uuidA)) return { verdict: "differs", detail: "frozen, but subscribe was not told" };
        if (others.length > 0) return { verdict: "differs", detail: `other units read frozen too: ${others.join(", ")}` };
        return { verdict: "as-source", detail: `isFrozen true, subscribe named A, B and the Tape not frozen; freeze took ${ms} ms` };
      });
      await row("freeze-bpm-unfreezes", () => unfreezeRow(`bpm ${BPM} → ${CHANGED_BPM}`, () =>
        editing.modify(() => project.timelineBox.bpm.setValue(CHANGED_BPM))));
      await row("freeze-tempo-automation-unfreezes", () => unfreezeRow("a tempo event created", () => {
        const collection = project.timelineBoxAdapter.tempoTrackEvents.unwrap("the project has no tempo collection");
        editing.modify(() => {
          collection.createEvent({ position: 0 as ppqn, index: 0, value: CHANGED_BPM, interpolation: Interpolation.None });
        });
      }));
      await row("freeze-delete-drops", async () => {
        footing();
        await freezeA();
        notified.length = 0;
        editing.modify(() => project.api.deleteAudioUnit(unitByUuid(project, uuidA).box));
        const dropped = !freeze.isFrozenUuid(UUID.parse(uuidA));
        const named = notified.includes(uuidA);
        editing.undo();
        const back = project.rootBoxAdapter.audioUnits.adapters().some((u) => UUID.toString(u.uuid) === uuidA);
        const frozenAfterUndo = freeze.isFrozenUuid(UUID.parse(uuidA));
        const figures = `restored by undo: ${back}; frozen after the undo: ${frozenAfterUndo}`;
        return !dropped ? { verdict: "differs", detail: `the frozen entry survives the delete; ${figures}` }
          : !named ? { verdict: "differs", detail: `dropped, but subscribe was not told; ${figures}` }
          : { verdict: "as-source", detail: `entry dropped on delete, subscribe named A; ${figures}` };
      });
      await row("freeze-refuses-sink", async () => {
        footing();
        const unitB = unitByUuid(project, uuidB);
        const effects = audioEffectsFieldOf(project, unitB.box);
        editing.modify(() => { project.api.insertEffect(effects, EffectFactories.AudioNamed.Sink); });
        let hasSink: boolean;
        let frozen: boolean;
        let message: string;
        let button: HTMLButtonElement | null;
        let dismissed: boolean;
        try {
          hasSink = freeze.hasSink(unitByUuid(project, uuidB));
          const stale = noticeBar("Cannot Freeze");
          if (stale !== null) stale.querySelector("button")?.click();
          notified.length = 0;
          await withDeadline(freeze.freeze(unitByUuid(project, uuidB)), STEP_DEADLINE_MS, "audioUnitFreeze.freeze (Sink)");
          frozen = freeze.isFrozenUuid(UUID.parse(uuidB));
          const bar = noticeBar("Cannot Freeze");
          message = bar?.getAttribute("aria-label") ?? "";
          button = bar?.querySelector("button") ?? null;
          button?.click();
          dismissed = noticeBar("Cannot Freeze") === null;
        } finally {
          editing.undo();
          noticeBar("Cannot Freeze")?.querySelector("button")?.click();
        }
        const sinkGone = !freeze.hasSink(unitByUuid(project, uuidB));
        const figures = `hasSink ${hasSink}; notice "${message}"; button ${button === null ? "none" : `"${button.textContent}"`}, dismissed ${dismissed}; Sink removed by undo ${sinkGone}`;
        if (!hasSink) return { verdict: "error", detail: `the Sink was not seen on B: ${figures}` };
        if (frozen) return { verdict: "differs", detail: `B froze with a Sink; ${figures}` };
        if (message === "" || !message.includes("Sink")) return { verdict: "differs", detail: `refused without the Sink notice; ${figures}` };
        if (notified.length > 0) return { verdict: "differs", detail: `refused, but subscribe was told (${notified.length}); ${figures}` };
        return { verdict: "as-source", detail: `refused through the notifier, not frozen; ${figures}` };
      });
    } finally {
      subscription.terminate();
    }
    return out;
  }, []);

  const handleRun = useCallback(() => {
    if (boot === null || running) return;
    setRunning(true);
    setRows([]);
    const runToken = Date.now();
    const settled: RowRecord[] = [];
    runAudit(boot, (row) => { settled.push(row); setRows([...settled]); })
      .then(async (out) => {
        const summary = {
          schemaVersion: 1, runToken, sdkVersion: OPENDAW_SDK_VERSION, rate: RATE, contextRate: boot.audioContext.sampleRate,
          bpm: BPM, userAgent: navigator.userAgent, rows: out,
        };
        const tally = (["as-source", "differs", "error"] as const).map((v) => `${out.filter((r) => r.verdict === v).length} ${v}`).join(", ");
        try {
          await uploadSummary(`freeze-bounce-audit-${runToken}.json`, summary);
          setStatus(`Done (${tally}) — freeze-bounce-audit-${runToken}.json`);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!/HTTP 40[45]\b/.test(message)) throw error;
          setStatus(`Done (${tally}; no /__verify sink on this host)`);
        }
        setAuditState("done");
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error("[freeze-bounce-audit] run failed: " + message);
        setStatus(`Error: ${message}`);
        setAuditState(`error:${message}`);
      })
      .finally(() => setRunning(false));
  }, [boot, running, runAudit]);

  const dataAttributes: Record<string, string> = {};
  for (const row of rows) dataAttributes[`data-row-${row.id}`] = row.verdict;
  const color = (verdict: AuditVerdict): "green" | "amber" | "red" => (verdict === "as-source" ? "green" : verdict === "differs" ? "amber" : "red");

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="3" p="5">
        <Flex direction="column" gap="4">
          <BackLink />
          <Flex align="center" gap="3">
            <MoisesLogo />
            <Heading size="7">Freeze vs Bounce Audit</Heading>
          </Flex>
          <DebugLinkBar links={[{ label: "Note: debug/2026-12-15-freeze-vs-bounce/note.md", href: NOTE_URL, kind: "note" }]} />
          <Text size="2" color="gray">
            Two identical units (a Vaporisateur pad into a Reverb, {BPM} bpm, four bars) and the SDK's{" "}
            <Code>AudioBounce</Code> and <Code>audioUnitFreeze</Code>. Each row reads one claim of the source against the
            box graph and offline renders at {RATE} Hz. Nothing is played aloud. A bounce imports its file through the
            page's <Code>SampleService</Code>; stored samples are swept at the next load. SDK {OPENDAW_SDK_VERSION}.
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
              <Button onClick={handleRun} disabled={boot === null || running} data-testid="run" style={{ alignSelf: "flex-start" }}>
                <PlayIcon /> {running ? "Running…" : "Run"}
              </Button>
              <Table.Root size="1" variant="surface">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>row</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>verdict</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>figures</Table.ColumnHeaderCell>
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
                        <Table.Cell><Text size="1" style={{ fontFamily: "monospace" }}>{record?.detail ?? "—"}</Text></Table.Cell>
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
