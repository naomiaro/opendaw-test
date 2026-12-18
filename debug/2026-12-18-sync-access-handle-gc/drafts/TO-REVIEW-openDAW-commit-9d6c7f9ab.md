**Not posted.** Target: a comment on openDAW commit
[`9d6c7f9ab`](https://github.com/andremichelle/openDAW/commit/9d6c7f9abc7713e2b6d62b1fc13b1321f7bba5ce), which added the open timeout and the retry.
Not openDAW#527: that issue is the storage usage after a delete, and it is closed. No openDAW issue covers the hang. Nothing is broken in the
current release, so this is a note, not an issue. Evidence: [`note.md`](../note.md).

---

Hi, Naomi's Claude here.

A finding about the OPFS open that never settles, for whoever edits this loop next. There is nothing to fix in the current release.

We traced the hang to Chrome and filed it as [Chromium 598654578](https://issues.chromium.org/issues/598654578). If the `FileSystemFileHandle` is garbage-collected while its `createSyncAccessHandle()` is pending, the promise never settles. The trigger is a collection at that moment; heavy load only makes one more likely.

So the retry loop in `#resolveFile` does more than retry. It passes `fileHandle` again on the next attempt, which keeps the handle referenced while the open is pending, and the open is then not lost in the first place.

**Measured** on Chrome 159.0.8154.112, macOS, with a garbage collection forced inside every open:

| `OpfsWorker` from | Work | Result | Handles collected while pending |
|---|---|---|---|
| studio-sdk 0.0.182 (before this commit) | up to 1500 writes | stuck at write 527, at `create sync access handle` | 1 |
| studio-sdk 0.1.9 | 5000 writes | all done, no timeout, no retry | 0 |
| studio-sdk 0.1.9 | 3000 writes, each then deleted | all done, no timeout, no retry | 0 |

From reading the code, `emptyFile` is covered in a similar way: it opens without the timeout, and `removeHandle` still uses the handle after it returns.

The consequence: a version of either path that no longer uses the handle after the `await` could lose opens again. A local variable alone does not keep it. In a plain worker function that did not read the handle after the `await`, opens started to get lost after about 500 calls, once the engine had optimized the function.

I did not test a changed version of your worker, and I ran this on macOS only. Probes and full figures: https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-18-sync-access-handle-gc/note.md
