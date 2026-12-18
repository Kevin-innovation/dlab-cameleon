"use client";

import { memo, useState } from "react";
import { NEAR_MISS_POINTS, SCORE_HUNT_WIN, SCORE_SURVIVE, SCORE_TAG, TAUNT_BONUS_POINTS } from "@/lib/config";
import { hunterCountFor, isSearchRace } from "@/lib/round";
import { getMap, MAPS } from "@/lib/maps";
import type { Session } from "@/lib/session";
import { MODE_NAMES, BODY_SCALE, type BodySize, type PlayerSnap, type RoomState } from "@/lib/types";

/** Default search time on large maps (over 3000 m², the gallery). */
const LARGE_MAP_HUNT_SEC = 150;

const BODY_SIZES: { id: BodySize; label: string; hint: string }[] = [
  { id: "petit", label: "쁘띠", hint: "절반 크기 · 느림 · 점수 60%" },
  { id: "normal", label: "보통", hint: "기본" },
  { id: "plump", label: "통통", hint: "가로 1.3배 · 빠름 · 점수 140%" },
];

const FIELD_ROW = "flex min-h-8 min-w-0 items-center justify-between gap-2 rounded-lg bg-white/8 px-2";
const FIELD_SELECT = "h-7 min-w-0 max-w-[60%] truncate rounded-md bg-[#121c17] px-1 text-right text-xs text-paper";
const FIELD_LABEL = "whitespace-nowrap text-xs text-white/85";
const FIELD_INPUT = "h-7 w-10 bg-transparent text-right text-sm tabular-nums disabled:opacity-40";

interface NumberFieldProps {
  label: string;
  name: string;
  min: number;
  max: number;
  disabled: boolean;
  value: number;
  onChange: (value: number) => void;
}

/** One-line numeric option: label left, narrow field right, clamped to [min, max]. */
function NumberField({ label, name, min, max, disabled, value, onChange }: NumberFieldProps) {
  return (
    <label className={FIELD_ROW}>
      <span className={FIELD_LABEL}>{label}</span>
      <input
        type="number"
        name={name}
        autoComplete="off"
        inputMode="numeric"
        min={min}
        max={max}
        disabled={disabled}
        className={FIELD_INPUT}
        value={value}
        onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || min)))}
      />
    </label>
  );
}

