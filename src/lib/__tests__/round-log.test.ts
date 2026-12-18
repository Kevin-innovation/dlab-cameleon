import { describe, expect, it } from "vitest";
import { parseRoundRecord, summarizeRounds } from "../round-log";

const ok = { id: "ABCD1234:3", mode: "normal", mapId: "gallery", winner: "hiders", players: 6, hunters: 1, caught: 2, huntSec: 180, huntTime: 180 };

describe("round log", () => {
  it("rejects bad input and summarizes once per round", () => {
    expect(parseRoundRecord({ ...ok, mapId: "nope" }, ["gallery"], 0)).toBeNull();
    expect(parseRoundRecord({ ...ok, caught: 99 }, ["gallery"], 0)).toBeNull();
    expect(parseRoundRecord({ ...ok, id: "x" }, ["gallery"], 0)).toBeNull();
    const a = parseRoundRecord(ok, ["gallery"], 1)!;
    const b = parseRoundRecord({ ...ok, id: "ABCD1234:4", winner: "hunters", caught: 5, huntSec: 90 }, ["gallery"], 2)!;
    // The same round reported twice (host hand-over) counts once.
    const s = summarizeRounds([b, a, a]);
    expect(s.rounds).toBe(2);
    expect(s.byMap.gallery).toEqual({ rounds: 2, hiderWins: 1, hunterWins: 1, avgHuntSec: 135, avgCaughtPct: 70 });
  });
});
