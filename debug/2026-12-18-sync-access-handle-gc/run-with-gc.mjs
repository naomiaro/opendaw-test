// Runs per-open-probe.js in a Chrome started with --expose-gc, every arm with gc() inside each call: no allocation, every open provoked.
// PLAYWRIGHT_CORE=<path to a playwright-core folder> node run-with-gc.mjs [opens per arm, default 800] [arm,arm,...]
// local-dead and local-live are named explicitly, with 3000 opens (local-dead needs 1000 or more). V8_FLAGS adds engine flags, e.g. "--no-maglev --no-turbofan". A throwaway profile, headless, on a page this script serves itself.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE);
const trials = Number(process.argv[2] ?? 800);
const arms = process.argv[3]?.split(",") ?? ["cleared", "retained", "primed", "getFile", "createWritable", "cleared-no-burn"];
const source = readFileSync(new URL("./per-open-probe.js", import.meta.url), "utf8");
const server = createServer((_, response) => response.writeHead(200, { "content-type": "text/html" }).end("<title>probe</title>"));
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
// A Chrome can hang before it has a page; process.exit makes Playwright kill it.
const within = (seconds, step, work) => {
  const timer = setTimeout(() => { console.error(`${step}: no answer within ${seconds} s`); process.exit(1); }, seconds * 1000);
  return work.finally(() => clearTimeout(timer));
};
const browser = await chromium.launch({ channel: "chrome", headless: true, args: [`--js-flags=--expose-gc ${process.env.V8_FLAGS ?? ""}`.trim()] });
try {
  console.log("Chrome", browser.version());
  const page = await within(30, "new page", browser.newContext().then((context) => context.newPage()));
  await page.goto(`http://localhost:${server.address().port}/`);
  await page.addScriptTag({ content: source });
  for (const arm of arms) {
    const { lostOpens, ...summary } = await within(60 + trials / 25, arm, page.evaluate(([arm, trials]) => perOpenProbe(arm, trials, { useGc: true, gapMs: 0, settleWaitMs: 3000, opensPerWorker: trials }), [arm, trials]));
    console.log(JSON.stringify({ ...summary, firstLost: lostOpens?.slice(0, 3) }));
  }
} finally { await within(10, "close", browser.close()); server.close(); }
