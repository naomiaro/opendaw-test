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
  strongestCorrelation,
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
// twice: `OfflineEngineRenderer.start` (the SDK's export), `#renderFrames`' sequence then `step` in one-second
// chunks, and `renderOfflineSlice` (one `step` over the whole length).

const RATE = 48000;
const BPM = 120;
const params = new URLSearchParams(location.search);
const SOURCE = params.get("source") === "synth" ? "synth" : "guitar";
// A mono 24-bit 48 kHz guitar take, 17.75 s.
const GUITAR_URL = "/audio/FastThrashGuitar.wav";
// The upstream test model, at the commit of SDK 0.1.1.
const MODEL_URL =
  "https://raw.githubusercontent.com/andremichelle/openDAW/340f7218f86ee3b0f48bae63dc0200e4fcc00ffd/packages/studio/core-wasm/test/assets/wavenet.nam";
const SYNTH_SECONDS = 6;
// `?deadlineMs=` shortens every deadline, to check that a timeout reads HUNG.
const DEADLINE_MS = Number(params.get("deadlineMs") ?? 60_000);
/** How long the control's warm-up may step before the page gives up on it (INCONCLUSIVE, not HUNG). */
const WARM_UP_BUDGET_MS = 60_000;
const CONTROL_ARM = "warmed renderer (control)";

