---
name: sdk-upgrade
description: Use when upgrading @opendaw/studio-sdk to a new release in this repo ("update to SDK 0.0.x", "bump the SDK", "like usual, with a changelog"), or when re-running the standing verification sweeps after one.
---

# sdk-upgrade

One SDK release at a time, on a branch, as one squash-merged PR that carries the bump, the
changelog, the doc audit, any demo compensation, and the sweep readings in the registers.
Root CLAUDE.md "Build & Verification" holds the READING rules per sweep (what a cell means,
what is a known defect); this skill holds the ORDER, the commands and the recipes. The
previous `changelogs/sdk-<a>-to-<b>-changes.md` is the template for the new one.

Budget: the full hardware-free set takes about an hour and a half of browser time; a release
that leaves the engine wasm alone usually needs a fraction of it (section 5, "Pick the sweeps").
Write the changelog and the docs while they run (`.md` edits do not reload the page).

Several releases behind: go straight to the newest one, one PR, one changelog named
`sdk-<installed>-to-<new>-changes.md`. `npm view @opendaw/studio-sdk time --json` gives each
release's publish time for the header; the commit range and every diff below run from the
installed tag to the new one.

## 1. Snapshot, then bump

```bash
git checkout main && git pull && git checkout -b chore/sdk-<new>
mkdir -p <scratch>/old && cp -R node_modules/@opendaw <scratch>/old/        # the installed dists, byte-exact
sed -i '' 's/"@opendaw\/studio-sdk": "<old>"/"@opendaw\/studio-sdk": "<new>"/' package.json
rm -rf node_modules package-lock.json && npm install && npm ci              # clean lockfile; npm ci must pass
rm -rf node_modules/.vite
```

`npm warn install-scripts …` on install is npm declining to run postinstall scripts, not a failure.

Then `npm run typecheck` and `npx vitest run` at once, before reading anything. A typecheck error
inside `node_modules/@types/…` or `lib.dom.d.ts` (TS2717, TS2374, TS2300) is a new transitive
dependency bringing an `@types` package that redeclares DOM names (`npm ls <package>` names who
brought it): `tsconfig.json` names its `types` for this reason, so add a needed name there, never
turn `skipLibCheck` on. Record a new runtime dependency and its licence in the changelog's version
table.

Bump `@opendaw/studio-sdk` only; sub-packages resolve transitively; never a `file:` reference.
The copy replaces `npm pack` per sub-package: it IS the installed 0.0.<old>, and it is what the
dist diff, the wasm hashes and a flip-proof (below) run against.

## 2. Read the release

```bash
cd <openDAW checkout, path in .claude/local.md> && git fetch --tags && git checkout "@opendaw/studio-sdk@<new>"
git log --oneline "@opendaw/studio-sdk@<old>..@opendaw/studio-sdk@<new>"          # merges bring main's commits into the range
git diff --stat "@opendaw/studio-sdk@<old>..@opendaw/studio-sdk@<new>" -- packages/lib packages/studio crates | grep -v 'package.json\|CHANGELOG'
```

