/**
 * The five FX container recipes the demo builds at load, and the section list the page renders. `buildRecipe` runs
 * inside the caller's transaction. Parameter values start from the devices' schema defaults except where a recipe
 * names a setting.
 */
import { asInstanceOf } from "@opendaw/lib-std";
import { EffectDeviceSchemaBox, IndexedBox, type Field } from "@opendaw/lib-box";
import type { Pointers } from "@opendaw/studio-enums";
import {
  AudioFxBundlerBox, type AudioEffectCompositeBox, type AudioEffectCompositeCellBox, type FrequencySplitBox, type AudioUnitBox, type MidSideCompositeBox,
  type StereoCompositeBox,
} from "@opendaw/studio-boxes";
import {
  FxBundler, PluginAudioEffectAdapter, PluginBoxes, SchemaParameters, type EffectPointerType,
} from "@opendaw/studio-adapters";
import type { EffectBox, Project } from "@opendaw/studio-core";
// by path: the package index reaches for AudioWorkletNode, which the Node tests do not have
import { EffectFactories } from "../../node_modules/@opendaw/studio-core/dist/EffectFactories.js";
import { insertEffectAt } from "@/lib/fxContainers";
import { writeMappingEnd } from "@/lib/fxBundlerMacros";

export type SectionId = "bundler" | "composite" | "frequency-split" | "mid-side" | "stereo-split";

/**
 * `source` is a path under /audio/ for `loadTracksFromFiles`. `DarkRide/02_Drums` has no extension: the page appends
 * `getAudioExtension()` (.opus, or .m4a on Safari), as the playback demos do.
 */
export const SECTIONS: readonly { id: SectionId; title: string; use: string; source: string }[] = [
  { id: "bundler", title: "FX Bundler", source: "Guitar30.mp3",
    use: "A chain as one device: one macro moves several parameters at once" },
  { id: "composite", title: "FX Composite", source: "DarkRide/02_Drums",
    use: "Parallel (New York) compression: a clean layer beside a hard-compressed one" },
  { id: "frequency-split", title: "Frequency Split", source: "Otherside.mp3",
    use: "Multiband treatment: drive only the mids" },
  // a wide source: Otherside, the Frequency Split's, is close to mono, so its Side has little to show
  { id: "mid-side", title: "Mid/Side Split", source: "PianoSynth30.mp3",
    use: "Centre against width: treat the sides alone" },
  { id: "stereo-split", title: "Stereo Split", source: "Vocals30.mp3",
    use: "Different processing on the left and the right channel" },
];

/**
 * Values tuned by output signal on the demo. The Crusher's defaults (crush 0, 16 bits) are clean, so a recipe that
 * leaves them makes no audible point: the bundler's reversed mix mapping and the driven Mid band would change nothing.
 */
export const CRUSHER_BUNDLER = { crush: 0.5, bits: 8 } as const;
export const CRUSHER_MID_BAND = { crush: 0.6, bits: 6 } as const;
/** The Side layer's gain: above 0 dB the image is wider than the source; 0 dB with the low cut alone is near-inaudible */
export const SIDE_GAIN_DB = 3;

/**
 * The unit's volume per section, in dB (a unit's `volume` field is dB, 0 = unity). The master Maximizer has look-ahead
 * off, so onsets pass at the level that reaches it: the trim keeps the engine output's sample peak under -1 dBFS with the
 * container on and bypassed. Measured at the engine output over a full loop; the sections already under -1 stay at 0.
 */
export const HEADROOM_DB: Readonly<Record<SectionId, number>> = {
  bundler: 0, composite: 0, "frequency-split": -10, "mid-side": -5, "stereo-split": -9,
};

export const ADD_EFFECT_MENU = ["Compressor", "Delay", "Reverb", "Crusher", "Fold", "Revamp", "StereoTool"] as const;

type RecipeProject = Pick<Project, "api" | "boxGraph" | "editing" | "boxAdapters" | "parameterFieldAdapters" | "rootBoxAdapter">;

const { AudioEffectComposite, AudioFxBundler, Compressor, Crusher, Delay, FrequencySplit, MidSideComposite, Reverb, Revamp,
  StereoComposite } = EffectFactories.AudioNamed;

const pluginParametersOf = (project: RecipeProject, box: EffectBox) =>
  project.boxAdapters.adapterFor(asInstanceOf(box, EffectDeviceSchemaBox), PluginAudioEffectAdapter).parameters;

/**
 * The cell at `index` of a composite, read from the entries' pointer hub: the adapter collection does not see cells
 * created in the same transaction (core.md), and a recipe builds the cells it then fills.
 */
