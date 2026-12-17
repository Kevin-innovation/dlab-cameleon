import { MAX_BLOBS, WHITE } from "./config";
import { BODY_PARTS, type BodyPart, type PaintBlob, type Pose } from "./types";

export type CamouflageMeter = {
  score: number | null;
  colorMatch: number;
  coverage: number;
  label: string;
  detail: string;
};

function rgb(hex: string) {
  const value = hex.trim().replace(/^#/, "");
  const normalized = value.length === 3 ? value.split("").map((v) => `${v}${v}`).join("") : value;
  if (!/^[0-9a-f]{6}$/i.test(normalized)) return null;
  return [0, 2, 4].map((index) => Number.parseInt(normalized.slice(index, index + 2), 16));
}

export function colorMatch(a: string, b: string) {
  const left = rgb(a);
  const right = rgb(b);
  if (!left || !right) return 0;
  const distance = Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2]);
  const maxDistance = Math.sqrt(3 * 255 ** 2);
  return Math.max(0, Math.min(100, Math.round((1 - distance / maxDistance) * 100)));
}

/**
 * Physical extent each part's UV square maps onto (metres): u wraps the circumference,
 * v runs along the height. A blob radius is expressed in torso-u units, so the same
 * brush paints the same real-world size on a thin leg as on the torso.
 */
const PART_UV_EXTENT: Record<BodyPart, { u: number; v: number }> = {
  torso: { u: 2 * Math.PI * 0.22, v: 0.55 + 0.44 },
  head: { u: 2 * Math.PI * 0.2, v: Math.PI * 0.2 },
  legL: { u: 2 * Math.PI * 0.09, v: 0.42 + 0.18 },
  legR: { u: 2 * Math.PI * 0.09, v: 0.42 + 0.18 },
  armL: { u: 2 * Math.PI * 0.07, v: 0.38 + 0.14 },
  armR: { u: 2 * Math.PI * 0.07, v: 0.38 + 0.14 },
};

/** Radius scale (u, v) that turns a torso-u radius into this part's UV space. */
export function brushScale(part: BodyPart) {
  const torso = PART_UV_EXTENT.torso;
  const extent = PART_UV_EXTENT[part] ?? torso;
  return { su: torso.u / extent.u, sv: torso.u / extent.v };
}

export const PAINT_GRID = 32;

// Each run stores its start, length and RGB. Bound both the input and decoded work.
export function readUndercoat(data: string | undefined, draw: (start: number, length: number, color: string) => void) {
  if (!data || typeof data !== "string" || data.length > PAINT_GRID ** 2 * 8 || !/^[A-Za-z0-9+/]+$/.test(data) || data.length % 8) return;
  const bytes = atob(data);
  let end = 0;
  for (let i = 0; i < bytes.length; i += 6) {
    const start = bytes.charCodeAt(i) * 256 + bytes.charCodeAt(i + 1);
    const length = bytes.charCodeAt(i + 2);
    if (start < end || start + length > PAINT_GRID ** 2 || start % PAINT_GRID + length > PAINT_GRID) return;
    end = start + length;
    const color = bytes.charCodeAt(i + 3) * 65536 + bytes.charCodeAt(i + 4) * 256 + bytes.charCodeAt(i + 5);
    draw(start, length, "#" + color.toString(16).padStart(6, "0"));
  }
}

const MIRROR_PART: Record<BodyPart, BodyPart> = { torso: "torso", head: "head", armL: "armR", armR: "armL", legL: "legR", legR: "legL" };

/**
 * Strokes painted with symmetry on also paint their mirror image: the left/right limb swaps
 * and u reflects across the body's x = 0 plane (three's capsule and sphere put u = 0 at −x).
 */
export function expandMirror(blobs: PaintBlob[]): PaintBlob[] {
  if (!blobs.some((b) => b.m)) return blobs;
  return blobs.flatMap((b) => b.m ? [b, {
    x: 1.5 - b.x, y: b.y, r: b.r, c: b.c, part: MIRROR_PART[b.part ?? "torso"],
    tx: b.tx === undefined ? undefined : 1.5 - b.tx, ty: b.ty,
  }] : [b]);
}

/** Last visible colour of each cell on a part ("" = unpainted, shows the fill), wrapping the same seam as stampBlob. */
export function paintCells(blobs: PaintBlob[], part: BodyPart): string[] {
  return paintLayer(expandMirror(blobs), part);
}

