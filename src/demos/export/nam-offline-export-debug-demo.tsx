import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { DefaultObservableValue, Option, UUID } from "@opendaw/lib-std";
import { PPQN } from "@opendaw/lib-dsp";
import { DeviceFields, PointerField, type EffectDeviceSchemaBox } from "@opendaw/lib-box";
import { EffectFactories, OfflineEngineRenderer, type Project } from "@opendaw/studio-core";
import { AudioFileBox, AudioRegionBox, NeuralAmpModelBox, ValueEventCollectionBox } from "@opendaw/studio-boxes";
import { InstrumentFactories } from "@opendaw/studio-adapters";
import { GitHubCorner } from "@/components/GitHubCorner";
import { BackLink } from "@/components/BackLink";
import { DebugLinkBar } from "@/components/DebugLinkBar";
import { initializeOpenDAW } from "@/lib/projectSetup";
import { audioEffectsFieldOf } from "@/lib/adapterUtils";
import { removeMasterMaximizer } from "@/lib/audit/midiEffectChain";
import { renderOfflineSlice } from "@/lib/offlineScan";
import { withDeadline } from "@/lib/deadline";
import {
  readWindows,
  summarize,
  verdictOf,
  type RenderSummary,
  type Verdict,
} from "@/lib/audit/namOfflineStart";
import "@radix-ui/themes/styles.css";
import { Theme, Container, Heading, Text, Flex, Card, Button, Code } from "@radix-ui/themes";

// Repro for `debug/2026-12-10-nam-offline-export-dry-start/note.md`.
//
// One Tape plays a source through a NeuralAmp device with a model. Each render of it is compared, 100 ms window
// by window, with a render of the same project with the device bypassed: a window equal to the bypassed render
// is one the device passed through, a window far from it one the model processed. Three render shapes, each
// twice: `OfflineEngineRenderer.start` (the SDK's export), `create` + `play` + `step` in one-second chunks, and
// `create` + `play` + one `step` over the whole length.

const RATE = 48000;
const BPM = 120;
const params = new URLSearchParams(location.search);
const SOURCE = params.get("source") === "guitar" ? "guitar" : "synth";
// Dev server only: the file is not in the repository.
const GUITAR_URL = "/debug/ui_public_inputs_Fast%20Thrash%20-%20Guitar.wav";
// The upstream test model, at the commit of SDK 0.1.1.
const MODEL_URL =
  "https://raw.githubusercontent.com/andremichelle/openDAW/340f7218f86ee3b0f48bae63dc0200e4fcc00ffd/packages/studio/core-wasm/test/assets/wavenet.nam";
const SYNTH_SECONDS = 6;
const DEADLINE_MS = 60_000;

/** Plucked sawtooth notes every half second, mono, peaks near -6 dBFS. */
function synthSource(context: AudioContext): AudioBuffer {
  const buffer = context.createBuffer(1, SYNTH_SECONDS * RATE, RATE);
  const data = buffer.getChannelData(0);
  const notes = [82.41, 110, 146.83, 196, 246.94, 329.63];
  for (let index = 0; index < data.length; index++) {
    const t = index / RATE;
    const noteIndex = Math.floor(t / 0.5);
    const local = t - noteIndex * 0.5;
    const frequency = notes[noteIndex % notes.length];
    const phase = (local * frequency) % 1;
    data[index] = 0.5 * (2 * phase - 1) * Math.exp(-local * 4);
  }
  return buffer;
}

async function loadSource(context: AudioContext): Promise<AudioBuffer> {
  if (SOURCE === "synth") return synthSource(context);
  const response = await fetch(GUITAR_URL);
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || type.includes("text/html")) throw new Error(`the guitar file is not served here (${response.status} ${type})`);
  return context.decodeAudioData(await response.arrayBuffer());
}

interface Row {
  arm: string;
  summary: RenderSummary;
  frames: number;
}

type Stage = "loading" | "ready" | "running" | "done" | "error";

