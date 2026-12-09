import { assert, Progress, UUID } from "@opendaw/lib-std";
import { Promises } from "@opendaw/lib-runtime";
import { PPQN } from "@opendaw/lib-dsp";
import { BpmDetector, PluginCatalogue, SampleMetaData, SoundfontMetaData } from "@opendaw/studio-adapters";
import type { AudioData } from "@opendaw/lib-dsp";
import { audioBufferToAudioData } from "./audioUtils";
import {
  AudioWorklets,
  GlobalSampleLoaderManager,
  GlobalSoundfontLoaderManager,
  Project,
  Workers,
  SampleProvider,
  SoundfontProvider,
  SampleService,
  SampleStorage,
} from "@opendaw/studio-core";
import type { SoundfontService } from "@opendaw/studio-core";
import { AnimationFrame } from "@opendaw/lib-dom";
import { createHiddenSafeFrameDriver } from "./hiddenSafeFrameDriver";
import { resolveFrameDriver, resolveFrameEvery, type FrameDriverKind } from "./frameDriverParams";
import { installBfcacheReloadGuard } from "./bfcacheReloadGuard";
import { installFreezeClockCheck } from "./freezeClockCheck";
import { showClockSlowNotice } from "./clockSlowNotice";
import { installRuntimeNotifier } from "./runtimeNotifier";
import { createThrottledFrames } from "./frameScheduler";
import { testFeatures } from "../features";
import { ensureWasmReady } from "./wasmEngine";
import { SdkAssets } from "@opendaw/studio-sdk";
import { withDeadline } from "./deadline";
import { clearStoredSamples } from "./storedSamples";

import WorkletsUrl from "@opendaw/studio-core/processors.js?url";

/**
 * Configuration options for custom sample loading
 */
export interface ProjectSetupOptions {
  /**
   * Map of local audio buffers for sample loading.
   * Key: UUID string, Value: AudioBuffer
   */
  localAudioBuffers?: Map<string, AudioBuffer>;

  /**
   * Optional custom BPM for the project (default: 120)
   */
  bpm?: number;

  /**
   * Optional status update callback for progress messages
   */
  onStatusUpdate?: (status: string) => void;

  /**
   * Optional forced AudioContext sample rate, e.g. for sample-rate-alignment
   * audit sessions (see debug/2026-08-27-sample-rate-alignment-audit/note.md). Threaded into
   * `new AudioContext({ sampleRate })`. Omit for default (device-native) rate —
   * browsers reject unsupported rates by throwing from the AudioContext
   * constructor, which surfaces as an initialization failure.
   */
  audioContextSampleRate?: number;

  /** Called with the engine worklet node right after it connects to the destination (audit taps). */
  engineTap?: (engineNode: AudioNode) => void;

  /**
   * What drives the SDK's `AnimationFrame`. `"window"` (the default) is the SDK's own path:
   * the real animation frame, which stops while the page is hidden. `"hidden-safe"` is the
   * real frame while the page is visible and a worker tick while it is hidden and the
   * transport active, so the engine's main-thread sync keeps running behind another tab or
   * window; `"throttled"` delivers every Nth real frame (`?frameEvery=N`, default 2), for a
   * sweep that wants a slower engine sync than the display gives. Absent, the page URL's
   * `?frameDriver=` decides, so any demo and any standing sweep can opt in from its URL.
   */
  frameDriver?: FrameDriverKind;
}

export type { FrameDriverKind } from "./frameDriverParams";

/**
 * Result of OpenDAW project setup
 */
export interface ProjectSetupResult {
  project: Project;
  audioContext: AudioContext;
  /** The frame driver this page runs on. */
  frameDriver: FrameDriverKind;
}

/**
 * Initialize OpenDAW with all required setup steps.
 * This includes:
 * - AnimationFrame initialization (required for observables)
 * - Workers and Worklets installation
 * - Feature testing
 * - AudioContext creation
 * - Sample and soundfont manager setup
 * - Project creation and engine initialization
 *
 * @param options - Optional configuration for custom sample loading and BPM
 * @returns Promise resolving to initialized Project and AudioContext
 * @throws Error if initialization fails or features are not supported
 *
 * @example
 * ```typescript
 * // Basic setup
 * const { project, audioContext } = await initializeOpenDAW();
 *
 * // With custom audio buffers
 * const localBuffers = new Map<string, AudioBuffer>();
 * localBuffers.set(uuidString, audioBuffer);
 *
 * const { project, audioContext } = await initializeOpenDAW({
 *   localAudioBuffers: localBuffers,
 *   bpm: 90,
 *   onStatusUpdate: (status) => console.log(status)
 * });
 * ```
 */
