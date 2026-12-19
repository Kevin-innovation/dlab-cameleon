import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { FOOTPRINT_EVERY_MS, FOOTPRINT_FADE_MS, GRAVITY, JUMP_SPEED, LOOK_SENS, PAINT_SPEED, PLAYER_SPEED, RUN_SPEED, SHOT_SPREAD_DEG, SNEAK_SPEED, TAG_RANGE, WHITE } from "../config";
import { BOX_COLLIDE_OUTSET, DOOR_OPEN_ANGLE, doorColliders, getMap, mapColliders } from "../maps";
import type { BodyPart, BoxDef, Collider, DoorDef, GameMap, PaintBlob, PlayerSnap, Pose, PropKind, RoomState } from "../types";
import { publicRoom } from "../gather";
import { isSearchRace, hiderAlive, isGhost, isHunter } from "../round";
import { BODY_PARTS, BODY_SCALE, effectiveBodySize, isCubePose, type BodySize } from "../types";
import { PAINT_GRID, quantizeRgb, type PartCells } from "../camouflage";
import { ceilingAt } from "../ceiling";
import {
  blocked,
  blockedByBoxes,
  probePenetration,
  probesBlocked,
  edgeMargin,
  headHit,
  landOn,
  moveWithSlide,
  nearestSurface,
  poseHeight,
  poseRadius,
  resolveStuck,
} from "./collision";
import {
  animateCharacter,
  applyBodySize,
  applyFinish,
  applyPaint,
  applyPose,
  createCharacter,
  setCharacterName,
  createViewGun,
  extendPaint,
  setGhostLook,
  setNameVisible,
  uvPaint,
  type CharacterRig,
  applyGloss,
  setGlossEnv,
} from "./character";
import { makePatternCanvas, rgbToHex } from "./textures";

/** Desktop quality ladder walked by adaptQuality(); the first entry is the default. */
const QUALITY_STEPS: { pixelRatio: number; shadows: boolean; roamingLights: number }[] = [
  { pixelRatio: 1.5, shadows: true, roamingLights: 3 },
  { pixelRatio: 1.25, shadows: true, roamingLights: 2 },
  { pixelRatio: 1, shadows: true, roamingLights: 1 },
  { pixelRatio: 1, shadows: false, roamingLights: 0 },
];
const QUALITY_SAMPLE_FRAMES = 45;
const ROAMING_LIGHTS = 3;
const KILL_FX_MS = 2400;
const KILL_DROPS = 28;
/** How far (surface distance) a wall may be for Space / the stick pose to snap onto it. */
const CLING_REACH = 0.7;
const QUALITY_SLOW_FRAME_MS = 20;
const SHADOW_REFRESH_EVERY = 2;
const LOW_SPEC_STORAGE_KEY = "camelon-low-spec";