Then update the tag in `.claude/local.md` (the checkout's pinned-tag line). For each commit under `packages/lib`,
`packages/studio/{adapters,core,core-wasm,core-processors,enums,forge-boxes,sdk}` or `crates`,
read its message and diff (`git show <sha> -- <path>`); everything else is studio app code
(one line in the changelog's "Studio-app only" paragraph). For an issue a commit "Fixes", run
`gh issue view <n> -R andremichelle/openDAW --json title,author` — one filed from this repo
closes a loop in its `debug/` note, `debug/README.md` and the memory.

A feature commit's message describes the STUDIO. Before documenting what it says, find which
half of it is SDK code: `git show --stat <sha> -- packages/app` against `-- packages/studio
packages/lib`. "Armed tracks come back with the project" wrote a field in the SDK and restored it
in `packages/app`; an SDK user gets the write and not the restore.

Installed surface, the authority over the tag:

```bash
OLD=<scratch>/old/@opendaw
for p in $(ls node_modules/@opendaw); do printf '%s: %s\n' $p "$(diff -rq $OLD/$p/dist node_modules/@opendaw/$p/dist | wc -l)"; done   # 0 + a version change = bump only
for p in $(ls node_modules/@opendaw); do diff -rq $OLD/$p/dist node_modules/@opendaw/$p/dist | grep '\.d\.ts$'; done                 # the surface map
for f in $(cd node_modules/@opendaw/studio-core-wasm/dist && find wasm -name '*.wasm'); do cmp -s $OLD/studio-core-wasm/dist/$f node_modules/@opendaw/studio-core-wasm/dist/$f || echo "CHANGED $f"; done
grep -o 'OPENDAW_SDK_VERSION = "[^"]*"' node_modules/@opendaw/studio-sdk/dist/version.js
```

`diff $OLD/<pkg>/dist/<file>.d.ts node_modules/@opendaw/<pkg>/dist/<file>.d.ts` per changed
declaration gives the exact new signatures the changelog and the docs quote.

The MIDI effect semantics audit's rules cite the crate and the manual by line: re-check every
`lib.rs:<n>` / `.md:<n>` citation in `src/lib/audit/midiEffectSemantics*.ts` and the "Rule sources"
table of `debug/2026-11-03-midi-effect-semantics/note.md` against the new tag
(`git diff --stat` over `crates/stock-devices/device-{arpeggio,pitch,velocity,zeitgeist}`,
`crates/abi`, `crates/engine/src/audio_unit/wiring.rs` and `packages/app/manual/public/devices/midi`).

## 3. Behaviour the compiler cannot see

`npm run typecheck` and `npx vitest run` passing says nothing about a demo that reads a
VALUE the release changed. For every behaviour commit in `studio-core` / `core-wasm` /
`crates`, grep `src/` for what the demos read of it (labels, field defaults, counts, orders,
preference values) before deciding "unaffected". The take labels were such a case: a release
made take numbers continue across recordings, every test passed, and a hook that read
"Take 1" as the lead-in take was wrong until a browser check. Compensate in the demos in the
same PR, with a Node test for the rule, and name the behaviour in the changelog's first list.

The same for a value the demos bound to a range: a release that widens a parameter's mapping leaves a slider's hand-written
`positions` compiling and wrong (the Arpeggio's `modeIndex`, 3 positions on an 18-value mapping, offered Up, Pinky Up and Walk). A
factory that changes what it creates moves behaviour too (a Zeitgeist on the shared Global Shuffle, whose settings outlive the
device): read `EffectFactories` and the box schemas' `mandatory` flags in the diff.

Three more kinds a green typecheck hides, each met once:

- **A field retired, a rule widened.** Grep the schema diff for `deprecated`
  (`git diff <range> -- packages/studio/forge-boxes/src/schema | grep -n deprecated`): a retired
  flag still compiles and now means nothing, and what replaced it may reach further (the `isGroup`
  flag gave way to "every bus is a group", so deleting a hand-built bus through the API deletes the
  units routed into it). Find every demo that builds the affected thing, pin the new rule in a
  Node test on a real box graph, and exercise it once on a demo's live project (the `project` from
  the React fiber, the edit, one `editing.undo()`).
- **A new question.** `git diff <range> -- packages | grep -n 'RuntimeNotifier\.'` lists every
  prompt the range adds. The demos install a notifier (`src/lib/runtimeNotifier.ts`), so a new
  `approve` on a path a sweep takes WAITS for a click there; read what the SDK does with a yes and
  with a no, and what it does in a loop (`while (await RuntimeNotifier.approve(…))` retried a
  refused save without end when nothing was installed, openDAW#574). A yes that opens a studio
  page this site lacks goes into `APPROVE_WITHOUT_ACTION`.
- **A fix to a path no sweep takes.** Say which sweep covers the changed engine area before
  calling it verified. `crates/signalsmith` and the region player's stretch branch are covered by
  `stretch-placement-debug-demo.html` and the `audio-verify` Signalsmith scenarios, not by the
  export harness (it has no stretched region). When nothing covers it, measure it (below) or
  write "not provoked" in the changelog; a path that needs a full storage or a blocked permission
  is called directly with the condition stubbed, and the note says so.

Then load the affected demo fresh in the browser, exercise the changed path (a second
recording on the same tape, the preference the release re-defaults, …) and read the result
off the page or the box graph; the test pins the rule, the browser check pins the demo.

**Measuring a fix against the previous SDK** (when swapping one dist file is not enough, the
engine wasm changed): a second checkout on the commit before the bump, served beside this one.

```bash
git worktree add --detach ../opendaw-test-sdk<old> <commit before the bump>
cp localhost*.pem ../opendaw-test-sdk<old>/ && (cd ../opendaw-test-sdk<old> && npm ci)
(cd ../opendaw-test-sdk<old> && npm run dev -- --port 5184 --host 127.0.0.1 --strictPort)   # background
# … run the same page on https://localhost:5184 and on :5173; its /__verify files land in the worktree's own .verify-output/
kill $(lsof -ti :5184 -sTCP:LISTEN); git worktree remove --force ../opendaw-test-sdk<old>
```

`npm ci` in the worktree, NEVER a link to this checkout's `node_modules`, and never `git add -A`
there: a `node_modules` link was committed that way once, reached main, and the next pull replaced
the real install with a link to itself. A new page copied into the old checkout needs its
`vite.config.ts` entry too. The old engine's box mirror rejects a newer schema, so serving the old
`engine.wasm` under the new TypeScript measures nothing; a whole old install does. A page built
to guard a fix gets this run as its positive control (the fixed defect must read as a failure on
the old SDK), recorded in its note.

A "flips when fixed" test failing is a fix landing: invert it (root CLAUDE.md). A NEW
regression test of a fix must be shown to flip: swap in the OLD dist file that carried the
fixed code (the commit's path tells which, e.g. `lib-box/dist/graph.js` for a box-graph fix),
expect the test to FAIL, then restore:

```bash
cp node_modules/@opendaw/<pkg>/dist/<file>.js $S/new-<file>.js
cp $OLD/<pkg>/dist/<file>.js node_modules/@opendaw/<pkg>/dist/<file>.js && npx vitest run <test>   # expect FAIL
cp $S/new-<file>.js node_modules/@opendaw/<pkg>/dist/<file>.js && diff -q $S/new-<file>.js node_modules/@opendaw/<pkg>/dist/<file>.js
```

## 4. XERJ corpus (only if `~/.claude/skills/xerj` exists)

```bash
SHA=$(git -C <openDAW checkout> rev-parse HEAD)
cd ~/.xerj-code/corpora/webdaw/openDAW && git fetch --depth=1 origin $SHA && git checkout -q FETCH_HEAD
cd .. && grep -n -A3 '"repo": "openDAW"' corpus.json                        # the previous sha is in the openDAW entry
sed -i '' "s/\"sha\": \"<previous openDAW sha>\"/\"sha\": \"$SHA\"/" corpus.json   # that entry only
xerj corpus index webdaw --fresh      # about four minutes, run in the background; ends "corpus 'webdaw' searchable"
```

Without the skill directory, skip this section and say so in the report.

## 5. Standing sweeps

### Pick the sweeps

Run only the sweeps that can see what the release changed (the user's rule, 2026-12-17). Decide from
section 2's evidence: the dist diff per sub-package, the wasm hashes and the changed source paths.

- **Always:** the sample-rate audit (a smoke test of the worklet bundles and the engine) and the skill
  templates page (the stamp moves).
- **`engine.wasm` changed, or the range touches `crates/engine`, `crates/engine-env` or `crates/abi`:** every
  SDK row of the table below. The engine is under all of them.
- **Otherwise, add a sweep for each changed area:**

| the range changes | add |
|---|---|
| `crates/signalsmith`, `audio_region_player.rs`, the stretch / warp adapters | stretch placement, export regression |
| `crates/stock-devices/device-{arpeggio,pitch,velocity,zeitgeist}`, the MIDI device manuals | MIDI effect placement, MIDI effect semantics, the MIDI input effect arms |
| other `crates/stock-devices/*` (audio effects), the audio device manuals | audio effect semantics, export regression; FX containers for a container device |
| `crates/engine/src/audio_unit/*`, buses, sends, solo, delay compensation | mixer routing, delay compensation, export regression |
| `crates/engine/src/midi_output.rs` or its wiring | MIDI output timing |
| an instrument crate (`device-{vaporisateur,neon,cubed,surgeon,korpus,tubular,guitar,apparat,…}`, `opendrum`), an instrument manual | instrument contract, instrument claims |
| Nano / the sampler | Nano play modes |
| `core/capture/RecordAudio*`, `CaptureAudio*`, the recording engine path, `RecordingWorklet` | recording alignment (all four passes), hidden-page `modal`, capture-armed, combined |
| `core/capture/RecordMidi*`, `CaptureMidi*` | MIDI input alignment (all, loop-wrap ×5, the effect arms), combined |
| input monitoring, capture monitor pan | monitoring mono return, monitor pan law |
| `crates/engine/src/modulation.rs`, `advance_modulation`, the transport crate, modulator adapters, `ProjectModulation`, the modulation manual | modulation |
| `AudioBounce`, `AudioUnitFreeze` | Freeze vs Bounce |
| offline render, `renderSection`, the offline worker's render loop, export | render-section latency, export regression |
| loudness / analysis DSP | loudness meter |
| `HRClockWorker`, `HRClock`, the perf buffer, `cpuLoad` | DSP-load clock restart |
| `sleep` / `wake`, `handleCpuOverload`, `BufferUnderrunDetector`, the engine state bytes (`write_engine_state`) | engine sleep isPlaying |
| parameter adapters, automation, `lib-box` writes | #459 param-write page, sample-rate (automation family) |
| `lib-dom` frames, the sync stream, `AnimationFrame` | hidden-page `modal`, MIDI output timing |
| box schemas or adapters in general | the audits whose demos build the changed boxes (grep `src/lib/audit` for them) |

When an area is unclear, run the sweep. A path that no sweep takes is measured another way or written
"not provoked" (section 3). The changelog lists every sweep that did not run and why: "nothing it covers
changed (<the evidence>)". The registers get a section only for the sweeps that ran. The 0.1.8 upgrade
is the worked example: engine wasm byte-identical, `RecordMidi` and the soundfont loader changed, so the
run was sample-rate, recording alignment at 48 kHz (the worklet bundle had changed), MIDI input
alignment and the skill templates.

### Running them

Dev server: `npm run dev -- --port 5173 --host 127.0.0.1 --strictPort` (reuse a running one).
Playwright MCP, a REAL click on each Run button, the tab visible throughout, one page at a
time. Poll with one `browser_evaluate` per ~95 s:

```js
async () => { const t0 = Date.now(); while (Date.now() - t0 < 95000) { const s = document.querySelector('#audit-state')?.getAttribute('data-audit-state'); if (s === 'done' || s === 'error') return s; await new Promise(r => setTimeout(r, 3000)); } return 'still ' + document.querySelector('#audit-state')?.getAttribute('data-audit-state'); }
```

| page | start | hardware | reads |
|---|---|---|---|
| `samplerate-audit-debug-demo.html?family=all&bpm=all&rate=all` | auto-runs on load | none | header "240 cells — 240 pass"; per-family maxima from the table (evaluate: max of column 7 per family; for `audio-wrap-click` / `-dip` that column is unjudged, read their report column: the dip −3.1 dB, the wrapped hit −2.8 dB / +1.05 ms) |
| `recording-alignment-audit-debug-demo.html?scenario=all&bpm=all&rate=48000`, then `&rate=44100`, then `?scenario=multitrack-all&bpm=120&rate=48000`, then THREE `?scenario=multitrack-start&bpm=120&rate=48000&graphChurn=on` | `button:has-text("Run audit")` | none — a synthetic in-context loopback, no microphone, the room does not matter | `node .claude/skills/sdk-upgrade/scripts/recsum.cjs .verify-output/recaudit-summary-<run>.json`; `mtsum.cjs` for `recaudit-mt-summary-<run>.json`; then `node scripts/audit/recording-alignment/one-quantum-events.ts` (the `| <new> |` rows) |
| `param-write-enabled-flip-debug-demo.html` | `button "Run"`, once per load | none | the FIXED line |
| `plugin-delay-compensation-debug-demo.html` | `button "Run"`, disabled until the engine booted | none | every row "lag 0 frames" (read `document.body.innerText` from "Step 1"; there is no table). It compares separate offline renders, each trimmed by the reported latency, so it guards that a device reports its real delay, not junction alignment (the mixer routing audit's `pdc-*` rows) |
| `midi-effect-placement-audit-debug-demo.html?device=all`, then `&rate=44100` | `button:has-text("Run audit")`, disabled until booted | none | every row `as-predicted` (table) |
| `midi-effect-semantics-audit-debug-demo.html`, then `?rate=44100` | `button:has-text("Run audit")`, disabled until booted | none; about 70 s each | `node scripts/audit/midi-effect-semantics/table.ts`; every row `as-registered` or `no rule`, a `changed` row is the finding. New rows read `rule holds, unregistered`; `--accept` only after the user's read |
| `render-section-latency-debug-demo.html`, then `?rate=44100` | `button "Run"`, disabled until booted | none; about 25 s each | `Done: no frames lost on any of 12 rows`, the rows the formula names reading "fixed: no frames lost" (openDAW#530); "defect present" is a regression, "differs from the formula" a loss nobody predicted |
| `export-regression-audit-debug-demo.html`, then `?rate=44100` | `button:has-text("Run audit")`, a real click once it is enabled | none; deterministic; about a minute (308 rows) | every row `identical` (the note's "Expected" line gives the clean / known split; a `known-finding` row is not a pass); a `changed` row is the finding: `node scripts/audit/export-regression/table.ts <token>` (the library clone gives the sample figures), then file or accept; `failing` with no label is a defect; a `no longer reproducing` line is a fix landing: retire the label in `exportRegressionFindings.ts` with any evidence only it read, turn its tests into fails-with-no-label, record it in the note, re-run, re-accept after a person's read (retired so far: #533 / #534 on 0.0.183, #536 on 0.0.184). `--accept <token> --library ~/Code/opendaw-export-wavs` only after a person's read. Errored rows are a finding, also on one source: read the console for `[OPFS]` lines before repeating the rate (the old stall is closed, `debug/2026-12-18-sync-access-handle-gc/note.md`). `debug/2026-11-06-export-regression/note.md`, "Reading recipe" |
| `nano-play-modes-debug-demo.html`, then `?rate=44100` | `button:has-text("Run audit")`, disabled until booted | none | every row `as-expected` (table; the mono fade 40 dB down in 4.5..9 ms, a one-shot eighth sounding 1 s) |
| `stretch-placement-debug-demo.html`, then `?rate=44100` | `button:has-text("Run audit")`, disabled until booted | none; about five seconds each | every row `as-expected`: no play mode, varispeed and Signalsmith with no stretch and no transpose within a frame of the warp map on every click, a stretched or transposed Signalsmith row with its median within 256 frames (a click is smeared across the 4096-frame block, so single clicks wander by milliseconds). An unprocessed Signalsmith row (`signalsmith-1`, `signalsmith-1-at-0`) off by a multiple of 128 frames is a per-region delay back; only those two rows can see a delay of one or two quanta. Never skip it on a release that touches `crates/signalsmith` or `audio_region_player.rs`. `debug/2026-11-23-stretch-grid-placement/note.md` |
| `audio-effect-semantics-audit-debug-demo.html`, then `?rate=44100` | `button:has-text("Run audit")`, disabled until booted | none; about 20 s each | `data-counts="197,0,0"`: every row OK; a not-OK or errored row is the finding. `debug/2026-12-16-audio-effect-semantics/note.md`, "Reading a later run" |
| `mixer-routing-audit-debug-demo.html`, then `?rate=44100` | `button:has-text("Run audit")` once "Ready" shows | none; about 5 s each | `data-counts="67,0,0"`, the `done` states are in root CLAUDE.md; any not-OK or errored row is the finding; a `?family=` run leaves out the controls, follow it with `?family=control`. Summary `.verify-output/mixer-routing-summary-<token>.json`; `debug/2026-12-16-mixer-routing/note.md`, "Reading a later run" |
| `modulation-audit-debug-demo.html`, then `?rate=44100` | `button:has-text("Run audit")` once "Ready" shows | none; offline, silent; about 9 s each | `data-counts="82,0,0"`; the controls are in root CLAUDE.md; any not-OK or errored row is the finding. Summary `.verify-output/modulation-summary-<token>.json`; `debug/2026-12-17-modulation/note.md`, "Reading a later run" |
| `live-edit-parity-audit-debug-demo.html`, then `?rate=44100` | `button:has-text("Run audit")` once "Ready" shows | none; Chrome; offline, silent; about 42 s each | `data-counts="82,0,0,3"` (the fourth is known findings); a not-OK or errored row is the finding, "no longer reproducing" in the status line a fix landing. `debug/2026-12-22-live-edit-parity/note.md` |
| `source-position-edit-debug-demo.html`, then `?rate=44100` | `button:has-text("Run")` once "Ready" shows | none; Chrome; offline, silent; about 5 s each | `#verdict[data-verdict]` BUG PRESENT while the finding stands, FIXED after. `debug/2026-12-22-live-source-position-edit/note.md` |
| `instrument-contract-audit-debug-demo.html`, then `?rate=44100` | `button:has-text("Run audit")` once "Ready" shows | none; offline, silent; about 35 s each | `data-counts="259,0,0"`; a not-OK or errored row is the finding. Summary `.verify-output/instrument-contract-summary-<token>.json`; `debug/2026-12-17-instrument-contract/note.md` |
| `instrument-claims-debug-demo.html?row=all`, then `&rate=44100` | `button:has-text("Run")`, once per load | none; offline, silent | `#verdict[data-verdict]` FIXED (`data-cubed-env-mod`, `data-clap-room`); `data-upload` `uploaded` |
| `fx-containers-audit-debug-demo.html`, then `?rate=44100` | `button:has-text("Run audit")`, disabled until booted | none; about 3 s each | every row OK (`as-claimed`; `differs` for `control-differs`; `reported` for `crossover-out-of-order`) except the three `empty-frequency-split-*` rows, which read `differs` by 1–2 float ulps (−150 / −144 dBFS) where the manual says bit-identical; a figure past that, any other row not OK or an errored row is the finding. `debug/2026-12-15-fx-containers/note.md` |
| `freeze-bounce-audit-debug-demo.html`, then `?rate=44100` | `button:has-text("Run")` once "Ready" shows | none; offline, silent; about 13 s each | 13 of 13 rows `as-source` (the level row, the peak between −20 and −1 dBFS, and twelve claims of `AudioBounce.ts` / `AudioUnitFreeze.ts`); a `differs` row is the finding, an `error` row a harness failure. `debug/2026-12-15-freeze-vs-bounce/note.md` |
| `monitoring-mono-return-debug-demo.html` | `button "Run"`, once per load | none; about 50 s | `#verdict` attributes: `data-verdict` FIXED, `data-restart` `kept`, `data-capture-mono` `follows`, `data-monitor-pan(-mono)` `unity`, the #528 main-output rows ok (root CLAUDE.md) |
| `monitor-pan-law-debug-demo.html` | `button "Run"`, once per load | none; about 35 s | FIXED, `data-monitor-law(-mono)` `unity`, `data-mono-direct` `mixed-down`; `data-stack` `balance-in-series`, `data-one-sided` `both-remove`; `other` on either is a shape the page has no name for, a finding |
| `capture-armed-without-input-debug-demo.html` | `button "Run"`, once per load | none; about 20 s | FIXED, `data-after-refusal` `disarmed`, `data-signal` `notice` |
| `loudness-meter-audit-debug-demo.html?case=all`, then `&rate=44100` | `#run` | none; silent; ~12 min each | `node .claude/skills/sdk-upgrade/scripts/loudsum.cjs .verify-output/loudness-audit-<run>.json` prints the register's table rows |
| `midi-input-alignment-audit-debug-demo.html?scenario=all&bpm=all`, then `?scenario=loop-wrap&bpm=120&repeats=5`, then `?scenario=nominal-start&bpm=120&effect=arpeggio` and `&effect=pitch` | real click | IAC Driver online (Audio MIDI Setup) | `node scripts/audit/midi-input-alignment/table.ts` |
| `midi-audio-combined-audit-debug-demo.html?scenario=all&bpm=120` | real click | IAC + built-in mic and speakers, quiet room, window uncovered | `node scripts/audit/midi-audio-combined/table.ts` |
| `midi-output-timing-audit-debug-demo.html?bpm=140&density=32nd&transport=both&repeats=2&frameDriver=hidden-safe`, then `…&jank=mid`, then `?bpm=all&density=both&repeats=2&frameDriver=hidden-safe` | real click | IAC Driver online, window uncovered | the PAGE cell first (`bus-true`, or nothing counts); engine cells `on-time`, with jank too (a janked cell off the delay reads `investigate`; no band is pinned); `node scripts/audit/midi-output-timing/table.ts`. Never skip it on a release that touches the MIDI Output device (`crates/engine/src/midi_output.rs`, its wiring) |
| `recording-hidden-window-debug-demo.html?driver=hidden-safe&interrupt=cover&hideAt=start`, then `?interrupt=modal&hideAt=start|mid|stop` | real click | `cover` needs a HAND (Cmd+H, count five, click Chrome in the Dock); `modal` needs the dialog handler after five seconds | both takes `intact` |
| `chromium-watched-issues-debug-demo.html?issue=first-read` | `button "Run"` | none | `#verdict[data-verdict]`; read against the Chromium entries in `docs/known-vendor-issues.md` (`STALE FIRST READ` is the measured entry, `FIRST READ TRUE` would be the fix; `NOT CHECKED context-not-running` or `too-few-runs` judged nothing) |
| `chromium-watched-issues-debug-demo.html?issue=suspend-resume&tracker=1` | `button "Run"`, up to three runs | none | `HALF RATE` while the Chromium bug is open (the register's measured entry); the race does not fire on every run (Chrome 156: one `CLEAN` in three), so a `CLEAN` is the finding only when three runs in a row read it. A `NOT CHECKED <step>` (a cycle failed, whatever the cycles before it read), `no-signal` (a silent baseline), `no-baseline-purity`, `processor-error-tone` or `<n>-cycles` judged nothing: re-run it |
| `chromium-watched-issues-debug-demo.html?issue=capture-gaps&source=loopback&rate=48000`, then `&rate=44100` | `button "Run"` | none; 60 s each | the verdict and the start-window figures against the register's stream-start zero run; `NOT CHECKED source-ended`, `source-muted` or `source-empty-input` (the source failed, its zeros are not the browser's), `no-signal` (nothing in the first 5 s) or `<s>-s` judged nothing |
| `chromium-watched-issues-debug-demo.html?issue=opfs-flush`, then `?issue=opfs-usage` (in-session) | `button "Run"` | none | flush medians against the register's figures; `opfs-usage` in-session reads `COUNTED`, and a `NOT CHECKED write-none`, `write-short`, `write-size-mismatch` or `readings-missing` is a write or an `estimate()` that failed, not kept for a restart |
| `chromium-watched-issues-debug-demo.html?issue=bfcache` | `button "Run"`, then "Navigate away", then the browser's Back | the USER'S Chrome (claude-in-chrome): Playwright's Chrome runs with `--disable-back-forward-cache` and reads `NOT CHECKED not-cached` | `HALF SPEED` is the measured entry, `NORMAL` would be the fix |
| `chromium-watched-issues-debug-demo.html?issue=freeze` | `button "Run"`, then, at "Freeze this page", the tab's DevTools → Protocol monitor: `Page.setWebLifecycleState` `{"state":"frozen"}`, a few seconds, then `{"state":"active"}` | the USER'S Chrome by hand: Playwright's Chrome delivers no `freeze` to a visible page and reads `NOT CHECKED no-freeze`; `chrome://discards`' Discard reloads the tab and reads `NOT CHECKED discarded-not-frozen` | `HALF SPEED` (worklet clock about 0.5, control about 1) is the tracker's comment #3 reproduced; `NORMAL` would mean Chrome no longer slows a resumed page; `NOT CHECKED control-slow` or `context-<state>` judged nothing |
| `chromium-watched-issues-debug-demo.html?issue=opfs-usage`, then `&truncateFirst=1`, each followed by a restart | `button "Run"`; the judging load needs no click | a restart: `browser_close` on the Playwright MCP's Chrome (no hand), or in the user's Chrome Cmd+Q, start Chrome, type the URL (no session restore) | `NEGATIVE USAGE` with the decoded saved figure; `restartDriftBytes` against the previous restart (about −64 MiB plain, about 0 truncate-first, plus anything else deleted in between); `NOT CHECKED not-restarted` is a reload (readings kept), `restart-no-estimate` an `estimate()` without a usage (not kept as the last restart). A stored entry an older page wrote is cleared with a console warning: run the in-session half again |
| `chromium-watched-issues-debug-demo.html?issue=capture-gaps&source=mic&rate=48000`, then `&rate=44100` | `button "Run"` | the built-in microphone, a quiet room | as the loopback rows |
| `chromium-watched-issues-debug-demo.html?issue=capture-gaps&source=mic&rate=48000&stallMs=80&stallEvery=1000`, then `&rate=44100`, then `&source=loopback` | `button "Run"` | the built-in microphone, a quiet room; 60 s each | the microphone reads `GAPS` with most zero runs at stall times (`verdictDetail`; about one 32 ms run 48–72 ms after each of the 55 stalls) while the Chromium bug is open, the register's measured entry; `0 of <m>` at stall times there is the finding. The loopback reads `CLEAN` or `START GAPS` under the same stalls; `stallFailed` or a `NOT CHECKED stall-<n>…` is a stall that never answered. `&input=<label text>` picks a USB microphone (`NOT CHECKED mic-Error-no-input-matching-<text>` when none matches; the console lists the inputs) |
| `chromium-watched-issues-debug-demo.html?issue=capture-gaps&source=mic&rate=48000&latencyHint=0.04`, then `0.1`, `0.2`; `&source=loopback&latencyHint=0.2` | `button "Run"` | a microphone (`&input=<label text>` for a USB one), a room with its normal noise; 60 s each | the tracker JSFiddle's lever: `START GAPS` or at most one short run about 0.55 s in (384 / 256 frames at 0.1 / 0.2 s, `runLengthsIn480s` under 1) plus a start-window run is the register's reading; a run of whole 480s or a run after the first second is the finding; `captureRms` shows the room was not silent |
| `chromium-watched-issues-debug-demo.html?issue=capture-gaps&source=mic&rate=48000&seconds=90&speakerTone=0`, then `&dither=1` | `button "Run"` | a microphone, a room with its normal noise; 90 s each | silent output (`&speakerTone=0`, the recorder writing zeros to the destination) reads `GAPS` with `runsNear30s` 1, one 128-frame run just after the 30 s mark, while the Chromium bug is open; `&dither=1` reads `CLEAN` or `START GAPS` with `runsNear30s` 0 on the built-in microphone (a quiet USB microphone read one run in 1 of 2 dithered rows; see the register). `clockDipSeconds` names any second the context clock ran under 0.75 of the wall clock; `latencyChangedAtSecond` and `sinkIdChanged` name a change in what the context reports (none around the 30 s mark so far) |
| `chromium-watched-issues-debug-demo.html?issue=capture-gaps&source=crosscontext&rate=44100&seconds=90`, then `&rate=48000&generatorRate=48000`, then `&dither=1` | `button "Run"` | none; 90 s each | tracker comment 50's two-context graph: `START GAPS` with one 441-frame start run (`startRunLengthsIn441s` 1) at 44 100, and `GAPS` with one 480-frame run about 32 s in (`runsNear30s` 1) at 48 000, `CLEAN` with `&dither=1`, while the Chromium bug is open; the `generator…` figures are the generator context's witness |
| `chromium-watched-issues-debug-demo.html?issue=suspend-resume&tracker=1&witness=mic` | `button "Run"` | the built-in microphone and speakers, a quiet room | `HALF RATE` as the hardware-free row, and the microphone's purity drop as the audible confirmation; a `DISTORTED (mic only)` with the clock true is a candidate (a room sound reads the same), not a reproduction |
| `chromium-watched-issues-debug-demo.html?issue=output-latency` | `button "Run"` | a Bluetooth output connected and selected during the 30 s | the `outputLatency` rows before and after the switch; no verdict |
| `chromium-watched-issues-debug-demo.html?issue=output-latency&roundtrip=1&isolate=1&gain=1`, then `&sink=<the headset label>` | `button "Run"` | the built-in microphone, a quiet room; the Bluetooth half needs the headset connected and a hand to hold one earbud to the mic | 10 of 10 clicks each; the headset median minus the speaker median (about 200 ms typical, about 280 ms on the first stream after connecting) against the reported difference (133 ms); a `NOT CHECKED 0-of-10` names the output device the clicks went to, `clock-pair-unstable` is page-clock pairs that spread too wide to place the clicks (`outputPairSpreadMs`, `capturePairSpreadMs`), `non-positive-round-trip` a click found at or before it played |

**The vendor rows are not part of an SDK upgrade** (the user's rule, 2026-11-23): every
`chromium-watched-issues-debug-demo.html` row above, and the tracker re-read in section 6, run only
when the user asks for a vendor pass. They load no SDK engine, so a release cannot move them. The
SDK's own debug pages (every other row) are the upgrade's sweep. Say in the changelog that the
vendor rows were not run.

Mechanics met on the sweeps:

- The MIDI input rows (the sweep, loop-wrap, both effect arms) run in the Playwright browser with
  the IAC Driver on: they are part of the hardware-free set. The MIDI output timing audit still
  needs the user's Chrome.
- The hidden-page `modal` rows run unattended: on a fresh page register
  `page.on('dialog', d => setTimeout(() => d.accept(), 5000))` before `goto`, click
  `getByRole('button', {name: 'Run', exact: true})`, and reuse that page for `mid` and `stop`.
- The render-section page prints "fixed: no frames lost" seven times for six rows (its own
  description is one); read the `Done:` line.
- The offline audits (no realtime clock) can run both page rates at once, each in a tab of its own: start them a
  second apart, since a summary file is named by the millisecond the run started and two equal tokens overwrite each
  other. The realtime pages (recording, monitoring, MIDI, loudness) run one at a time.
- A register a sweep left unchanged keeps the SDK label it was accepted under; nothing is
  re-accepted for a run that reads all `identical` / `as-registered`.
- The 44.1 kHz recording pass shows one repeat (`loop-wrap/120` r2) with a 0.04 ms tail on some
  releases and not on others; it is in the register.

Run the hardware-free rows yourself; the IAC (MIDI output), combined and `cover` rows, and (on a vendor
pass) the Chromium probe's bfcache, OPFS restart, microphone and Bluetooth rows, need the user's Chrome,
hardware or hand — ask for them at the end rather than skipping silently. The Chromium
probe loads no SDK engine (two probes import lib-dsp's WAV encoder, nothing else): its rows say whether a watched browser issue still stands, and a
changed verdict moves the register entry, never the SDK's reading. Judge every cell
against its register (root CLAUDE.md names them) and against `docs/known-vendor-issues.md`;
a changed row is the finding, a listed defect or a listed vendor behaviour is not. Per-release sections, in the shape of the previous release's: "Standing sweep
on <new>" in `debug/2026-09-02-recording-start-alignment/note.md` (single tape table,
multi-mic table, forced table, the one-quantum count, a Reading) and "SDK <new>, 48 kHz /
44.1 kHz" in `debug/2026-10-02-loudness-meter/note.md` (the loudsum rows). The MIDI,
combined and hidden-page registers get a section only when their rows were run; the
sample-rate maxima, the #459 and the delay-compensation pages are recorded in the changelog
only. Envelopes land in `.verify-output/` (untracked).

## 6. Changelog, docs, memory

`changelogs/sdk-<old>-to-<new>-changes.md` in the previous file's shape: a header (publish
date, commits tag-to-tag, files), a numbered list of what matters for this repo (demo
behaviour changes first, repo-filed issues fixed, then features), the sub-package version
table (changed / byte-identical bumps / unchanged, licences, wasm binaries changed with
sizes), one section per item with the mechanism and the upstream tests, a "Studio-app only"
paragraph, and "opendaw-headless follow-ups shipped with this upgrade" with the sweep readings,
the docs touched and the API claims verified against the tarballs.

Every sentence about behaviour in the changelog, a note or an issue is one of three kinds, and
says which: **measured** (with the run), **read from the code** (with the file), or **not
provoked**. A stub that stops a loop measured the repeats, not that the loop is endless. A table's
per-row median is not a figure for a single event. A figure from one comparison (two renders'
envelopes) is not a placement to the frame. The review agents find these; write them right first.
An upstream issue's TITLE carries the measured claim only, and editing a posted issue needs the
user's word.

Docs: grep every changed identifier across `documentation/`, `documentation/internals/`,
root `CLAUDE.md` and the category `CLAUDE.md`s; on a vendor pass only (see section 5), in `docs/known-vendor-issues.md` re-read each
open tracker (the two Bugzillas through `node .claude/skills/sdk-upgrade/scripts/bugzilla.cjs
<host> read <id>…`, the Chromium tracker through the browser), update "Last checked" on every
entry a sweep exercised, sweep the three trackers for new open Web Audio, worklet, OPFS and Web MIDI
issues (`bugzilla.cjs <host> search "AudioWorklet" "WebMIDI"`; the Chromium components Blink>WebAudio and
Blink>WebMIDI, `status:open WebMIDI` as the search, each sorted by modified), and
add an entry for any vendor behaviour the upgrade ran into; chapter docs state the present, so
`grep -rnE '0\.0\.1[0-9]{2}' src documentation CLAUDE.md` must find no new version
qualifier outside `changelogs/` and `debug/`. `grep -ri moises` over the diff must be empty.

End: `npm run typecheck`, `npx vitest run`, `npm run build`, `npm ci`; commit with the
Co-Authored-By trailer (the skill's own edits travel in the same PR); `gh pr create --base
main` with the body in the previous upgrade PR's shape (`gh pr list --state merged --search
"chore/sdk" --limit 3`); `/pr-review-toolkit:review-pr`, fix Critical and Important, `gh pr
edit --body-file`, no narrative comments. Merging is the user's call (`gh pr merge <n>
--squash`). Record: `project_sdk_<new>_upgrade.md` in the memory directory (what the release
changed for the repo, every sweep figure the next upgrade should expect, what is open) with a
one-line `MEMORY.md` pointer; `reference_opendaw_source.md` to the new tag; a `debug/README.md`
row for any loop the release closed.

## 7. The `opendaw` skill (`plugins/opendaw/skills/opendaw/`)

The public skill is stamped with one SDK release and must move with the repo:
1. Run `skill-templates-debug-demo.html` (a real click on Run, then `?frames=off`): expect `PASS` and the control's
   `PASS (control: …)`. A FAIL is the templates broken by the release (boot order, a renamed export, a URL).
2. Grep the skill (`SKILL.md`, `references/`, `templates/`) for every identifier the changelog renamed or
   removed, and re-check every behaviour the release changed against the rule that states it. A rule that no
   longer holds is rewritten to the new behaviour, never qualified with a version.
3. Add the release to `references/upgrades.md`: what an app on the previous stamp must change, one line each.
4. Bump `STAMP` in `scripts/check-sdk.sh`, the version line in `SKILL.md`, and `version` in
   `plugins/opendaw/.claude-plugin/plugin.json` (a minor bump per SDK release: 0.1.x → 0.2.0).
5. Re-run the skill's evaluation tasks with the plugin loaded (`claude -p … --plugin-dir plugins/opendaw`) if a
   top rule changed.
6. After the upgrade PR merges, tag the merge commit with the skill's version, the SDK in the message:
   `git tag -a opendaw-skill/v<plugin.json version> <merge sha> -m "opendaw skill v<version> — verified against
   @opendaw/studio-sdk <new>"`, then push the tag (the user's word, as for any push of a tag).

Versioning between SDK upgrades: the tag names the SKILL's version, never the SDK's, so a later skill change on the
same SDK gets a tag of its own. Every PR that changes `plugins/opendaw/` bumps `version` in `plugin.json` (a patch
bump for a fix or a reworded rule, a minor bump for a new rule, reference or template) and is tagged the same way
after it merges. Tags never move. First tag: `opendaw-skill/v0.1.0` on the merge of PR #254 (SDK 0.0.192).

The skill is public and MIT: nothing private, no local paths, no openDAW source pasted (AGPL); `grep -rniE
"moises|studio 2|/Users/|local\.md|xerj" plugins/` must be empty.

## Common mistakes

- Installing before copying `node_modules/@opendaw`: the old dists are gone, and the
  changelog's "byte-identical" and wasm claims have nothing to stand on.
- Reading a cell against a fixed number instead of its register and its own row figures.
- Calling the recording-alignment sweep a microphone measurement: it is a loopback.
- Treating a green typecheck as "no demo impact" (section 3).
- Editing `src/` or `public/` while a sweep runs: Vite reloads the page and the run is lost.
  `.md` files are safe to edit during a run.
- Linking `node_modules` into a second worktree, or `git add -A` in one: stage named paths, and
  read `git diff --stat main...HEAD` for files that do not belong before a merge.
- Documenting a studio feature as an SDK one (section 2), or a commit message's claim as measured.
- `toEqual` on SDK boxes in a new regression test: it compares structure and passes on the wrong
  box. `toBe` per slot.
- Calling a fix verified because every sweep is green, when no sweep takes the fixed path.