export async function initializeOpenDAW(options: ProjectSetupOptions = {}): Promise<ProjectSetupResult> {
  const { localAudioBuffers, bpm = 120, onStatusUpdate, audioContextSampleRate, engineTap } = options;
  const frameDriver = resolveFrameDriver(options.frameDriver, window.location.search);

  // A page restored from the back/forward cache runs its worklet clock at half speed
  // (Chromium 575891839), so a restored page reloads itself. Installed before the first
  // await so a restore during boot is caught too.
  installBfcacheReloadGuard(window, () => window.location.reload());

  // The SDK's questions get a person's answer. With nothing installed `approve` resolves yes, and a recording that
  // could not be stored is then offered as a download again and again (see runtimeNotifier.ts).
  installRuntimeNotifier(window);

  console.log("========================================");
  console.log("openDAW -> headless -> initializing");
  console.log("WorkletsUrl", WorkletsUrl);
  console.log("crossOriginIsolated:", crossOriginIsolated);
  console.log("SharedArrayBuffer available:", typeof SharedArrayBuffer !== "undefined");
  console.log("========================================");

  // CRITICAL: Ensure cross-origin isolation is enabled
  assert(crossOriginIsolated, "window must be crossOriginIsolated");

  // CRITICAL: Start the AnimationFrame loop for observable updates. The hidden-safe driver
  // reads the engine's flags through `activeEngine`, assigned once the project exists.
  console.debug("Starting AnimationFrame loop (" + frameDriver + ")...");
  let activeEngine: Project["engine"] | null = null;
  const driver = frameDriver === "hidden-safe"
    ? createHiddenSafeFrameDriver(() => activeEngine !== null
      && (activeEngine.isPlaying.getValue() || activeEngine.isRecording.getValue() || activeEngine.isCountingIn.getValue()))
    : null;
  const owner: unknown = driver !== null ? driver
    : frameDriver === "throttled"
      ? createThrottledFrames(resolveFrameEvery(window.location.search), { requestFrame: (cb) => window.requestAnimationFrame(cb), cancelFrame: (id) => window.cancelAnimationFrame(id) })
      : window;
  AnimationFrame.start(owner as Window);
  console.debug("AnimationFrame started!");

  onStatusUpdate?.("Booting...");

  // The SDK's runtime files, served under /opendaw by its Vite plugin (openDAW() in vite.config.ts):
  // SdkAssets.install() installs the worker (Workers.install), the WASM engine's processor, offline and
  // job workers (WasmEngine.install), nam.wasm and the stock plugins' catalogue (PluginPackages.serve).
  // It must run BEFORE the first startAudioWorklet(): EngineWorklet reads EngineVariant.current() at
  // construction time. The meter and recording worklets are still installed from processors.js.
  await withDeadline(SdkAssets.install(), 30_000, "SDK runtime files");
  // A catalogue that is unreachable is only warned about inside install(); without it every stock device fails later.
  if (!PluginCatalogue.isInstalled()) throw new Error("The stock plugin catalogue is not installed (/opendaw/plugins/catalogue.json)");
  AudioWorklets.install(WorkletsUrl);

  // Test browser features
  const { status: testStatus, error: testError } = await Promises.tryCatch(testFeatures());
  if (testStatus === "rejected") {
    throw new Error(`Could not test features: ${testError}`);
  }

  // The SDK stores every sample it loads and removes none. The demos never read
  // one back, so sweep them here: after the check that the browser has the file
  // system at all, and before this page stores any sample of its own.
  const storedSamples = await clearStoredSamples({
    locks: "locks" in navigator ? navigator.locks : undefined,
    deleteFolder: path => Workers.Opfs.delete(path),
    folderExists: path => Workers.Opfs.exists(path),
    folder: SampleStorage.Folder,
  });
  if (storedSamples.startsWith("failed")) {
    console.warn("Stored samples were not cleared (" + storedSamples + "). The page loads as usual.");
  } else {
    console.debug("Stored samples: " + storedSamples);
  }

  // Create AudioContext
  const audioContext = new AudioContext(
    audioContextSampleRate !== undefined
      ? { latencyHint: 0, sampleRate: audioContextSampleRate }
      : { latencyHint: 0 }
  );
  console.debug(`AudioContext state: ${audioContext.state}, sampleRate: ${audioContext.sampleRate}`);
  // A page Chrome froze and resumed can come back with the worklet clock at half speed (Chromium
  // 575891839, comment #3). The page keeps what the visitor had on it, so this only tells them.
  installFreezeClockCheck(document, audioContext, (ratio) => showClockSlowNotice(document, ratio, () => window.location.reload()));

  onStatusUpdate?.("Installing audio worklets...");

  // Create audio worklets
  const { status: workletStatus, error: workletError } = await Promises.tryCatch(AudioWorklets.createFor(audioContext));
  if (workletStatus === "rejected") {
    throw new Error(`Could not install Worklets: ${workletError}`);
  }

  // Create sample manager with optional local audio buffer support
  const sampleProvider: SampleProvider = {
    fetch: async (uuid: UUID.Bytes, _progress: Progress.Handler): Promise<[AudioData, SampleMetaData]> => {
      const uuidString = UUID.toString(uuid);
      console.debug(`Sample manager fetch called for UUID: ${uuidString}`);

      // Check if we have a local audio buffer for this UUID
      if (localAudioBuffers) {
        const audioBuffer = localAudioBuffers.get(uuidString);

        if (audioBuffer) {
          console.debug(
            `Found local audio buffer for ${uuidString}, channels: ${audioBuffer.numberOfChannels}, duration: ${audioBuffer.duration}s`
          );
          const audioData = audioBufferToAudioData(audioBuffer);
          const metadata: SampleMetaData = {
            name: uuidString,
            bpm,
            duration: audioBuffer.duration,
            sample_rate: audioBuffer.sampleRate,
            origin: "import"
          };
          return [audioData, metadata];
        }
      }

      // No local buffer found — warn instead of hitting the OpenDAW API (CORS fails in dev)
      console.warn(`No local audio buffer found for UUID: ${uuidString}. The sample will not be available.`);
      throw new Error(`Sample not found locally: ${uuidString}`);
    }
  };
  const sampleManager = new GlobalSampleLoaderManager(sampleProvider);

  // Create soundfont manager.
  // OpenSoundfontAPI was removed from @opendaw/studio-core in SDK 0.0.155 (moved into the
  // app-studio package). It fetched from api.opendaw.studio (CORS issues in dev) and none of
  // the demos use soundfont instruments, so this provider is never exercised — reject with a
  // clear message, mirroring how sampleProvider handles the no-local case.
  const soundfontProvider: SoundfontProvider = {
    fetch: async (uuid: UUID.Bytes, _progress: Progress.Handler): Promise<[ArrayBuffer, SoundfontMetaData]> => {
      const uuidString = UUID.toString(uuid);
      // Warn before throwing (matches sampleProvider) — the SDK loader also logs the rejection,
      // but a descriptive pre-throw line keeps both providers symmetric.
      console.warn(`No soundfont available for UUID: ${uuidString}. Soundfont loading is disabled in opendaw-headless.`);
      throw new Error(`Soundfont not available locally: ${uuidString}. Soundfont loading is disabled in opendaw-headless.`);
    }
  };
  const soundfontManager = new GlobalSoundfontLoaderManager(soundfontProvider);

  onStatusUpdate?.("Creating project...");

  // Clear persisted engine preferences before project creation so demos start fresh.
  // This prevents settings from a previous session affecting the current demo.
  try {
    localStorage.removeItem("engine-preferences");
  } catch (error) {
    // Storage-blocked contexts (sandboxed iframe, storage disabled) throw a raw
    // SecurityError here. A stale persisted flag can't exist in such a context
    // either, so there is nothing to clear — warn and continue.
    console.warn("localStorage unavailable — cannot clear persisted engine preferences: " + String(error));
  }

  // Create sample service (0.0.124+: required for recording finalization).
  // 0.0.167 requires a BpmDetector: it only runs in importFile when no bpm is
  // given, and every path that reaches importFile in this repo supplies an
  // explicit bpm (recording finalization via importRecording, which delegates
  // to importFile with the capture bpm), so the no-op detector never runs. To
  // get real tempo detection for bpm-less imports, mirror the studio app:
  // new WasmBpmDetector(<url of studio-core-wasm/dist/wasm/stretch_wasm.wasm>).
  const sampleService = new SampleService(audioContext, BpmDetector.Unknown);
  // Skip SoundfontService — its constructor fetches from api.opendaw.studio (CORS issues
  // in dev, and none of the demos use soundfont instruments). The SDK declares
  // soundfontService in ProjectEnv but never reads it internally (verified in 0.0.128).
  // Proxy guard ensures a clear error if a future SDK version starts accessing it.
  const soundfontService = new Proxy({} as SoundfontService, {
    get(_target, prop) {
      throw new Error(
        `SoundfontService.${String(prop)} was accessed, but SoundfontService is disabled. ` +
        `Its constructor fetches from api.opendaw.studio (CORS issues in dev). ` +
        `To enable, replace this proxy with: new SoundfontService()`
      );
    },
  });

  // Create project
  const audioWorklets = AudioWorklets.get(audioContext);
  const project = Project.new({
    audioContext,
    sampleManager,
    soundfontManager,
    audioWorklets,
    sampleService,
    soundfontService,
  });

  // Set BPM if custom value provided
  if (bpm !== 120) {
    project.editing.modify(() => {
      project.timelineBox.bpm.setValue(bpm);
    });
  }

  onStatusUpdate?.("Compiling WASM engine...");
  // Compile + fetch of the wasm binaries has no ceiling of its own — a processor that
  // compiles but errors at worklet construction would otherwise hang every page load
  // at "Compiling WASM engine..." forever. Generous budget: this covers first-visit
  // cold fetch of the wasm binaries, not just compilation.
  const wasmReady = await withDeadline(
    ensureWasmReady(audioContext),
    60_000,
    "WASM engine compile"
  );
  if (!wasmReady) {
    // WasmEngine.ensureReady() (@opendaw/studio-core-wasm) already logs
    // `console.warn("WASM engine unavailable:", error)` on the failure path — no need to
    // duplicate it here, just point the thrown error at it.
    throw new Error(
      "WASM engine failed to initialize (artifacts missing or compilation failed). " +
        "There is no TypeScript fallback — check that /opendaw/engine/wasm is served " +
        "(the SDK's openDAW() Vite plugin) and that the browser supports WebAssembly. " +
        "See the 'WASM engine unavailable' console warning for the underlying error."
    );
  }

  onStatusUpdate?.("Starting engine...");

  // Start audio worklet and wait for engine to be ready. startAudioWorklet() connects the
  // worklet to audioContext.destination output 0 internally (Project.js) before returning it.
  const engineWorklet = project.startAudioWorklet();
  engineTap?.(engineWorklet);
  // engine.isReady() resolves once the worklet reports ready, or HANGS forever — it never
  // rejects. A processor that compiles cleanly but throws during worklet construction
  // (e.g. inside processorOptions handling) would otherwise stick every page at "Starting
  // engine..." with no error surfaced. 30s matches the previous switchEngine() REBOOT_TIMEOUT_MS.
  await withDeadline(project.engine.isReady(), 30_000, "engine boot");

  console.debug("Engine is ready!");
  onStatusUpdate?.("Loading tracks...");

  // Resume AudioContext on first user interaction if it starts suspended
  // (browsers require a user gesture before audio can play)
  if (audioContext.state === "suspended") {
    const resume = () => {
      audioContext.resume();
      document.removeEventListener("click", resume);
      document.removeEventListener("keydown", resume);
    };
    document.addEventListener("click", resume);
    document.addEventListener("keydown", resume);
  }

  // First-click guarantee: the document-level resume listener above fires AFTER React's
  // click handler (bubble order), so a demo's very first Play click calls engine.play()
  // while the context is still suspended. The SDK's facade play() resumes a "suspended"
  // context itself (measured on 0.0.192; an earlier release lost that first command),
  // but not one in another non-running state (Safari's "interrupted"). Wrap the
  // persistent facade's play() to resume any non-running context first — one central
  // guarantee instead of `await resume()` at every demo call site. resume() here always
  // runs inside a user gesture (the click that invoked the handler), so autoplay
  // policy is satisfied.
  // The hidden-safe driver: the engine's flags arrive through the sync the driver pumps, so a
  // transport request issued while the page is hidden and idle is counted as activity itself.
  if (driver !== null) {
    activeEngine = project.engine;
    for (const observable of [project.engine.isPlaying, project.engine.isRecording, project.engine.isCountingIn]) {
      observable.subscribe(() => driver.activityChanged());
    }
    const engine = project.engine;
    const facadeStop = engine.stop.bind(engine);
    engine.stop = (reset?: boolean): void => { driver.transportRequested(); facadeStop(reset); };
    const facadeSetPosition = engine.setPosition.bind(engine);
    engine.setPosition = (position): void => { driver.transportRequested(); facadeSetPosition(position); };
    const facadePrepareRecording = engine.prepareRecordingState.bind(engine);
    engine.prepareRecordingState = (countIn: boolean): void => { driver.transportRequested(); facadePrepareRecording(countIn); };
    const facadeStopRecording = engine.stopRecording.bind(engine);
    engine.stopRecording = (): void => { driver.transportRequested(); facadeStopRecording(); };
  }

  const facadePlay = project.engine.play.bind(project.engine);
  project.engine.play = (): void => {
    driver?.transportRequested();
    if (audioContext.state === "running") {
      facadePlay();
      return;
    }
    void audioContext.resume()
      .then(facadePlay)
      .catch(e => console.error("[projectSetup] play resume failed: " + String(e)));
  };

  // Same fix, same reason: clip-launcher demos have no Play button — the
  // first user gesture on a fresh load is a clip-cell click, and
  // scheduleClipPlay forwards straight to the worklet with no resume of its
  // own (unlike play(), which the SDK's EngineFacade already resumes
  // internally). Wrap scheduleClipStop too for symmetry, though stopping a
  // clip can't itself be the first gesture in practice.
  const facadeScheduleClipPlay = project.engine.scheduleClipPlay.bind(project.engine);
  project.engine.scheduleClipPlay = (clipIds): void => {
    driver?.transportRequested();
    if (audioContext.state === "running") {
      facadeScheduleClipPlay(clipIds);
      return;
    }
    void audioContext.resume()
      .then(() => facadeScheduleClipPlay(clipIds))
      .catch(e => console.error("[projectSetup] clip launch resume failed: " + String(e)));
  };
  const facadeScheduleClipStop = project.engine.scheduleClipStop.bind(project.engine);
  project.engine.scheduleClipStop = (trackIds): void => {
    driver?.transportRequested();
    if (audioContext.state === "running") {
      facadeScheduleClipStop(trackIds);
      return;
    }
    void audioContext.resume()
      .then(() => facadeScheduleClipStop(trackIds))
      .catch(e => console.error("[projectSetup] clip stop resume failed: " + String(e)));
  };

  return { project, audioContext, frameDriver };
}

