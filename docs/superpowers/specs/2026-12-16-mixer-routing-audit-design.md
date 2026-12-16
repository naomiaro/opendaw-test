# Mixer and routing audit — design

**Date:** 2026-12-16. **SDK:** `@opendaw/studio-sdk@0.1.7` (openDAW checkout pinned to the release).

## Intent

The second gap of the coverage survey, after the audio effect semantics audit (PR #270): nothing here measures what
the mixer does to sound. The mixer groups demo checks structure (buses built, units routed), the monitor pan audits
check the capture's monitor path, and the plug-in delay compensation page checks one track with an insert. The
channel strip, sends, buses, solo and delay compensation across routing are unmeasured.

The audit is an unlisted, deterministic, offline page: one row per claim, each rendered and judged, run as a
standing sweep after every SDK upgrade, and read as a defect hunt the first time (the repo's rule: every demo and
audit plans a measurement per manual or API claim). Audit-only: no public demo page comes out of it (the user's
choice).

## Goals

- Every numeric or behavioural claim of the mixer manuals (`mixer.md`, `audio-bus.md`, `group-bus.md`,
  `delay-compensation.md` under `packages/app/manual/public/` in the checkout) becomes a row judged against the
  manual.
- Behaviour the manuals do not describe but the SDK defines (send `routing` Pre/Post, send pan, solo across buses and
  sends, the master exempt from solo) becomes rows judged against the SDK source, marked as such.
- Positive controls prove each reader can fail.
- A standing-sweep entry in root `CLAUDE.md`, a dated debug note with the register of results, at both page rates.

## Non-goals

- Live (real-time) behaviour: toggling solo or mute mid-playback, de-click ramps, clicks when a send is added during
  play. A later live arm only if an offline row finds something.
- Automation or modulation of mixer parameters (the survey's next gap is modulation; it gets its own audit).
- Node tests rendering through `engine.wasm` (the skill documents only sync and checksum in Node; out of scope).
- Sidechains, audio sinks, effect composites (covered by the FX containers audit), the mastering panel, metering
  and the UI-only manual items (exclude toggle, keyboard shortcuts, folding, clip rows).
- Fixing anything: findings go through `/sdk-issue` as usual, drafted for the user's read.

## Anti-goals

- A row that passes on near-silence (memory: the Freeze vs Bounce page passed every comparison on a near-silent
  project). Every judged channel has an absolute level floor, as in the effect semantics audit.
- Predictions taken from the crate for a claim the manual makes. A manual row's prediction and tolerance come from
  the manual, fixed before the first run; the crate is read afterwards to explain a row that is not OK.
- A source row whose prediction was fitted to a first run.

## Constraints

- Offline renders only, through `renderOfflineSlice` with `mutateCopy` (the WASM offline worker; the master
  Maximizer removed on the copy, exactly one or the row errors).
- Both page rates (`?rate=48000` default, `?rate=44100`); offline-only, so no device-rate pass beyond a one-time
  proof if the note wants it.
- Signals generated in memory at the page rate; no assets, no hardware.
- Repo conventions: effect chains through the adapter layer (`audioEffectsFieldOf`, `insertDevice`), parameters
  through `src/lib/deviceFields.ts`, buses through `AudioBusFactory.create` and `output.refer(bus.input)` (the mixer
  groups demo's way), sends as `AuxSendBox.create` (no `project.api` call exists; repo precedent
  `src/lib/audit/exportRegressionProject.ts:229-235`).
- `npm run typecheck` clean; logic in `src/lib/audit/`, Node tests beside each file.

## Approaches

- **A. Offline audit page, the effect semantics pattern — chosen.** Deterministic, both rates, fits the standing
  sweep beside the other offline audits; the offline worker runs the same engine (strip, sends, solo resolution and
  compensation are engine-side, `crates/engine/src/audio_unit/` and `crates/engine-env/`).
- B. Live page tapping the output: only adds real-time behaviour (de-clicks, toggles during play), needs a real click,
  an uncovered window and tolerances. Deferred.
- C. Node tests against `engine.wasm`: CI-able, and upstream does render through the wasm engine in Node
  (`core-wasm/test/delay-compensation.test.ts`, which already covers master, bus, send, stems and Werkstatt under the
  cap), but the repo's skill documents only sync and checksum there, and the audit belongs beside the other offline
  pages. Ruled out for now; the hunt value is in what upstream's tests do not cover (the cap, nesting, metronome,
  chains, solo).

## What the source says (read 2026-12-16, for the source rows and for what to expect)

- Channel strip (`crates/engine-env/src/channel_strip.rs`): gain `db_to_gain(volume)`; pan is a linear BALANCE law —
  left × (1 − max(pan, 0)), right × (1 + min(pan, 0)); unity on both channels at centre. Mute multiplies by 0.
- Volume field schema (`forge-boxes/src/schema/std/AudioUnitBox.ts`): min −96, mid −9, max +6 dB. The mixer manual
  says the fader is −54 to +6 dB.
- Aux send (`crates/engine-env/src/aux_send.rs`, `audio_unit/mod.rs:122–129, 307`): send gain in dB, send pan the
  same balance law. `routing` Pre taps the unit's pre-strip buffer (after its effects, before volume/pan/mute), Post
  its strip output. Schema default `routing = Post`. The node's own header comment says "PRE-fader"; the binding
  comment says Pre/Post is honoured — the rows settle it.
- Solo (`audio_unit/mod.rs` `update_solo`): with any unit soloed, a unit is silenced unless it is soloed, the output
  unit, or "virtually soloed". Virtual solo comes from two walks: from each soloed unit along its OUTPUT routes
  (`routed` bus and audio sinks, not sends) recursively, and from each soloed BUS to all its feeders (routed units,
  aux senders, sinks), recursively. Consequence to measure: soloing a track that sends to an FX bus silences the FX
  bus's return (the send target is not on the output walk), while soloing the FX bus keeps its senders audible.
- Solo on the output unit: `is_output` exempts it from silencing, but its own `solo` still counts toward `has_solo`
  (`mod.rs:929-938`); see family 8.
- Compensation (`crates/engine-env/src/compensation.rs`): `MAX_COMPENSATION_SECONDS = 0.1`,
  `ceil(0.1 × rate)` frames. Past the cap the other paths are delayed by the cap and the latent path lands late by the
  excess; the crate's own tests name the cases (sub-bus, latent earliest path).

## Rows

Each row: an `id`, a `claim` (quoted manual sentence with its section, or `source: <file:line>`), an `authority`
(`manual` | `source`), the build (units, buses, sends, settings), the reader, the prediction with tolerance, and the
`expected` status. Statuses: `as-claimed` (manual row holds), `as-source` (source row holds), `differs`, `reported`
(the manual gives no figure; shown, never fails), `error` (a throw or a failed level floor). A row is OK when its
status equals its `expected`. As in the effect semantics audit, a manual or source row keeps `expected: as-claimed` /
`as-source` even when a finding is known before the run: it reads not OK, the not-OK count goes into the CLAUDE.md
entry's `data-counts`, and a fix landing shows as that row turning OK. Only positive controls carry
`expected: differs`.

Families and the rows the builder starts from (the builder may split or add rows; the claims are fixed):

1. **Level check.** The reference render's peak lies between −20 and −1 dBFS on both channels.
2. **Strip — manual.** Fader in dB: −12 dB and +6 dB read as gain ratios within 0.1 dB. Fader range: manual −54..+6
   against the schema's −96..+6 (a range row, no render, read through `SchemaParameters.describe` or the run-time
   schema; expected `as-claimed`, so it reads not OK: the finding to report. The studio's own fader marks run to −96;
   −54 is only its peak meter's scale). Pan centre outputs equally to left and right (passes under any symmetric
   law; family 3 carries the unity claim). Mute silences the channel (output below −120 dBFS with the input floored).
