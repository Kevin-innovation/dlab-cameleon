import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { WHITE } from "../config";
import { PART_BASE, POSE_SHAPES } from "../poses";
import { brushScale, expandMirror, PAINT_GRID, readUndercoat } from "../camouflage";
import { BODY_PARTS, BODY_SCALE, isCubePose, type BodyPart, type BodySize, type PaintBlob, type Pose } from "../types";

export type PartLayer = {
  id: BodyPart;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  mesh: THREE.Mesh;
};

/** The catch animation spans the room's tag window (see caughtT in world.syncPlayers). */
const CATCH_WINDOW_S = 2.4;
const CATCH_SWELL_S = 0.25;
const CATCH_BURST_S = 0.35;

export type CharacterRig = {
  group: THREE.Group;
  body: THREE.Group;
  visor: THREE.Mesh;
  nameSprite: THREE.Sprite;
  displayName: string;
  ghostBadge: THREE.Sprite;
  parts: Record<BodyPart, PartLayer>;
  fill: string;
  blobs: PaintBlob[];
  roughness: number;
  bodySize: BodySize;
  pose: Pose;
  paintSig: string;
  ghost: boolean;
  walkT: number;
  gun: THREE.Group;
  muzzle: THREE.Mesh;
  shootUntil: number;
  shootSeq: number;
  catching: boolean;
  /** Torso geometries: the capsule of the human body and the box of the cube body. */
  torsoGeo: { human: THREE.BufferGeometry; cube: THREE.BufferGeometry };
};

/** Show the cube body (torso becomes the box, the other parts hide) or the human one. */
function applyShape(rig: CharacterRig, cube: boolean) {
  const torso = rig.parts.torso.mesh;
  const geo = cube ? rig.torsoGeo.cube : rig.torsoGeo.human;
  if (torso.geometry !== geo) torso.geometry = geo;
  for (const [name, part] of Object.entries(rig.parts)) part.mesh.visible = cube ? name === "torso" : true;
}

