import {Option, UUID} from "@opendaw/lib-std"
import type {ExportConfiguration, ExportStemConfiguration} from "@opendaw/studio-adapters"
import type {AudioUnitBox} from "@opendaw/studio-boxes"
import type {Project} from "@opendaw/studio-core"
import {RenderScheduler, type SchedulerStatus} from "../midiEffects/renderScheduler"
import {BPM, type Instrument, PASS_PPQN, PASSES, RENDER_WINDOW_PASSES} from "./pattern"
import {type MoveId, type Slot, slotsFor} from "./moves"
import {type PassRead, readPass, SILENT_LEVEL, slotEndFrame} from "./readPasses"

const SETTLE_MS = 150

type RemoveMaximizer = typeof import("../audit/midiEffectChain").removeMasterMaximizer

export const INSTRUMENTS: ReadonlyArray<Instrument> = ["kick", "snare", "hat", "bass"]

export type PassReads = ReadonlyArray<{ readonly pass: number; readonly read: PassRead }>

// The left channel of each stereo stem pair, named by the order the stems were configured in.
export const splitStems = (
    channels: Float32Array[], order: ReadonlyArray<Instrument>
): Record<Instrument, Float32Array> => {
    if (channels.length !== order.length * 2) {
        throw new Error(`expected ${order.length * 2} channels for ${order.length} stems, got ${channels.length}`)
    }
    const stems = {} as Record<Instrument, Float32Array>
    order.forEach((instrument, index) => {stems[instrument] = channels[index * 2]})
    return stems
}

/**
 * A render that is short or silent would read as passes of "skipped": throws when a slot's window runs past its stem,
 * or when a stem holds nothing at all while the instrument has a plain slot (a written note that always plays).
 */
export const assertStemsUsable = (
    stems: Readonly<Record<Instrument, Float32Array>>, sampleRate: number,
    passStarts: ReadonlyArray<number>, slots: ReadonlyArray<Slot>, bpm: number
): void => {
    for (const passStart of passStarts) {
        for (const slot of slots) {
            const end = slotEndFrame(slot, passStart, sampleRate, bpm)
            if (end > stems[slot.instrument].length) {
                throw new Error(`the ${slot.instrument} stem is ${stems[slot.instrument].length} frames long, `
                    + `the window of ${slot.id} runs to frame ${end}`)
            }
        }
    }
    for (const instrument of INSTRUMENTS) {
        if (!slots.some(slot => slot.instrument === instrument && slot.kind === "plain")) continue
        const stem = stems[instrument]
        let peak = 0
        for (let i = 0; i < stem.length && peak < SILENT_LEVEL; i++) peak = Math.max(peak, Math.abs(stem[i]))
        if (peak < SILENT_LEVEL) throw new Error(`the ${instrument} stem is silent over the whole render`)
    }
}

const removeMaster = (removeMasterMaximizer: RemoveMaximizer) => (copy: Project): void => {
    const master = copy.rootBoxAdapter.audioUnits.adapters().find(unit => unit.isOutput)
    if (master === undefined) throw new Error("the project has no master unit")
    const effects = master.audioEffects.unwrap("the master hosts no audio-effect chain").adapters()
    const removed = removeMasterMaximizer(copy.editing, effects)
    if (removed !== 1) throw new Error(`expected one Maximizer on the master, removed ${removed}`)
}

export const renderPasses = async (
    project: Project, units: Readonly<Record<Instrument, AudioUnitBox>>, fromPass: number, count: number,
    on: ReadonlySet<MoveId>, sampleRate: number
): Promise<PassReads> => {
    // loaded here: the SDK's core package needs a browser (AudioWorkletNode) the moment it is imported
    const {renderOfflineSlice} = await import("../offlineScan")
    const {removeMasterMaximizer} = await import("../audit/midiEffectChain")
    const toPass = Math.min(fromPass + count, PASSES)
    if (fromPass < 0 || fromPass >= toPass) return []
    // one stem per instrument; the channels come back in this key order: stemFileNames follows Object.values
    // (node_modules/@opendaw/studio-adapters/dist/EngineProcessorAttachment.js)
    const stems: Record<string, ExportStemConfiguration> = {}
    for (const instrument of INSTRUMENTS) {
        stems[UUID.toString(units[instrument].address.uuid)] = {
            includeAudioEffects: true, includeSends: false, useInstrumentOutput: false, fileName: instrument
        }
    }
    const exportConfig: Option<ExportConfiguration> = Option.wrap({stems})
    const startPpqn = fromPass * PASS_PPQN
    const endPpqn = toPass * PASS_PPQN
    const {tempoMap} = project
    // Split in the same expression: the right channels are referenced by nothing after it and can be collected
    const split = splitStems((await renderOfflineSlice(
        project, tempoMap.ppqnToSeconds(startPpqn), tempoMap.ppqnToSeconds(endPpqn), sampleRate,
        {exportConfig, startPositionPpqn: startPpqn, mutateCopy: removeMaster(removeMasterMaximizer), allChannels: true}
    )).channels, INSTRUMENTS)
    const slots = slotsFor(on)
    const passStarts: number[] = []
    for (let pass = fromPass; pass < toPass; pass++) passStarts.push(tempoMap.intervalToSeconds(startPpqn, pass * PASS_PPQN))
    assertStemsUsable(split, sampleRate, passStarts, slots, BPM)
    const reads: Array<{ pass: number; read: PassRead }> = []
    for (let pass = fromPass; pass < toPass; pass++) {
        const passStartSeconds = passStarts[pass - fromPass]
        reads.push({pass, read: readPass(split, sampleRate, passStartSeconds, slots, BPM)})
    }
    return reads
}

export type RenderFn = (fromPass: number, on: ReadonlySet<MoveId>) => Promise<PassReads>

export const renderPassesFn = (
    project: Project, units: Readonly<Record<Instrument, AudioUnitBox>>, sampleRate: number
): RenderFn => (fromPass, on) => renderPasses(project, units, fromPass, RENDER_WINDOW_PASSES, on, sampleRate)

export class RenderAhead {
    readonly #render: RenderFn
    readonly #scheduler: RenderScheduler
    readonly #reads = new Map<number, PassRead>()
    #token = 0
    #wanted: { fromPass: number; on: ReadonlySet<MoveId> } | null = null

    constructor(
        render: RenderFn,
        onStatus: (status: SchedulerStatus) => void = () => {},
        onError: (message: string) => void = () => {},
        settleMs: number = SETTLE_MS
    ) {
        this.#render = render
        this.#scheduler = new RenderScheduler(() => this.#run(), {settleMs, onStatus, onError})
    }

    // Reads from `fromPass` on are stale the moment the request is made; earlier passes already played and stay.
    request(fromPass: number, on: ReadonlySet<MoveId>): void {
        this.#token++
        this.#wanted = {fromPass, on: new Set(on)}
        for (const pass of [...this.#reads.keys()]) if (pass >= fromPass) this.#reads.delete(pass)
        this.#scheduler.request()
    }

    readFor(pass: number): PassRead | null {
        return this.#reads.get(pass) ?? null
    }

    dispose(): void {
        this.#token++
        this.#scheduler.dispose()
    }

    async #run(): Promise<void> {
        const wanted = this.#wanted
        if (wanted === null) return
        const token = this.#token
        const reads = await this.#render(wanted.fromPass, wanted.on)
        if (token !== this.#token) return
        for (const {pass, read} of reads) this.#reads.set(pass, read)
    }
}