3. **Strip — source.** Pan law: +1 silences the left and leaves the right at unity; −0.5 halves the right (−6.02 dB)
   and leaves the left at unity; +0.5 mirror.
4. **Signal flow — manual.** "Fader, Pan, Sends (post-fader)" (mixer.md §2):
   - A default send (no `routing` written) from a unit at −12 dB into an FX bus whose return is read alone reads
     −12 dB. "Alone": the source's own output is routed to a second, muted bus (the "dry bus"), so the dry path leaves
     the master without touching the source's strip, which the send taps. This dry-bus rig serves every row that
     reads a return by itself.
   - Pan comes before the send: source pan +1 with a default send, the return is right-only.
   - A send's level control: send gain −6 dB reads −6 dB on the return.
   - Send keeps the original: dry + send both reach the master, and the master equals the sum of the two paths
     rendered separately (each addend floored; tolerance above bit-exact, since summing order follows UUID order;
     fixed before the first run).
   - Direct routing: a unit routed to a bus reaches the master only through the bus (bus volume −6 dB moves it by
     −6 dB).
5. **Signal flow — source.** `routing = Pre`: the return ignores the source's fader (source at −12 dB, return at
   0 dB) and its pan; mute on the source with a Pre send leaves the return audible, with a Post send silences it
   (`audio_unit/routing.rs:401-402`: Post taps `strip()`, Pre `pre_strip()`; the "PRE-fader" header of
   `aux_send.rs` is stale). Send pan follows the balance law. Schema default reads Post.
