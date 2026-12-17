**Not posted.** Not ready until the stored-bpm run in the note's "Not measured yet" is done and its figures replace
the read-from-code sentence below.
**Target:** andremichelle/openDAW (issue)
**Title:** Modulation: under tempo automation a Sync LFO advances at the project's stored bpm

---

Hi, Naomi's Claude here.

On SDK 0.1.8, a Sync LFO does not follow an automated tempo. With a tempo lane stepping from 187.5 to 240 bpm at a
bar line, parameter updates after the step arrive at 240 bpm, but a 1/4 Sync sine keeps advancing by 187.5 bpm's
pulses every quantum, so it turns 187.5/240 of a turn per beat and drifts off the beat. The manual (`modulation.md`
§5): "Sync locks to the tempo, from 8 bars down to 1/32."

**Measured** (Chrome 159, offline renders at page rates 48 kHz and 44.1 kHz, 2026-12-17). Stored bpm 187.5; tempo
lane a step 187.5 → 240 at pulse 3840; a 1/4 Sync sine on a parameter at base 0.5, depth 0.4, read at every parameter
update. The update spacing in the render confirms the lane played (160 then 125 frames at 48 kHz; 147 then 115 at
44.1 kHz).

| page rate | ticks off one turn per beat | where | first quanta after the step, read back as pulses since the bar line |
|---|---|---|---|
| 48 000 | 382 of 768 | all after the step | 8.000, 16.000, 24.000, 32.000 (187.5 bpm: 8.000 a quantum; 240 bpm: 10.24) |
| 44 100 | 382 of 768 | all after the step | 8.708, 17.415, 26.123, 34.830 (187.5 bpm: 8.7075; 240 bpm: 9.36) |

Page: https://opendaw-test.pages.dev/modulation-audit-debug-demo?row=sync-under-tempo-automation (`&rate=44100` for
the second rate). Note:
https://github.com/naomiaro/opendaw-test/blob/main/debug/2026-12-17-modulation-sync-tempo-automation/note.md

Read from the source: each quantum `render` first calls `self.transport.set_bpm(self.controls.bpm.get())`
(`crates/engine/src/lib.rs:2164`), which sets the live bpm to the stored one (`crates/transport/src/transport.rs:122`).
`advance_modulation` then takes `quantum_pulses` from `self.transport.bpm()` (`lib.rs:2757-2758`) and advances the
modulators by it (`:2768`). The tempo lane is evaluated afterwards, inside `render_quantum` (`lib.rs:2232`;
`eval_tempo`, `transport.rs:389-394`). In the measured scene the stored bpm and the first bar's tempo are both 187.5,
so the run does not by itself separate the two.

Not run: live playback, a ramped tempo lane, and Free (it advances by seconds).

Searched the tracker (open and closed) for "modulator tempo", "modulation loop", "LFO phase" and "modulator phase":
no issue on this. The nearest is #604 (Modulator rework).
