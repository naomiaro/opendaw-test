// FX Late Insert — unlisted live page.
//
//   fx-late-insert-debug-demo.html[?rate=48000|44100]
//
// One Tape loops a 997 Hz probe (0.25 on both channels, in memory) through an FX Composite with one empty layer that is
// on the unit at load. A real click on Run plays the project; the engine node's output is tapped (an AnalyserNode) and
// each phase reads the mean power of a 1 s window after a 0.5 s settle:
//   base     the empty layer, as loaded
//   control  the composite bypassed (enabled = false): an empty composite is a pass-through, so the level must not move
//   phase 1  a Stereo Tool at -12 dB inserted into the layer WHILE PLAYING
//   phase 2  a second layer added WHILE PLAYING, holding a Stereo Tool with invert-l and invert-r on
// The predictions come from the dry, wet and layer gains read off the composite, so they stand on this build's defaults.
// The master Maximizer stays; at 0.25 the signal is far under its threshold. #audit-state ends in `done`
// and carries data-late-insert="heard" | "not-heard" | "inconclusive" and data-figures (JSON).
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { asInstanceOf, UUID } from "@opendaw/lib-std";
import { PPQN } from "@opendaw/lib-dsp";
import { OPENDAW_SDK_VERSION } from "@opendaw/studio-sdk";
import { AudioEffectCompositeBox, AudioFileBox, AudioRegionBox, TrackBox, ValueEventCollectionBox } from "@opendaw/studio-boxes";
import { AudioCompositeAdapter, AudioEffectCompositeCellBoxAdapter, DeviceHost, InstrumentFactories } from "@opendaw/studio-adapters";
import { EffectFactories, type Project } from "@opendaw/studio-core";
import { GitHubCorner } from "@/components/GitHubCorner";
import { BackLink } from "@/components/BackLink";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { resolveRate, type RenderRate } from "@/lib/audit/midiEffectScenarios";
import { sourceUuid } from "@/lib/audit/exportRegressionProject";
import { audioEffectsFieldOf } from "@/lib/adapterUtils";
import { boolField, floatField } from "@/lib/deviceFields";
import { classifyLateInsert } from "@/lib/audit/lateInsertVerdict";
import { insertEffectAt } from "@/lib/fxContainers";
import "@radix-ui/themes/styles.css";
import { Button, Container, Flex, Heading, Text, Theme } from "@radix-ui/themes";

const params = new URLSearchParams(window.location.search);
const RATE: RenderRate = resolveRate(params.get("rate"));
const BPM = 120;
const TONE_HZ = 997;
const TONE_LEVEL = 0.25;
const SETTLE_MS = 500;
const MEASURE_MS = 1000;
const TOLERANCE_DB = 0.5;
const LAYER_DB = -12;
const db = (linear: number): number => 20 * Math.log10(Math.abs(linear));
const lin = (decibel: number): number => Math.pow(10, decibel / 20);
const chainOf = (host: DeviceHost) => DeviceHost.chainFieldOf(host, "audio").unwrap("the host takes no audio effects");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Boot { project: Project; analyser: AnalyserNode; audioContext: AudioContext; composite: AudioEffectCompositeBox }