function strokePath(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, ru: number, rv: number) {
  // Draw an elliptical brush by stroking in a squashed coordinate system.
  const k = rv / ru;
  ctx.save();
  ctx.scale(1, k);
  ctx.lineWidth = ru * 2;
  ctx.beginPath();
  ctx.moveTo(x0, y0 / k);
  ctx.lineTo(x1, y1 / k);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x0, y0 / k, ru, 0, Math.PI * 2);
  ctx.fill();
  if (x0 !== x1 || y0 !== y1) {
    ctx.beginPath();
    ctx.arc(x1, y1 / k, ru, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function stampBlob(ctx: CanvasRenderingContext2D, b: PaintBlob, w: number, h: number, part?: BodyPart) {
  const x0 = b.x * w;
  const y0 = b.y * h;
  const x1 = (b.tx ?? b.x) * w;
  const y1 = (b.ty ?? b.y) * h;
  const scale = part ? brushScale(part) : { su: 1, sv: 1 };
  const ru = Math.max(1.2, b.r * w * scale.su);
  const rv = Math.max(1.2, b.r * h * scale.sv);
  ctx.strokeStyle = b.c;
  ctx.fillStyle = b.c;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  strokePath(ctx, x0, y0, x1, y1, ru, rv);
  if (!part) return;
  // u wraps around the limb: repeat the stamp one texture-width to each side so the
  // seam at u = 0/1 does not show a gap.
  const nearSeam = Math.min(x0, x1) - ru < 0 || Math.max(x0, x1) + ru > w;
  if (nearSeam) {
    strokePath(ctx, x0 - w, y0, x1 - w, y1, ru, rv);
    strokePath(ctx, x0 + w, y0, x1 + w, y1, ru, rv);
  }
}

function drawUndercoat(ctx: CanvasRenderingContext2D, blobs: PaintBlob[], part: BodyPart, x: number, y: number, w: number, h: number) {
  readUndercoat(blobs[0]?.undercoat?.[part], (start, length, color) => {
    ctx.fillStyle = color;
    ctx.fillRect(x + start % PAINT_GRID * w / PAINT_GRID, y + Math.floor(start / PAINT_GRID) * h / PAINT_GRID, length * w / PAINT_GRID, h / PAINT_GRID);
  });
}

function paintCanvas(ctx: CanvasRenderingContext2D, fill: string, blobs: PaintBlob[], part: BodyPart) {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.fillStyle = fill || WHITE;
  ctx.fillRect(0, 0, w, h);
  drawUndercoat(ctx, blobs, part, 0, 0, w, h);
  for (const b of expandMirror(blobs)) {
    if (b.part && b.part !== part) continue;
    if (!b.part && part !== "torso") continue;
    stampBlob(ctx, b, w, h, part);
  }
}

function drawNameLabel(canvas: HTMLCanvasElement, text: string) {
  const g = canvas.getContext("2d")!;
  g.clearRect(0, 0, canvas.width, canvas.height);
  g.font = "700 28px sans-serif";
  g.textAlign = "center";
  g.lineWidth = 6;
  g.strokeStyle = "rgba(0,0,0,0.65)";
  g.fillStyle = "#fff6e8";
  g.strokeText(text, canvas.width / 2, 40);
  g.fillText(text, canvas.width / 2, 40);
}

function makeNameSprite(text: string) {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 64;
  drawNameLabel(c, text);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const spr = new THREE.Sprite(mat);
  spr.scale.set(1.4, 0.35, 1);
  spr.position.y = 2.05;
  return spr;
}

function createGun() {
  const g = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({ color: "#1c1e22", metalness: 0.82, roughness: 0.25 });
  const dull = new THREE.MeshStandardMaterial({ color: "#2b2f36", metalness: 0.4, roughness: 0.5 });
  const accent = new THREE.MeshStandardMaterial({ color: "#c0392b", metalness: 0.35, roughness: 0.4 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.32), metal);
  body.position.set(0, 0.02, -0.08);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.024, 0.38, 8), metal);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.03, -0.32);
  const grip = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.16, 0.08), dull);
  grip.position.set(0, -0.1, 0.04);
  grip.rotation.x = 0.28;
  const mag = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.12, 0.07), accent);
  mag.position.set(0, -0.13, -0.02);
  const sight = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.04, 0.06), accent);
  sight.position.set(0, 0.08, -0.02);
  const muzzle = new THREE.Mesh(
    new THREE.ConeGeometry(0.07, 0.16, 8),
    new THREE.MeshBasicMaterial({ color: "#ffe9a0", transparent: true, opacity: 0, depthWrite: false }),
  );
  muzzle.rotation.x = -Math.PI / 2;
  muzzle.position.set(0, 0.03, -0.54);
  g.add(body, barrel, grip, mag, sight, muzzle);
  g.visible = false;
  return { gun: g, muzzle };
}

export function createViewGun() {
  const { gun, muzzle } = createGun();
  gun.visible = true;
  gun.scale.setScalar(1.12);
  gun.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.renderOrder = 1000;
    mesh.castShadow = false;
    const mats = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.Material[];
    for (const m of mats) {
      m.depthTest = false;
      m.depthWrite = false;
    }
  });
  return { gun, muzzle };
}

