"use client";

import { memo, useId, useState, type ReactNode } from "react";
import { NEAR_MISS_POINTS, SCORE_HUNT_WIN, SCORE_SURVIVE, SCORE_TAG, TAUNT_BONUS_POINTS } from "@/lib/config";
import { hunterCountFor, isSearchRace } from "@/lib/round";
import { getMap, MAPS } from "@/lib/maps";
import type { Session } from "@/lib/session";
import { MODE_DESCS, MODE_NAMES, BODY_SCALE, type BodySize, type GameMap, type PlayerSnap, type RoomState } from "@/lib/types";

/** The main map: listed first, full width. */
const FEATURED = getMap("gallery");

/** Default search time on large maps (over 3000 m², the gallery). */
const LARGE_MAP_HUNT_SEC = 150;

const BODY_SIZES: { id: BodySize; label: string; hint: string }[] = [
  { id: "petit", label: "쁘띠", hint: "절반 크기 · 느림 · 점수 60%" },
  { id: "normal", label: "보통", hint: "기본" },
  { id: "plump", label: "통통", hint: "가로 1.3배 · 빠름 · 점수 140%" },
];

const BODY_SHAPES = [
  ["human", "사람형", "자세 11종 · 벽붙기"],
  ["cube", "큐브", "0.9m 상자 · 사물 사이에 섞임"],
] as const;

const MISS_PENALTIES = [0, 1, 1.5, 2, 2.5, 3, 4, 5];

/** Toggle-style chip: one hover / pressed / disabled rule for every choice button in the lobby. */
const CHIP =
  "min-w-0 rounded-lg bg-white/8 text-paper transition-colors hover:bg-white/15 disabled:opacity-40 disabled:hover:bg-white/8 aria-pressed:bg-lime aria-pressed:text-black";
const FIELD_ROW = "flex min-h-9 min-w-0 items-center justify-between gap-2 rounded-lg bg-white/8 px-2.5 text-lb-body";
const FIELD_SELECT =
  "h-7 min-w-0 max-w-[60%] truncate rounded-md bg-[#121c17] px-1 text-right text-lb-body text-paper transition-colors hover:bg-black/40 disabled:opacity-40";
const STEP_BUTTON =
  "grid h-7 w-7 shrink-0 place-items-center rounded-md bg-white/10 text-lb-body transition-colors hover:bg-white/20 disabled:opacity-30 disabled:hover:bg-white/10";

const secs = (n: number) => `${n}초`;

