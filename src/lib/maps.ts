import { resolveStuck } from "./engine/collision";
import { buildRooms } from "./maps/rooms";
import type { BoxDef, Collider, DoorDef, GameMap, Pattern } from "./types";

function B(
  x: number,
  z: number,
  w: number,
  d: number,
  color: string,
  extra: Partial<BoxDef> & { h?: number; y?: number } = {},
): BoxDef {
  const h = extra.h ?? 0.9;
  const y = extra.y ?? 0;
  return {
    x: x + w / 2,
    y: y + h / 2,
    z: z + d / 2,
    w,
    h,
    d,
    color,
    shape: extra.shape,
    prop: extra.prop,
    rotation: extra.rotation,
    modelUrl: extra.modelUrl,
    collider: extra.collider,
    pattern: extra.pattern,
    texture: extra.texture,
    colors: extra.colors,
    collide: extra.collide,
  };
}

export const BOX_COLLIDE_OUTSET = 0.06;

const MANSION = {
  ballroom: { x: 0, z: 0, w: 24, d: 14 },
  library: { x: 24, z: 0, w: 18, d: 14 },
  hallway: { x: 0, z: 14, w: 30, d: 4 },
  stairhall: { x: 30, z: 14, w: 12, d: 6 },
  kitchen: { x: 0, z: 18, w: 14, d: 14 },
  dining: { x: 14, z: 18, w: 16, d: 14 },
  conservatory: { x: 30, z: 20, w: 12, d: 12 },
};
const CREAM_WALL = { color: "#e9dcc2", pattern: "wallpaper" as Pattern, colors: ["#e9dcc2", "#d6c5a3"], thickness: 0.34 };
const WOOD_WALL = { color: "#4a3020", pattern: "wood" as Pattern, colors: ["#4a3020", "#3a2416"], thickness: 0.34 };
const HALL_WALL = { color: "#b9a98c", pattern: "wallpaper" as Pattern, colors: ["#b9a98c", "#a6957a"], thickness: 0.34 };
const TILE_WALL = { color: "#f0f0ea", pattern: "tiles" as Pattern, colors: ["#f0f0ea", "#d9dbd2"], thickness: 0.34 };
const RED_WALL = { color: "#a4553f", pattern: "wallpaper" as Pattern, colors: ["#a4553f", "#8c4433"], thickness: 0.34 };
const GLASS_WALL = { color: "#dfe8d8", thickness: 0.3 };

/** A bright emissive slab just outside a window so the glass reads as daylight. */
function daylight(x: number, z: number, w: number, d: number): BoxDef {
  return { x, y: 1.75, z, w, h: 2.2, d, color: "#fff3d0", emissive: "#fff3d0", emissiveIntensity: 1, collide: false, role: "fixture" };
}

/**
 * 저택: 무도회장(큰 창·샹들리에), 어두운 서재, 복도, 계단 홀(0.9m 단), 밝은 주방,
 * 붉은 식당, 유리 온실. 밝기 차이와 커튼·테이블 밑·계단 밑이 은신의 핵심이다.
 */
const mansion: GameMap = {
  id: "mansion",
  name: "숨바꼭질 저택",
  blurb: "서재에서 반층 회랑으로 건너가거나 식탁 밑에 누워 보세요.",
  difficulty: "쉬움",
  kind: "indoor",
  lighting: "day",
  ceilingStyle: "plaster",
  w: 42,
  d: 32,
  ceiling: 3.4,
  fog: "#2a1d12",
  floor: "#c4a06a",
  floorTexture: "/textures/oak-floor-v1.png",
  rooms: [
    {
      id: "ballroom",
      ...MANSION.ballroom,
      wall: CREAM_WALL,
      light: 0.9,
      openings: [
        { kind: "window", side: "n", at: 4, width: 3, sill: 0.9, height: 2 },
        { kind: "window", side: "n", at: 12, width: 3, sill: 0.9, height: 2 },
        { kind: "window", side: "n", at: 20, width: 3, sill: 0.9, height: 2 },
        { kind: "arch", side: "s", at: 12, width: 3.2 },
        { kind: "door", side: "e", at: 7, width: 1.8 },
      ],
      ceiling: { style: "plaster", color: "#f3ecdd", fixtures: [{ x: 8, z: 7, kind: "pendant" }, { x: 16, z: 7, kind: "pendant" }] },
    },
    {
      id: "library",
      ...MANSION.library,
      wall: WOOD_WALL,
      light: 0.3,
      openings: [
        { kind: "door", side: "s", at: 3, width: 1.8 },
        { kind: "arch", side: "s", at: 8, width: 2.2 },
        { kind: "window", side: "n", at: 14, width: 2, sill: 1.2, height: 1.4 },
      ],
      ceiling: { style: "beams", color: "#5a3f2a", fixtures: [{ x: 29, z: 7, kind: "spot" }, { x: 37, z: 7, kind: "spot", on: false }] },
    },
    {
      id: "hallway",
      ...MANSION.hallway,
      wall: HALL_WALL,
      light: 0.4,
      openings: [
        { kind: "door", side: "s", at: 7, width: 1.8 },
        { kind: "arch", side: "s", at: 22, width: 2.6 },
        { kind: "arch", side: "e", at: 2, width: 2.6 },
      ],
      ceiling: { style: "plaster", color: "#d9cfbc", fixtures: [{ x: 6, z: 16, kind: "spot" }, { x: 24, z: 16, kind: "spot", on: false }] },
    },
    {
      id: "stairhall",
      ...MANSION.stairhall,
      wall: HALL_WALL,
      light: 0.5,
      openings: [{ kind: "door", side: "s", at: 4, width: 1.8 }, { kind: "arch", side: "s", at: 9.3, width: 2.4 }],
      ceiling: { style: "plaster", color: "#d9cfbc", fixtures: [{ x: 34, z: 17, kind: "pendant" }] },
    },
    {
      id: "kitchen",
      ...MANSION.kitchen,
      wall: TILE_WALL,
      light: 0.85,
      openings: [
        { kind: "window", side: "w", at: 7, width: 3, sill: 1, height: 1.4 },
        { kind: "door", side: "e", at: 6, width: 1.8 },
      ],
      ceiling: { style: "plaster", color: "#f2f2ee", fixtures: [{ x: 4, z: 25, kind: "fluorescent" }, { x: 10, z: 25, kind: "fluorescent" }] },
    },
    {
      id: "dining",
      ...MANSION.dining,
      wall: RED_WALL,
      light: 0.55,
      openings: [{ kind: "door", side: "e", at: 6, width: 1.8 }],
      ceiling: { style: "plaster", color: "#e2d4c2", fixtures: [{ x: 22, z: 25, kind: "pendant" }] },
    },
    {
      id: "conservatory",
      ...MANSION.conservatory,
      wall: GLASS_WALL,
      light: 1,
      openings: [
        { kind: "window", side: "e", at: 3, width: 3.4, sill: 0.6, height: 2.3 },
        { kind: "window", side: "e", at: 9, width: 3.4, sill: 0.6, height: 2.3 },
        { kind: "window", side: "s", at: 3, width: 3.4, sill: 0.6, height: 2.3 },
        { kind: "window", side: "s", at: 9, width: 3.4, sill: 0.6, height: 2.3 },
      ],
      ceiling: { style: "plaster", color: "#eef4ee" },
    },
  ],
  doors: [],
  gather: { x: 12, z: 9.5 },
  hunterSpawns: [{ x: 12, z: 8 }, { x: 10, z: 8 }, { x: 14, z: 8 }],
  spawns: [
    { x: 4, z: 9 },
    { x: 20, z: 4 },
    { x: 35, z: 3.2 },
    { x: 15, z: 16 },
    { x: 7, z: 29 },
    { x: 22, z: 30 },
    { x: 36, z: 29 },
    { x: 31.2, z: 19 },
  ],
  boxes: [
    { x: 39.4, y: 0.75, z: 17.1, w: 4.4, h: 0.3, d: 5.2, color: "#6b4a32", pattern: "wood", collide: true, role: "trim" },
    // A low gallery bridges the stair landing. Leave a clear opening beneath the dining table.
    { ...B(37.2, 14.6, 4.3, 0.2, "#916340", { y: 0.9, h: 0.75, collide: true, pattern: "wood" }), role: "trim" },
    { ...B(19, 23, 7, 2.2, "#4a3626", { y: 0.76, h: 0.24, collide: true, pattern: "wood" }), role: "trim" },
    ...[19.2, 25.5].flatMap((x) => [23.15, 24.75].map((z) => B(x, z, 0.28, 0.28, "#4a3626", { h: 0.76, collide: true, pattern: "wood" }))),
    daylight(4, -0.5, 3.6, 0.2),
    daylight(12, -0.5, 3.6, 0.2),
    daylight(20, -0.5, 3.6, 0.2),
    daylight(38, -0.5, 2.4, 0.2),
    daylight(-0.5, 25, 0.2, 3.6),
    daylight(42.5, 23, 0.2, 4),
    daylight(42.5, 29, 0.2, 4),
    daylight(33, 32.5, 4, 0.2),
    daylight(39, 32.5, 4, 0.2),
  ],
};

const FENCE = { color: "#e8e2d2", pattern: "stripes" as Pattern, colors: ["#e8e2d2", "#cfc7b4"], thickness: 0.16, height: 1.15 };
const LOW_FENCE = { color: "#8a6a44", pattern: "wood" as Pattern, colors: ["#8a6a44", "#6f5232"], thickness: 0.14, height: 0.95 };
const BARN_WALL = { color: "#9b2f26", pattern: "wood" as Pattern, colors: ["#9b2f26", "#7d241d"], thickness: 0.34, height: 5 };
const SHED_WALL = { color: "#6f6a5c", pattern: "wood" as Pattern, colors: ["#6f6a5c", "#57534a"], thickness: 0.26, height: 2.8 };

/**
 * 농장: 낮은 울타리로 둘러싸인 마당(하늘·햇빛·긴 그림자), 어둡고 높은 헛간, 작은 창고,
 * 닭장·돼지우리. 헛간 안 그늘과 건초 더미 그늘이 위장에 유리하다.
 */
