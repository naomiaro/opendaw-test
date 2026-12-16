import {UUID} from "@opendaw/lib-std"
import type {ppqn} from "@opendaw/lib-dsp"
import {ClassicWaveform} from "@opendaw/lib-dsp"
import {EffectFactories, type Project} from "@opendaw/studio-core"
import {
    type AudioUnitBox, NoteEventBox, NoteEventCollectionBox, type NoteRegionBox, type TrackBox
} from "@opendaw/studio-boxes"
import {InstrumentFactories} from "@opendaw/studio-adapters"
import {VoicingMode} from "@opendaw/studio-enums"
import {fixedUuid} from "@/lib/fixedUuid"
import {audioEffectsFieldOf} from "@/lib/adapterUtils"
import {removeMasterMaximizer} from "@/lib/audit/midiEffectChain"
import {floatField, intField} from "@/lib/deviceFields"
import {BOUNCE_LABEL, FREEZE_LABEL} from "./labels"
import {BPM, PAD_NOTES, REGION_PPQN} from "./pattern"

export interface TwinUnits {
    readonly freeze: AudioUnitBox
    readonly bounce: AudioUnitBox
    readonly bounceRegions: ReadonlyArray<NoteRegionBox>
}

export type Side = "freeze" | "bounce"
const SIDES: readonly Side[] = ["freeze", "bounce"]
const NAMES: Readonly<Record<Side, string>> = {freeze: FREEZE_LABEL, bounce: BOUNCE_LABEL}
/**
 * Each oscillator's volume: the level is set inside the instrument, so the fader stays at unity and a pre-fader
 * bounce or freeze holds what the mix plays. The two pads then peak near −4 dBFS with the master Maximizer removed.
 */
export const OSCILLATOR_VOLUME_DB = -23

/**
 * Two identical units: a Vaporisateur pad (two detuned oscillators, five unison voices each, a second-order lowpass at resonance 0.707, a long
 * release, so a chord of four notes keeps well over twenty voices sounding) into a Reverb, one note region of
 * `PAD_BARS` bars from bar 1 holding the chord pattern. The LFO's three depths are 0, so the synth is deterministic.
 * Note and collection boxes take fixed uuids. The master Maximizer is removed so levels read true. The loop area is off,
 * the faders sit at 0 dB (the level is in `OSCILLATOR_VOLUME_DB`) and the pan at centre.
 */
export const buildFreezeBounceProject = (project: Project): TwinUnits => {
    const {editing, api, timelineBox} = project
    const products = editing.modify(() => {
        timelineBox.bpm.setValue(BPM)
        return Object.fromEntries(SIDES.map(side =>
            [side, api.createInstrument(InstrumentFactories.Vaporisateur, {name: NAMES[side]})])) as
            Record<Side, ReturnType<typeof api.createInstrument<unknown, never>>>
    }).unwrap("the instruments were not created")

    // The effect chain fields are resolved here, outside the transaction that uses them.
    const effectFields = {
        freeze: audioEffectsFieldOf(project, products.freeze.audioUnitBox),
        bounce: audioEffectsFieldOf(project, products.bounce.audioUnitBox)
    }
    // Settings, effects and regions in a second transaction: pointers made in the first resolve at its commit.
    const regions = editing.modify(() => {
        timelineBox.loopArea.enabled.setValue(false)
        timelineBox.durationInPulses.setValue(REGION_PPQN)
        return Object.fromEntries(SIDES.map(side => {
            const {audioUnitBox, instrumentBox, trackBox} = products[side]
            for (const index of [0, 1]) {
                intField(instrumentBox, `oscillators.${index}.waveform`)
                    .setValue(index === 0 ? ClassicWaveform.saw : ClassicWaveform.square)
                floatField(instrumentBox, `oscillators.${index}.volume`).setValue(OSCILLATOR_VOLUME_DB)
                floatField(instrumentBox, `oscillators.${index}.tune`).setValue(index === 0 ? -7 : 7)
            }
            intField(instrumentBox, "voicingMode").setValue(VoicingMode.Polyphonic)
            intField(instrumentBox, "unisonCount").setValue(5)
            floatField(instrumentBox, "unisonDetune").setValue(30)
            floatField(instrumentBox, "unisonStereo").setValue(1)
            // The engine divides Q by order^1.25 (crates/dsp/src/biquad.rs, ModulatedBiquad::process): the default
            // resonance 0.1 at order 4 runs each section at Q 0.018 and the pad about 40 dB down.
            intField(instrumentBox, "filterOrder").setValue(2)
            floatField(instrumentBox, "resonance").setValue(0.707)
            floatField(instrumentBox, "cutoff").setValue(2400)
            floatField(instrumentBox, "attack").setValue(0.4)
            floatField(instrumentBox, "decay").setValue(0.5)
            floatField(instrumentBox, "sustain").setValue(0.8)
            floatField(instrumentBox, "release").setValue(1.5)
            for (const target of ["targetTune", "targetCutoff", "targetVolume"]) {
                floatField(instrumentBox, `lfo.${target}`).setValue(0)
            }
            audioUnitBox.volume.setValue(0)
            audioUnitBox.panning.setValue(0)
            api.insertEffect(effectFields[side], EffectFactories.AudioNamed.Reverb)
            return [side, createRegion(project, side, trackBox)]
        })) as Record<Side, NoteRegionBox>
    }).unwrap("the regions were not created")

    const master = project.rootBoxAdapter.audioUnits.adapters().find(unit => unit.isOutput)
    if (master === undefined) throw new Error("the project has no master unit")
    const removed = removeMasterMaximizer(editing,
        master.audioEffects.unwrap("the master hosts no audio-effect chain").adapters())
    if (removed !== 1) throw new Error(`expected one Maximizer on the master, removed ${removed}`)

    return {
        freeze: products.freeze.audioUnitBox,
        bounce: products.bounce.audioUnitBox,
        bounceRegions: [regions.bounce]
    }
}

const createRegion = (project: Project, side: Side, trackBox: TrackBox): NoteRegionBox => {
    const {api, boxGraph} = project
    const collection = NoteEventCollectionBox.create(boxGraph, fixedUuid(`freeze-bounce:collection:${side}`))
    PAD_NOTES.forEach((note, index) => NoteEventBox.create(boxGraph, padNoteUuid(side, index), box => {
        box.position.setValue(note.position)
        box.duration.setValue(note.duration)
        box.velocity.setValue(note.velocity)
        box.pitch.setValue(note.pitch)
        box.cent.setValue(0)
        box.events.refer(collection.events)
    }))
    return api.createNoteRegion({
        trackBox, position: 0 as ppqn, duration: REGION_PPQN as ppqn, loopDuration: REGION_PPQN as ppqn,
        eventCollection: collection, name: "Pad"
    })
}

/** The fixed uuid of note `index` of `PAD_NOTES` on one side's region (the demo's "Move a note" finds it by this). */
export const padNoteUuid = (side: Side, index: number): UUID.Bytes => fixedUuid(`freeze-bounce:note:${side}:${index}`)
