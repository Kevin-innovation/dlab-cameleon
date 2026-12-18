import { MODE_NAMES, type Mode } from "./types";

/** One finished online round, sent once by the host. No names or ids of players are kept. */
export type RoundRecord = {
  /** `<room code>:<round>` so a host hand-over that re-sends the same round is counted once. */
  id: string;
  at: number;
  mode: Mode;
  mapId: string;
  /** "none" for the search modes, which have no team winner. */
  winner: "hunters" | "hiders" | "none";
  players: number;
  /** Hunters when the hunt started (infection adds more later). */
  hunters: number;
  caught: number;
  /** Seconds the hunt actually lasted, and the room's limit. */
  huntSec: number;
  huntTime: number;
};

const int = (v: unknown, min: number, max: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;

/** Validates an untrusted body; returns null when anything is off. */
export function parseRoundRecord(raw: unknown, mapIds: readonly string[], now: number): RoundRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" && /^[A-Z0-9]{4,12}:\d{1,5}$/.test(r.id) ? r.id : null;
  const mode = typeof r.mode === "string" && r.mode in MODE_NAMES ? (r.mode as Mode) : null;
  const mapId = typeof r.mapId === "string" && mapIds.includes(r.mapId) ? r.mapId : null;
  const winner = r.winner === "hunters" || r.winner === "hiders" || r.winner === "none" ? r.winner : null;
  const players = int(r.players, 2, 16);
  const hunters = int(r.hunters, 0, 16);
  const caught = int(r.caught, 0, 16);
  const huntTime = int(r.huntTime, 10, 900);
  const huntSec = int(r.huntSec, 0, 900);
  if (!id || !mode || !mapId || !winner || players === null || hunters === null || caught === null || huntTime === null || huntSec === null) return null;
  if (hunters > players || caught > players) return null;
  return { id, at: now, mode, mapId, winner, players, hunters, caught, huntSec: Math.min(huntSec, huntTime), huntTime };
}

type Bucket = { rounds: number; hiderWins: number; hunterWins: number; avgHuntSec: number; avgCaughtPct: number };

/** Win rates and pace per mode and per map, newest record winning on duplicate ids. */
export function summarizeRounds(records: RoundRecord[]) {
  const seen = new Set<string>();
  // QATEST ids are API smoke tests run against the shared store.
  const unique = records.filter((r) => !r.id.startsWith("QATEST") && !seen.has(r.id) && seen.add(r.id));
  const group = (key: (r: RoundRecord) => string) => {
    const out: Record<string, Bucket> = {};
    for (const r of unique) {
      const b = (out[key(r)] ??= { rounds: 0, hiderWins: 0, hunterWins: 0, avgHuntSec: 0, avgCaughtPct: 0 });
      b.rounds += 1;
      if (r.winner === "hiders") b.hiderWins += 1;
      if (r.winner === "hunters") b.hunterWins += 1;
      b.avgHuntSec += r.huntSec;
      const hiders = Math.max(1, r.players - r.hunters);
      b.avgCaughtPct += (100 * r.caught) / hiders;
    }
    for (const b of Object.values(out)) {
      b.avgHuntSec = Math.round(b.avgHuntSec / b.rounds);
      b.avgCaughtPct = Math.round(b.avgCaughtPct / b.rounds);
    }
    return out;
  };
  return { rounds: unique.length, byMode: group((r) => r.mode), byMap: group((r) => r.mapId) };
}
