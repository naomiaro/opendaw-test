// Boot the openDAW SDK in a browser page and create an empty project.
// Bundler-agnostic: pass the URLs your bundler gives for the SDK's worker, worklet and wasm files
// (references/setup.md shows the Vite form). Adapt freely; MIT.
//
// Page requirements: a secure context and cross-origin isolation (SharedArrayBuffer), i.e. the page and
// everything it loads served with
//   Cross-Origin-Opener-Policy: same-origin
//   Cross-Origin-Embedder-Policy: require-corp
import { AnimationFrame } from "@opendaw/lib-dom";
import { AudioData } from "@opendaw/lib-dsp";
import { RuntimeNotifier, UUID } from "@opendaw/lib-std";
import { BpmDetector, type SampleMetaData } from "@opendaw/studio-adapters";
import {
  AudioWorklets, GlobalSampleLoaderManager, GlobalSoundfontLoaderManager, Project, SampleService, Workers,
  type SampleProvider, type SoundfontProvider, type SoundfontService,
} from "@opendaw/studio-core";
import { WasmEngine } from "@opendaw/studio-core-wasm";

export interface OpenDawUrls {
  /** @opendaw/studio-core/workers-main.js, loaded as a module worker */
  workers: string;
  /** @opendaw/studio-core/processors.js */
  worklets: string;
  /** @opendaw/studio-core-wasm/wasm-processor.js */
  wasmProcessor: string;
  /** @opendaw/studio-core-wasm/wasm-offline-worker.js, loaded as a module worker */
  wasmOfflineWorker: string;
  /** The folder that holds the package's dist/wasm/ tree: the engine fetches `${wasmBase}/wasm/engine.wasm`
   *  and `${wasmBase}/wasm/plugins/*.wasm` */
  wasmBase: string;
}

let installation: Promise<void> | null = null;

/** Once per page: the SDK asserts on a second Workers.install. */
export function installOpenDaw(urls: OpenDawUrls): Promise<void> {
  installation ??= (async () => {
    // The SDK never starts the frame loop; without it the engine's main-thread view (position, isPlaying,
    // isRecording, recording finalization) never updates.
    AnimationFrame.start(window);
    await Workers.install(urls.workers);
    AudioWorklets.install(urls.worklets);
    WasmEngine.install({ processorUrl: urls.wasmProcessor, offlineWorkerUrl: urls.wasmOfflineWorker, wasmUrl: urls.wasmBase });
  })();
  return installation;
}

/** Samples from decoded AudioBuffers, keyed by `UUID.toString(uuid)` of the AudioFileBox that points at them.
 *  Put the buffer in the map BEFORE the AudioFileBox exists: the loader asks as soon as the box appears. */
export function sampleProviderFromBuffers(buffers: ReadonlyMap<string, AudioBuffer>, bpm = 120): SampleProvider {
  return {
    fetch: async (uuid, progress) => {
      const key = UUID.toString(uuid);
      const buffer = buffers.get(key);
      if (buffer === undefined) throw new Error(`no sample for ${key}`);
      const data = AudioData.create(buffer.sampleRate, buffer.length, buffer.numberOfChannels);
      data.frames.forEach((channel, index) => channel.set(buffer.getChannelData(index)));
      const meta: SampleMetaData = { name: key, bpm, duration: buffer.duration, sample_rate: buffer.sampleRate, origin: "import" };
      progress(1);
      return [data, meta];
    },
  };
}

const noSoundfonts: SoundfontProvider = {
  fetch: async (uuid) => { throw new Error(`no soundfont ${UUID.toString(uuid)}`); },
};

/** `new SoundfontService()` fetches a catalogue from openDAW's own API when constructed. A project never
 *  calls it (it is only forwarded into a copy's env), so an app without soundfont browsing passes a guard. */
const soundfontServiceGuard = new Proxy({} as SoundfontService, {
  get: (_, key) => { throw new Error(`SoundfontService.${String(key)} used, but this app passes a guard`); },
});

export interface CreateProjectOptions {
  urls: OpenDawUrls;
  samples?: SampleProvider;
  soundfonts?: SoundfontProvider;
  /** Leave unset to take the output device's rate (a forced rate is resampled by the browser) */
  sampleRate?: number;
  bpm?: number;
}

export interface CreatedProject {
  project: Project;
  audioContext: AudioContext;
  /** The engine's AudioWorkletNode, already connected (output 0) to the destination. Tap output 0 to meter. */
  engineNode: AudioWorkletNode;
}

export async function createProject(options: CreateProjectOptions): Promise<CreatedProject> {
  if (!crossOriginIsolated) throw new Error("page is not cross-origin isolated: serve it with COOP same-origin + COEP require-corp");
  await installOpenDaw(options.urls);
  if (!RuntimeNotifier.installed) {
    // Without a notifier every SDK approve() answers yes and info()/notify() vanish. Install your own UI
    // (templates/runtimeNotifier.ts) before this point; this only logs that none was installed.
    console.warn("no RuntimeNotifier installed: SDK questions are answered yes");
  }
  const audioContext = new AudioContext(options.sampleRate === undefined
    ? { latencyHint: 0 } : { latencyHint: 0, sampleRate: options.sampleRate });
  const audioWorklets = await AudioWorklets.createFor(audioContext);
  if (!await WasmEngine.ensureReady(audioContext)) {
    await audioContext.close();
    throw new Error(`the WASM engine did not load from ${options.urls.wasmBase}/wasm/ (it is the SDK's only engine)`);
  }
  const project = Project.new({
    audioContext,
    audioWorklets,
    sampleManager: new GlobalSampleLoaderManager(options.samples ?? sampleProviderFromBuffers(new Map())),
    soundfontManager: new GlobalSoundfontLoaderManager(options.soundfonts ?? noSoundfonts),
    sampleService: new SampleService(audioContext, BpmDetector.Unknown),
    soundfontService: soundfontServiceGuard,
  });
  if (options.bpm !== undefined) {
    const bpm = options.bpm;
    project.editing.modify(() => project.timelineBox.bpm.setValue(bpm));
  }
  const engineNode = project.startAudioWorklet(); // connects output 0 (main mix) to the destination
  await project.engine.isReady();
  return { project, audioContext, engineNode };
}

/** Start the transport from a user gesture. engine.play() on a suspended context is lost without an error. */
export async function play(project: Project, audioContext: AudioContext): Promise<void> {
  if (audioContext.state !== "running") await audioContext.resume();
  project.engine.play();
}