function makePart(id: BodyPart, geo: THREE.BufferGeometry, playerId: string): PartLayer {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  paintCanvas(ctx, WHITE, [], id);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  const mat = new THREE.MeshStandardMaterial({
    map: texture,
    roughness: 0.72,
    metalness: 0.04,
    envMap: glossEnv,
    envMapIntensity: glossReflection(0.72),
    // Opaque unless ghosted: a permanently transparent body sorts against the scene each frame
    // and its outline flickers, which gives a hidden player away.
    transparent: false,
    opacity: 1,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.playerId = playerId;
  mesh.userData.part = id;
  return { id, canvas, ctx, texture, mesh };
}

export function createCharacter(name: string, playerId: string): CharacterRig {
  const group = new THREE.Group();
  const body = new THREE.Group();

  const torsoGeo = { human: new THREE.CapsuleGeometry(0.22, 0.55, 6, 12), cube: new RoundedBoxGeometry(0.9, 0.9, 0.9, 2, CUBE_CORNER) };
  const torso = makePart("torso", torsoGeo.human, playerId);
  torso.mesh.position.y = 1.0;
  const head = makePart("head", new THREE.SphereGeometry(0.2, 16, 12), playerId);
  head.mesh.position.y = 1.52;
  const legL = makePart("legL", new THREE.CapsuleGeometry(0.09, 0.42, 4, 8), playerId);
  // Leg capsules are 0.6 tall (0.42 + 2×0.09); centred at 0.30 the soles sit exactly on the
  // floor. Any higher and the body visibly hovers, worst when flat against a wall.
  legL.mesh.position.set(-0.11, 0.3, 0);
  const legR = makePart("legR", new THREE.CapsuleGeometry(0.09, 0.42, 4, 8), playerId);
  legR.mesh.position.set(0.11, 0.3, 0);
  const armL = makePart("armL", new THREE.CapsuleGeometry(0.07, 0.38, 4, 8), playerId);
  armL.mesh.position.set(-0.32, 1.12, 0);
  const armR = makePart("armR", new THREE.CapsuleGeometry(0.07, 0.38, 4, 8), playerId);
  armR.mesh.position.set(0.32, 1.12, 0);

  const parts = { head, torso, armL, armR, legL, legR };
  for (const p of Object.values(parts)) body.add(p.mesh);
  const { gun, muzzle } = createGun();
  gun.position.set(0.03, -0.28, 0.02);
  gun.rotation.set(-Math.PI / 2, 0, 0);
  armR.mesh.add(gun);

  const visor = new THREE.Mesh(
    new THREE.ConeGeometry(0.16, 0.32, 8),
    new THREE.MeshStandardMaterial({ color: "#e23b32", roughness: 0.4 }),
  );
  visor.position.y = 1.82;
  visor.visible = false;
  visor.userData.playerId = playerId;

  const nameSprite = makeNameSprite(name);
  const ghostBadge = makeNameSprite("유령");
  ghostBadge.position.y = 2.42;
  ghostBadge.scale.set(1.1, 0.3, 1);
  ghostBadge.visible = false;
  (ghostBadge.material as THREE.SpriteMaterial).color.set("#9ce8ff");
  body.add(visor);
  group.add(body, nameSprite, ghostBadge);
  group.userData.playerId = playerId;

  return {
    group,
    body,
    visor,
    nameSprite,
    displayName: name,
    ghostBadge,
    parts,
    fill: WHITE,
    blobs: [],
    roughness: 0.7,
    bodySize: "normal",
    pose: "stand",
    paintSig: "",
    ghost: false,
    walkT: 0,
    gun,
    muzzle,
    shootUntil: 0,
    shootSeq: 0,
    catching: false,
    torsoGeo,
  };
}

/** Update a world-space name tag after a remote nickname arrives late. */
export function setCharacterName(rig: CharacterRig, name: string) {
  const next = name.trim() || "닉네임 확인 중";
  if (rig.displayName === next) return;
  rig.displayName = next;
  const material = rig.nameSprite.material as THREE.SpriteMaterial;
  const texture = material.map;
  if (!texture) return;
  const canvas = texture.image as HTMLCanvasElement | undefined;
  if (!canvas) return;
  drawNameLabel(canvas, next);
  texture.needsUpdate = true;
}

export function applyPaint(rig: CharacterRig, fill: string, blobs: PaintBlob[]) {
  const last = blobs[blobs.length - 1];
  const sig = `${fill}|${blobs.length}|${last?.part ?? ""}|${last?.c ?? ""}|${last?.x ?? 0}|${last?.y ?? 0}|${last?.r ?? 0}|${last?.tx ?? ""}|${last?.ty ?? ""}|${last?.m ? 1 : 0}`;
  if (rig.paintSig === sig) return;
  rig.fill = fill;
  rig.blobs = blobs;
  rig.paintSig = sig;
  for (const id of BODY_PARTS) {
    const layer = rig.parts[id];
    paintCanvas(layer.ctx, fill, blobs, id);
    layer.texture.needsUpdate = true;
  }
}

/** Surface finish of the painted body; matched by hunters against the sampled wall. */
/**
 * Environment reflection for a surface of this roughness: glossy finishes mirror the room, matte
 * ones take none (so the reflection never brightens a room). Props and bodies share this curve,
 * so a body painted to a prop's finish reflects exactly like it.
 */
let glossEnv: THREE.Texture | null = null;

/**
 * The shared reflection map. Assigned per material, not as scene.environment: three.js lets the
 * scene's environmentIntensity override every material's own intensity, so matte could not opt out.
 */
/** Same corner as the map's rounded prop boxes (world.ts), so a cube body sits among them unnoticed. */
const CUBE_CORNER = 0.08;

export function setGlossEnv(texture: THREE.Texture | null) {
  glossEnv = texture;
}

export function glossReflection(roughness: number) {
  return Math.max(0, 0.55 - roughness) * 1.6;
}

/** Sets a Standard material's reflection from its roughness (traverse callback). */
export function applyGloss(o: THREE.Object3D) {
  const mesh = o as THREE.Mesh;
  if (!mesh.isMesh) return;
  for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
    if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
      const mat = m as THREE.MeshStandardMaterial;
      if (mat.envMap !== glossEnv) {
        mat.envMap = glossEnv;
        mat.needsUpdate = true;
      }
      mat.envMapIntensity = glossReflection(mat.roughness);
    }
  }
}

