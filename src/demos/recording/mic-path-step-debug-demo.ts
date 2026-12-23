// SDK-free probe: does the speaker-to-microphone path change length in the middle of a capture?
// Note: debug/2026-12-22-mic-path-step/note.md.
//
// One worklet emits a 6 kHz click every half second and records TWO MediaStreamAudioSourceNodes on the same
// microphone stream against its own process-call counter (never `currentTime`: Chromium 442866743). The second
// node is made two seconds after the first. A step on one node alone is that node's buffer; a step on both at the
// same click is upstream of the nodes (track, device, or the output side).
//
// ?seconds=<20-600> (default 180)  ?rate=<hz> (default: the device's)  ?jank=1 a 150 ms main-thread block every 10 s
// ?graph=1 a burst of 200 node connections every 10 s, 5 s after each block
// ?stallMs=<ms> (default 0) a busy loop on the AUDIO thread, ?stallEvery=<s> (default 5) apart, the first at 7 s
// Audio-thread gaps over 15 ms between process calls are logged, and the raw audio of both nodes round each step is saved.
// The verdict: STEADY, STEPPED, or INCONCLUSIVE (a click missing in more than 5 % of the slots, or the positive
// control, the first node's own capture with 117 frames cut out, not found).
import { arrivalsOf, shortened, stepsOf, zeroRunsOf, type Arrival } from "@/lib/audit/micPathStep";

const params = new URLSearchParams(location.search);
const SECONDS = Math.min(600, Math.max(20, Number(params.get("seconds") ?? "180") || 180));
const RATE = params.get("rate") === null ? undefined : Number(params.get("rate"));
const JANK = params.get("jank") === "1";
const GRAPH = params.get("graph") === "1";
const STALL_MS = Math.min(200, Math.max(0, Number(params.get("stallMs") ?? "0") || 0));
const STALL_EVERY_SEC = Math.max(1, Number(params.get("stallEvery") ?? "5") || 5);
const MAX_RAW_STEPS = 6;
const HZ = 6000;
const CLICK_SEC = 0.008;
const GAP_SEC = 0.5;
const LEAD_SEC = 4;
const SEARCH_SEC = 0.3;
/** A gap made before the resampler comes out with its edges smeared, so shorter than it went in */
const MIN_ZERO_RUN = 16;
const MIN_STEP_SEC = 0.0005;
const CONTROL_FRAMES = 117;

const PROCESSOR = `registerProcessor("mic-path-step", class extends AudioWorkletProcessor {
  constructor({ processorOptions: o }) {
    super(); Object.assign(this, o); this.frame = 0; this.sent = false;
    this.takes = [new Float32Array(this.total), new Float32Array(this.total)]; this.empty = [0, 0];
    this.last = Date.now(); this.stalls = []; this.nextStall = this.stallMs > 0 ? this.stallFirst : Infinity;
  }
  process(inputs, outputs) {
    if (this.sent) return false;
    const now = Date.now();
    if (now - this.last > 15 && this.frame > 0 && this.stalls.length < 1000) this.stalls.push({ frame: this.frame, ms: now - this.last });
    this.last = now;
    if (this.frame >= this.nextStall) {
      this.nextStall += this.stallEvery;
      while (Date.now() - now < this.stallMs);
    }
    const out = outputs[0][0];
    for (let c = 0; c < 2; c++) {
      const channel = inputs[c][0];
      if (channel === undefined) this.empty[c]++;
      else this.takes[c].set(channel.subarray(0, Math.min(out.length, this.total - this.frame)), this.frame);
    }
    for (let i = 0; i < out.length; i++) {
      const since = this.frame + i - this.lead;
      const k = since < 0 ? -1 : since % this.gap;
      out[i] = k >= 0 && k < this.clickFrames ? this.gain * Math.sin((2 * Math.PI * this.hz * k) / sampleRate) : 0;
    }
    this.frame += out.length;
    if (this.frame < this.total) return true;
    this.sent = true;
    this.port.postMessage({ takes: this.takes, empty: this.empty, stalls: this.stalls }, this.takes.map((t) => t.buffer));
    return false;
  }
});`;

