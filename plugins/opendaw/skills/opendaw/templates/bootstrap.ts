// Boot the openDAW SDK in a browser page and create an empty project.
// The SDK's runtime files (worker, engine, stock plugins) are served under one folder, /opendaw by default, by the
// SDK's build tool wrapper (Vite: `openDAW()` from "@opendaw/studio-sdk/vite") or `npx opendaw-sdk copy <folder>`;
// pass that folder and your bundler's URL of processors.js (references/setup.md shows the Vite form). Adapt freely; MIT.
//
// Page requirements: a secure context and cross-origin isolation (SharedArrayBuffer), i.e. the page and
// everything it loads served with
//   Cross-Origin-Opener-Policy: same-origin
//   Cross-Origin-Embedder-Policy: require-corp
import { AnimationFrame } from "@opendaw/lib-dom";
import { AudioData } from "@opendaw/lib-dsp";
import { RuntimeNotifier, UUID } from "@opendaw/lib-std";
import { installRuntimeNotifier } from "./runtimeNotifier";
import { BpmDetector, type SampleMetaData } from "@opendaw/studio-adapters";
import {
  AudioWorklets, GlobalSampleLoaderManager, GlobalSoundfontLoaderManager, Project, SampleService,
  type EngineWorklet, type SampleProvider, type SoundfontProvider, type SoundfontService,
} from "@opendaw/studio-core";
import { WasmEngine } from "@opendaw/studio-core-wasm";
import { SdkAssets } from "@opendaw/studio-sdk";

export interface OpenDawUrls {
  /** The folder the SDK's runtime files are served under (default "/opendaw"): the same folder given to the
   *  build tool wrapper. It holds workers-main.js, engine/, plugins/ and nam.wasm. */
  base?: string;
  /** @opendaw/studio-core/processors.js (the meter and recording worklets) */
  worklets: string;
}

/** Rejects after `ms` with a message that names what did not answer. The SDK's boot promises never reject on
 *  their own (a wrong URL or a processor error leaves them pending), so every boot await gets one. */
function deadline(ms: number, what: string): Promise<never> {
  return new Promise((_, reject) => setTimeout(() => reject(new Error(`${what}: no answer in ${ms / 1000} s`)), ms));
}

/** Page-wide state lives on window, not in this module: a hot reload or a second copy of the module (another
 *  import URL) would otherwise start from empty and hit the SDK's "Workers are already installed" assert. */
const page = window as unknown as {
  __opendawInstall?: Promise<void>;
  __opendawContext?: Promise<{ audioContext: AudioContext; audioWorklets: AudioWorklets }> | null;
};

/** Once per page: the SDK asserts on a second Workers.install, so a failed install needs a page reload. */
export function installOpenDaw(urls: OpenDawUrls): Promise<void> {
  page.__opendawInstall ??= (async () => {
    // The SDK never starts the frame loop; without it the engine's main-thread view (position, isPlaying,
    // isRecording, meters) never updates.
    AnimationFrame.start(window);
    // SdkAssets.install starts the worker, installs the engine and loads the stock plugins' catalogue. The worker
    // start never rejects: a wrong folder, an HTML fallback page or a COEP-blocked script leaves it pending.
    const base = urls.base ?? SdkAssets.DefaultBase;
    await Promise.race([SdkAssets.install(base),
      deadline(15_000, `the SDK's files did not install from ${base} (reload the page after fixing it)`)]);
    AudioWorklets.install(urls.worklets);
  })();
  return page.__opendawInstall;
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
  /** Leave unset to take the output device's rate (a forced rate is resampled by the browser). The first call sets
   *  the page's rate; a later call asking for another rate throws. */
  sampleRate?: number;
  bpm?: number;
  /** After an engine crash the SDK starts a new worklet: the node returned earlier is dead from then on. */
  onEngineRestart?: (engineNode: EngineWorklet) => void;
}

export interface CreatedProject {
  project: Project;
  audioContext: AudioContext;
  /** The engine's AudioWorkletNode, already connected (output 0) to the destination. Tap output 0 to meter. */
  engineNode: EngineWorklet;
}