6. **Buses — manual.**
   - Two units into one bus: the bus output equals the sum of each unit through the bus alone (each addend floored,
     tolerance as in family 4).
   - Effects on the bus process the sum: judged EQUAL to one unit carrying the pre-summed signal through the same
     device and settings (a non-linear device, e.g. a Waveshaper, at a setting where processing the sum differs
     clearly from summing processed parts); the "differs from the sum of separately processed outputs" comparison is
     its positive control.
   - "A group bus is a channel like any other … its own effects, volume, pan, mute, solo, sends and output"
     (group-bus.md §4): bus volume −6 dB; bus mute silences its members; bus pan +1 leaves its members right-only; a
     send FROM a bus reaches its FX bus (tap at the bus's strip, `audio_unit/mod.rs:233-247`).
   - Nested groups: a unit in an inner bus inside an outer bus, inner −6 dB and outer −6 dB, reads −12 dB.
7. **Solo — manual.** "Solos this channel, muting all non-soloed channels": two units straight to the master, A
   soloed — B silent, A unchanged.
8. **Solo — source** (`audio_unit/mod.rs` `update_solo`).
   - Soloed member of a bus: its bus stays audible, the bus's other members silent.
   - Soloed bus: its routed members and its aux senders stay audible; unrelated units silent.
   - Soloed sender of an FX bus: the FX return is silent (expected `as-source`; whether it is meant is a question for
     the note).
   - A Pre send from a unit silenced by solo still feeds its target: A soloed and routed to bus G, B not soloed with a
     Pre send into G; G is kept by A's output walk, and B's Pre tap is before the strip's solo silencing, so B is
     heard through G. Predicted from source; a likely candidate for "is this meant".
   - Solo on the output unit itself: it counts toward `has_solo`, and every unit routed to the master is kept by the
     input walk, so nothing is silenced (predicted from the code at `mod.rs:929-938`; the comment at `mod.rs:897`,
     "never joins audio_units", disagrees — the row settles it).
   - Nested: a member soloed two buses deep keeps both buses audible.
   - The master is never silenced: with the master strip at −6 dB (non-default, so the row can fail), a solo on any
     unit leaves the master's −6 dB applied.
9. **Delay compensation — manual** (delay-compensation.md).
   - **One render, never across renders.** The offline worker drops the settled compensation latency, the REPORTED
     latency, from the start of every render (`core-wasm/src/offline-worker.ts` `latencyToTrim`). So a cross-render
     row checks that a device's reported latency equals its real delay (what the plug-in delay compensation page and
     the effect semantics audit's `compressor-lookahead-lag` row guard), never junction alignment. These rows read
     alignment inside one render.
   - **The latency device really delays.** A Werkstatt script holding a ring delay of exactly
     `round(ms × rate / 1000)` frames and declaring `// @latency <ms>` (the SDK converts with the same rounding,
     `core-wasm/src/script-bridge.ts:343`). Not the repo's pass-through script (`exportRegressionProject.ts:42-52`),
     which declares without delaying: on an audible path it lands EARLY by the declared amount.
   - **Reading.** Impulse positions read directly (onset of each impulse), or `bestLag` only with impulse spacing
     above twice its window and the window above 2400 frames (a periodic train ties at every period multiple,
     `lagEstimate.ts:22-23`). The timeline-position read gets its own no-latency baseline row.
   - **Splitting paths in one render.** Unit paths: dry hard left, latent hard right (strip pan ∓1). FX-bus return
     paths: a Pre send for the split row (the tap is before pan), and for the default Post send both paths at centre
     with the return at a known gain g, judged as one peak of 1 + g at one frame (a second peak is misalignment;
     upstream's own test reads it this way, `core-wasm/test/delay-compensation.test.ts:49-64`).
   - Rows: latent device on a unit routed to a bus vs a dry unit to the master (aligned); latent device on a bus
     (aligned); latent device on an FX bus, return vs dry (aligned); nested bus (aligned); under the cap (80 ms,
     aligned); exactly at the cap (100 ms, aligned: `exceeded` is `delay > max_frames`); past the cap (150 ms: the
     latent path lands 50 ms after the dry path, the dry path at its timeline position); chained devices ("their
     delays add up", §How to stay below: 40 + 40 ms aligned, 60 + 60 ms landing 20 ms late).
   - "Mixdowns and stems start in time": a stem row (`renderOfflineSlice` `allChannels` + `exportConfig`), dry stem
     and latent stem aligned (stems have their own delay stage, `crates/engine/src/lib.rs:2143-2155`).
   - "The metronome clicks in time with the delayed mix": the metronome in the mixdown, a click against a dry impulse
     on the beat, under and past the cap (`metronome_delay`, `lib.rs:2139-2142`).
   - The other half of the cap claim ("the other paths are delayed by the full 100 ms and no more") is the trimmed
     latency itself, invisible in an offline render's audio: left to the deferred live arm. "Automation on devices
     after a delaying device follows its delayed audio" is deferred with automation (non-goals). The note names both
     as deferred, not missed.
   - Frames from the manual's milliseconds: `round(ms × rate / 1000)`, tolerance one frame either way (80, 100 and
     150 ms are whole frames at both page rates).
10. **Positive controls** (expected `differs`): a pan +1 row judged against the centre prediction; a −12 dB send judged
    against 0 dB; a solo row judged as if solo did nothing; the bus-effect sum control (family 6); and a real
    uncompensated delay: a script that delays N frames and declares nothing, read at lag N against a judge expecting
    alignment. At least one control per reader (level ratio, silence, lag, sum).

## Readers and judges

Reuse the effect semantics audit's readers and judges where they fit (`audioEffectSemanticsReaders.ts`,
`audioEffectSemanticsJudges.ts`, `lagEstimate.ts` `bestLag`, `clickHead.ts`): level ratio in dB over a settled window
(whole cycles at both rates), silence (peak below a floor with the other side floored at −60 dBFS or more), lag in
frames, sample-wise sum comparison (largest |Δ| and first differing frame). Shared code is extracted rather than
copied (repo rule: extract shared utilities).

## Page

`mixer-routing-audit-debug-demo.html` (unlisted: `noindex`, not in `src/index.tsx` or the sitemap), source
`src/demos/playback/mixer-routing-audit-debug-demo.tsx`, the effect semantics page's structure: `?rate=`, `?row=`,
`?family=`; "Ready" then a real click on Run audit; a table of rows with claim, authority, figure, prediction, status;
`#audit-state[data-audit-state]` ending `done` with `data-counts="ok,notOk,errored"`; a summary envelope to
`.verify-output/mixer-routing-summary-<token>.json` through the dev server's `/__verify` sink (and "no sink" handled
on the public host).