function readLowSpecPreference() {
  try {
    return typeof window !== "undefined" && window.sessionStorage.getItem(LOW_SPEC_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

const LOCAL_PROP_MODELS: Partial<Record<PropKind, string>> = {
  sofa: "/models/lobby-sofa-cc0.glb",
  armchair: "/models/lobby-armchair-cc0.glb",
  coffeeTable: "/models/lobby-coffee-table-cc0.glb",
  floorLamp: "/models/floor-lamp-cc0.glb",
  plant: "/models/lobby-planter-cc0.glb",
};

export type WorldInput = {
  keys: Set<string>;
  paintOpen: boolean;
  tool: "brush" | "dropper" | "fill" | "pattern";
  color: string;
  brush: number;
};

export class GameWorld {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  raycaster = new THREE.Raycaster();
  private sightRay = new THREE.Raycaster();
  pointer = new THREE.Vector2();
  mapGroup = new THREE.Group();
  players = new Map<string, CharacterRig>();
  colliders: Collider[] = [];
  private baseColliders: Collider[] = [];
  private doorRigs: { def: DoorDef; pivot: THREE.Group; leaf: THREE.Mesh }[] = [];
  private doorPass = new Map<string, Map<string, { side: number; crossed: boolean }>>();
  map!: GameMap;
  yaw = 0;
  pitch = 0;
  localX = 4;
  localY = 0;
  localZ = 4;
  vy = 0;
  cling: {
    axis: "x" | "z";
    sign: number;
    plane: number;
    minA: number;
    maxA: number;
    maxY: number;
    box: Collider;
    /** Rendered triangles around the clung prop (world xyz), so the body hugs curves, not the collider box. */
    tris: Float32Array;
    /** Position along the rail (z for an x-facing surface, else x). */
    a: number;
    /** Facing of the body: the rendered surface normal where it touches. */
    yaw: number;
  } | null = null;
  /** Local player's body size; scales collision radius, height and camera eye height. */
  bodySize: BodySize = "normal";
  /** Top ground speed (m/s); GameView lowers it for hiders during the hunt. */
  moveCap = Infinity;
  /** Hunter the spectator camera is riding along with, if any. */
  private followId: string | null = null;
  private hideouts = new Map<string, PlayerSnap>();
  private reviewKey = "";
  reviewId = "";
  /** Space attached us to the wall; ignore it for detaching until released. */
  private clingSpaceLatch = false;
  private probeRay = new THREE.Ray();
  private envTexture: THREE.Texture;
  /** Last position verified free of colliders; used to undo a push-through. */
  private lastFreeX = 4;
  private lastFreeZ = 4;
  grounded = true;
  crouching = false;
  hunterTps = false;
  paintAngle = 0;
  paintPreview = false;
  watch = false;
  bodyYaw = 0;
  specX = 0;
  specY = 1.6;
  specZ = 0;
  specYaw = 0;
  specPitch = 0;
  sampleCanvases: { mesh: THREE.Mesh; canvas: HTMLCanvasElement }[] = [];
  camBlockers: THREE.Object3D[] = [];
  private remoteStuckSince = new Map<string, number>();
  private camSide = new THREE.Vector3();
  private camProbe = new THREE.Vector3();
  private euler = new THREE.Euler(0, 0, 0, "YXZ");
  private forward = new THREE.Vector3();
  private right = new THREE.Vector3();
  private wish = new THREE.Vector3();
  private camPos = new THREE.Vector3();
  private camEye = new THREE.Vector3();
  private camDir = new THREE.Vector3();
  private camRay = new THREE.Raycaster();
  private muzzleWorld = new THREE.Vector3();
  private tracers: { line: THREE.Line; until: number }[] = [];
  /** Hunter-only trail of moving hiders: pooled flat ovals, newest last. */
  private footprints: { mesh: THREE.Mesh; at: number }[] = [];
  private lastFootprintAt = new Map<string, number>();
  private footprintGeo = new THREE.CircleGeometry(0.13, 12).scale(0.75, 1.25, 1);
  private killFx: {
    group: THREE.Group;
    start: number;
    until: number;
    /** Paint droplets flung out of the caught body; each carries its own velocity. */
    drops: { mesh: THREE.Mesh; v: THREE.Vector3 }[];
    splat: THREE.Sprite;
  }[] = [];
  private shakeUntil = 0;
  private shakeAmp = 0;
  private seenTagAt = 0;
  private fpGun: THREE.Group;
  private fpMuzzle: THREE.Mesh;
  private fpKick = 0;
  private viewBob = 0;
  private reducedMotion = false;
  private isMobile = false;
  private lowSpec = false;
  private textureLoader = new THREE.TextureLoader();
  private imageTextures = new Map<string, THREE.Texture>();
  private modelLoader = new GLTFLoader();
  private modelTemplates = new Map<string, Promise<THREE.Group>>();
  private modelLoadQueue: (() => Promise<void>)[] = [];
  private activeModelLoads = 0;
  private mapLoadSeq = 0;
  private modelStats = { pending: 0, loaded: 0, failed: 0 };
  private roamingLights: { point: THREE.PointLight; index: number }[] = [];
  private fixtureLights: { x: number; y: number; z: number; color: string; intensity: number; distance: number }[] = [];
  private doorStateKey = "\0";
  private roamClock = 0;
  /** Rolling average frame time from the last quality window, for the ?stats overlay. */
  private lastAverageMs = 0;
  /** Adaptive quality: index into QUALITY_STEPS, only ever stepped down when frames run long. */
  private qualityStep = 0;
  private frameClock = 0;
  private frameAccum = 0;
  private frameCount = 0;
  private shadowFrame = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.isMobile = window.matchMedia("(max-width: 767px), (pointer: coarse) and (hover: none)").matches;
    const nav = navigator as Navigator & { deviceMemory?: number };
    const deviceMemory = Number(nav.deviceMemory);
    const cores = Number(nav.hardwareConcurrency);
    this.lowSpec =
      readLowSpecPreference() ||
      this.isMobile ||
      (Number.isFinite(deviceMemory) && deviceMemory > 0 && deviceMemory <= 4) ||
      (Number.isFinite(cores) && cores > 0 && cores <= 4);
    const dpr = window.devicePixelRatio || 1;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      // MSAA on top of a ≥1.5 device pixel ratio is nearly invisible and costs a lot of fill.
      antialias: !this.lowSpec && dpr < 1.5,
      alpha: false,
      powerPreference: this.lowSpec ? "low-power" : "high-performance",
    });
    // iPhones often report a 2–3x device pixel ratio. Rendering the full
    // framebuffer at that density makes the WebGL tab far more likely to be
    // evicted when the map, furniture, and player paint textures are loaded.
    this.renderer.setPixelRatio(Math.min(this.lowSpec ? 1 : QUALITY_STEPS[0].pixelRatio, dpr));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.shadowMap.enabled = !this.lowSpec;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Static geometry dominates the shadow pass; refreshing it every other frame is invisible and halves its cost.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.qualityStep = this.lowSpec ? QUALITY_STEPS.length - 1 : 0;

    this.scene = new THREE.Scene();
    // A studio reflection so gloss vs matte (the finish players match) reads on screen. Only glossy
    // materials take it (applyGloss): a uniform env fill would lift the dark rooms hiders rely on.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    setGlossEnv(this.envTexture);
    pmrem.dispose();
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.08, 700);
    this.camera.rotation.order = "YXZ";
    const view = createViewGun();
    this.fpGun = view.gun;
    this.fpMuzzle = view.muzzle;
    this.fpGun.visible = false;
    this.camera.add(this.fpGun);
    this.scene.add(this.camera);
    this.scene.add(this.mapGroup);
    this.resize();
  }

  resize() {
    const canvas = this.renderer.domElement;
    const w = Math.max(1, canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, canvas.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  assetStatus() {
    return { ...this.modelStats };
  }

  loadMap(id: string) {
    const map = getMap(id);
    const loadSeq = ++this.mapLoadSeq;
    this.map = map;
    this.modelStats = { pending: 0, loaded: 0, failed: 0 };
    this.sampleCanvases = [];
    this.camBlockers = [];
    while (this.mapGroup.children.length) {
      const ch = this.mapGroup.children[0];
      this.mapGroup.remove(ch);
      disposeObject(ch);
    }

    this.scene.background = new THREE.Color(map.sky ? map.sky.horizon : map.fog);
    this.scene.fog = new THREE.FogExp2(map.sky ? map.sky.horizon : map.fog, map.kind === "outdoor" ? 0.0035 : 0.0072);
    this.cling = null;
    this.grounded = true;
    this.doorPass.clear();
    this.doorStateKey = "\0";

    const preset = LIGHTING_PRESETS[map.lighting ?? "day"];
    const hemi = new THREE.HemisphereLight(preset.skyColor, preset.groundColor, preset.hemi);
    const sun = new THREE.DirectionalLight(map.sky?.sun.color ?? preset.sunColor, map.sky?.sun.intensity ?? preset.sun);
    // Aim the sun at the arena centre and size its shadow frustum to the map so
    // larger (harder) arenas keep shadows in every corner.
    const half = Math.max(map.w, map.d) * 0.5 + 4;
    if (map.sky) {
      const az = map.sky.sun.azimuth;
      const el = map.sky.sun.elevation;
      const reach = half * 1.6;
      sun.position.set(map.w / 2 + Math.cos(az) * Math.cos(el) * reach, Math.sin(el) * reach, map.d / 2 + Math.sin(az) * Math.cos(el) * reach);
    } else {
      sun.position.set(map.w / 2 + 8, 14 + half * 0.4, map.d / 2 + 6);
    }
    sun.target.position.set(map.w / 2, 0, map.d / 2);
    this.mapGroup.add(sun.target);
    sun.castShadow = !this.lowSpec;
    const shadowMapSize = this.lowSpec ? 256 : 1024;
    sun.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 40 + half * 2;
    sun.shadow.camera.left = -half;
    sun.shadow.camera.right = half;
    sun.shadow.camera.top = half;
    sun.shadow.camera.bottom = -half;
    this.mapGroup.add(hemi, sun);

    const accentColor = map.id === "sewer" ? "#65c8ba" : map.id === "backrooms" ? "#fff0a3" : "#ffd1a1";
    // One fill light per map; per-room light comes from the roaming fixture lights below.
    const accentPoints = [{ x: map.w * 0.5, z: map.d * 0.42 }];
    for (const point of accentPoints) {
      const accent = new THREE.PointLight(accentColor, this.lowSpec ? 0.28 : this.isMobile ? 0.42 : 0.72, Math.max(map.w, map.d) * 0.62, 2);
      accent.position.set(point.x, map.ceiling * 0.68, point.z);
      this.mapGroup.add(accent);
    }

    const floorTex = map.floorTexture
      ? this.loadImageTexture(map.floorTexture, map.w / 4, map.d / 4)
      : canvasTexture(
          makePatternCanvas(map.floorPattern ?? "wood", map.floor, [map.floor, map.floorPattern ? map.floor : "#b08950"], 11, this.lowSpec ? 128 : this.isMobile ? 256 : 512),
          this.lowSpec ? 1 : this.isMobile ? 1 : 8,
        );
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(map.w, map.d),
      new THREE.MeshStandardMaterial({ map: floorTex, color: map.floor, roughness: 0.88 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(map.w / 2, 0, map.d / 2);
    floor.receiveShadow = true;
    floor.userData.color = map.floor;
    this.mapGroup.add(floor);
    this.camBlockers.push(floor);

    const kind = map.kind ?? "indoor";
    if (kind === "outdoor") {
      this.mapGroup.add(makeSkyDome(map, Math.max(map.w, map.d) * 3));
      // The world does not stop at the fence: a wide ground sheet and a ring of
      // tree silhouettes give the low perimeter something to look out onto.
      const far = Math.max(map.w, map.d) * 2.5;
      const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(far * 2, far * 2),
        new THREE.MeshStandardMaterial({ color: new THREE.Color(map.floor).multiplyScalar(0.82), roughness: 1 }),
      );
      ground.rotation.x = -Math.PI / 2;
      ground.position.set(map.w / 2, -0.03, map.d / 2);
      ground.receiveShadow = true;
      this.mapGroup.add(ground);
      this.mapGroup.add(makeTreeLine(map, this.lowSpec ? 8 : this.isMobile ? 14 : 28));
    } else if (!map.rooms?.length) {
      // Legacy maps without room definitions: one ceiling sheet. It sits above the
      // lights, so give it an emissive floor so it never renders as a black void.
      const ceilColor = map.ceilingColor ?? "#d9cbb8";
      const ceil = new THREE.Mesh(
        new THREE.PlaneGeometry(map.w, map.d),
        new THREE.MeshStandardMaterial({
          color: ceilColor,
          emissive: ceilColor,
          emissiveIntensity: 0.32,
          roughness: 1,
          side: THREE.DoubleSide,
        }),
      );
      ceil.rotation.x = Math.PI / 2;
      ceil.position.set(map.w / 2, map.ceiling, map.d / 2);
      this.mapGroup.add(ceil);
      this.camBlockers.push(ceil);
    }

    const batches = new Map<string, StaticBatch>();
    const staticProps: { object: THREE.Object3D; blocker: boolean }[] = [];
    // Keep the authored GLB furniture as hero props while the remaining furniture uses
    // the cheaper procedural silhouette. This caps shader/material draw calls on large maps.
    const modelBudget = this.lowSpec ? 0 : this.isMobile ? 0 : this.qualityStep >= 2 ? 6 : 12;
    let modelCount = 0;
    for (const b of map.boxes) {
      if (b.prop) {
        const modelUrl = modelCount < modelBudget ? b.modelUrl ?? LOCAL_PROP_MODELS[b.prop] : undefined;
        if (modelUrl) {
          modelCount += 1;
          // Placeholder until the glTF arrives; the model replaces it and is flattened then.
          const prop = flattenStatic(this.createPropVisual(b));
          this.mapGroup.add(prop);
          if (b.collide || b.h >= 0.28) this.addMeshBlockers(prop);
          this.modelStats.pending += 1;
          this.queuePropModel(b, prop, modelUrl, loadSeq);
        } else {
          // Purely procedural props are static for the map's lifetime: batch them map-wide.
          staticProps.push({ object: this.createPropVisual(b), blocker: Boolean(b.collide || b.h >= 0.28) });
        }
        continue;
      }
      const isPipe = b.pattern === "pipes";
      const geo = isPipe
        ? new THREE.CylinderGeometry(
            Math.min(b.h, b.w, b.d) * 0.46,
            Math.min(b.h, b.w, b.d) * 0.46,
            Math.max(b.w, b.d),
            16,
          )
        : b.shape === "cylinder"
          ? new THREE.CylinderGeometry(Math.min(b.w, b.d) / 2, Math.min(b.w, b.d) / 2, b.h, 12)
          : b.shape === "sphere"
            ? new THREE.SphereGeometry(Math.min(b.w, b.h, b.d) / 2, 16, 10)
            : b.collide && !b.role && b.w > 0.25 && b.h > 0.25 && b.d > 0.25
              ? new RoundedBoxGeometry(
                  b.w,
                  b.h,
                  b.d,
                  2,
                  Math.min(0.08, b.w / 4, b.h / 4, b.d / 4),
                )
              : new THREE.BoxGeometry(b.w, b.h, b.d);
      const key = materialKey(b) + (geo.index ? "|indexed" : "|flat");
      let batch = batches.get(key);
      if (!batch) {
        let mat: THREE.MeshStandardMaterial;
        let cnv: HTMLCanvasElement | null = null;
        if (b.texture) {
          const tex = this.loadImageTexture(b.texture, Math.max(1, b.w / 3), Math.max(1, b.h / 3));
          mat = new THREE.MeshStandardMaterial({ map: tex, color: b.color, roughness: 0.84 });
        } else if (b.pattern && b.pattern !== "solid") {
          // One canvas per material key (not per box) so equal surfaces share a texture and a draw call.
          cnv = makePatternCanvas(b.pattern, b.color, b.colors, 7, this.lowSpec ? 96 : this.isMobile ? 128 : 256);
          const tex = canvasTexture(cnv, this.lowSpec ? 1 : this.isMobile ? 1 : 8);
          mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.78 });
        } else {
          mat = new THREE.MeshStandardMaterial({ color: b.color, roughness: 0.78 });
        }
        applyRoleMaterial(mat, b);
        batch = { mat, cnv, geoms: [], color: b.color, texture: b.texture, role: b.role, blocker: false, castShadow: false };
        batches.set(key, batch);
      }
      // Bake the box transform into its geometry so the whole batch is one static mesh.
      const placed = geo;
      if (isPipe) {
        if (b.w >= b.d) placed.rotateZ(Math.PI / 2);
        else placed.rotateX(Math.PI / 2);
      } else if (b.rotation) {
        placed.rotateY(b.rotation);
      }
      placed.translate(b.x, b.y, b.z);
      batch.geoms.push(placed);
      const structural = b.role === "ceiling" || b.role === "fixture" || b.role === "glass";
      if (!structural) batch.castShadow = true;
      if (b.role !== "fixture" && (b.collide || b.h >= 0.28)) batch.blocker = true;
    }

    if (staticProps.length) {
      const holder = new THREE.Group();
      for (const entry of staticProps) holder.add(entry.object);
      const flat = flattenStatic(holder);
      this.mapGroup.add(flat);
      if (staticProps.some((entry) => entry.blocker)) this.addMeshBlockers(flat);
    }

    for (const batch of batches.values()) {
      const merged = mergeGeometries(batch.geoms, false);
      for (const geom of batch.geoms) geom.dispose();
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, batch.mat);
      mesh.castShadow = !this.lowSpec && batch.castShadow;
      mesh.receiveShadow = batch.role !== "fixture";
      mesh.userData.color = batch.color;
      if (batch.texture) mesh.userData.texture = batch.texture;
      if (batch.cnv) {
        mesh.userData.canvas = batch.cnv;
        this.sampleCanvases.push({ mesh, canvas: batch.cnv });
      }
      this.mapGroup.add(mesh);
      if (batch.blocker) this.camBlockers.push(mesh);
    }

    // Room lights: every fixture glows (emissive), but only ROAMING_LIGHTS real point lights
    // exist; they follow the player to the nearest fixtures so the light count (and the
    // shader cost of each lit fragment) stays constant however many rooms a map has.
    this.roamingLights = [];
    this.fixtureLights = map.lights ?? [];
    const lightBudget = this.lowSpec ? 0 : Math.min(ROAMING_LIGHTS, this.fixtureLights.length);
    for (let i = 0; i < lightBudget; i++) {
      const light = this.fixtureLights[i];
      const point = new THREE.PointLight(light.color, light.intensity, light.distance, 1.2);
      point.position.set(light.x, light.y, light.z);
      this.mapGroup.add(point);
      this.roamingLights.push({ point, index: i });
    }
    this.applyRoamingLightBudget(QUALITY_STEPS[this.qualityStep].roamingLights);

    this.doorRigs = [];
    for (const def of map.doors ?? []) {
      const rig = makeDoor(def);
      this.mapGroup.add(rig.pivot);
      this.camBlockers.push(rig.leaf);
      this.doorRigs.push({ def, pivot: rig.pivot, leaf: rig.leaf });
    }
    this.baseColliders = mapColliders(map);
    this.syncDoors({});
    this.mapGroup.traverse(applyGloss);
  }

  private loadImageTexture(path: string, repeatX = 1, repeatY = 1) {
    const webpPath = path.replace(/\.png$/i, ".webp");
    const key = `${webpPath}|${repeatX.toFixed(2)}|${repeatY.toFixed(2)}`;
    let texture = this.imageTextures.get(key);
    if (!texture) {
      texture = this.textureLoader.load(webpPath, undefined, undefined, () => {
        // Keep older Safari/WebGL implementations compatible with the original PNG.
        if (webpPath === path) return;
        this.textureLoader.load(path, (fallback) => {
          texture!.image = fallback.image;
          texture!.needsUpdate = true;
        });
      });
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(repeatX, repeatY);
      texture.anisotropy = Math.min(this.lowSpec ? 1 : this.isMobile ? 2 : 8, this.renderer.capabilities.getMaxAnisotropy());
      this.imageTextures.set(key, texture);
    }
    return texture;
  }

  private propMaterial(def: BoxDef, color = def.color, roughness = 0.78) {
    const material = new THREE.MeshStandardMaterial({
      color,
      roughness,
      metalness: 0.03,
    });
    if (def.texture) material.map = this.loadImageTexture(def.texture, Math.max(1, def.w / 2.5), Math.max(1, def.h / 1.4));
    return material;
  }

  private createPropVisual(def: BoxDef) {
    const group = new THREE.Group();
    group.position.set(def.x, def.y, def.z);
    group.rotation.y = def.rotation ?? 0;
    const w = Math.max(0.12, def.w);
    const h = Math.max(0.12, def.h);
    const d = Math.max(0.12, def.d);
    const soft = (color = def.color, roughness = 0.82) => this.propMaterial(def, color, roughness);
    const wood = (color = "#6d4428") => this.propMaterial({ ...def, texture: undefined }, color, 0.58);
    const metal = (color = "#2d3434") => {
      const material = this.propMaterial({ ...def, texture: undefined }, color, 0.32);
      material.metalness = 0.72;
      return material;
    };
    const leaf = (color = "#2c6e4a") => this.propMaterial({ ...def, texture: undefined }, color, 0.9);
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.castShadow = !this.lowSpec;
      mesh.receiveShadow = true;
      mesh.userData.color = material instanceof THREE.MeshStandardMaterial ? "#" + material.color.getHexString() : def.color;
      mesh.userData.prop = def.prop;
      group.add(mesh);
      return mesh;
    };
    const rounded = (width: number, height: number, depth: number, radius: number, material: THREE.Material, x = 0, y = 0, z = 0) =>
      add(
        new RoundedBoxGeometry(
          Math.max(0.04, width),
          Math.max(0.04, height),
          Math.max(0.04, depth),
          2,
          Math.min(radius, width / 2, height / 2, depth / 2),
        ),
        material,
        x,
        y,
        z,
      );

    switch (def.prop as PropKind) {
      case "sofa": {
        const baseH = Math.min(0.34, h * 0.34);
        const armW = Math.min(0.28, w * 0.16);
        const cushionH = Math.min(0.2, h * 0.2);
        rounded(w * 0.94, baseH, d * 0.86, 0.1, soft(), 0, -h * 0.23, 0);
        rounded(armW, h * 0.62, d * 0.88, 0.1, soft(), -w * 0.42, 0.01, 0);
        rounded(armW, h * 0.62, d * 0.88, 0.1, soft(), w * 0.42, 0.01, 0);
        rounded(w * 0.84, h * 0.56, d * 0.2, 0.09, soft(), 0, h * 0.17, -d * 0.31);
        const gap = Math.min(0.06, w * 0.03);
        const cushionW = (w * 0.78 - gap) / 2;
        rounded(cushionW, cushionH, d * 0.62, 0.07, soft(), -(cushionW + gap) / 2, -h * 0.02, d * 0.05);
        rounded(cushionW, cushionH, d * 0.62, 0.07, soft(), (cushionW + gap) / 2, -h * 0.02, d * 0.05);
        const leg = new THREE.CylinderGeometry(0.045, 0.055, Math.min(0.16, h * 0.16), 8);
        for (const x of [-w * 0.35, w * 0.35]) for (const z of [-d * 0.28, d * 0.28]) add(leg.clone(), wood("#3b251a"), x, -h * 0.42, z);
        break;
      }
      case "armchair": {
        const armW = Math.min(0.24, w * 0.18);
        rounded(w * 0.92, h * 0.34, d * 0.86, 0.1, soft(), 0, -h * 0.23, 0);
        rounded(armW, h * 0.64, d * 0.9, 0.1, soft(), -w * 0.38, 0.01, 0);
        rounded(armW, h * 0.64, d * 0.9, 0.1, soft(), w * 0.38, 0.01, 0);
        rounded(w * 0.7, h * 0.54, d * 0.2, 0.08, soft(), 0, h * 0.17, -d * 0.31);
        rounded(w * 0.62, h * 0.2, d * 0.58, 0.07, soft(), 0, -h * 0.02, d * 0.04);
        const leg = new THREE.CylinderGeometry(0.04, 0.05, Math.min(0.16, h * 0.16), 8);
        for (const x of [-w * 0.3, w * 0.3]) for (const z of [-d * 0.27, d * 0.27]) add(leg.clone(), wood("#3b251a"), x, -h * 0.42, z);
        break;
      }
      case "coffeeTable": {
        const topH = Math.min(0.16, h * 0.24);
        rounded(w * 0.92, topH, d * 0.88, 0.07, wood(def.color), 0, h * 0.2, 0);
        const legH = Math.max(0.12, h * 0.62);
        const leg = new THREE.CylinderGeometry(Math.min(0.07, w * 0.05), Math.min(0.085, w * 0.06), legH, 8);
        for (const x of [-w * 0.35, w * 0.35]) for (const z of [-d * 0.3, d * 0.3]) add(leg.clone(), wood("#4b2d1b"), x, -h * 0.12, z);
        rounded(w * 0.65, 0.07, d * 0.52, 0.025, wood("#815533"), 0, -h * 0.16, 0);
        break;
      }
      case "chair": {
        rounded(w * 0.78, Math.min(0.16, h * 0.2), d * 0.78, 0.06, soft(), 0, h * 0.05, 0.03);
        rounded(w * 0.68, h * 0.62, Math.min(0.18, d * 0.2), 0.06, soft(), 0, h * 0.29, -d * 0.29);
        const legH = Math.max(0.12, h * 0.58);
        const leg = new THREE.CylinderGeometry(0.035, 0.045, legH, 8);
        for (const x of [-w * 0.27, w * 0.27]) for (const z of [-d * 0.25, d * 0.25]) add(leg.clone(), wood("#4b2d1b"), x, -h * 0.21, z);
        break;
      }
      case "plant": {
        const potR = Math.min(w, d) * 0.28;
        add(new THREE.CylinderGeometry(potR * 0.82, potR, Math.max(0.16, h * 0.3), 12), soft("#9a5336"), 0, -h * 0.29, 0);
        add(new THREE.CylinderGeometry(potR * 0.16, potR * 0.2, h * 0.34, 8), wood("#4c321d"), 0, -h * 0.02, 0);
        const canopy = [
          [0, h * 0.25, 0, 0.65],
          [-w * 0.2, h * 0.12, d * 0.08, 0.52],
          [w * 0.2, h * 0.1, -d * 0.04, 0.5],
        ] as const;
        canopy.forEach(([x, y, z, scale], index) => {
          const mesh = add(new THREE.SphereGeometry(0.5, 12, 8), leaf(index === 1 ? "#3f8250" : def.colors?.[0] ?? "#2c6e4a"), x, y, z);
          mesh.scale.set(w * scale, h * scale, d * scale);
        });
        break;
      }
      case "floorLamp": {
        const baseR = Math.min(w, d) * 0.42;
        add(new THREE.CylinderGeometry(baseR, baseR * 1.15, Math.max(0.08, h * 0.08), 16), metal("#5c5143"), 0, -h * 0.42, 0);
        add(new THREE.CylinderGeometry(0.035, 0.05, h * 0.66, 10), metal("#9c8d72"), 0, -h * 0.05, 0);
        add(new THREE.CylinderGeometry(w * 0.38, w * 0.52, h * 0.26, 16, 1, true), soft("#e7d5a5", 0.65), 0, h * 0.32, 0);
        add(new THREE.SphereGeometry(w * 0.16, 12, 8), new THREE.MeshBasicMaterial({ color: "#ffe8a6" }), 0, h * 0.3, 0);
        break;
      }
      case "painting": {
        const frame = wood("#6f4425");
        rounded(w, h, Math.max(0.055, d), 0.045, frame);
        rounded(w * 0.84, h * 0.78, Math.max(0.025, d * 0.65), 0.02, soft(def.colors?.[0] ?? def.color, 0.9), 0, 0, d * 0.55);
        rounded(w * 0.58, h * 0.08, Math.max(0.028, d * 0.72), 0.012, soft(def.colors?.[1] ?? "#e6c15a", 0.9), 0, h * 0.16, d * 0.57);
        break;
      }
      case "washer": {
        rounded(w, h, d, 0.09, soft(def.color, 0.46));
        rounded(w * 0.9, 0.34, 0.08, 0.035, metal("#33475a"), 0, h * 0.36, d / 2);
        rounded(0.53, 0.16, 0.06, 0.02, soft("#66e5c2"), -0.42, h * 0.36, d / 2 + 0.05);
        add(new THREE.TorusGeometry(0.61, 0.085, 8, 32), metal("#b6c7d1"), 0, -0.18, d / 2 + 0.025);
        add(new THREE.CylinderGeometry(0.56, 0.56, 0.055, 32), soft("#1e3949", 0.15), 0, -0.18, d / 2 + 0.02).rotation.x = Math.PI / 2;
        for (const x of [0.22, 0.55]) add(new THREE.CylinderGeometry(0.105, 0.105, 0.12, 12), soft("#f6bc77"), x, h * 0.36, d / 2 + 0.06).rotation.x = Math.PI / 2;
        break;
      }
      case "barrel": {
        const radius = Math.min(w, d) * 0.46;
        add(new THREE.CylinderGeometry(radius, radius * 1.04, h * 0.88, 14), soft(def.color, 0.64), 0, 0, 0);
        const hoop = new THREE.TorusGeometry(radius * 1.01, Math.max(0.025, radius * 0.055), 6, 14);
        for (const y of [-h * 0.25, h * 0.25]) add(hoop.clone(), metal("#302d29"), 0, y, 0).rotation.x = Math.PI / 2;
        break;
      }
      case "bookshelf": {
        const sideW = Math.min(0.12, w * 0.07);
        const backD = Math.min(0.1, d * 0.18);
        rounded(sideW, h, d, 0.025, wood(def.color), -w * 0.43, 0, 0);
        rounded(sideW, h, d, 0.025, wood(def.color), w * 0.43, 0, 0);
        rounded(w * 0.9, Math.min(0.12, h * 0.06), d, 0.025, wood(def.color), 0, -h * 0.45, 0);
        rounded(w * 0.9, Math.min(0.12, h * 0.06), d, 0.025, wood(def.color), 0, h * 0.45, 0);
        rounded(w * 0.82, h * 0.92, backD, 0.02, wood("#4b2d1b"), 0, 0, -d * 0.38);
        const colors = def.colors ?? ["#c0392b", "#2980b9", "#27ae60", "#f1c40f"];
        const rows = 3;
        for (let row = 0; row < rows; row++) {
          const shelfY = -h * 0.31 + row * h * 0.3;
          rounded(w * 0.86, 0.06, d * 0.9, 0.015, wood("#5a351e"), 0, shelfY - h * 0.1, 0);
          const bookW = w * 0.12;
          for (let col = 0; col < 6; col++) {
            const bookH = h * (0.17 + ((col + row) % 3) * 0.035);
            rounded(bookW, bookH, d * 0.5, 0.018, soft(colors[(col + row) % colors.length], 0.86), -w * 0.33 + col * w * 0.13, shelfY + bookH * 0.45, d * 0.08);
          }
        }
        break;
      }
      default:
        rounded(w, h, d, Math.min(0.08, w * 0.1, h * 0.1, d * 0.1), soft());
    }
    return group;
  }

  private addMeshBlockers(object: THREE.Object3D) {
    object.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) this.camBlockers.push(child);
    });
  }

  private removeMeshBlockers(object: THREE.Object3D) {
    const meshes = new Set<THREE.Object3D>();
    object.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) meshes.add(child);
    });
    this.camBlockers = this.camBlockers.filter((blocker) => !meshes.has(blocker));
  }

  private getModelTemplate(url: string) {
    const cached = this.modelTemplates.get(url);
    if (cached) return cached;
    const promise = this.modelLoader.loadAsync(url).then((gltf) => gltf.scene);
    this.modelTemplates.set(url, promise);
    return promise;
  }

  /** Keep decoding bounded so a map entry cannot saturate the main thread with GLB work. */
  private queuePropModel(def: BoxDef, fallback: THREE.Group, url: string, loadSeq: number) {
    this.modelLoadQueue.push(() => this.loadPropModel(def, fallback, url, loadSeq));
    this.pumpModelQueue();
  }

  private pumpModelQueue() {
    while (this.activeModelLoads < 4 && this.modelLoadQueue.length > 0) {
      const load = this.modelLoadQueue.shift()!;
      this.activeModelLoads += 1;
      void load().finally(() => {
        this.activeModelLoads -= 1;
        this.pumpModelQueue();
      });
    }
  }

  private async loadPropModel(def: BoxDef, fallback: THREE.Group, url: string, loadSeq: number) {
    try {
      const template = await this.getModelTemplate(url);
      if (loadSeq !== this.mapLoadSeq) return;
      const model = cloneStaticModel(template);
      model.rotation.y = def.rotation ?? 0;
      model.updateMatrixWorld(true);
      const sourceBox = new THREE.Box3().setFromObject(model);
      const sourceSize = sourceBox.getSize(new THREE.Vector3());
      // Fit the footprint so the visual matches the collider; height only caps runaway proportions.
      const footprint = Math.min(def.w / Math.max(0.001, sourceSize.x), def.d / Math.max(0.001, sourceSize.z));
      const heightCap = (def.h * 1.35) / Math.max(0.001, sourceSize.y);
      const scale = Math.min(footprint, heightCap);
      model.scale.setScalar(Math.max(0.001, scale));
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model);
      const center = box.getCenter(new THREE.Vector3());
      model.position.set(
        def.x - center.x,
        def.y - def.h / 2 - box.min.y,
        def.z - center.z,
      );
      model.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.castShadow = !this.lowSpec;
        mesh.receiveShadow = true;
        const firstMaterial = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        const materialColor = firstMaterial && "color" in firstMaterial
          ? (firstMaterial as THREE.MeshStandardMaterial).color.getHexString()
          : undefined;
        mesh.userData.color = materialColor ? `#${materialColor}` : def.color;
        mesh.userData.prop = def.prop;
        mesh.userData.modelUrl = url;
      });
      const parent = fallback.parent;
      if (!parent) {
        disposeObject(model);
        this.modelStats.pending = Math.max(0, this.modelStats.pending - 1);
        return;
      }
      // Keep the procedural silhouette as a far-distance LOD. It preserves the prop's
      // gameplay footprint while avoiding every GLB sub-mesh when the camera is across a room.
      const lod = new THREE.LOD();
      lod.position.set(def.x, def.y, def.z);
      // flattenStatic bakes the fallback's original world transform into its vertices;
      // move both children into the LOD's local space before reparenting them.
      fallback.position.set(-def.x, -def.y, -def.z);
      model.position.sub(lod.position);
      parent.add(lod);
      lod.addLevel(fallback, Math.max(10, Math.max(def.w, def.d) * 4.5));
      model.traverse(applyGloss);
      parent.add(model);
      lod.addLevel(model, 0);
      this.removeMeshBlockers(fallback);
      if (def.collide || def.h >= 0.28) this.addMeshBlockers(model);
      this.modelStats.pending = Math.max(0, this.modelStats.pending - 1);
      this.modelStats.loaded += 1;
    } catch (error) {
      // The procedural prop remains visible when an optional model cannot load.
      console.warn("[world] prop model failed", url, error);
      if (loadSeq === this.mapLoadSeq) {
        this.modelStats.pending = Math.max(0, this.modelStats.pending - 1);
        this.modelStats.failed += 1;
      }
    }
  }

  syncDoors(open: Record<string, boolean>) {
    const key = this.doorRigs.map((d) => (open[d.def.id] ? d.def.id : "")).join("|");
    if (key === this.doorStateKey) return;
    this.doorStateKey = key;
    for (const d of this.doorRigs) {
      d.pivot.rotation.y = open[d.def.id] ? DOOR_OPEN_ANGLE : 0;
    }
    this.colliders = [
      ...this.baseColliders,
      ...this.doorRigs.flatMap((d) => doorColliders(d.def, !!open[d.def.id])),
    ];
    if (this.map && !this.cling) {
      const r = 0.3;
      const freed = resolveStuck(
        this.localX,
        this.localZ,
        r,
        this.colliders,
        { w: this.map.w, d: this.map.d },
        this.localY,
        this.localY + 1.7,
      );
      this.localX = freed.x;
      this.localZ = freed.z;
    }
  }

  nearDoor() {
    let best: { id: string; dist: number } | null = null;
    for (const d of this.doorRigs) {
      const dist = Math.hypot(this.localX - d.def.x, this.localZ - d.def.z);
      if (dist < 2.6 && (!best || dist < best.dist)) best = { id: d.def.id, dist };
    }
    return best?.id ?? null;
  }

  doorsToClose(open: Record<string, boolean>, people: { id: string; x: number; z: number }[]) {
    const close: string[] = [];
    for (const d of this.doorRigs) {
      const id = d.def.id;
      let rec = this.doorPass.get(id);
      if (!rec) {
        rec = new Map();
        this.doorPass.set(id, rec);
      }
      if (!open[id]) {
        rec.clear();
        continue;
      }
      for (const p of people) {
        const along = d.def.along === "x" ? p.x - d.def.x : p.z - d.def.z;
        const thru = d.def.along === "x" ? p.z - d.def.z : p.x - d.def.x;
        const inLane = Math.abs(along) <= d.def.w / 2 + 1.15;
        if (Math.hypot(p.x - d.def.x, p.z - d.def.z) > 4.2) continue;
        const side = Math.abs(thru) < 0.08 ? 0 : thru > 0 ? 1 : -1;
        let st = rec.get(p.id);
        if (!st) {
          st = { side, crossed: false };
          rec.set(p.id, st);
        }
        if (inLane && st.side !== 0 && side !== 0 && side !== st.side) st.crossed = true;
        if (side !== 0) st.side = side;
        if (st.crossed && Math.abs(thru) > 0.68) close.push(id);
      }
    }
    return [...new Set(close)];
  }

  /** Player-adjustable look sensitivity multiplier (settings menu), 0.4‥2. */
  lookScale = 1;

  lookDelta(dx: number, dy: number) {
    const lim = Math.PI / 2 - 0.04;
    const LOOK = LOOK_SENS * this.lookScale;
    if (this.watch) {
      this.specYaw -= dx * LOOK;
      this.specPitch = Math.max(-lim, Math.min(lim, this.specPitch - dy * LOOK));
      return;
    }
    if (!this.cling) this.yaw -= dx * LOOK;
    const pitchLim = this.cling ? Math.PI / 5 : lim;
    this.pitch = Math.max(-pitchLim, Math.min(pitchLim, this.pitch - dy * LOOK));
  }

  /** Spectator shortcut: cycle the free camera onto each hunter's shoulder. */
  cycleFollow(hunterIds: string[]) {
    if (!this.watch || hunterIds.length === 0) return;
    const idx = this.followId ? hunterIds.indexOf(this.followId) : -1;
    this.followId = idx + 1 < hunterIds.length ? hunterIds[idx + 1] : idx === -1 ? hunterIds[0] : null;
  }

  toggleWatch() {
    if (this.watch) {
      this.watch = false;
      this.followId = null;
      this.yaw = this.bodyYaw;
      this.camera.up.set(0, 1, 0);
      return false;
    }
    this.watch = true;
    this.camera.up.set(0, 1, 0);
    this.pitch = 0;
    const faceYaw = this.cling ? this.cling.yaw : this.yaw;
    const nx = Math.sin(faceYaw);
    const nz = Math.cos(faceYaw);
    this.bodyYaw = faceYaw;
    this.specYaw = faceYaw;
    this.specPitch = 0;
    this.specX = this.localX + nx * 3.1;
    this.specZ = this.localZ + nz * 3.1;
    this.specY = Math.max(1.2, Math.min(this.map.ceiling - 0.55, this.localY + 1.5));
    this.specX = Math.max(1.2, Math.min(this.map.w - 1.2, this.specX));
    this.specZ = Math.max(1.2, Math.min(this.map.d - 1.2, this.specZ));
    return true;
  }

  private clingFeetMax(boxMaxY: number) {
    return Math.max(0, Math.min(boxMaxY - 0.4, this.map.ceiling - 2.15));
  }

  exitWatch() {
    this.followId = null;
    if (!this.watch) return;
    this.watch = false;
    this.yaw = this.bodyYaw;
  }

  clinging() {
    return this.cling !== null;
  }

  /** Surface finish (roughness 0..1) of the wall the player clings to, or null. */
  clingRoughness(): number | null {
    const cling = this.cling;
    if (!cling) return null;
    const origin = new THREE.Vector3(this.localX, this.localY + 1, this.localZ);
    const dir = new THREE.Vector3(cling.axis === "x" ? -cling.sign : 0, 0, cling.axis === "z" ? -cling.sign : 0);
    const ray = new THREE.Raycaster(origin, dir, 0, 1);
    const hit = ray.intersectObjects(this.mapGroup.children, true)[0];
    const mesh = hit?.object as THREE.Mesh | undefined;
    const mat = (Array.isArray(mesh?.material) ? mesh?.material[0] : mesh?.material) as THREE.MeshStandardMaterial | undefined;
    return typeof mat?.roughness === "number" ? Math.max(0, Math.min(1, mat.roughness)) : null;
  }

  toggleHunterView() {
    this.hunterTps = !this.hunterTps;
    return this.hunterTps;
  }

  exitCling() {
    const cling = this.cling;
    if (!cling) return;
    this.detachFromWall(Math.sin(cling.yaw), Math.cos(cling.yaw));
  }

  /**
   * Where the rendered surface is at rail position `a` for a body whose feet are at `feetY`:
   * horizontal rays at shin, chest and head height; the most protruding hit wins, since that is
   * the point the body rests on. Null when no part of the prop is within reach (past a curve's edge).
   */
  private clingProbe(a: number, feetY: number) {
    const c = this.cling;
    if (!c || !c.tris.length) return null;
    const h = poseHeight("stick") * BODY_SCALE[this.bodySize].y;
    let best: { out: number; nx: number; nz: number } | null = null;
    for (const f of CLING_PROBE_HEIGHTS) {
      const y = feetY + h * f;
      const o = c.plane + c.sign * CLING_PROBE_START;
      if (c.axis === "x") {
        this.probeRay.origin.set(o, y, a);
        this.probeRay.direction.set(-c.sign, 0, 0);
      } else {
        this.probeRay.origin.set(a, y, o);
        this.probeRay.direction.set(0, 0, -c.sign);
      }
      const hit = castTris(c.tris, this.probeRay, CLING_PROBE_START + CLING_MAX_RECESS);
      if (!hit) continue;
      const out = CLING_PROBE_START - hit.dist;
      if (!best || out > best.out) best = { out, nx: hit.nx, nz: hit.nz };
    }
    if (!best) return null;
    // Face the outward side; a surface turned too far from the rail (a curve's flank) is not clingable.
    const ax = c.axis === "x" ? c.sign : 0;
    const az = c.axis === "z" ? c.sign : 0;
    let { nx, nz } = best;
    if (nx * ax + nz * az < 0) { nx = -nx; nz = -nz; }
    const len = Math.hypot(nx, nz);
    if (len < 1e-3 || (nx * ax + nz * az) / len < CLING_MAX_TURN_COS) return null;
    return { out: best.out, nx: nx / len, nz: nz / len };
  }

  /** Puts the body on the probed surface point, `pad` out along its normal. */
  private clingPlace(a: number, probe: { out: number; nx: number; nz: number } | null) {
    const c = this.cling!;
    const pad = clingPad();
    const p = probe ?? { out: 0, nx: c.axis === "x" ? c.sign : 0, nz: c.axis === "z" ? c.sign : 0 };
    const surface = c.plane + c.sign * p.out;
    const x = c.axis === "x" ? surface + p.nx * pad : a + p.nx * pad;
    const z = c.axis === "z" ? surface + p.nz * pad : a + p.nz * pad;
    return { x, z, yaw: Math.atan2(p.nx, p.nz) };
  }

  tryCling(pose: Pose) {
    if (this.cling) {
      this.exitCling();
      return false;
    }
    if (pose === "lie" || pose === "ball" || isCubePose(pose)) return false;
    // The map boundary keeps normal movement a little inside the room, so its
    // rendered wall can be more than the body radius away from the player.
    // C should still reach that wall and snap the player onto its surface.
    const hit = nearestSurface(this.localX, this.localZ, this.colliders, 0.9, this.localY, poseHeight("stick") * BODY_SCALE[this.bodySize].y);
    if (!hit || hit.dist < 0.04 || hit.dist > CLING_REACH) return false;
    const box = hit.box;
    const previousX = this.localX;
    const previousZ = this.localZ;
    // Cling rails run along X or Z. A rotated prop's face is diagonal, so sliding
    // along an axis would walk the body into (or off) the surface; skip those.
    if (!isAxisAligned(box)) return false;
    if (Math.abs(hit.nx) >= Math.abs(hit.nz)) {
      const sign = hit.nx >= 0 ? 1 : -1;
      this.cling = {
        axis: "x",
        sign,
        plane: hit.x - sign * BOX_COLLIDE_OUTSET,
        minA: box.minZ + 0.04,
        maxA: box.maxZ - 0.04,
        maxY: box.maxY,
        box,
        tris: this.surfaceTris(box),
        a: Math.max(box.minZ + 0.04, Math.min(box.maxZ - 0.04, this.localZ)),
        yaw: 0,
      };
    } else {
      const sign = hit.nz >= 0 ? 1 : -1;
      this.cling = {
        axis: "z",
        sign,
        plane: hit.z - sign * BOX_COLLIDE_OUTSET,
        minA: box.minX + 0.04,
        maxA: box.maxX - 0.04,
        maxY: box.maxY,
        box,
        tris: this.surfaceTris(box),
        a: Math.max(box.minX + 0.04, Math.min(box.maxX - 0.04, this.localX)),
        yaw: 0,
      };
    }
    const probe = this.clingProbe(this.cling.a, this.localY);
    // Standing beside a curve's flank: the rendered surface is out of reach, so clinging would float.
    if (!probe && this.cling.tris.length) {
      this.cling = null;
      return false;
    }
    const placed = this.clingPlace(this.cling.a, probe);
    this.localX = placed.x;
    this.localZ = placed.z;
    this.cling.yaw = placed.yaw;
    const scale = BODY_SCALE[this.bodySize];
    const top = this.localY + poseHeight("stick") * scale.y;
    if (blockedByBoxes(this.localX, this.localZ, poseRadius("stick") * scale.xz,
      this.colliders.filter((b) => b !== box), this.localY, top)) {
      this.cling = null;
      this.localX = previousX;
      this.localZ = previousZ;
      return false;
    }
    this.yaw = this.cling.yaw;
    this.vy = 0;
    this.pitch = Math.max(-0.6, Math.min(0.45, this.pitch));
    this.localY = Math.max(0, Math.min(this.localY, this.clingFeetMax(this.cling.maxY)));
    return true;
  }

  stepSpectate(dt: number, keys: Set<string>) {
    if (this.followId) {
      const rig = this.players.get(this.followId);
      const moved = ["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"].some((key) => keys.has(key));
      if (!rig || moved) {
        this.followId = null;
      } else {
        // Over-the-shoulder view of the hunter, using the hunter's facing.
        const yaw = rig.group.rotation.y;
        this.specYaw = yaw;
        this.specPitch = Math.max(this.specPitch, -0.35);
        this.specX = rig.group.position.x + Math.sin(yaw) * 2.6;
        this.specZ = rig.group.position.z + Math.cos(yaw) * 2.6;
        this.specY = rig.group.position.y + 2.0;
        return;
      }
    }
    this.euler.set(this.specPitch, this.specYaw, 0, "YXZ");
    this.forward.set(0, 0, -1).applyEuler(this.euler);
    this.right.set(1, 0, 0).applyEuler(this.euler);
    this.wish.set(0, 0, 0);
    if (keys.has("w") || keys.has("arrowup")) this.wish.add(this.forward);
    if (keys.has("s") || keys.has("arrowdown")) this.wish.sub(this.forward);
    if (keys.has("d") || keys.has("arrowright")) this.wish.add(this.right);
    if (keys.has("a") || keys.has("arrowleft")) this.wish.sub(this.right);
    const up = (keys.has("e") || keys.has(" ") ? 1 : 0) - (keys.has("q") || keys.has("control") ? 1 : 0);
    if (this.wish.lengthSq() > 0) this.wish.normalize();
    const speed = (keys.has("shift") ? 22 : 14) * dt;
    this.specX += this.wish.x * speed;
    this.specY += this.wish.y * speed + up * speed;
    this.specZ += this.wish.z * speed;
    this.specX = Math.max(1, Math.min(this.map.w - 1, this.specX));
    this.specZ = Math.max(1, Math.min(this.map.d - 1, this.specZ));
    const specRoof = ceilingAt(this.map, this.specX, this.specZ);
    this.specY = Math.max(0.6, Math.min((Number.isFinite(specRoof) ? specRoof : this.map.ceiling + 6) - 0.4, this.specY));
  }

  stepLocal(
    dt: number,
    input: WorldInput,
    canMove: boolean,
    pose: Pose,
    ghost = false,
  ) {
    const boxes = ghost ? [] : this.colliders;
    const bounds = { w: this.map.w, d: this.map.d };
    if (ghost && this.cling) this.cling = null;
    const k0 = input.keys;
    this.crouching = k0.has("control") && !this.cling && !input.paintOpen;
    const body = BODY_SCALE[this.bodySize];
    const r = poseRadius(this.cling ? "stick" : this.crouching ? "crouch" : pose) * body.xz;
    const h = poseHeight(this.cling ? "stick" : this.crouching ? "crouch" : pose) * body.y;
    const feet = this.localY;
    const head = this.localY + h;
    if (!this.cling) {
      const freed = resolveStuck(this.localX, this.localZ, r, boxes, bounds, feet, head);
      // A large correction means the centre ended up inside a thin wall and the
      // nearest face was the far side. Go back to the last known-free spot instead
      // of popping through.
      if (!ghost && Math.hypot(freed.x - this.localX, freed.z - this.localZ) > 0.45) {
        this.localX = this.lastFreeX;
        this.localZ = this.lastFreeZ;
      } else {
        this.localX = freed.x;
        this.localZ = freed.z;
      }
      if (!ghost && !blocked(this.localX, this.localZ, r, boxes, bounds, feet, head)) {
        this.lastFreeX = this.localX;
        this.lastFreeZ = this.localZ;
      }
    }
    if (!canMove) return { x: this.localX, z: this.localZ, yaw: this.yaw };

    const k = input.keys;
    if (this.cling) {
      this.stepCling(dt, k, r);
      return { x: this.localX, z: this.localZ, yaw: this.yaw };
    }

    this.euler.set(0, this.yaw, 0, "YXZ");
    this.forward.set(0, 0, -1).applyEuler(this.euler);
    this.right.set(1, 0, 0).applyEuler(this.euler);
    this.forward.y = 0;
    this.right.y = 0;
    this.forward.normalize();
    this.right.normalize();

    this.wish.set(0, 0, 0);
    if (k.has("w") || k.has("arrowup")) this.wish.add(this.forward);
    if (k.has("s") || k.has("arrowdown")) this.wish.sub(this.forward);
    if (k.has("d") || k.has("arrowright")) this.wish.add(this.right);
    if (k.has("a") || k.has("arrowleft")) this.wish.sub(this.right);

    if (this.wish.lengthSq() > 0) {
      this.wish.normalize();
      let speed = PLAYER_SPEED;
      if (k.has("shift")) speed = RUN_SPEED;
      if (this.crouching) speed = SNEAK_SPEED;
      if (input.paintOpen) speed = PAINT_SPEED;
      if (pose === "lie") speed *= 0.45;
      if (pose === "crouch" || pose === "sit") speed *= 0.72;
      if (ghost) speed *= 1.15;
      speed *= BODY_SCALE[this.bodySize].speed;
      speed = Math.min(speed, this.moveCap);
      const dx = this.wish.x * speed * dt;
      const dz = this.wish.z * speed * dt;
      const moved = moveWithSlide(this.localX, this.localZ, dx, dz, r, boxes, bounds, feet, head);
      if (
        this.grounded &&
        Math.hypot(moved.x - this.localX, moved.z - this.localZ) < 0.0001 &&
        (Math.abs(dx) > 0.0001 || Math.abs(dz) > 0.0001)
      ) {
        const step = 0.42;
        if (!blocked(this.localX + dx, this.localZ + dz, r, boxes, bounds, feet + step, head + step)) {
          const up = moveWithSlide(this.localX, this.localZ, dx, dz, r, boxes, bounds, feet + step, head + step);
          this.localX = up.x;
          this.localZ = up.z;
          const landed = landOn(up.x, up.z, r, feet + step + 0.05, feet, boxes);
          if (landed !== null) this.localY = landed;
        }
      } else {
        // Sideways probes (arms, a leaning head) must be clear too; otherwise slide along
        // whichever axis keeps them out of the wall.
        const probePose = this.crouching ? "crouch" : pose;
        const sink = (x: number, z: number) => probePenetration(probePose, x, z, this.yaw, boxes, feet, head, body.xz);
        // A move may never push a probe deeper into a wall than it already is (turning on the
        // spot can leave one touching); sliding along either axis is tried before giving up.
        const now = sink(this.localX, this.localZ) + 1e-4;
        if (sink(moved.x, moved.z) <= now) {
          this.localX = moved.x;
          this.localZ = moved.z;
        } else if (sink(moved.x, this.localZ) <= now) {
          this.localX = moved.x;
        } else if (sink(this.localX, moved.z) <= now) {
          this.localZ = moved.z;
        }
      }
    }

    if (this.grounded && (k.has(" ") || k.has("space")) && !input.paintOpen) {
      const wall = nearestSurface(this.localX, this.localZ, boxes, CLING_REACH, this.localY, h);
      if (wall && this.tryCling(pose)) {
        // The same Space press that attached us must not detach us next frame.
        this.clingSpaceLatch = true;
        this.stepCling(dt, k, poseRadius("stick"));
        return { x: this.localX, z: this.localZ, yaw: this.yaw };
      }
      this.vy = JUMP_SPEED;
      this.grounded = false;
    }
    this.vy -= GRAVITY * dt;
    const prevY = this.localY;
    this.localY += this.vy * dt;
    this.grounded = false;
    if (this.localY <= 0) {
      this.localY = 0;
      if (this.vy < 0) this.vy = 0;
      this.grounded = true;
    }
    if (this.vy <= 0.05) {
      const landed = landOn(this.localX, this.localZ, r, prevY, this.localY, boxes);
      if (landed !== null) {
        this.localY = landed;
        this.vy = 0;
        this.grounded = true;
      }
    } else {
      const bump = headHit(this.localX, this.localZ, r, prevY + h, this.localY + h, boxes);
      if (bump !== null) {
        this.localY = Math.max(0, bump - h - 0.02);
        this.vy = 0;
      }
    }
    // Rooms have real ceilings now: a jump ends at the ceiling instead of poking through it.
    const roof = ceilingAt(this.map, this.localX, this.localZ);
    if (Number.isFinite(roof) && this.localY + h > roof - 0.06) {
      this.localY = Math.max(0, roof - 0.06 - h);
      if (this.vy > 0) this.vy = 0;
    }
    const m = edgeMargin(r);
    this.localX = Math.max(m, Math.min(this.map.w - m, this.localX));
    this.localZ = Math.max(m, Math.min(this.map.d - m, this.localZ));
    return { x: this.localX, z: this.localZ, yaw: this.yaw };
  }

  setLocal(x: number, z: number, yaw?: number) {
    this.localX = x;
    this.localZ = z;
    this.lastFreeX = x;
    this.lastFreeZ = z;
    this.localY = 0;
    this.vy = 0;
    this.cling = null;
    this.grounded = true;
    this.hunterTps = false;
    this.crouching = false;
    if (yaw !== undefined) this.yaw = yaw;
  }

  /** Leave the wall along its normal, sliding around anything that stands in the way. */
  private detachFromWall(nx: number, nz: number) {
    this.cling = null;
    const r = poseRadius("stand");
    const h = poseHeight("stand");
    const moved = moveWithSlide(
      this.localX,
      this.localZ,
      nx * 0.32,
      nz * 0.32,
      r,
      this.colliders,
      { w: this.map.w, d: this.map.d },
      this.localY,
      this.localY + h,
    );
    this.localX = moved.x;
    this.localZ = moved.z;
  }

  private stepCling(dt: number, keys: Set<string>, r: number) {
    const cling = this.cling;
    if (!cling) return;
    const nx = Math.sin(cling.yaw);
    const nz = Math.cos(cling.yaw);
    // Original keys: E climbs, Q descends, Space lets go (W/S and Shift remain as aliases).
    const spaceHeld = keys.has(" ") || keys.has("space");
    if (!spaceHeld) this.clingSpaceLatch = false;
    if (keys.has("shift") || (spaceHeld && !this.clingSpaceLatch)) {
      this.detachFromWall(nx, nz);
      this.grounded = this.localY <= 0.04;
      return;
    }
    let along = 0;
    if (keys.has("d") || keys.has("arrowright")) along += 1;
    if (keys.has("a") || keys.has("arrowleft")) along -= 1;
    let climb = 0;
    if (keys.has("e") || keys.has("w") || keys.has("arrowup")) climb += 1;
    if (keys.has("q") || keys.has("control") || keys.has("s") || keys.has("arrowdown")) climb -= 1;
    if (climb < 0 && this.localY <= 0.03) {
      this.detachFromWall(nx, nz);
      this.grounded = true;
      return;
    }
    const speed = (keys.has("shift") ? 2.4 : 5.2) * dt;
    // Rail direction: +a is "right" when facing out of the surface.
    const railSign = cling.axis === "x" ? -cling.sign : cling.sign;
    // Moving along or up the wall must not push the body into a neighbouring
    // wall or prop; the clung box itself is excluded since we sit on its face.
    const others = this.colliders.filter((b) => !sameCollider(b, cling.box));
    const h = poseHeight("stick") * BODY_SCALE[this.bodySize].y;
    // Height first, so the contact below is measured where the body ends up (a vase or lamp
    // changes girth with height; probing at the old height left a gap or an overlap).
    let nextY = Math.max(0, Math.min(this.clingFeetMax(cling.maxY), this.localY + climb * speed));
    // Climbing past the top of a tapering prop (a vase, a lamp) leaves nothing to hold on to.
    if (climb > 0 && cling.tris.length && !this.clingProbe(cling.a, nextY)) nextY = this.localY;
    if (climb > 0) {
      const overhead = headHit(this.localX, this.localZ, r, this.localY + h, nextY + h, others);
      if (overhead !== null) nextY = Math.max(0, overhead - h - 0.02);
    }
    // Slide along the rail only while the rendered surface is still there to rest on.
    let nextA = Math.max(cling.minA, Math.min(cling.maxA, cling.a + railSign * along * speed));
    if (along || climb) {
      let probe = this.clingProbe(nextA, nextY);
      if (along && !probe && cling.tris.length) {
        nextA = cling.a;
        probe = this.clingProbe(nextA, nextY);
      }
      // Sliding down a prop to where it no longer reaches the body (under a lamp shade): let go.
      if (!probe && cling.tris.length) {
        this.localY = nextY;
        this.detachFromWall(Math.sin(cling.yaw), Math.cos(cling.yaw));
        this.grounded = this.localY <= 0.04;
        return;
      }
      const placed = this.clingPlace(nextA, probe);
      // Box-only checks: on a perimeter wall the body legitimately sits inside the room-edge margin.
      if (blockedByBoxes(placed.x, placed.z, r, others, nextY, nextY + h)) return;
      this.localX = placed.x;
      this.localZ = placed.z;
      this.localY = nextY;
      cling.a = nextA;
      cling.yaw = placed.yaw;
    }
    this.vy = 0;
    this.yaw = cling.yaw;
    // Do not re-apply the room boundary clamp on the axis that is attached to
    // the rendered surface. That clamp was the source of the visible gap when
    // a player looked at a wall from the side.
    const m = edgeMargin(r);
    if (cling.axis === "x") this.localZ = Math.max(m, Math.min(this.map.d - m, this.localZ));
    else this.localX = Math.max(m, Math.min(this.map.w - m, this.localX));
  }

  /** Rendered map triangles within reach of a clung collider (gathered once per attach). */
  private surfaceTris(box: Collider) {
    const region = new THREE.Box3(
      new THREE.Vector3(box.minX - 0.6, box.minY - 0.1, box.minZ - 0.6),
      new THREE.Vector3(box.maxX + 0.6, box.maxY + 0.1, box.maxZ + 0.6),
    );
    return collectTris(this.mapGroup, region);
  }

  syncPlayers(
    snaps: PlayerSnap[],
    myId: string,
    liveRoom: RoomState,
    /** `now` is the shared room clock; room timestamps (lastTag.at) live on it. */
    opts: { hideLocal?: boolean; localMoving?: boolean; dt?: number; now?: number } = {},
  ) {
    const seen = new Set<string>();
    const self = snaps.find((p) => p.id === myId);
    const dt = opts.dt ?? 0.016;
    const now = opts.now ?? Date.now();
    const room = publicRoom(liveRoom, now);
    const reviewing = room.phase === "reveal";
    // Only a live hunter reads footprints; everyone else (hiders, ghosts) sees a clean floor.
    const trailView = room.phase === "hunt" && isHunter(room, myId) && !isGhost(room, myId);
    if (!trailView && this.footprints.length) this.clearFootprints();
    if (room.phase === "prepare" || room.phase === "lobby") this.hideouts.clear();
    for (const live of snaps) {
      if (!live.id.startsWith("copy:") && (room.phase === "hide" || room.phase === "hunt") && hiderAlive(room, live.id)) {
        this.hideouts.set(live.id, live);
      }
      const mark = reviewing ? room.imprints?.[live.id] : undefined;
      const p = mark ? { ...live, ...mark } : reviewing ? this.hideouts.get(live.id) ?? live : live;
      seen.add(p.id);
      let rig = this.players.get(p.id);
      if (!rig) {
        rig = createCharacter(p.name, p.id);
        this.players.set(p.id, rig);
        this.scene.add(rig.group);
      } else {
        setCharacterName(rig, p.name);
      }
      const ghost = isGhost(room, p.id);
      const show = (!reviewing || !room.hunterIds.includes(p.id)) && canSee(room, self, p) && !(opts.hideLocal && p.id === myId);
      rig.group.visible = show;
      applyPaint(rig, p.fill || WHITE, p.blobs || []);
      applyFinish(rig, p.roughness ?? 0.7);
      applyBodySize(rig, effectiveBodySize(room, p.bodySize));
      if (rig.pose !== p.pose) applyPose(rig, p.pose);
      rig.visor.visible = !reviewing && isHunter(room, p.id) && room.phase !== "lobby" && !ghost;
      setNameVisible(
        rig,
        ghost || p.id === myId || room.phase !== "hunt" || isHunter(room, p.id),
      );
      setGhostLook(rig, ghost);
      const local = !reviewing && p.id === myId;
      const x = local ? this.localX : p.x;
      const y = local ? this.localY : p.y;
      const z = local ? this.localZ : p.z;
      const yaw =
        local
          ? this.watch
            ? this.bodyYaw
            : this.cling
              ? this.cling.yaw
              : this.yaw
          : p.yaw;
      const prevX = rig.group.position.x;
      const prevZ = rig.group.position.z;
      // A clinging pose is a surface contact state. Interpolating its network
      // position leaves a visible gap while the remote proxy catches up to the
      // wall, so snap it when the pose arrives instead of smoothing it.
      if (reviewing || local || p.pose === "stick") {
        rig.group.position.set(x, y, z);
        rig.group.rotation.y = yaw;
      } else {
        // Frame-rate independent catch-up. Remote bodies obey the same colliders so
        // they slide around corners instead of cutting through walls between updates.
        const gap = Math.hypot(x - rig.group.position.x, z - rig.group.position.z);
        const k = 1 - Math.exp(-dt * 16);
        if (gap > REMOTE_SNAP_DISTANCE || ghost) {
          rig.group.position.x += (x - rig.group.position.x) * (ghost ? k : 1);
          rig.group.position.z += (z - rig.group.position.z) * (ghost ? k : 1);
        } else {
          const rr = poseRadius(p.pose) * BODY_SCALE[rig.bodySize].xz;
          const hh = poseHeight(p.pose) * BODY_SCALE[rig.bodySize].y;
          const slid = moveWithSlide(
            rig.group.position.x,
            rig.group.position.z,
            (x - rig.group.position.x) * k,
            (z - rig.group.position.z) * k,
            rr,
            this.colliders,
            { w: this.map.w, d: this.map.d },
            rig.group.position.y,
            rig.group.position.y + hh,
          );
          // Pinned against a wall while the real player is on the other side
          // (they went around through a door): give up sliding and snap.
          const wanted = gap * k;
          const got = Math.hypot(slid.x - rig.group.position.x, slid.z - rig.group.position.z);
          const stalled = wanted > 0.004 && got < wanted * 0.2;
          const since = stalled ? (this.remoteStuckSince.get(p.id) ?? now) : 0;
          if (stalled) this.remoteStuckSince.set(p.id, since);
          else this.remoteStuckSince.delete(p.id);
          if (stalled && now - since > 450) {
            rig.group.position.x = x;
            rig.group.position.z = z;
            this.remoteStuckSince.delete(p.id);
          } else {
            rig.group.position.x = slid.x;
            rig.group.position.z = slid.z;
          }
        }
        rig.group.position.y += (y - rig.group.position.y) * k;
        rig.group.rotation.y = yaw;
      }
      const moving =
        (p.id === myId && !!opts.localMoving) ||
        Math.hypot(rig.group.position.x - prevX, rig.group.position.z - prevZ) > 0.012;
      if (trailView && p.moving && moving && p.id !== myId && !ghost && hiderAlive(room, p.id)) {
        this.dropFootprint(p.id, rig.group.position, rig.group.rotation.y);
      }
      if (p.shootSeq > rig.shootSeq) {
        rig.shootSeq = p.shootSeq;
        if (p.id !== myId) this.playShot(p.id, false);
      }
      const caughtT =
        !reviewing && !isSearchRace(room) && room.lastTag && room.lastTag.id === p.id ? 1 - (now - room.lastTag.at) / KILL_FX_MS : 0;
      animateCharacter(rig, {
        moving,
        ghost,
        caughtT,
        dt,
        hunter: !reviewing && isHunter(room, p.id) && room.phase !== "lobby",
        airborne: y > 0.08 && p.pose !== "stick",
        reducedMotion: this.reducedMotion,
      });
    }
    if (room.lastTag && room.lastTag.at !== this.seenTagAt) {
      this.seenTagAt = room.lastTag.at;
      const vic = !isSearchRace(room) && snaps.find((p) => p.id === room.lastTag!.id);
      if (vic) {
        const vx = vic.id === myId ? this.localX : vic.x;
        const vy = vic.id === myId ? this.localY : vic.y;
        const vz = vic.id === myId ? this.localZ : vic.z;
        const palette = [vic.fill || WHITE, ...(vic.blobs ?? []).slice(-6).map((b) => b.c), "#ff4d6d"];
        this.spawnKillFx(vx, vy, vz, room.lastTag.byName, room.lastTag.name, palette);
        // The victim's own camera jolts; everyone else just sees the burst.
        if (vic.id === myId) this.shake(0.22, 520);
      }
    }
    for (const [id, rig] of this.players) {
      if (!seen.has(id)) {
        this.scene.remove(rig.group);
        disposeObject(rig.group);
        this.players.delete(id);
        this.remoteStuckSince.delete(id);
      }
    }
  }

  // Pick a clear eye-level view once per hideout, including under low ceilings.
  private frameHideout(id: string, rig: CharacterRig) {
    const key = [id, rig.pose, ...rig.group.position.toArray()].join(":");
    if (key === this.reviewKey) return;
    this.reviewKey = key;
    this.fpGun.visible = false;
    const center = rig.parts.torso.mesh.getWorldPosition(new THREE.Vector3());
    let best = -1;
    for (let i = 0; i < 12; i++) {
      const a = i * Math.PI / 6 + rig.group.rotation.y;
      const dir = new THREE.Vector3(Math.sin(a), 0.24, Math.cos(a)).normalize();
      this.camRay.set(center, dir);
      this.camRay.near = 0.02;
      this.camRay.far = 3.6;
      const hit = this.camRay.intersectObjects(this.camBlockers, false)[0];
      const distance = hit ? Math.max(0.2, hit.distance - 0.18) : 3.6;
      if (distance > best) {
        best = distance;
        this.camera.position.copy(center).addScaledVector(dir, distance);
      }
    }
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(center);
    this.camera.fov = 62;
    this.camera.updateProjectionMatrix();
  }

  updateCamera(opts: { paintOpen: boolean; hunterHide: boolean; fps?: boolean; moving?: boolean }) {
    const focus = this.reviewId && this.players.get(this.reviewId);
    if (focus) {
      this.frameHideout(this.reviewId, focus);
      return;
    }
    this.reviewKey = "";
    if (this.watch) {
      this.fpGun.visible = false;
      this.camera.up.set(0, 1, 0);
      this.euler.set(this.specPitch, this.specYaw, 0, "YXZ");
      this.camera.quaternion.setFromEuler(this.euler);
      this.camera.rotation.set(this.specPitch, this.specYaw, 0, "YXZ");
      this.specY = Math.min(this.specY, this.map.ceiling - 0.5);
      this.camera.position.set(this.specX, this.specY, this.specZ);
      this.camera.fov = 72;
      this.camera.updateProjectionMatrix();
      return;
    }
    if (!opts.paintOpen) {
      this.paintAngle = 0;
      this.paintPreview = false;
    }
    this.euler.set(opts.paintOpen ? -0.09 : this.pitch, this.yaw + this.paintAngle, 0, "YXZ");
    this.camera.quaternion.setFromEuler(this.euler);
    if (opts.hunterHide) {
      this.fpGun.visible = false;
      this.camera.position.set(this.map.w / 2, 8, this.map.d / 2);
      this.camera.lookAt(this.map.w / 2, 0, this.map.d / 2);
      return;
    }
    this.forward.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    if (opts.fps && !this.hunterTps) {
      this.viewBob += opts.moving ? 0.26 : 0.05;
      const bob = !this.reducedMotion && opts.moving ? Math.sin(this.viewBob) * 0.028 : 0;
      this.camEye.set(this.localX, (this.crouching ? 1.08 : 1.58) * BODY_SCALE[this.bodySize].y + this.localY + bob, this.localZ);
      this.camEye.y = Math.min(this.camEye.y, this.map.ceiling - 0.3);
      this.camera.position.copy(this.camEye);
      this.camRay.set(this.camEye, this.forward);
      this.camRay.near = 0.02;
      this.camRay.far = 0.42;
      const wallHit = this.camRay.intersectObjects(this.camBlockers, false)[0];
      if (wallHit && wallHit.distance < 0.28) {
        this.camera.position.addScaledVector(this.forward, wallHit.distance - 0.28);
      }
      this.camera.fov = 78;
      this.fpKick *= 0.78;
      const kick = this.fpKick;
      this.fpGun.visible = true;
      this.fpGun.position.set(0.27 + kick * 0.02, -0.22 + bob * 0.35 + kick * 0.05, -0.42 + kick * 0.12);
      this.fpGun.rotation.set(0.07 + kick * 0.38, 0.1, 0.05);
      const flash = this.fpMuzzle.material as THREE.MeshBasicMaterial;
      flash.opacity = kick * 0.9;
      this.fpMuzzle.scale.setScalar(0.8 + kick * 1.6);
      this.camera.position.y = Math.min(this.camera.position.y, this.map.ceiling - 0.28);
      this.camera.updateProjectionMatrix();
      return;
    }
    this.fpGun.visible = false;
    this.camera.fov = 70;
    const want = opts.paintOpen ? (this.paintPreview ? 5 : 2.4) : 4.0;
    this.camEye.set(this.localX, (this.crouching ? 1.05 : 1.48) * BODY_SCALE[this.bodySize].y + this.localY, this.localZ);
    if (opts.paintOpen) {
      this.camEye.y = this.localY + (this.paintPreview ? 1.13 : 0.9) * BODY_SCALE[this.bodySize].y;
    }
    this.camEye.y = Math.min(this.camEye.y, this.map.ceiling - 0.3);
    this.camPos.copy(this.camEye).addScaledVector(this.forward, -want);
    this.camPos.y = Math.max(0.55, this.camPos.y);
    this.camDir.copy(this.camPos).sub(this.camEye);
    const maxDist = this.camDir.length();
    if (maxDist > 0.001) {
      this.camDir.multiplyScalar(1 / maxDist);
      // Probe the centre ray plus four offset rays so the camera keeps clear of
      // corners and door frames that a single ray would slip past.
      this.camSide.crossVectors(this.camDir, this.camera.up).normalize();
      let dist = maxDist;
      for (const [sx, sy] of CAMERA_PROBES) {
        this.camProbe.copy(this.camEye).addScaledVector(this.camSide, sx).addScaledVector(this.camera.up, sy);
        this.camRay.set(this.camProbe, this.camDir);
        this.camRay.near = 0.05;
        this.camRay.far = maxDist;
        const hit = this.camRay.intersectObjects(this.camBlockers, false)[0];
        if (hit) dist = Math.min(dist, Math.max(0.42, hit.distance - 0.22));
      }
      this.camera.position.copy(this.camEye).addScaledVector(this.camDir, dist);
      // A trunk beside a wall can leave almost no space behind the clinging player.
      if (this.cling && !opts.paintOpen && dist < 1.8) {
        for (const sign of [-1, 1]) {
          this.camProbe.copy(this.camDir).addScaledVector(this.camSide, sign * 2.5).normalize();
          this.camRay.set(this.camEye, this.camProbe);
          const hit = this.camRay.intersectObjects(this.camBlockers, false)[0];
          const room = hit ? hit.distance - 0.24 : maxDist;
          if (room > dist + 0.25) {
            dist = room;
            this.camera.position.copy(this.camEye).addScaledVector(this.camProbe, room);
          }
        }
        this.camera.lookAt(this.camEye);
      }
    } else {
      this.camera.position.copy(this.camEye);
    }
    this.camera.position.y = Math.max(0.42, Math.min(this.map.ceiling - 0.28, this.camera.position.y));
    const shakeLeft = this.shakeUntil - performance.now();
    if (shakeLeft > 0 && !this.reducedMotion) {
      const k = (shakeLeft / 520) * this.shakeAmp;
      this.camera.position.x += (Math.random() - 0.5) * k;
      this.camera.position.y += (Math.random() - 0.5) * k;
      this.camera.position.z += (Math.random() - 0.5) * k;
    }
    this.camera.updateProjectionMatrix();
  }

  /** Brief camera jolt (metres, milliseconds) used when the local player is caught. */
  shake(amplitude: number, ms: number) {
    this.shakeAmp = amplitude;
    this.shakeUntil = performance.now() + ms;
  }

  private spawnKillFx(x: number, y: number, z: number, killer: string, victim: string, palette: string[]) {
    const g = new THREE.Group();
    g.position.set(x, y + 0.15, z);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.5, 28),
      new THREE.MeshBasicMaterial({
        color: 0xff4d6d,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    const ball = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 14, 10),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(palette[0] || WHITE).lerp(new THREE.Color(0xffffff), 0.35),
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
      }),
    );
    ball.position.y = 1.05;
    const spr = makeKillSprite(`${killer}  발견  ${victim}`);
    spr.position.y = 2.15;
    // Paint burst: the body "pops" and its own colours spray outwards, then a splat stays behind.
    const drops: { mesh: THREE.Mesh; v: THREE.Vector3 }[] = [];
    const dropGeo = new THREE.SphereGeometry(0.09, 6, 5);
    for (let i = 0; i < KILL_DROPS; i++) {
      const colour = palette[i % palette.length] || WHITE;
      const mesh = new THREE.Mesh(dropGeo, new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: 1, depthWrite: false }));
      mesh.position.set(0, 0.7 + Math.random() * 0.8, 0);
      const size = 0.6 + Math.random() * 1.1;
      mesh.scale.setScalar(size);
      const angle = Math.random() * Math.PI * 2;
      const speed = 2.2 + Math.random() * 3.4;
      const v = new THREE.Vector3(Math.cos(angle) * speed, 2.5 + Math.random() * 3.5, Math.sin(angle) * speed);
      drops.push({ mesh, v });
      g.add(mesh);
    }
    const splat = makeSplatSprite(palette);
    splat.position.y = 0.95;
    splat.scale.setScalar(0.01);
    g.add(ring, ball, spr, splat);
    this.scene.add(g);
    this.killFx.push({ group: g, start: Date.now(), until: Date.now() + KILL_FX_MS, drops, splat });
  }

  private tickKillFx() {
    const now = Date.now();
    const dt = 1 / 60;
    this.killFx = this.killFx.filter((fx) => {
      const t = Math.min(1, (now - fx.start) / KILL_FX_MS);
      const ring = fx.group.children[0] as THREE.Mesh;
      const ball = fx.group.children[1] as THREE.Mesh;
      const spr = fx.group.children[2] as THREE.Sprite;
      ring.scale.setScalar(1 + t * 5.5);
      (ring.material as THREE.MeshBasicMaterial).opacity = 0.95 * (1 - t);
      ball.scale.setScalar(1 + t * 2.2);
      (ball.material as THREE.MeshBasicMaterial).opacity = 0.75 * Math.max(0, 1 - t * 1.6);
      spr.position.y = 2.15 + t * 0.9;
      (spr.material as THREE.SpriteMaterial).opacity = 1 - t;
      for (const drop of fx.drops) {
        drop.v.y -= 9.8 * dt;
        drop.mesh.position.addScaledVector(drop.v, dt);
        if (drop.mesh.position.y < -0.1) {
          // Landed: stick to the floor as a puddle instead of falling through.
          drop.mesh.position.y = -0.1;
          drop.v.set(0, 0, 0);
          drop.mesh.scale.y = Math.max(0.15, drop.mesh.scale.y * 0.9);
        }
        (drop.mesh.material as THREE.MeshBasicMaterial).opacity = t < 0.6 ? 1 : Math.max(0, 1 - (t - 0.6) / 0.4);
      }
      const splatIn = Math.min(1, (now - fx.start) / 220);
      fx.splat.scale.setScalar(0.2 + splatIn * 1.6);
      (fx.splat.material as THREE.SpriteMaterial).opacity = t < 0.65 ? 0.95 : Math.max(0, 0.95 * (1 - (t - 0.65) / 0.35));
      if (now >= fx.until) {
        this.scene.remove(fx.group);
        disposeObject(fx.group);
        return false;
      }
      return true;
    });
  }

  /** Called for every shot shown (local recoil or a remote hunter), at the muzzle. */
  onShot?: (x: number, z: number, local: boolean) => void;

  playShot(hunterId: string, recoil = false) {
    const rig = this.players.get(hunterId);
    if (rig) rig.shootUntil = Date.now() + 200;
    if (recoil && this.fpGun.visible) {
      this.fpKick = 1;
      this.fpMuzzle.updateMatrixWorld();
      this.fpMuzzle.getWorldPosition(this.muzzleWorld);
      this.camera.getWorldDirection(this.forward);
      this.pitch = Math.max(-1.4, this.pitch - 0.048);
    } else if (rig) {
      rig.muzzle.updateMatrixWorld();
      rig.muzzle.getWorldPosition(this.muzzleWorld);
      if (recoil) {
        this.camera.getWorldDirection(this.forward);
        this.pitch = Math.max(-1.4, this.pitch - 0.05);
      } else {
        this.forward.set(0, 0, -1).applyQuaternion(rig.group.quaternion);
      }
    } else {
      return;
    }
    this.onShot?.(this.muzzleWorld.x, this.muzzleWorld.z, recoil);
    const right = new THREE.Vector3().crossVectors(this.forward, THREE.Object3D.DEFAULT_UP).normalize();
    const up = new THREE.Vector3().crossVectors(right, this.forward);
    const points = PELLETS.flatMap(([px, py]) => [
      this.muzzleWorld.clone(),
      this.muzzleWorld.clone().addScaledVector(this.forward, TRACER_LENGTH).addScaledVector(right, px * TRACER_LENGTH).addScaledVector(up, py * TRACER_LENGTH),
    ]);
    const geo = new THREE.BufferGeometry().setFromPoints(points);
    const line = new THREE.LineSegments(
      geo,
      new THREE.LineBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.95 }),
    );
    this.scene.add(line);
    this.tracers.push({ line, until: Date.now() + 130 });
  }

  private tickTracers() {
    const now = Date.now();
    this.tracers = this.tracers.filter((t) => {
      const left = t.until - now;
      const mat = t.line.material as THREE.LineBasicMaterial;
      mat.opacity = Math.max(0, left / 130);
      if (left <= 0) {
        this.scene.remove(t.line);
        t.line.geometry.dispose();
        mat.dispose();
        return false;
      }
      return true;
    });
  }

  /** Re-assign the roaming point lights to the fixtures nearest the camera (cheap; every 0.4s). */
  private updateRoamingLights() {
    if (this.roamingLights.length === 0 || !this.roamingLights.some((slot) => slot.point.visible)) return;
    const now = performance.now();
    if (now - this.roamClock < 400) return;
    this.roamClock = now;
    const cx = this.camera.position.x;
    const cz = this.camera.position.z;
    const nearest = this.fixtureLights
      .map((light, index) => ({ index, d: (light.x - cx) ** 2 + (light.z - cz) ** 2 }))
      .sort((a, b) => a.d - b.d)
      .slice(0, this.roamingLights.length)
      .map((entry) => entry.index);
    // Keep lights that are still among the nearest where they are; move the others to the free slots.
    const active = this.roamingLights.filter((slot) => slot.point.visible);
    const free = nearest.filter((index) => !active.some((slot) => slot.index === index));
    for (const slot of active) {
      if (nearest.includes(slot.index)) continue;
      const index = free.shift();
      if (index === undefined) break;
      const light = this.fixtureLights[index];
      slot.index = index;
      slot.point.position.set(light.x, light.y, light.z);
      slot.point.color.set(light.color);
      slot.point.intensity = light.intensity;
      slot.point.distance = light.distance;
    }
  }

  private dropFootprint(id: string, at: THREE.Vector3, yaw: number) {
    const t = performance.now();
    if (t - (this.lastFootprintAt.get(id) ?? 0) < FOOTPRINT_EVERY_MS) return;
    this.lastFootprintAt.set(id, t);
    const old = this.footprints.length >= 40 ? this.footprints.shift() : undefined;
    const mesh = old?.mesh ?? new THREE.Mesh(
      this.footprintGeo,
      new THREE.MeshBasicMaterial({ color: "#1a1410", transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }),
    );
    if (!old) this.scene.add(mesh);
    mesh.rotation.set(-Math.PI / 2, 0, yaw);
    mesh.position.set(at.x, at.y + 0.015, at.z);
    mesh.visible = true;
    this.footprints.push({ mesh, at: t });
  }

  private tickFootprints() {
    const t = performance.now();
    for (const fp of this.footprints) {
      const left = 1 - (t - fp.at) / FOOTPRINT_FADE_MS;
      (fp.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, left) * 0.55;
      fp.mesh.visible = left > 0;
    }
  }

  private clearFootprints() {
    for (const fp of this.footprints) {
      this.scene.remove(fp.mesh);
      (fp.mesh.material as THREE.Material).dispose();
    }
    this.footprints = [];
    this.lastFootprintAt.clear();
  }

  render() {
    this.tickTracers();
    this.tickFootprints();
    this.tickKillFx();
    this.updateRoamingLights();
    this.shadowFrame = (this.shadowFrame + 1) % SHADOW_REFRESH_EVERY;
    if (this.renderer.shadowMap.enabled && this.shadowFrame === 0) this.renderer.shadowMap.needsUpdate = true;
    this.renderer.render(this.scene, this.camera);
    this.adaptQuality();
  }

  /**
   * Long frames over a two-second window step resolution down, then shadows off,
   * so an eight-player match stays playable on integrated GPUs. Never steps back up:
   * flapping between settings looks worse than a steady lower one.
   */
  private adaptQuality() {
    const now = performance.now();
    // Tab switches and asset loads produce outlier frames that say nothing about steady-state cost.
    if (this.frameClock > 0 && now - this.frameClock < 100) {
      this.frameAccum += now - this.frameClock;
      this.frameCount += 1;
    }
    this.frameClock = now;
    if (this.frameCount < QUALITY_SAMPLE_FRAMES) return;
    const average = this.frameAccum / this.frameCount;
    this.lastAverageMs = average;
    this.frameAccum = 0;
    this.frameCount = 0;
    if (this.lowSpec || average <= QUALITY_SLOW_FRAME_MS || this.qualityStep >= QUALITY_STEPS.length - 1) return;
    this.qualityStep += 1;
    const step = QUALITY_STEPS[this.qualityStep];
    this.renderer.setPixelRatio(Math.min(step.pixelRatio, window.devicePixelRatio || 1));
    this.resize();
    this.applyRoamingLightBudget(step.roamingLights);
    if (!step.shadows && this.renderer.shadowMap.enabled) {
      this.renderer.shadowMap.enabled = false;
      this.scene.traverse((o) => {
        const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        for (const m of Array.isArray(mat) ? mat : mat ? [mat] : []) m.needsUpdate = true;
      });
    }
  }

  private applyRoamingLightBudget(maxLights: number) {
    this.roamingLights.forEach((slot, index) => {
      slot.point.visible = index < maxLights;
    });
  }

  /** Current adaptive quality step (0 = full); exposed for the perf audit. */
  qualityLevel() {
    return this.qualityStep;
  }

  /** Renderer counters for the last frame (draw calls, triangles); used by the perf audit. */
  frameStats() {
    const info = this.renderer.info.render;
    return { calls: info.calls, triangles: info.triangles, meshes: this.mapGroup.children.length };
  }

  /** Whether the local body can take `pose` here without its collision footprint entering a solid. */
  poseFits(pose: Pose) {
    const scale = BODY_SCALE[this.bodySize];
    const head = this.localY + poseHeight(pose) * scale.y;
    return (
      head <= ceilingAt(this.map, this.localX, this.localZ) + 0.01 &&
      !blockedByBoxes(this.localX, this.localZ, poseRadius(pose) * scale.xz, this.colliders, this.localY, head) &&
      !probesBlocked(pose, this.localX, this.localZ, this.yaw, this.colliders, this.localY, head, scale.xz)
    );
  }

  /**
   * QA helper: how far each body part of a player sinks into any solid collider (metres,
   * 0 = clean). Used by the headless play-through to catch "pose clips through wall" bugs.
   */
  clipReport(playerId: string, tolerance = 0.06) {
    const rig = this.players.get(playerId);
    if (!rig) return [];
    rig.group.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const out: { part: string; depth: number; box: { x: number; z: number } }[] = [];
    for (const [name, part] of Object.entries(rig.parts)) {
      // Geometry only: the (hidden) gun hangs off the right arm and must not count as body.
      const geo = part.mesh.geometry;
      if (!geo.boundingBox) geo.computeBoundingBox();
      box.copy(geo.boundingBox!).applyMatrix4(part.mesh.matrixWorld);
      for (const c of this.colliders) {
        if (c.rotation) continue;
        const dx = Math.min(box.max.x, c.maxX) - Math.max(box.min.x, c.minX);
        const dz = Math.min(box.max.z, c.maxZ) - Math.max(box.min.z, c.minZ);
        const dy = Math.min(box.max.y, c.maxY) - Math.max(box.min.y, c.minY);
        const depth = Math.min(dx, dz, dy);
        if (depth > tolerance) out.push({ part: name, depth: Math.round(depth * 100) / 100, box: { x: (c.minX + c.maxX) / 2, z: (c.minZ + c.maxZ) / 2 } });
      }
    }
    return out;
  }

  /** One-line performance snapshot: frame time, adaptive step, pixel ratio, draw calls, lights. */
  perfSnapshot() {
    const info = this.renderer.info.render;
    return {
      avgMs: this.lastAverageMs,
      quality: this.qualityStep,
      pixelRatio: this.renderer.getPixelRatio(),
      shadows: this.renderer.shadowMap.enabled,
      calls: info.calls,
      triangles: info.triangles,
      lights: this.roamingLights.filter((slot) => slot.point.visible).length + 1,
      lowSpec: this.lowSpec,
    };
  }

  /** Colour and surface finish under the pointer; the finish feeds the material axis of camouflage. */
  sampleSurface(clientX: number, clientY: number): { color: string; roughness: number } | null {
    this.setPointer(clientX, clientY);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.mapGroup.children, true);
    const hit = hits.find((h) => (h.object as THREE.Mesh).isMesh);
    if (!hit) return null;
    const mesh = hit.object as THREE.Mesh;
    const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
    const roughness = typeof material?.roughness === "number" ? Math.max(0, Math.min(1, material.roughness)) : 0.7;
    const color = this.colorFromHit(mesh, hit);
    return color ? { color, roughness } : null;
  }

  /**
   * Suggested camouflage: the surfaces right around the player (12 directions at chest height and
   * the floor), nearest first and without near-duplicates. The clung wall, being closest, leads.
   */
  nearbySwatches(max = 6): { color: string; roughness: number }[] {
    const origin = new THREE.Vector3(this.localX, this.localY + 1, this.localZ);
    const dirs = [new THREE.Vector3(0, -1, 0)];
    for (let i = 0; i < 12; i++) dirs.push(new THREE.Vector3(Math.sin((i / 12) * Math.PI * 2), 0, Math.cos((i / 12) * Math.PI * 2)));
    const found: { color: string; roughness: number; dist: number }[] = [];
    const ray = new THREE.Raycaster();
    ray.far = SWATCH_REACH;
    for (const dir of dirs) {
      ray.set(origin, dir);
      const hit = ray.intersectObjects(this.mapGroup.children, true).find((h) => (h.object as THREE.Mesh).isMesh);
      if (!hit) continue;
      const mesh = hit.object as THREE.Mesh;
      const color = this.colorFromHit(mesh, hit);
      if (!color) continue;
      const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
      const roughness = typeof material?.roughness === "number" ? Math.max(0, Math.min(1, material.roughness)) : 0.7;
      // The floor is under every hider; rank it as if it were at arm's length.
      found.push({ color, roughness, dist: dir.y < 0 ? 1.2 : hit.distance });
    }
    found.sort((a, b) => a.dist - b.dist);
    const out: { color: string; roughness: number }[] = [];
    for (const f of found) {
      if (out.some((o) => colorDistance(o.color, f.color) < SWATCH_MIN_DIFF)) continue;
      out.push({ color: f.color, roughness: f.roughness });
      if (out.length >= max) break;
    }
    return out;
  }

  private colorFromHit(mesh: THREE.Mesh, hit: THREE.Intersection): string | null {
    const canvas = mesh.userData.canvas as HTMLCanvasElement | undefined;
    if (canvas && hit.uv) {
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const x = Math.max(0, Math.min(canvas.width - 1, Math.floor(hit.uv.x * canvas.width)));
        const y = Math.max(
          0,
          Math.min(canvas.height - 1, Math.floor((1 - hit.uv.y) * canvas.height)),
        );
        const d = ctx.getImageData(x, y, 1, 1).data;
        return rgbToHex(d[0], d[1], d[2]);
      }
    }
    return (mesh.userData.color as string) || null;
  }

  paintSelf(clientX: number, clientY: number, color: string, brush: number, myId: string): PaintBlob | null {
    this.setPointer(clientX, clientY);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const rig = this.players.get(myId);
    if (!rig) return null;
    const hits = this.raycaster.intersectObject(rig.body, true);
    const hit = hits.find((h) => h.uv && h.object.visible && (h.object as THREE.Mesh).userData?.part);
    if (!hit?.uv) return null;
    const part = hit.object.userData.part as BodyPart;
    return uvPaint(rig, hit.uv.x, hit.uv.y, brush / 220, color, part);
  }

  paintDrag(
    clientX: number,
    clientY: number,
    color: string,
    brush: number,
    myId: string,
    blobs: PaintBlob[],
    dragging: boolean,
    mirror = false,
  ): PaintBlob[] | null {
    this.setPointer(clientX, clientY);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const rig = this.players.get(myId);
    if (!rig) return null;
    const hits = this.raycaster.intersectObject(rig.body, true);
    const hit = hits.find((h) => h.uv && h.object.visible && (h.object as THREE.Mesh).userData?.part);
    if (!hit?.uv) return null;
    const part = hit.object.userData.part as BodyPart;
    return extendPaint(rig, blobs, hit.uv.x, hit.uv.y, brush / 220, color, part, dragging, mirror);
  }

  /** Body part of the local player under the pointer (part fill). */
  partAt(clientX: number, clientY: number, myId: string): BodyPart | null {
    this.setPointer(clientX, clientY);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const rig = this.players.get(myId);
    if (!rig) return null;
    const hit = this.raycaster.intersectObject(rig.body, true).find((h) => h.object.visible && (h.object as THREE.Mesh).userData?.part);
    return (hit?.object.userData.part as BodyPart | undefined) ?? null;
  }

  /**
   * Pattern copy: render the view without this player's body, then project every paint cell
   * of the body through the camera and take the colour behind it. Seen from that camera the
   * body shows what it hides. Returns per-part cells ("" = off screen, keep old paint) and the
   * colours seen, which become the camouflage target distribution.
   */
  capturePattern(playerId: string, camera: THREE.Camera = this.camera): { cells: PartCells; samples: string[] } | null {
    const rig = this.players.get(playerId);
    if (!rig) return null;
    rig.group.visible = false;
    this.renderer.render(this.scene, camera);
    const gl = this.renderer.getContext();
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const pixels = new Uint8Array(size.x * size.y * 4);
    gl.readPixels(0, 0, size.x, size.y, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    rig.group.visible = true;
    // The pixels already carry the room's lighting, and the body lights its paint again. Render the
    // body plain white from the same view to read how bright each spot gets, then divide it out.
    const shade = new Uint8Array(size.x * size.y * 4);
    const swapped = Object.values(rig.parts).map((part) => {
      const mat = part.mesh.material as THREE.MeshStandardMaterial;
      const saved = { mat, map: mat.map, color: mat.color.clone() };
      mat.map = WHITE_TEXTURE;
      mat.color.set(0xffffff);
      return saved;
    });
    this.renderer.render(this.scene, camera);
    gl.readPixels(0, 0, size.x, size.y, gl.RGBA, gl.UNSIGNED_BYTE, shade);
    for (const { mat, map, color } of swapped) {
      mat.map = map;
      mat.color.copy(color);
    }
    // Put the normal frame straight back so the body never flickers out.
    if (camera === this.camera) this.renderer.render(this.scene, this.camera);
    rig.group.updateMatrixWorld(true);
    const cells: PartCells = {};
    const samples: string[] = [];
    const point = new THREE.Vector3();
    const cube = isCubePose(rig.pose);
    // The cube shows the torso texture on all six faces: project onto the face turned to the camera.
    const camLocal = cube ? rig.parts.torso.mesh.worldToLocal(camera.getWorldPosition(new THREE.Vector3())) : null;
    for (const part of cube ? (["torso"] as const) : BODY_PARTS) {
      const mesh = rig.parts[part].mesh;
      const geo = mesh.geometry;
      if (!geo.boundingBox) geo.computeBoundingBox();
      const box = geo.boundingBox!;
      const radius = Math.max(box.max.x, box.max.z);
      const out: string[] = [];
      for (let row = 0; row < PAINT_GRID; row++) {
        const y = box.max.y - (row + 0.5) / PAINT_GRID * (box.max.y - box.min.y);
        for (let col = 0; col < PAINT_GRID; col++) {
          const u = (col + 0.5) / PAINT_GRID;
          if (camLocal) point.copy(boxFacePoint(camLocal, u, y, box.max.x));
          else point.set(-radius * Math.cos(u * Math.PI * 2), y, radius * Math.sin(u * Math.PI * 2));
          point.applyMatrix4(mesh.matrixWorld).project(camera);
          if (Math.abs(point.x) > 1 || Math.abs(point.y) > 1 || point.z > 1) {
            out.push("");
            continue;
          }
          const px = Math.min(size.x - 1, Math.floor((point.x + 1) / 2 * size.x));
          const py = Math.min(size.y - 1, Math.floor((point.y + 1) / 2 * size.y));
          const i = (py * size.x + px) * 4;
          const color = quantizeRgb(unlight(pixels[i], shade[i]), unlight(pixels[i + 1], shade[i + 1]), unlight(pixels[i + 2], shade[i + 2]));
          out.push(color);
          if ((row * PAINT_GRID + col) % 7 === 0) samples.push(color);
        }
      }
      cells[part] = out;
    }
    return samples.length ? { cells, samples } : null;
  }

  /** Pattern copy for a practice bot: seen from the open side, the way an approaching hunter would. */
  captureBotPattern(playerId: string): PartCells | null {
    const rig = this.players.get(playerId);
    if (!rig) return null;
    rig.group.updateMatrixWorld(true);
    const chest = new THREE.Vector3(0, 1.1, 0).applyMatrix4(rig.group.matrixWorld);
    const forward = rig.group.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
    const ray = new THREE.Raycaster();
    const room = (dir: THREE.Vector3) => {
      ray.set(chest, dir);
      ray.far = 6;
      return ray.intersectObjects(this.mapGroup.children, true)[0]?.distance ?? 6;
    };
    const ahead = room(forward);
    const behind = room(forward.clone().negate());
    const dir = ahead >= behind ? forward : forward.negate();
    const cam = new THREE.PerspectiveCamera(60, this.camera instanceof THREE.PerspectiveCamera ? this.camera.aspect : 16 / 9, 0.1, 60);
    cam.position.copy(chest).addScaledVector(dir, Math.max(1.2, Math.min(4.5, Math.max(ahead, behind) - 0.3)));
    cam.position.y = Math.max(cam.position.y, 1.5);
    cam.lookAt(chest);
    cam.updateMatrixWorld(true);
    return this.capturePattern(playerId, cam)?.cells ?? null;
  }

  aimPlayer(room: RoomState, myId: string, clientX?: number, clientY?: number): string {
    const hunter = this.players.get(myId);
    if (!hunter) return "";
    const near: THREE.Mesh[] = [];
    const far: THREE.Mesh[] = [];
    for (const [id, rig] of this.players) {
      if (id === myId || id === "copy:" + myId || !rig.group.visible || !hiderAlive(room, id)) continue;
      for (const part of Object.values(rig.parts)) if (part.mesh.visible) {
        (rig.group.position.distanceTo(hunter.group.position) <= TAG_RANGE ? near : far).push(part.mesh);
      }
    }
    if (clientX !== undefined && clientY !== undefined) this.setPointer(clientX, clientY);
    else this.pointer.set(0, 0);
    const blast = (bodies: THREE.Mesh[]) => aimPellets(this.camera, this.pointer, bodies, this.camBlockers, (point) => this.clearTo(hunter, point));
    // A body past the gun's range must not soak up a shot that also covers someone in reach. It still
    // counts when alone: firing at a distant runner is a free miss.
    return blast(near) || blast(far);
  }

  /** On-screen diameter of the pellet cone (px), so the crosshair shows exactly what a shot covers. */
  spreadPx() {
    return (Math.tan(THREE.MathUtils.degToRad(SHOT_SPREAD_DEG)) / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) * this.renderer.domElement.clientHeight;
  }

  private clearTo(hunter: CharacterRig, point: THREE.Vector3) {
    const origin = hunter.group.position.clone();
    origin.y += (hunter.pose === "crouch" ? 1.08 : 1.58) * BODY_SCALE[hunter.bodySize].y;
    const delta = point.clone().sub(origin);
    const distance = delta.length();
    if (distance < 0.05) return true;
    this.sightRay.set(origin, delta.normalize());
    this.sightRay.near = 0.01;
    this.sightRay.far = distance - 0.02;
    return !this.sightRay.intersectObjects(this.camBlockers, false).length;
  }

  /** `edges` also tries the corners of each part: a shot may land on a body that only peeks out. */
  hasLineOfSight(hunterId: string, targetId: string, edges = false) {
    const hunter = this.players.get(hunterId);
    const target = this.players.get(targetId);
    if (!hunter || !target) return false;
    const point = new THREE.Vector3();
    for (const part of Object.values(target.parts)) {
      if (!part.mesh.visible) continue;
      if (this.clearTo(hunter, part.mesh.getWorldPosition(point))) return true;
      if (!edges) continue;
      const geo = part.mesh.geometry;
      if (!geo.boundingBox) geo.computeBoundingBox();
      const { min, max } = geo.boundingBox!;
      for (let i = 0; i < 8; i++) {
        point.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).multiplyScalar(0.9);
        if (this.clearTo(hunter, point.applyMatrix4(part.mesh.matrixWorld))) return true;
      }
    }
    return false;
  }

  private setPointer(clientX: number, clientY: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    this.pointer.x = ((clientX - rect.left) / w) * 2 - 1;
    this.pointer.y = -((clientY - rect.top) / h) * 2 + 1;
  }

  dispose() {
    for (const rig of this.players.values()) {
      this.scene.remove(rig.group);
      disposeObject(rig.group);
    }
    this.players.clear();
    for (const fx of this.killFx) {
      this.scene.remove(fx.group);
      disposeObject(fx.group);
    }
    this.killFx = [];
    this.clearFootprints();
    this.footprintGeo.dispose();
    this.camera.remove(this.fpGun);
    disposeObject(this.fpGun);
    disposeObject(this.mapGroup);
    for (const texture of this.imageTextures.values()) texture.dispose();
    this.imageTextures.clear();
    setGlossEnv(null);
    this.envTexture.dispose();
    this.renderer.dispose();
  }
}