interface CheckRowProps {
  label: string;
  name: string;
  hint?: string;
  disabled: boolean;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

function CheckRow({ label, name, hint, disabled, checked, onChange }: CheckRowProps) {
  return (
    <label className={FIELD_ROW} title={hint}>
      <span className={FIELD_LABEL}>
        <input type="checkbox" name={name} className="mr-2 accent-lime" disabled={disabled} checked={checked} onChange={(e) => onChange(e.target.checked)} />
        {label}
      </span>
      {hint && <span className="truncate text-[11px] text-white/50">{hint}</span>}
    </label>
  );
}

export const Lobby = memo(function Lobby({
  session,
  room,
  people,
  serverName,
  roomLabel,
  onStart,
}: {
  session: Session;
  room: RoomState;
  people: PlayerSnap[];
  serverName: string;
  roomLabel: string;
  onStart: () => void;
}) {
  const host = session.isHost();
  const me = people.find((p) => p.id === session.myId());
  const readyCount = people.filter((p) => p.ready).length;
  const practice = session.kind === "practice";
  const selected = getMap(room.mapId);
  const allReady = people.length >= 2 && readyCount === people.length;
  return (
    <aside className="lobby-panel z-20 flex max-h-[46dvh] w-full shrink-0 flex-col overflow-hidden border-b border-white/10 bg-[#121c17] md:h-full md:max-h-none md:w-[320px] md:border-r md:border-b-0 lg:w-[360px]">
      <div className="lobby-content min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <header className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-xs text-lime">{serverName} · {roomLabel}</p>
          <h2 className="truncate font-display text-2xl">{room.roomName || "방 대기실"}</h2>
        </div>
        <button type="button" className="h-9 shrink-0 rounded-lg bg-white/10 px-3 text-sm" onClick={() => session.leave()}>
          나가기
        </button>
      </header>
      {session.kind === "online" && (
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-white/65">
          <span>
            인원 <span className="font-display text-base text-lime tabular-nums">{people.length}/{room.maxPlayers}</span>
          </span>
          <span aria-hidden="true">·</span>
          <span>{room.isPrivate ? "비공개 방" : "공개 방"}</span>
          <span aria-hidden="true">·</span>
          <CopyCodeButton code={session.roomCode} />
        </div>
      )}
      <ul className={`grid gap-1 ${practice ? "grid-cols-2" : ""}`} aria-label="참가자">
        {people.map((p) => {
          const isMe = p.id === session.myId();
          const isRoomHost = room.hostId === p.id;
          return (
            <li key={p.id} className="flex items-center justify-between gap-1 rounded-lg bg-white/5 px-2 py-1 text-[13px]">
              <span className="flex min-w-0 items-center gap-1.5">
                {isRoomHost && <HostCrown />}
                <span className="truncate">
                  {p.name}
                  {isMe ? " (나)" : ""}
                  {isRoomHost && !practice ? " · 방장" : ""}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                {practice ? <span aria-label="준비됨" className="text-xs text-lime">✓</span> :
                  <span className={p.ready ? "text-lime" : "text-white/60"}>{p.ready ? "준비" : "대기"}</span>}
                {host && !isMe && session.kind === "online" && (
                  <button
                    type="button"
                    className="rounded-full border border-pink/40 px-2 py-0.5 text-[11px] text-pink"
                    onClick={() => {
                      if (window.confirm(`${p.name}님을 강퇴할까요?`)) session.kick(p.id);
                    }}
                    aria-label={`${p.name} 강퇴`}
                  >
                    강퇴
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {room.allowCube !== false && (
        <div className="lobby-group">
          <div id="body-shape-label" className="text-xs text-white/60">체형</div>
          <div className="mt-1 grid grid-cols-2 gap-1.5" role="group" aria-labelledby="body-shape-label">
            {([
              ["human", "사람형", "자세 11종 · 벽붙기"],
              ["cube", "큐브", "0.9m 상자 · 사물 사이에 섞임"],
            ] as const).map(([id, label, hint]) => {
              const active = (me?.shape ?? "human") === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => session.me().set("shape", id, true)}
                  className={`min-h-10 rounded-lg text-xs leading-tight ${active ? "bg-lime text-black" : "bg-white/10"}`}
                >
                  {label}
                  <span className="block text-[10px] opacity-70">{hint}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {room.allowBodySizes !== false && (
        <div className="lobby-group">
          <div id="body-size-label" className="text-xs text-white/60">몸 크기</div>
          <div className="mt-1 grid grid-cols-3 gap-1.5" role="group" aria-labelledby="body-size-label">
            {BODY_SIZES.map((b) => {
              const active = (me?.bodySize ?? "normal") === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  aria-pressed={active}
                  title={b.hint}
                  onClick={() => session.me().set("bodySize", b.id, true)}
                  className={`min-h-10 rounded-lg text-xs leading-tight ${active ? "bg-lime text-black" : "bg-white/10"}`}
                >
                  {b.label}
                  <span className="block text-[10px] opacity-70">
                    ×{BODY_SCALE[b.id].xz} · 점수 {Math.round(BODY_SCALE[b.id].score * 100)}%
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="lobby-group">
          <div className="flex justify-between text-xs text-white/65">
            <span id="map-label">맵</span>
            <span>{selected.difficulty} · {selected.w} × {selected.d}m</span>
          </div>
          <div className="mt-1 grid grid-cols-3 gap-1" role="group" aria-labelledby="map-label">
            {MAPS.map((m) => (
              <button
                key={m.id}
                type="button"
                disabled={!host}
                aria-pressed={room.mapId === m.id}
                // The large gallery needs a longer search; bump the hunt only if it is shorter.
                onClick={() => session.patchRoom(m.w * m.d > 3000 && room.huntTime < LARGE_MAP_HUNT_SEC ? { mapId: m.id, huntTime: LARGE_MAP_HUNT_SEC } : { mapId: m.id })}
                title={m.blurb}
                className={`min-h-8 min-w-0 rounded-lg font-display text-xs ${room.mapId === m.id ? "bg-lime text-black" : "bg-white/8"}`}
              >
                {m.name}
              </button>
            ))}
          </div>
          <p className="mt-1.5 break-keep text-[11px] leading-snug text-white/70">{selected.blurb}</p>
      </div>
      <div className="lobby-group">
        <div className="text-xs text-white/65">게임 설정</div>
        {room.mode === "twin" && <p className="mt-2 text-xs text-lime">위장 중 Q로 분신 한 개를 놓습니다. 분신을 맞히면 본체도 탈락합니다.</p>}
        {isSearchRace(room) && <p className="mt-2 text-xs text-lime">모두 숨은 뒤 각자 술래가 됩니다. {room.mode === "clue" ? "표본과 같은 몸을 차례로 찾으세요." : "다른 사람의 위장 모습을 먼저 찾으세요."} 개인 점수전 · 무제한 탄약</p>}
        <div className="lobby-settings mt-1 grid grid-cols-2 gap-1 text-sm">
          <label className={FIELD_ROW}>
            <span className={FIELD_LABEL} title="기본: 발견되면 관전 · 감염: 발견되면 술래 합류">모드</span>
            <select
              name="mode"
              autoComplete="off"
              className={FIELD_SELECT}
              disabled={!host}
              value={room.mode}
              onChange={(e) => session.patchRoom({ mode: e.target.value as RoomState["mode"] })}
            >
              {Object.entries(MODE_NAMES).map(([mode, label]) => (
                <option key={mode} value={mode} className="bg-[#121c17] text-paper">{label}</option>
              ))}
            </select>
          </label>
          {session.kind === "practice" && !isSearchRace(room) && (
            <label className={FIELD_ROW}>
              <span className={FIELD_LABEL} title="AI: 봇이 술래 · 나: 내가 술래 · 랜덤">술래</span>
              <select
                name="hunterMode"
                autoComplete="off"
                className={FIELD_SELECT}
                value={room.hunterMode ?? "ai"}
                onChange={(e) => {
                  const hunterMode = e.target.value as RoomState["hunterMode"];
                  session.patchRoom({
                    hunterMode,
                    hunterPlayerId: hunterMode === "random" ? undefined : session.myId(),
                  });
                }}
              >
                <option value="ai" className="bg-[#121c17] text-paper">AI</option>
                <option value="human" className="bg-[#121c17] text-paper">나</option>
                <option value="random" className="bg-[#121c17] text-paper">랜덤</option>
              </select>
            </label>
          )}
          {session.kind === "practice" && (
            <label className={FIELD_ROW}>
              <span className={FIELD_LABEL}>연습 인원</span>
              <select name="practiceSize" className={FIELD_SELECT} value={room.maxPlayers}
                onChange={(e) => session.setRoom({ ...session.getRoom(), maxPlayers: Number(e.target.value) })}>
                {[2, 4, 8].map((n) => <option key={n} value={n} className="bg-[#121c17]">{n}명</option>)}
              </select>
            </label>
          )}
          {!isSearchRace(room) && <NumberField
            label="술래 수"
            name="hunterCount"
            min={1}
            max={hunterCountFor(people.length, 3)}
            disabled={!host || people.length < 8}
            value={hunterCountFor(people.length, room.hunterCount)}
            onChange={(hunterCount) => session.patchRoom({ hunterCount })}
          />}
          <NumberField
            label="역할 확인(초)"
            name="prepareTime"
            min={3}
            max={20}
            disabled={!host}
            value={room.prepareTime || 8}
            onChange={(prepareTime) => session.patchRoom({ prepareTime })}
          />
          <NumberField
            label="위장(초)"
            name="hideTime"
            min={30}
            max={180}
            disabled={!host}
            value={room.hideTime}
            onChange={(hideTime) => session.patchRoom({ hideTime })}
          />
          <NumberField
            label="수색(초)"
            name="huntTime"
            min={60}
            max={300}
            disabled={!host}
            value={room.huntTime}
            onChange={(huntTime) => session.patchRoom({ huntTime })}
          />
          <NumberField
            label="공개 라운드(초)"
            name="revealTime"
            min={5}
            max={60}
            disabled={!host}
            value={room.revealTime || 30}
            onChange={(revealTime) => session.patchRoom({ revealTime })}
          />
          <NumberField
            label="강제 도발(초)"
            name="forcedTauntSec"
            min={15}
            max={90}
            disabled={!host}
            value={room.forcedTauntSec || 45}
            onChange={(forcedTauntSec) => session.patchRoom({ forcedTauntSec })}
          />
          {!isSearchRace(room) && (
            <label className={FIELD_ROW} title="멈춰 있는 대상을 쏘다 빗나가면 술래가 이 시간만큼 멈춥니다. 움직이는 대상은 제외">
              <span className={FIELD_LABEL}>오발 경직</span>
              <select
                name="missPenaltySec"
                autoComplete="off"
                className={FIELD_SELECT}
                disabled={!host}
                value={room.missPenaltySec ?? 2.5}
                onChange={(e) => session.patchRoom({ missPenaltySec: Number(e.target.value) })}
              >
                {[0, 1, 1.5, 2, 2.5, 3, 4, 5].map((sec) => (
                  <option key={sec} value={sec} className="bg-[#121c17] text-paper">{sec ? `${sec}초` : "끔"}</option>
                ))}
              </select>
            </label>
          )}
          <CheckRow
            label="술래 3인칭"
            name="hunterTps"
            disabled={!host}
            checked={room.hunterTps !== false}
            onChange={(hunterTps) => session.patchRoom({ hunterTps })}
          />
          <CheckRow
            label="몸 크기 변경"
            name="allowBodySizes"
            disabled={!host}
            checked={room.allowBodySizes !== false}
            onChange={(allowBodySizes) => session.patchRoom({ allowBodySizes })}
          />
          <CheckRow
            label="큐브 체형 허용"
            name="allowCube"
            disabled={!host}
            checked={room.allowCube !== false}
            onChange={(allowCube) => session.patchRoom({ allowCube })}
          />
          {session.kind === "online" && (
            <CheckRow
              label="게임 중 방 목록 표시"
              name="listWhilePlaying"
              hint="끄면 코드로만 입장"
              disabled={!host}
              checked={room.listWhilePlaying !== false}
              onChange={(listWhilePlaying) => session.patchRoom({ listWhilePlaying })}
            />
          )}
          <label className={FIELD_ROW} title="빗나가면 −1 · 맞히면 +1 · 도망치는 상대는 무료">
            <span className={FIELD_LABEL}>
              <input
                type="checkbox"
                name="ammoEnabled"
                className="mr-2 accent-lime"
                disabled={!host || isSearchRace(room)}
                checked={!isSearchRace(room) && Boolean(room.ammoEnabled)}
                onChange={(e) => session.patchRoom({ ammoEnabled: e.target.checked })}
              />
              탄약 제한
            </span>
            <span className="flex items-center gap-1.5 text-xs text-white/60">
              <input
                aria-label="탄 수"
                type="number"
                name="ammoCount"
                autoComplete="off"
                inputMode="numeric"
                min={1}
                max={99}
                disabled={!host || isSearchRace(room) || !room.ammoEnabled}
                className={FIELD_INPUT}
                value={room.ammoCount || 5}
                onChange={(e) => session.patchRoom({ ammoCount: Math.max(1, Math.min(99, Number(e.target.value) || 5)) })}
              />
            </span>
          </label>
        </div>
      </div>
      <p className="text-center text-[11px] text-white/65">
        {isSearchRace(room) ? "발견 +80 · 시간 보너스 최대 +40 · 생존 +60" :
          `발견 +${SCORE_TAG} · 생존 +${SCORE_SURVIVE} · 술래 승 +${SCORE_HUNT_WIN} · 근거리 속임 ≤25/초 · 아슬아슬 +${NEAR_MISS_POINTS} · 도발 버티기 +${TAUNT_BONUS_POINTS}`}
      </p>
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-white/10 bg-[#16251e] p-2.5">
        {!practice && (
          <button type="button" className="h-11 flex-1 rounded-xl bg-white/10 font-display"
            aria-pressed={!!me?.ready} onClick={() => session.me().set("ready", !me?.ready, true)}>
            {me?.ready ? "준비 완료" : "준비"}
          </button>
        )}
        {host ? (
          <button type="button" onClick={onStart} disabled={!allReady}
            className="h-11 flex-[2] rounded-xl bg-lime font-display text-lg text-black disabled:cursor-not-allowed disabled:opacity-60">
            {people.length < 2 ? "2인 이상 필요" : allReady ? "라운드 시작" : `준비 ${readyCount}/${people.length} · 시작 대기`}
          </button>
        ) : (
          <span className="flex-[2] text-center text-xs text-white/75">방장 시작 대기 · 준비 {readyCount}/{people.length}</span>
        )}
      </footer>
    </aside>
  );
});

export function HostCrown() {
  return (
    <span className="shrink-0 text-sm leading-none" role="img" aria-label="방장">
      👑
    </span>
  );
}

function CopyCodeButton({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const link = `${window.location.origin}/#r=${code}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      window.prompt("초대 링크를 복사하세요", link);
    }
  };
  return (
    <button
      type="button"
      onClick={() => void copy()}
      className="rounded-full border border-lime/40 px-2.5 py-0.5 font-display text-sm tracking-[0.12em] text-lime"
      title="초대 링크 복사"
    >
      {code}
      <span className="ml-1.5 text-[10px] tracking-normal text-white/60">{copied ? "복사됨" : "복사"}</span>
    </button>
  );
}