function cellOf(container: EffectBox, index: number): AudioEffectCompositeCellBox {
  const entries = (container as { entries: Field<Pointers.AudioEffectCompositeCell> }).entries;
  return IndexedBox.collectIndexedBoxes(entries)[index] as AudioEffectCompositeCellBox;
}

function setCrusher(project: RecipeProject, crusher: EffectBox, values: { crush: number; bits: number }): void {
  const parameters = pluginParametersOf(project, crusher);
  SchemaParameters.knob(parameters, "crush").setValue(values.crush);
  SchemaParameters.knob(parameters, "bits").setValue(values.bits);
}

function buildBundler(project: RecipeProject, chain: Field<EffectPointerType>): EffectBox {
  const bundler = asInstanceOf(insertEffectAt(project, chain, AudioFxBundler), AudioFxBundlerBox);
  const crusher = insertEffectAt(project, bundler.audioEffects, Crusher);
  const delay = insertEffectAt(project, bundler.audioEffects, Delay);
  const reverb = insertEffectAt(project, bundler.audioEffects, Reverb);
  setCrusher(project, crusher, CRUSHER_BUNDLER);
  const macro = FxBundler.createMacro(bundler);
  macro.label.setValue("Space");
  const feedback = SchemaParameters.knob(pluginParametersOf(project, delay), "feedback");
  const wet = SchemaParameters.knob(pluginParametersOf(project, reverb), "wet");
  const mix = SchemaParameters.knob(pluginParametersOf(project, crusher), "mix");
  const ends = (parameter: typeof feedback, min: number, max: number) => {
    const mapping = FxBundler.map(macro, parameter.field);
    writeMappingEnd(parameter, mapping, "min", min);
    writeMappingEnd(parameter, mapping, "max", max);
  };
  ends(feedback, 0.3, 0.8);
  ends(wet, -30, -6);
  ends(mix, 1, 0.4); // reversed: more Space, less crushed
  return bundler;
}

/** Inserts the container recipe for `id` on `unit`'s audio chain and returns the container box. */
export function buildRecipe(project: RecipeProject, id: SectionId, unit: AudioUnitBox): { container: EffectBox } {
  // the unit adapter's audioEffectsField is this field; reaching it through the adapter needs a unit with a capture,
  // which the Node fixture does not have
  const chain = unit.audioEffects;
  unit.volume.setValue(HEADROOM_DB[id]);
  switch (id) {
    case "bundler":
      return { container: buildBundler(project, chain) };
    case "composite": {
      const container = insertEffectAt(project, chain, AudioEffectComposite) as AudioEffectCompositeBox;
      project.api.createAudioCompositeLayer(container);
      const hard = project.api.createAudioCompositeLayer(container);
      const compressor = insertEffectAt(project, hard.audioEffects, Compressor);
      const parameters = pluginParametersOf(project, compressor);
      SchemaParameters.knob(parameters, "threshold").setValue(-30);
      SchemaParameters.knob(parameters, "ratio").setValue(8);
      return { container };
    }
    case "frequency-split": {
      const container = insertEffectAt(project, chain, FrequencySplit) as FrequencySplitBox;
      // the factory makes four bands; the recipe keeps three. setFrequencySplitBandCount reads the adapter collection,
      // which a recipe in one transaction cannot rely on, and deleteAudioCompositeLayer refuses a split's cell, so the
      // highest cell is deleted directly (its devices go with it; the others keep 0..2)
      cellOf(container, 3).delete();
      setCrusher(project, insertEffectAt(project, cellOf(container, 1).audioEffects, Crusher), CRUSHER_MID_BAND);
      return { container };
    }
    case "mid-side": {
      const container = insertEffectAt(project, chain, MidSideComposite) as MidSideCompositeBox;
      const side = cellOf(container, 1);
      side.gain.setValue(SIDE_GAIN_DB);
      const revamp = insertEffectAt(project, side.audioEffects, Revamp);
      const box = asInstanceOf(revamp, EffectDeviceSchemaBox);
      const parameters = pluginParametersOf(project, revamp);
      SchemaParameters.toggleOf(parameters, PluginBoxes.fieldAt(box, "highPass.enabled")).setValue(true);
      SchemaParameters.knobOf(parameters, PluginBoxes.fieldAt(box, "highPass.frequency")).setValue(150);
      return { container };
    }
    case "stereo-split": {
      const container = insertEffectAt(project, chain, StereoComposite) as StereoCompositeBox;
      [13, 9].forEach((musical, index) => {
        const delay = insertEffectAt(project, cellOf(container, index).audioEffects, Delay);
        SchemaParameters.knob(pluginParametersOf(project, delay), "delayMusical").setValue(musical);
      });
      return { container };
    }
  }
}
