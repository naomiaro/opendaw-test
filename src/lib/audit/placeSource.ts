/**
 * An in-memory signal placed on a render copy's track: one `AudioFileBox` per sample uuid and one region from 0 for
 * the signal's length. Shared by the offline audits (the audio effect semantics page, the mixer routing scene).
 */
import { asInstanceOf, UUID } from "@opendaw/lib-std";
import { PPQN } from "@opendaw/lib-dsp";
import type { BoxGraph } from "@opendaw/lib-box";
import { AudioFileBox, AudioRegionBox, TrackBox, ValueEventCollectionBox, type BoxIO } from "@opendaw/studio-boxes";
import type { Project } from "@opendaw/studio-core";

/** What a placed signal needs: its name (the file and region label) and its length */
export interface PlacedSignal {
  readonly key: string;
  readonly seconds: number;
}

/**
 * One region of `signal` at 0 on `track`, its length in pulses at `bpm`. Call inside a transaction. The file box is
 * created under `sampleUuid` once: a second region of the same sample (another track) reuses it.
 */
export function placeSourceRegion(
  boxGraph: BoxGraph<BoxIO.TypeMap>, track: TrackBox, sampleUuid: UUID.Bytes, signal: PlacedSignal, bpm: number,
): void {
  const duration = Math.round(PPQN.secondsToPulses(signal.seconds, bpm));
  const file = boxGraph.findBox(sampleUuid).match({
    none: () => AudioFileBox.create(boxGraph, sampleUuid, (box) => {
      box.fileName.setValue(signal.key);
      box.endInSeconds.setValue(signal.seconds);
    }),
    some: (box) => asInstanceOf(box, AudioFileBox),
  });
  const events = ValueEventCollectionBox.create(boxGraph, UUID.generate());
  AudioRegionBox.create(boxGraph, UUID.generate(), (box) => {
    box.regions.refer(track.regions);
    box.file.refer(file);
    box.events.refer(events.owners);
    box.position.setValue(0);
    box.duration.setValue(duration);
    box.loopOffset.setValue(0);
    box.loopDuration.setValue(duration);
    box.label.setValue(signal.key);
  });
}

/** The row's tempo, then its signal on the copy's track: one file, one region from 0 for the signal's length */
export function placeSource(copy: Project, trackUuid: UUID.Bytes, sampleUuid: UUID.Bytes, signal: PlacedSignal, bpm: number): void {
  const { boxGraph, editing } = copy;
  editing.modify(() => copy.timelineBox.bpm.setValue(bpm));
  editing.modify(() => {
    const track = asInstanceOf(boxGraph.findBox(trackUuid).unwrap("the Tape's track is not on the copy"), TrackBox);
    placeSourceRegion(boxGraph, track, sampleUuid, signal, bpm);
  });
}