type StaticBatch = {
  mat: THREE.MeshStandardMaterial;
  cnv: HTMLCanvasElement | null;
  geoms: THREE.BufferGeometry[];
  color: string;
  texture?: string;
  role?: BoxDef["role"];
  blocker: boolean;
  castShadow: boolean;
};

/** Boxes that can share one mesh: same look in every respect that reaches the material. */
function materialKey(b: BoxDef) {
  return [
    b.texture ?? "",
    b.pattern ?? "",
    b.color,
    (b.colors ?? []).join(","),
    b.role ?? "",
    b.emissive ?? "",
    b.emissiveIntensity ?? "",
    b.opacity ?? "",
    b.texture ? `${Math.max(1, b.w / 3).toFixed(1)}x${Math.max(1, b.h / 3).toFixed(1)}` : "",
  ].join("|");
}

type LightingRig = { hemi: number; sun: number; skyColor: string; groundColor: string; sunColor: string };

const LIGHTING_PRESETS: Record<NonNullable<GameMap["lighting"]>, LightingRig> = {
  day: { hemi: 1.05, sun: 1.35, skyColor: "#f2efe6", groundColor: "#3d2a1c", sunColor: "#fff4e0" },
  fluorescent: { hemi: 0.9, sun: 0.5, skyColor: "#eef2e4", groundColor: "#5a5340", sunColor: "#f6f8ec" },
  dim: { hemi: 0.95, sun: 0.6, skyColor: "#c9d2d6", groundColor: "#30363a", sunColor: "#d5dde0" },
  dusk: { hemi: 0.6, sun: 0.95, skyColor: "#f5cfa0", groundColor: "#2b1d24", sunColor: "#ffb36b" },
};