const farm: GameMap = {
  id: "farm",
  name: "과수원 농장",
  blurb: "동쪽 과수원과 남쪽 선별장, 헛간을 잇는 수레길입니다.",
  difficulty: "쉬움",
  kind: "outdoor",
  lighting: "day",
  sky: { top: "#5f9fe0", horizon: "#e9efd8", sun: { azimuth: 0.85, elevation: 0.95, color: "#fff2d6", intensity: 1.6 } },
  w: 48,
  d: 36,
  ceiling: 6,
  fog: "#e9efd8",
  floor: "#6f8f3a",
  floorPattern: "leaves",
  rooms: [
    {
      id: "barn",
      x: 4,
      z: 2,
      w: 16,
      d: 14,
      wall: BARN_WALL,
      light: 0.28,
      openings: [
        { kind: "arch", side: "s", at: 8, width: 3.4 },
        { kind: "door", side: "e", at: 7, width: 1.8 },
        { kind: "window", side: "w", at: 4, width: 1.6, sill: 1.8, height: 1.2 },
        { kind: "window", side: "w", at: 10, width: 1.6, sill: 1.8, height: 1.2 },
      ],
      ceiling: { style: "beams", color: "#4a3320", height: 5, fixtures: [{ x: 12, z: 9, kind: "pendant", on: false }] },
    },
    {
      id: "shed",
      x: 30,
      z: 22,
      w: 10,
      d: 8,
      wall: SHED_WALL,
      light: 0.25,
      openings: [{ kind: "door", side: "w", at: 4, width: 1.8 }],
      ceiling: { style: "concrete", color: "#5b574c", height: 2.8 },
    },
    { id: "coop", x: 28, z: 2, w: 12, d: 7, wall: LOW_FENCE, light: 1, openings: [{ kind: "gap", side: "w", at: 3.5, width: 2 }], ceiling: { open: true } },
    { id: "pen", x: 22, z: 22, w: 8, d: 8, wall: LOW_FENCE, light: 1, openings: [{ kind: "gap", side: "n", at: 4, width: 2.2 }], ceiling: { open: true } },
    { id: "sorting", x: 32, z: 31, w: 13, d: 4.5, wall: SHED_WALL, light: 0.55,
      openings: [{ kind: "arch", side: "w", at: 2, width: 2.2 }, { kind: "arch", side: "n", at: 10, width: 3 }],
      ceiling: { style: "beams", height: 3.2, fixtures: [{ x: 38, z: 33, kind: "pendant" }] } },
    { id: "yard", x: 0, z: 0, w: 48, d: 36, wall: FENCE, light: 1, openings: [{ kind: "gap", side: "s", at: 21, width: 3.6 }], ceiling: { open: true } },
  ],
  doors: [],
  gather: { x: 21, z: 19 },
  hunterSpawns: [{ x: 21, z: 30.5 }, { x: 19, z: 30.5 }, { x: 23, z: 30.5 }],
  spawns: [
    { x: 8.5, z: 10 },
    { x: 13.5, z: 6.5 },
    { x: 2, z: 20 },
    { x: 12, z: 26 },
    { x: 33.5, z: 21 },
    { x: 26, z: 12 },
    { x: 34, z: 27 },
    { x: 24, z: 26 },
  ],
  boxes: [],
};

const CONCRETE_WALL = { color: "#6b6f68", pattern: "bricks" as Pattern, colors: ["#6b6f68", "#565a53"], thickness: 0.4 };
const MOSS_WALL = { color: "#4f6b4a", pattern: "bricks" as Pattern, colors: ["#4f6b4a", "#3a5236"], thickness: 0.4 };
const GRAFFITI_WALL = { color: "#5a5f5c", pattern: "graffiti" as Pattern, colors: ["#5a5f5c", "#c0392b", "#3498db", "#f1c40f"], thickness: 0.4 };

/**
 * 하수도: 낮은 콘크리트 터널이 동서로 지나고, 북쪽에 펌프실·자재 창고(어둠)·맨홀 수직갱(빛 기둥),
 * 남쪽에 수로 통로·제어실·막다른 곳이 붙는다. 맨홀 빛 바깥의 어둠과 파이프 뒤가 은신처다.
 */
const sewer: GameMap = {
  id: "sewer",
  name: "하수도",
  blurb: "낮은 터널과 맨홀 빛. 파이프 뒤와 어둠에 녹아드세요.",
  difficulty: "보통",
  kind: "indoor",
  lighting: "dim",
  ceilingStyle: "concrete",
  w: 48,
  d: 36,
  ceiling: 2.8,
  fog: "#1c2320",
  floor: "#3d4a43",
  floorTexture: "/textures/sewer-concrete-v1.png",
  rooms: [
    {
      id: "pump",
      x: 0,
      z: 0,
      w: 22,
      d: 14,
      wall: CONCRETE_WALL,
      light: 0.4,
      openings: [
        { kind: "arch", side: "s", at: 11, width: 3 },
        { kind: "door", side: "e", at: 7, width: 1.8 },
      ],
      ceiling: { style: "concrete", color: "#4f534d", height: 3.2, fixtures: [{ x: 6, z: 4, kind: "spot" }, { x: 16, z: 10, kind: "spot" }] },
    },
    {
      id: "store",
      x: 22,
      z: 0,
      w: 16,
      d: 14,
      wall: MOSS_WALL,
      light: 0.12,
      openings: [{ kind: "door", side: "s", at: 8, width: 1.8 }],
      ceiling: { style: "concrete", color: "#3d423d", height: 2.8, fixtures: [{ x: 30, z: 7, kind: "spot", on: false }] },
    },
    {
      id: "shaft",
      x: 38,
      z: 0,
      w: 10,
      d: 14,
      wall: CONCRETE_WALL,
      light: 0.9,
      openings: [{ kind: "arch", side: "s", at: 5, width: 2.6 }],
      ceiling: { style: "concrete", color: "#4f534d", height: 3.2, fixtures: [{ x: 43, z: 7, kind: "spot" }] },
    },
    {
      id: "tunnel",
      x: 0,
      z: 14,
      w: 48,
      d: 6,
      wall: GRAFFITI_WALL,
      light: 0.3,
      ceiling: { style: "concrete", color: "#3a3f3b", height: 2.6, fixtures: [{ x: 8, z: 17, kind: "spot" }, { x: 24, z: 17, kind: "spot", on: false }, { x: 40, z: 17, kind: "spot" }] },
    },
    {
      id: "channel",
      x: 0,
      z: 20,
      w: 24,
      d: 16,
      wall: MOSS_WALL,
      light: 0.35,
      openings: [{ kind: "arch", side: "n", at: 12, width: 3 }, { kind: "arch", side: "e", at: 11, width: 2.4 }],
      ceiling: { style: "concrete", color: "#3d423d", height: 2.8, fixtures: [{ x: 6, z: 24, kind: "spot" }, { x: 18, z: 24, kind: "spot", on: false }] },
    },
    {
      id: "control",
      x: 24,
      z: 20,
      w: 14,
      d: 16,
      wall: CONCRETE_WALL,
      light: 0.5,
      openings: [
        { kind: "door", side: "n", at: 7, width: 1.8 },
        { kind: "door", side: "e", at: 8, width: 1.8 },
      ],
      ceiling: { style: "concrete", color: "#4f534d", height: 2.8, fixtures: [{ x: 28, z: 25, kind: "fluorescent" }, { x: 34, z: 31, kind: "fluorescent" }] },
    },
    {
      id: "deadend",
      x: 38,
      z: 20,
      w: 10,
      d: 16,
      wall: GRAFFITI_WALL,
      light: 0.1,
      openings: [{ kind: "arch", side: "n", at: 5, width: 2.4 }],
      ceiling: { style: "concrete", color: "#2f3431", height: 2.6, fixtures: [{ x: 43, z: 30, kind: "spot", on: false }] },
    },
  ],
  doors: [],
  gather: { x: 24, z: 17 },
  hunterSpawns: [{ x: 43, z: 6 }, { x: 41, z: 6 }, { x: 45, z: 6 }],
  spawns: [
    { x: 10, z: 5.8 },
    { x: 18, z: 11 },
    { x: 30, z: 4 },
    { x: 4, z: 17 },
    { x: 6, z: 24 },
    { x: 18, z: 32 },
    { x: 31, z: 30 },
    { x: 44, z: 28 },
  ],
  boxes: [
    // 맨홀: 천장의 빛 원판이 수직갱 바닥을 비춘다.
    { x: 43, y: 3.08, z: 7, w: 1.6, h: 0.08, d: 1.6, color: "#fff8d8", emissive: "#fff8d8", emissiveIntensity: 1.2, shape: "cylinder", collide: false, role: "fixture" },
  ],
};

const YELLOW_WALL = { color: "#e2d36a", pattern: "wallpaper" as Pattern, colors: ["#e2d36a", "#c9b84a"], thickness: 0.3 };
const OFFICE_WALL = { color: "#d8cf9c", pattern: "wallpaper" as Pattern, colors: ["#d8cf9c", "#c4b97e"], thickness: 0.3 };
const DARK_WALL = { color: "#8f8650", pattern: "wallpaper" as Pattern, colors: ["#8f8650", "#6f6838"], thickness: 0.3 };

/** Fluorescent tubes on a grid inside a room; `on: false` leaves a dark zone. */
function fluorescentGrid(room: { x: number; z: number; w: number; d: number }, spacing: number, on = true) {
  const out: { x: number; z: number; kind: "fluorescent"; on: boolean }[] = [];
  const nx = Math.max(1, Math.round(room.w / spacing));
  const nz = Math.max(1, Math.round(room.d / spacing));
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nz; j++) {
      out.push({ x: room.x + ((i + 0.5) * room.w) / nx, z: room.z + ((j + 0.5) * room.d) / nz, kind: "fluorescent", on });
    }
  }
  return out;
}

const BR = {
  lobby: { x: 0, z: 0, w: 16, d: 10 },
  copy: { x: 0, z: 10, w: 8, d: 8 },
  kitchen: { x: 8, z: 10, w: 8, d: 8 },
  corridorB: { x: 0, z: 18, w: 16, d: 4 },
  archive: { x: 0, z: 22, w: 16, d: 10 },
  lounge: { x: 0, z: 32, w: 16, d: 10 },
  spine: { x: 16, z: 0, w: 4, d: 42 },
  officeA: { x: 20, z: 0, w: 20, d: 14 },
  meeting: { x: 40, z: 0, w: 16, d: 12 },
  storage: { x: 40, z: 12, w: 16, d: 12 },
  officeB: { x: 20, z: 14, w: 20, d: 16 },
  breakroom: { x: 40, z: 24, w: 16, d: 6 },
  corridorC: { x: 20, z: 30, w: 36, d: 4 },
  officeC: { x: 20, z: 34, w: 20, d: 8 },
  server: { x: 40, z: 34, w: 16, d: 8 },
};

/**
 * 백룸: 56×42 사무실. 형광등 그리드 아래의 밝은 사무 구역, 창이 있는 회의실,
 * 형광등이 꺼진 창고·서버실·문서고, 좁은 탕비실·복사실, 긴 복도가 시야를 끊는다.
 */
