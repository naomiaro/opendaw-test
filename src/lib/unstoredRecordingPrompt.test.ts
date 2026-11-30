// @vitest-environment jsdom
/**
 * A recording the SDK cannot store is offered as a WAV download (`UnstoredRecording.offerDownload`). The offer asks
 * through `RuntimeNotifier.approve`; with no notifier installed `approve` resolves `true`, so nobody is asked and the
 * save picker is requested at once. After a refused save the offer checks `RuntimeNotifier.installed`: without a
 * notifier it logs the refusal with `console.warn` and resolves `false` (one attempt); with one it asks again. These
 * tests run the SDK module with nothing installed (the demos install a notifier in `initializeOpenDAW`; this file never
 * calls it), and the last describe installs one as the control.
 *
 * History: on 0.0.189 the offer asked again after every refused save with no way out (openDAW#574, measured: every
 * one of 50 refusals answered by another picker, `debug/2026-11-23-unstored-recording-download-loop/note.md`). These
 * tests were "flips when fixed"; 0.0.192 (`8a6c874d3`) fixed it and they are inverted to pin the fix. Against the
 * 0.0.189 module they fail: the offer is still pending after the wait, with 51 picker calls (the stub parks the 51st).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { RuntimeNotifier, type RuntimeNotification } from "@opendaw/lib-std";
import { AudioData } from "@opendaw/lib-dsp";
// by relative path, as `midiEffectChain.test.ts` does: the one module, without loading the whole package index
import { UnstoredRecording } from "../../node_modules/@opendaw/studio-core/dist/UnstoredRecording.js";

type Picker = (options?: unknown) => Promise<unknown>;
const globals = globalThis as unknown as { showSaveFilePicker?: Picker };

const take = (): AudioData => AudioData.create(48000, 480, 2);

/** The offer's outcome, or "pending" when it has not settled within `ms` (a loop parked by the stub). */
const within = <T>(promise: Promise<T>, ms: number): Promise<T | "pending"> =>
  Promise.race([promise, new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), ms))]);

/** A picker that answers the first `limit` calls as `refuse` says and then never answers, which parks a loop. */
function pickerRefusing(refuse: () => Error, limit: number): { calls: () => number } {
  let calls = 0;
  globals.showSaveFilePicker = () => {
    calls++;
    return calls > limit ? new Promise(() => {}) : Promise.reject(refuse());
  };
  return { calls: () => calls };
}

const offer = () => within(UnstoredRecording.offerDownload(take(), "Recording", new Error("storage full")), 500);

describe("the download offer for a recording that could not be stored, with no notifier installed", () => {
  afterEach(() => {
    delete globals.showSaveFilePicker;
    vi.restoreAllMocks();
  });

  it("opens the save picker without asking anyone, once, and gives up after a cancel", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const picker = pickerRefusing(() => new DOMException("The user aborted a request.", "AbortError"), 50);
    expect(await offer()).toBe(false);
    expect(picker.calls()).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ name: "AbortError" }));
  });

  it("gives up after a refusal that is neither a cancel nor NotAllowedError", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const picker = pickerRefusing(() => new DOMException("Must be handling a user gesture to show a file picker.", "SecurityError"), 50);
    expect(await offer()).toBe(false);
    expect(picker.calls()).toBe(1);
    // the SecurityError takes `Files.save`'s "other error" path: `RuntimeNotifier.info` (a no-op here), then a
    // rejection with the picker's own error, which the offer warns with
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ name: "SecurityError" }));
  });
});

// LAST in the file: a notifier can be installed once per module instance and cannot be removed.
describe("the same offer with a notifier installed (the control)", () => {
  afterEach(() => { delete globals.showSaveFilePicker; });

  it("ends when the answer after a cancelled picker is no", async () => {
    const answers = [true, false];
    let asked = 0;
    RuntimeNotifier.install({
      info: async () => {},
      approve: async () => { asked++; return answers.shift() ?? false; },
      progress: () => ({ terminate: () => {} }),
      notify: () => {},
    } as unknown as RuntimeNotification.Notifier);
    const picker = pickerRefusing(() => new DOMException("The user aborted a request.", "AbortError"), 50);
    const outcome = await UnstoredRecording.offerDownload(take(), "Recording", new Error("storage full"));
    expect(outcome).toBe(false);
    expect(asked).toBe(2);
    expect(picker.calls()).toBe(1);
  });
});
