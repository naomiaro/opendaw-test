# FX Containers Demo — Design

Date: 2026-12-15. SDK: `@opendaw/studio-sdk` 0.1.4 (checkout pinned to the same tag).

## Intent

The SDK ships five effect containers that no demo uses yet: **FX Bundler** (audio), **FX Composite**,
**Frequency Split**, **Mid/Side Split** and **Stereo Split**. This page shows the main use of each, one per
section, so a developer can see what each container is for, hear it, and read how it is built through the SDK.

The demo doubles as a defect hunt (standing rule for every demo): the device manuals make exact claims
(bit-identical pass-throughs, "sounds exactly like", clamping, alignment), and a companion audit page measures
them. A failing claim goes through `/sdk-issue`.

Sources of intent: the device manuals in the openDAW checkout
(`packages/app/manual/public/devices/audio/{fx-bundler,effect-composite,frequency-split,mid-side-composite,stereo-composite}.md`)
and `plugins/opendaw/skills/opendaw/references/effects.md`.

## Goals

- One public demo page, `fx-containers-demo.html`, five sections, each a pre-built **recipe** for that
  container's main use, with light editing.
- One unlisted audit page, `fx-containers-audit-debug-demo.html`, that renders offline and classifies each
  manual claim (`as-claimed` / `differs`), self-classifying like the repo's other audit pages.
- What the SDK lacks for this (API gaps) is written down, in the debug note when it is a finding.

## Non-goals

- No MIDI FX Bundler (a MIDI-effects story; the MIDI effects pages own that area).
- No nested bundlers, no drag-and-drop between cells, no macro min/max dragging on a bar — the studio's full
  device panel is out of scope.
- No preset save/load.
- No new audio assets.

## Anti-goals

- A page that looks like it works while the audio does not: every recipe is verified by the output signal
  (rendered or tapped), never by UI state.
- Hiding a container's behaviour behind our own DSP or our own clamping: the page writes SDK fields and lets the
  engine do the work, so what you hear is the SDK.

## Decisions made with the user

