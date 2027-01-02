import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createTracker } from "../src/tracker.ts";

const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("createTracker", () => {
  test("counts work until it settles, failed work included", async () => {
    const tracker = createTracker();
    tracker.waitUntil(after(10));
    tracker.waitUntil(after(20).then(() => Promise.reject(new Error("logged elsewhere"))));
    expect(tracker.pending).toBe(2);
    await vi.advanceTimersByTimeAsync(10);
    expect(tracker.pending).toBe(1);
    await vi.advanceTimersByTimeAsync(10);
    expect(tracker.pending).toBe(0);
  });

  test("settle waits for work scheduled while it waits", async () => {
    const tracker = createTracker();
    let done = false;
    tracker.waitUntil(after(10).then(() => tracker.waitUntil(after(10).then(() => void (done = true)))));
    const settled = tracker.settle(1000);
    await vi.advanceTimersByTimeAsync(20);
    expect([await settled, done, vi.getTimerCount()]).toEqual([true, true, 0]);
  });

  test("settle gives up at the timeout, over all the work together", async () => {
    const tracker = createTracker();
    // Never idle: each piece of work schedules the next.
    const again = (): void => tracker.waitUntil(after(10).then(again));
    again();
    let result: boolean | undefined;
    void tracker.settle(50).then((settled) => (result = settled));
    await vi.advanceTimersByTimeAsync(49);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect([result, tracker.pending]).toEqual([false, 1]);
  });

  test("settle with nothing running is at once true, even with no time", async () => {
    expect(await createTracker().settle(0)).toBe(true);
  });
});
