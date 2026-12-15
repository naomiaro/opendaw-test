import {asInstanceOf, UUID} from "@opendaw/lib-std"
import type {ppqn} from "@opendaw/lib-dsp"
import {ClassicWaveform} from "@opendaw/lib-dsp"
import type {Project} from "@opendaw/studio-core"
import {AudioFileBox, type AudioUnitBox, NoteEventCollectionBox, type TrackBox} from "@opendaw/studio-boxes"
import {InstrumentFactories} from "@opendaw/studio-adapters"
import {boolField, floatField, intField} from "@/lib/deviceFields"
import {BPM, type Instrument, PASS_PPQN, PASSES, REGION_START_PPQN} from "./pattern"
import type {Collections} from "./moves"

type Drum = "kick" | "snare" | "hat"
const DRUMS: readonly Drum[] = ["kick", "snare", "hat"]
const INSTRUMENTS: readonly Instrument[] = [...DRUMS, "bass"]
const DRUM_ROOT_KEY = 60 // the pattern writes every drum at pitch 60, so the sample plays at its own pitch

export interface NoteChanceProject {
    readonly collections: Collections
    readonly units: Readonly<Record<Instrument, AudioUnitBox>>
}

/**
 * Three Nanos (kick, snare, hat) with their samples attached, one Vaporisateur (bass, a pure sine on oscillator 0 with
 * oscillator 1 muted, so the stem holds one frequency per note: a pick's pitch is read from its zero crossings and an
 * added bass note by the amplitude at its own frequency), one note region per instrument 32 passes long looping its one-pass
 * collection, bpm 100 and a loop area over the whole length. The sample buffers are registered in
 * `localAudioBuffers` under fresh uuids (the page-load sweep rule); the caller waits for their loaders.
 */
export const buildNoteChanceProject = (project: Project,
                                       samples: Readonly<Record<Drum, AudioBuffer>>,
                                       localAudioBuffers: Map<string, AudioBuffer>): NoteChanceProject => {
    const {editing, api, boxGraph, timelineBox} = project
    const products = editing.modify(() => {
        timelineBox.bpm.setValue(BPM)
        const drums = DRUMS.map(drum => {
            const buffer = samples[drum]
            const uuid = UUID.generate()
            localAudioBuffers.set(UUID.toString(uuid), buffer)
            const fileBox = AudioFileBox.create(boxGraph, uuid, box => {
                box.fileName.setValue(`${drum}.wav`)
                box.endInSeconds.setValue(buffer.duration)
            })
            return api.createInstrument(InstrumentFactories.Nano, {attachment: fileBox})
        })
        const bass = api.createInstrument(InstrumentFactories.Vaporisateur)
        return {kick: drums[0], snare: drums[1], hat: drums[2], bass}
    }).unwrap("the instruments were not created")

    // Device settings and the regions in a second transaction: pointers made in the first resolve at its commit.
    const length = PASSES * PASS_PPQN
    const regions = editing.modify(() => {
        for (const drum of DRUMS) {
            const nano = products[drum].instrumentBox
            floatField(nano, "attack").setValue(0.001)
            floatField(nano, "release").setValue(0.05)
            intField(nano, "rootKey").setValue(DRUM_ROOT_KEY)
            boolField(nano, "loop").setValue(false)
        }
        const vapo = products.bass.instrumentBox
        intField(vapo, "oscillators.0.waveform").setValue(ClassicWaveform.sine)
        floatField(vapo, "oscillators.1.volume").setValue(Number.NEGATIVE_INFINITY)
        const {loopArea, durationInPulses} = timelineBox
        loopArea.from.setValue(REGION_START_PPQN)
        loopArea.to.setValue(REGION_START_PPQN + length)
        loopArea.enabled.setValue(true)
        durationInPulses.setValue(REGION_START_PPQN + length)
        const region = (instrument: Instrument, trackBox: TrackBox) => api.createNoteRegion({
            trackBox, position: REGION_START_PPQN as ppqn, duration: length as ppqn, loopDuration: PASS_PPQN as ppqn,
            name: instrument
        })
        return Object.fromEntries(INSTRUMENTS.map(instrument =>
            [instrument, region(instrument, products[instrument].trackBox)]))
    }).unwrap("the regions were not created")

    const collectionOf = (instrument: Instrument): NoteEventCollectionBox =>
        asInstanceOf(regions[instrument].events.targetVertex.unwrap(`the ${instrument} region has no collection`).box,
            NoteEventCollectionBox)
    return {
        collections: {
            kick: collectionOf("kick"), snare: collectionOf("snare"), hat: collectionOf("hat"), bass: collectionOf("bass")
        },
        units: {
            kick: products.kick.audioUnitBox, snare: products.snare.audioUnitBox, hat: products.hat.audioUnitBox,
            bass: products.bass.audioUnitBox
        }
    }
}