/** A control that does not hold: the page cannot judge, which is not an SDK failure. */
class ControlProblem extends Error {}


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
        const modelJson = await withDeadline(modelResponse.text(), DEADLINE_MS, "model body");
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
    const failures: string[] = [];
    // withDeadline rejects with "<label> timed out after <n>s".
    const failureVerdict = (): "HUNG" | "THREW" => (failures.some((failure) => failure.includes("timed out")) ? "HUNG" : "THREW");
    const publish = (finalVerdict: string, controlProblem: string | null = null) =>
      setEnvelope(
        JSON.stringify(
          {
            page: "nam-offline-export",
            source: SOURCE,
            seconds,
            rate: RATE,
            userAgent: navigator.userAgent,
            verdict: finalVerdict,
            verdictOfCompletedRows: verdictOf(collected.map((row) => row.summary)),
            failures,
            controlProblem,
            rows: collected.map((row) => ({ arm: row.arm, frames: row.frames, ...row.summary })),
          },
          null,
          2,
        ),
      );

    note("bypassed reference: device disabled on a copy, one step");
    const deviceUuid = device.address.uuid;
    let bypassed: Float32Array;
    try {
      bypassed = (
        await renderOfflineSlice(project, 0, seconds, RATE, {
          mutateCopy: (copy) =>
            copy.editing.modify(() => {
              const box = copy.boxGraph.findBox(deviceUuid).unwrap("the device in the copy") as EffectDeviceSchemaBox;
              box.enabled.setValue(false);
            }),
        })
      ).channels[0];
    } catch (error) {
      failures.push("reference: " + String(error));
      note("failed: " + String(error));
      const result = failureVerdict();
      setVerdict(result);
      publish(result);
      setStage("done");
      return;
    }

    // `start` on a copy (it refuses the live project), aborted and the copy dropped when its deadline passes.
    const renderStart = async (): Promise<Float32Array> => {
      const copy = project.copy();
      const abort = new AbortController();
      try {
        const audio = await withDeadline(
          OfflineEngineRenderer.start(copy, Option.None, new DefaultObservableValue(0), abort.signal, RATE),
          DEADLINE_MS,
          "OfflineEngineRenderer.start",
        );
        return audio.frames[0];
      } catch (error) {
        abort.abort();
        throw error;
      } finally {
        copy.terminate();
      }
    };

    // The sequence `#renderFrames` runs (waitForLoading, setPosition, play, waitForLoading), then one-second steps.
    const renderSteps = async (): Promise<Float32Array> => {
      const copy = project.copy();
      let renderer: OfflineEngineRenderer | null = null;
      try {
        renderer = await withDeadline(OfflineEngineRenderer.create(copy, Option.None, RATE), DEADLINE_MS, "create");
        const live = renderer;
        return await withDeadline(
          (async () => {
            await live.waitForLoading();
            live.setPosition(0);
            await live.play();
            await live.waitForLoading();
            const out = new Float32Array(frames);
            for (let done = 0; done < frames; done += RATE) {
              const channels = await live.step(Math.min(RATE, frames - done));
              out.set(channels[0], done);
            }
            return out;
          })(),
          DEADLINE_MS,
          "one-second steps",
        );
      } finally {
        if (renderer !== null) {
          try { renderer.stop(); } catch (error) { console.error("renderer.stop() failed: " + String(error)); }
          try { renderer.terminate(); } catch (error) { console.error("renderer.terminate() failed: " + String(error)); }
        }
        copy.terminate();
      }
    };

    // renderOfflineSlice: create, setPosition, play, waitForLoading, one step (deadlines and cleanup inside).
    const renderOneStep = async (): Promise<Float32Array> => (await renderOfflineSlice(project, 0, seconds, RATE)).channels[0];

    // The control: one renderer steps through the source (from 0 again at its end) until a one-second chunk reads
    // processed, so the NAM module has landed in its worker; then the same renderer renders the whole source again
    // from 0. That pass must be processed throughout: the model runs offline once loaded, whatever the load takes.
    const renderWarmed = async (): Promise<Float32Array> => {
      const copy = project.copy();
      let renderer: OfflineEngineRenderer | null = null;
      try {
        renderer = await withDeadline(OfflineEngineRenderer.create(copy, Option.None, RATE), DEADLINE_MS, "create");
        const live = renderer;
        await withDeadline(
          (async () => {
            await live.waitForLoading();
            live.setPosition(0);
            await live.play();
            await live.waitForLoading();
          })(),
          DEADLINE_MS,
          "warmed renderer: loading",
        );
        // The warm-up has a budget of its own: a model that never loads is a measurement problem, not a hang.
        const warmUpStart = performance.now();
        let offset = 0;
        let warmed = false;
        while (!warmed) {
          if (performance.now() - warmUpStart > WARM_UP_BUDGET_MS) {
            throw new ControlProblem(`the warm-up read no processed window in ${WARM_UP_BUDGET_MS / 1000} s`);
          }
          const length = Math.min(RATE, frames - offset);
          const channels = await withDeadline(live.step(length), DEADLINE_MS, "warmed renderer: warm-up step");
          warmed = summarize(readWindows(channels[0], bypassed.subarray(offset, offset + length), RATE)).wetWindows > 0;
          if (warmed) {
            note(`warm-up: first processed chunk ${(offset / RATE).toFixed(2)}-${((offset + length) / RATE).toFixed(2)} s of the pass, ` +
              `${((performance.now() - warmUpStart) / 1000).toFixed(1)} s after the warm-up began`);
          }
          offset += length;
          if (offset >= frames) {
            live.setPosition(0);
            offset = 0;
          }
        }
        live.setPosition(0);
        const out = new Float32Array(frames);
        for (let done = 0; done < frames; done += RATE) {
          const channels = await withDeadline(live.step(Math.min(RATE, frames - done)), DEADLINE_MS, "warmed renderer: pass");
          out.set(channels[0], done);
        }
        // A dry signal off by some frames would also read far from the reference. Processed output does not
        // correlate with the dry input; a shifted copy of it does.
        const shift = strongestCorrelation(out, bypassed, 256, 2 * RATE);
        note(`control: strongest correlation with the reference ${shift.correlation.toFixed(3)} at lag ${shift.lag}`);
        if (Math.abs(shift.correlation) >= 0.99) {
          throw new ControlProblem(`the control pass is the reference shifted by ${shift.lag} frames, not processed`);
        }
        return out;
      } finally {
        if (renderer !== null) {
          try { renderer.stop(); } catch (error) { console.error("renderer.stop() failed: " + String(error)); }
          try { renderer.terminate(); } catch (error) { console.error("renderer.terminate() failed: " + String(error)); }
        }
        copy.terminate();
      }
    };

    const arms: Array<[string, () => Promise<Float32Array>]> = [];
    for (const pass of [1, 2]) {
      arms.push([`start, pass ${pass}`, renderStart], [`1 s steps, pass ${pass}`, renderSteps], [`one step, pass ${pass}`, renderOneStep]);
    }
    // Last, so its warm-up cannot shorten the dry stretch of the renders it is compared with.
    arms.push([CONTROL_ARM, renderWarmed]);
    let controlProblem: string | null = null;
    // Each arm settles its row before the next starts: a later failure keeps the rows already read.
    for (const [arm, render] of arms) {
      note(arm);
      try {
        const left = await render();
        const summary = summarize(readWindows(left, bypassed, RATE));
        collected.push({ arm, summary, frames: left.length });
        setRows([...collected]);
        note(`${arm}: ${summary.shape}, first processed window at ${summary.firstWetSec ?? "none"} s`);
      } catch (error) {
        console.error(arm + " failed: " + String(error));
        note(`${arm} failed: ${String(error)}`);
        if (error instanceof ControlProblem) controlProblem = error.message;
        else failures.push(`${arm}: ${String(error)}`);
      }
    }
    const control = collected.find((row) => row.arm === CONTROL_ARM);
    if (controlProblem === null && control?.summary.shape !== "wet-throughout") {
      controlProblem = `the control pass read ${control?.summary.shape ?? "nothing"}, not processed throughout`;
    }
    if (controlProblem !== null) note("control: " + controlProblem);
    // A failed render is HUNG or THREW; a control that does not hold leaves the page unable to judge.
    const result =
      failures.length > 0 ? failureVerdict()
        : controlProblem !== null ? "INCONCLUSIVE"
          : verdictOf(collected.map((row) => row.summary));
    setVerdict(result);
    publish(result, controlProblem);
    setStage("done");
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
              { label: "Upstream: openDAW#605", href: "https://github.com/andremichelle/openDAW/issues/605", kind: "note" },
            ]}
          />
          <Text size="2" color="gray">
            A Tape plays through a NeuralAmp device with a model. Each render is compared, 100 ms window by window,
            with a render of the same project with the device bypassed. "dry" windows equal the bypassed render (the
            device passed through); "processed" windows are at least 20 dB away from it. Source: <Code>{SOURCE}</Code>{" "}
            (<Code>?source=synth</Code> for 6 s of synthetic plucks). The control renders the source again on a renderer whose
            model has loaded; it must read processed throughout. Silent; offline only.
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
