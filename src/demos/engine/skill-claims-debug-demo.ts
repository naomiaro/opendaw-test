// Measures openDAW SDK behaviour claims that rested on reading the source (debug/2026-12-08-skill-claims/note.md).
// `?row=<id>|all`. Each row self-classifies as holds / refuted / inconclusive and prints the figures behind it.
// A real click on Run is needed (autoplay policy). Boots with the opendaw skill's templates only; the microphone is
// a synthetic 440 Hz tone (getUserMedia replaced). Offline rows render `project.copy()` through
// OfflineEngineRenderer with the master Maximizer removed and every other unit muted.
import { Address } from "@opendaw/lib-box";
import { Interpolation, PPQN } from "@opendaw/lib-dsp";
import { asInstanceOf, Errors, Option, RuntimeNotifier, UUID } from "@opendaw/lib-std";
import {
  AudioUnitBoxAdapter, InstrumentFactories, SampleLoader, ScriptCompiler, StepsModulatorBoxAdapter, TrackType,
  ValueRegionBoxAdapter, type Sample,
} from "@opendaw/studio-adapters";
import {
  ApparatDeviceBox, AudioFileBox, AudioTimeStretchBox, AudioUnitBox, LfoModulatorBox, MaximizerDeviceBox, StepsModulatorBox,
  NeonDeviceBox, TransientMarkerBox, WerkstattDeviceBox, WerkstattParameterBox,
} from "@opendaw/studio-boxes";
import {
  AudioContentFactory, EffectFactories, MidiDevices, OfflineEngineRenderer, SampleStorage, type CaptureAudio, type Project,
} from "@opendaw/studio-core";
import WorkersUrl from "@opendaw/studio-core/workers-main.js?worker&url";
import WorkletsUrl from "@opendaw/studio-core/processors.js?url";
import WasmProcessorUrl from "@opendaw/studio-core-wasm/wasm-processor.js?url";
import WasmOfflineWorkerUrl from "@opendaw/studio-core-wasm/wasm-offline-worker.js?worker&url";
import { createProject, sampleProviderFromBuffers } from "../../../plugins/opendaw/skills/opendaw/templates/bootstrap";
import { installRuntimeNotifier } from "../../../plugins/opendaw/skills/opendaw/templates/runtimeNotifier";

type Verdict = "holds" | "refuted" | "inconclusive";
type RowResult = { verdict: Verdict; figures: string };
type Row = { id: string; run: () => Promise<RowResult> };

