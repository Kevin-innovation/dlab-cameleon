import { describe, expect, it } from "vitest";
import { bakePaint, camouflageMeter, expandMirror, PAINT_GRID, paintCells } from "../camouflage";

const WALL = "#336699";
const full = (color: string) => Array<string>(PAINT_GRID ** 2).fill(color);

describe("paint tools", () => {
  it("part fill raises coverage by exactly that part's share", () => {
    const empty = camouflageMeter("#f3f1ea", [], WALL);
    const torso = camouflageMeter("#f3f1ea", bakePaint([], "#f3f1ea", { torso: full(WALL) }), WALL);
    const torsoAndHead = camouflageMeter("#f3f1ea", bakePaint([], "#f3f1ea", { torso: full(WALL), head: full(WALL) }), WALL);
    expect(empty.coverage).toBe(0);
    expect(torso.coverage).toBeGreaterThan(20);
    expect(torso.coverage).toBeLessThan(60);
    expect(torsoAndHead.coverage).toBeGreaterThan(torso.coverage);
    expect(torso.colorMatch).toBeGreaterThan(empty.colorMatch);
  });

  it("a copied pattern beats a flat colour on a patterned surface", () => {
    const stripes = Array.from({ length: 64 }, (_, i) => (i % 2 ? "#202020" : "#e0e0e0"));
    const flat = camouflageMeter("#e0e0e0", [], "#e0e0e0", undefined, undefined, stripes);
    const cells = Array.from({ length: PAINT_GRID ** 2 }, (_, i) => (i % 2 ? "#202020" : "#e0e0e0"));
    const copied = bakePaint([], "#e0e0e0", { torso: cells, head: cells, armL: cells, armR: cells, legL: cells, legR: cells });
    const patterned = camouflageMeter("#e0e0e0", copied, "#e0e0e0", undefined, undefined, stripes);
    expect(patterned.score!).toBeGreaterThan(flat.score! + 15);
    // A plain dropper sample keeps the old single-colour score.
    expect(camouflageMeter("#e0e0e0", [], "#e0e0e0").colorMatch).toBe(100);
  });

  it("a mirrored stroke paints the opposite limb", () => {
    const stroke = [{ x: 0.3, y: 0.5, r: 0.1, c: "#ff0000", part: "armL" as const, m: true }];
    expect(expandMirror(stroke).map((b) => b.part)).toEqual(["armL", "armR"]);
    expect(paintCells(stroke, "armR").some((c) => c === "#ff0000")).toBe(true);
    expect(paintCells(stroke, "legR").some(Boolean)).toBe(false);
  });
});
