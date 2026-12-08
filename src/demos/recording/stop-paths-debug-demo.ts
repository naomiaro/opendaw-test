// Does stopping the transport right after (or instead of) stopRecording() lose a take? Records 1.5 s of a synthetic
// 440 Hz input on one Tape, stops one way, then waits for the take's loader and reads its audio.
// Rows: ?stop=pause (stopRecording only) · ?stop=then-reset (stopRecording, then stop(true) at once, what the SDK's
// restartRecording does) · ?stop=reset (stop(true) alone) · ?stop=all (the three in turn, each on a fresh Tape).
// A row reads "kept" when the take is loaded, ~1.5 s long and carries the tone; "lost" when its loader errors, times
// out or the take is missing. Real click on Run (autoplay). Boots with the opendaw skill's templates only.
import { UUID } from "@opendaw/lib-std";
import { InstrumentFactories, SampleLoader } from "@opendaw/studio-adapters";
import { AudioRegionBox } from "@opendaw/studio-boxes";
import type { CaptureAudio } from "@opendaw/studio-core";
import WorkersUrl from "@opendaw/studio-core/workers-main.js?worker&url";
import WorkletsUrl from "@opendaw/studio-core/processors.js?url";
import WasmProcessorUrl from "@opendaw/studio-core-wasm/wasm-processor.js?url";
import WasmOfflineWorkerUrl from "@opendaw/studio-core-wasm/wasm-offline-worker.js?worker&url";
import { createProject } from "../../../plugins/opendaw/skills/opendaw/templates/bootstrap";
import { installRuntimeNotifier } from "../../../plugins/opendaw/skills/opendaw/templates/runtimeNotifier";

type Mode = "pause" | "then-reset" | "reset";
const MODES: readonly Mode[] = ["pause", "then-reset", "reset"];
const RECORD_MS = 1500;

const state = document.getElementById("audit-state")!;
const out = document.getElementById("out")!;
const log = (line: string) => { out.textContent += line + "\n"; };
const setState = (value: string) => { state.dataset.auditState = value; state.textContent = value; };
const param = new URLSearchParams(location.search).get("stop") ?? "all";
const modes: readonly Mode[] = param === "all" ? MODES : MODES.filter(m => m === param);
if (modes.length === 0) throw new Error(`unknown ?stop=${param}`);

installRuntimeNotifier(window);
setState("booting");
const { project, audioContext } = await createProject({
  urls: { workers: WorkersUrl, worklets: WorkletsUrl, wasmProcessor: WasmProcessorUrl, wasmOfflineWorker: WasmOfflineWorkerUrl, wasmBase: "/wasm-engine" },
  bpm: 120,
});
// Synthetic input: every getUserMedia call gets a stream of a 440 Hz tone at 0.5 from this context.
const tone = audioContext.createOscillator();
const toneGain = audioContext.createGain();
toneGain.gain.value = 0.5;
const streamOut = audioContext.createMediaStreamDestination();
tone.connect(toneGain).connect(streamOut);
tone.start();
navigator.mediaDevices.getUserMedia = async () => streamOut.stream.clone();
project.engine.preferences.settings.metronome.enabled = false;
setState("ready");

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const addTape = (): CaptureAudio => {
  const { audioUnitBox } = project.editing.modify(() => project.api.createInstrument(InstrumentFactories.Tape)).unwrap();
  return project.captureDevices.audio(audioUnitBox.address.uuid).unwrap("no capture");
};

const settled = (loader: SampleLoader, ms: number): Promise<string> => {
  const { type } = loader.state;
  if (type === "loaded" || type === "error") return Promise.resolve(type);
  return Promise.race([
    SampleLoader.loaded(loader).then(() => "loaded", () => "error"),
    sleep(ms).then(() => "timeout"),
  ]);
};

async function row(mode: Mode, capture: CaptureAudio): Promise<string> {
  capture.armed.setValue(true);
  await sleep(500);
  if (!capture.armed.getValue()) return "no-input";
  project.engine.setPosition(0);
  project.startRecording(false);
  const startBy = performance.now() + 5000;
  while (!project.engine.isRecording.getValue() && performance.now() < startBy) await sleep(20);
  if (!project.engine.isRecording.getValue()) return "did-not-start";
  await sleep(RECORD_MS);
  const regions = capture.recordedRegions().filter((b): b is AudioRegionBox => b instanceof AudioRegionBox);
  const loaders = regions.flatMap(box => box.file.targetVertex.match({
    none: () => [], some: v => [project.sampleManager.getOrCreate(v.box.address.uuid)],
  }));
  if (mode === "pause") project.stopRecording();
  else if (mode === "then-reset") { project.stopRecording(); project.engine.stop(true); }
  else project.engine.stop(true);
  const unique = [...new Map(loaders.map(l => [UUID.toString(l.uuid), l])).values()];
  if (unique.length === 0) return "lost (no take)";
  const results: string[] = [];
  for (const loader of unique) {
    const outcome = await settled(loader, 15_000);
    if (outcome !== "loaded") { results.push(`lost (${outcome})`); continue; }
    const data = loader.data.unwrap("loaded without data");
    const seconds = data.numberOfFrames / data.sampleRate;
    const ch = data.frames[0];
    let peak = 0;
    for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
    const kept = seconds > 1.3 && seconds < 1.8 && peak > 0.3;
    results.push(`${kept ? "kept" : "investigate"} (${seconds.toFixed(3)} s, peak ${peak.toFixed(3)})`);
  }
  const stillPresent = regions.every(box => project.boxGraph.findBox(box.address.uuid).nonEmpty());
  return `${results.join(", ")}; takes ${unique.length}; regions present ${stillPresent}`;
}

document.getElementById("run")!.addEventListener("click", async () => {
  setState("running");
  if (audioContext.state !== "running") await audioContext.resume();
  const verdicts: Record<string, string> = {};
  for (const mode of modes) {
    const capture = addTape();
    const verdict = await row(mode, capture);
    capture.armed.setValue(false);
    verdicts[mode] = verdict;
    log(`${mode}: ${verdict}`);
    project.engine.stop(true);
    await sleep(500);
  }
  state.dataset.verdicts = JSON.stringify(verdicts);
  setState("done");
});