const state = document.getElementById("audit-state")!;
const out = document.getElementById("out")!;
const log = (line: string) => { out.textContent += line + "\n"; };
const setState = (value: string) => { state.dataset.auditState = value; state.textContent = value; };
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const withDeadline = <T>(work: Promise<T>, ms: number, what: string) =>
  Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what}: no answer in ${ms} ms`)), ms))]);
const f3 = (x: number) => x.toFixed(3);

installRuntimeNotifier(window);
setState("booting");
const buffers = new Map<string, AudioBuffer>();
const { project, audioContext, engineNode } = await createProject({
  urls: { workers: WorkersUrl, worklets: WorkletsUrl, wasmProcessor: WasmProcessorUrl, wasmOfflineWorker: WasmOfflineWorkerUrl, wasmBase: "/wasm-engine" },
  samples: sampleProviderFromBuffers(buffers),
  bpm: 120,
});
const rate = audioContext.sampleRate;

// Synthetic input: every getUserMedia call gets a fresh clone of a 440 Hz tone at 0.5 from this context.
const tone = audioContext.createOscillator();
const toneGain = audioContext.createGain();
toneGain.gain.value = 0.5;
const streamOut = audioContext.createMediaStreamDestination();
tone.connect(toneGain).connect(streamOut);
tone.start();
const fakeGetUserMedia = async () => streamOut.stream.clone();
navigator.mediaDevices.getUserMedia = fakeGetUserMedia;
project.engine.preferences.settings.metronome.enabled = false;

const analyser = audioContext.createAnalyser();
analyser.fftSize = 2048;
engineNode.connect(analyser, 0);
const liveRms = () => {
  const data = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(data);
  return Math.sqrt(data.reduce((sum, x) => sum + x * x, 0) / data.length);
};
const peakLiveRms = async (ms: number) => {
  let peak = 0;
  const end = performance.now() + ms;
  while (performance.now() < end) { peak = Math.max(peak, liveRms()); await sleep(40); }
  return peak;
};

let transportEverStarted = false;
project.engine.isPlaying.catchupAndSubscribe(owner => { if (owner.getValue()) transportEverStarted = true; });
setState("ready");

// ---------- helpers ----------

const created: AudioUnitBox[] = [];
const addInstrument = (kind: "Tape" | "Vaporisateur" | "Neon" | "Apparat") => {
  // every one of these four takes no attachment; the instrument box is narrowed where it is used (Apparat)
  const factory = InstrumentFactories.Named[kind] as typeof InstrumentFactories.Tape;
  const product = project.editing.modify(() => project.api.createInstrument(factory)).unwrap("no instrument");
  created.push(product.audioUnitBox);
  return product;
};
const cleanup = () => {
  project.captureDevices.filterArmed().forEach(capture => capture.armed.setValue(false));
  const units = created.splice(0).filter(box => box.isAttached());
  try {
    project.editing.modify(() => units.forEach(box => box.delete()));
  } catch (error) {
    console.warn(`cleanup delete failed: ${String(error)}; muting instead`);
    project.editing.modify(() => units.filter(box => box.isAttached()).forEach(box => box.mute.setValue(true)));
  }
};
const volumeOf = (unit: AudioUnitBox) => project.boxAdapters.adapterFor(unit, AudioUnitBoxAdapter).namedParameter.volume;

const makeTone = (seconds: number, hz: number, amplitude: number): AudioBuffer => {
  const buffer = audioContext.createBuffer(2, Math.round(seconds * rate), rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) data[i] = amplitude * Math.sin(2 * Math.PI * hz * i / rate);
  }
  return buffer;
};
/** Registers the buffer with the sample provider and creates its AudioFileBox (call inside a transaction). */
const fileFor = (buffer: AudioBuffer, name: string): { box: AudioFileBox; sample: Sample } => {
  const uuid = UUID.generate();
  buffers.set(UUID.toString(uuid), buffer);
  const box = AudioFileBox.create(project.boxGraph, uuid, file => {
    file.fileName.setValue(name);
    file.endInSeconds.setValue(buffer.duration);
  });
  const sample: Sample = { uuid: UUID.toString(uuid), name, bpm: 120, duration: buffer.duration, sample_rate: buffer.sampleRate, origin: "import" };
  return { box, sample };
};

const removeMasterMaximizer = (copy: Project): number => {
  const master = copy.rootBoxAdapter.audioUnits.adapters().find(unit => unit.isOutput);
  if (master === undefined) throw new Error("no output unit");
  const maximizers = master.audioEffects.unwrap("output hosts no audio effects").adapters()
    .map(effect => effect.box)
    .filter((box): box is MaximizerDeviceBox => box instanceof MaximizerDeviceBox);
  copy.editing.modify(() => maximizers.forEach(box => box.delete()));
  return maximizers.length;
};
/** Renders `frames` from `start` (default 0) on a copy with only `keep` audible and no master Maximizer. */
const renderOnly = async (keep: AudioUnitBox, frames: number, mutate?: (copy: Project) => void, start: number = 0): Promise<Float32Array[]> => {
  const copy = project.copy();
  try {
    copy.editing.modify(() => {
      copy.timelineBox.loopArea.enabled.setValue(false);
      copy.rootBoxAdapter.audioUnits.adapters()
        .filter(unit => !unit.isOutput && !UUID.equals(unit.box.address.uuid, keep.address.uuid))
        .forEach(unit => unit.box.mute.setValue(true));
    });
    if (removeMasterMaximizer(copy) !== 1) throw new Error("expected one master Maximizer");
    mutate?.(copy);
    const renderer = await OfflineEngineRenderer.create(copy, Option.None, rate);
    try {
      renderer.setPosition(start);
      await withDeadline(renderer.play().then(() => renderer.waitForLoading()), 30_000, "loading");
      const channels = await withDeadline(renderer.step(frames), 30_000, "step");
      if (channels.length !== renderer.numberOfChannels || channels[0].length !== frames) throw new Error("bad render shape");
      return channels;
    } finally { renderer.stop(); renderer.terminate(); }
  } finally { copy.terminate(); }
};
const rmsOf = (x: Float32Array, from: number, to: number) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += x[i] * x[i];
  return Math.sqrt(sum / Math.max(1, to - from));
};
/** Fundamental by normalised autocorrelation over a steady window: first local maximum above 0.85 of the best. */
const fundamental = (x: Float32Array, from: number, length: number): { hz: number; strength: number } => {
  const minLag = Math.floor(rate / 1000), maxLag = Math.ceil(rate / 60);
  const r = new Float64Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag + 1; lag++) {
    let xy = 0, xx = 0, yy = 0;
    for (let i = 0; i < length; i++) {
      const a = x[from + i], b = x[from + i + lag];
      xy += a * b; xx += a * a; yy += b * b;
    }
    r[lag] = xy / Math.sqrt(xx * yy || 1);
  }
  let best = 0;
  for (let lag = minLag + 1; lag <= maxLag; lag++) best = Math.max(best, r[lag]);
  for (let lag = minLag + 1; lag <= maxLag; lag++) {
    if (r[lag] >= 0.85 * best && r[lag] >= r[lag - 1] && r[lag] >= r[lag + 1]) {
      const a = r[lag - 1], b = r[lag], c = r[lag + 1];
      const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
      return { hz: rate / (lag + shift), strength: b };
    }
  }
  return { hz: NaN, strength: best };
};

const noticeBars = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>("[role=status],[role=alertdialog]"));
const dismissBars = () => noticeBars().forEach(bar => bar.querySelector<HTMLButtonElement>("button:last-of-type")?.click());

const settled = (loader: SampleLoader, ms: number): Promise<string> => {
  const { type } = loader.state;
  if (type === "loaded" || type === "error") return Promise.resolve(type);
  return Promise.race([
    SampleLoader.loaded(loader).then(() => "loaded", () => "error"),
    sleep(ms).then(() => "timeout"),
  ]);
};

// ---------- rows ----------

/** 10. Modulators run on the free-running clock before the first Play, and not while the context is suspended. */
async function modulationBeforePlay(): Promise<RowResult> {
  const startedBefore = transportEverStarted;
  const { audioUnitBox } = addInstrument("Vaporisateur");
  const volume = volumeOf(audioUnitBox);
  project.editing.modify(() => {
    volume.setUnitValue(0.5);
    const lfo = asInstanceOf(project.api.modulation.createLfo("probe"), LfoModulatorBox);
    lfo.bipolar.setValue(true);
    lfo.rateSync.setValue(6); // 1/4 note: 0.5 s at 120 bpm
    project.api.modulation.assign(lfo, volume.modulationTarget, 0.4);
  });
  const range = async (ms: number) => {
    let min = Infinity, max = -Infinity;
    const end = performance.now() + ms;
    while (performance.now() < end) {
      const v = volume.getControlledUnitValue();
      min = Math.min(min, v); max = Math.max(max, v);
      await sleep(15);
    }
    return { min, max, span: max - min };
  };
  await sleep(300);
  const running = await range(2000);
  const playingFlag = project.engine.isPlaying.getValue();
  await audioContext.suspend();
  await sleep(200);
  const suspended = await range(1000);
  const suspendedState = audioContext.state;
  await audioContext.resume();
  project.engine.play();
  const control = await range(1000);
  project.engine.stop(true);
  await sleep(300);
  const figures = `transport started before row: ${startedBefore}, isPlaying during read: ${playingFlag}; ` +
    `running+stopped span ${f3(running.span)} (${f3(running.min)}..${f3(running.max)}); ` +
    `suspended (${suspendedState}) span ${f3(suspended.span)}; control while playing span ${f3(control.span)}`;
  if (startedBefore || playingFlag) return { verdict: "inconclusive", figures: figures + " (transport was started)" };
  if (control.span < 0.1) return { verdict: "inconclusive", figures: figures + " (control did not move)" };
  const holds = running.span > 0.1 && suspended.span < 0.001;
  return { verdict: holds ? "holds" : "refuted", figures };
}

/** 4. scheduleClipPlay on a suspended context does not resume it. */
async function clipNoResume(): Promise<RowResult> {
  const { trackBox } = addInstrument("Tape");
  const clip = project.editing.modify(() => {
    const { box, sample } = fileFor(makeTone(2, 440, 0.5), "clip-tone");
    return AudioContentFactory.createNotStretchedClip({ boxGraph: project.boxGraph, targetTrack: trackBox, audioFileBox: box, sample, index: 0 });
  }).unwrap("no clip");
  const notes: string[] = [];
  const sub = project.engine.subscribeClipNotification(n => {
    notes.push(n.type === "waiting" ? "waiting" : `sequencing(+${n.changes.started.length}/-${n.changes.stopped.length})`);
  });
  project.engine.stop(true);
  await sleep(1500); // the sample loads
  await audioContext.suspend();
  const before = audioContext.state;
  project.engine.scheduleClipPlay([clip.address.uuid]);
  await sleep(1000);
  const after = audioContext.state;
  await audioContext.resume();
  let control = await peakLiveRms(3000);
  let relaunched = false;
  if (control < 0.01) {
    relaunched = true;
    project.engine.scheduleClipPlay([clip.address.uuid]);
    control = await peakLiveRms(3000);
  }
  project.engine.scheduleClipStop([trackBox.address.uuid]);
  project.engine.stop(true);
  sub.terminate();
  await sleep(300);
  const figures = `context ${before} -> after scheduleClipPlay + 1 s: ${after}; control after resume: peak rms ${control.toFixed(4)}` +
    `${relaunched ? " (after a second launch)" : ""}; notifications ${notes.join(",")}`;
  if (control < 0.01) return { verdict: "inconclusive", figures: figures + " (control silent)" };
  return { verdict: before === "suspended" && after === "suspended" ? "holds" : "refuted", figures };
}

const tapeCapture = (unit: AudioUnitBox): CaptureAudio => project.captureDevices.audio(unit.address.uuid).unwrap("no capture");

type TakeReport = { regions: number; detail: string[]; allLoaded: boolean; seconds: number[]; peaks: number[] };
async function recordFor(ms: number): Promise<TakeReport | string> {
  const { audioUnitBox } = addInstrument("Tape");
  const capture = tapeCapture(audioUnitBox);
  capture.armed.setValue(true);
  await sleep(500);
  if (!capture.armed.getValue()) return "no-input";
  project.editing.modify(() => {
    project.timelineBox.loopArea.from.setValue(0);
    project.timelineBox.loopArea.to.setValue(PPQN.Bar * 2);
    project.timelineBox.loopArea.enabled.setValue(true);
  });
  project.engine.setPosition(0);
  project.startRecording(false);
  const startBy = performance.now() + 5000;
  while (!project.engine.isRecording.getValue() && performance.now() < startBy) await sleep(20);
  if (!project.engine.isRecording.getValue()) return "did-not-start";
  await sleep(ms);
  project.stopRecording();
  await sleep(1500);
  project.engine.stop(true);
  capture.armed.setValue(false);
  project.editing.modify(() => project.timelineBox.loopArea.enabled.setValue(false));
  const unit = project.boxAdapters.adapterFor(audioUnitBox, AudioUnitBoxAdapter);
  const regions = unit.tracks.values().flatMap(track => [...track.regions.adapters.values()]).filter(r => r.isAudioRegion());
  const report: TakeReport = { regions: regions.length, detail: [], allLoaded: true, seconds: [], peaks: [] };
  for (const region of regions) {
    const loader = project.sampleManager.getOrCreate(region.box.file.targetVertex.unwrap("no file").box.address.uuid);
    const outcome = await settled(loader, 15_000);
    if (outcome !== "loaded") { report.allLoaded = false; report.detail.push(outcome); continue; }
    const data = loader.data.unwrap("loaded without data");
    const seconds = data.numberOfFrames / data.sampleRate;
    let peak = 0;
    for (const x of data.frames[0]) peak = Math.max(peak, Math.abs(x));
    report.seconds.push(seconds); report.peaks.push(peak);
    report.detail.push(`${seconds.toFixed(3)} s peak ${peak.toFixed(3)} mute ${region.box.mute.getValue()}`);
  }
  return report;
}

/** 1. A recording stopped before the loop wraps yields exactly one take. */
async function loopShortTake(): Promise<RowResult> {
  const take = await recordFor(1500);
  const control = await recordFor(5500);
  if (typeof take === "string" || typeof control === "string") {
    return { verdict: "inconclusive", figures: `take ${typeof take === "string" ? take : "ok"}, control ${typeof control === "string" ? control : "ok"}` };
  }
  const figures = `1.5 s: ${take.regions} region(s) [${take.detail.join("; ")}]; control 5.5 s over a 4 s loop: ${control.regions} region(s) [${control.detail.join("; ")}]`;
  if (control.regions < 2) return { verdict: "inconclusive", figures: figures + " (control did not show a second take)" };
  const holds = take.regions === 1 && take.allLoaded && take.seconds[0] > 1.3 && take.seconds[0] < 1.8 && take.peaks[0] > 0.3;
  return { verdict: holds ? "holds" : "refuted", figures };
}

/** 2. startRecording with a refused input: no throw, never records, reported through the notifier, disarmed. */
async function startRefused(): Promise<RowResult> {
  dismissBars();
  RuntimeNotifier.info({ headline: "Probe", message: "detector control" });
  const controlSeen = noticeBars().some(bar => bar.textContent?.includes("Probe"));
  dismissBars();
  const { audioUnitBox } = addInstrument("Tape");
  const capture = tapeCapture(audioUnitBox);
  const warns: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => { warns.push(args.map(String).join(" ")); originalWarn.apply(console, args); };
  let unhandled = 0;
  const onUnhandled = () => { unhandled++; };
  window.addEventListener("unhandledrejection", onUnhandled);
  let everRecording = false;
  const sub = project.engine.isRecording.subscribe(owner => { if (owner.getValue()) everRecording = true; });
  navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("probe refused", "NotAllowedError"); };
  let threw = "no";
  try {
    capture.armed.setValue(true);
    project.startRecording(false);
  } catch (error) { threw = String(error); }
  const end = performance.now() + 2000;
  while (performance.now() < end) { if (project.engine.isRecording.getValue()) everRecording = true; await sleep(20); }
  sub.terminate();
  window.removeEventListener("unhandledrejection", onUnhandled);
  console.warn = originalWarn;
  navigator.mediaDevices.getUserMedia = fakeGetUserMedia;
  const bars = noticeBars().map(bar => bar.textContent ?? "");
  const warningBars = bars.filter(text => text.includes("Warning"));
  const armed = capture.armed.getValue();
  dismissBars();
  project.engine.stop(true);
  const figures = `detector control seen ${controlSeen}; threw ${threw}; isRecording ever true ${everRecording}; ` +
    `notifier bars ${bars.length} [${bars.map(t => t.slice(0, 60)).join(" | ")}]; console.warn ${warns.length} [${warns.map(w => w.slice(0, 50)).join(" | ")}]; ` +
    `unhandled rejections ${unhandled}; armed after ${armed}`;
  if (!controlSeen) return { verdict: "inconclusive", figures: figures + " (detector control unseen)" };
  const holds = threw === "no" && !everRecording && warningBars.length > 0 && !armed;
  return { verdict: holds ? "holds" : "refuted", figures };
}

/** 3. ProjectEnv.storeArmed mirrors capture.armed into captureBox.armed. */
async function storeArmed(): Promise<RowResult> {
  const { audioUnitBox } = addInstrument("Tape");
  const probe = async (target: Project, label: string) => {
    const capture = target.captureDevices.audio(audioUnitBox.address.uuid).unwrap(`${label}: no capture`);
    const box0 = capture.captureBox.armed.getValue();
    capture.armed.setValue(true);
    await sleep(600);
    const armed = capture.armed.getValue();
    const box1 = capture.captureBox.armed.getValue();
    capture.armed.setValue(false);
    await sleep(300);
    const box2 = capture.captureBox.armed.getValue();
    return { text: `${label}: env.storeArmed=${String(target.env.storeArmed)} armed ${armed}, box ${box0}->${box1}->${box2}`, armed, box1, box2 };
  };
  const results = [];
  results.push(await probe(project, "live (template, unset)"));
  for (const flag of [true, false]) {
    const copy = project.copy({ storeArmed: flag });
    try { results.push(await probe(copy, `copy storeArmed:${flag}`)); }
    finally { copy.terminate(); }
  }
  const [unset, on, off] = results;
  const figures = results.map(r => r.text).join("; ");
  if (!on.armed || !unset.armed || !off.armed) return { verdict: "inconclusive", figures: figures + " (a capture did not arm)" };
  const holds = on.box1 && !on.box2 && !unset.box1 && !off.box1;
  return { verdict: holds ? "holds" : "refuted", figures };
}

/** 5. A TimeStretch region on a file with zero transients plays through the plain reader. */
async function timestretchNoTransients(): Promise<RowResult> {
  const a = addInstrument("Tape"), b = addInstrument("Tape");
  const { file, fileUuid, playModeUuid } = project.editing.modify(() => {
    const { box, sample } = fileFor(makeTone(2, 330, 0.5), "stretch-tone");
    const region = AudioContentFactory.createTimeStretchedRegion({ boxGraph: project.boxGraph, targetTrack: a.trackBox, audioFileBox: box, sample, position: 0, playbackRate: 1 });
    AudioContentFactory.createNotStretchedRegion({ boxGraph: project.boxGraph, targetTrack: b.trackBox, audioFileBox: box, sample, position: 0 });
    return { file: box, fileUuid: box.address.uuid, playModeUuid: region.playMode.targetVertex.unwrap("no play mode").box.address.uuid };
  }).unwrap("no regions");
  const transients = file.transientMarkers.pointerHub.size();
  const frames = Math.round(1.5 * rate);
  const from = Math.round(0.1 * rate), to = Math.round(1.4 * rate);
  const stretch = await renderOnly(a.audioUnitBox, frames);
  const plain = await renderOnly(b.audioUnitBox, frames);
  const addTransients = (copy: Project) => copy.editing.modify(() => {
    const copyFile = copy.boxGraph.findBox(fileUuid).unwrap("no file in copy") as AudioFileBox;
    [0, 0.5, 1.0, 1.5].forEach(seconds => TransientMarkerBox.create(copy.boxGraph, UUID.generate(), marker => {
      marker.owner.refer(copyFile.transientMarkers);
      marker.position.setValue(seconds);
    }));
  });
  const setRate = (copy: Project, value: number) => copy.editing.modify(() =>
    (copy.boxGraph.findBox(playModeUuid).unwrap("no play mode in copy") as AudioTimeStretchBox).playbackRate.setValue(value));
  const withTransients = await renderOnly(a.audioUnitBox, frames, addTransients);
  // Discriminating control: at playbackRate 1.5 the granular path shifts pitch (330 -> 495 Hz); a plain reader
  // that ignores the rate keeps 330 Hz.
  const fastPlain = await renderOnly(a.audioUnitBox, frames, copy => setRate(copy, 1.5));
  const fastGranular = await renderOnly(a.audioUnitBox, frames, copy => { setRate(copy, 1.5); addTransients(copy); });
  const f0Plain = fundamental(fastPlain[0], Math.round(0.3 * rate), Math.round(0.1 * rate));
  const f0Granular = fundamental(fastGranular[0], Math.round(0.3 * rate), Math.round(0.1 * rate));
  const rS = rmsOf(stretch[0], from, to), rP = rmsOf(plain[0], from, to), rT = rmsOf(withTransients[0], from, to);
  let maxDiff = 0, maxDiffT = 0;
  for (let i = from; i < to; i++) {
    maxDiff = Math.max(maxDiff, Math.abs(stretch[0][i] - plain[0][i]));
    maxDiffT = Math.max(maxDiffT, Math.abs(withTransients[0][i] - plain[0][i]));
  }
  const figures = `file transients ${transients}; rms 0.1..1.4 s: TimeStretch ${f3(rS)}, NoStretch ${f3(rP)}, ` +
    `TimeStretch+4 transients ${f3(rT)}; max |TimeStretch-NoStretch| ${maxDiff.toExponential(2)}, ` +
    `max |TimeStretch+transients-NoStretch| ${maxDiffT.toExponential(2)}; at playbackRate 1.5: no transients f0 ${f0Plain.hz.toFixed(1)} Hz ` +
    `(rms ${f3(rmsOf(fastPlain[0], from, to))}), 4 transients f0 ${f0Granular.hz.toFixed(1)} Hz (rms ${f3(rmsOf(fastGranular[0], from, to))})`;
  if (rP < 0.1 || transients !== 0) return { verdict: "inconclusive", figures: figures + " (control silent or file had transients)" };
  const holds = rS > 0.1 && Math.abs(rS / rP - 1) < 0.05;
  return { verdict: holds ? "holds" : "refuted", figures };
}

/** 6. Neon (and Vaporisateur, the control) follow rootBox.baseFrequency. */
async function baseFrequency(): Promise<RowResult> {
  const expected = 466.16 / 440;
  const measure = async (kind: "Neon" | "Vaporisateur") => {
    const { audioUnitBox, trackBox } = addInstrument(kind);
    project.editing.modify(() => {
      const region = project.api.createNoteRegion({ trackBox, position: 0, duration: PPQN.Bar, loopDuration: PPQN.Bar, name: "note" });
      project.api.createNoteEvent({ owner: region, position: 0, duration: PPQN.Bar, pitch: 57, velocity: 0.8 });
    });
    const frames = Math.round(1.0 * rate);
    const at = async (hz: number) => {
      const channels = await renderOnly(audioUnitBox, frames, copy => copy.editing.modify(() => copy.rootBox.baseFrequency.setValue(hz)));
      const from = Math.round(0.3 * rate);
      return { ...fundamental(channels[0], from, Math.round(0.1 * rate)), rms: rmsOf(channels[0], from, from + Math.round(0.4 * rate)) };
    };
    const low = await at(440), high = await at(466.16);
    const ratio = high.hz / low.hz;
    return { ratio, ok: Math.abs(ratio - expected) < 0.005 && low.rms > 0.01,
      text: `${kind}: f0 ${low.hz.toFixed(2)} Hz (r ${f3(low.strength)}, rms ${f3(low.rms)}) -> ${high.hz.toFixed(2)} Hz (r ${f3(high.strength)}), ratio ${ratio.toFixed(4)}` };
  };
  const neon = await measure("Neon");
  const vapo = await measure("Vaporisateur");
  const figures = `expected ratio ${expected.toFixed(4)}; ${neon.text}; ${vapo.text}`;
  if (!vapo.ok) return { verdict: "inconclusive", figures: figures + " (control failed)" };
  return { verdict: neon.ok ? "holds" : "refuted", figures };
}

/** 16. A Neon envelope stage's rate is the time of a FULL 0..99 raw swing, linear in raw units: 2.519 s at rate 35,
 * 0.428 s at 53 (the crate's `full_swing_seconds` table). Read on the DCA: an attack 0 -> 99 on a held A4; the raw
 * value is recovered from the output level through the crate's DCA dB knots (raw 50/70/90 = -23.7/-12.0/-3.3 dB re
 * level 99), so the swing time is (t90 - t50) * 99 / 40, free of any onset offset (the narrower t90 - t70 span reads
 * ~6 % long at rate 53, where the 10 ms RMS window smears a 90 ms span). */
async function neonEnvelopeRate(): Promise<RowResult> {
  const expected: Record<number, number> = { 35: 2.519, 53: 0.428 };
  const { audioUnitBox, instrumentBox, trackBox } = addInstrument("Neon");
  const neon = asInstanceOf(instrumentBox, NeonDeviceBox);
  project.editing.modify(() => {
    const region = project.api.createNoteRegion({ trackBox, position: 0, duration: PPQN.Bar * 4, loopDuration: PPQN.Bar * 4, name: "held" });
    project.api.createNoteEvent({ owner: region, position: 0, duration: PPQN.Bar * 4, pitch: 69, velocity: 1.0 });
  });
  const win = Math.round(0.010 * rate), hop = Math.round(0.002 * rate);
  const measure = async (stageRate: number) => {
    project.editing.modify(() => {
      const dca = neon.envelopes.fields()[2]; // line 1 DCA
      dca.rate1.setValue(stageRate); dca.level1.setValue(99); dca.sustain.setValue(1); dca.end.setValue(2); dca.rate2.setValue(99);
      neon.lines.fields()[0].dcaKeyFollow.setValue(0);
    });
    const seconds = expected[stageRate] * 1.6 + 0.6;
    const x = (await renderOnly(audioUnitBox, Math.round(seconds * rate)))[0];
    const plateau = rmsOf(x, x.length - Math.round(0.4 * rate), x.length);
    // centred 10 ms RMS every 2 ms, in dB re the plateau
    const db: { t: number; v: number }[] = [];
    for (let from = 0; from + win <= x.length; from += hop) db.push({ t: (from + win / 2) / rate, v: 20 * Math.log10(rmsOf(x, from, from + win) / plateau + 1e-12) });
    const cross = (level: number) => {
      const i = db.findIndex(p => p.v >= level);
      if (i <= 0) return NaN;
      const a = db[i - 1], b = db[i];
      return a.t + (level - a.v) / (b.v - a.v) * (b.t - a.t);
    };
    const t50 = cross(-23.7), t70 = cross(-12.0), t90 = cross(-3.3), t1 = cross(-1.0), tFull = cross(-0.05);
    const fromSlope = (t90 - t70) * 99 / 20;
    const fromWide = (t90 - t50) * 99 / 40;
    const ok = Math.abs(fromWide / expected[stageRate] - 1) < 0.05 && Math.abs(tFull / expected[stageRate] - 1) < 0.05;
    return { ok, plateau, text: `rate ${stageRate}: full swing (t90-t50)·99/40 ${f3(fromWide)} s, (t90-t70)·99/20 ${f3(fromSlope)} s, ` +
      `expected ${expected[stageRate]} s; crossings -23.7 dB ${f3(t50)}, -12 dB ${f3(t70)}, -3.3 dB ${f3(t90)}, -1 dB ${f3(t1)}, ` +
      `-0.05 dB (full) ${f3(tFull)} s; plateau rms ${f3(plateau)}` };
  };
  const slow = await measure(35);
  const control = await measure(53);
  const figures = `${slow.text}; ${control.text}`;
  if (slow.plateau < 0.01 || control.plateau < 0.01 || !control.ok) return { verdict: "inconclusive", figures: figures + " (control off the table or silent)" };
  return { verdict: slow.ok ? "holds" : "refuted", figures };
}

/** 7. The engine-applied Steps value equals what StepsModulatorBoxAdapter.emitted() reports. */
async function stepsEmitted(): Promise<RowResult> {
  const { audioUnitBox } = addInstrument("Vaporisateur");
  const volume = volumeOf(audioUnitBox);
  const base = 0.5, depth = 0.4;
  const steps = project.editing.modify(() => {
    volume.setUnitValue(base);
    const box = asInstanceOf(project.api.modulation.createSteps("probe"), StepsModulatorBox);
    box.count.setValue(2);
    box.steps.fields()[0].setValue(0.8);
    box.steps.fields()[1].setValue(0.2);
    box.smooth.setValue(0);
    box.rateSync.setValue(4);
    project.api.modulation.assign(box, volume.modulationTarget, depth);
    return box;
  }).unwrap("no steps");
  const adapter = project.boxAdapters.adapterFor(steps, StepsModulatorBoxAdapter);
  const parts: string[] = [];
  let allOk = true, moved = true;
  for (const bipolar of [true, false]) {
    project.editing.modify(() => steps.bipolar.setValue(bipolar));
    const amount = steps.amount.getValue();
    const expected = [0.8, 0.2].map(stored => Math.min(1, Math.max(0, base + depth * amount * adapter.emitted(stored))));
    project.engine.setPosition(0);
    project.engine.play();
    await sleep(300);
    const readings: number[] = [];
    const end = performance.now() + 4500;
    while (performance.now() < end) { readings.push(volume.getControlledUnitValue()); await sleep(15); }
    project.engine.stop(true);
    await sleep(300);
    const near = (value: number) => readings.filter(r => Math.abs(r - value) < 0.005).length;
    const hits = expected.map(near);
    const covered = readings.filter(r => expected.some(e => Math.abs(r - e) < 0.005)).length / readings.length;
    const distinct = [...new Set(readings.map(r => r.toFixed(3)))].slice(0, 6);
    const ok = hits.every(h => h >= 5) && covered > 0.95;
    if (Math.max(...readings) - Math.min(...readings) < 0.05) moved = false;
    allOk &&= ok;
    parts.push(`${bipolar ? "bipolar" : "unipolar"}: emitted(0.8) ${f3(adapter.emitted(0.8))}, emitted(0.2) ${f3(adapter.emitted(0.2))}, ` +
      `amount ${f3(amount)}, expected ${expected.map(f3).join("/")}; hits ${hits.join("/")} of ${readings.length}, covered ${(covered * 100).toFixed(1)}%, values seen ${distinct.join(",")}`);
  }
  const figures = `base ${base}, depth ${depth}; ${parts.join("; ")}`;
  if (!moved) return { verdict: "inconclusive", figures: figures + " (controlled value did not move)" };
  return { verdict: allOk ? "holds" : "refuted", figures };
}

/** 8. The parameter adapter's subscription follows the engine's automated value; the raw field's does not. */
async function adapterSubscribeFollowsEngine(): Promise<RowResult> {
  const { audioUnitBox } = addInstrument("Vaporisateur");
  const volume = volumeOf(audioUnitBox);
  const duration = PPQN.Bar * 2;
  const regionBox = project.editing.modify(() => {
    const trackBox = project.api.createAutomationTrack(audioUnitBox, volume.field);
    return project.api.createTrackRegion(trackBox, 0, duration).unwrap("no region");
  }).unwrap();
  project.editing.append(() => {
    const events = project.boxAdapters.adapterFor(regionBox as never, ValueRegionBoxAdapter).optCollection.unwrap("no collection");
    events.createEvent({ position: 0, index: 0, value: 0.1, interpolation: Interpolation.Linear });
    events.createEvent({ position: duration, index: 0, value: 0.9, interpolation: Interpolation.Linear });
  });
  let adapterCount = 0, fieldCount = 0;
  const values = new Set<string>();
  const subA = volume.subscribe(() => { adapterCount++; values.add(volume.getControlledUnitValue().toFixed(4)); });
  const subF = volume.field.subscribe(() => { fieldCount++; });
  project.engine.setPosition(0);
  project.engine.play();
  await sleep(1500);
  project.engine.stop(true);
  await sleep(300);
  const adapterDuring = adapterCount, fieldDuring = fieldCount, distinct = values.size;
  project.editing.modify(() => volume.setUnitValue(0.33));
  await sleep(100);
  const fieldControl = fieldCount - fieldDuring;
  subA.terminate(); subF.terminate();
  const figures = `during 1.5 s of playback over a 0.1->0.9 ramp: adapter callbacks ${adapterDuring} (${distinct} distinct controlled values), ` +
    `field callbacks ${fieldDuring}; control (a stored write after stop): field callbacks +${fieldControl}`;
  if (fieldControl < 1) return { verdict: "inconclusive", figures: figures + " (field control did not fire)" };
  return { verdict: adapterDuring >= 5 && distinct >= 5 && fieldDuring === 0 ? "holds" : "refuted", figures };
}

/** 9. parameterFieldAdapters.setMode does not change what a recording records. */
async function automationModeUnread(): Promise<RowResult> {
  project.captureDevices.filterArmed().forEach(capture => capture.armed.setValue(false));
  const take = async (mode: "read" | "touch" | "latch" | null) => {
    const { audioUnitBox } = addInstrument("Vaporisateur");
    const volume = volumeOf(audioUnitBox);
    let echo = "-";
    if (mode !== null) { project.parameterFieldAdapters.setMode(volume.address, mode); echo = project.parameterFieldAdapters.getMode(volume.address); }
    project.engine.setPosition(0);
    if (mode !== null) {
      project.startRecording(false);
      const startBy = performance.now() + 5000;
      while (!project.engine.isRecording.getValue() && performance.now() < startBy) await sleep(20);
      if (!project.engine.isRecording.getValue()) return { text: `${mode}: did not start`, tracks: -1, events: -1 };
    }
    await sleep(300);
    for (const v of [0.3, 0.6, 0.9]) { project.editing.modify(() => volume.setUnitValue(v)); await sleep(300); }
    if (mode !== null) project.stopRecording();
    await sleep(500);
    project.engine.stop(true);
    await sleep(500);
    const unit = project.boxAdapters.adapterFor(audioUnitBox, AudioUnitBoxAdapter);
    const lanes = unit.tracks.values().filter(track => track.type === TrackType.Value);
    const regions = lanes.flatMap(track => [...track.regions.adapters.values()]).filter(r => r.isValueRegion());
    const events = regions.reduce((sum, r) => sum + r.optCollection.mapOr(c => c.events.asArray().length, 0), 0);
    return { text: `${mode ?? "control (not recording)"}: getMode ${echo}, lanes ${lanes.length}, regions ${regions.length}, events ${events}`, tracks: lanes.length, events };
  };
  const results = [];
  for (const mode of ["read", "touch", "latch"] as const) results.push(await take(mode));
  const control = await take(null);
  const figures = [...results, control].map(r => r.text).join("; ");
  if (results.some(r => r.tracks < 0)) return { verdict: "inconclusive", figures: figures + " (a recording did not start)" };
  if (control.tracks !== 0) return { verdict: "inconclusive", figures: figures + " (control created a lane)" };
  const holds = results.every(r => r.tracks >= 1 && r.events >= 2);
  return { verdict: holds ? "holds" : "refuted", figures };
}

const werkstattCompiler = ScriptCompiler.create({ headerTag: "werkstatt", registryName: "werkstattProcessors", functionName: "werkstatt" });
const apparatCompiler = ScriptCompiler.create({ headerTag: "apparat", registryName: "apparatProcessors", functionName: "apparat" });

/** 11. Recompiling keeps a parameter whose @param line is unchanged; `append` folds into the previous undo step. */
async function scriptRecompileParams(): Promise<RowResult> {
  const { audioUnitBox } = addInstrument("Vaporisateur");
  const field = project.boxAdapters.adapterFor(audioUnitBox, AudioUnitBoxAdapter).audioEffectsField.unwrap("no audio effects");
  const box = project.editing.modify(() => asInstanceOf(project.api.insertEffect(field, EffectFactories.Werkstatt), WerkstattDeviceBox)).unwrap();
  const script = (paramLine: string, tag: string) => `${paramLine}
