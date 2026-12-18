**Not posted.** Target: the Chromium tracker (issues.chromium.org), as a new issue, component Blink>Storage>FileSystem, posted through the
browser on Naomi's word. Evidence and what was not run: [`note.md`](../note.md). The tracker was searched again on 2026-12-18: no matching issue.

For the read before posting, not part of the issue:
- It names a suspect commit from reading the source. No build before and after it was run, and the text says so.
- The links to this repo work once the PR is merged.
- The tracker renders the fields as Markdown: keep the snippet in its fenced block (589817009 lost its backticks outside one).
- openDAW is left out: its current worker is not exposed (0.0.190 and later), so there is nothing for the tracker in it.

**Title (97 characters):** createSyncAccessHandle() never settles if its FileSystemFileHandle is garbage-collected meanwhile

---

**Steps to reproduce**

1. Open DevTools on any https page in stock Chrome.
2. Paste the snippet below and run it. It takes about 5 s. It opens 10 new OPFS files in a dedicated worker, first as they are, then with 800 MB
   of buffers allocated right after each call so that a garbage collection runs while the open is pending. Nothing else references the
   `FileSystemFileHandle`.

```js
const code = `
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const open = async (dir, name, collect) => {
  let handle = await dir.getFileHandle(name, { create: true });
  await sleep(0);
  const promise = handle.createSyncAccessHandle();
  handle = null; // nothing else references the FileSystemFileHandle
  await null;
  if (collect) for (let n = 0, buffers = []; n < 100; n++) buffers.push(new Uint8Array(8 << 20)); // a garbage collection
  return await promise;
};
const test = async (collect) => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle("gc-repro", { create: true });
  let settled = 0, errors = [];
  for (let i = 0; i < 10; i++) {
    open(dir, i + ".bin", collect).then((access) => { settled++; access.close(); }, (error) => { settled++; errors.push(String(error)); });
    await sleep(100);
  }
  await sleep(1000);
  await root.removeEntry("gc-repro", { recursive: true });
  return settled + " of 10 opens settled" + (errors.length > 0 ? ", rejected: " + errors : "");
};
onmessage = ({ data }) => test(data).then(postMessage, (error) => postMessage("failed: " + error));`;
const run = (collect) => new Promise((resolve) => {
  const worker = new Worker(URL.createObjectURL(new Blob([code])));
  worker.onmessage = ({ data }) => { worker.terminate(); resolve(data); };
  worker.onerror = ({ message }) => resolve("failed: " + message);
  worker.postMessage(collect);
});
console.log("no allocation:", await run(false), "| with allocation:", await run(true));
```

**Expected:** every promise resolves or rejects. 10 of 10 settle in both runs.

**Actual:** `no allocation: 10 of 10 opens settled | with allocation: 0 of 10 opens settled`. The lost promises neither resolve nor reject. One was
still pending after 139 s in a longer run.

The same in 5 of 5 runs on Chrome 159.0.8154.112 (launched by Playwright) and 3 of 3 on 158.0.8127.89, macOS 15.6.1. Not tried on other platforms.

**Measured per open**

A `WeakRef` to each handle, read in the task that made the call, before any reply could arrive, says whether the handle was collected while its
open was pending. 800 opens per arm, stock Chrome:

| Browser | Reference to the handle | Settled | Never settled | Handle collected while pending |
|---|---|---|---|---|
| 159 | dropped after the call | 77 | 723 | the same 723 |
| 159 | kept in an array | 800 | 0 | 0 |
| 158 | dropped after the call | 4 | 796 | the same 796 |
| 158 | kept in an array | 800 | 0 | 0 |

In the "kept" arms a collection that took an unreferenced file handle ran in 743 and 799 of the 800 opens.

With `--js-flags=--expose-gc` and `gc()` in place of the allocation, on Chrome 159:

| Arm, `gc()` right after the call | Never settled |
|---|---|
| `createSyncAccessHandle()`, reference dropped | 800 of 800 |
| `createSyncAccessHandle()`, reference kept | 0 of 800 |
| `createSyncAccessHandle()`, reference dropped, on a handle opened and closed once before | 0 of 800 |
| `getFile()`, reference dropped | 0 of 800 |
| `createWritable()`, reference dropped | 0 of 800 |

**Ordinary code is exposed, after it has run for a while**

```js
const open = async (dir, name) => {
  const handle = await dir.getFileHandle(name, { create: true });
  return await handle.createSyncAccessHandle();
};
```

With one extra task between the two calls (for the `WeakRef`) and `gc()` inside each open, the first 504 of 3000 opens settled and all 2496 after
them did not. With `--no-maglev --no-turbofan` all 3000 settled; with `--no-turbofan` alone the loss was back, from open 505. So a worker that
opens many files this way starts to lose opens once the function is compiled by Maglev, which no longer keeps `handle` alive across the `await`.
Reading `handle` after the `await` prevents it (0 of 3000).

The file is not locked afterwards: every file of a lost open could be opened again afterwards in the same worker, within milliseconds.

**Likely cause, from reading the source (159.0.8154.112 and main on 2026-12-18); I did not build or bisect**

`FileSystemFileHandle::createSyncAccessHandle` in `third_party/blink/renderer/modules/file_system_access/file_system_file_handle.cc` first checks
whether storage access is allowed and binds both callbacks of that check with `WrapWeakPersistent(this)`. If the handle is collected before the answer,
they do not run and nothing settles the resolver. The next step, `OpenAccessHandle`, binds `WrapPersistent(this)` with the comment "Keep `this` alive so
the handle will not be garbage-collected before the promise is resolved", as `getFile` and `createWritable` do. A handle opened before has its
answer cached and skips the wait, which fits the third row above.

The persistent bindings came in with 9ec3446b646befe366bfc6ab79b119a9330bf88b for issue 40196160, the same class of problem. The weak ones came with the
storage-access check in 36bab0937a77178eb0851c1db1dd0ba81728cfbc (issue 328635898, first in 126.0.6440.0). If that reading is right, this is a
regression in 126.

**Probes and full figures:** https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-18-sync-access-handle-gc/note.md