function paintLayer(blobs: PaintBlob[], part: BodyPart) {
  const size = PAINT_GRID;
  const cells = Array<string>(size * size).fill("");
  readUndercoat(blobs[0]?.undercoat?.[part], (start, length, color) => cells.fill(color, start, start + length));
  const { su, sv } = brushScale(part);
  for (const b of blobs) {
    if ((b.part ?? "torso") !== part) continue;
    const tx = b.tx ?? b.x, ty = b.ty ?? b.y;
    const dx = (tx - b.x) / su, dy = (ty - b.y) / sv;
    const len2 = dx * dx + dy * dy;
    const left = Math.max(-size, Math.floor((Math.min(b.x, tx) - b.r * su) * size));
    const right = Math.min(size * 2, Math.ceil((Math.max(b.x, tx) + b.r * su) * size));
    const top = Math.max(0, Math.floor((Math.min(b.y, ty) - b.r * sv) * size));
    const bottom = Math.min(size, Math.ceil((Math.max(b.y, ty) + b.r * sv) * size));
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const u = ((x + 0.5) / size - b.x) / su;
      const v = ((y + 0.5) / size - b.y) / sv;
      const t = len2 ? Math.max(0, Math.min(1, (u * dx + v * dy) / len2)) : 0;
      if ((u - dx * t) ** 2 + (v - dy * t) ** 2 <= b.r ** 2) {
        cells[y * size + (x + size) % size] = b.c;
      }
    }
  }
  return cells;
}

/** Run-length encode one part's cells in the undercoat format (start, length, RGB per run). */
function encodeCells(cells: string[]): string {
  let bytes = "";
  for (let i = 0; i < cells.length; i++) {
    if (!cells[i]) continue;
    const color = parseInt(cells[i].slice(1), 16);
    let length = 1;
    while ((i + length) % PAINT_GRID && cells[i + length] === cells[i]) length++;
    bytes += String.fromCharCode(i >> 8, i & 255, length, color >> 16, (color >> 8) & 255, color & 255);
    i += length - 1;
  }
  return bytes && btoa(bytes);
}

export function compactPaint(blobs: PaintBlob[]) {
  if (blobs.length <= MAX_BLOBS) return blobs;
  const keep = blobs.slice(-Math.floor(MAX_BLOBS / 2));
  const old = expandMirror(blobs.slice(0, blobs.length - keep.length));
  const undercoat: Partial<Record<BodyPart, string>> = {};
  for (const part of BODY_PARTS) {
    const encoded = encodeCells(paintLayer(old, part));
    if (encoded) undercoat[part] = encoded;
  }
  keep[0] = { ...keep[0], undercoat };
  return keep;
}

export type PartCells = Partial<Record<BodyPart, string[]>>;

/**
 * Flatten the current paint into one undercoat, with `over` laid on top (an empty cell in
 * `over` keeps what was there). Part fill and pattern copy both go through here.
 */
export function bakePaint(blobs: PaintBlob[], fill: string, over: PartCells): PaintBlob[] {
  const undercoat: Partial<Record<BodyPart, string>> = {};
  for (const part of BODY_PARTS) {
    const top = over[part];
    const cells = paintCells(blobs, part).map((cell, i) => top?.[i] || cell);
    const encoded = encodeCells(cells);
    if (encoded) undercoat[part] = encoded;
  }
  return [{ x: 0, y: 0, r: 0, c: fill, part: "torso", undercoat }];
}

/** Snap a colour to 16 levels a channel so copied patterns compress into fewer runs. */
export function quantizeRgb(r: number, g: number, b: number): string {
  return "#" + [r, g, b].map((v) => (Math.round(v / 17) * 17).toString(16).padStart(2, "0")).join("");
}

/** Best match of `color` against any colour in `pool`. */
function nearest(color: string, pool: Iterable<string>) {
  let best = 0;
  for (const other of pool) best = Math.max(best, colorMatch(color, other));
  return best;
}

/**
 * Colour match between the body and the sampled surface. With one sample (dropper) it is the
 * plain per-cell match. With a sampled pattern it compares distributions both ways: every body
 * cell should fit some surface colour, and every surface colour should appear on the body —
 * so a single flat colour on a patterned wall scores below a copied pattern.
 */
