import { WasmEngine } from "@opendaw/studio-core-wasm";

// The engine's processor, workers and wasm binaries are installed by `SdkAssets.install()` (initializeOpenDAW),
// served under /opendaw by the SDK's Vite plugin. These wrappers keep the engine's readiness behind one module so
// tests can mock it without importing the worklet classes.

/** Compile the wasm modules + register the processor. false ⇒ artifacts unavailable. */
export function ensureWasmReady(ctx: BaseAudioContext): Promise<boolean> {
  return WasmEngine.ensureReady(ctx);
}

export function isWasmReady(): boolean { return WasmEngine.isReady(); }