/** Role-driven material tweaks: glass is translucent, ceilings and fixtures glow so they never read as a void. */
function applyRoleMaterial(mat: THREE.MeshStandardMaterial, b: BoxDef) {
  if (b.emissive) {
    mat.emissive = new THREE.Color(b.emissive);
    mat.emissiveIntensity = b.emissiveIntensity ?? 0.3;
  }
  if (b.role === "glass") {
    mat.transparent = true;
    mat.opacity = b.opacity ?? 0.32;
    mat.roughness = 0.12;
    mat.metalness = 0.05;
    mat.depthWrite = false;
  } else if (b.opacity !== undefined && b.opacity < 1) {
    mat.transparent = true;
    mat.opacity = b.opacity;
  }
  if (b.role === "ceiling") mat.roughness = 0.95;
}

/** Gradient sky sphere with a soft sun glow; only for outdoor maps. */
function makeSkyDome(map: GameMap, radius: number) {
  const sky = map.sky!;
  const az = sky.sun.azimuth;
  const el = sky.sun.elevation;
  const sunDir = new THREE.Vector3(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)).normalize();
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      top: { value: new THREE.Color(sky.top) },
      horizon: { value: new THREE.Color(sky.horizon) },
      sunColor: { value: new THREE.Color(sky.sun.color) },
      sunDir: { value: sunDir },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 top; uniform vec3 horizon; uniform vec3 sunColor; uniform vec3 sunDir;
      varying vec3 vDir;
      void main() {
        float h = clamp(vDir.y, 0.0, 1.0);
        vec3 col = mix(horizon, top, pow(h, 0.55));
        float sun = pow(max(dot(normalize(vDir), sunDir), 0.0), 220.0);
        float halo = pow(max(dot(normalize(vDir), sunDir), 0.0), 8.0) * 0.18;
        col += sunColor * (sun * 1.4 + halo);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(radius, 32, 16), material);
  dome.position.set(map.w / 2, 0, map.d / 2);
  return dome;
}

