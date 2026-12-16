# FX container API gaps: adding a layer, setting the band count, crossover order

**Status:** SDK 0.1.4 (`@opendaw/studio-sdk`), source read at the release commit `dacf5d3a1`. Filed as [openDAW#619](https://github.com/andremichelle/openDAW/issues/619) on 2026-12-15
([`drafts/posted-openDAW-619-fx-container-api-gaps.md`](./drafts/posted-openDAW-619-fx-container-api-gaps.md)). **Closed in 0.1.5 (`f68c88805`):** `ProjectApi.createAudioCompositeLayer(composite, atIndex?)`, `moveAudioCompositeLayer`,
`deleteAudioCompositeLayer(cell)` (throws for a split's cell: its layers are fixed) and `setFrequencySplitBandCount(split,
count)` (2..4, a new crossover above the highest by at least `FrequencySplitBoxAdapter.CROSSOVER_GAP`). The demo's own
`addCompositeLayer`, `removeCompositeLayer` and `setBandCount` were removed in the 0.1.7 upgrade, and the pages and the audit
call the SDK (pinned on a real box graph in `src/lib/fxContainers.test.ts`). Point 3, crossover order, is unchanged:
nothing in the SDK orders a dragged crossover, and the demo keeps `clampCrossoverUnit`. This note is not about a defect. It records the API gaps that the FX
containers demo (`fx-containers-demo.html`, `debug/2026-12-15-fx-containers/note.md`) had to work around.

## What the demo needed and the SDK has no call for

1. **Adding or removing a layer of an audio-effect composite** (FX Composite; the cells of Stereo, Mid/Side and Frequency Split are
   fixed by the device). `EffectFactories.AudioEffectComposite.create` makes the composite with no cells
   (`packages/studio/core/src/EffectFactories.ts:425-440`). `ProjectApi` gets a cell into one only through
   `wrapEffectsIntoComposite` (`packages/studio/core/src/project/ProjectApi.ts:377-392`), which creates the composite and its
   first cell together. There is no call to add a second cell, delete one, or move one. Instrument composites have all three:
   `moveCompositeLayer` (`:344`), `duplicateCompositeLayer` (`:433`), `deleteCompositeLayer` (`:465`), and the scripting API
   has `addLayer` on an instrument composite (`packages/studio/scripting/src/impl/devices/Instruments.ts:384`). So a host
   creates `AudioEffectCompositeCellBox` itself, points `composite` at the entries field and keeps `index` unique and dense on a
   delete. The demo does that in `src/lib/fxContainers.ts` (`addCompositeLayer`, `removeCompositeLayer`).
2. **Setting the Frequency Split band count.** The factory creates `FREQUENCY_SPLIT_ENTRY_COUNT` = 4 cells
   (`EffectFactories.ts:32`, `:531-548`); the adapter allows `MAX_BANDS` = 4 and derives
   `crossoverCount = max(0, entries − 1)` from the live cells (`packages/studio/adapters/src/devices/audio-effects/FrequencySplitBoxAdapter.ts:14`, `:34`).
   There is no call to set the count: a host deletes or creates cells, which also decides which crossovers stay in use and what
   happens to the devices of a deleted band. The demo's `setBandCount` does it.
3. **Crossover order.** Nothing in the adapter or the factory keeps the crossovers ascending. A host that lets them be dragged
   has to clamp each between its neighbours itself (the demo uses a 0.06 gap, `CROSSOVER_GAP`).
   - Measured: the audit row `crossover-out-of-order` (`fx-containers-audit-debug-demo.html`) writes crossover 2 (300 Hz) below
     crossover 1 (2 kHz) on a 3-band split with empty bands. The rendered sum equals the input (the row reads
     `sum-equals-input` at 48 and 44.1 kHz), so the engine does not fail on it. What the bands carry in that state was not
     measured.
   - Not known: whether an out-of-order state is meant to be valid, so whether a host must prevent it.

## Searched

- Tracker: `gh search issues` on "composite cell", "frequency split" and "bundler macro" in `andremichelle/openDAW`, open and
  closed. The one hit is #568 ("Composite: show all branches in one list", a UI request, closed).
- Plans: `plans/composite-overview.md`, `plans/fx-bundler.md`, `plans/audio-unit-into-composite.md` at the release commit. None
  names an API for adding an audio-effect cell or setting a band count.

## Internal (never in the issue)

What would have saved the demo code: a `ProjectApi` call per instrument-composite call for audio-effect composites, and a band-count
setter that keeps crossovers ordered. The maintainer chooses; the draft asks only whether these are intended to be host code.
