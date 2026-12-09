# Modulation

Project modulators (LFO, Steps, Macro, Random) and their assignments to parameters: creating and
assigning them, what depth, amount and polarity do to a parameter, when modulators move, and the
adapter constants for a UI. Parameters, unit values and the controlled value: see automation.md.
Transactions and `Option`: see core.md.

## Create and assign a modulator

`project.api.modulation` (`ProjectModulation`, `@opendaw/studio-core`):
`createLfo / createSteps / createMacro / createRandom(label?)`, `create(kind)`, `kinds`,
`assign(modulator, target, depth?)`, `replace(modulator, kind)`, `duplicate`, `duplicateAll`,
`delete`, `deleteAll`, `move(modulators, target)`, `adapters()`.

Rules:
- **None of these opens a transaction.** Call them inside `project.editing.modify()`; outside one the
  first box write throws ("Modification only prohibited in transaction mode.").
  (upstream: packages/studio/adapters/src/modulation/Modulators.ts at the 0.1.1 tag)
- **One transaction per created modulator.** Creation reads `rootBoxAdapter.modulators.adapters()` to pick
  the new modulator's index and a unique label; modulators created earlier in the same transaction are
  not in that collection yet, so batching several `create*` calls in one `modify` gives them all index 0
  and duplicate labels. Creating, configuring and assigning ONE modulator in one transaction is fine.
  (`duplicateAll` counts its own copies and is safe to batch.)
- `create*` return the `ModulatorBox` union. Narrow with `asInstanceOf(box, LfoModulatorBox)` (lib-std)
  before touching kind-specific fields.
- The assignment target is the parameter adapter's `modulationTarget` (`Field<Pointers.Modulation>`), not
  the raw field.
- `depth` is signed (−1..+1, default 0.25) and stored on the returned `ModulationBox.depth`. A parameter
  accepts several assignments; their contributions add. `assign` never replaces an existing one.
- `replace(modulator, kind)` turns a modulator into another kind in place: assignments move over, label
  and index are kept.

```typescript
import { asInstanceOf } from "@opendaw/lib-std";
import { LfoModulatorBox } from "@opendaw/studio-boxes";
import type { AutomatableParameterFieldAdapter } from "@opendaw/studio-adapters";

function wobble(project: Project, target: AutomatableParameterFieldAdapter<number>): LfoModulatorBox {
  return project.editing.modify(() => {
    const lfo = asInstanceOf(project.api.modulation.createLfo("Wobble"), LfoModulatorBox);
    lfo.bipolar.setValue(true);
    lfo.rateSync.setValue(6); // index into LfoModulatorBoxAdapter.RatePPQNs: 6 = 1/4
    project.api.modulation.assign(lfo, target.modulationTarget, 0.3);
    return lfo;
  }).unwrap();
}
```

Get `target` from the device's parameters (a stock device: `SchemaParameters.knob(adapter.parameters, "<field>")`;
see automation.md), resolved before the transaction.

## What depth, amount and polarity do

Per modulator, every render quantum (upstream crate: crates/engine/src/modulation.rs):
1. The kind produces `raw` in −1..+1. Steps: `stored × 2 − 1` (steps are stored 0..1). Macro:
   `value × 2 − 1`.
2. `folded = bipolar ? raw : raw × 0.5 + 0.5` — a unipolar modulator never goes negative.
3. `output = folded × amount` (`amount` defaults to 1).

Per parameter: `sum = Σ depth × output` over its enabled assignments of enabled modulators (a disabled
`ModulationBox.enabled` or modulator contributes nothing). The sum is added to the parameter's UNIT value
(automated value if a lane plays, else the stored value) and the result clamped to 0..1.

Consequences:
- A bipolar LFO at depth 0.3 on a base of 0.45 sweeps 0.15..0.75.
- A unipolar modulator only pushes one way; use a negative depth to pull down (ducking a channel volume,
  whose unit value already sits high: a positive depth mostly clamps).
- A bipolar Macro at its default value 0.5 adds nothing at rest; a unipolar Macro at 0.5 adds
  `0.5 × amount × depth`.
- Depth is in unit space, so the audible size of a depth depends on the parameter's mapping (a dB or
  exponential mapping is not linear in unit space).
- `StepsModulatorBoxAdapter.emitted(stored)` / `stored(emitted)` / `neutral` give the per-step value
  before `amount`, matching the engine for both polarities. They do not smooth: the `smooth` parameter's ramp from
  the previous step (a smoothstep over that share of the step) is applied by the engine alone;
  `patternAt(step, ascending)` repeats it for drawing a curve (upstream crate: crates/engine/src/modulation.rs;
  upstream: packages/studio/adapters/src/modulation/StepsModulatorBoxAdapter.ts at the 0.1.1 tag).

## When modulators move

Modulators run on a free-running clock: it follows the song position while playing and keeps advancing
while paused, so modulation keeps moving with the transport paused (position frozen, `isPlaying`
false). A pause/resume, a locate or a loop jump re-anchors the phase. Nothing moves while the
`AudioContext` is suspended (before the first user gesture). (upstream crate: crates/transport/src/transport.rs,
crates/engine/src/lib.rs `advance_modulation`)

## Read modulation on the main thread

`parameter.getControlledUnitValue()` = (engine-streamed automated value, else the stored unit value) +
the modulation sum, clamped to 0..1. The engine streams both numbers per parameter only while some
automation, modulation, MIDI or controller pointer targets the field; read it from an `AnimationFrame`
loop for a scope (see automation.md, "Follow the heard value").

`ModulatorBoxAdapter` (base of every kind):
- `label`, `enabled` are read-only getters; write through `box.label` / `box.enabled` or `labelField`.
- `bipolarField`, `indexField`, `amount` (a parameter adapter), `tracks` (lanes that automate the
  modulator's own parameters).
- `assignments: ReadonlyArray<ModulationBoxAdapter>`; each assignment's `target` is
  `Option<AutomatableParameterFieldAdapter>` — unwrap it.
- List all modulators: `project.api.modulation.adapters()` (= `rootBoxAdapter.modulators.adapters()`).

## Adapter constants for a UI

- `LfoModulatorBoxAdapter`: `ShapeStrings` (Sine, Triangle, Saw up, Saw down, Square; enum `LfoShape`),
  `RateStrings` / `RatePPQNs` (index 0 = Off, then 8, 4, 2, 1 bars, 1/2, 1/4, 1/6, 1/8, 1/12, 1/16, 1/24,
  1/32: index 4 = 1 bar, 6 = 1/4, 8 = 1/8, 10 = 1/16), `MaxAbsoluteRate`, `CenterAbsoluteRate`,
  `ExponentRange`; `namedParameter.shape / rateSync / rateAbsolute / phase / exponent`.
- `StepsModulatorBoxAdapter`: `DirectionStrings` (Forward, Backward, Ping-Pong, Alternate, Random;
  enum `StepsDirection`), `steps` (the 64 `Float32Field`s, values 0..1), `randomize()`, `clear()`
  (to `neutral`), `rotate(offset)`.
- Every `namedParameter` entry is an ordinary parameter adapter: automate it, or modulate a modulator.

Verify every kind-specific field name against `@opendaw/studio-boxes/dist/<Kind>ModulatorBox.d.ts`
before writing to it.