/** Ring of simple trees just outside the arena so the horizon is not empty. */
function makeTreeLine(map: GameMap, count: number) {
  const group = new THREE.Group();
  const trunkMat = new THREE.MeshStandardMaterial({ color: "#4a3320", roughness: 0.95 });
  const leafMat = new THREE.MeshStandardMaterial({ color: "#2f5d2a", roughness: 0.9 });
  const trunkGeo = new THREE.CylinderGeometry(0.22, 0.32, 3.2, 6);
  const leafGeo = new THREE.SphereGeometry(2.2, 8, 6);
  const rx = map.w / 2 + 9;
  const rz = map.d / 2 + 9;
  for (let i = 0; i < count; i++) {
    const t = (i / count) * Math.PI * 2;
    const jitter = ((i * 7919) % 13) / 13;
    const x = map.w / 2 + Math.cos(t) * (rx + jitter * 5);
    const z = map.d / 2 + Math.sin(t) * (rz + jitter * 5);
    const scale = 0.8 + ((i * 31) % 7) / 10;
    const trunk = new THREE.Mesh(trunkGeo, trunkMat);
    trunk.position.set(x, 1.6 * scale, z);
    trunk.scale.setScalar(scale);
    const crown = new THREE.Mesh(leafGeo, leafMat);
    crown.position.set(x, (3.2 + 1.4) * scale, z);
    crown.scale.set(scale, scale * 1.15, scale);
    group.add(trunk, crown);
  }
  return group;
}

