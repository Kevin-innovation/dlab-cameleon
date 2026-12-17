import { describe, expect, it } from "vitest";
import { POSE_SHAPES, poseVolume } from "@/lib/poses";
import { CUBE_POSES, poseForShape, POSES } from "@/lib/types";
import { poseHeight, poseRadius } from "@/lib/engine/collision";

describe("pose shapes", () => {
  it("defines a shape for every pose", () => {
    for (const p of POSES) expect(POSE_SHAPES[p.id]).toBeDefined();
  });

  it("keeps body volume within 5% so no pose is a free shrink", () => {
    for (const p of POSES) {
      expect(poseVolume(p.id), p.id).toBeGreaterThan(0.95);
      expect(poseVolume(p.id), p.id).toBeLessThan(1.05);
    }
  });

  it("cube poses keep the cube volume and collide as a box", () => {
    for (const p of CUBE_POSES) {
      expect(POSE_SHAPES[p.id], p.id).toBeDefined();
      expect(poseVolume(p.id), p.id).toBeGreaterThan(0.95);
      expect(poseVolume(p.id), p.id).toBeLessThan(1.05);
    }
    expect(poseHeight("cube")).toBe(0.9);
    expect(poseHeight("cubeFlat")).toBeLessThan(0.5);
    expect(poseRadius("cube")).toBeGreaterThanOrEqual(0.45);
    expect(poseRadius("cubeFlat")).toBeGreaterThan(poseRadius("cube"));
  });

  it("maps poses onto the body type", () => {
    expect(poseForShape("cube", "lie")).toBe("cubeFlat");
    expect(poseForShape("cube", "lean")).toBe("cubeTilt");
    expect(poseForShape("cube", "stick")).toBe("cube");
    expect(poseForShape("human", "cubeTilt")).toBe("stand");
    expect(poseForShape("human", "crouch")).toBe("crouch");
  });
});
