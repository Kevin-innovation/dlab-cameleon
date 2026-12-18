import type { NextRequest } from "next/server";
import { MAPS } from "@/lib/maps";
import { isLobbyAdminKey } from "@/lib/rooms/admin";
import { directoryErrorResponse, getLobbyAdminKey, getRoundLogStore, jsonResponse, rateLimitResponse } from "@/lib/rooms/server";
import { parseRoundRecord, summarizeRounds, type RoundRecord } from "@/lib/round-log";

export const dynamic = "force-dynamic";

const MAP_IDS = MAPS.map((m) => m.id);

/** The host of an online room reports a finished round. */
export async function POST(request: NextRequest) {
  const limited = rateLimitResponse(request);
  if (limited) return limited;
  try {
    const raw = await request.text();
    if (raw.length > 1000) return jsonResponse({ status: 413, body: { ok: false, error: "too large" } });
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return jsonResponse({ status: 400, body: { ok: false, error: "invalid json" } });
    }
    const record = parseRoundRecord(body, MAP_IDS, Date.now());
    if (!record) return jsonResponse({ status: 400, body: { ok: false, error: "invalid round" } });
    await getRoundLogStore().add(record);
    return jsonResponse({ status: 200, body: { ok: true } });
  } catch (error) {
    return directoryErrorResponse(error);
  }
}

/** Balance summary for the operator: `GET /api/rounds` with header `x-admin-key`. */
export async function GET(request: NextRequest) {
  const limited = rateLimitResponse(request);
  if (limited) return limited;
  if (!isLobbyAdminKey(request.headers.get("x-admin-key"), getLobbyAdminKey())) {
    return jsonResponse({ status: 403, body: { ok: false, error: "forbidden" } });
  }
  try {
    const records = (await getRoundLogStore().list()) as RoundRecord[];
    return jsonResponse({ status: 200, body: { ok: true, ...summarizeRounds(records) } });
  } catch (error) {
    return directoryErrorResponse(error);
  }
}
