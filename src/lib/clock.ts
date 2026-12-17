export type ClockSample = { sentAt: number; receivedAt: number; hostNow: number };

/**
 * Host clock minus local clock (ms), NTP-style: the sample with the shortest round trip
 * is the least delayed, and the host stamped it roughly halfway through that trip.
 */
export function clockOffset(samples: readonly ClockSample[]): number | undefined {
  let best: ClockSample | undefined;
  for (const s of samples) {
    if (!Number.isFinite(s.hostNow) || !(s.receivedAt >= s.sentAt)) continue;
    if (!best || s.receivedAt - s.sentAt < best.receivedAt - best.sentAt) best = s;
  }
  return best && Math.round(best.hostNow - (best.sentAt + best.receivedAt) / 2);
}
