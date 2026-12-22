import { UUID } from "@opendaw/lib-std";
import { AudioBusBox, AudioUnitBox, AuxSendBox } from "@opendaw/studio-boxes";
import type { Project } from "@opendaw/studio-core";
import { find, unitOf } from "./base";
import type { RowPolicy } from "../liveEditParity";
import { exact, single, type BaseRefs, type Build, type ParityRow } from "./types";

const RAMP = "the strip ramps to a new gain within a few quanta (239 frames measured)";

export const setVolume = (db: number): Build => (project, refs) =>
  void project.editing.modify(() => unitOf(project, refs).volume.setValue(db));
const setPan = (panning: number): Build => (project, refs) =>
  void project.editing.modify(() => unitOf(project, refs).panning.setValue(panning));
const setMute = (mute: boolean): Build => (project, refs) =>
  void project.editing.modify(() => unitOf(project, refs).mute.setValue(mute));
const setSolo = (solo: boolean): Build => (project, refs) =>
  void project.editing.modify(() => unitOf(project, refs).solo.setValue(solo));

export const routeToGroup: Build = (project, refs) =>
  void project.editing.modify(() => unitOf(project, refs).output.refer(find(project, refs.group.bus, AudioBusBox).input));
const routeToMaster: Build = (project, refs) =>
  void project.editing.modify(() => unitOf(project, refs).output.refer(project.skeleton.mandatoryBoxes.primaryAudioBusBox.input));
/** So that going through the group is heard */
export const quietGroup: Build = (project, refs) =>
  void project.editing.modify(() => find(project, refs.group.unit, AudioUnitBox).volume.setValue(-9));

export const addSend = (gainDb: number): Build => (project, refs) => void project.editing.modify(() => {
  const unit = unitOf(project, refs);
  AuxSendBox.create(project.boxGraph, UUID.generate(), (box) => {
    box.audioUnit.refer(unit.auxSends);
    box.targetBus.refer(find(project, refs.fx.bus, AudioBusBox).input);
    box.index.setValue(unit.auxSends.pointerHub.incoming().length);
    box.sendGain.setValue(gainDb);
  });
});
const sendOf = (project: Project, refs: BaseRefs): AuxSendBox => {
  const [pointer] = unitOf(project, refs).auxSends.pointerHub.incoming();
  if (pointer === undefined) throw new Error("the edited unit has no send");
  return pointer.box as AuxSendBox;
};
export const deleteSend: Build = (project, refs) => void project.editing.modify(() => sendOf(project, refs).delete());

const both = (...builds: Build[]): Build => (project, refs) => builds.forEach((build) => build(project, refs));
const row = (id: string, label: string, apply: Build, setup?: Build, affected = false): ParityRow =>
  single("mixer", "notes", id, label, apply, exact(RAMP, { bystander: affected ? "affected" : "untouched" }), setup);

const withPolicy = (parity: ParityRow, over: Partial<RowPolicy>): ParityRow => ({ ...parity, policy: { ...parity.policy, ...over } });
export const MIXER_ROWS: readonly ParityRow[] = [
  row("volume", "volume −6 → −18 dB", setVolume(-18)),
  row("pan", "pan hard left → centre", setPan(0), undefined, true),
  withPolicy(row("mute", "mute", setMute(true)), { silences: "the edit mutes the edited track" }),
  row("unmute", "un-mute", setMute(false), setMute(true)),
  row("solo", "solo: the bystander goes silent", setSolo(true), undefined, true),
  row("unsolo", "un-solo: the bystander comes back", setSolo(false), setSolo(true), true),
  row("route-to-group", "output re-routed into the group bus", routeToGroup, quietGroup),
  row("route-to-master", "output re-routed out of the group bus", routeToMaster, both(quietGroup, routeToGroup)),
  row("send-add", "a send added", addSend(0)),
  row("send-gain", "a send's gain changed", (project, refs) => void project.editing.modify(() => sendOf(project, refs).sendGain.setValue(-18)), addSend(0)),
  row("send-delete", "a send deleted", deleteSend, addSend(0)),
];
