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
  groups demo's way), sends as `AuxSendBox.create` (the only way the SDK itself creates one; no `project.api` call
  exists — confirm in the installed `.d.ts`).
- `npm run typecheck` clean; logic in `src/lib/audit/`, Node tests beside each file.

## Approaches

- **A. Offline audit page, the effect semantics pattern — chosen.** Deterministic, both rates, fits the standing
  sweep beside the other offline audits; the offline worker runs the same engine (strip, sends, solo resolution and
  compensation are engine-side, `crates/engine/src/audio_unit/` and `crates/engine-env/`).
- B. Live page tapping the output: only adds real-time behaviour (de-clicks, toggles during play), needs a real click,
  an uncovered window and tolerances. Deferred.
- C. Node tests against `engine.wasm`: CI-able, but rendering audio in Node is undocumented; a research project.
  Ruled out.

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
   against the schema's −96..+6 (a range row, no render, read through `SchemaParameters.describe` or the run-time schema; expected `as-claimed`, so
   it reads not OK: the finding to report. The studio's own fader marks run to −96; −54 is only its peak meter's
   scale). Pan centre
   outputs equally to left and right. Mute silences the channel (output below −120 dBFS with the input floored).
3. **Strip — source.** Pan law: +1 silences the left and leaves the right at unity; −0.5 halves the right (−6.02 dB)
   and leaves the left at unity; +0.5 mirror.
4. **Signal flow — manual.** "Sends tap signal to buses (post-fader)": a default send (no `routing` written) from a
   unit at −12 dB into an FX bus whose output is rendered alone reads −12 dB. "Alone": the source's own output is
   routed to a second, muted bus (the "dry bus"), so the dry path leaves the master without touching the source's
   strip, which the send taps. This dry-bus rig serves every row that reads a return by itself.
   A send's level control: send gain −6 dB reads −6 dB on the return. Send keeps the original: dry + send both reach
   the master, and the master equals the sum of the two paths rendered separately (within 0.1 dB or a sample-level
   tolerance the builder fixes before the first run). Direct routing: a unit routed to a bus reaches the master only
   through the bus (bus volume −6 dB moves it by −6 dB).
5. **Signal flow — source.** `routing = Pre`: the return ignores the source's fader (source at −12 dB, return at
   0 dB) and its pan; mute on the source with a Pre send leaves the return audible, with a Post send silences it.
   Send pan follows the balance law. Schema default reads Post.
6. **Buses — manual.** Two units into one bus: the bus output equals the sum of each unit through the bus alone.
   Effects on the bus process the sum (a bus insert applied once to the summed signal: e.g. a Waveshaper or another
   non-linear device whose output on the sum differs from the sum of its outputs — the builder picks a device and a
   setting where that difference is large). Nested groups: a unit in an inner bus inside an outer bus, inner −6 dB and
   outer −6 dB, reads −12 dB.
7. **Solo — manual.** "Solos this channel, muting all non-soloed channels": two units straight to the master, A
   soloed — B silent, A unchanged.
8. **Solo — source.** Soloed member of a bus: its bus stays audible, the bus's other members silent. Soloed bus: its
   routed members and its aux senders stay audible; unrelated units silent. Soloed sender of an FX bus: the FX
   return is silent (expected `as-source`: the source says so; whether it is meant is a question for the note).
   Nested: a member soloed two buses deep keeps both buses audible. The master is never silenced (a solo on any unit
   leaves the master strip's settings applied).
9. **Delay compensation — manual.** Alignment is read WITHIN ONE RENDER, never across renders. The offline worker
   drops the settled compensation latency from the start of every render (`core-wasm/src/offline-worker.ts`,
   `latencyToTrim`), so a latent unit rendered alone always lines up with a separate dry render, and a cross-render
   row could not fail (the plug-in delay compensation page compares separate renders; the note should say what that
   means for it). Each row puts the dry path hard left and the latent path hard right (strip pan ∓1, the balance law
   family 3 checks first), one impulse train feeding both, and reads the lag between the channels with `bestLag`.
   The dry channel's impulses are also read against their timeline position ("Mixdowns and stems start in time").
   Rows: a latent device on a unit routed to a bus aligns with a dry unit straight to the master (lag 0 within a
   frame). A latent device on a bus aligns. A latent device on an FX bus aligns its return with the dry path. Under the
   cap (e.g. 80 ms declared) aligned. Past the cap (150 ms declared): the latent path lands 50 ms after the dry path in
   the same render ("plays later than the rest of the mix by whatever exceeds the limit"), the dry path at its
   timeline position. The other half ("the other paths are delayed by the full 100 ms and no more") is the trimmed
   latency itself, invisible in an offline render's audio: left to the deferred live arm, and the note says so.
   Frames from the manual's milliseconds: `round(ms × rate / 1000)`, tolerance one frame either way (not the crate's
   `ceil`; identical at both page rates).
10. **Positive controls** (expected `differs`): a pan +1 row judged against the centre prediction; a −12 dB send judged
    against 0 dB; a solo row judged as if solo did nothing; a latent path judged at lag 0 with compensation defeated
    (the 150 ms path judged against full alignment, its 50 ms excess making it fail). At least one control per reader (level ratio, silence,
    lag, sum).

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
- Findings drafted through `/sdk-issue` for the user's read; nothing posted unasked.

## Left to the builder

- The exact signals per row (sine frequency, impulse spacing, render length), within the effect semantics audit's
  rules (whole cycles, transients past start-up).
- How to declare a latency of 80 / 150 ms (a Werkstatt script with `// @latency`, compiled through the repo's
  ScriptCompiler path; see `src/demos/effects/CLAUDE.md`), and which stock latent device for the small-latency rows
  (Compressor or Maximizer look-ahead, as the PDC page does).
- Module split and file names; whether rows share one bare reference per signal.
- Tolerance for sample-wise sum rows, fixed before the first run and written in the note.