const root = document.getElementById("root")!;
root.innerHTML = `<h1>Microphone path step</h1>
<p>Plays a click every half second for ${SECONDS} s and records it on two source nodes. Keep the room quiet.</p>
<p><button id="run">Run</button> <b id="audit-state" data-audit-state="idle">idle</b> <span id="verdict"></span></p>
<p id="summary-note"></p>
<table border="1" cellpadding="4"><thead><tr><th>node</th><th>status</th><th>steps (frames @ s)</th><th>first / last round trip</th><th>clicks found</th><th>zero runs</th><th>control</th></tr></thead><tbody id="rows"></tbody></table>`;
const state = (value: string): void => {
  const el = document.getElementById("audit-state")!;
  el.dataset.auditState = value;
  el.textContent = value;
};
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const base64Of = (samples: Float32Array): string => {
  const bytes = new Uint8Array(samples.buffer);
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
};

async function run(): Promise<void> {
  const token = String(Date.now());
  state("running:open");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  const context = new AudioContext(RATE === undefined ? {} : { sampleRate: RATE });
  const timers: ReturnType<typeof setInterval>[] = [];
  try {
    await context.resume();
    const url = URL.createObjectURL(new Blob([PROCESSOR], { type: "text/javascript" }));
    await context.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const rate = context.sampleRate;
    const frames = (sec: number): number => Math.round(sec * rate);
    const clickFrames = frames(CLICK_SEC);
    const node = new AudioWorkletNode(context, "mic-path-step", {
      numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1],
      processorOptions: { total: frames(LEAD_SEC + SECONDS + 1), lead: frames(LEAD_SEC), gap: frames(GAP_SEC), clickFrames, hz: HZ, gain: 0.5,
        stallMs: STALL_MS, stallFirst: frames(7.25), stallEvery: frames(STALL_EVERY_SEC) },
    });
    const captured = new Promise<{ takes: Float32Array[]; empty: number[]; stalls: { frame: number; ms: number }[] }>((resolve, reject) => {
      node.port.onmessage = (event) => resolve(event.data);
      node.onprocessorerror = () => reject(new Error("the worklet threw"));
      setTimeout(() => reject(new Error("deadline passed: capture")), (LEAD_SEC + SECONDS + 20) * 1000);
    });
    node.connect(context.destination);
    const sources = [context.createMediaStreamSource(stream)];
    sources[0].connect(node, 0, 0);
    state("running:capture");
    const visibility = [{ atMs: 0, state: document.visibilityState }];
    const startedMs = performance.now();
    const onVisibility = (): void => { visibility.push({ atMs: Math.round(performance.now() - startedMs), state: document.visibilityState }); };
    document.addEventListener("visibilitychange", onVisibility);
    const latency: { sec: number; outputMs: number }[] = [];
    timers.push(setInterval(() => latency.push({ sec: Math.round((performance.now() - startedMs) / 1000), outputMs: context.outputLatency * 1000 }), 1000));
    if (JANK) timers.push(setInterval(() => { const until = performance.now() + 150; while (performance.now() < until); }, 10_000));
    if (GRAPH) setTimeout(() => timers.push(setInterval(() => {
      const mute = new GainNode(context, { gain: 0 });
      mute.connect(context.destination);
      for (let i = 0; i < 200; i++) new GainNode(context).connect(mute);
      setTimeout(() => mute.disconnect(), 1000);
    }, 10_000)), 5000);
    await sleep(2000);
    sources.push(context.createMediaStreamSource(stream));
    sources[1].connect(node, 0, 1);
    const { takes, empty, stalls } = await captured;
    document.removeEventListener("visibilitychange", onVisibility);
    state("running:judge");
    await sleep(50);
    const emits = Array.from({ length: Math.floor(SECONDS / GAP_SEC) }, (_, i) => frames(LEAD_SEC) + i * frames(GAP_SEC));
    const read = (take: Float32Array): Arrival[] => arrivalsOf(take, rate, emits, HZ, clickFrames, frames(SEARCH_SEC));
    const minStep = frames(MIN_STEP_SEC);
    const nodes = takes.map((take, index) => {
      const arrivals = read(take);
      const found = arrivals.filter((a) => a.roundTrip !== null);
      return { index, arrivals, found: found.length, steps: stepsOf(arrivals, minStep), empty: empty[index],
        zeroRuns: zeroRunsOf(take, MIN_ZERO_RUN).map((z) => ({ sec: z.at / rate, frames: z.frames })) };
    });
    // The control is cut half a gap before a click in the middle third with no step of its own near it.
    const own = nodes[0].steps.map((s) => s.click);
    let at = Math.floor(emits.length / 2);
    while (own.some((click) => Math.abs(click - at) < 8)) at += 8;
    const control = stepsOf(read(shortened(takes[0], emits[at] - frames(0.1), CONTROL_FRAMES)), minStep)
      .some((s) => Math.abs(s.click - at) <= 1 && Math.abs(s.frames + CONTROL_FRAMES) <= 8);
    const heard = nodes.every((n) => n.found >= 0.95 * emits.length);
    const stepped = nodes.some((n) => n.steps.length > 0);
    const verdict = !control || !heard ? "INCONCLUSIVE" : stepped ? "STEPPED" : "STEADY";
    // from the last click in the old place to the first in the new one, both nodes: what was put in or left out
    const raw = nodes.flatMap((n) => n.steps.map((step) => ({ node: n.index, ...step }))).slice(0, MAX_RAW_STEPS).map((step) => {
      const from = step.emitFrame - frames(GAP_SEC);
      return { ...step, from, takes: takes.map((take) => base64Of(take.slice(from, step.emitFrame + frames(SEARCH_SEC)))) };
    });
    const ms = (v: number): string => ((v / rate) * 1000).toFixed(2);
    document.getElementById("rows")!.innerHTML = nodes.map((n) => {
      const found = n.arrivals.flatMap((a) => (a.roundTrip === null ? [] : [a.roundTrip]));
      const steps = n.steps.map((s) => `${s.frames} (${ms(s.frames)} ms) @ ${(s.emitFrame / rate).toFixed(1)}`).join("; ") || "none";
      const cells = [`node ${n.index + 1}`, n.steps.length > 0 ? "stepped" : "steady", steps,
        `${ms(found[0] ?? NaN)} / ${ms(found[found.length - 1] ?? NaN)} ms`, `${n.found} of ${emits.length}`,
        `${n.zeroRuns.length} [${n.zeroRuns.slice(0, 6).map((z) => `${z.frames} @ ${z.sec.toFixed(1)}`).join(", ")}]`, control ? "found" : "MISSED"];
      return `<tr data-row-id="node-${n.index + 1}" data-row-status="${cells[1]}">${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
    }).join("");
    const settings = stream.getAudioTracks()[0].getSettings();
    const latencies = [...new Set(latency.map((l) => l.outputMs.toFixed(1)))];
    const label = stream.getAudioTracks()[0].label;
    document.getElementById("verdict")!.textContent = verdict;
    document.getElementById("summary-note")!.textContent = `${verdict} | context ${rate} Hz | mic "${label}" ${settings.sampleRate ?? "?"} Hz | ${SECONDS} s`
      + ` | outputLatency ${latencies.join(", ")} ms | jank ${JANK} graph ${GRAPH} stallMs ${STALL_MS} | audio-thread gaps ${stalls.length} | hidden spells ${visibility.filter((v) => v.state === "hidden").length} | token ${token}`;
    const body = JSON.stringify({ token, verdict, control, heard, rate, seconds: SECONDS, jank: JANK, graph: GRAPH, stallMs: STALL_MS, stallEverySec: STALL_EVERY_SEC, stalls, raw, label, settings, latency, visibility, userAgent: navigator.userAgent, nodes });
    const put = await fetch(`/__verify/mic-path-step-${token}.json`, { method: "PUT", body }).catch(() => null);
    if (put === null || !put.ok) document.getElementById("summary-note")!.textContent += " | envelope NOT saved";
    state("done");
  } finally {
    timers.forEach(clearInterval);
    stream.getTracks().forEach((track) => track.stop());
    await context.close();
  }
}

document.getElementById("run")!.addEventListener("click", (event) => {
  (event.target as HTMLButtonElement).disabled = true;
  run().catch((error) => {
    document.getElementById("summary-note")!.textContent = String(error);
    state("error");
  });
});
