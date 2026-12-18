# OpenDAW SDK Changelog: 0.1.8 → 0.1.9

One release: 0.1.9 (2026-12-18 05:50 UTC), a day after 0.1.8. 23 commits tag-to-tag (2 merges; 13 touch `packages/app`,
the manuals included), 52 files under `packages/lib`, the studio sub-packages and `crates` (+983 / −76 lines, tests and
`package.json` / `CHANGELOG` files included). No breaking change: `npm run typecheck` and the full test suite pass on the
bump with no edit to the repo's code. **The engine wasm changed.** The release answers every issue this repo's four
offline audits filed (openDAW#622–#625, #630–#639, all closed). What matters for this repo:

1. **Solo follows the sends (`3504b8f39`, openDAW#625).** A soloed unit keeps the buses it sends to audible, so it keeps
   its FX returns. A unit silenced by solo is silent in full: its Pre and Post sends and its Sinks feed nothing, faded
   like the strip. The master's own solo does not count. Before, a soloed sender lost its return, and a Pre send from a
   silenced unit was heard through a bus the solo kept open. `Engine::update_solo` and the main-thread `Mixer` follow the
   same rules. **Measured:** the mixer audit's untouched rows turned not OK exactly there, and the rewritten rows hold at
   both page rates (`debug/2026-12-16-mixer-routing/note.md`, "SDK 0.1.9"). The Sink half is read from the code
   (`crates/engine-env/src/audio_sink.rs`), not rendered. No demo solos a unit that has a send, so no demo sounds different
   (the Mixer Groups demo solos tracks and buses without sends; read from its code).
2. **Modulators keep their phase on Play and under tempo automation (`f4e353e3d`, openDAW#630, #632).** A Free modulator
   starts on the song position from the first quantum after Play; before, one quantum carried the phase of the time spent
   stopped. A Sync modulator advances by the distance the song position moved; before, it advanced at the stored bpm and
   drifted off the beat. **Measured:** `realign-on-stop-play` (worst 5.5e-8) and `sync-under-tempo-automation` (worst
   5.9e-8) turned OK with the rows untouched.
3. **Cubed, Surgeon and scripts follow the project tuning (`5d0766fda`, openDAW#637).** Cubed and Surgeon read A4 at
   note-on where they had a fixed 440 Hz. Apparat and Werkstatt scripts get a `baseFrequency` global beside
   `sampleRate`. **Measured,** A4 440 → 466.16 Hz (0.9999 semitones): Cubed 1.0000, Surgeon 0.9995 / 0.9993 (48 / 44.1
   kHz), an Apparat script computing against `baseFrequency` 0.9999; a script with a literal 440 reads 0. That the two
   devices are bit-identical at 440 is the commit's claim. The Werkstatt global was not provoked.
4. **The openDrum Clap's room follows the key (`ffe5e4468`, openDAW#639).** The room's high-pass moves with the key as
   its low-pass did. **Measured:** the `clap-room` row reads FIXED at both page rates (0.00 semitones apart, where it was
   +7.57 / −7.87).
5. **`RegionEditing.changeSpeed(region, factor)` and `canChangeSpeed(region)` (`201e21d4d`, PR #629 by an5rag).** New in
   `studio-adapters`: factor 2 plays a region twice as fast in half the length. Note regions (consolidated first) and
   audio regions with warp markers; any other region returns `false` and is untouched. No demo uses it.
   **Measured, Node:** the eight tests that ship in the tarball (`studio-core/dist/project/RegionChangeSpeed.test.js`) pass
   here. How a re-timed region sounds was not provoked.
6. **Texts corrected to match the devices.** Manuals: Gate Threshold −80..0 dB and Attack 0..1000 ms, Crusher level
   counts 3 / 31 / 511 / 131,071, the Delay's 0.96 on every echo (about 0.35 dB under Wet), the fader −96..+6 dB
   (`8984bf5ad`, openDAW#622–#624); a loop jump re-aligns Sync and Free (#631); Random's Levels 0 and 1 continuous (#633)
   and its Phase a share of one step (#634); Steps' Random Mode picks per position (#635); Surgeon plays its track's notes
   with the patterns Off (#636); Cubed keeps a small sweep at Env Mod 0, as the original unit does (#638). Schema: Fold's
   oversampling reads "0 = 2x, 1 = 4x, 2 = 8x" (`e43e99ba0`, #623).

## Sub-package versions

| package | 0.1.8 | 0.1.9 | dist |
|---|---|---|---|
| `stock-plugins` | 0.0.7 | 0.0.8 | 29 files differ (the Cubed, Surgeon, Clap and Bell device wasm, the shared `opendrum_wasm.wasm` in every drum's folder, their `.odplug` bundles, the catalogue, Fold's `types.d.ts`) |
| `studio-adapters` | 0.7.4 | 0.7.5 | 3 files differ (`RegionEditing`) |
| `studio-core` | 0.5.9 | 0.5.10 | 10 files differ (`Mixer`, the bundled `processors.js`, new tests) |
| `studio-core-wasm` | 0.3.9 | 0.3.10 | 8 files differ (`script-bridge`, both worklet bundles, `engine.wasm`) |
| `studio-sdk` | 0.1.8 | 0.1.9 | 2 files differ (`OPENDAW_SDK_VERSION`) |
| every other `@opendaw` package | | | unchanged (same version, dist byte-identical) |

No new runtime dependency. **WASM:** `engine.wasm` 1 042 068 → 1 043 311 bytes; `stretch_wasm.wasm` is byte-identical.

## Studio-app only

Community plugins, presets, templates, scripts and samples listed without a connection; the script editors' typings,
default Apparat script and starter prompt on `baseFrequency`; Changelog 1.2 entries; triage notes.

## opendaw-headless follow-ups shipped with this upgrade

- **Audit rows follow the answers.** Mixer 61 → 62 rows (the sender, Pre-send and master solo rows rewritten, one added),
  modulation 84 → 82 (the two rows that quoted the removed loop sentence are gone, three rewritten), audio effects 197
  (Gate, Fold, Delay and Crusher claims), instrument contract 259 (tuning judged on Cubed, Surgeon and Apparat),
  instrument claims (Cubed's row reads the corrected manual). Of the audits that check the
  manuals' claims, only FX containers still has expected not-OK rows.
- **Sweeps:** the full set, since `engine.wasm` changed. Chrome, the tab visible, **the Mac's output device at 44.1 kHz**; every
  row read against its register:
  - sample-rate **240 of 240**, every family maximum as on 0.1.8 (metronome 0.08, loop-wrap 0.54, seam 0.2,
    region-fencepost 0.03, note-onsets 0.48, automation 0.94, tempo-ramp 2.67, signature 0.07, transport-pos 0.07,
    audio-wrap-click 0.39 / -onsets 0.05 / -dip 0.02 ms; the dip −3.1 dB);
  - recording alignment: 48 kHz and 44.1 kHz **10 of 10** cells `aligned` each, multi-mic both `aligned` at +1.167 ms, three
    graph-churn runs at 0 / 0 quanta, one-quantum events **0 in 76**; one 0.16 ms tail at 44.1 kHz, the intermittent one the
    register carries;
  - both page rates: mixer routing 62 of 62, modulation 82 of 82, audio effects 197 of 197, instrument contract 259 of 259,
    instrument claims FIXED, FX containers 14 of 17 (the three known `empty-frequency-split-*` rows), Freeze vs Bounce 13 of
    13, MIDI effect placement all `as-predicted`, MIDI effect semantics 357 `as-registered` and 23 `no rule`, Nano and stretch
    placement all `as-expected`, render-section no frames lost, export regression **308 of 308** `identical` (251 clean, 57 known);
  - #459 parameter write, monitoring mono return, monitor pan law and capture-armed FIXED; delay compensation lag 0 on every row;
  - MIDI input **36 of 36** `aligned`, loop-wrap ×5 and both effect arms `aligned`; hidden-page `modal` ×3 both takes `intact`;
    loudness **28 of 28** `pass` at both rates, every judged figure as on 0.1.7;
  - MIDI output timing runs A, B and C: every PAGE cell `bus-true`, every engine cell `on-time`; combined MIDI + audio:
    calibrated `together`, default the known shape;
  - skill templates `PASS`, and `?frames=off` `PASS (control: no frame loop, view frozen, audio plays)`;
  - not run: the hidden-page `cover` row (it needs a hand), the 48 kHz device pass, and the vendor rows
    (`chromium-watched-issues-debug-demo.html`, not part of an SDK upgrade).
- **Docs:** chapter 07 (solo), 09 (`changeSpeed`), 11 and 20 (`baseFrequency`), 18 (which instruments follow A4),
  internals 05 (solo resolution). The skill moves to the 0.1.9 stamp (plugin 0.7.0): `core.md` has the solo rules,
  `playback.md` `changeSpeed`, `time-pitch.md` the tuning, `modulation.md` the two fixes. The demo scripts in
  `src/lib/apparatScripts.ts` keep their literal 440: no demo that plays them sets the project tuning.
