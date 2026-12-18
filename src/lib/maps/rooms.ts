import type { BoxDef, DoorDef, Fixture, Opening, Pattern, RoomDef, WallSide } from "../types";

/**
 * Room builder: declare rooms with openings and get back full-height walls, door
 * defs, window glass, ceiling panels and light fixtures as ordinary BoxDefs, so
 * collision, audits, AI navigation and the renderer need no new concepts.
 */

export type WallLineOpening = { at: number; width: number; kind: Opening["kind"]; sill?: number; height?: number; leaf?: boolean };

/** A straight wall on one plane: `axis` is the direction it runs along, `plane` its fixed coordinate. */
export type WallLine = {
  axis: "x" | "z";
  plane: number;
  a0: number;
  a1: number;
  openings: WallLineOpening[];
  style?: WallStyle;
  /** Which room's finish shows on each side: `dir` 1 is the +z/+x side of the plane. */
  faces?: WallFace[];
};

export type WallFace = { a0: number; a1: number; dir: 1 | -1; style: WallStyle };

export type WallStyle = { thickness: number; color: string; pattern?: Pattern; colors?: string[]; height?: number };

export type LightDef = { x: number; y: number; z: number; color: string; intensity: number; distance: number };

export type BuiltRooms = { boxes: BoxDef[]; doors: DoorDef[]; lights: LightDef[] };

const DEFAULT_WALL: WallStyle = { thickness: 0.3, color: "#c9bfa8" };
const PLANE_EPS = 0.02;
const MIN_SEGMENT = 0.12;

const FIXTURE_LOOK: Record<Fixture["kind"], { w: number; h: number; d: number; color: string; emissive: string; light: { color: string; intensity: number; distance: number } }> = {
  fluorescent: { w: 1.2, h: 0.08, d: 0.32, color: "#f2f5ea", emissive: "#f4f8e4", light: { color: "#f4f6df", intensity: 1.4, distance: 12 } },
  pendant: { w: 0.42, h: 0.42, d: 0.42, color: "#f2e3bd", emissive: "#ffd9a0", light: { color: "#ffd7a3", intensity: 1.8, distance: 14 } },
  spot: { w: 0.24, h: 0.14, d: 0.24, color: "#f0ede4", emissive: "#fff5dc", light: { color: "#fff0d0", intensity: 1.6, distance: 11 } },
};

function sideLine(room: RoomDef, side: WallSide): { axis: "x" | "z"; plane: number; a0: number; a1: number } {
  switch (side) {
    case "n":
      return { axis: "x", plane: room.z, a0: room.x, a1: room.x + room.w };
    case "s":
      return { axis: "x", plane: room.z + room.d, a0: room.x, a1: room.x + room.w };
    case "w":
      return { axis: "z", plane: room.x, a0: room.z, a1: room.z + room.d };
    case "e":
      return { axis: "z", plane: room.x + room.w, a0: room.z, a1: room.z + room.d };
  }
}

function roomWallLines(room: RoomDef): WallLine[] {
  const style: WallStyle = {
    thickness: room.wall?.thickness ?? DEFAULT_WALL.thickness,
    color: room.wall?.color ?? DEFAULT_WALL.color,
    pattern: room.wall?.pattern,
    colors: room.wall?.colors,
    height: room.wall?.height ?? room.ceiling?.height,
  };
  const sides: WallSide[] = ["n", "s", "w", "e"];
  return sides.map((side) => {
    const line = sideLine(room, side);
    const openings = (room.openings ?? [])
      .filter((o) => o.side === side)
      .map<WallLineOpening>((o) => ({
        at: line.a0 + o.at,
        width: o.width,
        kind: o.kind,
        sill: o.kind === "window" ? o.sill : undefined,
        height: o.kind === "window" ? o.height : undefined,
        leaf: o.kind === "door" ? o.leaf !== false : false,
      }));
    const dir: 1 | -1 = side === "n" || side === "w" ? 1 : -1;
    return { ...line, openings, style, faces: [{ a0: line.a0, a1: line.a1, dir, style }] };
  });
}

function lineHeight(line: WallLine) {
  return line.style?.height ?? Number.POSITIVE_INFINITY;
}

/** Cut `[a0, a1]` by every taller interval already accepted on this plane. */
function subtractIntervals(a0: number, a1: number, cuts: { a0: number; a1: number }[]) {
  let pieces = [{ a0, a1 }];
  for (const cut of cuts) {
    pieces = pieces.flatMap((piece) => {
      if (cut.a1 <= piece.a0 + PLANE_EPS || cut.a0 >= piece.a1 - PLANE_EPS) return [piece];
      const out: { a0: number; a1: number }[] = [];
      if (cut.a0 > piece.a0 + PLANE_EPS) out.push({ a0: piece.a0, a1: cut.a0 });
      if (cut.a1 < piece.a1 - PLANE_EPS) out.push({ a0: cut.a1, a1: piece.a1 });
      return out;
    });
  }
  return pieces.filter((piece) => piece.a1 - piece.a0 > MIN_SEGMENT);
}