/** Lateral/vertical offsets (metres) of the extra camera occlusion rays. */
const CAMERA_PROBES: readonly [number, number][] = [
  [0, 0],
  [0.22, 0],
  [-0.22, 0],
  [0, 0.16],
  [0, -0.16],
];

/** Beyond this gap a remote body teleports (door pass-through, respawn) instead of sliding. */
const REMOTE_SNAP_DISTANCE = 2.2;

/** Door colliders are rebuilt every frame, so identify the clung box by geometry, not reference. */
function sameCollider(a: Collider, b: Collider) {
  return (
    a === b ||
    (Math.abs(a.minX - b.minX) < 1e-6 &&
      Math.abs(a.maxX - b.maxX) < 1e-6 &&
      Math.abs(a.minZ - b.minZ) < 1e-6 &&
      Math.abs(a.maxZ - b.maxZ) < 1e-6 &&
      Math.abs(a.maxY - b.maxY) < 1e-6 &&
      (a.rotation ?? 0) === (b.rotation ?? 0))
  );
}

function isAxisAligned(box: Collider) {
  const quarter = Math.PI / 2;
  const turns = (box.rotation ?? 0) / quarter;
  return Math.abs(turns - Math.round(turns)) < 0.02;
}

/**
 * Point of a centred box (half size `h`) at face-u `u` and height `y`, on whichever side face
 * looks at `eye` (local space). Follows BoxGeometry's per-face u direction so the copied
 * pattern lands the right way round.
 */
