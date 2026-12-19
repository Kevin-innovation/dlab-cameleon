import * as THREE from "three";
import { expect, it } from "vitest";
import { TAG_RANGE } from "../config";
import { aimPellets } from "../engine/world";

const body = (id: string, x: number, z: number) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.7, 0.3), new THREE.MeshBasicMaterial());
  mesh.position.set(x, 0, z);
  mesh.userData.playerId = id;
  mesh.updateMatrixWorld();
  return mesh;
};
const camera = new THREE.PerspectiveCamera(78, 16 / 9, 0.08, 100);
camera.updateMatrixWorld();
const aim = (bodies: THREE.Mesh[], blockers: THREE.Object3D[] = []) => aimPellets(camera, new THREE.Vector2(), bodies, blockers, () => true);

it("catches a body beside the aim, but only inside the pellet cone", () => {
  const far = -TAG_RANGE + 0.5;
  expect(aim([body("near-miss", 0.6, far)])).toBe("near-miss"); // edge 35cm off the aim
  expect(aim([body("wide", 0.9, far)])).toBe(""); // edge 65cm off
  expect(aim([body("close", 0.6, -2)])).toBe(""); // the cone is tight up close
});

it("prefers the body dead on the aim and stops at walls", () => {
  expect(aim([body("side", 0.5, -5), body("aimed", 0, -7)])).toBe("aimed");
  expect(aim([body("hidden", 0, -5)], [body("wall", 0, -3)])).toBe("");
});