/**
 * Rooms that touch describe the same wall twice; union the intervals and keep both
 * sides' openings. Where a taller wall (a barn) overlaps a shorter one (a fence),
 * the taller wall owns that stretch and the fence continues beyond it.
 */
export function mergeWallLines(lines: WallLine[]): WallLine[] {
  const groups = new Map<string, WallLine[]>();
  for (const line of lines) {
    const key = `${line.axis}:${Math.round(line.plane / PLANE_EPS)}`;
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  const merged: WallLine[] = [];
  for (const group of groups.values()) {
    const byHeight = [...group].sort((a, b) => lineHeight(b) - lineHeight(a));
    const accepted: WallLine[] = [];
    for (const line of byHeight) {
      const taller = accepted.filter((acc) => lineHeight(acc) > lineHeight(line));
      for (const piece of subtractIntervals(line.a0, line.a1, taller)) {
        accepted.push({
          ...line,
          a0: piece.a0,
          a1: piece.a1,
          openings: line.openings.filter((o) => o.at >= piece.a0 - PLANE_EPS && o.at <= piece.a1 + PLANE_EPS),
          faces: (line.faces ?? [])
            .map((f) => ({ ...f, a0: Math.max(f.a0, piece.a0), a1: Math.min(f.a1, piece.a1) }))
            .filter((f) => f.a1 - f.a0 > PLANE_EPS),
        });
      }
    }
    // Union runs of equal height that touch or overlap.
    const sorted = accepted.sort((a, b) => a.a0 - b.a0 || lineHeight(b) - lineHeight(a));
    let current: WallLine | null = null;
    for (const line of sorted) {
      if (current !== null && lineHeight(current) === lineHeight(line) && line.a0 <= current.a1 + PLANE_EPS) {
        const open: WallLine = current;
        current = {
          ...open,
          a1: Math.max(open.a1, line.a1),
          openings: [...open.openings, ...line.openings],
          faces: [...(open.faces ?? []), ...(line.faces ?? [])],
        };
      } else {
        if (current) merged.push(current);
        current = { ...line, openings: [...line.openings] };
      }
    }
    if (current) merged.push(current);
  }
  return merged;
}

function wallBox(
  line: WallLine,
  a0: number,
  a1: number,
  y0: number,
  y1: number,
  role: BoxDef["role"],
  extra: Partial<BoxDef> = {},
  style: WallStyle = line.style ?? DEFAULT_WALL,
  offset = 0,
  thickness = style.thickness,
): BoxDef {
  const length = a1 - a0;
  const centre = (a0 + a1) / 2;
  const h = y1 - y0;
  return {
    x: line.axis === "x" ? centre : line.plane + offset,
    z: line.axis === "z" ? centre : line.plane + offset,
    y: y0 + h / 2,
    w: line.axis === "x" ? length : thickness,
    d: line.axis === "z" ? length : thickness,
    h,
    color: style.color,
    pattern: style.pattern,
    colors: style.colors,
    collide: true,
    role,
    ...extra,
  };
}

const sameLook = (a: WallStyle, b: WallStyle) => a === b || (a.color === b.color && a.pattern === b.pattern);

function faceAt(line: WallLine, dir: 1 | -1, a: number) {
  return line.faces?.find((f) => f.dir === dir && f.a0 <= a + PLANE_EPS && f.a1 >= a - PLANE_EPS)?.style;
}

/**
 * Solid wall between a0 and a1. Where the rooms on either side are finished differently,
 * the wall is split lengthwise into two half-thickness slabs so each room sees its own finish.
 */
function solidWall(line: WallLine, a0: number, a1: number, y0: number, y1: number, role: BoxDef["role"]): BoxDef[] {
  const cuts = [...new Set([a0, a1, ...(line.faces ?? []).flatMap((f) => [f.a0, f.a1]).filter((c) => c > a0 + PLANE_EPS && c < a1 - PLANE_EPS)])].sort((p, q) => p - q);
  const runs: { a0: number; a1: number; plus?: WallStyle; minus?: WallStyle }[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const mid = (cuts[i] + cuts[i + 1]) / 2;
    const plus = faceAt(line, 1, mid);
    const minus = faceAt(line, -1, mid);
    const split = plus && minus && !sameLook(plus, minus);
    const run = split ? { plus, minus } : { plus: plus ?? minus };
    const prev = runs.at(-1);
    if (prev && !prev.minus && !run.minus && prev.plus && run.plus && sameLook(prev.plus, run.plus)) prev.a1 = cuts[i + 1];
    else runs.push({ a0: cuts[i], a1: cuts[i + 1], ...run });
  }
  const base = line.style ?? DEFAULT_WALL;
  return runs.flatMap((run) => {
    if (!run.minus) return [wallBox(line, run.a0, run.a1, y0, y1, role, {}, run.plus ? { ...run.plus, thickness: base.thickness } : base)];
    const half = base.thickness / 2;
    return [
      wallBox(line, run.a0, run.a1, y0, y1, role, {}, run.plus!, half / 2, half),
      wallBox(line, run.a0, run.a1, y0, y1, role, {}, run.minus, -half / 2, half),
    ];
  });
}

function emitLine(line: WallLine, ceiling: number, mapId: string, out: BuiltRooms) {
  const openings = [...line.openings].sort((a, b) => a.at - b.at);
  let cursor = line.a0;
  for (const opening of openings) {
    const o0 = Math.max(line.a0, opening.at - opening.width / 2);
    const o1 = Math.min(line.a1, opening.at + opening.width / 2);
    if (o0 - cursor > MIN_SEGMENT) out.boxes.push(...solidWall(line, cursor, o0, 0, ceiling, "wall"));
    if (opening.kind === "window") {
      const sill = opening.sill ?? 0.9;
      const top = Math.min(ceiling, sill + (opening.height ?? 1.2));
      // The sill is a partial wall by design; "trim" keeps the wall-height audit honest.
      if (sill > MIN_SEGMENT) out.boxes.push(...solidWall(line, o0, o1, 0, sill, "trim"));
      if (ceiling - top > MIN_SEGMENT) out.boxes.push(...solidWall(line, o0, o1, top, ceiling, "wall"));
      out.boxes.push(
        wallBox(line, o0, o1, sill, top, "glass", {
          color: "#bfe3f5",
          opacity: 0.32,
          pattern: undefined,
          colors: undefined,
          collide: true,
        }),
      );
    } else if (opening.kind === "door") {
      // Header above the door frame, plus the leaf itself as a DoorDef.
      const frameTop = Math.min(ceiling - 0.05, 2.25);
      if (ceiling - frameTop > MIN_SEGMENT) out.boxes.push(...solidWall(line, o0, o1, frameTop, ceiling, "wall"));
      if (opening.leaf) {
        const style = line.style ?? DEFAULT_WALL;
        out.doors.push({
          id: `${mapId}-${line.axis}-${line.plane.toFixed(1)}-${opening.at.toFixed(1)}`,
          x: line.axis === "x" ? opening.at : line.plane,
          z: line.axis === "z" ? opening.at : line.plane,
          w: o1 - o0 - 0.08,
          h: frameTop - 0.06,
          d: style.thickness + 0.05,
          along: line.axis,
          color: "#5c3a22",
        });
      }
    } else if (opening.kind === "arch") {
      const archTop = Math.min(ceiling - 0.05, 2.4);
      if (ceiling - archTop > MIN_SEGMENT) out.boxes.push(...solidWall(line, o0, o1, archTop, ceiling, "wall"));
    }
    // "gap": nothing at all.
    cursor = Math.max(cursor, o1);
  }
  if (line.a1 - cursor > MIN_SEGMENT) out.boxes.push(...solidWall(line, cursor, line.a1, 0, ceiling, "wall"));
}

function ceilingPanel(room: RoomDef, ceiling: number): BoxDef {
  const thickness = 0.1;
  return {
    x: room.x + room.w / 2,
    z: room.z + room.d / 2,
    y: ceiling - thickness / 2 + 0.04,
    w: room.w,
    d: room.d,
    h: thickness,
    color: room.ceiling?.color ?? "#e8e2d4",
    emissive: room.ceiling?.color ?? "#e8e2d4",
    emissiveIntensity: 0.26,
    pattern: room.ceiling?.style === "tiles" ? "tiles" : room.ceiling?.style === "beams" ? "wood" : undefined,
    collide: false,
    role: "ceiling",
  };
}

function fixtureBox(fixture: Fixture, ceiling: number): BoxDef {
  const look = FIXTURE_LOOK[fixture.kind];
  const on = fixture.on !== false;
  return {
    x: fixture.x,
    z: fixture.z,
    y: ceiling - look.h / 2 - 0.02,
    w: look.w,
    h: look.h,
    d: look.d,
    color: on ? look.color : "#6d6a60",
    emissive: on ? look.emissive : undefined,
    emissiveIntensity: on ? 1 : undefined,
    shape: fixture.kind === "pendant" ? "sphere" : "box",
    collide: false,
    role: "fixture",
  };
}

export function buildRooms(rooms: RoomDef[], ceiling: number, mapId: string): BuiltRooms {
  const out: BuiltRooms = { boxes: [], doors: [], lights: [] };
  const lines = mergeWallLines(rooms.flatMap(roomWallLines));
  for (const line of lines) {
    emitLine(line, line.style?.height ?? ceiling, mapId, out);
  }
  for (const room of rooms) {
    const height = room.ceiling?.height ?? ceiling;
    if (!room.ceiling?.open) out.boxes.push(ceilingPanel(room, height));
    for (const fixture of room.ceiling?.fixtures ?? []) {
      out.boxes.push(fixtureBox(fixture, height));
      if (fixture.on !== false) {
        const look = FIXTURE_LOOK[fixture.kind];
        out.lights.push({ x: fixture.x, y: height - 0.3, z: fixture.z, ...look.light });
      }
    }
  }
  return out;
}
