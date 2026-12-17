import { describe, expect, it } from "vitest";
import { clockOffset } from "../clock";

describe("clockOffset", () => {
  it("uses the fastest round trip and its midpoint", () => {
    // Host runs 4s ahead. Slow sample (400ms RTT, asymmetric) would skew the estimate.
    const samples = [
      { sentAt: 1000, receivedAt: 1400, hostNow: 5350 },
      { sentAt: 2000, receivedAt: 2040, hostNow: 6020 },
      { sentAt: 3000, receivedAt: 3200, hostNow: 7010 },
    ];
    expect(clockOffset(samples)).toBe(4000);
  });

  it("ignores broken samples and returns undefined when none are usable", () => {
    expect(clockOffset([{ sentAt: 10, receivedAt: 5, hostNow: 100 }, { sentAt: 0, receivedAt: 10, hostNow: NaN }])).toBeUndefined();
    expect(clockOffset([])).toBeUndefined();
  });
});
