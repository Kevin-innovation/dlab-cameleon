import { describe, expect, it } from "vitest";
import { accrueMissed, isCloseTaunt, MISSED_FOV_COS, MISSED_RANGE, missedPointsPerSecond, settleTaunts, stepNearMiss, type NearMissEntry } from "../missed";
import type { PlayerSnap } from "../types";

function snap(id: string, x: number, z: number, yaw = 0, extra: Partial<PlayerSnap> = {}): PlayerSnap {
  return { id, name: id, ready: true, x, y: 0, z, yaw, pose: "stand", fill: "#fff", blobs: [], role: "hider", alive: true, shootSeq: 0, ...extra };
}

describe("missedPointsPerSecond", () => {
  it("pays more the closer the hunter is and nothing beyond range", () => {
    expect(missedPointsPerSecond(1)).toBeGreaterThan(missedPointsPerSecond(6));
    expect(missedPointsPerSecond(MISSED_RANGE)).toBe(0);
    expect(missedPointsPerSecond(MISSED_RANGE + 1)).toBe(0);
  });

  it("keeps close range near the 25/s ceiling and falls off steeply after 4m", () => {
    expect(missedPointsPerSecond(0)).toBe(25);
    expect(missedPointsPerSecond(4)).toBe(15);
    expect(missedPointsPerSecond(8)).toBeCloseTo(3.75, 2);
  });
});

describe("accrueMissed", () => {
  // Body forward is (-sin yaw, -cos yaw); yaw 0 looks toward -z.
  const hunter = snap("h", 0, 0, 0);
  const seen = snap("a", 0, -4);
  const behind = snap("b", 0, 4);
  const far = snap("c", 0, -20);
  const running = snap("d", 1, -4, 0, { moving: true });

  it("credits still hiders inside the hunter's cone with clear sight", () => {
    const out = accrueMissed([hunter], [seen, behind, far, running], 2, () => true);
    expect(out.get("a")).toBeCloseTo(missedPointsPerSecond(4) * 2, 5);
    expect(out.has("b")).toBe(false);
    expect(out.has("c")).toBe(false);
    expect(out.has("d")).toBe(false);
  });

  it("credits nothing when a wall blocks the view", () => {
    const out = accrueMissed([hunter], [seen], 2, () => false);
    expect(out.size).toBe(0);
  });

  it("uses the cone edge as the cutoff", () => {
    const edge = Math.acos(MISSED_FOV_COS) + 0.05;
    const justOutside = snap("e", Math.sin(edge) * 4, -Math.cos(edge) * 4);
    expect(accrueMissed([hunter], [justOutside], 1, () => true).size).toBe(0);
  });

  it("sums credit from several hunters", () => {
    const second = snap("h2", 0, -8, Math.PI); // looking toward +z, at the same hider
    const out = accrueMissed([hunter, second], [seen], 1, () => true);
    expect(out.get("a")).toBeCloseTo(missedPointsPerSecond(4) * 2, 5);
  });
});

describe("stepNearMiss", () => {
  const still = snap("a", 0, 0);
  it("pays once when a hunter comes within 2m and leaves past 4m", () => {
    const state = new Map<string, NearMissEntry>();
    expect(stepNearMiss(state, [snap("h", 1.5, 0)], [still], 0).awarded).toEqual([]);
    expect(stepNearMiss(state, [snap("h", 3, 0)], [still], 500).awarded).toEqual([]);
    const out = stepNearMiss(state, [snap("h", 5, 0)], [still], 1000);
    expect(out.awarded).toEqual(["a"]);
    expect(out.closest.get("a")).toBe(5);
    // Cooldown: an immediate second pass pays nothing.
    stepNearMiss(state, [snap("h", 1, 0)], [still], 2000);
    expect(stepNearMiss(state, [snap("h", 6, 0)], [still], 3000).awarded).toEqual([]);
  });

  it("does not pay a hider who moved while the hunter was close", () => {
    const state = new Map<string, NearMissEntry>();
    stepNearMiss(state, [snap("h", 1, 0)], [still], 0);
    stepNearMiss(state, [snap("h", 1, 0)], [snap("a", 0, 0, 0, { moving: true })], 300);
    expect(stepNearMiss(state, [snap("h", 6, 0)], [still], 600).awarded).toEqual([]);
  });
});

describe("taunt bonus", () => {
  it("counts only taunts near a hunter and pays survivors after the hold", () => {
    expect(isCloseTaunt({ x: 0, z: 0 }, [snap("h", 5, 0)])).toBe(true);
    expect(isCloseTaunt({ x: 0, z: 0 }, [snap("h", 7, 0)])).toBe(false);
    const pending = new Map([["a", 0], ["b", 0], ["c", 5000]]);
    expect(settleTaunts(pending, 10000, (id) => id !== "b")).toEqual(["a"]);
    expect([...pending.keys()]).toEqual(["c"]);
  });
});
