// Boots openDAW with nothing but the opendaw skill's templates (plugins/opendaw/skills/opendaw/templates), plays a
// Vaporisateur arpeggio and reads the engine's output. Proves the templates work as shipped: if this page reads
// PASS, an app that copies bootstrap.ts + runtimeNotifier.ts and serves the five URLs boots and is audible.
// A real click on Run is needed (autoplay policy). `?frames=off` is the negative control for the template's
// AnimationFrame.start: the frame loop is stopped before Play, and the page expects audible output with a FROZEN
// main-thread view (isPlaying false, position not moving), which is what an app that never starts it gets.
import { AnimationFrame } from "@opendaw/lib-dom";
import { PPQN } from "@opendaw/lib-dsp";
import { InstrumentFactories } from "@opendaw/studio-adapters";
import WorkersUrl from "@opendaw/studio-core/workers-main.js?worker&url";
import WorkletsUrl from "@opendaw/studio-core/processors.js?url";
import WasmProcessorUrl from "@opendaw/studio-core-wasm/wasm-processor.js?url";
import WasmOfflineWorkerUrl from "@opendaw/studio-core-wasm/wasm-offline-worker.js?worker&url";
import { createProject, play } from "../../../plugins/opendaw/skills/opendaw/templates/bootstrap";
import { installRuntimeNotifier } from "../../../plugins/opendaw/skills/opendaw/templates/runtimeNotifier";

const state = document.getElementById("audit-state")!;
const out = document.getElementById("out")!;
const log = (line: string) => { out.textContent += line + "\n"; };
const setState = (value: string) => { state.dataset.auditState = value; state.textContent = value; };

installRuntimeNotifier(window);
setState("booting");
const { project, audioContext, engineNode } = await createProject({
  // This site serves @opendaw/studio-core-wasm/dist/wasm/** at /wasm-engine/wasm/** (dev middleware + build emit).
  urls: { workers: WorkersUrl, worklets: WorkletsUrl, wasmProcessor: WasmProcessorUrl, wasmOfflineWorker: WasmOfflineWorkerUrl, wasmBase: "/wasm-engine" },
  bpm: 120,
});
log(`booted: rate ${audioContext.sampleRate}, context ${audioContext.state}`);

project.editing.modify(() => {
  const { trackBox } = project.api.createInstrument(InstrumentFactories.Vaporisateur);
  const region = project.api.createNoteRegion({ trackBox, position: 0, duration: PPQN.Bar * 2, loopDuration: PPQN.Bar, name: "arp" });
  [60, 64, 67, 72].forEach((pitch, index) =>
    project.api.createNoteEvent({ owner: region, position: index * PPQN.Quarter, duration: PPQN.Quarter, pitch, velocity: 0.8 }));
});

const analyser = audioContext.createAnalyser();
analyser.fftSize = 2048;
engineNode.connect(analyser, 0);
const rms = () => {
  const data = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(data);
  return Math.sqrt(data.reduce((sum, x) => sum + x * x, 0) / data.length);
};
setState("ready");

document.getElementById("run")!.addEventListener("click", async () => {
  setState("running");
  const framesOff = new URLSearchParams(location.search).get("frames") === "off";
  if (framesOff) AnimationFrame.stop();
  const before = project.engine.position.getValue();
  await play(project, audioContext);
  let peak = 0;
  const end = performance.now() + 1500;
  while (performance.now() < end) {
    peak = Math.max(peak, rms());
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const playing = project.engine.isPlaying.getValue();
  const position = project.engine.position.getValue();
  project.engine.stop(true);
  const audible = peak > 0.01;
  const viewLive = playing && position > before;
  log(`output peak rms ${peak.toFixed(4)} (${audible ? "audible" : "SILENT"})`);
  log(`main-thread view: isPlaying ${playing}, position ${before} -> ${position.toFixed(0)} (${viewLive ? "live" : "FROZEN"})`);
  const verdict = framesOff
    ? (audible && !viewLive ? "PASS (control: no frame loop, view frozen, audio plays)" : "FAIL (control)")
    : (audible && viewLive ? "PASS" : "FAIL");
  state.dataset.verdict = verdict;
  log(verdict);
  setState("done");
});
