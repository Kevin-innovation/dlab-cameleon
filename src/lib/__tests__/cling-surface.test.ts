import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { castTris, collectTris } from "../engine/world";

describe("cling surface probe", () => {
  it("finds a cylinder's curved face and its turning normal", () => {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 2, 32), new THREE.MeshStandardMaterial()));
    const tris = collectTris(root, new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1)));
    const ray = new THREE.Ray(new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0));
    const front = castTris(tris, ray, 2)!;
    expect(front.dist).toBeCloseTo(0.5, 1);
    expect(Math.abs(front.nx) / Math.hypot(front.nx, front.nz)).toBeGreaterThan(0.99);
    // Near the edge the face recedes and turns sideways: the body must follow it, not float at x = 0.5.
    ray.origin.set(1, 0, 0.4);
    const flank = castTris(tris, ray, 2)!;
    expect(flank.dist).toBeGreaterThan(0.7);
    expect(Math.abs(flank.nx) / Math.hypot(flank.nx, flank.nz)).toBeLessThan(0.7);
  });
});
