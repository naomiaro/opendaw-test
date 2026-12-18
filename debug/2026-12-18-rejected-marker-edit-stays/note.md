# An edit the warp marker guard rejects stays in the project

**Status:** measured on SDK 0.1.9. Filed 2026-12-18: [openDAW#642](https://github.com/andremichelle/openDAW/issues/642) ([as posted](./drafts/posted-openDAW-642-rejected-marker-edit-stays.md)).

## Repro

`npx vitest run src/lib/warpMarkerRejectedEdit.test.ts`: the installed release's `Project`, box graph and `SyncSource` in
Node, no browser (no page was built: nothing here depends on audio). The tests assert the defect as measured and are marked
"flips when fixed". Source read at the 0.1.9 tag.

## What happens

`Project` installs `WarpMarkerGuard`, which throws when a transaction ends with two warp markers of one play mode at the same
position. `editing.modify` throws as intended, but the rejected edit is not taken back: the markers stay on top of each other.

## Measured (2026-12-18, Node, one Signalsmith region with markers at 0, 101, 102 and 3840)

| | after the failed `modify` |
|---|---|
| marker 101 moved onto 102 | throws; the markers read 0, 102, 102, 3840 |
| undo, with an earlier edit in the history | takes back the EARLIER edit; the markers stay 0, 102, 102, 3840; `canUndo()` is false |
| the next edit of another marker in the region (3840 → 3850) | throws too, on the 102 pair |
| one of the pair moved back to 101, or deleted | works, and later marker edits work again |
| a `SyncSource` on the graph | is sent nothing; the change goes out when a later transaction ends |
| `RegionEditing.changeSpeed(region, 2)` | throws; the markers read 0, 51, 51, 1920 and the region is half as long; `canUndo()` is false |
| control: the edit function itself throws | rolled back, the markers read 0, 101, 102, 3840 |
| control: a marker without its mandatory owner, found when the transaction ends | rolled back the same way |

`changeSpeed` reaches it because it rounds each marker to a whole pulse: 101 / 2 and 102 / 2 both round to 51. It needs markers
within a pulse or two of each other at factor 2, so it is rare; a marker dragged or created onto another is the plain case.

## Not measured

What the running engine plays after a rejected edit (a `SyncSource` feeds it, `packages/studio/core-wasm/src/WasmEngine.ts:201`;
that it misses the edit until the next transaction is inferred from the row above). Live collaboration. Other listeners that
throw at the end of a transaction.

## Mechanism (read from the source)

- `packages/studio/core/src/project/audio/WarpMarkerGuard.ts`: the check runs in `onEndTransaction` and calls `panic`.
- `packages/lib/box/src/graph.ts`: `#finalizeTransaction` sets `#inTransaction = false` before it notifies the transaction
  listeners; the mandatory-pointer check in `endTransaction` runs earlier and calls `#rollback()` itself.
- `packages/lib/box/src/editing.ts:287-290`: on a failure `modify` aborts only `if (this.#graph.inTransaction())`, which is
  false by then, and rethrows before the updates are pushed to the history.
- `packages/lib/std/src/listeners.ts`: the listeners are called in a plain `forEach`, so those registered after the guard
  (`Project.ts:328`) are not called for that transaction.

## Also checked, clean

- Moving markers one by one through each other inside one edit: the guard looks at the end only, so `changeSpeed` at 0.5, 0.75
  and 2 on evenly and unevenly spaced markers works (varispeed and Signalsmith; probe, not kept).
- Two regions sharing one set of warp markers: `AudioRegionBoxAdapter.copyTo` clones the play mode (read from the source).
- `changeSpeed` into the next region: overlap, trimmed by `copy()`; an entry in `docs/known-sdk-limitations.md`.

## After a fix

The first describe block's tests fail. Invert them.

## Fix idea (internal, not for the issue)

Check before the transaction is finalized, next to the mandatory-pointer check, so that the graph rolls back.
