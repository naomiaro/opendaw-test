// SDK-free, silent, no microphone: a MediaStreamAudioSourceNode drops a block of its input when its buffer is full and
// inserts a block of zeros when it is empty (Chromium 40103985). Each shifts what follows by one block.
// Note: debug/2026-12-22-mic-path-step/note.md.
//
// One AudioContext plays a ramp whose sample value says its own position into a MediaStreamAudioDestinationNode. Another
// reads that stream through two MediaStreamAudioSourceNodes and logs every frame at which "position minus frame" changes,
// while its render thread is blocked for stallMs every 1.5 s. Neither context makes a sound.
//
// ?stallMs=<ms> (default 80; 0 for the control)  ?seconds=<10-300> (default 20)  ?rate=<hz> (default 48000)
// The verdict covers the time from the first stall (3 s) on; what happens before it is listed apart.
const params = new URLSearchParams(location.search);
const number = (key: string, fallback: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, Number(params.get(key) ?? fallback) || 0));
const STALL_MS = number("stallMs", 80, 0, 200);
const SECONDS = number("seconds", 20, 10, 300);
const RATE = number("rate", 48_000, 8000, 96_000);

const FIRST_STALL_SEC = 3;

const PROCESSOR = `registerProcessor("read-ramp", class extends AudioWorkletProcessor {
  constructor({ processorOptions: o }) {
    super(); Object.assign(this, o); this.frame = 0; this.next = this.first;
    this.nodes = [0, 1].map(() => ({ shift: null, zeros: 0, events: [] }));
  }
  process(inputs) {
    if (this.frame >= this.total) { this.port.postMessage(this.nodes.map((n) => n.events)); return false; }
    if (this.stallMs > 0 && this.frame >= this.next) {
      this.next += this.every;
      for (const start = Date.now(); Date.now() - start < this.stallMs;);
    }
    inputs.forEach(([channel], index) => {
      if (channel === undefined) return;
      const node = this.nodes[index];
      for (let i = 0; i < channel.length; i++) {
        if (channel[i] === 0) { node.zeros++; continue; }
        const at = this.frame + i;
        // where in the ramp this sample was, against the frame it arrives at: constant while nothing is lost or added
        const shift = (((at - Math.round(channel[i] * (this.period + 1)) + 1) % this.period) + this.period) % this.period;
        if (shift !== node.shift || node.zeros > 0) {
          let moved = node.shift === null ? null : shift - node.shift;
          if (moved > this.period / 2) moved -= this.period;
          if (moved < -this.period / 2) moved += this.period;
          node.events.push({ frame: at, zeros: node.zeros, moved });
        }
        node.shift = shift; node.zeros = 0;
      }
    });
    this.frame += 128;
    return true;
  }
});`;

interface Event { frame: number; zeros: number; moved: number | null }

const root = document.getElementById("root")!;
root.innerHTML = `<h1>MediaStreamAudioSourceNode buffer</h1>
<p>Two source nodes read one generated stream for ${SECONDS} s at ${RATE} Hz while the audio thread is blocked for ${STALL_MS} ms every 1.5 s. Silent, no microphone.</p>
<p><button id="run">Run</button> <b id="audit-state" data-audit-state="idle">idle</b> <span id="verdict"></span></p><pre id="log"></pre>`;
const state = (value: string): void => {
  const el = document.getElementById("audit-state")!;
  el.dataset.auditState = value;
  el.textContent = value;
};

async function run(): Promise<void> {
  state("running");
  const [writer, reader] = [new AudioContext({ sampleRate: RATE }), new AudioContext({ sampleRate: RATE })];
  try {
    await Promise.all([writer.resume(), reader.resume()]);
    const ramp = new AudioBuffer({ length: RATE, sampleRate: RATE });
    ramp.getChannelData(0).forEach((_, i, data) => { data[i] = (i + 1) / (RATE + 1); });
    const player = new AudioBufferSourceNode(writer, { buffer: ramp, loop: true });
    const { stream } = player.connect(new MediaStreamAudioDestinationNode(writer, { channelCount: 1 })) as MediaStreamAudioDestinationNode;
    player.start();
    await reader.audioWorklet.addModule(URL.createObjectURL(new Blob([PROCESSOR], { type: "text/javascript" })));
    const node = new AudioWorkletNode(reader, "read-ramp", {
      numberOfInputs: 2,
      processorOptions: { total: SECONDS * RATE, period: RATE, stallMs: STALL_MS, first: FIRST_STALL_SEC * RATE, every: 1.5 * RATE },
    });
    const read = new Promise<Event[][]>((resolve, reject) => {
      node.port.onmessage = ({ data }) => resolve(data);
      node.onprocessorerror = () => reject(new Error("the worklet threw"));
      setTimeout(() => reject(new Error("no answer from the worklet")), (SECONDS + 20) * 1000);
    });
    node.connect(reader.destination);
    // the second a second later: a change that follows a node's own start is the node's, not the stream's
    [0, 1].forEach((input) => setTimeout(() =>
      new MediaStreamAudioSourceNode(reader, { mediaStream: stream }).connect(node, 0, input), input * 1000));
    const nodes = await read;
    const changes = nodes.map((events) => events.filter(({ moved }) => moved !== null));
    const early = changes.map((events) => events.filter(({ frame }) => frame < FIRST_STALL_SEC * RATE));
    const late = changes.map((events) => events.filter(({ frame }) => frame >= FIRST_STALL_SEC * RATE));
    const net = (events: Event[]): number => events.reduce((sum, { moved }) => sum + (moved ?? 0), 0);
    const dropped = late.flat().some(({ moved }) => (moved ?? 0) < 0);
    const inserted = late.flat().some(({ zeros }) => zeros > 0);
    document.getElementById("verdict")!.textContent =
      dropped && inserted ? "DROPS AND ZEROS" : dropped ? "DROPS" : inserted ? "ZEROS" : "CLEAN";
    document.getElementById("log")!.textContent = nodes.map((events, index) => [
      `node ${index + 1}: before the first stall ${early[index].length} change(s), net ${net(early[index])} frames; after it ${late[index].length}, net ${net(late[index])} frames`,
      ...events.map(({ frame, zeros, moved }) => `  ${(frame / RATE).toFixed(4)} s  ${zeros} zeros  ${moved === null ? "first sample" : `delay ${moved > 0 ? "+" : ""}${moved} frames`}`),
    ].join("\n")).join("\n");
    const token = String(Date.now());
    const body = JSON.stringify({ token, rate: RATE, seconds: SECONDS, stallMs: STALL_MS, userAgent: navigator.userAgent, visibility: document.visibilityState, nodes });
    await fetch(`/__verify/stream-source-fifo-${token}.json`, { method: "PUT", body }).catch(() => null);
    state("done");
  } finally {
    await Promise.all([writer.close(), reader.close()]);
  }
}

document.getElementById("run")!.addEventListener("click", (event) => {
  (event.target as HTMLButtonElement).disabled = true;
  run().catch((error) => {
    document.getElementById("verdict")!.textContent = String(error);
    state("error");
  });
});

export {};