function paintStats(fill: string, blobs: PaintBlob[], target: string, samples: readonly string[] = [target], parts: readonly BodyPart[] = BODY_PARTS) {
  const painted = fill.toLowerCase() !== WHITE;
  const pool = [...new Set(samples)];
  const forward = new Map<string, number>();
  const fit = (color: string) => {
    if (!forward.has(color)) forward.set(color, nearest(color, pool));
    return forward.get(color)!;
  };
  const bodyColors = new Map<string, number>();
  let area = 0, covered = 0, matched = 0;
  for (const part of parts) {
    const { su, sv } = brushScale(part);
    const weight = 1 / (su * sv);
    const cells = blobs.length ? paintCells(blobs, part) : Array<string>(PAINT_GRID ** 2).fill("");
    area += cells.length * weight;
    for (const cell of cells) {
      const color = cell || fill;
      if (painted || cell) covered += weight;
      matched += fit(color) * weight;
      bodyColors.set(color, (bodyColors.get(color) ?? 0) + weight);
    }
  }
  let match = matched / area;
  if (pool.length > 1) {
    const shown = [...bodyColors.keys()];
    const counts = new Map<string, number>();
    for (const color of samples) counts.set(color, (counts.get(color) ?? 0) + 1);
    let reverse = 0;
    for (const [color, n] of counts) reverse += nearest(color, shown) * n;
    reverse /= samples.length;
    match = (match + reverse) / 2;
  }
  return { coverage: Math.round(100 * covered / area), match: Math.round(match) };
}

/** 0..1 how well the body's surface finish matches the sampled surface (undefined target = neutral). */
export function materialMatch(roughness: number | undefined, targetRoughness: number | undefined): number {
  if (roughness === undefined || targetRoughness === undefined) return 0.7;
  return Math.max(0, 1 - Math.abs(roughness - targetRoughness) / 0.6);
}

export function camouflageMeter(
  fill: string,
  blobs: PaintBlob[],
  targetColor: string,
  roughness?: number,
  targetRoughness?: number,
  targetSamples?: readonly string[],
  /** Parts the body shows (a cube body is only its torso box). */
  parts?: readonly BodyPart[],
): CamouflageMeter {
  const { coverage, match } = paintStats(fill, blobs, targetColor, targetSamples?.length ? targetSamples : [targetColor], parts);
  if (!targetColor) {
    return {
      score: null,
      colorMatch: 0,
      coverage,
      label: "색을 먼저 찍어 보세요",
      detail: "스포이드로 숨을 표면을 클릭하면 위장도를 계산합니다.",
    };
  }
  // Colour and coverage carry the score; a wrong finish (matte body on a glossy wall) costs up to 15%.
  const finish = materialMatch(roughness, targetRoughness);
  const score = Math.round(match * (0.25 + (coverage / 100) * 0.75) * (0.85 + 0.15 * finish));
  if (score >= 86) {
    return { score, colorMatch: match, coverage, label: "표본과 매우 비슷함", detail: "색과 칠한 범위가 모두 잘 맞습니다." };
  }
  if (score >= 68) {
    return { score, colorMatch: match, coverage, label: "좋은 위장", detail: "자세를 표면 형태에 맞추면 더 자연스럽습니다." };
  }
  if (score >= 42) {
    return {
      score,
      colorMatch: match,
      coverage,
      label: "조금 어색함",
      detail: finish < 0.5 ? "표면 광택이 안 맞습니다. 재질 슬라이더를 추천값에 맞추세요." : "추천 색을 적용하거나 빈 곳을 더 칠해 보세요.",
    };
  }
  return { score, colorMatch: match, coverage, label: "눈에 띔", detail: "표면 색과 몸 색의 차이가 큽니다." };
}

/**
 * How clearly a hunter sees a hider: 1 = fully visible, 0.24 = as faint as it gets.
 * `light` is the local brightness 0..1 (windows, fixtures); dark spots help, bright ones hurt.
 */
export function hunterVisibility(
  score: number | undefined,
  distance: number,
  pose: Pose = "stand",
  moving = false,
  light = 0.6,
) {
  const concealment = Math.max(0, Math.min(1, (score ?? 0) / 100));
  const distanceFactor = Math.max(0, Math.min(1, (distance - 1.5) / 7));
  const poseBonus = pose === "stick" || pose === "lie" || pose === "ball" ? 0.08 : 0;
  const motionPenalty = moving ? 0.16 : 0;
  const lightFactor = 0.85 + Math.max(0, Math.min(1, light)) * 0.3; // 0.85 (dark) .. 1.15 (bright)
  return Math.max(
    0.24,
    Math.min(1, (1 - concealment * Math.max(0, distanceFactor * 0.72 + poseBonus - motionPenalty)) * lightFactor),
  );
}

/** Local brightness from the room the point is in; 0.6 outside any declared room. */
export function lightLevelAt(map: { rooms?: { x: number; z: number; w: number; d: number; light?: number }[] }, x: number, z: number) {
  const room = map.rooms?.find((r) => x >= r.x && x <= r.x + r.w && z >= r.z && z <= r.z + r.d);
  return room?.light ?? 0.6;
}