function boxFacePoint(eye: THREE.Vector3, u: number, y: number, h: number) {
  const a = (u - 0.5) * 2 * h;
  if (Math.abs(eye.x) > Math.abs(eye.z)) return new THREE.Vector3(Math.sign(eye.x) * h, y, -Math.sign(eye.x) * a);
  return new THREE.Vector3(Math.sign(eye.z) * a, y, Math.sign(eye.z) * h);
}

/** 1×1 white map swapped onto the body for the lighting pass (keeps the shader variant, no recompile). */
const WHITE_TEXTURE = (() => {
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
})();

const toLinear = (c: number) => Math.pow(c / 255, 2.2);

/**
 * Seen colour → paint colour: divide by how bright a white body renders at the same spot (in
 * linear light), so the paint comes out as bright as the surface behind it once lit again.
 */
export function unlight(seen: number, white: number) {
  if (white < 8) return seen;
  const ratio = toLinear(seen) / Math.max(1e-4, toLinear(white));
  return Math.round(255 * Math.pow(Math.min(1, ratio), 1 / 2.2));
}

/** Pellet directions as sideways/upward slopes: the aim itself, then rings at half and full spread. */
const PELLETS: [number, number][] = [[0, 0], ...[[6, 0.5], [12, 1]].flatMap(([count, ring]) =>
  Array.from({ length: count }, (_, i): [number, number] => {
    const angle = (i / count) * Math.PI * 2;
    const slope = Math.tan(THREE.MathUtils.degToRad(SHOT_SPREAD_DEG)) * ring;
    return [Math.cos(angle) * slope, Math.sin(angle) * slope];
  }))];
