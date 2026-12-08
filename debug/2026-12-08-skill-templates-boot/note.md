# The opendaw skill's boot templates, and three boot facts measured with them

SDK 0.0.192, Chrome (Playwright-launched), device at 44.1 kHz (context 44 100). Started 2026-12-08.

## Why

The public `opendaw` skill (`plugins/opendaw/skills/opendaw/`) ships `templates/bootstrap.ts` and
`templates/runtimeNotifier.ts` for apps that have none of this repo's helpers. A template that only type-checks
proves nothing about a boot, so a page boots with those two files alone and plays.

## Page

`skill-templates-debug-demo.html` (`src/demos/engine/skill-templates-debug-demo.ts`, unlisted). It installs the
template notifier, calls the template's `createProject` with the five URLs Vite gives, creates a Vaporisateur with a
two-bar arpeggio, and on a real click on Run calls the template's `play`, reads the engine node's output 0 through an
analyser for 1.5 s, and reads `engine.isPlaying` and `engine.position`. Verdict in `#audit-state[data-verdict]`.

`?frames=off` is the negative control: `AnimationFrame.stop()` right before Play.

## Results (2026-12-08)

| Run | Output peak RMS | isPlaying | position after 1.5 s | Verdict |
|---|---|---|---|---|
| default | 0.1869 | true | 0 → 2909 | PASS |
| `?frames=off` | 0.1830 | false | 0 → 0 | PASS (control) |

## Facts this measures

1. **The templates boot and play.** Measured (first row).
2. **The SDK never starts `AnimationFrame`, and without the frame loop the engine's main-thread view stands
   still while audio plays.** Measured (second row: audible, `isPlaying` false, position 0). Read from the code:
   `AnimationFrame.start` is called upstream only by the studio app (`packages/app/studio/src/boot.ts`); the engine
   worklet reads its sync stream in an `AnimationFrame.add` callback (`packages/studio/core/src/EngineWorklet.ts`).
   This is the skill's first rule.
3. **A bare `connect()` on a two-output `AudioWorkletNode` takes output 0 only.** Measured in the same Chrome with a
   bare worklet (no SDK): output 1 alone carries a 0.5 constant; the bare connection read peak 0, the
   `connect(x, 1)` connection read 0.5 (the positive control). `EngineWorklet` does not override `connect`
   (read from the code). The root CLAUDE.md and `documentation/internals/05-devices-and-effects.md` said a bare
   connect routes both outputs; both are corrected.

Also read from the code while writing the templates (not provoked on a page):
- the sample loader reads a stored OPFS copy of a uuid BEFORE asking the provider
  (`packages/studio/core/src/samples/GlobalSampleLoaderManager.ts`), so a uuid must always name the same audio;
- engine preferences persist in `localStorage["engine-preferences"]` for the origin
  (`packages/studio/core/src/EngineFacade.ts`, `packages/lib/fusion/src/preferences/Preferences.ts`);
- `editing.modify(fn, false)` does not skip undo: its writes stay pending and fold into the next marked step or one
  sealed by `editing.mark()` (`packages/lib/box/src/editing.ts`).

## Rerun

After an SDK upgrade (section 7 of `/sdk-upgrade`): a real click on Run, then `?frames=off`. Expect both PASS.
