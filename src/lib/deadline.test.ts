import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DeadlineError, withDeadline } from "./deadline";

describe("withDeadline", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("resolves with the underlying value when it settles before the deadline", async () => {
    const result = withDeadline(Promise.resolve("value"), 1000, "test op");
    await expect(result).resolves.toBe("value");
  });

  it("rejects with a message naming the label when the deadline elapses first", async () => {
    const never = new Promise<never>(() => {});
    const result = withDeadline(never, 1000, "test op");
    const assertion = expect(result).rejects.toThrow(/test op/);
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it("rejects with a DeadlineError carrying the label and the deadline", async () => {
    const result = withDeadline(new Promise<never>(() => {}), 2500, "render of x");
    const caught = result.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2500);
    const error = await caught;
    expect(error).toBeInstanceOf(DeadlineError);
    expect(error).toMatchObject({ label: "render of x", ms: 2500, message: "render of x timed out after 2.5s" });
  });

  it("propagates an underlying rejection instead of masking it with a timeout", async () => {
    const result = withDeadline(Promise.reject(new Error("boom")), 1000, "test op");
    await expect(result).rejects.toThrow("boom");
  });
});
