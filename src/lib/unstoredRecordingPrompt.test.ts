// @vitest-environment jsdom
/**
 * A recording the SDK cannot store is offered as a WAV download (`UnstoredRecording.offerDownload`). The offer asks
 * through `RuntimeNotifier.approve`, and with no notifier installed `approve` resolves `true`. `offerDownload` loops
 * until a save succeeds or the answer is no, so with no notifier a save that is refused is asked for again at once,
 * with nothing in between and no way out. This repo installs no notifier.
 *
 * Fixed upstream in 0.0.192 (openDAW#574, `8a6c874d3`): without a notifier `offerDownload` makes one attempt, logs the
 * refusal with `console.warn` and resolves `false`. These tests were "flips when fixed" and asserted the loop as
 * measured on 0.0.189 (every one of 50 refusals answered by another picker, `debug/2026-11-23-unstored-recording-download-loop/note.md`);
 * inverted, they pin the fix: one picker, the offer settled, `false`. On 0.0.189 they fail with 51 picker calls.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { RuntimeNotifier, type RuntimeNotification } from "@opendaw/lib-std";
import { AudioData } from "@opendaw/lib-dsp";
// by relative path, as `midiEffectChain.test.ts` does: the one module, without loading the whole package index
import { UnstoredRecording } from "../../node_modules/@opendaw/studio-core/dist/UnstoredRecording.js";

type Picker = (options?: unknown) => Promise<unknown>;
const globals = globalThis as unknown as { showSaveFilePicker?: Picker };

/** Lets the pending promise chains run for a few macrotasks. */
const settle = async (turns: number): Promise<void> => {
  for (let turn = 0; turn < turns; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const take = (): AudioData => AudioData.create(48000, 480, 2);

/** A picker that answers the first `limit` calls as `refuse` says and then never answers, which parks the loop. */
function pickerRefusing(refuse: () => Error, limit: number): { calls: () => number } {
  let calls = 0;
  globals.showSaveFilePicker = () => {
    calls++;
    return calls > limit ? new Promise(() => {}) : Promise.reject(refuse());
  };
  return { calls: () => calls };
}

describe("the download offer for a recording that could not be stored, with no notifier installed", () => {
  afterEach(() => { delete globals.showSaveFilePicker; });

  it("opens the save picker without asking anyone", async () => {
    const picker = pickerRefusing(() => new DOMException("The user aborted a request.", "AbortError"), 1);
    void UnstoredRecording.offerDownload(take(), "Recording", new Error("storage full"));
    await settle(5);
    expect(picker.calls()).toBeGreaterThanOrEqual(1);
  });

  it("gives up after the picker is cancelled: one picker, resolved false", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const picker = pickerRefusing(() => new DOMException("The user aborted a request.", "AbortError"), 50);
    const outcome = await UnstoredRecording.offerDownload(take(), "Recording", new Error("storage full"));
    expect(outcome).toBe(false);
    expect(picker.calls()).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("gives up after a refusal that is neither a cancel nor NotAllowedError", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const picker = pickerRefusing(() => new DOMException("Must be handling a user gesture to show a file picker.", "SecurityError"), 50);
    const outcome = await UnstoredRecording.offerDownload(take(), "Recording", new Error("storage full"));
    expect(outcome).toBe(false);
    expect(picker.calls()).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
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