const TRACER_LENGTH = 12;

/**
 * Which player a shotgun blast at `pointer` (NDC) catches: whoever is dead on the aim, otherwise
 * whoever takes the most pellets. Every pellet is stopped by walls on its own. "" when all miss.
 */
export function aimPellets(
  camera: THREE.PerspectiveCamera,
  pointer: THREE.Vector2,
  bodies: THREE.Mesh[],
  blockers: THREE.Object3D[],
  clear: (point: THREE.Vector3) => boolean,
): string {
  const ray = new THREE.Raycaster();
  const at = new THREE.Vector2();
  const scale = 1 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const hits = new Map<string, number>();
  for (const [i, [px, py]] of PELLETS.entries()) {
    ray.setFromCamera(at.set(pointer.x + (px * scale) / camera.aspect, pointer.y + py * scale), camera);
    const hit = ray.intersectObjects(bodies, false)[0];
    if (!hit || ray.intersectObjects(blockers, false)[0]?.distance < hit.distance || !clear(hit.point)) continue;
    const id = hit.object.userData.playerId as string;
    if (i === 0) return id;
    hits.set(id, (hits.get(id) ?? 0) + 1);
  }
  return [...hits].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/** Suggested colours come from surfaces within this reach (m). */
const SWATCH_REACH = 6;
/** Two suggestions closer than this (RGB distance) count as the same colour. */
const SWATCH_MIN_DIFF = 28;

/** RGB distance of two #rrggbb colours, in 0..255 units (sRGB, as the player sees them). */
export function colorDistance(a: string, b: string) {
  const ch = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return Math.hypot(ch(a, 0) - ch(b, 0), ch(a, 1) - ch(b, 1), ch(a, 2) - ch(b, 2));
}

/** Cling probe rays: shin, chest and head as fractions of the stick-pose height. */
const CLING_PROBE_HEIGHTS = [0.15, 0.5, 0.85];
/** Probe rays start this far out from the collider face (inside the body, clear of the surface). */
const CLING_PROBE_START = 0.45;
/** How far behind the collider face the rendered surface may sit and still be clung to. */
const CLING_MAX_RECESS = 0.6;
/** cos 55°: a surface turned further than this from the rail is a curve's flank. */
const CLING_MAX_TURN_COS = 0.57;

const _ta = new THREE.Vector3();
const _tb = new THREE.Vector3();
const _tc = new THREE.Vector3();
const _hit = new THREE.Vector3();

/** World-space triangles of every visible map mesh that overlap `region`, packed 9 floats each. */
export function collectTris(root: THREE.Object3D, region: THREE.Box3): Float32Array {
  const out: number[] = [];
  const box = new THREE.Box3();
  const tri = new THREE.Box3();
  root.updateMatrixWorld(true);
  root.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geo = mesh.geometry;
    const pos = geo.getAttribute("position");
    if (!pos) return;
    if (!geo.boundingBox) geo.computeBoundingBox();
    box.copy(geo.boundingBox!).applyMatrix4(mesh.matrixWorld);
    if (!box.intersectsBox(region)) return;
    const idx = geo.index;
    const count = idx ? idx.count : pos.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const ia = idx ? idx.getX(i) : i;
      const ib = idx ? idx.getX(i + 1) : i + 1;
      const ic = idx ? idx.getX(i + 2) : i + 2;
      _ta.fromBufferAttribute(pos, ia).applyMatrix4(mesh.matrixWorld);
      _tb.fromBufferAttribute(pos, ib).applyMatrix4(mesh.matrixWorld);
      _tc.fromBufferAttribute(pos, ic).applyMatrix4(mesh.matrixWorld);
      tri.makeEmpty().expandByPoint(_ta).expandByPoint(_tb).expandByPoint(_tc);
      if (!tri.intersectsBox(region)) continue;
      out.push(_ta.x, _ta.y, _ta.z, _tb.x, _tb.y, _tb.z, _tc.x, _tc.y, _tc.z);
    }
  });
  return new Float32Array(out);
}

/** Nearest triangle hit along `ray` within `far`, with its horizontal normal. */
export function castTris(tris: Float32Array, ray: THREE.Ray, far: number) {
  let best: { dist: number; nx: number; nz: number } | null = null;
  for (let i = 0; i < tris.length; i += 9) {
    _ta.set(tris[i], tris[i + 1], tris[i + 2]);
    _tb.set(tris[i + 3], tris[i + 4], tris[i + 5]);
    _tc.set(tris[i + 6], tris[i + 7], tris[i + 8]);
    if (!ray.intersectTriangle(_ta, _tb, _tc, false, _hit)) continue;
    const dist = _hit.distanceTo(ray.origin);
    if (dist > far || (best && dist >= best.dist)) continue;
    _tb.sub(_ta);
    _tc.sub(_ta);
    _tb.cross(_tc);
    best = { dist, nx: _tb.x, nz: _tb.z };
  }
  return best;
}

function clingPad() {
  // The stick pose is 0.75 × 0.22 ≈ 0.165 deep; sit the centre that far off the wall plus a
  // 2cm gap, so the back never z-fights the wall and the kept shadow shows as a contact line.
  return 0.185;
}

function makeDoor(def: DoorDef) {
  const pivot = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: def.color, roughness: 0.62, metalness: 0.08 });
  const trim = new THREE.MeshStandardMaterial({ color: "#c9a227", roughness: 0.4, metalness: 0.45 });
  if (def.along === "z") {
    pivot.position.set(def.x, 0, def.z - def.w / 2);
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(def.d, def.h, def.w), wood);
    leaf.position.set(0, def.h / 2, def.w / 2);
    leaf.castShadow = true;
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), trim);
    knob.position.set(def.d * 0.6, def.h * 0.48, def.w * 0.78);
    leaf.add(knob);
    pivot.add(leaf);
    return { pivot, leaf };
  }
  pivot.position.set(def.x - def.w / 2, 0, def.z);
  const leaf = new THREE.Mesh(new THREE.BoxGeometry(def.w, def.h, def.d), wood);
  leaf.position.set(def.w / 2, def.h / 2, 0);
  leaf.castShadow = true;
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), trim);
  knob.position.set(def.w * 0.78, def.h * 0.48, def.d * 0.6);
  leaf.add(knob);
  pivot.add(leaf);
  return { pivot, leaf };
}

/** Irregular multi-colour splat drawn once per catch from the victim's own paint. */
function makeSplatSprite(palette: string[]) {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 256, 256);
  const blobs = 14;
  for (let i = 0; i < blobs; i++) {
    const angle = (i / blobs) * Math.PI * 2 + Math.random() * 0.5;
    const reach = i % 3 === 0 ? 40 + Math.random() * 70 : 20 + Math.random() * 40;
    const r = 14 + Math.random() * 26;
    g.fillStyle = palette[i % palette.length] || WHITE;
    g.beginPath();
    g.arc(128 + Math.cos(angle) * reach, 128 + Math.sin(angle) * reach, r, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = palette[0] || WHITE;
  g.beginPath();
  g.arc(128, 128, 52, 0, Math.PI * 2);
  g.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
  return new THREE.Sprite(mat);
}

function makeKillSprite(text: string) {
  const c = document.createElement("canvas");
  c.width = 640;
  c.height = 96;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 640, 96);
  g.font = "700 34px sans-serif";
  g.textAlign = "center";
  g.lineWidth = 8;
  g.strokeStyle = "rgba(0,0,0,0.75)";
  g.fillStyle = "#ffe4ec";
  g.strokeText(text, 320, 58);
  g.fillText(text, 320, 58);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const spr = new THREE.Sprite(mat);
  spr.scale.set(2.6, 0.4, 1);
  return spr;
}

function canvasTexture(canvas: HTMLCanvasElement, anisotropy = 8) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function disposeObject(obj: THREE.Object3D) {
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else mat?.dispose();
  });
}

/**
 * Collapses a static prop (procedural group or glTF clone) into one mesh per
 * distinct material, with world transforms baked in. Cuts draw calls roughly
 * 5-10x per prop; multi-material meshes are kept as they are.
 */
/** Local-to-root transform of a node, refreshing each local matrix from its TRS on the way up. */
function matrixWithin(root: THREE.Object3D, node: THREE.Object3D) {
  const chain: THREE.Object3D[] = [];
  for (let cursor: THREE.Object3D | null = node; cursor; cursor = cursor.parent) {
    chain.push(cursor);
    if (cursor === root) break;
  }
  const result = new THREE.Matrix4();
  for (let i = chain.length - 1; i >= 0; i--) {
    const item = chain[i];
    if (item.matrixAutoUpdate) item.updateMatrix();
    result.multiply(item.matrix);
  }
  return result;
}

function flattenStatic(root: THREE.Object3D): THREE.Group {
  const out = new THREE.Group();
  out.userData = { ...root.userData };
  const buckets = new Map<string, { material: THREE.Material; geoms: THREE.BufferGeometry[]; sample: THREE.Mesh }>();
  const keep: THREE.Mesh[] = [];
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (Array.isArray(mesh.material) || !mesh.geometry.attributes.position) {
      keep.push(mesh);
      return;
    }
    const material = mesh.material as THREE.MeshStandardMaterial;
    // Procedural props create a fresh material per part, so key on what the shader sees.
    const key = [
      material.type,
      material.color ? material.color.getHexString() : "",
      material.map ? material.map.uuid : "",
      material.emissive ? material.emissive.getHexString() : "",
      material.emissiveIntensity ?? "",
      material.roughness ?? "",
      material.metalness ?? "",
      material.transparent ? material.opacity : "",
      material.side,
    ].join("|");
    const cloned = mesh.geometry.clone().applyMatrix4(matrixWithin(root, mesh));
    // Merging needs identical attribute sets and index-ness; normalise both.
    const geometry = cloned.index ? cloned.toNonIndexed() : cloned;
    if (geometry !== cloned) cloned.dispose();
    for (const name of Object.keys(geometry.attributes)) {
      if (name !== "position" && name !== "normal" && name !== "uv") geometry.deleteAttribute(name);
    }
    if (!geometry.attributes.normal) geometry.computeVertexNormals();
    if (!geometry.attributes.uv) {
      geometry.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count * 2), 2));
    }
    const bucket = buckets.get(key);
    if (bucket) bucket.geoms.push(geometry);
    else buckets.set(key, { material, geoms: [geometry], sample: mesh });
  });
  for (const bucket of buckets.values()) {
    const merged = bucket.geoms.length === 1 ? bucket.geoms[0] : mergeGeometries(bucket.geoms, false);
    if (bucket.geoms.length > 1) for (const geom of bucket.geoms) geom.dispose();
    if (!merged) {
      console.warn("[world] prop batch could not be merged; keeping parts separate", bucket.geoms.length);
      continue;
    }
    const mesh = new THREE.Mesh(merged, bucket.material);
    mesh.castShadow = bucket.sample.castShadow;
    mesh.receiveShadow = bucket.sample.receiveShadow;
    mesh.userData = { ...bucket.sample.userData };
    out.add(mesh);
  }
  for (const mesh of keep) {
    const clone = mesh.clone();
    clone.applyMatrix4(matrixWithin(root, mesh));
    out.add(clone);
  }
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.isMesh && !keep.includes(mesh)) mesh.geometry.dispose();
  });
  return out;
}

function cloneStaticModel(template: THREE.Group) {
  const clone = template.clone(true);
  clone.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry = mesh.geometry.clone();
    if (Array.isArray(mesh.material)) mesh.material = mesh.material.map((material) => material.clone());
    else mesh.material = mesh.material.clone();
  });
  return clone;
}

/**
 * Who shows up (body and name tag) on whose screen. Hiders never see each other while hiding or
 * hunted: in infection a caught hider joins the hunters and would already know every spot.
 */
export function canSee(room: RoomState, self: PlayerSnap | undefined, other: PlayerSnap) {
  if (!self) return true;
  if (other.id === self.id) return true;
  if (other.id === "copy:" + self.id) return !isSearchRace(room);
  if (isSearchRace(room) && room.phase === "hide") return false;
  // Everyone stands on the roulette ring together; the hunter only drops out of sight once hiding starts.
  if (room.phase === "lobby" || room.phase === "prepare" || room.phase === "reveal" || room.phase === "result") return true;
  if (isGhost(room, other.id)) return true;
  if (isHunter(room, self.id) || !hiderAlive(room, self.id)) return true;
  if (room.phase === "hide") return false;
  if (isHunter(room, other.id)) return true;
  if (room.mode === "normal" && room.caughtIds.includes(other.id)) return true;
  return false;
}