const backrooms: GameMap = {
  id: "backrooms",
  name: "백룸",
  blurb: "노란 사무실. 꺼진 형광등 구역과 칸막이 사이에 숨으세요.",
  difficulty: "어려움",
  kind: "indoor",
  lighting: "fluorescent",
  ceilingStyle: "tiles",
  w: 56,
  d: 42,
  ceiling: 2.9,
  fog: "#8d8340",
  floor: "#c9b95a",
  rooms: [
    { id: "lobby", ...BR.lobby, wall: YELLOW_WALL, light: 0.8, openings: [{ kind: "arch", side: "e", at: 5, width: 2.4 }], ceiling: { style: "tiles", fixtures: [{ x: 5, z: 5, kind: "pendant" }, { x: 11, z: 5, kind: "pendant" }] } },
    { id: "copy", ...BR.copy, wall: OFFICE_WALL, light: 0.5, openings: [{ kind: "door", side: "s", at: 4, width: 1.8 }], ceiling: { style: "tiles", fixtures: fluorescentGrid(BR.copy, 5) } },
    { id: "kitchen", ...BR.kitchen, wall: OFFICE_WALL, light: 0.7, openings: [{ kind: "door", side: "s", at: 4, width: 1.8 }, { kind: "arch", side: "e", at: 4, width: 2 }], ceiling: { style: "tiles", fixtures: fluorescentGrid(BR.kitchen, 5) } },
    { id: "corridorB", ...BR.corridorB, wall: YELLOW_WALL, light: 0.35, openings: [{ kind: "arch", side: "e", at: 2, width: 2.4 }], ceiling: { style: "tiles", fixtures: [{ x: 4, z: 20, kind: "fluorescent" }, { x: 12, z: 20, kind: "fluorescent", on: false }] } },
    { id: "archive", ...BR.archive, wall: DARK_WALL, light: 0.12, openings: [{ kind: "arch", side: "e", at: 4.5, width: 2 }, { kind: "door", side: "n", at: 3, width: 1.8 }], ceiling: { style: "tiles", fixtures: fluorescentGrid(BR.archive, 6, false) } },
    { id: "lounge", ...BR.lounge, wall: YELLOW_WALL, light: 0.6, openings: [{ kind: "door", side: "n", at: 12, width: 1.8 }, { kind: "arch", side: "e", at: 5, width: 2.4 }], ceiling: { style: "tiles", fixtures: [{ x: 5, z: 37, kind: "pendant" }, { x: 11, z: 37, kind: "pendant" }] } },
    { id: "spine", ...BR.spine, wall: YELLOW_WALL, light: 0.55, ceiling: { style: "tiles", fixtures: [{ x: 18, z: 8, kind: "fluorescent" }, { x: 18, z: 20, kind: "fluorescent" }, { x: 18, z: 32, kind: "fluorescent" }, { x: 18, z: 38, kind: "fluorescent", on: false }] } },
    { id: "officeA", ...BR.officeA, wall: OFFICE_WALL, light: 0.75, openings: [{ kind: "arch", side: "w", at: 7, width: 2.4 }, { kind: "door", side: "e", at: 6, width: 1.8 }, { kind: "door", side: "s", at: 10, width: 1.8 }], ceiling: { style: "tiles", fixtures: fluorescentGrid(BR.officeA, 6) } },
    { id: "meeting", ...BR.meeting, wall: OFFICE_WALL, light: 0.95, openings: [{ kind: "window", side: "e", at: 3, width: 3, sill: 0.9, height: 1.5 }, { kind: "window", side: "e", at: 9, width: 3, sill: 0.9, height: 1.5 }, { kind: "door", side: "s", at: 8, width: 1.8 }], ceiling: { style: "tiles", fixtures: fluorescentGrid(BR.meeting, 6) } },
    { id: "storage", ...BR.storage, wall: DARK_WALL, light: 0.1, openings: [{ kind: "arch", side: "w", at: 6, width: 2.2 }, { kind: "door", side: "s", at: 8, width: 1.8 }], ceiling: { style: "tiles", fixtures: fluorescentGrid(BR.storage, 6, false) } },
    { id: "officeB", ...BR.officeB, wall: OFFICE_WALL, light: 0.65, openings: [{ kind: "arch", side: "w", at: 8, width: 2.4 }, { kind: "arch", side: "s", at: 10, width: 2.4 }], ceiling: { style: "tiles", fixtures: fluorescentGrid(BR.officeB, 6) } },
    { id: "breakroom", ...BR.breakroom, wall: YELLOW_WALL, light: 0.7, openings: [{ kind: "arch", side: "s", at: 8, width: 2.4 }], ceiling: { style: "tiles", fixtures: fluorescentGrid(BR.breakroom, 8) } },
    { id: "corridorC", ...BR.corridorC, wall: YELLOW_WALL, light: 0.45, ceiling: { style: "tiles", fixtures: [{ x: 26, z: 32, kind: "fluorescent" }, { x: 38, z: 32, kind: "fluorescent" }, { x: 50, z: 32, kind: "fluorescent" }] } },
    { id: "officeC", ...BR.officeC, wall: OFFICE_WALL, light: 0.6, openings: [{ kind: "arch", side: "n", at: 10, width: 2.4 }], ceiling: { style: "tiles", fixtures: fluorescentGrid(BR.officeC, 7) } },
    { id: "server", ...BR.server, wall: DARK_WALL, light: 0.2, openings: [{ kind: "door", side: "n", at: 8, width: 1.8 }], ceiling: { style: "tiles", fixtures: [{ x: 48, z: 38, kind: "spot" }] } },
  ],
  doors: [],
  gather: { x: 8.5, z: 5.5 },
  hunterSpawns: [{ x: 53.5, z: 9.5 }, { x: 52.2, z: 9.5 }, { x: 54.8, z: 9.5 }],
  spawns: [
    { x: 4, z: 5 },
    { x: 12.5, z: 12.7 },
    { x: 7.5, z: 26.7 },
    { x: 5, z: 37 },
    { x: 30, z: 10.5 },
    { x: 36, z: 22 },
    { x: 30, z: 38 },
    { x: 52.5, z: 28.5 },
  ],
  boxes: [
    ...([[4, 18.2, "#3486b9"], [48, 33.8, "#209988"], [48, 30.2, "#b74b4d"], [16.2, 26.5, "#a25492"]] as const).map(([x, z, color]) =>
      ({ ...B(x - 1.3, z - 0.15, 2.6, 0.3, color, { h: 0.05, collide: false }), role: "decal" as const })),
    // 회의실 창 밖의 "낮 빛": 창 너머에 밝은 발광 패널을 두어 창이 실제로 빛나게 한다.
    { x: 56.5, y: 1.65, z: 3, w: 0.2, h: 1.7, d: 3.6, color: "#fff4cc", emissive: "#fff4cc", emissiveIntensity: 1, collide: false, role: "fixture" },
    { x: 56.5, y: 1.65, z: 9, w: 0.2, h: 1.7, d: 3.6, color: "#fff4cc", emissive: "#fff4cc", emissiveIntensity: 1, collide: false, role: "fixture" },
  ],
};

const barrel = (x: number, z: number, color = "#b03a2e", size = 1.3): BoxDef =>
  B(x, z, size, size, color, { h: 1.2, collide: true, prop: "barrel", shape: "cylinder" });
const PLANT_WALL = { color: "#cdd3cf", pattern: "bricks" as Pattern, colors: ["#cdd3cf", "#b7beba"], thickness: 0.34 };
const PAINT_WALL = { color: "#f0ecdf", pattern: "tiles" as Pattern, colors: ["#f0ecdf", "#dcd7c8"], thickness: 0.34 };
const DEPOT_WALL = { color: "#a3a8a6", pattern: "bricks" as Pattern, colors: ["#a3a8a6", "#8f9593"], thickness: 0.34 };
const CARDBOARD = "#c9a06c", STEEL = "#7d98ab", ORANGE = "#c4622d", YELLOW = "#d3a52b", GREEN = "#6a9f76";
const HAZARD = ["#d3a52b", "#2b2b2b"];

/** Parts box, exactly the size of the cube body (the renderer rounds both corners alike). */
const PARTS_BOX = 0.9;
/** Box spacing in a row: a skipped box leaves a slot the cube body fits into, evenly spaced. */
const PARTS_PITCH = 1.15;

/** A row of stacked parts boxes along x. `heights` counts boxes per column; 0 leaves an empty slot. */
function partsRow(x: number, z: number, heights: number[], colors: string[], y = 0): BoxDef[] {
  return heights.flatMap((count, col) => Array.from({ length: count }, (_, level) =>
    B(x + col * PARTS_PITCH, z, PARTS_BOX, PARTS_BOX, colors[(col + level) % colors.length], { y: y + level * PARTS_BOX, h: PARTS_BOX, collide: true })));
}

/**
 * 공장(34×26m, 2~4인용): 조립장·도색실·통로·자재 창고(어둠)·출하장이 고리로 이어진다.
 * 부품 상자는 큐브 체형과 크기가 같고 줄마다 빈칸이 있어, 큐브는 빈칸이나 상자 위를 채우고
 * 사람 체형은 기계·기둥·가림판에 붙어 숨는다. 상자 위에는 장식을 올리지 않는다.
 */
