// Paste into DevTools on any https page. About 5 s. Allocates 800 MB in each of 10 opens, one at a time.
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