/** Stable pastel per player id, so the same person keeps the same avatar colour. */
function avatarColor(id: string) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${(h * 137) % 360} 70% 72%)`;
}

interface StepperProps {
  label: string;
  min: number;
  max: number;
  step?: number;
  disabled: boolean;
  value: number;
  format?: (value: number) => string;
  onChange: (value: number) => void;
}

/** − value + : no on-screen keyboard on phones, and the value can never leave [min, max]. */
function Stepper({ label, min, max, step = 1, disabled, value, format = String, onChange }: StepperProps) {
  const set = (next: number) => onChange(Math.max(min, Math.min(max, next)));
  return (
    <div className={FIELD_ROW} role="group" aria-label={label}>
      <span className="truncate text-white/85">{label}</span>
      <span className="flex shrink-0 items-center gap-1">
        <button type="button" className={STEP_BUTTON} disabled={disabled || value <= min} onClick={() => set(value - step)} aria-label={`${label} 줄이기`}>
          −
        </button>
        <output className="min-w-10 text-center tabular-nums" aria-live="polite">{format(value)}</output>
        <button type="button" className={STEP_BUTTON} disabled={disabled || value >= max} onClick={() => set(value + step)} aria-label={`${label} 늘리기`}>
          +
        </button>
      </span>
    </div>
  );
}

interface SelectRowProps {
  label: string;
  name: string;
  title?: string;
  disabled?: boolean;
  value: string | number;
  options: { value: string | number; label: string }[];
  onChange: (value: string) => void;
}

function SelectRow({ label, name, title, disabled, value, options, onChange }: SelectRowProps) {
  return (
    <label className={FIELD_ROW} title={title}>
      <span className="truncate text-white/85">{label}</span>
      <select name={name} autoComplete="off" className={FIELD_SELECT} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value} className="bg-[#121c17] text-paper">
            {o.label}
          </option>
        ))}
      </select>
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
    <label className={`${FIELD_ROW} cursor-pointer has-disabled:cursor-not-allowed has-disabled:opacity-50`} title={hint}>
      <span className="flex min-w-0 items-center text-white/85">
        <input type="checkbox" name={name} className="mr-2 size-4 accent-lime" disabled={disabled} checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="truncate">{label}</span>
      </span>
      {hint && <span className="truncate text-lb-meta text-white/55">{hint}</span>}
    </label>
  );
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="lobby-group" aria-labelledby={id}>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <h3 id={id} className="text-lb-label text-white/60">{title}</h3>
        {aside && <span className="truncate text-lb-meta text-white/65">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

/** Floor plan from the map's own walls and big furniture: a thumbnail without image assets. */
function MapThumb({ map }: { map: GameMap }) {
  const solids = map.boxes.filter((b) => b.role === "wall" || (b.collide && !b.role && b.h >= 0.8));
  return (
    <svg viewBox={`-1 -1 ${map.w + 2} ${map.d + 2}`} className="h-16 w-20 shrink-0 rounded-md bg-black/30 text-white" aria-hidden="true">
      <rect x={0} y={0} width={map.w} height={map.d} fill="currentColor" fillOpacity={0.06} />
      {solids.map((b, i) => (
        <rect
          key={i}
          x={b.x - b.w / 2}
          y={b.z - b.d / 2}
          width={Math.max(b.w, 0.4)}
          height={Math.max(b.d, 0.4)}
          fill={b.role === "wall" ? "currentColor" : "var(--lime)"}
          fillOpacity={b.role === "wall" ? 0.7 : 0.45}
        />
      ))}
    </svg>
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
  const myId = session.myId();
  const me = people.find((p) => p.id === myId);
  const readyCount = people.filter((p) => p.ready).length;
  const practice = session.kind === "practice";
  const online = session.kind === "online";
  const race = isSearchRace(room);
  const selected = getMap(room.mapId);
  const allReady = people.length >= 2 && readyCount === people.length;
  const showShape = room.allowCube !== false;
  const showSize = room.allowBodySizes !== false;
  const patch = (next: Partial<RoomState>) => session.patchRoom(next);

  const hunterCount = hunterCountFor(people.length, room.hunterCount);
  const summary: [string, string][] = [
    ["모드", MODE_NAMES[room.mode]],
    ...(!race ? [["술래 수", `${hunterCount}명`] as [string, string]] : []),
    ["위장", secs(room.hideTime)],
    ["수색", secs(room.huntTime)],
    ["역할 확인", secs(room.prepareTime || 8)],
    ["공개 라운드", secs(room.revealTime || 30)],
    ["강제 도발", secs(room.forcedTauntSec || 45)],
    ...(!race ? [["오발 경직", room.missPenaltySec ? secs(room.missPenaltySec) : "끔"] as [string, string]] : []),
    ["탄약", !race && room.ammoEnabled ? `${room.ammoCount || 5}발` : "무제한"],
    ["술래 3인칭", room.hunterTps !== false ? "켬" : "끔"],
    ["몸 크기 변경", showSize ? "허용" : "금지"],
    ["큐브 체형", showShape ? "허용" : "금지"],
  ];

  const advanced = (
    <>
      {!race && (
        <Stepper
          label="술래 수"
          min={1}
          max={hunterCountFor(people.length, 3)}
          disabled={!host || people.length < 8}
          value={hunterCount}
          format={(n) => `${n}명`}
          onChange={(n) => patch({ hunterCount: n })}
        />
      )}
      <Stepper label="역할 확인" min={3} max={20} disabled={!host} value={room.prepareTime || 8} format={secs} onChange={(n) => patch({ prepareTime: n })} />
      <Stepper label="공개 라운드" min={5} max={60} step={5} disabled={!host} value={room.revealTime || 30} format={secs} onChange={(n) => patch({ revealTime: n })} />
      <Stepper label="강제 도발" min={15} max={90} step={5} disabled={!host} value={room.forcedTauntSec || 45} format={secs} onChange={(n) => patch({ forcedTauntSec: n })} />
      {!race && (
        <SelectRow
          label="오발 경직"
          name="missPenaltySec"
          title="멈춰 있는 대상을 쏘다 빗나가면 술래가 이 시간만큼 멈춥니다. 움직이는 대상은 제외"
          disabled={!host}
          value={room.missPenaltySec ?? 2.5}
          options={MISS_PENALTIES.map((sec) => ({ value: sec, label: sec ? secs(sec) : "끔" }))}
          onChange={(v) => patch({ missPenaltySec: Number(v) })}
        />
      )}
      <CheckRow
        label="탄약 제한"
        name="ammoEnabled"
        hint="빗나가면 −1 · 맞히면 +1"
        disabled={!host || race}
        checked={!race && Boolean(room.ammoEnabled)}
        onChange={(ammoEnabled) => patch({ ammoEnabled })}
      />
      {!race && room.ammoEnabled && (
        <Stepper label="탄 수" min={1} max={99} disabled={!host} value={room.ammoCount || 5} format={(n) => `${n}발`} onChange={(n) => patch({ ammoCount: n })} />
      )}
      <CheckRow label="술래 3인칭" name="hunterTps" disabled={!host} checked={room.hunterTps !== false} onChange={(hunterTps) => patch({ hunterTps })} />
      <CheckRow label="몸 크기 변경" name="allowBodySizes" disabled={!host} checked={showSize} onChange={(allowBodySizes) => patch({ allowBodySizes })} />
      <CheckRow label="큐브 체형 허용" name="allowCube" disabled={!host} checked={showShape} onChange={(allowCube) => patch({ allowCube })} />
      {online && (
        <CheckRow
          label="게임 중 방 목록 표시"
          name="listWhilePlaying"
          hint="끄면 코드로만 입장"
          disabled={!host}
          checked={room.listWhilePlaying !== false}
          onChange={(listWhilePlaying) => patch({ listWhilePlaying })}
        />
      )}
    </>
  );

  return (
    <aside className="lobby-panel z-20 flex max-h-[46dvh] w-full shrink-0 flex-col overflow-hidden border-b border-white/10 bg-[#121c17] md:h-full md:max-h-none md:w-[320px] md:border-r md:border-b-0 lg:w-[360px]">
      <div className="lobby-content min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {/* ① 방 헤더 */}
        <header className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-lb-meta text-lime">{serverName} · {roomLabel}</p>
            <h2 className="truncate text-lb-title">{room.roomName || "방 대기실"}</h2>
            {online && (
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-lb-meta text-white/65">
                <span className="tabular-nums">{people.length}/{room.maxPlayers}명</span>
                <span aria-hidden="true">·</span>
                <span>{room.isPrivate ? "비공개" : "공개"}</span>
                <CopyCodeButton code={session.roomCode} />
              </div>
            )}
          </div>
          <button type="button" className="h-9 shrink-0 rounded-lg bg-white/10 px-3 text-lb-body transition-colors hover:bg-white/20" onClick={() => session.leave()}>
            나가기
          </button>
        </header>

        {/* ② 참가자 */}
        <Section title="참가자" aside={practice ? `${people.length}명` : `준비 ${readyCount}/${people.length}`}>
          <ul className="grid grid-cols-2 gap-1" aria-label="참가자">
            {people.map((p) => {
              const isMe = p.id === myId;
              const isRoomHost = room.hostId === p.id;
              return (
                <li key={p.id} className={`flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 ${isMe ? "bg-lime/10 ring-1 ring-lime/30" : "bg-white/5"}`}>
                  <span
                    className="grid size-6 shrink-0 place-items-center rounded-full text-lb-meta font-bold text-black"
                    style={{ background: avatarColor(p.id) }}
                    aria-hidden="true"
                  >
                    {p.name.slice(0, 1)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-lb-body">
                    {p.name}
                    {isMe && <span className="text-lb-meta text-white/55"> 나</span>}
                  </span>
                  {isRoomHost && <HostCrown />}
                  {!practice && (
                    <span className={`shrink-0 text-lb-meta ${p.ready ? "text-lime" : "text-white/50"}`}>{p.ready ? "준비" : "대기"}</span>
                  )}
                  {host && !isMe && online && (
                    <button
                      type="button"
                      className="shrink-0 rounded-full border border-pink/40 px-1.5 text-lb-meta text-pink transition-colors hover:bg-pink/15"
                      onClick={() => {
                        if (window.confirm(`${p.name}님을 강퇴할까요?`)) session.kick(p.id);
                      }}
                      aria-label={`${p.name} 강퇴`}
                    >
                      강퇴
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </Section>

        {/* ③ 내 캐릭터 */}
        {(showShape || showSize) && (
          <Section title="내 캐릭터">
            <div className="flex flex-col gap-1.5">
              {showShape && (
                <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="체형">
                  {BODY_SHAPES.map(([id, label, hint]) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={(me?.shape ?? "human") === id}
                      onClick={() => session.me().set("shape", id, true)}
                      className={`${CHIP} min-h-11 px-1 leading-tight`}
                    >
                      <span className="block text-lb-body">{label}</span>
                      <span className="block whitespace-normal break-keep text-lb-meta opacity-70">{hint}</span>
                    </button>
                  ))}
                </div>
              )}
              {showSize && (
                <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="몸 크기">
                  {BODY_SIZES.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      aria-pressed={(me?.bodySize ?? "normal") === b.id}
                      title={b.hint}
                      onClick={() => session.me().set("bodySize", b.id, true)}
                      className={`${CHIP} min-h-11 px-1 leading-tight`}
                    >
                      <span className="block text-lb-body">{b.label}</span>
                      <span className="block whitespace-normal text-lb-meta opacity-70">
                        ×{BODY_SCALE[b.id].xz} · {Math.round(BODY_SCALE[b.id].score * 100)}%
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </Section>
        )}

        {/* ④ 맵 */}
        <Section title="맵" aside={host ? undefined : "방장이 고릅니다"}>
          <div className="flex gap-2.5 rounded-lg bg-white/5 p-2">
            <MapThumb map={selected} />
            <div className="min-w-0">
              <p className="truncate text-lb-body font-bold">{selected.name}</p>
              <p className="text-lb-meta text-lime">{selected.difficulty} · {selected.w}×{selected.d}m</p>
              <p className="mt-0.5 line-clamp-2 break-keep text-lb-meta text-white/65">{selected.blurb}</p>
            </div>
          </div>
          {host && (
            <div className="mt-1.5 grid grid-cols-3 gap-1" role="group" aria-label="맵 고르기">
              {/* The featured map spans the whole row, so the other six fill two full rows. */}
              {[FEATURED, ...MAPS.filter((m) => m !== FEATURED)].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={room.mapId === m.id}
                  // The large gallery needs a longer search; bump the hunt only if it is shorter.
                  onClick={() => patch(m.w * m.d > 3000 && room.huntTime < LARGE_MAP_HUNT_SEC ? { mapId: m.id, huntTime: LARGE_MAP_HUNT_SEC } : { mapId: m.id })}
                  title={m.blurb}
                  className={`${CHIP} min-h-9 truncate px-1 text-lb-meta font-bold ${m === FEATURED ? "col-span-3 flex items-center justify-center gap-2" : ""}`}
                >
                  {m === FEATURED && <span className="rounded-full bg-black/25 px-1.5 text-lb-meta font-normal">대표</span>}
                  {m.name}
                  {m === FEATURED && <span className="font-normal opacity-70">{m.w}×{m.d}m</span>}
                </button>
              ))}
            </div>
          )}
        </Section>

        {/* ⑤ 규칙 */}
        <Section title="규칙" aside={host ? undefined : "읽기 전용"}>
          {room.mode === "twin" && <p className="mb-1.5 text-lb-meta text-lime">위장 중 Q로 분신 한 개를 놓습니다. 분신을 맞히면 본체도 탈락합니다.</p>}
          {race && (
            <p className="mb-1.5 text-lb-meta text-lime">
              모두 숨은 뒤 각자 술래가 됩니다. {room.mode === "clue" ? "표본과 같은 몸을 차례로 찾으세요." : "다른 사람의 위장 모습을 먼저 찾으세요."} 개인 점수전 · 무제한 탄약
            </p>
          )}
          {host ? (
            <>
              <div className="lobby-settings grid grid-cols-1 gap-1">
                <SelectRow
                  label="모드"
                  name="mode"
                  value={room.mode}
                  options={Object.entries(MODE_NAMES).map(([value, label]) => ({ value, label }))}
                  onChange={(v) => patch({ mode: v as RoomState["mode"] })}
                />
                <p className="px-1 pb-1 text-lb-meta text-white/65">{MODE_DESCS[room.mode]}</p>
                {practice && !race && (
                  <SelectRow
                    label="술래"
                    name="hunterMode"
                    title="AI: 봇이 술래 · 나: 내가 술래 · 랜덤"
                    value={room.hunterMode ?? "ai"}
                    options={[{ value: "ai", label: "AI" }, { value: "human", label: "나" }, { value: "random", label: "랜덤" }]}
                    onChange={(v) => {
                      const hunterMode = v as RoomState["hunterMode"];
                      patch({ hunterMode, hunterPlayerId: hunterMode === "random" ? undefined : myId });
                    }}
                  />
                )}
                {practice && (
                  <SelectRow
                    label="연습 인원"
                    name="practiceSize"
                    value={room.maxPlayers}
                    options={[2, 4, 8].map((n) => ({ value: n, label: `${n}명` }))}
                    onChange={(v) => session.setRoom({ ...session.getRoom(), maxPlayers: Number(v) })}
                  />
                )}
                <Stepper label="위장 시간" min={30} max={180} step={5} disabled={false} value={room.hideTime} format={secs} onChange={(n) => patch({ hideTime: n })} />
                <Stepper label="수색 시간" min={60} max={300} step={10} disabled={false} value={room.huntTime} format={secs} onChange={(n) => patch({ huntTime: n })} />
              </div>
              <details className="mt-1.5">
                <summary className="flex min-h-9 items-center gap-1.5 rounded-lg px-1 text-lb-body text-white/75 transition-colors hover:text-paper">
                  <span className="lobby-chevron inline-block transition-transform" aria-hidden="true">›</span>
                  고급 설정
                </summary>
                <div className="lobby-settings mt-1 grid grid-cols-1 gap-1">{advanced}</div>
              </details>
            </>
          ) : (
            <>
            <p className="pb-1 text-lb-meta text-white/65">{MODE_NAMES[room.mode]} · {MODE_DESCS[room.mode]}</p>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
              {summary.map(([label, value]) => (
                <div key={label} className="flex min-w-0 items-baseline justify-between gap-2 border-b border-white/5 py-0.5">
                  <dt className="truncate text-lb-meta text-white/60">{label}</dt>
                  <dd className="shrink-0 text-lb-body tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            </>
          )}
        </Section>

        <p className="text-center text-lb-meta text-white/60">
          {race
            ? "발견 +80 · 시간 보너스 최대 +40 · 생존 +60"
            : `발견 +${SCORE_TAG} · 생존 +${SCORE_SURVIVE} · 술래 승 +${SCORE_HUNT_WIN} · 근거리 속임 ≤25/초 · 아슬아슬 +${NEAR_MISS_POINTS} · 도발 버티기 +${TAUNT_BONUS_POINTS}`}
        </p>
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-white/10 bg-[#16251e] p-2.5">
        {!practice && (
          <button
            type="button"
            className={`${CHIP} h-11 flex-1 rounded-xl text-lb-body font-bold`}
            aria-pressed={!!me?.ready}
            onClick={() => session.me().set("ready", !me?.ready, true)}
          >
            {me?.ready ? "준비 완료" : "준비"}
          </button>
        )}
        {host ? (
          <button
            type="button"
            onClick={onStart}
            disabled={!allReady}
            className="h-11 flex-[2] rounded-xl bg-lime text-lb-title text-black transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:brightness-100"
          >
            {people.length < 2 ? "2인 이상 필요" : allReady ? "라운드 시작" : `준비 ${readyCount}/${people.length} · 시작 대기`}
          </button>
        ) : (
          <span className="flex-[2] text-center text-lb-meta text-white/75">방장 시작 대기 · 준비 {readyCount}/{people.length}</span>
        )}
      </footer>
    </aside>
  );
});

export function HostCrown() {
  return (
    <span className="shrink-0 text-lb-meta leading-none" role="img" aria-label="방장">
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
      className="rounded-full border border-lime/40 px-2.5 py-0.5 text-lb-label tracking-[0.12em] text-lime transition-colors hover:bg-lime/10"
      title="초대 링크 복사"
    >
      {code}
      <span className="ml-1.5 text-lb-meta tracking-normal text-white/60">{copied ? "복사됨" : "복사"}</span>
    </button>
  );
}