const factory: GameMap = {
  id: "factory",
  name: "공장",
  blurb: "2~4인용. 부품 상자 사이 빈칸에 큐브로 끼어들거나 기계에 붙어 숨으세요.",
  difficulty: "보통",
  kind: "indoor",
  lighting: "fluorescent",
  ceilingStyle: "concrete",
  w: 34,
  d: 26,
  ceiling: 4,
  fog: "#6f7672",
  floor: "#c9c8bf",
  floorPattern: "tiles",
  rooms: [
    { id: "assembly", x: 0, z: 0, w: 20, d: 15, wall: PLANT_WALL, light: 0.85,
      openings: [{ kind: "arch", side: "s", at: 4, width: 2.6 }, { kind: "door", side: "s", at: 18, width: 1.8 }],
      ceiling: { style: "concrete", fixtures: fluorescentGrid({ x: 0, z: 0, w: 20, d: 15 }, 7) } },
    { id: "paint", x: 20, z: 0, w: 14, d: 12, wall: PAINT_WALL, light: 0.7,
      openings: [{ kind: "arch", side: "w", at: 4, width: 3 }, { kind: "arch", side: "s", at: 10, width: 2.6 }],
      ceiling: { style: "concrete", fixtures: fluorescentGrid({ x: 20, z: 0, w: 14, d: 12 }, 7) } },
    { id: "passage", x: 20, z: 12, w: 14, d: 3, wall: PLANT_WALL, light: 0.4,
      openings: [{ kind: "arch", side: "w", at: 1.5, width: 2 }, { kind: "arch", side: "s", at: 4, width: 2.6 }],
      ceiling: { style: "concrete", fixtures: [{ x: 27, z: 13.5, kind: "fluorescent" }] } },
    { id: "parts", x: 0, z: 15, w: 16, d: 11, wall: DEPOT_WALL, light: 0.2,
      openings: [{ kind: "arch", side: "e", at: 6, width: 2.4 }],
      ceiling: { style: "concrete", fixtures: [{ x: 4, z: 20.5, kind: "spot" }, { x: 12, z: 20.5, kind: "spot", on: false }] } },
    { id: "shipping", x: 16, z: 15, w: 18, d: 11, wall: DEPOT_WALL, light: 0.6,
      ceiling: { style: "concrete", fixtures: [{ x: 20, z: 20.5, kind: "pendant" }, { x: 30, z: 20.5, kind: "pendant" }] } },
  ],
  doors: [],
  gather: { x: 16.5, z: 6 },
  hunterSpawns: [{ x: 18.2, z: 24.2 }, { x: 19.6, z: 24.2 }, { x: 18.2, z: 22.8 }],
  spawns: [
    { x: 2, z: 2.6 }, { x: 9, z: 12 }, { x: 22, z: 1.8 }, { x: 31.5, z: 10 },
    { x: 7.5, z: 20.4 }, { x: 13.5, z: 19.6 }, { x: 24.4, z: 17 }, { x: 31.5, z: 24.4 },
  ],
  boxes: [
    // 조립장: 컨베이어 두 줄(위에도 빈칸), 가운데 프레스, 기둥, 벽가 부품 상자
    ...[3.5, 9.5].map((z) => B(4, z, 8, 1.1, "#3b4046", { h: 0.5, collide: true, pattern: "stripes", colors: ["#3b4046", "#2d3136"] })),
    ...partsRow(4.6, 3.6, [1, 0, 1, 1, 0, 1], [STEEL, CARDBOARD], 0.5),
    ...partsRow(4.6, 9.6, [1, 1, 0, 1, 0, 1], [ORANGE, STEEL], 0.5),
    B(6.5, 6.3, 3.2, 1.5, "#93ab9c", { h: 2.2, collide: true, pattern: "dots", colors: ["#93ab9c", "#76907f"] }),
    B(14.2, 1.2, 2.2, 1.6, STEEL, { h: 2.2, collide: true, pattern: "check", colors: [STEEL, "#66808f"] }),
    B(14.2, 9, 2.2, 2, "#93ab9c", { h: 2.2, collide: true, pattern: "dots", colors: ["#93ab9c", "#76907f"] }),
    B(13, 6.2, 0.8, 0.8, YELLOW, { h: 4, collide: true, shape: "cylinder", pattern: "stripes", colors: HAZARD }),
    B(0.35, 6, 0.7, 3, STEEL, { h: 2, collide: true, pattern: "stripes", colors: [STEEL, "#66808f"] }),
    ...partsRow(5, 0.58, [1, 1, 0, 1, 2, 0, 1], [CARDBOARD, ORANGE, STEEL]),
    ...partsRow(0.4, 13.6, [2, 1], [CARDBOARD, STEEL]),
    ...partsRow(9.5, 13.6, [1, 0, 1, 2], [STEEL, CARDBOARD]),
    // 도색실: 색색의 상자 묶음, 위험 줄무늬 가림판, 도료 탱크와 드럼
    ...partsRow(25, 2.6, [1, 1, 0], [ORANGE, YELLOW, GREEN]), ...partsRow(25, 3.75, [1, 0, 1], [GREEN, STEEL, ORANGE]),
    ...partsRow(29.6, 6, [0, 1, 1], [YELLOW, GREEN, ORANGE]), ...partsRow(29.6, 7.15, [1, 1, 0], [STEEL, YELLOW]),
    B(23.4, 6.8, 0.3, 4, YELLOW, { h: 2.4, collide: true, pattern: "stripes", colors: HAZARD }),
    B(28.6, 0.6, 0.3, 3.6, "#e6e2d6", { h: 2.4, collide: true, pattern: "graffiti", colors: ["#e6e2d6", ORANGE, STEEL, GREEN] }),
    B(31.8, 1, 1.6, 1.6, GREEN, { h: 2.4, collide: true, shape: "cylinder" }),
    barrel(20.6, 10.2, ORANGE, 1.2), barrel(22, 10.3, GREEN, 1.2),
    ...partsRow(24.4, 10.7, [1, 1, 0], [YELLOW, ORANGE]),
    // 통로
    B(27, 14.2, 1.8, 0.55, STEEL, { h: 1.9, collide: true, pattern: "stripes", colors: [STEEL, "#66808f"] }),
    ...partsRow(32.7, 12.5, [1], [CARDBOARD]),
    // 자재 창고(어둠): 높낮이가 다른 상자 줄과 선반
    ...partsRow(1.6, 17.8, [2, 1, 0, 2, 2], [CARDBOARD, "#b48a55"]),
    B(9, 17.9, 4, 0.7, "#5a5f64", { h: 2.2, collide: true, pattern: "books", colors: ["#5a5f64", CARDBOARD] }),
    ...partsRow(3.4, 21.9, [1, 2, 0, 1, 2, 0, 1], [CARDBOARD, STEEL, "#b48a55"]),
    ...partsRow(0.58, 24.5, [1, 0, 2, 1], [STEEL, CARDBOARD]),
    ...partsRow(9, 24.5, [2, 1, 0, 1, 2], [CARDBOARD, "#b48a55", ORANGE]),
    // 출하장: 출고 대기 상자 묶음, 가림판, 지게차 크기 장비, 포장 비닐 롤, 셔터
    ...partsRow(20.4, 18.6, [1, 2, 0], [CARDBOARD, STEEL]), ...partsRow(20.4, 19.75, [0, 1, 1], [CARDBOARD, ORANGE]),
    ...partsRow(27.6, 18.6, [2, 0, 1], [CARDBOARD, GREEN]), ...partsRow(27.6, 19.75, [1, 1, 0], [STEEL, CARDBOARD]),
    ...partsRow(21.8, 24.4, [1, 0, 1, 2], [CARDBOARD, "#b48a55"]),
    B(25.6, 19.4, 0.3, 3.4, YELLOW, { h: 2.4, collide: true, pattern: "stripes", colors: HAZARD }),
    B(27.8, 22.4, 2.4, 1.3, ORANGE, { h: 1.9, collide: true, pattern: "check", colors: [ORANGE, "#a65226"] }),
    ...[0, 1.2].map((dx) => B(31.2 + dx, 15.6, 1, 1, "#d7dde0", { h: 1.6, collide: true, shape: "cylinder" })),
    ...[20, 27].map((x) => ({ ...B(x, 25.74, 4.5, 0.06, "#8b9299", { h: 3, collide: false, pattern: "stripes", colors: ["#8b9299", "#757c83"] }), role: "trim" as const })),
  ],
};

const laundry: GameMap = {
  id: "laundry", name: "야간 세탁소", difficulty: "보통",
  blurb: "세탁기 창, 줄무늬 빨래와 수건 더미에 몸을 맞춰 보세요.",
  kind: "indoor", lighting: "fluorescent", ceilingStyle: "tiles",
  w: 32, d: 26, ceiling: 3.6, fog: "#233548", floor: "#819794", floorPattern: "tiles",
  rooms: [
    { id: "wash", x: 0, z: 0, w: 21, d: 19, wall: { ...TILE_WALL, color: "#badbd7", colors: ["#badbd7", "#7fbdbb"] }, light: 0.9,
      openings: [{ kind: "arch", side: "e", at: 4, width: 3 }, { kind: "arch", side: "e", at: 16, width: 3 },
        { kind: "door", side: "s", at: 4, width: 2 }, { kind: "arch", side: "s", at: 17, width: 2.4 }],
      ceiling: { style: "tiles", fixtures: fluorescentGrid({ x: 0, z: 0, w: 21, d: 19 }, 6) } },
    { id: "dry", x: 21, z: 0, w: 11, d: 19, wall: { ...RED_WALL, colors: ["#c77969", "#9e514b"] }, light: 0.55,
      openings: [{ kind: "door", side: "s", at: 6, width: 2 }],
      ceiling: { style: "plaster", fixtures: [{ x: 26, z: 5, kind: "pendant" }, { x: 26, z: 14, kind: "pendant" }] } },
    { id: "service", x: 0, z: 19, w: 32, d: 7, wall: { ...TILE_WALL, colors: ["#3d556a", "#2b4657"] }, light: 0.3,
      ceiling: { style: "concrete", fixtures: [{ x: 7, z: 22, kind: "spot" }, { x: 23, z: 22, kind: "spot" }] } },
  ],
  gather: { x: 10.5, z: 14.5 }, doors: [],
  hunterSpawns: [{ x: 10, z: 23 }, { x: 8, z: 23 }, { x: 12, z: 23 }],
  spawns: [{ x: 10, z: 12 }, { x: 3, z: 3 }, { x: 18, z: 8 }, { x: 4, z: 15 },
    { x: 27, z: 4 }, { x: 25, z: 16 }, { x: 4, z: 23 }, { x: 29, z: 22 }],
  boxes: [
    ...[4, 9].flatMap((z) => [2, 4, 6, 13, 15, 17].map((x) =>
      B(x, z, 1.9, 1.5, z === 4 ? "#dceeea" : "#68afa9", { h: 2.1, prop: "washer", collide: true }))),
    ...[7, 12].flatMap((z) => [22.5, 25, 27.5].map((x) =>
      ({ ...B(x, z, 2.35, 0.24, "#ffd7b8", { h: 2.3, y: 0.5, pattern: "stripes", colors: ["#ffddba", "#cd695a"], collide: false }), role: "trim" as const }))),
    ...[7, 12].map((z) => ({ ...B(21.2, z, 10.6, 0.22, "#6b7375", { y: 2.8, h: 0.12, collide: false }), role: "trim" as const })),
    ...[1, 5, 14, 19, 24, 28].map((x, i) => B(x, 24, 2.6, 1.4, "#528e99", {
      h: i % 2 ? 1.8 : 0.9, collide: true, pattern: "stripes", colors: ["#528e99", "#cce6dc"] })),
    // Offset the towel racks so the service aisle has two exits without a clear shot along its length.
    ...[6.2, 13.4].map((x) => B(x, 22.2, 0.8, 1.65, "#355167", {
      h: 1.95, collide: true, pattern: "stripes", colors: ["#355167", "#a0c6c4"] })),
    ...[7, 13, 21].map((x) => B(x, 19.6, 2, 1.2, "#355167", { h: 2.1, collide: true, pattern: "check" })),
    B(1, 12, 1.6, 5, "#e8a862", { h: 1.1, collide: true, pattern: "wood" }),
    B(15, 14, 4, 1.6, "#e8a862", { h: 1.1, collide: true, pattern: "wood" }),
  ],
};

const GALLERY_WHITE = { color: "#ece8de", pattern: "wallpaper" as Pattern, colors: ["#ece8de", "#ddd7c9"], thickness: 0.34 };
const GALLERY_TEAL = { color: "#2f5d62", pattern: "wallpaper" as Pattern, colors: ["#2f5d62", "#264d52"], thickness: 0.34 };
const GALLERY_RED = { color: "#7d2e2e", pattern: "wallpaper" as Pattern, colors: ["#7d2e2e", "#692525"], thickness: 0.34 };
const STORE_WALL = { color: "#5d5a52", pattern: "bricks" as Pattern, colors: ["#5d5a52", "#4b4943"], thickness: 0.34 };

/**
 * 한밤의 미술관(72×56m): 탁 트인 중앙 홀(천장 5.5m)을 반개방 전시실 셋(조각·현대미술·기념품)과
 * 좁고 어두운 구역 둘(수장고·복원 작업실)이 둘러싼다. 0.9m 좌대·상자형 설치작품이 많아
 * 큐브 체형이 섞이기 좋고, 액자·체커·줄무늬 표면이 무늬 복사를 쓸 맛 나게 한다.
 */
