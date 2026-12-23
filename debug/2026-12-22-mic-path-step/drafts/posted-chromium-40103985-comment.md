# POSTED: comment #57 on Chromium 40103985 (Webaudio inserts zero filled parts into buffers supplied by getUserMedia)

Posted 2026-12-22 by the user from their Chrome: https://issues.chromium.org/issues/40103985#comment57. The issue is open, P3, unassigned. It
asked for an AudioWorklet reproduction (#33), and its last technical comment (#56) names `ProvideInput`; that author's change (6155216) was
abandoned in May 2025. The code block as rendered is identical to [`repro-snippet.js`](../repro-snippet.js). The body below is as posted, but for
line wrapping.

---

A small AudioWorklet reproduction for current Chrome: no microphone, no sound, no graph load. One context plays a ramp whose sample value
is its own position into a `MediaStreamAudioDestinationNode`; a second context reads that stream through a `MediaStreamAudioSourceNode`, so
every inserted and every lost frame can be counted. Paste it into the console of an https page whose CSP allows `blob:` modules, after a click on the page:

```js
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
```

Chrome 159.0.8154.113, macOS 15.6.1, both contexts at 48 kHz, output device at 44.1 kHz:

```
0.505 s: 480 zeros, delay changed by 480 frames
3.285 s: 960 zeros, delay changed by -480 frames
4.885 s: 960 zeros, delay changed by 0 frames
5.005 s: 480 zeros, delay changed by 480 frames
6.485 s: 960 zeros, delay changed by -480 frames
...
```

- **With `STALL_MS = 0` one such first line remains, and only that.** 480 zeros are inserted within the first second (at 0.505 s in most runs, at
  0.155 s in others), and everything after them is 10 ms later
  for the rest of the run. Nothing blocks the audio thread there.
- **Audio is lost as well as zeros inserted.** "960 zeros, delay changed by -480" means 1440 frames of the stream never arrived. This
  fits `OnData()`, which discards the incoming buffer when the FIFO is full, next to `ProvideInput()`, which writes zeros when it is empty (#56).
- **The two do not always happen together, so the delay moves.** Above, the stream is 10 ms early from 3.285 s to 5.005 s, and is put back
  by another 480 zeros long after the stall.
- **It is per node.** With two source nodes on the same stream, the second created one second after the first and no stall, the first had
  the 480 zeros at 0.505 s and the second had none. Under the stalls the two lost different amounts at different times.
- Firefox 159 on the same machine: no zeros and no change, with and without the 80 ms stalls.

The same with a real microphone (built-in, 48 kHz, context at 44.1 kHz): 47 ms stalls moved the round trip of one of two source nodes on one
`getUserMedia` stream by -118 and +118 frames, one 128-frame buffer at 48 kHz, while the other stayed. Two inputs recorded together
can drift apart this way, and nothing in the API says so.

The two-node version as a page: https://opendaw-test.pages.dev/stream-source-fifo-debug-demo (`?stallMs=0` for no stall, `?rate=44100`).