export function applyFinish(rig: CharacterRig, roughness: number) {
  const next = Math.max(0, Math.min(1, roughness));
  if (Math.abs(rig.roughness - next) < 0.01) return;
  rig.roughness = next;
  for (const part of Object.values(rig.parts)) {
    const mat = part.mesh.material as THREE.MeshStandardMaterial;
    mat.roughness = 0.15 + next * 0.8;
    mat.metalness = (1 - next) * 0.25;
    mat.envMapIntensity = glossReflection(mat.roughness);
  }
}

/** Petit/Normal/Plump body: scales the painted body (not the name tag) and re-applies the pose on top. */
export function applyBodySize(rig: CharacterRig, size: BodySize) {
  if (rig.bodySize === size) return;
  rig.bodySize = size;
  const scale = BODY_SCALE[size];
  rig.nameSprite.position.y = 2.05 * scale.y;
  rig.ghostBadge.position.y = 2.42 * scale.y;
  applyPose(rig, rig.pose);
}

export function applyPose(rig: CharacterRig, pose: Pose) {
  rig.pose = pose;
  applyShape(rig, isCubePose(pose));
  // Clinging keeps its shadow: the body sits 2cm off the wall, so the shadow is a thin contact
  // line that grounds it on the surface instead of a missing shadow that reads as a cut-out.
  for (const part of Object.values(rig.parts)) part.mesh.castShadow = !rig.ghost;
  const b = rig.body;
  b.rotation.set(0, 0, 0);
  b.scale.set(1, 1, 1);
  b.position.set(0, 0, 0);
  applyPoseShape(b, pose);
  const size = BODY_SCALE[rig.bodySize];
  b.scale.set(b.scale.x * size.xz, b.scale.y * size.y, b.scale.z * size.xz);
  b.position.set(b.position.x * size.xz, b.position.y * size.y, b.position.z * size.xz);
}

function applyPoseShape(b: THREE.Group, pose: Pose) {
  const shape = POSE_SHAPES[pose] ?? POSE_SHAPES.stand;
  b.scale.set(...shape.scale);
  if (shape.position) b.position.set(...shape.position);
  if (shape.rotation) b.rotation.set(...shape.rotation);
}

export function setNameVisible(rig: CharacterRig, on: boolean) {
  rig.nameSprite.visible = on;
  if (!on) rig.ghostBadge.visible = false;
}