const gallery: GameMap = {
  id: "gallery",
  name: "한밤의 미술관",
  blurb: "넓은 중앙 홀에서 좌대와 설치작품 사이에 섞여 보세요. 수장고는 어둡습니다.",
  difficulty: "보통",
  kind: "indoor",
  lighting: "fluorescent",
  ceilingStyle: "plaster",
  w: 72,
  d: 56,
  // One height for every room: a taller room's wall would own the shared plane and close
  // the neighbours' openings (see mergeWallLines).
  ceiling: 5.5,
  fog: "#1d1f24",
  floor: "#d9d3c5",
  floorPattern: "tiles",
  rooms: [
    {
      id: "hall",
      x: 20, z: 0, w: 32, d: 38,
      wall: GALLERY_WHITE,
      light: 0.9,
      openings: [
        { kind: "gap", side: "w", at: 6, width: 4 },
        { kind: "gap", side: "w", at: 17, width: 4 },
        { kind: "door", side: "w", at: 31, width: 1.8 },
        { kind: "gap", side: "e", at: 6, width: 4 },
        { kind: "gap", side: "e", at: 17, width: 4 },
        { kind: "arch", side: "e", at: 31, width: 3 },
        { kind: "gap", side: "s", at: 16, width: 6 },
      ],
      ceiling: { style: "plaster", color: "#f1eee6", fixtures: [{ x: 28, z: 10, kind: "pendant" }, { x: 44, z: 10, kind: "pendant" }, { x: 36, z: 30, kind: "pendant" }] },
    },
    {
      id: "sculpture",
      x: 0, z: 0, w: 20, d: 24,
      wall: GALLERY_TEAL,
      light: 0.6,
      openings: [{ kind: "door", side: "s", at: 10, width: 1.8 }],
      ceiling: { style: "plaster", color: "#e6e3da", fixtures: [{ x: 10, z: 12, kind: "spot" }] },
    },
    {
      id: "modern",
      x: 52, z: 0, w: 20, d: 24,
      wall: GALLERY_WHITE,
      light: 0.65,
      openings: [{ kind: "arch", side: "s", at: 10, width: 3 }],
      ceiling: { style: "plaster", color: "#f1eee6", fixtures: [{ x: 62, z: 12, kind: "spot" }] },
    },
    {
      id: "storage",
      x: 0, z: 24, w: 20, d: 14,
      wall: STORE_WALL,
      light: 0.35,
      openings: [{ kind: "door", side: "s", at: 10, width: 1.8 }],
      ceiling: { style: "concrete", color: "#7a786f", fixtures: [{ x: 10, z: 31, kind: "fluorescent", on: false }] },
    },
    {
      id: "shop",
      x: 52, z: 24, w: 20, d: 14,
      wall: GALLERY_RED,
      light: 0.7,
      openings: [{ kind: "arch", side: "s", at: 10, width: 3 }],
      ceiling: { style: "plaster", color: "#efe6dc" },
    },
    {
      id: "restoration",
      x: 0, z: 38, w: 28, d: 18,
      wall: STORE_WALL,
      light: 0.3,
      openings: [{ kind: "door", side: "e", at: 9, width: 1.8 }],
      ceiling: { style: "beams", color: "#4a4238", fixtures: [{ x: 14, z: 47, kind: "spot" }] },
    },
    {
      id: "lobby",
      x: 28, z: 38, w: 44, d: 18,
      wall: GALLERY_WHITE,
      light: 0.8,
      ceiling: { style: "plaster", color: "#f1eee6", fixtures: [{ x: 50, z: 47, kind: "pendant" }] },
    },
  ],
  doors: [],
  gather: { x: 50, z: 46 },
  hunterSpawns: [{ x: 50, z: 50 }, { x: 47, z: 50 }, { x: 53, z: 50 }],
  spawns: [
    { x: 24, z: 4 },
    { x: 48, z: 4 },
    { x: 24, z: 34 },
    { x: 48, z: 34 },
    { x: 30, z: 20 },
    { x: 43, z: 21 },
    { x: 10, z: 7 },
    { x: 65, z: 11 },
  ],
  boxes: [],
};

function clearSpawns(map: GameMap): GameMap {
  const cols = [...mapColliders(map), ...(map.doors ?? []).flatMap((d) => doorColliders(d))];
  const bounds = { w: map.w, d: map.d };
  const fix = (p: { x: number; z: number }) => resolveStuck(p.x, p.z, 0.45, cols, bounds);
  return {
    ...map,
    spawns: map.spawns.map(fix),
    hunterSpawns: map.hunterSpawns.map(fix),
  };
}

const partitionTheme = { color: "#e2d36a", pattern: "wallpaper" as Pattern, colors: ["#e2d36a", "#c9b84a"] };
const partition = (x: number, z: number, w: number, d: number): BoxDef =>
  B(x, z, w, d, partitionTheme.color, { h: 1.7, collide: true, pattern: partitionTheme.pattern, colors: partitionTheme.colors });
const desk = (x: number, z: number): BoxDef =>
  B(x, z, 1.8, 0.9, "#6d5c3a", { h: 0.78, collide: true, prop: "coffeeTable", collider: { w: 1.66, d: 0.8 }, pattern: "wood" });
const chair = (x: number, z: number, color = "#8c7742"): BoxDef =>
  B(x, z, 1.4, 0.9, color, { h: 0.95, collide: true, prop: "chair", pattern: "wood" });
const cabinet = (x: number, z: number, color = "#5a5a5a"): BoxDef =>
  B(x, z, 0.9, 0.6, color, { h: 1.5, collide: true });

/**
 * Extra cover for the larger (harder) arenas, placed in arena coordinates after the
 * spread so cover density stays close to the 8-player baseline as the area grows.
 * Candidates that would overlap existing colliders or crowd a spawn are dropped;
 * `droppedExtraCover` lets the audit script report them.
 */
