// Paste into the console of an https page whose CSP allows blob: modules, after a click on it. Silent, no microphone, 20 s.
// A ramp whose sample value is its own position goes through a MediaStream into a second context.
const STALL_MS = 80; // 0: no stall
const rate = 48000;
const writer = new AudioContext({ sampleRate: rate });
const reader = new AudioContext({ sampleRate: rate });
await Promise.all([writer.resume(), reader.resume()]);
const buffer = new AudioBuffer({ length: rate, sampleRate: rate });
buffer.getChannelData(0).forEach((_, i, data) => { data[i] = (i + 1) / (rate + 1); });
const ramp = new AudioBufferSourceNode(writer, { buffer, loop: true });
const sent = new MediaStreamAudioDestinationNode(writer, { channelCount: 1 });
ramp.connect(sent);
ramp.start();
const code = `registerProcessor("read-ramp", class extends AudioWorkletProcessor {
  n = 0; zeros = 0; last = null;
  process([[x]], _, __) {
    if (this.n > 3 * ${rate} && this.n % (1.6 * ${rate}) === 0)
      for (const t = Date.now(); Date.now() - t < ${STALL_MS};);
    for (let i = 0; x && i < 128; i++) {
      if (x[i] === 0) { this.zeros++; continue; }
      const delay = (this.n + i + 1 - Math.round(x[i] * ${rate + 1}) + ${rate}) % ${rate};
      if (this.last !== null && (delay !== this.last || this.zeros))
        this.port.postMessage([(this.n + i) / ${rate}, this.zeros, delay - this.last]);
      this.last = delay; this.zeros = 0;
    }
    return (this.n += 128) < 20 * ${rate};
  }
});`;
await reader.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
const node = new AudioWorkletNode(reader, "read-ramp");
node.port.onmessage = ({ data: [sec, zeros, moved] }) =>
  console.log(`${sec.toFixed(3)} s: ${zeros} zeros, delay changed by ${moved} frames`);
new MediaStreamAudioSourceNode(reader, { mediaStream: sent.stream }).connect(node).connect(reader.destination);