// ${tag}
class Processor {
  gain = 0.5
  paramChanged(name, value) { if (name === "gain") this.gain = value }
  process({src, out}, block) {
    const [inL, inR] = src, [outL, outR] = out
    for (let i = block.s0; i < block.s1; i++) { outL[i] = inL[i] * this.gain; outR[i] = inR[i] * this.gain }
  }
}`;
  const param = () => {
    const boxes = box.parameters.pointerHub.incoming().map(pointer => pointer.box).filter((b): b is WerkstattParameterBox => b instanceof WerkstattParameterBox);
    if (boxes.length !== 1) throw new Error(`expected one parameter, found ${boxes.length}`);
    return boxes[0];
  };
  await werkstattCompiler.compile(audioContext, project.editing, box, script("// @param gain 0.5", "v1"));
  const p1 = param();
  project.editing.modify(() => p1.value.setValue(0.9));
  await werkstattCompiler.compile(audioContext, project.editing, box, script("// @param gain 0.5", "v2"));
  const p2 = param();
  const kept = UUID.equals(p1.address.uuid, p2.address.uuid) && Math.abs(p2.value.getValue() - 0.9) < 1e-6;
  await werkstattCompiler.compile(audioContext, project.editing, box, script("// @param gain 0.25", "v3"));
  const p3 = param();
  const reset = Math.abs(p3.value.getValue() - 0.25) < 1e-6;
  // append: one undo reverts the label write AND the compile
  project.editing.modify(() => box.label.setValue("before-append"));
  const codeBeforeAppend = box.code.getValue();
  await werkstattCompiler.compile(audioContext, project.editing, box, script("// @param gain 0.25", "v4-append"), true);
  const codeChanged = box.code.getValue() !== codeBeforeAppend;
  project.editing.undo();
  const appendUndo = { label: box.label.getValue(), codeReverted: box.code.getValue() !== codeBeforeAppend ? false : true };
  // control: without append, one undo reverts only the compile
  project.editing.modify(() => box.label.setValue("before-plain"));
  const codeBeforePlain = box.code.getValue();
  await werkstattCompiler.compile(audioContext, project.editing, box, script("// @param gain 0.25", "v5-plain"), false);
  project.editing.undo();
  const plainUndo = { label: box.label.getValue(), codeReverted: box.code.getValue() === codeBeforePlain };
  const appendHolds = codeChanged && appendUndo.codeReverted && appendUndo.label !== "before-append";
  const plainControl = plainUndo.codeReverted && plainUndo.label === "before-plain";
  const figures = `unchanged @param: same box ${UUID.equals(p1.address.uuid, p2.address.uuid)}, value 0.9 -> ${f3(p2.value.getValue())}; ` +
    `changed @param (default 0.25): new box ${!UUID.equals(p2.address.uuid, p3.address.uuid)}, value ${f3(p3.value.getValue())}; ` +
    `append compile then one undo: label "${appendUndo.label}", code reverted ${appendUndo.codeReverted}; ` +
    `control plain compile then one undo: label "${plainUndo.label}", code reverted ${plainUndo.codeReverted}`;
  if (!plainControl || !codeChanged) return { verdict: "inconclusive", figures: figures + " (control failed)" };
  return { verdict: kept && reset && appendHolds ? "holds" : "refuted", figures };
}

/** 12. An Apparat's reset() runs when a MIDI effect is inserted into its unit's chain. */
async function apparatResetOnChain(): Promise<RowResult> {
  const { audioUnitBox, instrumentBox } = addInstrument("Apparat");
  const box = asInstanceOf(instrumentBox, ApparatDeviceBox);
  let latest = NaN, packets = 0;
  const sub = project.liveStreamReceiver.subscribeFloats(Address.compose(box.address.uuid, 0x1000), values => { latest = values[0]; packets++; });
  await apparatCompiler.compile(audioContext, project.editing, box, `// @stream resets 1 value