export function setGhostLook(rig: CharacterRig, ghost: boolean) {
  if (rig.ghost === ghost) {
    rig.ghostBadge.visible = ghost && rig.nameSprite.visible;
    return;
  }
  rig.ghost = ghost;
  for (const part of Object.values(rig.parts)) {
    const mat = part.mesh.material as THREE.MeshStandardMaterial;
    mat.transparent = ghost;
    mat.opacity = ghost ? 0.28 : 1;
    mat.depthWrite = !ghost;
    mat.needsUpdate = true;
    mat.emissive.set(ghost ? "#7ecbff" : "#000000");
    mat.emissiveIntensity = ghost ? 0.45 : 0;
    part.mesh.castShadow = !ghost;
  }
  const vm = rig.visor.material as THREE.MeshStandardMaterial;
  vm.transparent = true;
  vm.opacity = ghost ? 0.25 : 1;
  rig.ghostBadge.visible = ghost && rig.nameSprite.visible;
}

export function animateCharacter(
  rig: CharacterRig,
  opts: {
    moving: boolean;
    ghost: boolean;
    caughtT: number;
    dt: number;
    hunter: boolean;
    airborne?: boolean;
    reducedMotion?: boolean;
  },
) {
  const reducedMotion = !!opts.reducedMotion;
  const remain = Math.max(0, Math.min(1, opts.caughtT));
  if (remain > 0) {
    // Caught: the body swells and shakes, then bursts (shrinks away while spinning) and stays
    // gone until the tag window ends and the ghost look takes over. Works the same on a wall.
    rig.catching = true;
    const seconds = (1 - remain) * CATCH_WINDOW_S;
    const b = rig.body;
    b.rotation.set(0, 0, 0);
    b.position.set(0, 0, 0);
    if (seconds < CATCH_SWELL_S) {
      const k = seconds / CATCH_SWELL_S;
      const punch = 1 + 0.4 * k;
      b.scale.set(punch, punch, punch);
      b.rotation.z = reducedMotion ? 0 : Math.sin(seconds * 70) * 0.22 * k;
      b.position.y = 0.12 * k;
    } else if (seconds < CATCH_SWELL_S + CATCH_BURST_S) {
      const k = (seconds - CATCH_SWELL_S) / CATCH_BURST_S;
      const size = Math.max(0.02, 1.4 * (1 - k));
      b.scale.set(size, size, size);
      b.rotation.y = reducedMotion ? 0 : k * 7;
      b.position.y = 0.12 + k * 0.7;
    } else {
      b.scale.set(0.02, 0.02, 0.02);
      b.position.y = 0.8;
    }
    rig.gun.visible = false;
    for (const part of Object.values(rig.parts)) {
      const mat = part.mesh.material as THREE.MeshStandardMaterial;
      // Solid and glowing while it bursts, whatever the ghost/stealth opacity says.
      if (!mat.transparent) {
        mat.transparent = true;
        mat.needsUpdate = true;
      }
      mat.opacity = 1;
      mat.depthWrite = true;
      mat.emissive.set(seconds < CATCH_SWELL_S ? "#ffe8a8" : "#ff2a2a");
      mat.emissiveIntensity = seconds < CATCH_SWELL_S ? 1.2 : 0.8;
    }
    return;
  }
  if (rig.catching) {
    rig.catching = false;
    applyPose(rig, rig.pose);
    for (const part of Object.values(rig.parts)) {
      const mat = part.mesh.material as THREE.MeshStandardMaterial;
      mat.transparent = opts.ghost;
      mat.needsUpdate = true;
      mat.opacity = opts.ghost ? 0.28 : 1;
      mat.depthWrite = !opts.ghost;
      mat.emissive.set(opts.ghost ? "#7ecbff" : "#000000");
      mat.emissiveIntensity = opts.ghost ? 0.45 : 0;
    }
  }
  if (!opts.ghost) {
    for (const part of Object.values(rig.parts)) {
      const mat = part.mesh.material as THREE.MeshStandardMaterial;
      if (mat.emissiveIntensity > 0 && mat.emissive.getHexString() === "ff2a2a") {
        mat.emissive.set("#000000");
        mat.emissiveIntensity = 0;
      }
    }
  }
  // Re-assert the pose's base transform every frame: the catch animation and older code
  // used to zero the rotation/offset here, which silently disabled lean/upside/sit.
  const shape = POSE_SHAPES[rig.pose] ?? POSE_SHAPES.stand;
  const size = BODY_SCALE[rig.bodySize];
  const [rx, ry, rz] = shape.rotation ?? [0, 0, 0];
  const [px, py, pz] = shape.position ?? [0, 0, 0];
  rig.body.rotation.set(rx, ry, rz);
  rig.body.scale.set(shape.scale[0] * size.xz, shape.scale[1] * size.y, shape.scale[2] * size.xz);
  // Name tag rides above the tallest pose (stretch) instead of through its head.
  const nameY = Math.max(2.05, 1.72 * shape.scale[1] + 0.35) * size.y;
  rig.nameSprite.position.y = nameY;
  rig.ghostBadge.position.y = nameY + 0.37 * size.y;

  // Limbs start from the pose's rest transform every frame; walking/jumping is added on top.
  for (const [name, part] of Object.entries(rig.parts) as [BodyPart, PartLayer][]) {
    const limb = shape.parts?.[name];
    const [bx, by, bz] = limb?.position ?? PART_BASE[name];
    const [lrx, lry, lrz] = limb?.rotation ?? [0, 0, 0];
    const [sx, sy, sz] = limb?.scale ?? [1, 1, 1];
    part.mesh.position.set(bx, by, bz);
    part.mesh.rotation.set(lrx, lry, lrz);
    part.mesh.scale.set(sx, sy, sz);
  }

  const airborne = !!opts.airborne;
  const walkOn =
    opts.moving &&
    !airborne &&
    rig.pose !== "lie" &&
    rig.pose !== "sit" &&
    rig.pose !== "ball" &&
    rig.pose !== "stick" &&
    rig.pose !== "huddle" &&
    !isCubePose(rig.pose);
  if (walkOn && !reducedMotion) rig.walkT += opts.dt * (opts.ghost ? 6.5 : 10);
  const swing = walkOn && !reducedMotion ? Math.sin(rig.walkT) * 0.7 : 0;
  const bob = walkOn && !reducedMotion ? Math.abs(Math.sin(rig.walkT)) * 0.05 : 0;
  if (airborne) {
    rig.parts.legL.mesh.rotation.x += 0.42;
    rig.parts.legR.mesh.rotation.x += -0.18;
    rig.parts.armL.mesh.rotation.x += -0.95;
  } else {
    rig.parts.legL.mesh.rotation.x += swing;
    rig.parts.legR.mesh.rotation.x += -swing;
    rig.parts.armL.mesh.rotation.x += -swing * 0.85;
  }
  const shooting = Date.now() < rig.shootUntil;
  const kick = shooting ? Math.min(1, (rig.shootUntil - Date.now()) / 180) : 0;
  if (opts.hunter) {
    rig.gun.visible = true;
    rig.parts.armR.mesh.rotation.x = 1.52 + kick * 0.28;
    rig.parts.armR.mesh.rotation.z = 0.1;
    rig.gun.rotation.set(-Math.PI / 2 - kick * 0.12, 0, 0);
    const flash = rig.muzzle.material as THREE.MeshBasicMaterial;
    flash.opacity = kick * 0.95;
    rig.muzzle.scale.setScalar(0.7 + kick * 1.8);
  } else {
    rig.gun.visible = false;
    rig.parts.armR.mesh.rotation.x += airborne ? -0.95 : swing * 0.85;
    const flash = rig.muzzle.material as THREE.MeshBasicMaterial;
    flash.opacity = 0;
  }
  const float = opts.ghost && !reducedMotion ? 0.22 + Math.sin(performance.now() * 0.003) * 0.08 : 0;
  rig.body.position.set(px * size.xz, py * size.y + float + bob + (airborne ? 0.05 : 0), pz * size.xz);
}

