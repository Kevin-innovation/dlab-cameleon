"use client";

import { isSearchRace } from "@/lib/round";
import { SCORE_HUNT_WIN, SCORE_SURVIVE, SCORE_TAG } from "@/lib/config";
import type { PlayerSnap, RoomState } from "@/lib/types";
import { AccessibleModal } from "../AccessibleModal";

export function ResultPanel({
  room,
  people,
  host,
  onNext,
}: {
  room: RoomState;
  people: PlayerSnap[];
  host: boolean;
  onNext: () => void;
}) {
  const ranked = people.filter((p) => room.participantIds.includes(p.id)).sort((a, b) => (room.scores[b.id] ?? 0) - (room.scores[a.id] ?? 0));
  return (
    <AccessibleModal
      titleId="result-title"
      panelClassName="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-3xl bg-[#121c17] p-6 text-center shadow-2xl"
    >
        <p className="text-lime">라운드 {room.round}</p>
        <h2 id="result-title" className="text-wrap-balance font-display text-4xl">{isSearchRace(room) ? "개인전 순위" : room.winner === "hiders" ? "카멜레온 승!" : "술래 승!"}</h2>
        <p className="mt-2 text-xs text-white/65">
          {isSearchRace(room) ? "선착순 발견 +80 · 시간 보너스 최대 +40 · 생존 +60" :
            <>발견 +{SCORE_TAG} · 기본 생존 +{SCORE_SURVIVE} · 술래 승리 +{SCORE_HUNT_WIN} · 체형에 따라 생존과 속임 점수 조정</>}
        </p>
        {!isSearchRace(room) && <Highlights room={room} people={people} />}
        <ul className="mt-4 space-y-1 text-left">
          {ranked.map((p, i) => (
            <li key={p.id} className="flex justify-between rounded-lg bg-white/5 px-3 py-1">
              <span>
                {i + 1}. {p.name}
              </span>
              <span className="flex items-baseline gap-2 tabular-nums">
                {(room.missed?.[p.id] ?? 0) > 0 && <span className="text-[11px] text-cyan-200">속임 +{Math.round(room.missed[p.id])}</span>}
                {room.roundStartScores && <span className="text-xs">이번 판 +{(room.scores[p.id] ?? 0) - (room.roundStartScores[p.id] ?? 0)}</span>}
                <span className="text-lime">누적 {room.scores[p.id] ?? 0}</span>
              </span>
            </li>
          ))}
        </ul>
        {host && (
          <button type="button" onClick={onNext} className="mt-5 w-full rounded-full bg-lime py-2 font-display text-black">
            다음 라운드
          </button>
        )}
    </AccessibleModal>
  );
}

export function RevealPanel({ room, player, onStep }: {
  room: RoomState;
  player: PlayerSnap;
  onStep: (step: number) => void;
}) {
  return (
    <div className="absolute bottom-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-2xl bg-[#101e19]/95 px-2 py-2 text-center shadow-lg">
      <button type="button" aria-label="이전 은신처" onClick={() => onStep(-1)} className="h-11 w-11 rounded-xl bg-white/10 text-xl">←</button>
      <div className="min-w-44">
        <p className="font-display text-lg text-lime">{player.name}</p>
        <p className="text-xs text-white/85">{room.caughtIds.includes(player.id) ? "발견됨" : "생존"} · 속임 +{room.missed[player.id] ?? 0}</p>
      </div>
      <button type="button" aria-label="다음 은신처" onClick={() => onStep(1)} className="h-11 w-11 rounded-xl bg-white/10 text-xl">→</button>
    </div>
  );
}

/** Round highlights: who fooled the hunter from closest, the most near misses, and misfires. */
function Highlights({ room, people }: { room: RoomState; people: PlayerSnap[] }) {
  const name = (id: string) => people.find((p) => p.id === id)?.name ?? "…";
  const stats = Object.entries(room.stats ?? {});
  const survivors = stats.filter(([id, s]) => s.closest !== undefined && !room.caughtIds.includes(id));
  const bold = survivors.sort((a, b) => (a[1].closest ?? 99) - (b[1].closest ?? 99))[0];
  const nearMiss = stats.filter(([, s]) => (s.nearMiss ?? 0) > 0).sort((a, b) => (b[1].nearMiss ?? 0) - (a[1].nearMiss ?? 0))[0];
  const taunter = stats.filter(([, s]) => (s.tauntBonus ?? 0) > 0).sort((a, b) => (b[1].tauntBonus ?? 0) - (a[1].tauntBonus ?? 0))[0];
  const misfires = room.hunterIds.map((id) => [id, room.stats?.[id]?.misfires ?? 0] as const);
  const rows = [
    bold && { label: "가장 가까이서 버틴 카멜레온", value: `${name(bold[0])} · ${bold[1].closest}m` },
    nearMiss && { label: "아슬아슬 최다", value: `${name(nearMiss[0])} · ${nearMiss[1].nearMiss}회` },
    taunter && { label: "도발 성공", value: `${name(taunter[0])} · +${taunter[1].tauntBonus}` },
    ...misfires.map(([id, n]) => ({ label: `${name(id)} 오발`, value: `${n}회` })),
  ].filter((row): row is { label: string; value: string } => Boolean(row));
  if (!rows.length) return null;
  return (
    <dl className="mt-4 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 rounded-xl bg-white/5 px-3 py-2 text-left text-sm">
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="text-white/70">{row.label}</dt>
          <dd className="text-right font-semibold tabular-nums text-lime">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}