/** One engine context per page: WasmEngine registers its processor on the first context only, so a second
 *  AudioContext would have no engine. Every project of the page shares this one. */
function contextFor(options: CreateProjectOptions) {
  page.__opendawContext ??= (async () => {
    const audioContext = new AudioContext(options.sampleRate === undefined
      ? { latencyHint: 0 } : { latencyHint: 0, sampleRate: options.sampleRate });
    try {
      const audioWorklets = await Promise.race([AudioWorklets.createFor(audioContext), deadline(15_000, "worklet processors")]);
      if (!await WasmEngine.ensureReady(audioContext)) {
        const base = options.urls.base ?? SdkAssets.DefaultBase;
        throw new Error(`the WASM engine did not load: check ${base}/engine/wasm-processor.js and ` +
          `${base}/engine/wasm/engine.wasm (served as application/wasm), and the console's "WASM engine unavailable" warning`);
      }
      return { audioContext, audioWorklets };
    } catch (error) {
      await audioContext.close().catch(() => {});
      page.__opendawContext = null;
      throw error;
    }
  })();
  return page.__opendawContext;
}

export async function createProject(options: CreateProjectOptions): Promise<CreatedProject> {
  if (!crossOriginIsolated) throw new Error("page is not cross-origin isolated: serve it with COOP same-origin + COEP require-corp");
  // Without a notifier every SDK approve() answers yes and info()/notify() vanish. Install your own UI before
  // this point to replace the template's.
  if (!RuntimeNotifier.installed) installRuntimeNotifier(window);
  await installOpenDaw(options.urls);
  const { audioContext, audioWorklets } = await contextFor(options);
  if (options.sampleRate !== undefined && options.sampleRate !== audioContext.sampleRate) {
    // the page's one engine context keeps the rate of the first call; a project at another rate needs a new page
    throw new Error(`this page's AudioContext runs at ${audioContext.sampleRate} Hz; a project at ${options.sampleRate} Hz needs its own page load`);
  }
  const project = Project.new({
    audioContext,
    audioWorklets,
    sampleManager: new GlobalSampleLoaderManager(options.samples ?? sampleProviderFromBuffers(new Map())),
    soundfontManager: new GlobalSoundfontLoaderManager(options.soundfonts ?? noSoundfonts),
    sampleService: new SampleService(audioContext, BpmDetector.Unknown),
    soundfontService: soundfontServiceGuard,
  });
  try {
    if (options.bpm !== undefined) {
      const bpm = options.bpm;
      project.editing.modify(() => project.timelineBox.bpm.setValue(bpm));
    }
    // Without failedToStart a processor error before ready is only logged and the SDK restarts the worklet,
    // while engine.isReady() waits forever on the first one.
    let failed: (reason: unknown) => void = () => {};
    const failure = new Promise<never>((_, reject) => { failed = reject; });
    const engineNode = project.startAudioWorklet({
      unload: async () => {},
      load: worklet => options.onEngineRestart?.(worklet),
      failedToStart: event => failed(new Error(`the engine failed to start: ${String((event as ErrorEvent).message ?? event)}`)),
    }); // connects output 0 (main mix) to the destination
    await Promise.race([project.engine.isReady(), failure, deadline(30_000, "the engine")]);
    return { project, audioContext, engineNode };
  } catch (error) {
    project.terminate();
    throw error;
  }
}

/** Start the transport from a user gesture. engine.play() resumes only a "suspended" context (not Safari's
 *  "interrupted"), and resume() can resolve before the context runs (iOS Safari): wait for "running", or throw. */
export async function play(project: Project, audioContext: AudioContext): Promise<void> {
  if (audioContext.state !== "running") await audioContext.resume();
  if (audioContext.state !== "running") {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        audioContext.removeEventListener("statechange", onChange);
        reject(new Error("the AudioContext did not start: tap Play again"));
      }, 2_000);
      const onChange = () => {
        if (audioContext.state !== "running") return;
        clearTimeout(timer);
        audioContext.removeEventListener("statechange", onChange);
        resolve();
      };
      audioContext.addEventListener("statechange", onChange);
    });
  }
  project.engine.play();
}
