// Is a FileSystemFileHandle collected WHILE its createSyncAccessHandle() is pending, and does that open ever settle? One record per open.
// No SDK and no page of this repo. Paste into DevTools on any https page, then, ONE ARM AT A TIME (each open allocates up to 800 MB):
//   await perOpenProbe("cleared", 800)
// In a Chrome started with --js-flags=--expose-gc, { useGc: true } calls gc() in place of the allocation (run-with-gc.mjs does that).
// Arms: cleared, retained, cleared-no-burn, primed, getFile, createWritable, local-dead, local-live. Start with 20 opens and watch the memory.
//
// How one open is judged. A WeakRef to the handle and one to a second, unused handle of the same file (the sentinel) are made in an earlier
// task, so neither keeps its target alive in the task under test. The sentinel is a file handle because a minor collection clears
// plain objects and leaves the handles. Then, in one task: createSyncAccessHandle() is called, the only reference is dropped
// (or kept), and a microtask allocates and reads both WeakRefs. That task has not yielded, so the promise cannot have settled yet:
//   gcRan       the sentinel is gone, so a collection that takes unreferenced file handles ran in that task. A lower bound: the sentinel
//               can survive a collection that takes the handle
//   handleGone  the handle is gone: collected while its open was pending
// `lost` is an open still pending `settleWaitMs` after its worker's last open. The engine raises its collection limit after a dozen such
// bursts, so the opens are spread over fresh workers of `opensPerWorker`, one worker at a time, each ended before the next starts. A FinalizationRegistry confirms that the handle was finalized, and
// finalizedMs (fourth in each lostOpens entry: worker, open, gcRan, handleGone, finalizedMs, ...) how soon after the call.
// local-dead loses nothing until the engine has optimized the function, after about 500 calls in ONE worker: give it opensPerWorker >= 1000.
async function perOpenProbe(arm, trials, { burnMb = 800, holdBuffers = true, useGc = false, gapMs = 60, opensPerWorker = 10, settleWaitMs = 1000 } = {}) {
  const worker = `
const FOLDER = "sync-handle-gc-probe";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const natives = Object.fromEntries(["createSyncAccessHandle", "getFile", "createWritable"].map((name) => [name, FileSystemFileHandle.prototype[name]]));
let sink = 0;
// holdBuffers keeps every buffer until the burn ends, so a minor collection cannot free them and the engine has to run a full one.
const burn = (mb, holdBuffers) => {
  const buffers = [];
  for (let i = 0; i < mb / 8; i++) {
    const view = new Uint8Array(new ArrayBuffer(8 << 20));
    view[i] = 1;
    sink += view[i];
    if (holdBuffers) buffers.push(view);
  }
  sink += buffers.length;
};

const run = async ({ arm, trials, burnMb, holdBuffers, useGc, gapMs, settleWaitMs }) => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle(FOLDER, { create: true });
  const opens = [];
  const held = [];
  const registry = new FinalizationRegistry((i) => {
    opens[i].finalizedMs = performance.now() - opens[i].calledAt;
    opens[i].finalizedWhile = opens[i].state;
  });
  const watch = async (i, handle) => {
    opens[i].sentinelRef = new WeakRef(await dir.getFileHandle(handle.name));
    opens[i].handleRef = new WeakRef(handle);
    registry.register(handle, i);
  };
  let current = -1;
  // Runs inside every arm's call: the burn and the two reads happen in a microtask of the calling task, before any reply can arrive.
  const tap = (method) => FileSystemFileHandle.prototype[method] = function () {
    const open = opens[current];
    open.calledAt = performance.now();
    const promise = natives[method].call(this);
    queueMicrotask(() => {
      if (arm !== "cleared-no-burn") { if (useGc) gc(); else burn(burnMb, holdBuffers); }
      open.gcRan = open.sentinelRef.deref() === undefined;
      open.handleGone = open.handleRef.deref() === undefined;
      open.stateAtCheck = open.state;
    });
    return promise;
  };
  Object.keys(natives).forEach(tap);
  // The only reference is a local, cleared once the call is made.
  const cleared = (method) => async (i, name) => {
    let handle = await dir.getFileHandle(name, { create: true });
    await watch(i, handle);
    await sleep(0);
    const promise = handle[method]();
    handle = null;
    return await promise;
  };
  const shapes = {
    "cleared": cleared("createSyncAccessHandle"),
    "cleared-no-burn": cleared("createSyncAccessHandle"),
    // The other two methods of the handle that answer with a promise, called the same way.
    "getFile": cleared("getFile"),
    "createWritable": cleared("createWritable"),
    // As cleared, on a handle that was already opened and closed once before the call under test.
    "primed": async (i, name) => {
      let handle = await dir.getFileHandle(name, { create: true });
      (await natives.createSyncAccessHandle.call(handle)).close();
      await watch(i, handle);
      await sleep(0);
      const promise = handle.createSyncAccessHandle();
      handle = null;
      return await promise;
    },
    // As cleared, with the handle also kept in an array.
    "retained": async (i, name) => {
      let handle = await dir.getFileHandle(name, { create: true });
      held.push(handle);
      await watch(i, handle);
      await sleep(0);
      const promise = handle.createSyncAccessHandle();
      handle = null;
      return await promise;
    },
    // Ordinary code: a local, not read again after the await.
    "local-dead": async (i, name) => {
      const handle = await dir.getFileHandle(name, { create: true });
      await watch(i, handle);
      await sleep(0);
      return await handle.createSyncAccessHandle();
    },
    // The same with the local read after the await.
    "local-live": async (i, name) => {
      const handle = await dir.getFileHandle(name, { create: true });
      await watch(i, handle);
      await sleep(0);
      const access = await handle.createSyncAccessHandle();
      if (handle.kind !== "file") throw new Error("kind");
      return access;
    }
  };
  for (let i = 0; i < trials; i++) {
    current = i;
    const open = opens[i] = { state: "pending" };
    shapes[arm](i, arm + "-" + i + ".bin").then(
      (access) => { open.state = "settled"; open.settledMs = performance.now() - open.calledAt; access.close?.(); },
      (error) => { open.state = "rejected"; open.error = String(error); });
    while (open.stateAtCheck === undefined && open.state === "pending") await sleep(0);
    await sleep(gapMs); // the same for every open and every arm, so the arms differ in the reference alone
  }
  await sleep(settleWaitMs);
  const end = performance.now();
  Object.assign(FileSystemFileHandle.prototype, natives);
  // The verdict of every open is taken here, before the reopens below wait.
  for (const open of opens) open.finalState = open.state;
  const count = (predicate) => opens.filter(predicate).length;
  const lost = opens.flatMap((open, i) => open.finalState === "pending" ? [i] : []);
  // Is the file of a lost open free? Open it again, this time keeping the handle.
  const reopen = { ok: 0, failed: [], maxMs: 0 };
  for (const i of lost) {
    const handle = await dir.getFileHandle(arm + "-" + i + ".bin");
    held.push(handle);
    const at = performance.now();
    const result = await Promise.race([handle.createSyncAccessHandle().then((access) => { access.close(); return "ok"; }, String), sleep(5000).then(() => "pending 5 s")]);
    if (result === "ok") { reopen.ok++; reopen.maxMs = Math.max(reopen.maxMs, performance.now() - at); } else reopen.failed.push([i, result]);
  }
  const round = (ms) => ms === undefined ? null : Math.round(ms * 10) / 10;
  const summary = {
    arm, ran: opens.length,
    settled: count((o) => o.finalState === "settled"), rejected: count((o) => o.finalState === "rejected"), lost: lost.length, settledLate: lost.filter((i) => opens[i].state !== "pending").length,
    gcRan: count((o) => o.gcRan),
    handleGone_lost: count((o) => o.handleGone && o.finalState === "pending"), handleGone_settled: count((o) => o.handleGone && o.finalState !== "pending"),
    handleAlive_lost: count((o) => !o.handleGone && o.finalState === "pending"), handleAlive_settled: count((o) => !o.handleGone && o.finalState !== "pending"),
    gcRan_handleAlive_settled: count((o) => o.gcRan && !o.handleGone && o.finalState === "settled"),
    checkedAfterSettling: count((o) => o.stateAtCheck !== "pending"),
    finalizedWhilePending: count((o) => o.finalizedWhile === "pending"),
    slowestSettledMs: round(opens.reduce((max, o) => Math.max(max, o.settledMs ?? 0), 0)),
    shortestLostPendingMs: lost.length === 0 ? null : round(Math.min(...lost.map((i) => end - opens[i].calledAt))),
    longestLostPendingMs: lost.length === 0 ? null : round(Math.max(...lost.map((i) => end - opens[i].calledAt))),
    reopened: reopen.ok, reopenFailed: reopen.failed, slowestReopenMs: round(reopen.maxMs),
    lostOpens: lost.map((i) => [i, opens[i].gcRan, opens[i].handleGone, round(opens[i].finalizedMs), opens[i].finalizedWhile ?? null, round(end - opens[i].calledAt)]),
    errors: [...new Set(opens.flatMap((o) => o.error ? [o.error] : []))]
  };
  return summary;
};
self.onmessage = ({ data }) => run(data).then(postMessage, (error) => postMessage({ arm: data.arm, error: String(error) }));`;
  return navigator.locks.request("sync-handle-gc-probe", { ifAvailable: true }, async (lock) => {
    if (lock === null) throw new Error("another arm is still running");
    if (arm === "local-dead" && Math.min(trials, opensPerWorker) < 1000) throw new Error("local-dead needs at least 1000 opens in one worker");
    const started = performance.now();
    const url = URL.createObjectURL(new Blob([worker], { type: "text/javascript" }));
    const inWorker = (opens) => new Promise((resolve, reject) => {
      const thread = new Worker(url);
      const end = (act) => { clearTimeout(timer); thread.terminate(); act(); };
      const timer = setTimeout(() => end(() => reject(new Error(arm + ": no answer from the worker"))), opens * (gapMs + 1000) + settleWaitMs + 60000);
      thread.onmessage = ({ data }) => end(() => data.error ? reject(new Error(data.error)) : resolve(data));
      thread.onerror = ({ message }) => end(() => reject(new Error(message)));
      thread.postMessage({ arm, trials: opens, burnMb, holdBuffers, useGc, gapMs, settleWaitMs });
    });
    const parts = [];
    try {
      for (let left = trials; left > 0; left -= opensPerWorker) parts.push(await inWorker(Math.min(left, opensPerWorker)));
    } finally {
      URL.revokeObjectURL(url);
      const root = await navigator.storage.getDirectory();
      await root.removeEntry("sync-handle-gc-probe", { recursive: true }).catch((error) => console.warn("probe folder not removed:", String(error)));
    }
    const total = { workers: parts.length, seconds: Math.round((performance.now() - started) / 1000) };
    for (const [worker, part] of parts.entries()) {
      for (const [key, value] of Object.entries(part)) {
        if (value === null) continue;
        if (key === "arm") total.arm = value;
        else if (Array.isArray(value)) (total[key] ??= []).push(...(key === "errors" ? value : value.map((entry) => [worker, ...entry])));
        else if (key.startsWith("shortest")) total[key] = Math.min(total[key] ?? Infinity, value);
        else if (key.endsWith("Ms")) total[key] = Math.max(total[key] ?? 0, value);
        else total[key] = (total[key] ?? 0) + value;
      }
    }
    total.errors = [...new Set(total.errors)];
    return total;
  });
}
