/** Rows that must NOT read same: each one breaks the comparison in a known way */
import { AudioUnitBox } from "@opendaw/studio-boxes";
import { find } from "./base";
import { setVolume } from "./mixer";
import { exact, single, type Build, type ParityRow, type Tamper } from "./types";

const POLICY = exact("a gain ramp");
const control = (
  id: string, label: string, tamper: Tamper | null, verdict: "differs" | "error", mention: string, apply: Build = setVolume(-18),
): ParityRow => ({ ...single("control", "notes", id, label, apply, POLICY), control: { tamper, expect: { verdict, mention } } });

export const CONTROL_ROWS: readonly ParityRow[] = [
  control("fresh-without-edit", "the edit left out of the fresh project", "fresh-without-edit", "error", "box graphs"),
  control("copy-without-edit", "the edit undone on the copy", "copy-without-edit", "differs", "live against copy"),
  control("live-late", "the live render one quantum late from the edit on", "live-late", "differs", "live against copy"),
  control("copy-louder", "the copy 0.01 dB louder", "copy-louder", "differs", "live against copy"),
  control("bystander", "an edit on the bystander, called untouched", null, "differs", "bystander changed",
    (project, refs) => void project.editing.modify(() => find(project, refs.bystander, AudioUnitBox).volume.setValue(-18))),
];
