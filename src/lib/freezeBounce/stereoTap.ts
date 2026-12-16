import {
  layOutRange, NODE_TAP_PROCESSOR, NODE_TAP_PROCESSOR_SOURCE, spanOf, type LaidOutRecording, type TapChunk,
} from "@/lib/audit/nodeTap";

const CHUNK_QUANTA = 64;

/**
 * A recorder on both channels of the engine's main output: a splitter into two `NODE_TAP_PROCESSOR` recorders (one
 * channel each, stamped with the context's frame counter), kept running through a silent gain so the graph pulls
 * them. Chunks are kept only between `start` and `stop`. Browser only (AudioWorklet); the reading is done by
 * `layOutRange` and `comparePasses`, which are tested in Node.
 */
export class StereoTap {
  readonly input: ChannelSplitterNode;
  readonly #chunks: [TapChunk[], TapChunk[]] = [[], []];
  #recording = false;
  #failure: string | null = null;

  private constructor(context: AudioContext) {
    this.input = context.createChannelSplitter(2);
    const sink = context.createGain();
    sink.gain.value = 0;
    sink.connect(context.destination);
    for (const channel of [0, 1] as const) {
      const recorder = new AudioWorkletNode(context, NODE_TAP_PROCESSOR, {
        numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit",
        processorOptions: { quanta: 0, chunkQuanta: CHUNK_QUANTA },
      });
      recorder.port.onmessage = (event: MessageEvent<TapChunk>) => {
        if (this.#recording) this.#chunks[channel].push(event.data);
      };
      recorder.onprocessorerror = () => { this.#failure = `the channel ${channel} recorder's processor threw`; };
      this.input.connect(recorder, channel, 0);
      recorder.connect(sink);
    }
  }

  static async create(context: AudioContext): Promise<StereoTap> {
    const url = URL.createObjectURL(new Blob([NODE_TAP_PROCESSOR_SOURCE], { type: "application/javascript" }));
    try {
      await context.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    return new StereoTap(context);
  }

  start(): void {
    this.#chunks[0].length = 0;
    this.#chunks[1].length = 0;
    this.#recording = true;
  }

  /** Waits `settleMs` for the last chunks, then lays both channels out over the span they share. */
  async stop(settleMs = 200): Promise<[LaidOutRecording, LaidOutRecording]> {
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    this.#recording = false;
    if (this.#failure !== null) throw new Error(this.#failure);
    const spans = this.#chunks.map((chunks) => spanOf(chunks));
    const [left, right] = spans;
    if (left === null || right === null) throw new Error("the tap recorded nothing (is the page hidden or the context suspended?)");
    const first = Math.max(left.firstFrame, right.firstFrame);
    const end = Math.min(left.endFrame, right.endFrame);
    if (end <= first) throw new Error("the two channels' recordings do not overlap");
    return [
      layOutRange(this.#chunks[0], first, end - first),
      layOutRange(this.#chunks[1], first, end - first),
    ];
  }
}
