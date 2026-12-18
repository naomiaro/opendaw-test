// Writes files through an openDAW OpfsWorker in a Chrome started with --expose-gc, with a collection inside every open (sdk-worker-probe.js).
// PLAYWRIGHT_CORE=<path to a playwright-core folder> node run-sdk-worker.mjs [writes, default 1500] [path to an OpfsWorker .js/.ts]
// The default is the installed release. DELETES=1 deletes each file after writing it (the delete opens it too, to empty it). A throwaway profile, headless. A write not answered within 15 s ends the run: past the 10 s at
// which a release with the retry gives an open up.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE);
const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const writes = Number(process.argv[2] ?? 1500);
const deletes = process.env.DELETES === "1";
const underTest = process.argv[3] ?? here("../../node_modules/@opendaw/lib-fusion/dist/opfs/OpfsWorker.js");
const bundle = await build({
  entryPoints: [here("./sdk-worker-probe.js")], bundle: true, write: false, format: "iife", target: "esnext",
  alias: { "opfs-worker-under-test": underTest }, nodePaths: [here("../../node_modules")]
});
const script = bundle.outputFiles[0].text;
const server = createServer(({ url }, response) => url === "/worker.js"
  ? response.writeHead(200, { "content-type": "text/javascript" }).end(script)
  : response.writeHead(200, { "content-type": "text/html" }).end("<title>probe</title>"));
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
// A Chrome can hang before it has a page; process.exit makes Playwright kill it.
const within = (seconds, step, work) => {
  const timer = setTimeout(() => { console.error(`${step}: no answer within ${seconds} s`); process.exit(1); }, seconds * 1000);
  return work.finally(() => clearTimeout(timer));
};
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--js-flags=--expose-gc"] });
try {
  console.log("Chrome", browser.version(), underTest);
  const page = await within(30, "new page", browser.newContext().then((context) => context.newPage()));
  await page.goto(`http://localhost:${server.address().port}/`);
  const result = await within(60 + writes / 25, "writes", page.evaluate(([writes, deletes]) => new Promise((resolve, reject) => {
    const worker = new Worker("/worker.js");
    worker.onmessage = ({ data }) => resolve(data);
    worker.onerror = ({ message }) => reject(new Error(message));
    worker.postMessage({ writes, deletes, deadlineMs: 15000 });
  }), [writes, deletes]));
  console.log(JSON.stringify(result));
  if (result.error) process.exitCode = 1;
} finally { await within(10, "close", browser.close()); server.close(); }