class Processor {
  count = 0
  noteOn() {}
  noteOff() {}
  reset() { this.count++; if (this.streams) this.streams.resets[0] = this.count }
  process(output, block) { if (this.streams) this.streams.resets[0] = this.count }
}`);
  const settle = async () => { await sleep(500); return latest; };
  const startBy = performance.now() + 3000;
  while (packets === 0 && performance.now() < startBy) await sleep(50);
  if (packets === 0) { sub.terminate(); return { verdict: "inconclusive", figures: "the script's stream never published" }; }
  const unit = project.boxAdapters.adapterFor(audioUnitBox, AudioUnitBoxAdapter);
  const c0 = await settle();
  project.engine.stop(true); // positive control: a reset stop while stopped resets every device
  const c1 = await settle();
  project.editing.modify(() => project.api.insertEffect(unit.audioEffectsField.unwrap("no audio chain"), EffectFactories.StereoTool));
  const c2 = await settle();
  project.editing.modify(() => project.api.insertEffect(unit.midiEffectsField.unwrap("no midi chain"), EffectFactories.Pitch));
  const c3 = await settle();
  project.editing.modify(() => project.api.insertEffect(unit.midiEffectsField.unwrap("no midi chain"), EffectFactories.Velocity));
  const c4 = await settle();
  sub.terminate();
  const figures = `reset count: start ${c0}, after stop(true) while stopped ${c1}, after an AUDIO effect insert ${c2}, ` +
    `after the first MIDI effect insert (Pitch) ${c3}, after a second (Velocity) ${c4}; stream packets ${packets}`;
  if (!(c1 > c0)) return { verdict: "inconclusive", figures: figures + " (positive control: stop(true) did not count)" };
  return { verdict: c3 > c2 ? "holds" : "refuted", figures };
}

/** 13. MidiDevices.requestPermission on a refused permission: shows "MIDI Blocked", then rejects. */
async function midiPermissionRefused(): Promise<RowResult> {
  const nav = navigator as unknown as { requestMIDIAccess: unknown };
  const original = nav.requestMIDIAccess;
  const cases: Array<[string, () => unknown]> = [
    ["NotAllowedError", () => new DOMException("probe refused", "NotAllowedError")],
    ["SecurityError", () => new DOMException("probe refused", "SecurityError")],
    ["control TypeError", () => new TypeError("probe failure")],
  ];
  const parts: string[] = [];
  const outcomes: Array<{ status: string; bar: string | null; buttons: string[] }> = [];
  try {
    for (const [name, make] of cases) {
      dismissBars();
      nav.requestMIDIAccess = () => Promise.reject(make());
      const result = MidiDevices.requestPermission().then(() => ({ status: "resolved", reason: null as unknown }), reason => ({ status: "rejected", reason }));
      let bar: string | null = null;
      let buttons: string[] = [];
      const watchEnd = performance.now() + 3000;
      while (performance.now() < watchEnd) {
        const found = noticeBars().find(element => element.textContent?.includes("MIDI Blocked"));
        if (found !== undefined) {
          bar = found.querySelector("span")?.textContent ?? found.textContent;
          buttons = Array.from(found.querySelectorAll("button")).map(button => button.textContent ?? "");
          found.querySelector<HTMLButtonElement>("button:last-of-type")?.click();
          break;
        }
        await sleep(50);
      }
      const outcome = await Promise.race([result, sleep(10_000).then(() => ({ status: "hung", reason: null as unknown }))]);
      const reason = outcome.reason;
      const describe = reason === null ? "-" : `${(reason as object)?.constructor?.name}(name ${(reason as { name?: string }).name}, message "${(reason as { message?: string }).message}")` +
        `${reason === Errors.AbortError ? " === Errors.AbortError" : ""}${reason instanceof Errors.Warning ? " instanceof Errors.Warning" : ""}`;
      outcomes.push({ status: outcome.status, bar, buttons });
      parts.push(`${name}: ${outcome.status} with ${describe}; bar ${bar === null ? "none" : `"${bar}" buttons [${buttons.join(",")}]`}`);
    }
  } finally { nav.requestMIDIAccess = original; dismissBars(); }
  const figures = parts.join("; ");
  const [notAllowed, security, control] = outcomes;
  if (control.status !== "rejected") return { verdict: "inconclusive", figures: figures + " (control did not reject)" };
  const blocked = (o: typeof notAllowed) => o.status === "rejected" && o.bar !== null && o.bar.startsWith("MIDI Blocked") && !o.buttons.includes("How to Allow");
  return { verdict: blocked(notAllowed) && blocked(security) && control.bar === null ? "holds" : "refuted", figures };
}

/** Records one take with the loop off and returns its loader, taken from the sample manager WHILE it records (a
 *  failed save removes it from the manager afterwards). Waits for a terminal state, discarding the
 *  "Recording Not Saved" offer if one shows. */
async function recordHoldingLoader(ms: number): Promise<{ loader: SampleLoader; early: string[]; offerSeen: boolean } | string> {
  const { audioUnitBox } = addInstrument("Tape");
  const capture = tapeCapture(audioUnitBox);
  capture.armed.setValue(true);
  await sleep(500);
  if (!capture.armed.getValue()) return "no-input";
  project.editing.modify(() => project.timelineBox.loopArea.enabled.setValue(false));
  project.engine.setPosition(0);
  project.startRecording(false);
  const startBy = performance.now() + 5000;
  while (!project.engine.isRecording.getValue() && performance.now() < startBy) await sleep(20);
  if (!project.engine.isRecording.getValue()) return "did-not-start";
  const unit = project.boxAdapters.adapterFor(audioUnitBox, AudioUnitBoxAdapter);
  let loader: SampleLoader | null = null;
  const early: string[] = [];
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (loader === null) {
      const region = unit.tracks.values().flatMap(track => [...track.regions.adapters.values()]).filter(r => r.isAudioRegion())[0];
      const file = region?.box.file.targetVertex;
      if (file !== undefined && file.nonEmpty()) {
        loader = project.sampleManager.getOrCreate(file.unwrap().box.address.uuid);
        loader.subscribe(next => early.push(next.type));
      }
    }
    await sleep(50);
  }
  project.stopRecording();
  let offerSeen = false;
  const doneBy = performance.now() + 15_000;
  while (loader !== null && performance.now() < doneBy) {
    for (const bar of noticeBars()) {
      if (bar.textContent?.includes("Recording Not Saved")) offerSeen = true;
      Array.from(bar.querySelectorAll("button")).find(button => button.textContent === "Discard")?.click();
    }
    const type = loader.state.type;
    if ((type === "loaded" || type === "error") && (type === "loaded" || offerSeen)) break;
    await sleep(50);
  }
  await sleep(300);
  for (const bar of noticeBars()) Array.from(bar.querySelectorAll("button")).find(button => button.textContent === "Discard")?.click();
  project.engine.stop(true);
  capture.armed.setValue(false);
  if (loader === null) return "no-loader";
  return { loader, early, offerSeen };
}

/** Subscribes to a loader whose state is already terminal and races SampleLoader.loaded against a 5 s deadline. */
async function lateSubscriber(loader: SampleLoader) {
  const calls: string[] = [];
  let threw = "no";
  let sub: { terminate(): void } | null = null;
  try { sub = loader.subscribe(next => calls.push(next.type)); } catch (error) { threw = String(error); }
  const syncCalls = calls.length;
  const t0 = performance.now();
  const outcome = await Promise.race([
    Promise.resolve().then(() => SampleLoader.loaded(loader)).then(() => "resolved", (error: unknown) => `rejected(${error instanceof Error ? error.message : String(error)})`),
    sleep(5000).then(() => "timeout"),
  ]);
  const ms = performance.now() - t0;
  sub?.terminate();
  return { syncCalls, calls: [...calls], outcome, ms, threw,
    text: `subscribe threw ${threw}, sync callbacks ${syncCalls}, callbacks within 5 s ${calls.length} [${calls.join(",")}], loaded() ${outcome} after ${ms.toFixed(0)} ms` };
}

/** 14. A RecordingWorklet replays only "loaded" to a late subscriber; an errored one never calls it back. */
async function recordingLoaderLateSubscriber(): Promise<RowResult> {
  const originalSave = SampleStorage.prototype.save;
  let saveCalls = 0;
  SampleStorage.prototype.save = async function () { saveCalls++; throw new Error("probe: storage write refused"); };
  let failed: Awaited<ReturnType<typeof recordHoldingLoader>>;
  try { failed = await recordHoldingLoader(1500); }
  finally { SampleStorage.prototype.save = originalSave; }
  if (typeof failed === "string") return { verdict: "inconclusive", figures: `failure take: ${failed}` };
  const failedState = failed.loader.state;
  const failedLate = failedState.type === "error" ? await lateSubscriber(failed.loader) : null;
  const control = await recordHoldingLoader(1500);
  if (typeof control === "string") return { verdict: "inconclusive", figures: `control take: ${control}` };
  const controlState = control.loader.state.type;
  const controlLate = controlState === "loaded" ? await lateSubscriber(control.loader) : null;
  const figures = `failure (SampleStorage.save patched to throw, ${saveCalls} call(s)): loader ${String(failed.loader)}, state ${failedState.type}` +
    `${failedState.type === "error" ? ` "${failedState.reason}"` : ""}, early subscriber saw [${failed.early.join(",")}], ` +
    `"Recording Not Saved" offer ${failed.offerSeen}; late: ${failedLate?.text ?? "-"}. ` +
    `Control: loader ${String(control.loader)}, state ${controlState}, early subscriber saw [${control.early.join(",")}]; late: ${controlLate?.text ?? "-"}`;
  if (controlLate === null || controlLate.syncCalls < 1 || controlLate.outcome !== "resolved" || controlLate.ms > 100) {
    return { verdict: "inconclusive", figures: figures + " (control: a late subscriber to a loaded take was not called back at once)" };
  }
  if (failedLate === null) return { verdict: "inconclusive", figures: figures + " (the failure was not provoked)" };
  const holds = failedLate.threw === "no" && failedLate.calls.length === 0 && failedLate.outcome === "timeout";
  return { verdict: holds ? "holds" : "refuted", figures };
}

/** 15. The native (NoStretch) read is seated at region entry, a loop wrap and a jump, then runs at sourceRate/engineRate. */
async function readPositionSeating(): Promise<RowResult> {
  const fileRate = rate === 48000 ? 44100 : 48000;
  const seconds = 10;
  // Left: a ramp 0.9·i/N; right: 0.5. Linear interpolation reads a ramp exactly, and L/R cancels every gain and
  // fade the engine applies to both channels alike, so the read frame is (L/R)·(0.5/0.9)·N at every output sample.
  const makeRamp = (sr: number) => {
    const n = Math.round(seconds * sr);
    const buffer = audioContext.createBuffer(2, n, sr);
    const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
    for (let i = 0; i < n; i++) { left[i] = 0.9 * i / n; right[i] = 0.5; }
    return buffer;
  };
  const readFrame = (channels: Float32Array[], n: number, frames: number) =>
    Math.abs(channels[1][n]) < 0.05 ? NaN : (channels[0][n] / channels[1][n]) * (0.5 / 0.9) * frames;
  const a = addInstrument("Tape"), b = addInstrument("Tape"), c = addInstrument("Tape");
  const nFile = Math.round(seconds * fileRate), nSame = Math.round(seconds * rate);
  const loopOffsetSeconds = 0.5, loopSeconds = 2;
  project.editing.modify(() => {
    const off = fileFor(makeRamp(fileRate), "ramp-off-rate");
    AudioContentFactory.createNotStretchedRegion({ boxGraph: project.boxGraph, targetTrack: a.trackBox, audioFileBox: off.box, sample: off.sample, position: 0 });
    const same = fileFor(makeRamp(rate), "ramp-same-rate");
    AudioContentFactory.createNotStretchedRegion({ boxGraph: project.boxGraph, targetTrack: b.trackBox, audioFileBox: same.box, sample: same.sample, position: 0 });
    const looped = fileFor(makeRamp(fileRate), "ramp-looped");
    const region = AudioContentFactory.createNotStretchedRegion({ boxGraph: project.boxGraph, targetTrack: c.trackBox, audioFileBox: looped.box, sample: looped.sample, position: 0 });
    region.duration.setValue(6);
    region.loopDuration.setValue(loopSeconds);
    region.loopOffset.setValue(PPQN.Bar / 4); // PPQN in both time bases: 1 beat = 0.5 s at 120 bpm
  });
  const r = fileRate / rate;
  /** max |measured − expected| over [from, to) (valid samples only) and the values at the ends. */
  const errors = (channels: Float32Array[], frames: number, from: number, to: number, expected: (n: number) => number) => {
    let max = 0, first = NaN, last = NaN, skipped = 0;
    for (let n = from; n < to; n++) {
      const measured = readFrame(channels, n, frames);
      if (Number.isNaN(measured)) { skipped++; continue; }
      const err = measured - expected(n);
      if (Number.isNaN(first)) first = err;
      last = err;
      max = Math.max(max, Math.abs(err));
    }
    return { max, first, last, skipped };
  };
  // (a) + control: 8.5 s from position 0
  const long = Math.round(8.5 * rate);
  const offRender = await renderOnly(a.audioUnitBox, long);
  const sameRender = await renderOnly(b.audioUnitBox, long);
  const n0 = Math.round(0.1 * rate), n1 = Math.round(8.0 * rate);
  const slope = (channels: Float32Array[], frames: number) => (readFrame(channels, n1, frames) - readFrame(channels, n0, frames)) / (n1 - n0);
  const offErr = errors(offRender, nFile, 0, n1 + 1, n => n * r);
  const sameErr = errors(sameRender, nSame, 0, n1 + 1, n => n);
  const offSlope = slope(offRender, nFile), sameSlope = slope(sameRender, nSame);
  // (b) entry mid-region: render from 1 bar (2 s) in
  const entry = await renderOnly(a.audioUnitBox, Math.round(0.5 * rate), undefined, PPQN.Bar);
  const entryErr = errors(entry, nFile, 0, Math.round(0.5 * rate), n => 2 * fileRate + n * r);
  let entryFirstValid = -1;
  for (let n = 0; n < entry[0].length; n++) if (!Number.isNaN(readFrame(entry, n, nFile))) { entryFirstValid = n; break; }
  let entryFade = 0;
  while (entryFade < entry[1].length && entry[1][entryFade] < 0.4999) entryFade++;
  // (c) loop wrap: content window is [0, 2 s) of the file, entered at 0.5 s (loopOffset); wraps at 1.5 s and 3.5 s
  const loopRender = await renderOnly(c.audioUnitBox, Math.round(4 * rate));
  const wraps: number[] = [];
  let previous = readFrame(loopRender, 0, nFile);
  for (let n = 1; n < loopRender[0].length; n++) {
    const now = readFrame(loopRender, n, nFile);
    if (now < previous - 1000) wraps.push(n);
    if (!Number.isNaN(now)) previous = now;
  }
  const wrapExpected = [Math.round((loopSeconds - loopOffsetSeconds) * rate), Math.round((2 * loopSeconds - loopOffsetSeconds) * rate)];
  const loopExpected = (n: number) => {
    const t = n / rate;
    if (t < loopSeconds - loopOffsetSeconds) return loopOffsetSeconds * fileRate + n * r;
    const k = Math.floor((t - (loopSeconds - loopOffsetSeconds)) / loopSeconds);
    return (n - Math.round((loopSeconds - loopOffsetSeconds + k * loopSeconds) * rate)) * r;
  };
  let loopFirstValid = 0;
  while (loopFirstValid < loopRender[0].length && Number.isNaN(readFrame(loopRender, loopFirstValid, nFile))) loopFirstValid++;
  let loopDeclick = 0;
  while (loopDeclick < loopRender[1].length && loopRender[1][loopDeclick] < 0.4999) loopDeclick++;
  const loopErr = errors(loopRender, nFile, 0, loopRender[0].length, loopExpected);
  const afterWrap = wraps.map(n => [0, 1, 2].map(k => readFrame(loopRender, n + k, nFile).toFixed(3)).join("/"));
  const fx = (x: number) => x.toFixed(4);
  const figures = `render ${rate} Hz, file ${fileRate} Hz (ratio ${r.toFixed(6)}). ` +
    `(a) 8 s from 0: read rate ${offSlope.toFixed(7)} (expected ${r.toFixed(7)}), error vs n·ratio first ${fx(offErr.first)} / at 8 s ${fx(offErr.last)} / max ${fx(offErr.max)} frames; ` +
    `control same-rate file: rate ${sameSlope.toFixed(7)}, max error ${fx(sameErr.max)} frames. ` +
    `(b) render started at 2 s inside the region: first valid sample ${entryFirstValid} reads ${readFrame(entry, entryFirstValid, nFile).toFixed(3)} (expected ${(2 * fileRate + entryFirstValid * r).toFixed(3)}), ` +
    `max error over 0.5 s ${fx(entryErr.max)} frames, jump fade-in ${entryFade} samples (${(entryFade / rate * 1000).toFixed(2)} ms). ` +
    `(c) loop 2 s, loopOffset 0.5 s: entry: first valid sample ${loopFirstValid} reads ${readFrame(loopRender, loopFirstValid, nFile).toFixed(3)} (expected ${(loopOffsetSeconds * fileRate + loopFirstValid * r).toFixed(3)}), region-start declick ${loopDeclick} samples; ` +
    `wraps at samples ${wraps.join(",")} (expected ${wrapExpected.join(",")}), read just after each wrap ${afterWrap.join(" | ")} (expected 0/${r.toFixed(3)}/${(2 * r).toFixed(3)}), ` +
    `max error over 4 s ${fx(loopErr.max)} frames`;
  if (Math.abs(sameSlope - 1) > 1e-5 || sameErr.max > 0.5) return { verdict: "inconclusive", figures: figures + " (control: the same-rate read did not decode as n)" };
  const holds = Math.abs(offSlope / r - 1) < 1e-5 && offErr.max < 0.5 && entryErr.max < 0.5
    && wraps.length === 2 && wraps.every((n, i) => Math.abs(n - wrapExpected[i]) <= 1) && loopErr.max < 0.5;
  return { verdict: holds ? "holds" : "refuted", figures };
}

// Order: the two rows that need a never-started transport / a suspended context come first.
const ROWS: readonly Row[] = [
  { id: "modulation-before-play", run: modulationBeforePlay },
  { id: "clip-no-resume", run: clipNoResume },
  { id: "store-armed", run: storeArmed },
  { id: "script-recompile-params", run: scriptRecompileParams },
  { id: "apparat-reset-on-chain", run: apparatResetOnChain },
  { id: "loop-short-take", run: loopShortTake },
  { id: "start-refused", run: startRefused },
  { id: "timestretch-no-transients", run: timestretchNoTransients },
  { id: "base-frequency", run: baseFrequency },
  { id: "steps-emitted", run: stepsEmitted },
  { id: "adapter-subscribe-follows-engine", run: adapterSubscribeFollowsEngine },
  { id: "automation-mode-unread", run: automationModeUnread },
  { id: "midi-permission-refused", run: midiPermissionRefused },
  { id: "recording-loader-late-subscriber", run: recordingLoaderLateSubscriber },
  { id: "read-position-seating", run: readPositionSeating },
  { id: "neon-envelope-rate", run: neonEnvelopeRate },
];

const param = new URLSearchParams(location.search).get("row") ?? "all";
const selected = param === "all" ? ROWS : ROWS.filter(row => param.split(",").includes(row.id));
if (selected.length === 0) throw new Error(`unknown ?row=${param}`);

document.getElementById("run")!.addEventListener("click", async () => {
  setState("running");
  if (audioContext.state !== "running") await audioContext.resume();
  log(`SDK 0.0.192, context rate ${rate}, ${navigator.userAgent}`);
  const verdicts: Record<string, RowResult> = {};
  for (const row of selected) {
    let result: RowResult;
    try { result = await row.run(); }
    catch (error) { result = { verdict: "inconclusive", figures: `threw: ${String(error)}` }; }
    try { cleanup(); } catch (error) { console.warn(`cleanup: ${String(error)}`); }
    if (audioContext.state !== "running") await audioContext.resume();
    verdicts[row.id] = result;
    log(`${row.id}: ${result.verdict} — ${result.figures}`);
    await sleep(300);
  }
  state.dataset.verdicts = JSON.stringify(verdicts);
  state.dataset.rate = String(rate);
  setState("done");
});