export function uvPaint(
  rig: CharacterRig,
  u: number,
  v: number,
  r: number,
  color: string,
  part: BodyPart,
): PaintBlob {
  const blob: PaintBlob = { x: u, y: 1 - v, r, c: color, part, tx: u, ty: 1 - v };
  applyPaint(rig, rig.fill, [...rig.blobs, blob]);
  return blob;
}

export function extendPaint(
  rig: CharacterRig,
  blobs: PaintBlob[],
  u: number,
  v: number,
  r: number,
  color: string,
  part: BodyPart,
  dragging: boolean,
  mirror = false,
): PaintBlob[] {
  const x = u;
  const y = 1 - v;
  const next = blobs.slice();
  const last = next[next.length - 1];
  const endX = last?.tx ?? last?.x ?? 0;
  const endY = last?.ty ?? last?.y ?? 0;
  const continues =
    dragging &&
    !!last &&
    last.part === part &&
    last.c === color &&
    last.r === r &&
    !!last.m === mirror &&
    // A hop of more than half the texture is the u seam, not a brush movement.
    Math.abs(endX - x) < 0.5 &&
    Math.hypot(endX - x, endY - y) < 0.45;
  if (continues && last) {
    // Keep the stroke as a polyline: extend the last segment only while the pointer
    // stays on its line; otherwise start a new segment from where the last one ended.
    const segX = endX - last.x;
    const segY = endY - last.y;
    const segLen = Math.hypot(segX, segY);
    const deviation = segLen < 0.004 ? 0 : Math.abs(segX * (y - last.y) - segY * (x - last.x)) / segLen;
    const forward = segLen < 0.004 || segX * (x - endX) + segY * (y - endY) >= 0;
    if (deviation < 0.006 && forward) {
      next[next.length - 1] = { ...last, tx: x, ty: y };
    } else {
      next.push({ x: endX, y: endY, r, c: color, part, tx: x, ty: y, ...(mirror && { m: true }) });
    }
  } else {
    next.push({ x, y, r, c: color, part, tx: x, ty: y, ...(mirror && { m: true }) });
  }
  applyPaint(rig, rig.fill, next);
  return next;
}