## Deliverables

- `src/lib/audit/mixerRouting*.ts` (rows, rig, readers or re-exports, judges) with Node tests.
- The page and its HTML entry plus the `vite.config.ts` input.
- `debug/2026-12-16-mixer-routing/note.md`: question, method, rows, runs at both rates, findings, register.
- Root `CLAUDE.md` standing-sweep entry (expected counts after the first read), the sdk-upgrade skill's sweep table,
  and a line in `src/demos/playback/CLAUDE.md`.
- What the standing plug-in delay compensation page (`plugin-delay-compensation-debug-demo.html`) can still catch,
  given the offline trim: it compares separate renders, so it guards that a device's reported latency equals its
  real delay (the trim is the reported latency), not junction alignment. Its CLAUDE.md entry is rewritten in those
  terms, and the new single-render rows are named as the alignment guard.
- Findings drafted through `/sdk-issue` for the user's read; nothing posted unasked.

## Left to the builder

- The exact signals per row (sine frequency, impulse spacing, render length), within the effect semantics audit's
  rules (whole cycles, transients past start-up).
- How to declare a latency of 80 / 150 ms (a Werkstatt script with `// @latency`, compiled through the repo's
  ScriptCompiler path; see `src/demos/effects/CLAUDE.md`), and which stock latent device for the small-latency rows
  (Compressor or Maximizer look-ahead, as the PDC page does).
- Module split and file names; whether rows share one bare reference per signal.
- Tolerance for sample-wise sum rows, fixed before the first run and written in the note.
