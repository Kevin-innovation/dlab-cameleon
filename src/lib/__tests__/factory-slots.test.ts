import { expect, it } from "vitest";
import { blocked, poseRadius } from "@/lib/engine/collision";
import { getMap, mapColliders } from "@/lib/maps";

it("leaves cube-sized slots between the factory's parts boxes", () => {
  const map = getMap("factory");
  const cols = mapColliders(map);
  const fits = (x: number, z: number, y = 0) => !blocked(x, z, poseRadius("cube"), cols, { w: map.w, d: map.d }, y, y + 0.9);
  // Centres of skipped boxes: assembly north wall, paint room, parts store, shipping.
  for (const [x, z] of [[7.75, 1.03], [27.75, 3.05], [4.35, 18.25], [6.15, 22.35], [23.15, 19.05], [29.2, 19.05], [2.18, 24.95], [11.75, 24.95]]) {
    expect(fits(x, z), `${x},${z}`).toBe(true);
  }
  // On top of the conveyor belt.
  expect(fits(6.2, 4.05, 0.5)).toBe(true);
});