function extraCover(map: GameMap): BoxDef[] {
  if (map.id === "gallery") {
    /**
     * 0.9m plinth, the same size as the cube body. Every other one carries a bust, so a bare
     * plinth is ordinary and a cube-shaped hider does not stand out for missing its ball.
     */
    let plinths = 0;
    const plinth = (x: number, z: number, color = "#e8e4da", bust = plinths++ % 2 === 0): BoxDef[] => [
      B(x, z, 0.9, 0.9, color, { h: 0.9, collide: true }),
      ...(bust ? [B(x + 0.2, z + 0.2, 0.5, 0.5, "#9aa0a6", { y: 0.9, h: 0.6, shape: "sphere" as const, collide: false })] : []),
    ];
    const bench = (x: number, z: number) => B(x, z, 2.4, 0.6, "#5a4632", { h: 0.45, collide: true, pattern: "wood" });
    /** Wall art: thin, non-colliding canvas with a bold pattern. */
    const art = (x: number, z: number, w: number, d: number, pattern: Pattern, colors: string[], h = 1.6) =>
      B(x, z, w, d, colors[0], { y: 1, h, collide: false, pattern, colors });
    /** Free-standing display wall, hung on both sides. */
    const panel = (x: number, z: number, w: number, d: number, pattern: Pattern, colors: string[]) =>
      B(x, z, w, d, colors[0], { h: 2.6, collide: true, pattern, colors });
    /** 2×2 installation of patterned 0.9m cubes: a cube body hides as the fifth. */
    const cubes = (x: number, z: number, looks: [Pattern, string[]][]) =>
      looks.map(([pattern, colors], i) => B(x + (i % 2) * 0.95, z + Math.floor(i / 2) * 0.95, 0.9, 0.9, colors[0], { h: 0.9, collide: true, pattern, colors }));
    const crate = (x: number, z: number, size = 1.2, h = 1) => B(x, z, size, size, "#6b5536", { h, collide: true, pattern: "wood" });
    // Free-standing aisle racks (not wall furniture): boxed artworks on steel shelving.
    const rack = (x: number, z: number) => B(x, z, 4, 0.6, "#6e6a60", { h: 2.2, collide: true, pattern: "books", colors: ["#6e6a60", "#8a6a44"] });
    const showcase = (x: number, z: number) => B(x, z, 1.6, 0.8, "#efece4", { h: 1, collide: true, pattern: "dots", colors: ["#efece4", "#c8c2b4"] });
    const plant = (x: number, z: number) =>
      B(x, z, 1.3, 1.3, "#2c6e4a", { h: 1.5, collide: true, prop: "plant", pattern: "leaves", colors: ["#2c6e4a", "#1e4d32"] });
    const CHECK: [Pattern, string[]] = ["check", ["#1f1f1f", "#f2efe6"]];
    const STRIPE: [Pattern, string[]] = ["stripes", ["#d9443a", "#f2efe6"]];
    const DOTS: [Pattern, string[]] = ["dots", ["#2f6fb3", "#f2c94c"]];
    const TILE: [Pattern, string[]] = ["tiles", ["#e9c46a", "#d4a73f"]];
    return [
      // 중앙 홀: 큰 조형물 받침, 벤치, 좌대, 양면 전시벽, 북쪽 벽의 대형 액자
      B(33, 16, 6, 6, "#cfc8b8", { h: 0.06, collide: false, pattern: "tiles", colors: ["#cfc8b8", "#bdb5a3"] }),
      B(34.5, 17.5, 3, 3, "#8a8f96", { h: 4.2, collide: true, shape: "cylinder" }),
      bench(24, 10), bench(24, 26), bench(45, 10), bench(45, 26),
      ...plinth(27, 5), ...plinth(42, 5), ...plinth(28, 30), ...plinth(42, 30), ...plinth(37, 33, "#2b2b2b"), ...plinth(26, 17), ...plinth(47, 17, "#2b2b2b"),
      panel(29, 8, 4, 0.3, ...CHECK), panel(39, 27, 4, 0.3, ...STRIPE),
      // 홀 가운데 섬: 양면 전시벽·무늬 큐브·좌대·진열장으로 빈 바닥을 끊는다
      panel(31.5, 23, 0.3, 4, "wallpaper", ["#ece8de", "#ddd7c9"]), panel(41.5, 11, 0.3, 4, ...TILE),
      ...cubes(25, 21.5, [DOTS, TILE, CHECK, STRIPE]), ...cubes(44.5, 23.5, [STRIPE, CHECK, TILE, DOTS]),
      ...plinth(31, 12), ...plinth(41, 25, "#2b2b2b"), showcase(36.5, 25.5),
      art(23, 0.2, 3, 0.06, ...DOTS, 2), art(30, 0.2, 3, 0.06, ...CHECK, 2), art(40, 0.2, 3, 0.06, ...STRIPE, 2), art(46, 0.2, 3, 0.06, ...TILE, 2),
      // 조각 전시실: 좌대 줄과 칸막이, 서쪽 벽 액자
      ...plinth(3, 3), ...plinth(7, 3, "#2b2b2b"), ...plinth(11, 3), ...plinth(15, 3, "#2b2b2b"),
      ...plinth(3, 12), ...plinth(15, 12), ...plinth(5, 18, "#2b2b2b"), ...plinth(13, 19),
      panel(9.4, 12, 0.3, 5, "wallpaper", ["#2f5d62", "#264d52"]),
      bench(7, 21.6),
      art(0.2, 4, 0.06, 2.4, ...STRIPE), art(0.2, 11, 0.06, 2.4, ...CHECK), art(0.2, 18, 0.06, 2.4, ...DOTS),
      // 현대미술관: 무늬 큐브 설치작품과 낙서 칸막이, 동쪽 벽 액자
      ...cubes(55, 3, [CHECK, STRIPE, DOTS, TILE]),
      ...cubes(66, 3, [DOTS, CHECK, TILE, STRIPE]),
      ...cubes(59, 13, [STRIPE, TILE, CHECK, DOTS]),
      ...cubes(55, 19, [TILE, DOTS, STRIPE, CHECK]),
      ...cubes(67, 18, [CHECK, CHECK, STRIPE, STRIPE]),
      panel(62, 6, 0.3, 5, "graffiti", ["#3c3f44", "#e74c3c", "#f1c40f", "#3498db"]),
      art(71.74, 6, 0.06, 3, ...TILE), art(71.74, 14, 0.06, 3, ...DOTS),
      // 수장고(어둠): 선반 두 줄, 남쪽의 포장 상자
      rack(2, 27), rack(7, 27), rack(13, 27),
      rack(2, 31.5), rack(7, 31.5), rack(13, 31.5),
      crate(2, 35.4), crate(3.4, 35.6, 1, 0.8), crate(14, 35.4), crate(16.3, 35.5, 1, 1.3), crate(5.6, 35.6, 0.9, 0.9),
      // 기념품 가게: 진열대·진열장·계산대
      B(55, 27, 2.4, 1.2, "#c9b28f", { h: 0.9, collide: true, pattern: "dots", colors: ["#c9b28f", "#7d2e2e"] }),
      B(65.5, 27, 2.4, 1.2, "#c9b28f", { h: 0.9, collide: true, pattern: "stripes", colors: ["#c9b28f", "#7d2e2e"] }),
      showcase(55.5, 32), showcase(60, 32.5), showcase(66, 32),
      B(68, 35.6, 3, 0.8, "#4a3626", { h: 1.05, collide: true, pattern: "wood" }),
      // 복원 작업실(어둠): 작업대, 캔버스 더미, 상자
      B(3, 45.5, 4, 1.2, "#6b5536", { h: 0.9, collide: true, pattern: "wood" }),
      B(12, 45.5, 4, 1.2, "#6b5536", { h: 0.9, collide: true, pattern: "wood" }),
      B(19, 40.4, 0.3, 1.8, "#d9d3c5", { h: 1.4, collide: true, pattern: "stripes", colors: ["#d9d3c5", "#8a6a44"] }),
      B(20, 40.4, 0.3, 1.8, "#e9c46a", { h: 1.2, collide: true, pattern: "check", colors: ["#e9c46a", "#3a3a3a"] }),
      crate(2, 40.5), crate(3.5, 40.8, 1, 0.8), crate(6, 52.5, 1.4, 1.2), crate(10, 53, 1, 1), crate(22, 50.5, 1.2, 1.4), crate(24.4, 52.2, 1, 0.9),
      ...plinth(16, 52, "#3a3a3a", false), ...plinth(17.2, 52, "#3a3a3a", false),
      // 로비: 매표소, 벤치, 안내판, 화분
      B(34, 51.5, 6, 1, "#4a3626", { h: 1.1, collide: true, pattern: "wood" }),
      bench(32, 43), bench(60, 44),
      panel(57, 49, 3, 0.3, ...CHECK),
      plant(29, 53.5), plant(69.5, 40), plant(69.5, 53.5),
    ];
  }
  if (map.id === "backrooms") {
    const sofa = (x: number, z: number, color = "#8c7742") =>
      B(x, z, 3.4, 1.25, color, { h: 0.95, collide: true, prop: "sofa", collider: { w: 3.2, d: 1.12 } });
    const armchair = (x: number, z: number, color = "#8c7742") => B(x, z, 1.6, 1.4, color, { h: 0.95, collide: true, prop: "armchair" });
    const table = (x: number, z: number) =>
      B(x, z, 2.2, 1.4, "#6d5c3a", { h: 0.72, collide: true, prop: "coffeeTable", collider: { w: 2.02, d: 1.2 }, pattern: "wood" });
    const plant = (x: number, z: number) =>
      B(x, z, 1.3, 1.3, "#53734c", { h: 1.5, collide: true, prop: "plant", pattern: "leaves", colors: ["#53734c", "#354e30"] });
    const lamp = (x: number, z: number) => B(x, z, 1.1, 1.1, "#d6c57c", { h: 2.6, collide: true, prop: "floorLamp", shape: "cylinder" });
    const shelf = (x: number, z: number) =>
      B(x, z, 2.4, 0.65, "#6d5c3a", { h: 2.2, collide: true, prop: "bookshelf", collider: { w: 2.2, d: 0.58 }, pattern: "wood" });
    const rack = (x: number, z: number) =>
      B(x, z, 4, 0.6, "#7a7f86", { h: 2.2, collide: true, prop: "bookshelf", collider: { w: 3.8, d: 0.54 } });
    const server = (x: number, z: number) => B(x, z, 1, 1.2, "#26313a", { h: 2.1, collide: true, pattern: "dots", colors: ["#26313a", "#4fd1c5"] });
    const crate = (x: number, z: number, size = 1.2, h = 1) => B(x, z, size, size, "#5b4b32", { h, collide: true, pattern: "wood" });
    /** Three-sided cubicle: two partitions plus a desk and chair tucked inside. */
    const pod = (x: number, z: number) => [
      partition(x, z, 0.16, 5),
      partition(x + 0.16, z + 5.16, 4.84, 0.16),
      desk(x + 1, z + 1.5),
      chair(x + 1.4, z + 2.8),
    ];
    return [
      // 로비: 안내 데스크와 소파
      B(6, 2, 4, 1, "#3a3a3a", { h: 1.1, collide: true }),
      sofa(2, 8.5),
      armchair(12, 7),
      plant(14, 1.5),
      lamp(1, 1),
      // 복사실
      B(1, 11, 1.2, 0.8, "#6e6e6e", { h: 1.3, collide: true }),
      cabinet(6.5, 11),
      cabinet(6.5, 12),
      desk(1, 15),
      chair(1.4, 16.2),
      // 탕비실
      B(8.5, 10.5, 5, 0.7, "#cfd3c8", { h: 0.9, collide: true }),
      B(14.5, 10.6, 0.9, 0.8, "#e9ece6", { h: 1.9, collide: true }),
      table(10.8, 14),
      chair(9.5, 15.8),
      chair(13, 15.8),
      // 복도 B
      cabinet(13, 18.4),
      // 문서고: 등을 맞댄 서가 두 줄(양면 서가)과 남쪽 벽의 캐비닛
      shelf(2, 24),
      shelf(5, 24),
      shelf(9, 24),
      shelf(12, 24),
      shelf(2, 24.66),
      shelf(5, 24.66),
      shelf(9, 24.66),
      shelf(12, 24.66),
      shelf(2, 28),
      shelf(5, 28),
      shelf(9, 28),
      shelf(12, 28),
      shelf(2, 28.66),
      shelf(5, 28.66),
      shelf(9, 28.66),
      shelf(12, 28.66),
      cabinet(1, 31.2),
      cabinet(2, 31.2),
      crate(13.5, 30.2),
      // 라운지: 소파는 북쪽·서쪽 벽에 붙인다
      sofa(2, 32.4, "#7b3f2a"),
      B(-0.65, 37.4, 3.4, 1.25, "#7b3f2a", { h: 0.95, collide: true, prop: "sofa", collider: { w: 3.2, d: 1.12 }, rotation: Math.PI / 2 }),
      armchair(8, 35),
      table(9.5, 37.5),
      plant(14.2, 40),
      lamp(14.5, 33),
      B(9, 40.8, 3, 0.6, "#2a2a2a", { h: 0.7, collide: true }),
      // 중앙 복도
      B(19.2, 26, 0.5, 0.5, "#b9d4e6", { h: 1.3, collide: true }),
      cabinet(16.4, 12),
      // 사무실 A: 칸막이 부스 2개 + 캐비닛 줄
      ...pod(22, 1),
      ...pod(29, 1),
      cabinet(21, 12.8),
      cabinet(22, 12.8),
      cabinet(23, 12.8),
      plant(38.5, 1),
      // 회의실: 긴 테이블과 의자
      B(45, 4.5, 6, 2.2, "#4a3626", { h: 0.78, collide: true, pattern: "wood" }),
      chair(45, 3.3),
      chair(47.5, 3.3),
      chair(50, 3.3),
      chair(45, 7),
      chair(47.5, 7),
      chair(50, 7),
      // 창고: 선반은 북쪽·서쪽 벽에 붙이고 상자는 안쪽에
      rack(42, 12.4),
      rack(49.5, 12.4),
      B(38.45, 16.7, 4, 0.6, "#7a7f86", { h: 2.2, collide: true, prop: "bookshelf", collider: { w: 3.8, d: 0.54 }, rotation: Math.PI / 2 }),
      B(38.45, 21.2, 4, 0.6, "#7a7f86", { h: 2.2, collide: true, prop: "bookshelf", collider: { w: 3.8, d: 0.54 }, rotation: Math.PI / 2 }),
      crate(52, 21),
      crate(53.5, 21.5, 1, 0.8),
      crate(43, 21.5, 1.4, 1.1),
      // 사무실 B: 칸막이 부스 4개
      ...pod(22, 16),
      ...pod(29, 16),
      ...pod(22, 23.5),
      ...pod(29, 23.5),
      plant(38.5, 15),
      lamp(38.5, 28.5),
      // 휴게실
      B(40.5, 24.4, 1, 0.8, "#2a2a2a", { h: 1.9, collide: true }),
      B(41.8, 24.4, 1, 0.8, "#8b1e1e", { h: 1.9, collide: true }),
      table(46, 26),
      chair(44.5, 27.8),
      chair(48, 27.8),
      sofa(51, 24.5, "#365b78"),
      plant(54.3, 28.3),
      // 복도 C
      cabinet(54.5, 30.4),
      B(30, 33.2, 2, 0.6, "#6d5c3a", { h: 0.9, collide: true, pattern: "wood" }),
      // 사무실 C: 책상 줄
      desk(22, 36),
      chair(22.4, 37.2),
      desk(26, 36),
      chair(26.4, 37.2),
      desk(34, 36),
      chair(34.4, 37.2),
      cabinet(38.6, 40.9),
      cabinet(37.6, 40.9),
      // 서버실
      server(42, 35),
      server(42, 37.5),
      server(45.5, 35),
      server(45.5, 37.5),
      server(49, 35),
      server(49, 37.5),
      crate(53, 40),
    ];
  }
  if (map.id === "mansion") {
    const sofa = (x: number, z: number, color = "#7b3f2a") =>
      B(x, z, 3.4, 1.25, color, { h: 0.95, collide: true, prop: "sofa", collider: { w: 3.2, d: 1.12 }, texture: "/textures/velvet-ruby-v1.png" });
    const armchair = (x: number, z: number, color = "#a56832") => B(x, z, 1.6, 1.4, color, { h: 0.95, collide: true, prop: "armchair" });
    const table = (x: number, z: number) =>
      B(x, z, 2.2, 1.4, "#6d4420", { h: 0.72, collide: true, prop: "coffeeTable", collider: { w: 2.02, d: 1.2 }, pattern: "wood" });
    const plant = (x: number, z: number) =>
      B(x, z, 1.3, 1.3, "#2c6e4a", { h: 1.5, collide: true, prop: "plant", pattern: "leaves", colors: ["#2c6e4a", "#1e4d32"] });
    const lamp = (x: number, z: number) => B(x, z, 1.1, 1.1, "#d9c9a5", { h: 2.6, collide: true, prop: "floorLamp", shape: "cylinder" });
    const shelf = (x: number, z: number, rotation?: number) =>
      B(x, z, 2.4, 0.65, "#6d4420", { h: 2.3, collide: true, prop: "bookshelf", collider: { w: 2.2, d: 0.58 }, pattern: "wood", rotation });
    const woodChair = (x: number, z: number) => chair(x, z, "#8b5a2b");
    /** Velvet curtain hung 0.7m off the wall so a hider can slip behind it (no collision, blocks sight). */
    const curtain = (x: number, z: number, w: number, d: number) => B(x, z, w, d, "#7b1f2e", { h: 3.1, collide: false, pattern: "stripes", colors: ["#7b1f2e", "#5e1522"] });
    const step = (x: number, z: number, h: number) => B(x, z, 1.4, 3.6, "#6b4a32", { h, collide: true, pattern: "wood" });
    return [
      // 무도회장: 피아노, 커튼, 벨벳 소파
      B(1, 1, 2.4, 1.6, "#141414", { h: 1.1, collide: true }),
      curtain(1.9, 0.9, 0.7, 0.3),
      curtain(5.4, 0.9, 0.7, 0.3),
      curtain(9.4, 1.35, 1.4, 0.3),
      curtain(13.2, 1.35, 1.4, 0.3),
      curtain(17.9, 0.9, 0.7, 0.3),
      curtain(21.4, 0.9, 0.7, 0.3),
      sofa(6, 12.3),
      sofa(14.5, 12.3),
      armchair(1, 5.5),
      armchair(21.5, 8.5),
      table(10, 5),
      plant(22.4, 1.2),
      lamp(1, 12.6),
      // 서재: 책장 벽과 열
      shelf(25, 0.5),
      shelf(28, 0.5),
      shelf(31, 0.5),
      shelf(34, 0.5),
      shelf(39.2, 0.5),
      shelf(40.2, 3, Math.PI / 2),
      shelf(40.2, 7, Math.PI / 2),
      // 양면 서가 두 줄: 사이가 통로이자 은신처가 된다
      shelf(27, 5.5),
      shelf(30, 5.5),
      shelf(27, 6.16),
      shelf(30, 6.16),
      shelf(27, 9.5),
      shelf(30, 9.5),
      shelf(27, 10.16),
      shelf(30, 10.16),
      desk(35, 8),
      woodChair(35.4, 9.2),
      armchair(37, 12, "#2f5d3a"),
      lamp(40.3, 12.4),
      // 복도
      B(1, 14.5, 1.6, 0.5, "#6d4420", { h: 0.85, collide: true, pattern: "wood" }),
      lamp(28.4, 14.6),
      B(20, 17.2, 2, 0.6, "#6d4420", { h: 0.9, collide: true, pattern: "wood" }),
      // 계단 홀: 3단 계단과 속이 빈 단(밑에 누워 숨을 수 있다)
      step(33, 15.2, 0.3),
      step(34.4, 15.2, 0.6),
      step(35.8, 15.2, 0.9),
      // 주방
      B(0.5, 18.5, 5, 0.7, "#e8e8e2", { h: 0.92, collide: true }),
      B(0.5, 31, 6, 0.7, "#e8e8e2", { h: 0.92, collide: true }),
      B(12.5, 18.5, 1, 0.9, "#f4f4f0", { h: 1.95, collide: true }),
      B(5, 24.5, 3.2, 1.4, "#3b3b3b", { h: 0.92, collide: true }),
      woodChair(4, 26.3),
      woodChair(6.5, 26.3),
      // 식당
      woodChair(19.5, 21.6),
      woodChair(22.5, 21.6),
      woodChair(25.5, 21.6),
      woodChair(19.5, 25.5),
      woodChair(22.5, 25.5),
      woodChair(25.5, 25.5),
      B(14.5, 30.5, 4, 0.7, "#6d4420", { h: 1, collide: true, pattern: "wood" }),
      plant(28.4, 30.2),
      lamp(14.6, 18.6),
      // 온실
      plant(30.5, 20.5),
      plant(40.4, 20.5),
      plant(30.5, 30.4),
      plant(40.4, 30.4),
      table(34.5, 25),
      armchair(32.5, 27.5, "#b08a4e"),
      armchair(38, 27.5, "#b08a4e"),
      B(35, 30.8, 2.4, 0.6, "#b08a4e", { h: 0.9, collide: true, pattern: "wood" }),
    ];
  }
  if (map.id === "farm") {
    const hay = (x: number, z: number, size = 1.6, h = 1.1) => B(x, z, size, size * 0.75, "#d9a441", { h, collide: true, shape: "cylinder", pattern: "hay" });
    const hayStack = (x: number, z: number) => [hay(x, z), hay(x + 1.7, z + 0.1), hay(x + 0.85, z + 1.35, 1.6, 2.2)];
    /** Rows of tall corn: walkable lanes between them, no line of sight across. */
    const cornField = (x: number, z: number, rows: number, length: number) =>
      Array.from({ length: rows }, (_, i) =>
        B(x, z + i * 2, length, 0.7, "#6f9a3a", { h: 2.2, collide: true, pattern: "leaves", colors: ["#6f9a3a", "#c9b44a"] }),
      );
    const trough = (x: number, z: number) => B(x, z, 2.2, 0.7, "#5c5c5c", { h: 0.6, collide: true });
    const tree = (x: number, z: number) => [
      B(x, z, 0.6, 0.6, "#4a3320", { h: 3.2, collide: true, shape: "cylinder" }),
      { x: x + 0.3, y: 4.4, z: z + 0.3, w: 3.6, h: 3.6, d: 3.6, color: "#2f6b2e", shape: "sphere" as const, collide: true, role: "trim" as const, pattern: "leaves" as Pattern, colors: ["#2f6b2e", "#1f4a20"] },
    ];
    const crate = (x: number, z: number, size = 1.2, h = 1) => B(x, z, size, size, "#8a6a44", { h, collide: true, pattern: "wood" });
    const chair = (x: number, z: number) => B(x, z, 1.7, 0.9, "#8b5a2b", { h: 0.95, collide: true, prop: "chair", pattern: "wood" });
    const stall = (x: number, z: number, w: number, d: number) => B(x, z, w, d, "#8a6a44", { h: 1.4, collide: true, pattern: "wood", colors: ["#8a6a44", "#6f5232"] });
    return [
      // 헛간 안: 트랙터, 건초, 작업대, 칸막이 축사
      B(5, 3, 3.4, 4.6, "#2e7d32", { h: 2.2, collide: true, pattern: "stripes", colors: ["#2e7d32", "#1b5e20"] }),
      B(5.3, 7.9, 1.2, 1.2, "#111", { h: 1.2, collide: true, shape: "cylinder" }),
      ...hayStack(15, 3),
      hay(17.5, 12.5),
      hay(15.5, 13),
      B(4.6, 12.5, 4, 0.9, "#6d4420", { h: 0.95, collide: true, pattern: "wood" }),
      stall(10, 3, 0.16, 4),
      stall(10, 9, 0.16, 4),
      stall(13, 9, 0.16, 4),
      crate(11, 4.5, 1, 0.8),
      // 마당: 나무, 건초 더미, 물통, 우물, 수레
      ...[3, 9, 15, 21, 27].flatMap((z) => tree(43, z)),
      ...[6, 12, 18, 24].flatMap((z) => tree(45.4, z)),
      ...hayStack(40.8, 16.5),
      ...hayStack(9, 32.7),
      ...hayStack(22, 8),
      ...hayStack(18, 24),
      stall(34, 31.5, 4.8, 0.85),
      crate(39, 34, 1, 1.6),
      crate(40.2, 34),
      crate(43, 32.8, 1.3, 1.7),
      stall(22, 18.6, 3, 0.75),
      ...tree(2, 2.5),
      ...tree(38.5, 12),
      ...tree(2.5, 29),
      ...hayStack(8, 20),
      hay(14, 23),
      hay(16, 19),
      trough(23, 4),
      B(24, 17, 1.6, 1.6, "#7d7d7d", { h: 1.1, collide: true, shape: "cylinder", pattern: "bricks", colors: ["#7d7d7d", "#5b5b5b"] }),
      ...cornField(29, 11, 5, 9),
      B(12, 30, 2.2, 1.6, "#e39b2d", { h: 1.1, collide: true, shape: "cylinder", pattern: "hay" }),
      B(15, 29.8, 2.2, 1.6, "#d79a2d", { h: 1.1, collide: true, shape: "cylinder", pattern: "hay" }),
      chair(4, 25),
      chair(6.5, 25),
      B(4.5, 27, 2.4, 1.1, "#6d4420", { h: 0.75, collide: true, prop: "coffeeTable", collider: { w: 2.2, d: 1 }, pattern: "wood" }),
      // 닭장: 작은 닭집과 모이통
      B(35, 3, 2.4, 1.8, "#c9b48a", { h: 1.5, collide: true, pattern: "wood" }),
      trough(30, 6.5),
      // 돼지우리: 진흙과 여물통
      { x: 26, y: 0.02, z: 26, w: 5, h: 0.04, d: 5, color: "#6b4a2e", collide: false, role: "decal" as const },
      trough(23, 28.5),
      B(27, 23, 1.8, 1.4, "#8a6a44", { h: 1.1, collide: true, pattern: "wood" }),
      // 창고 안
      crate(31, 23),
      crate(32.4, 23, 1, 0.8),
      crate(31.4, 24.4, 1, 1.4),
      B(36, 28.2, 3.4, 0.9, "#6d4420", { h: 2.2, collide: true, prop: "bookshelf", collider: { w: 3.2, d: 0.8 }, pattern: "wood" }),
      B(38, 23, 1.3, 1.3, "#922b21", { h: 1.2, collide: true, prop: "barrel", shape: "cylinder" }),
    ];
  }
  if (map.id === "sewer") {
    const pipe = (x: number, z: number, w: number, d: number, y: number, color = "#8a4a2a") =>
      B(x, z, w, d, color, { h: 0.5, y, pattern: "pipes" });
    const machine = (x: number, z: number, w: number, d: number, h = 1.8, color = "#2c3e50") =>
      B(x, z, w, d, color, { h, collide: true, pattern: "dots", colors: [color, "#95a5a6"] });
    const crate = (x: number, z: number, size = 1.2, h = 1) => B(x, z, size, size, "#5b4b32", { h, collide: true, pattern: "wood" });
    const curb = (x: number, z: number, w: number, d: number) => B(x, z, w, d, "#7d837b", { h: 0.3, collide: true });
    return [
      // 펌프실: 대형 펌프와 파이프
      machine(2, 8, 3.2, 2.2, 1.9),
      machine(7, 8, 3.2, 2.2, 1.9),
      B(4.6, 2, 1.4, 1.4, "#7f8c8d", { h: 2.4, collide: true, shape: "cylinder" }),
      B(12, 2, 1.4, 1.4, "#7f8c8d", { h: 2.4, collide: true, shape: "cylinder" }),
      pipe(2, 4.5, 10, 0.5, 2.5),
      pipe(14, 1, 0.5, 8, 2.4, "#6e8b73"),
      barrel(15, 4),
      barrel(16.6, 4.3, "#c0392b", 1.2),
      B(18.5, 1, 2.2, 0.9, "#34495e", { h: 1.5, collide: true, pattern: "graffiti", colors: ["#34495e", "#e74c3c"] }),
      // 자재 창고(어둠): 선반과 상자
      B(23, 1, 4, 0.6, "#7a7f86", { h: 2.2, collide: true, prop: "bookshelf", collider: { w: 3.8, d: 0.54 } }),
      B(28, 1, 4, 0.6, "#7a7f86", { h: 2.2, collide: true, prop: "bookshelf", collider: { w: 3.8, d: 0.54 } }),
      B(33, 1, 4, 0.6, "#7a7f86", { h: 2.2, collide: true, prop: "bookshelf", collider: { w: 3.8, d: 0.54 } }),
      crate(24, 6),
      crate(25.4, 6.2, 1, 0.8),
      crate(34, 9, 1.4, 1.2),
      barrel(35.8, 5.5, "#922b21"),
      barrel(23.5, 11, "#b03a2e"),
      B(29, 9.5, 2.6, 1.3, "#2c3e50", { h: 1.35, collide: true, pattern: "graffiti", colors: ["#e74c3c", "#3498db"] }),
      // 맨홀 수직갱: 사다리와 배수 격자
      { x: 47.6, y: 1.5, z: 7, w: 0.2, h: 3, d: 0.8, color: "#9aa0a6", pattern: "stripes" as Pattern, colors: ["#9aa0a6", "#4a4f54"], collide: false, role: "trim" as const },
      { x: 43, y: 0.02, z: 7, w: 2.2, h: 0.04, d: 2.2, color: "#2b2f2c", collide: false, role: "decal" as const },
      barrel(40, 12),
      // 터널: 천장 파이프와 벽가의 드럼
      pipe(2, 14.6, 44, 0.55, 2.2, "#c47a3a"),
      barrel(1, 15, "#922b21", 1.2),
      barrel(21, 18.3, "#b03a2e", 1.2),
      barrel(46, 18.3, "#c0392b", 1.2),
      crate(34, 14.8, 1.1, 0.9),
      // 수로 통로: 물과 연석, 이끼 벽. 소파는 북쪽 벽에 붙인다.
      { x: 12, y: 0.02, z: 32, w: 24, h: 0.04, d: 6, color: "#2f5d5a", collide: false, role: "decal" as const },
      curb(0.5, 28.6, 10, 0.4),
      curb(13.5, 28.6, 10, 0.4),
      ...[0.3, 0.6, 0.9, 0.6, 0.3].map((h, i) =>
        B(7 + i * 1.6, 30.2, 1.6, 3.6, "#607d81", { h, collide: true, pattern: "check", colors: ["#607d81", "#3c545a"] })),
      { ...B(14.8, 30.7, 12, 0.4, "#e2b452", { h: 0.06, collide: false }), role: "decal" },
      B(18, 22.6, 2.2, 1.2, "#365b78", { h: 1.1, collide: true, pattern: "graffiti", colors: ["#365b78", "#f1c40f"] }),
      B(2.5, 20.4, 3.6, 1.3, "#6a3d4b", { h: 0.95, collide: true, prop: "sofa", collider: { w: 3.38, d: 1.16 } }),
      barrel(14, 21, "#922b21"),
      barrel(15.6, 21.3, "#c0392b", 1.2),
      pipe(20, 20.6, 0.5, 8, 2.3),
      crate(21, 25.5),
      // 제어실: 제어반과 책상
      machine(24.6, 20.6, 4.4, 0.9, 1.6, "#3b4a3f"),
      machine(33, 20.6, 4.4, 0.9, 1.6, "#3b4a3f"),
      desk(27, 26),
      chair(27.4, 27.2, "#5b6b58"),
      B(31, 33, 1.6, 1.4, "#5b6b58", { h: 0.95, collide: true, prop: "armchair" }),
      crate(36, 33.5, 1.2, 1),
      barrel(25, 33.5, "#b03a2e", 1.2),
      // 막다른 곳(어둠): 잔해와 무너진 상자
      crate(39, 33, 1.6, 1.4),
      crate(41, 33.5, 1.2, 0.9),
      crate(46, 30, 1.4, 1.2),
      barrel(45.5, 22, "#922b21"),
      B(39, 24, 1.4, 4, "#c47a3a", { h: 0.6, y: 2.0, pattern: "pipes" }),
      B(43, 34.5, 3, 0.6, "#2c3e50", { h: 1.5, collide: true, pattern: "graffiti", colors: ["#2c3e50", "#e74c3c", "#f1c40f"] }),
    ];
  }
  return [];
}

