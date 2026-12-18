import { WHITE } from "../config";
import type { RoomConfigPatch } from "../round";
import type { PaintBlob, PlayerSnap, Pose, Role, RoomState } from "../types";

export type SessionPlayer = {
  id: string;
  get: (key: string) => unknown;
  set: (key: string, value: unknown, reliable?: boolean) => void;
};

export type RoomMeta = {
  roomName: string;
  maxPlayers: number;
  isPrivate: boolean;
  channelId: string;
};

export type Session = {
  kind: "online" | "practice";
  /** Playroom room code; empty for practice. */
  roomCode: string;
  myId: () => string;
  isHost: () => boolean;
  /** Shared room clock (ms): the host's timeline. Every phase deadline and room timestamp uses it. */
  serverNow: () => number;
  getRoom: () => RoomState;
  setRoom: (room: RoomState) => void;
  patchRoom: (patch: RoomConfigPatch) => void;
  players: () => SessionPlayer[];
  me: () => SessionPlayer;
  callShot: (targetId: string, hunterId?: string, shotSeq?: number) => void;
  onShot: (cb: (hunterId: string, targetId: string) => void) => () => void;
  /** Toggle a door; `actorId` lets the practice host act for its bots (ignored online, the sender is the actor). */
  callDoor: (id: string, actorId?: string) => void;
  onDoor: (cb: (id: string, actorId?: string) => void) => () => void;
  sendChat: (text: string) => void;
  /** Host only. Removes the player from the room; they land on the home screen with a notice. */
  kick: (playerId: string) => void;
  leave: () => void;
};

function readSnap(p: SessionPlayer): PlayerSnap {
  const name = String(p.get("name") ?? "").trim();
  return {
    id: p.id,
    // A remote player's state can arrive a few frames after the participant
    // itself. Keep that transient state honest; the real nickname replaces it
    // as soon as the replicated name field arrives.
    name: name || "닉네임 확인 중",
    ready: Boolean(p.get("ready")),
    x: Number(p.get("x") ?? 4),
    y: Number(p.get("y") ?? 0),
    z: Number(p.get("z") ?? 4),
    yaw: Number(p.get("yaw") ?? 0),
    pose: (p.get("pose") as Pose) || "stand",
    fill: String(p.get("fill") ?? WHITE),
    blobs: (p.get("blobs") as PaintBlob[]) || [],
    twin: p.get("twin") as PlayerSnap["twin"],
    camoScore: Number(p.get("camoScore") ?? 0),
    presenceAt: Number(p.get("presenceAt") ?? 0),
    role: (p.get("role") as Role) || "spectator",
    alive: p.get("alive") !== false,
    shootSeq: Number(p.get("shootSeq") ?? 0),
    moving: Boolean(p.get("moving")),
    roughness: typeof p.get("roughness") === "number" ? (p.get("roughness") as number) : 0.7,
    bodySize: (["petit", "normal", "plump"] as const).includes(p.get("bodySize") as never) ? (p.get("bodySize") as PlayerSnap["bodySize"]) : "normal",
    shape: p.get("shape") === "cube" ? "cube" : "human",
  };
}

/**
 * The host's view of who is still in the round. A participant missing from this client's player
 * list (Playroom's list can lag, and a new host may not have seen everyone yet) still counts as
 * present, with a placeholder snapshot, until it has been missing for `graceMs`. Without this, a
 * host hand-over could drop a connected hunter and end the round on the spot.
 */
export function withLeaveGrace(
  players: PlayerSnap[],
  participantIds: string[],
  absentSince: Map<string, number>,
  now: number,
  graceMs: number,
): PlayerSnap[] {
  const present = new Set(players.map((p) => p.id));
  for (const id of absentSince.keys()) if (present.has(id) || !participantIds.includes(id)) absentSince.delete(id);
  const pending: PlayerSnap[] = [];
  for (const id of participantIds) {
    if (present.has(id)) continue;
    const since = absentSince.get(id) ?? now;
    absentSince.set(id, since);
    if (now - since < graceMs) pending.push(readSnap({ id, get: () => undefined, set: () => {} }));
  }
  return pending.length ? [...players, ...pending] : players;
}

export function snapsFrom(session: Session): PlayerSnap[] {
  return session.players().map(readSnap);
}

/** Cheap fingerprint of the fields the HUD renders; positions and paint strokes are excluded. */
export function hudSignature(snaps: PlayerSnap[]): string {
  return snaps
    .map(
      (p) =>
        `${JSON.stringify(p.blobs.at(-1))}|${p.twin?.round ?? ""}|${p.id}|${p.name}|${p.ready ? 1 : 0}|${p.pose}|${p.fill}|${p.camoScore ?? 0}|${p.presenceAt ?? 0}|${p.blobs.length}|${p.bodySize ?? "normal"}|${p.shape ?? "human"}`,
    )
    .join(";");
}