const App: React.FC = () => {
  const [status, setStatus] = useState("Loading...");
  const [auditState, setAuditState] = useState("idle");
  const [verdict, setVerdict] = useState<string | undefined>(undefined);
  const [figures, setFigures] = useState<string | undefined>(undefined);
  const [boot, setBoot] = useState<Boot | null>(null);
  const [running, setRunning] = useState(false);
  const buffers = useRef<Map<string, AudioBuffer>>(new Map());
  const analyserRef = useRef<AnalyserNode | null>(null);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const { project, audioContext } = await initializeOpenDAW({
        localAudioBuffers: buffers.current, bpm: BPM, audioContextSampleRate: RATE, onStatusUpdate: setStatus,
        engineTap: (node) => {
          const analyser = node.context.createAnalyser();
          analyser.fftSize = 4096;
          node.connect(analyser, 0);
          analyserRef.current = analyser;
        },
      });
      const frames = RATE; // one second: 997 whole cycles, so the loop is seamless
      const channel = new Float32Array(frames);
      for (let i = 0; i < frames; i++) channel[i] = TONE_LEVEL * Math.sin((2 * Math.PI * TONE_HZ * i) / RATE);
      const uuid = await sourceUuid(RATE, [channel, channel]);
      const buffer = audioContext.createBuffer(2, frames, RATE);
      buffer.getChannelData(0).set(channel);
      buffer.getChannelData(1).set(channel);
      buffers.current.set(UUID.toString(uuid), buffer);
      const { audioUnitBox, trackBox } = project.editing
        .modify(() => project.api.createInstrument(InstrumentFactories.Tape)).unwrap("no Tape was created");
      const loop = Math.round(PPQN.secondsToPulses(1, BPM));
      const duration = Math.round(PPQN.secondsToPulses(600, BPM));
      project.editing.modify(() => {
        const track = asInstanceOf(project.boxGraph.findBox(trackBox.address.uuid).unwrap("track"), TrackBox);
        const file = AudioFileBox.create(project.boxGraph, uuid, (box) => {
          box.fileName.setValue("probe-997");
          box.endInSeconds.setValue(1);
        });
        const events = ValueEventCollectionBox.create(project.boxGraph, UUID.generate());
        AudioRegionBox.create(project.boxGraph, UUID.generate(), (box) => {
          box.regions.refer(track.regions);
          box.file.refer(file);
          box.events.refer(events.owners);
          box.position.setValue(0);
          box.duration.setValue(duration);
          box.loopOffset.setValue(0);
          box.loopDuration.setValue(loop);
          box.label.setValue("probe");
        });
      });
      const field = audioEffectsFieldOf(project, audioUnitBox);
      const composite = asInstanceOf(
        project.editing.modify(() => {
          const box = insertEffectAt(project, field, EffectFactories.AudioNamed.AudioEffectComposite);
          project.api.createAudioCompositeLayer(asInstanceOf(box, AudioEffectCompositeBox));
          return box;
        }).unwrap("no composite"), AudioEffectCompositeBox);
      if (analyserRef.current === null) throw new Error("the engine tap never fired");
      return { project, analyser: analyserRef.current, audioContext, composite };
    })()
      .then((b) => { if (mounted) { setBoot(b); setStatus("Ready"); } })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error("Failed to initialize: " + message);
        if (mounted) { setStatus(`Error: ${message}`); setAuditState(`error:${message}`); }
      });
    return () => { mounted = false; };
  }, []);

  const run = useCallback(async (b: Boot): Promise<void> => {
    const { project, analyser, composite } = b;
    const data = new Float32Array(analyser.fftSize);
    const measure = async (): Promise<number> => {
      await sleep(SETTLE_MS);
      let sum = 0;
      let n = 0;
      const end = performance.now() + MEASURE_MS;
      while (performance.now() < end) {
        analyser.getFloatTimeDomainData(data);
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
        n += data.length;
        await sleep(40);
      }
      return 10 * Math.log10(sum / n / 1); // mean-square dB (the 20log10 of RMS)
    };
    const adapter = project.boxAdapters.adapterFor(composite, AudioCompositeAdapter);
    const cell1 = adapter.entries.adapters()[0];
    const dryDb = adapter.namedParameter.dry.getValue();
    const wetDb = adapter.namedParameter.wet.getValue();
    const gain1Db = cell1.namedParameter.gain.getValue();
    const dry = lin(dryDb);
    const wet = lin(wetDb);
    const g1 = lin(gain1Db);
    setAuditState("running:play");
    project.engine.play();
    const base = await measure();

    setAuditState("running:control");
    project.editing.modify(() => composite.enabled.setValue(false));
    const bypassed = await measure();
    project.editing.modify(() => composite.enabled.setValue(true));
    const restored = await measure();

    setAuditState("running:phase1");
    project.editing.modify(() => {
      const t = insertEffectAt(project, chainOf(cell1), EffectFactories.AudioNamed.StereoTool);
      floatField(t, "volume").setValue(LAYER_DB);
    });
    const phase1 = await measure();

    setAuditState("running:phase2");
    const cell2 = project.editing.modify(() => project.api.createAudioCompositeLayer(composite)).unwrap("no layer");
    const cell2Adapter = project.boxAdapters.adapterFor(cell2, AudioEffectCompositeCellBoxAdapter);
    project.editing.modify(() => {
      const t = insertEffectAt(project, chainOf(cell2Adapter), EffectFactories.AudioNamed.StereoTool);
      boolField(t, "invertL").setValue(true);
      boolField(t, "invertR").setValue(true);
    });
    const gain2 = lin(cell2Adapter.namedParameter.gain.getValue());
    const phase2 = await measure();
    project.engine.stop(true);

    const t = lin(LAYER_DB);
    const level = (sum: number): number => db(dry + wet * sum);
    const predicted1 = level(g1 * t) - level(g1);
    const predicted2 = level(g1 * t - gain2) - level(g1);
    const rows = {
      dryDb, wetDb, gain1Db, gain2Db: db(gain2), base, bypassedDelta: bypassed - base, restoredDelta: restored - base,
      phase1Delta: phase1 - base, predicted1, phase2Delta: phase2 - base, predicted2,
    };
    const controlOk = Math.abs(rows.bypassedDelta) <= TOLERANCE_DB;
    const heard1 = Math.abs(rows.phase1Delta - predicted1) <= TOLERANCE_DB;
    const heard2 = Math.abs(rows.phase2Delta - predicted2) <= TOLERANCE_DB;
    setFigures(JSON.stringify({ ...rows, controlOk, heard1, heard2, rate: RATE, sdk: OPENDAW_SDK_VERSION }));
    setVerdict(classifyLateInsert(base, controlOk, heard1, heard2));
    setAuditState("done");
  }, []);

  const handleRun = useCallback(() => {
    if (boot === null || running) return;
    setRunning(true);
    run(boot).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[fx-late-insert] run failed: " + message);
      setAuditState(`error:${message}`);
    }).finally(() => setRunning(false));
  }, [boot, running, run]);

  return (
    <Theme appearance="dark" accentColor="orange" radius="medium">
      <GitHubCorner />
      <Container size="3" p="5">
        <Flex direction="column" gap="3">
          <BackLink />
          <Heading size="6">FX Late Insert</Heading>
          <Text size="2" color="gray">SDK {OPENDAW_SDK_VERSION}, {RATE} Hz. Status: {status}</Text>
          <Button onClick={handleRun} disabled={boot === null || running} data-testid="run" style={{ alignSelf: "flex-start" }}>
            Run
          </Button>
          <Text id="audit-state" data-audit-state={auditState} data-late-insert={verdict} data-figures={figures}>{auditState}</Text>
          <Text size="1" style={{ whiteSpace: "pre-wrap" }}>{figures}</Text>
        </Flex>
      </Container>
    </Theme>
  );
};

createRoot(document.getElementById("root")!).render(<App />);
