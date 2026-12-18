// Does an openDAW OpfsWorker lose an open when a collection runs inside it? The worker half of run-sdk-worker.mjs, which bundles it with
// the OpfsWorker under test and starts Chrome with --expose-gc. gc() runs inside every createSyncAccessHandle() call, before the reply
// can arrive; gcRan and handleGone are read as in per-open-probe.js.
import { Communicator, Messenger } from "@opendaw/lib-runtime";
import { OpfsWorker } from "opfs-worker-under-test";

const FOLDER = "sync-handle-gc-probe";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const opens = [];
const warnings = [];
const refs = new WeakMap();
const getFileHandle = FileSystemDirectoryHandle.prototype.getFileHandle;
const createSyncAccessHandle = FileSystemFileHandle.prototype.createSyncAccessHandle;

const patch = () => {
  const warn = console.warn;
  console.warn = (...args) => { if (String(args[0]).startsWith("[OPFS]")) warnings.push(String(args[0])); else warn(...args); };
  // The extra task ends the job in which the WeakRefs were made, so neither keeps its target alive.
  FileSystemDirectoryHandle.prototype.getFileHandle = async function (name, options) {
    const handle = await getFileHandle.call(this, name, options);
    refs.set(handle, { handle: new WeakRef(handle), sentinel: new WeakRef(await getFileHandle.call(this, name)) });
    await sleep(0);
    return handle;
  };
  FileSystemFileHandle.prototype.createSyncAccessHandle = function () {
    const open = { state: "pending", ref: refs.get(this) };
    opens.push(open);
    const promise = createSyncAccessHandle.call(this);
    promise.then(() => open.state = "settled", () => open.state = "rejected");
    queueMicrotask(() => {
      gc();
      open.gcRan = open.ref?.sentinel.deref() === undefined;
      open.handleGone = open.ref?.handle.deref() === undefined;
    });
    return promise;
  };
};

self.onmessage = async ({ data: { writes, deletes, deadlineMs } }) => {
  try {
    patch();
    const { port1, port2 } = new MessageChannel();
    OpfsWorker.init(Messenger.for(port1));
    const opfs = Communicator.sender(Messenger.for(port2).channel("opfs"), ({ dispatchAndReturn }) => ({
      write: (path, bytes) => dispatchAndReturn({ name: "write" }, path, bytes),
      delete: (path) => dispatchAndReturn({ name: "delete" }, path)
    }));
    const started = performance.now();
    let slowestMs = 0;
    let stuck = null;
    for (let i = 0; i < writes && stuck === null; i++) {
      const at = performance.now();
      const path = FOLDER + "/" + (i % 8) + ".bin";
      const write = opfs.write(path, new Uint8Array(1024)).then(() => deletes ? opfs.delete(path) : undefined).then(() => "written");
      const result = await Promise.race([write, sleep(deadlineMs).then(() => "pending")]);
      if (result === "pending") stuck = i; else slowestMs = Math.max(slowestMs, performance.now() - at);
    }
    const count = (predicate) => opens.filter(predicate).length;
    const result = {
      writes, deletes, firstStuckWrite: stuck, seconds: Math.round((performance.now() - started) / 1000), opens: opens.length, unwatched: count((o) => o.ref === undefined),
      settled: count((o) => o.state === "settled"), rejected: count((o) => o.state === "rejected"), pending: count((o) => o.state === "pending"),
      gcRan: count((o) => o.gcRan), handleGone: count((o) => o.handleGone), slowestWriteMs: Math.round(slowestMs), warnings
    };
    postMessage(result);
  } catch (error) { postMessage({ error: String(error?.stack ?? error) }); }
};