export function drawBodyPreview(
  ctx: CanvasRenderingContext2D,
  fill: string,
  blobs: PaintBlob[],
) {
  const { width: W, height: H } = ctx.canvas;
  ctx.clearRect(0, 0, W, H);
  const boxes: Record<BodyPart, { x: number; y: number; w: number; h: number }> = {
    head: { x: W * 0.38, y: H * 0.04, w: W * 0.24, h: H * 0.18 },
    torso: { x: W * 0.32, y: H * 0.24, w: W * 0.36, h: H * 0.34 },
    armL: { x: W * 0.08, y: H * 0.25, w: W * 0.2, h: H * 0.32 },
    armR: { x: W * 0.72, y: H * 0.25, w: W * 0.2, h: H * 0.32 },
    legL: { x: W * 0.32, y: H * 0.6, w: W * 0.16, h: H * 0.34 },
    legR: { x: W * 0.52, y: H * 0.6, w: W * 0.16, h: H * 0.34 },
  };
  for (const id of BODY_PARTS) {
    const box = boxes[id];
    ctx.fillStyle = fill || WHITE;
    ctx.fillRect(box.x, box.y, box.w, box.h);
    drawUndercoat(ctx, blobs, id, box.x, box.y, box.w, box.h);
    ctx.strokeStyle = "rgba(0,0,0,0.25)";
    ctx.strokeRect(box.x, box.y, box.w, box.h);
    for (const b of expandMirror(blobs)) {
      if ((b.part || "torso") !== id) continue;
      stampBlob(
        ctx,
        {
          ...b,
          x: box.x / W + (b.x * box.w) / W,
          y: box.y / H + (b.y * box.h) / H,
          tx: box.x / W + ((b.tx ?? b.x) * box.w) / W,
          ty: box.y / H + ((b.ty ?? b.y) * box.h) / H,
          r: (b.r * box.w) / W,
        },
        W,
        H,
      );
    }
  }
}
