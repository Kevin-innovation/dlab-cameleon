import { describe, expect, it } from "vitest";
import { withLeaveGrace } from "../session/types";
import type { PlayerSnap } from "../types";

describe("withLeaveGrace", () => {
  it("keeps a participant missing from the list until the grace runs out", () => {
    const host = { id: "h" } as PlayerSnap;
    const absent = new Map<string, number>();
    const at = (now: number) => withLeaveGrace([host], ["h", "hunter"], absent, now, 10_000).map((p) => p.id);
    expect(at(0)).toEqual(["h", "hunter"]);
    expect(at(9_999)).toEqual(["h", "hunter"]);
    expect(at(10_000)).toEqual(["h"]);
    // Seen again: the clock resets.
    withLeaveGrace([host, { id: "hunter" } as PlayerSnap], ["h", "hunter"], absent, 11_000, 10_000);
    expect(at(12_000)).toEqual(["h", "hunter"]);
  });
});
