/**
 * A real box graph with one FX container recipe built on a Tape-like unit, for the DOM tests of the FX containers
 * demo. The shared host fixture's unit has no capture, which the unit's adapter refuses; the page's Tape unit has one.
 */
import { UUID } from "@opendaw/lib-std";
import { CaptureAudioBox, type AudioUnitBox } from "@opendaw/studio-boxes";
import { audioEffectHostFixture, transact } from "@/lib/testing/boxGraphFixtures";
import { buildRecipe, type SectionId } from "@/lib/fxContainerRecipes";

export function fixtureWith(id: SectionId) {
  const fx = audioEffectHostFixture();
  transact(fx.boxGraph, () => fx.unit.capture.refer(CaptureAudioBox.create(fx.boxGraph, UUID.generate())));
  const { container } = transact(fx.boxGraph, () => buildRecipe(fx.project, id, fx.unit as AudioUnitBox));
  return { ...fx, container };
}