const App: React.FC = () => {
  const [status, setStatus] = useState("Loading...");
  const [stage, setStage] = useState<Stage>("loading");
  const [rows, setRows] = useState<Row[]>([]);
  const [verdict, setVerdict] = useState<Verdict | "HUNG" | "THREW" | "">("");
  const [trail, setTrail] = useState<string[]>([]);
  const [envelope, setEnvelope] = useState("");
  const projectRef = useRef<Project | null>(null);
  const deviceRef = useRef<EffectDeviceSchemaBox | null>(null);
  const durationRef = useRef(0);

  const note = (line: string) => {
    console.debug("[nam-offline] " + line);
    setTrail((previous) => [...previous, line]);
  };

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const audioBuffers = new Map<string, AudioBuffer>();
        const { project, audioContext } = await initializeOpenDAW({
          localAudioBuffers: audioBuffers,
          bpm: BPM,
          audioContextSampleRate: RATE,
          onStatusUpdate: setStatus,
        });
        if (!mounted) return;
        setStatus("Loading the source and the model...");
        const buffer = await withDeadline(loadSource(audioContext), DEADLINE_MS, "source");
        const modelResponse = await withDeadline(fetch(MODEL_URL), DEADLINE_MS, "model fetch");
        if (!modelResponse.ok) throw new Error(`model fetch: ${modelResponse.status}`);
        const modelJson = await modelResponse.text();
        if (!modelJson.startsWith("{")) throw new Error("the model is not JSON");
        durationRef.current = buffer.duration;

        const { audioUnitBox, trackBox } = project.editing
          .modify(() => project.api.createInstrument(InstrumentFactories.Tape))
          .unwrap("tape");
        const fileUuid = UUID.generate();
        audioBuffers.set(UUID.toString(fileUuid), buffer);
        const durationPpqn = Math.round(PPQN.secondsToPulses(buffer.duration, BPM));
        const field = audioEffectsFieldOf(project, audioUnitBox);
        const device = project.editing
          .modify(() => {
            const fileBox = AudioFileBox.create(project.boxGraph, fileUuid, (box) => {
              box.fileName.setValue(`${SOURCE}.wav`);
              box.endInSeconds.setValue(buffer.duration);
            });
            const events = ValueEventCollectionBox.create(project.boxGraph, UUID.generate());
            AudioRegionBox.create(project.boxGraph, UUID.generate(), (box) => {
              box.regions.refer(trackBox.regions);
              box.file.refer(fileBox);
              box.events.refer(events.owners);
              box.position.setValue(0);
              box.duration.setValue(durationPpqn);
              box.loopOffset.setValue(0);
              box.loopDuration.setValue(durationPpqn);
            });
            project.timelineBox.loopArea.enabled.setValue(false);
            const box = project.api.insertEffect(field, EffectFactories.AudioNamed.NeuralAmp) as EffectDeviceSchemaBox;
            const modelBox = NeuralAmpModelBox.create(project.boxGraph, UUID.generate(), (model) => {
              model.label.setValue("wavenet");
              model.model.setValue(modelJson);
            });
            DeviceFields.typed(box, "model", PointerField).refer(modelBox);
            return box;
          })
          .unwrap("NeuralAmp");
        const master = project.rootBoxAdapter.audioUnits.adapters().find((unit) => unit.isOutput);
        if (master === undefined) throw new Error("the project has no master unit");
        const removed = removeMasterMaximizer(project.editing, master.audioEffects.unwrap("no master chain").adapters());
        if (removed !== 1) throw new Error(`expected one Maximizer on the master, removed ${removed}`);
        projectRef.current = project;
        deviceRef.current = device;
        setStage("ready");
        setStatus(`Ready: ${SOURCE} source, ${buffer.duration.toFixed(2)} s, model wavenet.nam`);
      } catch (error) {
        console.error("init failed: " + String(error));
        if (mounted) {
          setStage("error");
          setStatus("Error: " + String(error));
        }
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const run = useCallback(async () => {
    const project = projectRef.current;
    const device = deviceRef.current;
    if (project === null || device === null) return;
    setStage("running");
    setRows([]);
    setTrail([]);
    setVerdict("");
    const seconds = durationRef.current;
    const frames = Math.ceil(seconds * RATE);
    const collected: Row[] = [];
    try {
      note("bypassed reference: device disabled on a copy, one step");
      const deviceUuid = device.address.uuid;
      const bypassed = (
        await renderOfflineSlice(project, 0, seconds, RATE, {
          mutateCopy: (copy) =>
            copy.editing.modify(() => {
              const box = copy.boxGraph.findBox(deviceUuid).unwrap("the device in the copy") as EffectDeviceSchemaBox;
              box.enabled.setValue(false);
            }),
        })
      ).channels[0];

      const add = (arm: string, left: Float32Array) => {
        const summary = summarize(readWindows(left, bypassed, RATE));
        const row = { arm, summary, frames: left.length };
        collected.push(row);
        setRows([...collected]);
        note(`${arm}: ${summary.shape}, first processed window at ${summary.firstWetSec ?? "none"} s`);
      };

      for (const pass of [1, 2]) {
        note(`start (export), pass ${pass}`);
        const exportCopy = project.copy();
        const exported = await withDeadline(
          OfflineEngineRenderer.start(exportCopy, Option.None, new DefaultObservableValue(0), undefined, RATE),
          DEADLINE_MS,
          "OfflineEngineRenderer.start",
        ).finally(() => exportCopy.terminate());
        add(`start, pass ${pass}`, exported.frames[0]);

        note(`one-second steps, pass ${pass}`);
        const chunked = await withDeadline(
          (async () => {
            const copy = project.copy();
            try {
              const renderer = await OfflineEngineRenderer.create(copy, Option.None, RATE);
              try {
                await renderer.waitForLoading();
                renderer.setPosition(0);
                await renderer.play();
                const out = new Float32Array(frames);
                for (let done = 0; done < frames; done += RATE) {
                  const channels = await renderer.step(Math.min(RATE, frames - done));
                  out.set(channels[0], done);
                }
                return out;
              } finally {
                renderer.stop();
                renderer.terminate();
              }
            } finally {
              copy.terminate();
            }
          })(),
          DEADLINE_MS,
          "one-second steps",
        );
        add(`1 s steps, pass ${pass}`, chunked);

        note(`one step, pass ${pass}`);
        const single = (await renderOfflineSlice(project, 0, seconds, RATE)).channels[0];
        add(`one step, pass ${pass}`, single);
      }
      const result = verdictOf(collected.map((row) => row.summary));
      setVerdict(result);
      setEnvelope(
        JSON.stringify(
          {
            page: "nam-offline-export",
            source: SOURCE,
            seconds,
            rate: RATE,
            userAgent: navigator.userAgent,
            verdict: result,
            rows: collected.map((row) => ({ arm: row.arm, frames: row.frames, ...row.summary })),
          },
          null,
          2,
        ),
      );
      setStage("done");
    } catch (error) {
      console.error("run failed: " + String(error));
      note("failed: " + String(error));
      setVerdict(String(error).includes("deadline") ? "HUNG" : "THREW");
      setStage("done");
    }
  }, []);

  return (
    <Theme appearance="dark" accentColor="amber">
      <GitHubCorner />
      <Container size="3" px="4" py="6">
        <Flex direction="column" gap="4">
          <BackLink />
          <Heading size="7">NeuralAmp in an offline render</Heading>
          <DebugLinkBar
            links={[
              {
                label: "note",
                kind: "note",
                href: "https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-10-nam-offline-export-dry-start/note.md",
              },
            ]}
          />
          <Text size="2" color="gray">
            A Tape plays through a NeuralAmp device with a model. Each render is compared, 100 ms window by window,
            with a render of the same project with the device bypassed. "dry" windows equal the bypassed render (the
            device passed through); "processed" windows are at least 20 dB away from it. Source: <Code>{SOURCE}</Code>{" "}
            (<Code>?source=guitar</Code> on the dev server for a local file). Silent; offline only.
          </Text>
          <Text size="2">{status}</Text>
          <div id="audit-state" data-audit-state={stage} />
          <Button onClick={run} disabled={stage !== "ready"} style={{ alignSelf: "flex-start" }}>
            Run
          </Button>
          <Card>
            <table style={{ width: "100%", fontSize: 13, borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ textAlign: "left" }}>
                  <th>Render</th>
                  <th>Shape</th>
                  <th>Passed through before the first processed window</th>
                  <th>dry / processed / unclear windows</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.arm} data-arm={row.arm} data-shape={row.summary.shape} data-dry-seconds={row.summary.drySeconds.toFixed(2)}>
                    <td>{row.arm}</td>
                    <td>{row.summary.shape}</td>
                    <td>{row.summary.drySeconds.toFixed(2)} s</td>
                    <td>
                      {row.summary.dryWindows} / {row.summary.wetWindows} / {row.summary.unclearWindows}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <div id="verdict" data-verdict={verdict}>
            <Text size="4" weight="bold">
              {verdict === "" ? "" : `Verdict: ${verdict}`}
            </Text>
          </div>
          <Text size="1" color="gray" asChild>
            <pre style={{ whiteSpace: "pre-wrap" }}>{trail.join("\n")}</pre>
          </Text>
          {envelope !== "" && (
            <Text size="1" asChild>
              <pre id="envelope" style={{ whiteSpace: "pre-wrap" }}>{envelope}</pre>
            </Text>
          )}
        </Flex>
      </Container>
    </Theme>
  );
};

createRoot(document.getElementById("root")!).render(<App />);
