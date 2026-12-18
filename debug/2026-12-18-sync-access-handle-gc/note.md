# `createSyncAccessHandle()` never settles when its file handle is collected while the open is pending (Chromium)

**Status:** a Chromium defect, reproduced on Chrome 158 and 159, filed 2026-12-18 as
[Chromium 598654578](https://issues.chromium.org/issues/598654578), [text as posted](./drafts/posted-chromium-598654578-sync-access-handle-does-not-settle.md).
Not an openDAW defect (a note on why its retry loop helps is [openDAW#647](https://github.com/andremichelle/openDAW/issues/647)): since `@opendaw/studio-sdk@0.0.190` the SDK's worker keeps the handle referenced, and no open was lost in it here
(measured on 0.1.9). Continues "The OPFS hang" in [`2026-11-06-export-regression/note.md`](../2026-11-06-export-regression/note.md), which
found the mechanism and left the evidence gaps closed here.

## What happens

A dedicated worker calls `createSyncAccessHandle()` and nothing else references the `FileSystemFileHandle`. If a garbage collection runs
before Chrome has answered its own storage-access check, the handle is collected and the promise stays pending for good: no result, no
rejection. Keeping a reference to the handle until the promise settles prevents it.

## The probes

| File | What it is |
|---|---|
| [`repro-snippet.js`](./repro-snippet.js) | 32 lines for DevTools on any https page, stock Chrome, about 5 s. 10 opens without and 10 with an allocation after the call |
| [`per-open-probe.js`](./per-open-probe.js) | One record per open, eight arms, one arm per call. Paste into DevTools. Up to 800 MB per open, so one arm at a time (a Web Lock refuses a second) |
| [`run-with-gc.mjs`](./run-with-gc.mjs) | The same probe in a Chrome started with `--expose-gc`: `gc()` inside every call, no allocation. `V8_FLAGS` adds engine flags |
| [`run-sdk-worker.mjs`](./run-sdk-worker.mjs), [`sdk-worker-probe.js`](./sdk-worker-probe.js) | Writes files through an openDAW `OpfsWorker` (the installed release, or a path) with `gc()` inside every open |

**How one open is judged.** A `WeakRef` to the handle and one to a second, unused handle of the same file (the sentinel) are made in an
earlier task. In one task the open is called, the reference dropped or kept, a collection provoked, and both `WeakRef`s read. That task has
not yielded, so the promise cannot have settled yet: a missing handle was collected while its open was pending. A `FinalizationRegistry`
confirmed that the handle of every lost open was finalized (`finalizedWhilePending`).

## The November probe no longer provokes the condition

Run as committed on Chrome 159: the arm the draft called the reliable one lost **0 of 3000** (November: 182 of 791), the `cleared` arm 1
of 40. That is the probe, not a fix. Its allocation drops each buffer at once. A plain object was collected in 20 of 20 such bursts, a
file handle in 2 of 20 and, in a second run, 1 of 20. Read as: a minor collection frees the buffers and the plain object and leaves DOM wrappers, so the handle was
rarely at risk. Holding the buffers until the burst ends, at the same 800 MB, lost 20 of 20.

The engine also stops collecting after about a dozen bursts in one worker (12 of 800 opens hit, the first ones), so the stock-Chrome arms
below use a fresh worker for every 10 opens, one worker at a time.

## Measured

macOS 15.6.1, 2026-12-18. Memory did not move during the runs (free plus inactive 16.3 to 18.9 GB, swap unchanged). No promise rejected in
any arm.

**The snippet:** without the allocation 10 of 10 settled, with it **0 of 10**, in 5 of 5 runs on Chrome 159.0.8154.112 (Playwright) and 3 of
3 on 158.0.8127.89 (the user's own Chrome).

**Stock Chrome, 800 opens per arm.** "Collection hit" counts opens in whose task the sentinel was collected.

| Browser | Reference to the handle | Settled | Lost | Handle gone and lost | Handle gone and settled | Handle alive and lost | Collection hit |
|---|---|---|---|---|---|---|---|
| 159, Playwright | dropped after the call | 77 | **723** | 723 | 0 | 0 | 723 |
| 159, Playwright | kept in an array | 800 | 0 | 0 | 0 | 0 | 743 |
| 158, the user's Chrome | dropped after the call | 4 | **796** | 796 | 0 | 0 | 796 |
| 158, the user's Chrome | kept in an array | 800 | 0 | 0 | 0 | 0 | 799 |

These four arms ran before the review fixes to the script (reporting, cleanup and deadlines; the opens are unchanged). The `gc()` table and the snippet
are from the final files, and 30 opens per arm on the final probe agreed: 27 lost, each
with its handle gone, and 0 lost with the reference kept.

An open was lost exactly when its handle was gone, with no exception either way. Lost means pending at least 1 s after its worker's last
open; the slowest open that settled took 12.5 ms. In an earlier run with one worker for 800 opens, a lost open was still pending after
139.8 s.

**`gc()` inside every call**, Chrome 159, headless. "Collection hit" is a lower bound: the sentinel can survive a collection that takes the
handle (164 times in the first row), so "Handles gone" is the direct reading there.

| Arm | Opens | Lost | Handles gone while pending | Collection hit |
|---|---|---|---|---|
| reference dropped after the call | 800 | **800** | 800 | 636 |
| kept in an array | 800 | 0 | 0 | 797 |
| dropped, on a handle opened and closed once before | 800 | 0 | 0 | 797 |
| dropped, `getFile()` instead | 800 | 0 | 0 | 798 |
| dropped, `createWritable()` instead | 800 | 0 | 0 | 797 |
| dropped, no collection | 800 | 0 | 0 | 0 |
| ordinary code: a local, not read after the `await` | 3000 | **2496**, every open from 504 on | 2496 | 2998 |
| the same with the local read after the `await` | 3000 | 0 | 0 | 2997 |

**Why ordinary code loses nothing at first.** The same arm with engine flags: `--no-maglev --no-turbofan` lost 0 of 3000; `--no-turbofan`
alone lost 2495, from open 505 on. So the loss starts when the Maglev tier compiles the function, which no longer keeps a local that is not
read again. This is the November note's guess about the first losses at opens 172, 190 and 557, now tested.

**The file stays free.** Every lost file was opened again in the same worker, at most 2.5 ms each in the stock-Chrome runs.

**One run never started.** With six of these Chromes launched at once, the process for the first three `gc()` arms printed its version line
and nothing else. 18 minutes later that Chrome still had no page (renderer) process, so it was stuck opening its page, before the probe. Sampled, its
main thread was waiting on a macOS App Nap assertion (`rbs_acquire_appnap_assertion`). The runners now give up with an error. Run
again as three processes, each arm finished in 11 s.

## The SDK's worker

`gc()` inside every open of the worker, Chrome 159:

| `OpfsWorker` | Work | Result | Handles gone while pending |
|---|---|---|---|
| 0.0.182 source (the release of the November runs) | 1500 writes | **stuck at write 527**, `[OPFS] write '…' runs for 5.0s at 'create sync access handle'` | 1 |
| installed (studio-sdk 0.1.9, lib-fusion 0.0.120) | 5000 writes | 5000 done, no `[OPFS]` warning | 0 of 5000 opens |
| installed | 3000 writes, each then deleted | 3000 done, no warning | 0 of 6000 opens |

The stuck run prints the line the November stall printed, at the same step, from unmodified SDK code with nothing but a collection added.
That the unforced November stalls were this remains an inference, now a much stronger one.

**Why the current worker is safe (read, `OpfsWorker.ts:164-171`, and the same loop in `studio-core/dist/workers-main.js`).** The retry loop
added in `9d6c7f9ab` (0.0.190) passes `fileHandle` again on the next attempt, so it stays referenced across the await. The 10 s timeout and
the three retries never ran here. `emptyFile` (`:219-224`) and its caller (`:264`) still use the handle after the await, which
has the same effect.

**The export audit's "known OPFS stall" no longer applies.** Besides the runs above, four full runs at 44.1 kHz on
0.1.9, each clicked about a second after load (November's worst case, 3 of 4 stalled), were 308 of 308 `identical` with no errored row and no
`[OPFS]` line (tokens 1797628642118, 1797628737679, 1797628803045, 1797628861695; Chrome 159, Playwright). The ten full runs kept from the
upgrades since the retry (0.0.192, 0.1.1, 0.1.4, 0.1.7, 0.1.9, both rates) have no errored row either. So errored rows on one source are a
finding again, and the wait of 30 s before Run, which only served to dodge the stall, is dropped: root CLAUDE.md and the `sdk-upgrade`
skill say so now.

## The cause (read in Chromium's source, not run in a patched build)

`third_party/blink/renderer/modules/file_system_access/file_system_file_handle.cc`, at tag 159.0.8154.112 and the same on main on
2026-12-18. `createSyncAccessHandle` first asks whether storage access is allowed and binds both callbacks of that step with
`WrapWeakPersistent(this)`. If the handle is collected before the answer, the callbacks are dropped and nothing settles the resolver. The
next step, `OpenAccessHandle`, binds `WrapPersistent(this)` with the comment "Keep `this` alive so the handle will not be garbage-collected
before the promise is resolved", as `getFile`, `createWritable` and the other methods of the file, directory and base handle classes do.

The measurements fit that reading: the other two methods lose nothing; a handle whose answer is already cached (`storage_access_status_`)
loses nothing; and the file is free because the open was never sent.

**History.** [40196160](https://issues.chromium.org/issues/40196160) (2021) is the same class of defect, found by a fuzzer; its fix
[`9ec3446b646b`](https://chromium.googlesource.com/chromium/src/+/9ec3446b646befe366bfc6ab79b119a9330bf88b) "Keep FileSystem*Handles alive
to ensure promises are resolved" put the persistent bindings in.
[`36bab0937a77`](https://chromium.googlesource.com/chromium/src/+/36bab0937a77178eb0851c1db1dd0ba81728cfbc) (2024-04-24, for
[328635898](https://issues.chromium.org/issues/328635898), first in 126.0.6440.0) added the storage-access check with the weak ones. So a
regression in 126, by reading: no build before and after that commit was run.

## Tracker search, 2026-12-18 (the user's Chrome, read-only)

No matching issue. Result counts, November's in brackets: `createSyncAccessHandle` 28 (23); OPFS with hang, hangs, "never resolves", "never
settles", pending or stuck 55, the first 50 read (47); `FileSystemFileHandle` with the garbage-collection terms, mojo or "never resolves" 33
(28); SyncAccessHandle with hang, "never resolves", "does not resolve", pending or deadlock 3 (1); promise "never resolved" "garbage
collected" 6; `ScriptPromiseResolver` with "garbage collected", "never settles" or "never resolves" 30; `FileSystemHandle` with "garbage
collected" and promise 1 (40196160). Nearest, not the same: 587986255 (a handle stays open after its worker is gone, the path refused with
`NoModificationAllowedError`).

## Not measured

Windows, Linux, Android, other Chromium browsers, Firefox, Safari; a Chrome before 126; a patched Chromium; how often it happens without a
forced collection, beyond November's counts.