export const droppedExtraCover: Record<string, string[]> = {};

/** Overlap deeper than a touch on both axes (collider outsets make neighbours graze each other). */
function aabbOverlap(a: Collider, b: Collider, tolerance = 0.12) {
  const overlapX = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const overlapZ = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
  return overlapX > tolerance && overlapZ > tolerance;
}

function withExtraCover(map: GameMap): GameMap {
  const candidates = extraCover(map);
  if (candidates.length === 0) return map;
  const spawns = [...map.spawns, ...map.hunterSpawns];
  let boxes = [...map.boxes];
  const dropped: string[] = [];
  for (const candidate of candidates) {
    const existing = mapColliders({ ...map, boxes }).filter((c) => c.minY < 1.5);
    const [self] = mapColliders({ ...map, boxes: [candidate] });
    const label = `${candidate.prop ?? candidate.pattern ?? "box"}@(${candidate.x.toFixed(1)}, ${candidate.z.toFixed(1)})`;
    if (!self) {
      // Non-colliding dressing (curtains, rugs) cannot block anything; place it as is.
      if (candidate.collide === false) boxes = [...boxes, candidate];
      else dropped.push(`${label}: no collider`);
      continue;
    }
    const inside = self.minX > 0.2 && self.maxX < map.w - 0.2 && self.minZ > 0.2 && self.maxZ < map.d - 0.2;
    if (inside && self.minY > 1.8) {
      // Overhead pipes and ducts never touch the floor plan; only keep them in bounds.
      boxes = [...boxes, candidate];
      continue;
    }
    const clash = existing.find((c) => aabbOverlap(self, c));
    const nearSpawn = spawns.find((p) => p.x > self.minX - 1.1 && p.x < self.maxX + 1.1 && p.z > self.minZ - 1.1 && p.z < self.maxZ + 1.1);
    if (!inside) dropped.push(`${label}: outside arena`);
    else if (clash) dropped.push(`${label}: overlaps (${clash.minX.toFixed(1)}..${clash.maxX.toFixed(1)}, ${clash.minZ.toFixed(1)}..${clash.maxZ.toFixed(1)})`);
    else if (nearSpawn) dropped.push(`${label}: crowds spawn (${nearSpawn.x.toFixed(1)}, ${nearSpawn.z.toFixed(1)})`);
    else boxes = [...boxes, candidate];
  }
  if (dropped.length) droppedExtraCover[map.id] = dropped;
  return { ...map, boxes };
}

