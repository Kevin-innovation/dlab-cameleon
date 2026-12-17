import {
  NEAR_MISS_COOLDOWN_MS,
  NEAR_MISS_IN,
  NEAR_MISS_MAX,
  NEAR_MISS_OUT,
  TAUNT_BONUS_HOLD_MS,
  TAUNT_BONUS_RANGE,
} from "./config";
import type { PlayerSnap } from "./types";

/**
 * Missed Spot scoring (original v1.2/v1.5 rules): a hider earns points for every
 * second spent still inside a hunter's field of view without being caught, more
 * the closer the hunter is. Moving hiders earn nothing.
 */
export const MISSED_RANGE = 12;
/** cos(30°): the cone is ±30° around the hunter's facing. */
export const MISSED_FOV_COS = Math.cos(Math.PI / 6);
const MAX_POINTS_PER_SECOND = 25;
/** Inside this distance the hunter is "in your face": the reward stays near the maximum. */
const CLOSE_RANGE = 4;

/** 25/s at contact, 15/s at 4m, then a steep fall to 0 at 12m: fooling someone up close is the jackpot. */
export function missedPointsPerSecond(distance: number): number {
  if (distance >= MISSED_RANGE) return 0;
  const points = distance <= CLOSE_RANGE
    ? MAX_POINTS_PER_SECOND * (1 - (Math.max(0, distance) / CLOSE_RANGE) * 0.4)
    : MAX_POINTS_PER_SECOND * 0.6 * ((MISSED_RANGE - distance) / (MISSED_RANGE - CLOSE_RANGE)) ** 2;
  return Math.round(points * 100) / 100;
}

/** Points earned by each hider over `dt` seconds. `hasSight(hunter, hider)` answers occlusion. */
export function accrueMissed(
  hunters: readonly PlayerSnap[],
  hiders: readonly PlayerSnap[],
  dt: number,
  hasSight: (hunter: PlayerSnap, hider: PlayerSnap) => boolean,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const hunter of hunters) {
    const fx = -Math.sin(hunter.yaw);
    const fz = -Math.cos(hunter.yaw);
    for (const hider of hiders) {
      if (hider.moving) continue;
      const dx = hider.x - hunter.x;
      const dz = hider.z - hunter.z;
      const dist = Math.hypot(dx, dz);
      if (dist <= 0.001 || dist >= MISSED_RANGE) continue;
      const dot = (dx * fx + dz * fz) / dist;
      if (dot < MISSED_FOV_COS) continue;
      if (!hasSight(hunter, hider)) continue;
      out.set(hider.id, (out.get(hider.id) ?? 0) + missedPointsPerSecond(dist) * dt);
    }
  }
  return out;
}

export type NearMissEntry = { armed: boolean; lastAwardAt: number; count: number };

/**
 * Near-miss tracker. A still hider is "armed" once a hunter comes within NEAR_MISS_IN; when every
 * hunter is back beyond NEAR_MISS_OUT and the hider is still alive and unmoved, they fooled them.
 * Moving disarms (fleeing is not fooling). Mutates `state`; returns awarded hider ids and the
 * closest hunter distance of every still hider this step.
 */
export function stepNearMiss(
  state: Map<string, NearMissEntry>,
  hunters: readonly PlayerSnap[],
  hiders: readonly PlayerSnap[],
  now: number,
): { awarded: string[]; closest: Map<string, number> } {
  const awarded: string[] = [];
  const closest = new Map<string, number>();
  if (!hunters.length) return { awarded, closest };
  for (const hider of hiders) {
    const entry = state.get(hider.id) ?? { armed: false, lastAwardAt: -Infinity, count: 0 };
    state.set(hider.id, entry);
    if (hider.moving) {
      entry.armed = false;
      continue;
    }
    const d = Math.min(...hunters.map((h) => Math.hypot(h.x - hider.x, h.z - hider.z)));
    closest.set(hider.id, d);
    if (d <= NEAR_MISS_IN) entry.armed = true;
    else if (entry.armed && d >= NEAR_MISS_OUT) {
      entry.armed = false;
      if (now - entry.lastAwardAt >= NEAR_MISS_COOLDOWN_MS && entry.count < NEAR_MISS_MAX) {
        entry.lastAwardAt = now;
        entry.count++;
        awarded.push(hider.id);
      }
    }
  }
  return { awarded, closest };
}

/** A taunt counts for the bonus only when a hunter is close enough to hear it. */
export function isCloseTaunt(taunter: { x: number; z: number }, hunters: readonly PlayerSnap[]) {
  return hunters.some((h) => Math.hypot(h.x - taunter.x, h.z - taunter.z) <= TAUNT_BONUS_RANGE);
}

/** Settles pending close taunts: returns ids that survived the hold time, and removes every settled entry. */
export function settleTaunts(pending: Map<string, number>, now: number, alive: (id: string) => boolean): string[] {
  const paid: string[] = [];
  for (const [id, at] of pending) {
    if (!alive(id)) pending.delete(id);
    else if (now - at >= TAUNT_BONUS_HOLD_MS) {
      pending.delete(id);
      paid.push(id);
    }
  }
  return paid;
}