/**
 * Loops the timeline over the longest audio track: sets the loop end and switches the loop on.
 *
 * A fresh project's loop area is disabled and ends at 15360 PPQN (four 4/4 bars), so both
 * are written here: playback of a loaded song wraps to the start when the longest track ends.
 * A demo that wants no loop sets `loopArea.enabled` to false after loading.
 * With no buffers (every track failed to load) nothing is written and the loop
 * stays as it was.
 *
 * @param project - The OpenDAW project instance
 * @param audioBuffers - Map of audio buffers (UUID string -> AudioBuffer)
 * @param bpm - Optional BPM override (defaults to project's current BPM)
 *
 * @example
 * ```typescript
 * // After loading tracks
 * const audioBuffers = new Map<string, AudioBuffer>();
 * audioBuffers.set(uuid1, buffer1);
 * audioBuffers.set(uuid2, buffer2);
 *
 * // Set loop end to longest track
 * setLoopEndFromTracks(project, audioBuffers);
 * ```
 */
export function setLoopEndFromTracks(project: Project, audioBuffers: Map<string, AudioBuffer>, bpm?: number): void {
  if (audioBuffers.size === 0) {
    console.warn("No audio buffers provided to setLoopEndFromTracks");
    return;
  }

  // Get BPM from project if not provided
  const effectiveBpm = bpm ?? project.timelineBox.bpm.getValue();

  // Calculate the max duration from the audio buffers
  const maxDurationSeconds = Math.max(...Array.from(audioBuffers.values()).map(buf => buf.duration));

  // Convert to PPQN (loopArea.to is an Int32 field)
  const loopEndInPPQN = Math.round(PPQN.secondsToPulses(maxDurationSeconds, effectiveBpm));

  // Set the loop end and enable the loop in a transaction
  project.editing.modify(() => {
    project.timelineBox.loopArea.to.setValue(loopEndInPPQN);
    project.timelineBox.loopArea.enabled.setValue(true);
  });

  console.debug(
    `[setLoopEndFromTracks] Set loop end to ${loopEndInPPQN} PPQN (${maxDurationSeconds.toFixed(2)}s at ${effectiveBpm} BPM)`
  );
}
