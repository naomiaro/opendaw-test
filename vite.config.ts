import {defineConfig, type Plugin} from "vite"
import react from "@vitejs/plugin-react"
import crossOriginIsolation from "vite-plugin-cross-origin-isolation"
import {readFileSync, existsSync, mkdirSync, writeFileSync, readdirSync, statSync} from "fs"
import {resolve, join, extname, sep} from "path"

// Dev-only sink for the audio-verify harness: PUT /__verify/<name>.wav writes
// the body to .verify-output/ so the audio-analyzer MCP can read it from disk.
// Never part of the production build (apply: "serve").
const MAX_VERIFY_BYTES = 150 * 1024 * 1024 // full-song float32 WAV ≈ 99 MB
const verifySink = (): Plugin => ({
    name: "verify-sink",
    apply: "serve",
    configureServer(server) {
        server.middlewares.use("/__verify", (req, res) => {
            const name = (req.url ?? "").replace(/^\//, "")
            // .json accepted alongside .wav for the samplerate-audit harness's
            // per-run summary upload (audit-<timestamp>.json) — everything else
            // about the sink (write path, size cap) is unchanged for either kind.
            if (req.method !== "PUT" || !/^[a-z0-9-]+\.(wav|json)$/.test(name)) {
                res.statusCode = req.method !== "PUT" ? 405 : 400
                res.end(req.method !== "PUT" ? "PUT only" : "bad name")
                return
            }
            const chunks: Buffer[] = []
            let size = 0
            req.on("data", (chunk: Buffer) => {
                if (res.writableEnded) return
                size += chunk.length
                if (size > MAX_VERIFY_BYTES) {
                    res.statusCode = 413
                    res.end("too large")
                    req.destroy()
                    return
                }
                chunks.push(chunk)
            })
            req.on("end", () => {
                if (res.writableEnded) return
                // Runs in the event loop, outside connect's try/catch — a sync
                // throw here (disk full, EACCES) would crash the dev server.
                try {
                    mkdirSync(resolve(__dirname, ".verify-output"), {recursive: true})
                    writeFileSync(resolve(__dirname, ".verify-output", name), Buffer.concat(chunks))
                    res.statusCode = 200
                    res.end("ok")
                } catch (err) {
                    console.error("[verify-sink] write failed:", String(err))
                    if (!res.writableEnded) {
                        res.statusCode = 500
                        res.end(`write error: ${String(err)}`)
                    }
                }
            })
            req.on("error", (err: unknown) => {
                console.error("[verify-sink] read failed:", String(err))
                if (!res.writableEnded) {
                    res.statusCode = 500
                    res.end("read error")
                }
            })
        })
    },
})

// A/B mechanism for the recording-alignment-audit harness (see recording-alignment-audit-debug-demo.tsx):
// when set to a directory laid out like node_modules (<dir>/@opendaw/<pkg>/{package.json,dist}),
// re-points @opendaw/* module resolution AND the wasm-engine dev asset route at it, so the same
// harness page can be run against two different SDK builds for A/B comparison.
// Dev-server only: the alias below is gated on `command === "serve"` so a production build
// never pairs override JS with the installed WASM assets wasmEngineEmit reads from WASM_DIST.
const sdkDistOverride = process.env.SDK_DIST_OVERRIDE

// Serves the WASM engine artifacts shipped in @opendaw/studio-core-wasm's dist/ under
// /wasm-engine (dev: middleware straight from node_modules, or SDK_DIST_OVERRIDE when set;
// build: emitFile the wasm/ tree). Nothing binary is committed; loadEngineModules(base="/wasm-engine")
// fetches /wasm-engine/wasm/engine.wasm + /wasm-engine/wasm/plugins/device_*.wasm.
const WASM_DIST = resolve(__dirname, "node_modules/@opendaw/studio-core-wasm/dist")
// Dev-only asset root — wasmEngineEmit (build-only, below) always reads from WASM_DIST regardless
// of the override, since SDK_DIST_OVERRIDE is a dev-server-only mechanism.
const WASM_DEV_DIST = sdkDistOverride ? resolve(sdkDistOverride, "@opendaw/studio-core-wasm/dist") : WASM_DIST
// Dev serves ONLY the wasm/ subtree the build emits, so dev and prod expose the same surface
// (the processor/offline-worker URLs are handled by Vite's own ?url pipeline, not this middleware).
const WASM_SERVE_ROOT = resolve(WASM_DEV_DIST, "wasm")
const MIME: Record<string, string> = {".wasm": "application/wasm", ".js": "text/javascript", ".map": "application/json"}

const wasmEngineAssets = (): Plugin => ({
    name: "wasm-engine-assets",
    apply: "serve",
    configureServer(server) {
        server.middlewares.use("/wasm-engine", (req, res, next) => {
            // Runs outside connect's try/catch — a sync throw kills the dev server.
            try {
                const rel = (req.url ?? "/").split("?")[0].replace(/^\/+/, "")
                const file = resolve(WASM_DEV_DIST, rel)
                if (!(file === WASM_SERVE_ROOT || file.startsWith(WASM_SERVE_ROOT + sep)) || !existsSync(file) || !statSync(file).isFile()) {
                    return next()
                }
                res.setHeader("Content-Type", MIME[extname(file)] ?? "application/octet-stream")
                res.end(readFileSync(file))
            } catch (err) {
                console.error("[wasm-engine-assets] serve failed:", String(err))
                next()
            }
        })
    }
})

// Build-time counterpart: emit the wasm/ subtree so production serves /wasm-engine/wasm/**.
const wasmEngineEmit = (): Plugin => ({
    name: "wasm-engine-emit",
    apply: "build",
    buildStart() {
        const root = resolve(WASM_DIST, "wasm")
        if (!existsSync(root)) {
            this.warn("wasm-engine-emit: no artifacts in node_modules/@opendaw/studio-core-wasm/dist/wasm — WASM engine will be unavailable in the build")
            return
        }
        const walk = (dir: string): string[] =>
            readdirSync(dir).flatMap(name => {
                const full = join(dir, name)
                return statSync(full).isDirectory() ? walk(full) : [full]
            })
        for (const full of walk(root)) {
            if (extname(full) !== ".wasm") continue
            const rel = full.slice(WASM_DIST.length + 1).split("\\").join("/") // e.g. wasm/plugins/device_x.wasm
            this.emitFile({type: "asset", fileName: `wasm-engine/${rel}`, source: readFileSync(full)})
        }
    }
})

// Only load SSL certs if they exist (for local dev)
const certKeyPath = "localhost-key.pem"
const certPath = "localhost.pem"
const hasLocalCerts = existsSync(certKeyPath) && existsSync(certPath)

export default defineConfig(({command}) => ({
    // For GitHub Pages deployment: set base to '/repo-name/' or use env variable
    // For local dev and production on custom domain, use '/'
    base: process.env.VITE_BASE_PATH || '/',
    resolve: {
        alias: [
            {find: "@", replacement: resolve(__dirname, "./src")},
            ...(sdkDistOverride && command === "serve"
                ? [{find: /^@opendaw\/(.+)$/, replacement: resolve(sdkDistOverride, "@opendaw") + "/$1"}]
                : [])
        ]
    },
    build: {
        rollupOptions: {
            input: {
                main: resolve(__dirname, "index.html"),
                effects: resolve(__dirname, "effects-demo.html"),
                trackEditing: resolve(__dirname, "track-editing-demo.html"),
                recordingApi: resolve(__dirname, "recording-api-react-demo.html"),
                drumScheduling: resolve(__dirname, "drum-scheduling-demo.html"),
                looping: resolve(__dirname, "looping-demo.html"),
                timebase: resolve(__dirname, "timebase-demo.html"),
                tempoAutomation: resolve(__dirname, "tempo-automation-demo.html"),
                timeSignature: resolve(__dirname, "time-signature-demo.html"),
                clipFades: resolve(__dirname, "clip-fades-demo.html"),
                mixerGroups: resolve(__dirname, "mixer-groups-demo.html"),
                midiRecording: resolve(__dirname, "midi-recording-demo.html"),
                midiEffects: resolve(__dirname, "midi-effects-demo.html"),
                midiEffectsRendered: resolve(__dirname, "midi-effects-rendered-demo.html"),
                midiOverview: resolve(__dirname, "midi-demos.html"),
                spielwerk: resolve(__dirname, "spielwerk-demo.html"),
                loopRecording: resolve(__dirname, "loop-recording-demo.html"),
                swipeComping: resolve(__dirname, "swipe-comping-demo.html"),
                trackAutomation: resolve(__dirname, "track-automation-demo.html"),
                liveAutomationRecording: resolve(__dirname, "live-automation-recording-demo.html"),
                clipLooping: resolve(__dirname, "clip-looping-demo.html"),
                jamArrangement: resolve(__dirname, "jam-arrangement-demo.html"),
                timePitch: resolve(__dirname, "time-pitch-demo.html"),
                warpVarispeed: resolve(__dirname, "warp-varispeed-demo.html"),
                warpGridFollowsFile: resolve(__dirname, "warp-grid-follows-file-demo.html"),
                warpTimestretch: resolve(__dirname, "warp-timestretch-demo.html"),
                warpOverview: resolve(__dirname, "warp-demos.html"),
                warpSignalsmith: resolve(__dirname, "warp-signalsmith-demo.html"),
                werkstatt: resolve(__dirname, "werkstatt-demo.html"),
                apparat: resolve(__dirname, "apparat-demo.html"),
                neon: resolve(__dirname, "neon-demo.html"),
                cubed: resolve(__dirname, "cubed-demo.html"),
                nano: resolve(__dirname, "nano-demo.html"),
                export: resolve(__dirname, "export-demo.html"),
                compLanesDebug: resolve(__dirname, "comp-lanes-debug-demo.html"),
                fadeOutEndOfFileDebug: resolve(__dirname, "fade-out-end-of-file-debug-demo.html"),
                pureWebaudioTargetDebug: resolve(__dirname, "pure-webaudio-target-debug-demo.html"),
                pluginDelayCompensationDebug: resolve(__dirname, "plugin-delay-compensation-debug-demo.html"),
                renderSectionLatencyDebug: resolve(__dirname, "render-section-latency-debug-demo.html"),
                exportRegressionAuditDebug: resolve(__dirname, "export-regression-audit-debug-demo.html"),
                sharedSourceDoubleProcessDebug: resolve(__dirname, "shared-source-double-process-debug-demo.html"),
                voiceFadeinClipFadeinProductDebug: resolve(__dirname, "voice-fadein-clip-fadein-product-debug-demo.html"),
                timePitchStartPositionDebug: resolve(__dirname, "time-pitch-start-position-debug-demo.html"),
                audioVerifyDebug: resolve(__dirname, "audio-verify-debug.html"),
                recordingFinalizeDebug: resolve(__dirname, "recording-finalize-debug-demo.html"),
                recordingHiddenWindowDebug: resolve(__dirname, "recording-hidden-window-debug-demo.html"),
                wasmEnsureReadySecondContextDebug: resolve(__dirname, "wasm-ensure-ready-second-context-debug-demo.html"),
                metronomeStaleClickDebug: resolve(__dirname, "metronome-stale-click-debug-demo.html"),
                automationSimplifierDebug: resolve(__dirname, "automation-simplifier-debug-demo.html"),
                samplerateAudit: resolve(__dirname, "samplerate-audit-debug-demo.html"),
                recordingAlignmentAudit: resolve(__dirname, "recording-alignment-audit-debug-demo.html"),
                midiInputAlignmentAudit: resolve(__dirname, "midi-input-alignment-audit-debug-demo.html"),
                midiOutputTimingAudit: resolve(__dirname, "midi-output-timing-audit-debug-demo.html"),
                midiAudioCombinedAudit: resolve(__dirname, "midi-audio-combined-audit-debug-demo.html"),
                midiEffectPlacementAudit: resolve(__dirname, "midi-effect-placement-audit-debug-demo.html"),
                midiEffectSemanticsAudit: resolve(__dirname, "midi-effect-semantics-audit-debug-demo.html"),
                loudnessMeterAudit: resolve(__dirname, "loudness-meter-audit-debug-demo.html"),
                inputLatencyCalibrationDebugDemo: resolve(__dirname, "input-latency-calibration-debug-demo.html"),
                workletClockDebug: resolve(__dirname, "worklet-clock-debug-demo.html"),
                chromiumWatchedIssuesDebug: resolve(__dirname, "chromium-watched-issues-debug-demo.html"),
                layerDeleteSoakDebug: resolve(__dirname, "layer-delete-soak-debug-demo.html"),
                paramWriteEnabledFlipDebug: resolve(__dirname, "param-write-enabled-flip-debug-demo.html"),
                monitoringMonoReturnDebug: resolve(__dirname, "monitoring-mono-return-debug-demo.html"),
                monitorPanLawDebug: resolve(__dirname, "monitor-pan-law-debug-demo.html"),
                captureArmedWithoutInputDebug: resolve(__dirname, "capture-armed-without-input-debug-demo.html"),
                streamSourceChannelsDebug: resolve(__dirname, "stream-source-channels-debug-demo.html"),
                automationSuspendedAfterStopDebug: resolve(__dirname, "automation-suspended-after-stop-debug-demo.html"),
                nanoPlayModesDebug: resolve(__dirname, "nano-play-modes-debug-demo.html"),
                stretchPlacementDebug: resolve(__dirname, "stretch-placement-debug-demo.html"),
                fadeInCutRegionDebug: resolve(__dirname, "fade-in-cut-region-debug-demo.html"),
                skillTemplatesDebug: resolve(__dirname, "skill-templates-debug-demo.html"),
                stopPathsDebug: resolve(__dirname, "stop-paths-debug-demo.html"),
                skillClaimsDebug: resolve(__dirname, "skill-claims-debug-demo.html"),
                wasmEngine: resolve(__dirname, "wasm-engine-demo.html"),
                modulation: resolve(__dirname, "modulation-demo.html"),
                convolver: resolve(__dirname, "convolver-demo.html"),
                bpmDetect: resolve(__dirname, "bpm-detect-demo.html")
            },
            output: {
                manualChunks: (id) => {
                    // Only split OpenDAW packages, let Vite handle React/UI libraries automatically
                    if (id.includes('node_modules')) {
                        // Split large OpenDAW packages
                        if (id.includes('@opendaw/studio-core')) {
                            return 'opendaw-core';
                        }
                        if (id.includes('@opendaw/studio-boxes')) {
                            return 'opendaw-boxes';
                        }
                        if (id.includes('@opendaw/studio-adapters')) {
                            return 'opendaw-adapters';
                        }
                        if (id.includes('@opendaw/lib-')) {
                            return 'opendaw-libs';
                        }
                    }
                    // Let Vite handle all other chunking automatically
                    return undefined;
                }
            }
        }
    },
    server: {
        port: 5173,
        host: "localhost",
        // Only use HTTPS with local certs in dev mode
        ...(hasLocalCerts && {
            https: {
                key: readFileSync(certKeyPath),
                cert: readFileSync(certPath)
            }
        }),
        headers: {
            "Cross-Origin-Opener-Policy": "same-origin",
            "Cross-Origin-Embedder-Policy": "require-corp"
        },
        fs: {
            // Allow serving files from the entire workspace
            allow: [".."]
        }
    },
    plugins: [
        react(),
        crossOriginIsolation(),
        verifySink(),
        wasmEngineAssets(),
        wasmEngineEmit()
    ]
}))
