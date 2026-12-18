import "server-only";
import { Redis } from "@upstash/redis";
import { clientKeyFromHeaders, MemoryRateLimiter } from "./ratelimit";
import { MemoryRoomDirectoryStore, RedisRoomDirectoryStore, type DirectoryRedis, type RoomDirectoryStore } from "./store";

/** Per-instance abuse guard. 240/min per IP leaves room for several players behind one NAT (list poll 12/min + heartbeat 6/min each). */
const limiter = new MemoryRateLimiter({ limit: 240, windowMs: 60_000 });
const chatLimiter = new MemoryRateLimiter({ limit: 30, windowMs: 60_000 });

/** The moderation key is server-only; never expose it through a public config variable. */
export function getLobbyAdminKey(): string | null {
  const key = process.env.LOBBY_ADMIN_KEY?.trim();
  return key && key.length >= 6 ? key : null;
}

/** Returns a 429 response when the caller exceeded the budget, otherwise null. */
export function rateLimitResponse(request: Request): Response | null {
  const result = limiter.hit(clientKeyFromHeaders(request.headers));
  if (result.allowed) return null;
  return Response.json(
    { ok: false, error: "too many requests" },
    { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "60" } },
  );
}

/** Sending is stricter than polling so a public channel cannot be flooded by one client. */
export function chatRateLimitResponse(request: Request): Response | null {
  const result = chatLimiter.hit(clientKeyFromHeaders(request.headers));
  if (result.allowed) return null;
  return Response.json(
    { ok: false, error: "too many chat messages" },
    { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "60" } },
  );
}

/**
 * Resolves the room directory backend once per server instance.
 * Upstash credentials come from the Vercel Marketplace integration (KV_REST_API_*)
 * or a hand-configured UPSTASH_REDIS_REST_* pair. Without them, local development
 * falls back to an in-memory store; production refuses to start the directory.
 */
export class DirectoryUnavailableError extends Error {
  constructor() {
    super("Room directory is not configured: set KV_REST_API_URL and KV_REST_API_TOKEN");
    this.name = "DirectoryUnavailableError";
  }
}

let cached: RoomDirectoryStore | null = null;
let warned = false;

function readCredentials(): { url: string; token: string } | null {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}

export function getRoomDirectoryStore(): RoomDirectoryStore {
  if (cached) return cached;
  const credentials = readCredentials();
  if (credentials) {
    const redis = new Redis({ url: credentials.url, token: credentials.token });
    cached = new RedisRoomDirectoryStore(redis as unknown as DirectoryRedis);
    return cached;
  }
  if (process.env.VERCEL_ENV === "production") throw new DirectoryUnavailableError();
  if (!warned) {
    warned = true;
    console.warn("[rooms] Redis credentials missing; using in-memory room directory (development only).");
  }
  cached = new MemoryRoomDirectoryStore();
  return cached;
}

export function jsonResponse(result: { status: number; body: unknown }): Response {
  return Response.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}

export function directoryErrorResponse(error: unknown): Response {
  const unavailable = error instanceof DirectoryUnavailableError;
  if (!unavailable) console.error("[rooms] directory request failed", error);
  return jsonResponse({
    status: unavailable ? 503 : 500,
    body: { ok: false, error: unavailable ? "room directory unavailable" : "internal error" },
  });
}

/** Finished-round records for balance tuning: a capped Redis list, or memory in development. */
export interface RoundLogStore {
  add(record: unknown): Promise<void>;
  list(): Promise<unknown[]>;
}

const ROUND_LOG_KEY = "cm:rounds";
/** Enough for a few hundred play sessions; older rounds roll off. */
const ROUND_LOG_MAX = 2000;
let roundLog: RoundLogStore | null = null;

export function getRoundLogStore(): RoundLogStore {
  if (roundLog) return roundLog;
  const credentials = readCredentials();
  if (credentials) {
    const redis = new Redis({ url: credentials.url, token: credentials.token });
    roundLog = {
      add: async (record) => {
        await redis.lpush(ROUND_LOG_KEY, record);
        await redis.ltrim(ROUND_LOG_KEY, 0, ROUND_LOG_MAX - 1);
      },
      list: () => redis.lrange(ROUND_LOG_KEY, 0, ROUND_LOG_MAX - 1),
    };
    return roundLog;
  }
  if (process.env.VERCEL_ENV === "production") throw new DirectoryUnavailableError();
  const memory: unknown[] = [];
  roundLog = {
    add: async (record) => {
      memory.unshift(record);
      memory.length = Math.min(memory.length, ROUND_LOG_MAX);
    },
    list: async () => memory.slice(),
  };
  return roundLog;
}