/** Room-based maps are authored at final arena size: walls, doors, ceilings and lights come from the room list. */
function withRooms(map: GameMap): GameMap {
  if (!map.rooms?.length) return map;
  const built = buildRooms(map.rooms, map.ceiling, map.id);
  return {
    ...map,
    boxes: [...built.boxes, ...map.boxes],
    doors: [...built.doors, ...(map.doors ?? [])],
    lights: [...(map.lights ?? []), ...built.lights],
  };
}

/** Every map is authored as rooms at its final size; cover is validated on top of the built walls. */
export const MAPS: GameMap[] = [mansion, farm, sewer, backrooms, factory, laundry, gallery].map((m) => clearSpawns(withExtraCover(withRooms(m))));

export const DOOR_OPEN_ANGLE = 1.84;

function rotY(x: number, z: number, ang: number) {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  return { x: x * c + z * s, z: z * c - x * s };
}

function doorSegment(door: DoorDef, ang: number, a: number, b: number, pad: number): Collider {
  const hx = door.along === "x" ? door.x - door.w / 2 : door.x;
  const hz = door.along === "z" ? door.z - door.w / 2 : door.z;
  const corners: { x: number; z: number }[] = [];
  if (door.along === "x") {
    for (const lx of [a, b]) {
      for (const lz of [-door.d / 2, door.d / 2]) {
        const r = rotY(lx, lz, ang);
        corners.push({ x: hx + r.x, z: hz + r.z });
      }
    }
  } else {
    for (const lz of [a, b]) {
      for (const lx of [-door.d / 2, door.d / 2]) {
        const r = rotY(lx, lz, ang);
        corners.push({ x: hx + r.x, z: hz + r.z });
      }
    }
  }
  const xs = corners.map((c) => c.x);
  const zs = corners.map((c) => c.z);
  return {
    minX: Math.min(...xs) - pad,
    maxX: Math.max(...xs) + pad,
    minZ: Math.min(...zs) - pad,
    maxZ: Math.max(...zs) + pad,
    minY: 0,
    maxY: door.h,
  };
}

export function doorColliders(door: DoorDef, open = false): Collider[] {
  const ang = open ? DOOR_OPEN_ANGLE : 0;
  const pad = open ? 0.05 : 0.1;
  const n = Math.max(5, Math.ceil(door.w / 0.26));
  const out: Collider[] = [];
  for (let i = 0; i < n; i++) {
    out.push(doorSegment(door, ang, (i / n) * door.w, ((i + 1) / n) * door.w, pad));
  }
  return out;
}

export function getMap(id: string) {
  return MAPS.find((m) => m.id === id) ?? MAPS[0];
}

function isSolidProp(b: BoxDef) {
  if (b.collide === false) return false;
  if (b.h <= 0.22) return false;
  if (b.collide) return b.w >= 0.16 && b.d >= 0.16;
  if (b.w < 0.32 || b.d < 0.32) return false;
  return b.h >= 0.45 && b.w >= 0.45 && b.d >= 0.45;
}

export function mapColliders(map: GameMap) {
  const pad = -BOX_COLLIDE_OUTSET;
  return map.boxes
    .filter(isSolidProp)
    .map((b) => {
      const profile = b.collider;
      const w = profile?.w ?? b.w;
      const d = profile?.d ?? b.d;
      const h = profile?.h ?? b.h;
      const y = profile?.y ?? b.y;
      const rotation = b.rotation ?? 0;
      const halfW = w / 2 - pad;
      const halfD = d / 2 - pad;
      const c = Math.abs(Math.cos(rotation));
      const s = Math.abs(Math.sin(rotation));
      const extentX = c * halfW + s * halfD;
      const extentZ = s * halfW + c * halfD;
      return {
        minX: b.x - extentX,
        maxX: b.x + extentX,
        minZ: b.z - extentZ,
        maxZ: b.z + extentZ,
        minY: y - h / 2,
        maxY: y + h / 2,
        centerX: b.x,
        centerZ: b.z,
        halfW,
        halfD,
        rotation,
      };
    })
    .filter((b) => b.maxX - b.minX > 0.2 && b.maxZ - b.minZ > 0.2);
}