| Question | Picked | Considered |
|---|---|---|
| Packaging | **A. One page, five sections**, shared transport | B. hub + five pages (more chrome per page); C. one mastering-rack chain (hides Composite and Stereo Split) |
| Interaction depth | **Recipes plus light editing** | fixed recipes (never inserts after load, so misses the 0.1.4 late-link path); full editor (rebuilds the studio's device panel) |
| How a container is drawn | **B. Device-panel rows** (as the manual's own device UI) | A. signal-flow diagram |
| Bundler macros | **A. The manual's macro list** (macro name + value, a row per target with Min/Max in the parameter's unit), plus one big knob for the macro value | B. big knob with range bars (the effective value is computed in the engine, so the tick would be our estimate) |

## The page

### Shell

- Console theme (`docs/design/2026-06-11-mastering-console-editorial.md`), Radix Theme, GitHubCorner,
  BackLink, MoisesLogo, as every demo. Boots through `initializeOpenDAW`.
- **Transport**: Play / Stop and a position readout, shared by all sections. The timeline loops the source
  (loop area over the clip).
- **Section tabs**: Bundler · FX Composite · Freq Split · Mid/Side · Stereo Split. One project, one audio unit
  per section; the selected tab's unit is soloed (the others silent). Switching tabs while playing switches what
  you hear without stopping.
- **Bypass A/B**: one toggle in the transport bar; it flips the selected section's container `enabled` field
  (a disabled device is skipped, per the manuals) so you hear the dry source against the container.

### Section layout (device-panel rows)

Each section: a title line (index, container, use, source), then a compact **device** box and, beside it, a
**side panel** for the selected effect.

- The device box lists the container's layers/bands as rows: number or label (`entryLabelAt`), the effect chips in
  chain order, a peak meter, gain, pan, mute, solo (the cell's `namedParameter.gain/pan/mute/solo`).
- Bottom line: Dry and Wet (the container's `namedParameter.dry/wet`), in dB.
- Clicking a chip selects that effect; the side panel shows its parameters (`SchemaParameters.describe` →
  knobs/toggles bound through the repo's parameter binding). On the Bundler the side panel also offers
  **Map to macro** per parameter.
- Light editing on every layer: an **Add effect** menu (a short curated list, below) and a **×** on each chip
  (`Devices.deleteEffectDevices`). FX Composite also gets **+ layer** (an empty layer) and a × per layer;
  fixed-entry containers (`entriesFixed`) get neither.
- Curated add-effect list (builder may adjust): Compressor, Delay, Reverb, Crusher, Fold, Revamp, StereoTool.

### The five recipes

| # | Container | Main use | Source | Built at load | The knobs that make the point |
|---|---|---|---|---|---|
| 1 | FX Bundler (`EffectFactories.AudioFxBundler`) | A chain as one device; one macro moves several parameters | `Guitar30.mp3` | Crusher → Delay → Reverb inside the bundler; macro "Space" mapped to Delay feedback, Reverb wet, and Crusher mix reversed (Min > Max) | the Space macro (big knob), Dry (parallel blend) |
| 2 | FX Composite | Parallel (New York) compression | Dark Ride `02_Drums` | layer 1 empty (clean), layer 2 a hard Compressor | layer 2 gain, mute/solo per layer, Compressor threshold/ratio |
| 3 | Frequency Split | Multiband treatment: drive only the mids | Dark Ride full mix (all stems on one unit is not possible; use the mix the playback demos use, or bass + guitars — builder picks a source that has lows, mids and highs) | 3 bands; Crusher or Fold on the Mid band | the crossover spectrum (drag two lines), band count 2 / 3 / 4, band solo |
| 4 | Mid/Side Split | Centre vs width | same source as #3 | Revamp low cut in Side | Side gain (0 = mono, up = wider), Side mute ("mono"), solo Mid/Side |
| 5 | Stereo Split | Different processing per channel | `Vocals30.mp3` | a Delay in L and a Delay in R with different times | the two delay times, L/R pan |

### Bundler macro list

As the manual's §2: the macro's name and value (a large knob for the value, the macro field itself), then one row
per mapping: **Target** (device · parameter), **Min**, **Max** in the parameter's own unit, each typed or
dragged, and **×**. A Min above the Max is allowed and shown (reversed). **Add Parameter** under the macro lists
the bundler chain's parameters not yet mapped (`FxBundler.isMappable`, `FxBundler.isMapped`); **Add Macro**
creates a second macro (`FxBundler.createMacro`). Mapping is `FxBundler.map(macro, field)`. The bundler's own Dry
and Wet are not offered as targets (manual §2).

### Frequency Split spectrum

A canvas over 20 Hz–20 kHz (log) showing the input spectrum (`adapter.spectrum`) with one vertical line per
crossover (`adapter.crossover[i]`); dragging writes the crossover's unit value. The page keeps the lines in order
with a minimum gap, as the studio does — that ordering is a UI rule only (see API gaps), so the page enforces it.
Painting follows the repo's `CanvasPainter` rules.

## The audit page (defect hunt)

`fx-containers-audit-debug-demo.html`, unlisted (`noindex`, not in the index or sitemap). A real click on Run;
offline renders through `renderOfflineSlice` with `mutateCopy` building each row's graph on the copy; the source is
generated in memory (noise bursts and sines, so lows/mids/highs and stereo content are all present). Each row
reads `as-claimed` or `differs` with the figure; `#audit-state[data-audit-state]` ends in `done`; the envelope
uploads to `/__verify` as the other audits do. Rows:

| Row | Claim (manual) | Measured as |
|---|---|---|
| empty-frequency-split ×2/3/4 bands | bit-identical pass-through (FS §9) | sample-exact compare with the same render without the device |
| empty-stereo-split | bit-identical (SS §7) | sample-exact |
| empty-mid-side | transparent pass-through (MS §0) | max abs difference, reported (the manual says transparent, not bit-identical) |
| empty-fx-composite | passes untouched (FC §0) | sample-exact |
| empty-bundler | passes untouched (FB §5) | sample-exact |
| bundler-equals-chain | at default levels sounds exactly like the bare chain (FB §5) | same devices direct vs in a bundler, sample-exact |
| macro-offset | offset adds in normalized range on top of the knob (FB §2, §5) | a gain-type target: macro at 0/50/100 % against the level predicted from Min/Max |
| macro-clamp | result clamped to the parameter range (FB §5) | a range that overshoots; level at the bound, not beyond |
| macro-reversed | Min > Max reverses (FB §2) | level falls as the macro rises |
| macro-switch | a switch flips at 50 % (FB §2) | a bypass-type toggle mapped; state at 49 % and 51 % |
| composite-dry-wet | output = dry·in + wet·Σ layers (FC §8) | two layers of known gain, dry at a known level; compare with the arithmetic |
| solo-across-layers | solo silences the other layers (FC/FS/MS) | solo one, measure the other's contribution is zero |
| mid-side-latency-aligned | a look-ahead in one layer delays the other to match (MS §7.4) | a look-ahead device (Maximizer/Compressor lookahead) in Mid only, empty Side; the L/R output must stay a delayed copy of the input, no comb |
| crossover-out-of-order | not claimed: the UI forbids it | crossover 2 below crossover 1 written directly; report what the engine outputs (sum still the input? NaN? silence?) |

Every row has a positive control (a row built to differ, which must read `differs`) so a broken instrument cannot
read as a pass.

A `differs` row is a candidate finding: reproduce on the audit page, new dated `debug/` folder, `/sdk-issue`.

**Standing check (the user's decision).** The offline audit is run after every SDK upgrade, modelled on the Nano
play-modes audit: the expectations are the manuals' claims, so there is **no register** to accept, no `--accept`
flow and no table script. It is offline-only, so the standing sweep is the two page rates (`?rate=44100` as the
second run); add an "After SDK upgrades, also run …" entry to CLAUDE.md and record per-rate counts in the note.

**The live row runs once, on its own page.** `late-insert-into-cell` (an effect inserted into a composite cell after
the project opened is heard; the 0.1.4 fix) needs the live engine: `fx-late-insert-debug-demo.html`, a real click,
insert a gain-changing device into a composite cell mid-playback, tap the output, the level must change. It is
not part of the standing sweep, so the offline page stays independent of the device rate.

## Order of work and defects (the user's decision: do not wait)

1. The audit page (and the live page) are built **first**, in the same PR as the demo, so the recipes are tuned on
   known ground.
2. The demo ships regardless of what the audit finds. A recipe touched by a `differs` row gets a short visible note
   naming the filed issue, plus a workaround if a clean one exists.
3. Exception: a defect that defeats a recipe's point (e.g. an effect added to a cell after load is never heard)
   — that recipe's editing falls back to building at load time only, until the fix lands.

## Skill release (my call)

The container rules and API gaps go into the skill's `references/effects.md` and ship as a **patch tag** of the
skill, as the Clips demo did (v0.2.1); the plugin's published files are checked to match.

## API gaps found during design (to record)

- **No SDK call adds a layer to an FX Composite.** `ProjectApi` has `wrapEffectsIntoComposite` and the
  instrument-composite layer calls, but nothing for an audio-effect composite cell; the studio app creates
  `AudioEffectCompositeCellBox` directly (`app/studio/src/ui/devices/AudioCompositeEntryDnD.ts`). The demo does the
  same through a small helper in `src/lib`, and the gap goes in the debug note (and the skill's `effects.md`).
- **Crossover order is a UI rule.** The three crossover fields are independent float fields; the minimum spacing
  lives in the studio's `FrequencySplitGraph.tsx`. The audit's `crossover-out-of-order` row measures what the
  engine does.
- **Band count**: how the band count is changed through the SDK is not settled in this design (the builder finds
  how the studio does it and whether an SDK call exists; if not, it is another gap).
- **Macro effective value**: the offset is applied in the engine; the main thread has the knob's field value and
  the mapping range only. The page does not draw an effective-value tick (decided above).

## Files

- `fx-containers-demo.html` (root), `src/demos/effects/fx-containers-demo.tsx` and section components beside it.
- `fx-late-insert-debug-demo.html` + its `.tsx` (the one live row, run once).
- `fx-containers-audit-debug-demo.html`, `src/demos/effects/fx-containers-audit-debug-demo.tsx`, row logic in
  `src/lib/audit/fxContainers*.ts` (testable in Node where it does not need the engine).
- Helpers in `src/lib/` (e.g. composite cell creation, macro mapping wrappers) with Node tests against a real box
  graph (`src/lib/testing/boxGraphFixtures.ts`).
- The standard new-demo checklist (CLAUDE.md "Adding a New Demo"): vite entry, index card, sitemap, OG image,
  README row.
- `src/demos/effects/CLAUDE.md`: what is specific to these containers; generic SDK facts go to the skill's
  `references/effects.md`.
- Debug note: `debug/2026-12-15-fx-containers/note.md` with the audit's register and the API gaps.

## Calls made by Claude (not discussed; open to correction)

- The five sources (Guitar30, Dark Ride drums, a full-band source for Freq Split and Mid/Side, Vocals30).
- The recipes' device choices (Crusher → Delay → Reverb with a "Space" macro; hard Compressor; drive on mids;
  Revamp low cut in Side; two delay times on L/R).
- Bypass A/B through the container's `enabled` field; tab switch = solo the section's unit.
- The curated add-effect list; Mid/Side empty pass-through judged as "transparent" (max abs difference reported),
  not bit-identical, because its manual does not claim bit-identity.
- The skill patch tag.

## Left to the builder

- Exact device parameter values for each recipe (tuned by ear and checked by the audit's renders).
- The Frequency Split / Mid/Side source choice within the constraint stated.
- Component split, state shape, and the curated add-effect list's final contents.
- Meter implementation (follow the repo's AnimationFrame overlay rule, no per-frame setState).
