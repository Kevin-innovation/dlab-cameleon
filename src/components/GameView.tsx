"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  HIDER_HUNT_SPEED,
  NEAR_MISS_POINTS,
  TAUNT_BONUS_POINTS,
  MISSED_FLUSH_MS,
  MISSED_SHOWN_MS,
  SHOT_COOLDOWN,
  SYNC_HZ,
  TAUNT_COOLDOWN,
  WHITE,
  SCORE_TAG,
  SCORE_SURVIVE,
  SCORE_HUNT_WIN,
} from "@/lib/config";
import { drawBodyPreview } from "@/lib/engine/character";
import { GameWorld } from "@/lib/engine/world";
import { bakePaint, camouflageMeter, compactPaint, PAINT_GRID } from "@/lib/camouflage";
import { pushRecentColor } from "@/lib/color";
import { ColorWheel } from "./game/ColorWheel";
import { getMap } from "@/lib/maps";
import { joystickInput, MOBILE_PORTRAIT_QUERY, requestMobileLandscape } from "@/lib/mobile";
import { GameInputState } from "@/lib/input";
import {
  activeClue,
  isSearchRace,
  withImprints,
  beginRound,
  canStartRound,
  claimHost,
  hiderAlive,
  canToggleDoor,
  isGhost,
  isHunter,
  isParticipant,
  isStunned,
  remaining,
  reconcileRoomPlayers,
  roleOf,
  roleSpawn,
  tickRoom,
  processFire,
} from "@/lib/round";
import { gatherPositions, publicRoom } from "@/lib/gather";
import { accrueMissed, isCloseTaunt, settleTaunts, stepNearMiss, type NearMissEntry } from "@/lib/missed";
import { hudSignature, snapsFrom, withLeaveGrace, type Session } from "@/lib/session";
import { debugBrains, resetSoloBots, tickSoloBots } from "@/lib/ai";
import type { PaintBlob, PlayerSnap, Pose, RoomState, RoundStats } from "@/lib/types";
import { CUBE_POSES, effectiveBodySize, isCubePose, poseForShape, POSES, type BodyShape } from "@/lib/types";
import { AccessibleModal } from "./AccessibleModal";
import { Lobby } from "./game/Lobby";
import { ResultPanel, RevealPanel } from "./game/ResultPanel";
import { RoulettePanel } from "./game/RoulettePanel";
import { RoomSocialPanel } from "./game/RoomSocialPanel";
import { ScoreTab } from "./game/ScoreTab";
import { useRoomDirectorySync } from "./game/useRoomDirectorySync";
import { playCue, type Cue } from "@/lib/sfx";

type Tool = "brush" | "dropper" | "fill" | "pattern";

const LOOK_SCALE_KEY = "camelon:lookScale";
const BOT_TICK_HZ = 15;
const MISSED_SIGHT_HZ = 10;
/** How long a participant may be missing from the host's list before counting as gone. */
const LEAVE_GRACE_MS = 10_000;

const KEY_BY_CODE: Record<string, string> = {
  KeyW: "w",
  KeyA: "a",
  KeyS: "s",
  KeyD: "d",
  ArrowUp: "arrowup",
  ArrowDown: "arrowdown",
  ArrowLeft: "arrowleft",
  ArrowRight: "arrowright",
  Space: " ",
  ShiftLeft: "shift",
  ShiftRight: "shift",
  ControlLeft: "control",
  ControlRight: "control",
  Tab: "tab",
  Escape: "escape",
  KeyF: "f",
  KeyH: "h",
  KeyR: "r",
  KeyC: "c",
  KeyT: "t",
  KeyE: "e",
  KeyQ: "q",
  KeyB: "b",
  KeyV: "v",
  Digit1: "1",
  Digit2: "2",
  Digit3: "3",
  Digit4: "4",
  Digit5: "5",
  Digit6: "6",
  Digit7: "7",
  Digit8: "8",
  Digit9: "9",
  Digit0: "0",
  Minus: "-",
};

/** Keyboard shortcut for each pose in POSES order (11 poses → 1‥9, 0, -). */
export const POSE_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-"] as const;

function normalizeKey(e: KeyboardEvent) {
  return KEY_BY_CODE[e.code] ?? e.key.toLowerCase();
}

function exitPointerLockSafely() {
  if (typeof document.exitPointerLock !== "function") return;
  try {
    document.exitPointerLock();
  } catch {
    // Pointer lock is unavailable or restricted on some iPhone Safari versions.
  }
}

export function GameView({
  session,
  serverName,
  roomLabel,
}: {
  session: Session;
  serverName: string;
  roomLabel: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const worldRef = useRef<GameWorld | null>(null);
  const publishPending = useRef<() => void>(() => {});
  const [hud, setHud] = useState(() => session.getRoom());
  const [people, setPeople] = useState<PlayerSnap[]>([]);
  const roomTitle = session.kind === "practice" ? `나 + AI ${hud.maxPlayers - 1}명` : roomLabel;
  const [reviewIndex, setReviewIndex] = useState<number | null>(null);
  const reviewStep = useRef<(step: number) => void>(() => {});
  const [paintOpen, setPaintOpen] = useState(false);
  const [locked, setLocked] = useState(false);
  const [color, setColor] = useState("#6b8f71");
  const [targetColor, setTargetColor] = useState("");
  /** Colours seen by the last pattern copy; null after a plain dropper sample. */
  const [targetSamples, setTargetSamples] = useState<string[] | null>(null);
  const [mirror, setMirror] = useState(false);
  const mirrorRef = useRef(mirror);
  useEffect(() => {
    mirrorRef.current = mirror;
  }, [mirror]);
  const [roughness, setRoughness] = useState(0.7);
  const [recentColors, setRecentColors] = useState<string[]>([]);
  const pickColor = useCallback((hex: string) => {
    setColor(hex);
    setRecentColors((cur) => pushRecentColor(cur, hex));
  }, []);
  const [targetRoughness, setTargetRoughness] = useState<number | null>(null);
  const [brush, setBrush] = useState(14);
  const [tool, setTool] = useState<Tool>("pattern");
  const [help, setHelp] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [poseRefusedAt, setPoseRefusedAt] = useState(0);
  const pickPose = useCallback(
    (pose: Pose) => {
      const w = worldRef.current;
      if (!w) {
        session.me().set("pose", pose, true);
        return;
      }
      if (!applyPosePick(session, w, pose)) setPoseRefusedAt(session.serverNow());
    },
    [session],
  );
  const [lookScale, setLookScale] = useState(() => {
    if (typeof window === "undefined") return 1;
    try {
      const saved = Number(window.localStorage.getItem(LOOK_SCALE_KEY));
      return Number.isFinite(saved) && saved >= 0.4 && saved <= 2 ? saved : 1;
    } catch {
      return 1;
    }
  });
  useEffect(() => {
    lookScaleRef.current = lookScale;
    if (worldRef.current) worldRef.current.lookScale = lookScale;
    try {
      window.localStorage.setItem(LOOK_SCALE_KEY, String(lookScale));
    } catch {
      /* storage may be unavailable */
    }
  }, [lookScale]);
  const [watching, setWatching] = useState(false);
  const [nowTick, setNowTick] = useState(0);
  const [atDoor, setAtDoor] = useState(false);
  const [clinging, setClinging] = useState(false);
  /** Match the body's finish to the wall on clinging (paint panel option, on by default). */
  const [autoFinish, setAutoFinish] = useState(true);
  /** Colours of the surfaces around the player, nearest first: one tap paints the whole body. */
  const [swatches, setSwatches] = useState<{ color: string; roughness: number }[]>([]);
  const [tabOpen, setTabOpen] = useState(false);
  const [socialOpen, setSocialOpen] = useState(false);
  const [graphicsError, setGraphicsError] = useState("");
  // `?stats` shows renderer numbers so a laggy machine can be diagnosed without dev tools.
  const [perf, setPerf] = useState<ReturnType<GameWorld["perfSnapshot"]> | null>(null);
  const showStats = typeof window !== "undefined" && /[?&]stats/.test(window.location.search);
  const isTouch = typeof window !== "undefined" && window.matchMedia("(pointer: coarse) and (hover: none)").matches;
  const socialVisible = socialOpen;
  const paintOpenRef = useRef(false);
  const lookScaleRef = useRef(1);
  const twinRef = useRef<() => void>(() => {});
  const tauntRef = useRef<() => void>(() => {});
  const viewActiveRef = useRef(false);
  const watchingRef = useRef(false);
  const mobilePortraitRef = useRef(false);
  const inputRef = useRef(new GameInputState());
  const touchFireRef = useRef(0);
  const helpRef = useRef(false);
  const colorRef = useRef(color);
  const brushRef = useRef(brush);
  const toolRef = useRef(tool);

  const toggleNearbyDoor = useCallback(() => {
    const world = worldRef.current;
    if (!world || paintOpenRef.current || helpRef.current || watchingRef.current) return;
    const id = world.nearDoor();
    if (id) session.callDoor(id);
  }, [session]);

  const retryGraphics = useCallback(() => {
    try {
      window.sessionStorage.setItem("camelon-low-spec", "1");
    } catch {
      // Private browsing can deny sessionStorage; a reload is still useful for context loss.
    }
    window.location.reload();
  }, []);

  useEffect(() => {
    paintOpenRef.current = paintOpen;
    if (paintOpen) exitPointerLockSafely();
  }, [paintOpen]);
  // Re-read the surroundings whenever the palette opens or the player grabs/leaves a wall.
  useEffect(() => {
    if (paintOpen && worldRef.current) setSwatches(worldRef.current.nearbySwatches());
  }, [paintOpen, clinging]);
  // Pin the document while playing (see body.game-active in globals.css).
  useEffect(() => {
    document.body.classList.add("game-active");
    return () => document.body.classList.remove("game-active");
  }, []);
  useEffect(() => {
    colorRef.current = color;
  }, [color]);
  useEffect(() => {
    brushRef.current = brush;
  }, [brush]);
  useEffect(() => {
    toolRef.current = tool;
  }, [tool]);
  useEffect(() => {
    helpRef.current = help;
  }, [help]);
  useEffect(() => {
    watchingRef.current = watching;
  }, [watching]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let world: GameWorld;
    try {
      world = new GameWorld(canvas);
    } catch (error) {
      console.error("[camelon] WebGL init failed", error);
      queueMicrotask(() => setGraphicsError("3D 그래픽을 시작하지 못했습니다. WebGL이 꺼져 있거나 그래픽 메모리가 부족할 수 있습니다."));
      return;
    }
    worldRef.current = world;
    world.lookScale = lookScaleRef.current;
    if (process.env.NODE_ENV !== "production") {
      // Dev-only handle for the perf audit script (draw calls per map).
      (window as unknown as { __camelonWorld?: GameWorld; __camelonSession?: Session }).__camelonWorld = world;
      (window as unknown as { __camelonSession?: Session }).__camelonSession = session;
      (window as unknown as { __camelonBrains?: typeof debugBrains }).__camelonBrains = debugBrains;
    }
    const input = inputRef.current;
    const startMap = getMap(session.getRoom().mapId);
    try {
      world.loadMap(startMap.id);
    } catch (error) {
      console.error("[camelon] map graphics load failed", error);
      world.dispose();
      worldRef.current = null;
      queueMicrotask(() => setGraphicsError("맵 리소스를 그래픽 메모리에 올리지 못했습니다. 저사양 모드로 다시 시도해 주세요."));
      return;
    }
    const onContextLost = (event: Event) => {
      event.preventDefault();
      setGraphicsError("3D 그래픽 연결이 끊겼습니다. 저사양 모드로 다시 시작해 주세요.");
    };
    const onContextRestored = () => setGraphicsError("");
    canvas.addEventListener("webglcontextlost", onContextLost, { passive: false });
    canvas.addEventListener("webglcontextrestored", onContextRestored);
    const initialRoom = session.getRoom();
    const returning = initialRoom.phase !== "lobby" && isParticipant(initialRoom, session.myId())
      ? snapsFrom(session).find((player) => player.id === session.myId()) : undefined;
    if (returning && [returning.x, returning.y, returning.z, returning.yaw].every(Number.isFinite)) {
      world.setLocal(returning.x, returning.z, returning.yaw);
      world.localY = returning.y;
    } else {
      const spawn = startMap.spawns[0];
      world.setLocal(spawn.x, spawn.z, 0);
      session.me().set("x", spawn.x, true);
      session.me().set("z", spawn.z, true);
    }

    let audio: AudioContext | undefined;
    const enableSound = () => {
      if (!window.AudioContext) return;
      audio ??= new AudioContext();
      if (audio.state === "suspended") void audio.resume().catch(() => {});
    };
    window.addEventListener("pointerdown", enableSound);
    window.addEventListener("keydown", enableSound);
    /** A cue panned and attenuated from (x, z); without a position it plays centred at full volume. */
    const cueAt = (cue: Cue, x?: number, z?: number) => {
      if (x === undefined || z === undefined) return playCue(audio, cue);
      const dx = x - world.localX, dz = z - world.localZ;
      const distance = Math.hypot(dx, dz);
      const pan = (Math.cos(world.yaw) * dx - Math.sin(world.yaw) * dz) / Math.max(1, distance);
      playCue(audio, cue, { pan, distance });
    };
    world.onShot = (x, z, local) => (local ? cueAt("shot") : cueAt("shot", x, z));
    let seenTagAt = session.getRoom().lastTag?.at ?? 0;
    let seenStun = 0;
    /** Host only: when each participant first went missing from this client's player list. */
    const absentSince = new Map<string, number>();
    /** When this client saw the hunt start, and with how many hunters (for the round log). */
    let huntStart = { at: 0, hunters: 0 };
    let lastTick = 0;
    const heard = new Map<string, number>();
    const lastWhistle = new Map<string, number>();
    const keys = input.keyboardKeys;
    const mobilePortrait = window.matchMedia(MOBILE_PORTRAIT_QUERY);
    let last = performance.now();
    let lastSync = 0;
    let lastPresence = 0;
    let lastShot = 0;
    let lastTaunt = 0;
    let lastForced = session.serverNow();
    let seenTouchFire = touchFireRef.current;
    let seenRound = session.getRoom().round;
    let seenPhase = session.getRoom().phase;
    let bakedId = startMap.id;
    const hostTauntSeq = new Map<string, number>();
    const missedAcc = new Map<string, number>();
    // Host-only round trackers: near misses, closest still distance, close taunts awaiting payout.
    const nearMiss = new Map<string, NearMissEntry>();
    const closestAcc = new Map<string, number>();
    const pendingTaunts = new Map<string, number>();
    let botSimDt = 1 / BOT_TICK_HZ;
    let missedSightDt = 0;
    let lastMissedFlush = 0;
    let lastMissedShown = 0;
    let wasHost = false;
    let wasHunterRole = false;
    let wasClinging = false;

    let sampleOrigin: { x: number; z: number } | undefined;
    const typing = (e: Event) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      return tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || !!el?.isContentEditable;
    };

    const syncMobileOrientation = () => {
      mobilePortraitRef.current = mobilePortrait.matches;
      if (!mobilePortrait.matches) return;
      exitPointerLockSafely();
      viewActiveRef.current = false;
      input.clearAll();
      world.exitWatch();
      watchingRef.current = false;
      setWatching(false);
    };
    syncMobileOrientation();
    if (typeof mobilePortrait.addEventListener === "function") {
      mobilePortrait.addEventListener("change", syncMobileOrientation);
    } else {
      mobilePortrait.addListener(syncMobileOrientation);
    }
    window.addEventListener("orientationchange", syncMobileOrientation);

    const tryLock = () => {
      if (paintOpenRef.current || helpRef.current) return;
      if (document.pointerLockElement === canvas) return;
      try {
        const lockRequest = canvas.requestPointerLock();
        void Promise.resolve(lockRequest).catch(() => {
          // Some browsers reject pointer lock; the click-activated fallback remains available.
        });
      } catch {
        /* ignore */
      }
    };

    const onKey = (e: KeyboardEvent, down: boolean) => {
      if (typing(e)) return;
      if (mobilePortraitRef.current) return;
      const k = normalizeKey(e);
      // In the lobby, and inside its side panels, Tab moves keyboard focus between controls.
      if (k === "tab" && (session.getRoom().phase === "lobby" || (e.target as HTMLElement | null)?.closest?.(".lobby-panel, .room-social-shell"))) return;
      if (down) {
        if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", " ", "tab"].includes(k)) {
          e.preventDefault();
        }
        if (k === "tab") {
          e.preventDefault();
          setTabOpen(true);
        }
        const phase = session.getRoom().phase;
        if (phase === "reveal" || phase === "result") {
          if (phase === "reveal" && (k === "arrowleft" || k === "arrowright")) reviewStep.current(k === "arrowleft" ? -1 : 1);
          return;
        }
        if (k === "f" && (phase === "lobby" || ((phase === "hunt" || phase === "hide") && hiderAlive(session.getRoom(), session.myId())))) setPaintOpen((v) => !v);
        if (k === "escape") {
          e.preventDefault();
          exitPointerLockSafely();
          setPaintOpen(false);
          setHelp(false);
          viewActiveRef.current = false;
          input.clearAll();
          return;
        }
        if (k === "h" || k === "?") setHelp((v) => !v);
        const posing = phase === "lobby" || ((phase === "hunt" || phase === "hide") && hiderAlive(session.getRoom(), session.myId()));
        if (k === "r" && posing) cyclePose(session, world, 1);
        if (k === "5" && watchingRef.current && session.getRoom().phase === "hunt") {
          e.preventDefault();
          world.cycleFollow(session.getRoom().hunterIds);
          return;
        }
        const poseIndex = (POSE_KEYS as readonly string[]).indexOf(k);
        if (posing && poseIndex >= 0) {
          const pose = posesFor(myShape(session, session.getRoom()))[poseIndex]?.id;
          if (pose) pickPose(pose);
        }
        if (k === "c" && !watchingRef.current) {
          const room = session.getRoom();
          const snap = snapsFrom(session).find((p) => p.id === session.myId());
          const canStick =
            !!snap &&
            !isHunter(room, snap.id) &&
            (room.phase === "lobby" ||
              ((room.phase === "hide" || room.phase === "hunt") && hiderAlive(room, snap.id)));
          if (canStick) applyPosePick(session, world, "stick");
        }
        if (k === "t") tryTaunt();
        if (k === "q" && !e.repeat && !world.clinging() && !watchingRef.current) twinRef.current();
        if (k === "e") {
          if (paintOpenRef.current) setTool("dropper");
          else if (!world.clinging()) toggleNearbyDoor();
        }
        if (paintOpenRef.current) {
          if (k === "b") setTool("brush");
          if (k === "g") setTool("fill");
          if (k === "x") setTool("pattern");
          if (k === "m") setMirror((v) => !v);
        }
        if (paintOpenRef.current && (k === " " || k === "space")) {
          e.preventDefault();
          const surface = world.sampleSurface(lastMx, lastMy);
          if (surface) {
            pickColor(surface.color);
            colorRef.current = surface.color;
            sampleOrigin = { x: world.localX, z: world.localZ };
            setTargetColor(surface.color);
            setTargetSamples(null);
            setTargetRoughness(surface.roughness);
            setTool("brush");
            toolRef.current = "brush";
          }
        }
        if (k === "v" && !(isSearchRace(session.getRoom()) && phase === "hide")) {
          const room = session.getRoom();
          const snap = snapsFrom(session).find((p) => p.id === session.myId());
          // Turning watch off is always allowed; turning it on needs a non-hunter in a watchable phase.
          const canWatch =
            watchingRef.current ||
            (!!snap &&
              (room.phase === "lobby" ||
                ((room.phase === "hide" || room.phase === "hunt") &&
                  (hiderAlive(room, snap.id) || roleOf(room, snap.id) === "spectator"))));
          if (canWatch) {
            const on = world.toggleWatch();
            watchingRef.current = on;
            setWatching(on);
            if (on) {
              setPaintOpen(false);
              input.touchKeys.delete(" ");
              input.touchKeys.delete("space");
              input.touchKeys.delete("shift");
              input.touchKeys.delete("control");
            }
          }
        }
      }
      if (!down && k === "tab") setTabOpen(false);
      if (down) keys.add(k);
      else keys.delete(k);
    };
    const kd = (e: KeyboardEvent) => onKey(e, true);
    const ku = (e: KeyboardEvent) => onKey(e, false);
    window.addEventListener("keydown", kd);
    window.addEventListener("keyup", ku);
    const onBlur = () => {
      setTabOpen(false);
      viewActiveRef.current = false;
      input.clearAll();
    };
    window.addEventListener("blur", onBlur);
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        onBlur();
        publishPending.current();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    const onMouseMove = (e: MouseEvent) => {
      if (mobilePortraitRef.current || paintOpenRef.current || helpRef.current) return;
      if (!viewActiveRef.current) return;
      const lockedNow = document.pointerLockElement === canvas;
      if (!lockedNow && e.target !== canvas) return;
      world.lookDelta(e.movementX, e.movementY);
    };
    document.addEventListener("mousemove", onMouseMove);

    const onTouchLookMove = (e: PointerEvent) => {
      if (input.touchLook.pointerId !== e.pointerId) return;
      if (mobilePortraitRef.current || paintOpenRef.current || helpRef.current || watchingRef.current) {
        input.touchLook.pointerId = -1;
        input.touchLook.dx = 0;
        input.touchLook.dy = 0;
        return;
      }
      e.preventDefault();
      input.touchLook.dx += e.clientX - input.touchLook.x;
      input.touchLook.dy += e.clientY - input.touchLook.y;
      input.touchLook.x = e.clientX;
      input.touchLook.y = e.clientY;
    };
    const onTouchLookEnd = (e: PointerEvent) => {
      if (input.touchLook.pointerId !== e.pointerId) return;
      e.preventDefault();
      input.touchLook.pointerId = -1;
      input.touchLook.dx = 0;
      input.touchLook.dy = 0;
    };
    window.addEventListener("pointermove", onTouchLookMove, { passive: false });
    window.addEventListener("pointerup", onTouchLookEnd, { passive: false });
    window.addEventListener("pointercancel", onTouchLookEnd, { passive: false });

    let hadPointerLock = document.pointerLockElement === canvas;
    const onLock = () => {
      const isLocked = document.pointerLockElement === canvas;
      setLocked(isLocked);
      if (isLocked) {
        hadPointerLock = true;
        viewActiveRef.current = true;
      } else if (hadPointerLock) {
        hadPointerLock = false;
        viewActiveRef.current = false;
        input.clearKeyboard();
      }
    };
    document.addEventListener("pointerlockchange", onLock);

    const stage = canvas.parentElement;
    let paintHeld = false;
    let lastPaintSync = 0;

    function strokePaint(clientX: number, clientY: number, dragging: boolean) {
      const prev = ((session.me().get("blobs") as PaintBlob[]) || []) as PaintBlob[];
      const next = world.paintDrag(
        clientX,
        clientY,
        colorRef.current,
        brushRef.current,
        session.myId(),
        prev,
        dragging,
        mirrorRef.current,
      );
      if (!next) return;
      const clipped = compactPaint(next);
      const now = Date.now();
      session.me().set("blobs", clipped, !dragging || now - lastPaintSync > 90);
      if (now - lastPaintSync > 90) lastPaintSync = now;
    }

    function tryTaunt() {
      const room = session.getRoom();
      const me = snapsFrom(session).find((p) => p.id === session.myId());
      if (!me || room.phase !== "hunt") return;
      // Original rule: eliminated hiders may still whistle to mislead the hunters.
      if (isHunter(room, me.id) || !isParticipant(room, me.id)) return;
      const t = Date.now();
      if (t - lastTaunt < TAUNT_COOLDOWN) return;
      lastTaunt = t;
      const seq = Number(session.me().get("tauntSeq") ?? 0) + 1;
      session.me().set("tauntSeq", seq, true);
    }

    tauntRef.current = tryTaunt;
    twinRef.current = () => {
      const room = session.getRoom();
      const me = session.me();
      if (room.mode !== "twin" || room.phase !== "hide" || !hiderAlive(room, me.id)) return;
      me.set("twin", me.get("twin") ? null : {
        x: world.localX, y: world.localY, z: world.localZ, yaw: world.yaw,
        round: room.round, pose: me.get("pose"), fill: me.get("fill"),
      }, true);
    };

    let lastMx = window.innerWidth / 2;
    let lastMy = window.innerHeight / 2;
    const trackMouse = (e: PointerEvent | MouseEvent) => {
      lastMx = e.clientX;
      lastMy = e.clientY;
    };
    window.addEventListener("pointermove", trackMouse);

    const onContext = (e: Event) => e.preventDefault();
    stage?.addEventListener("contextmenu", onContext);

    function fire(room: RoomState, id: string, x?: number, y?: number) {
      const now = Date.now();
      if (now - lastShot < SHOT_COOLDOWN || (!isSearchRace(room) && room.ammoEnabled && !(room.ammo[id] > 0))) return;
      if (isStunned(room, id, session.serverNow())) return;
      lastShot = now;
      world.playShot(id, true);
      const seq = Number(session.me().get("shootSeq") ?? 0) + 1;
      session.me().set("shootSeq", seq, true);
      session.callShot(world.aimPlayer(room, id, x, y), undefined, seq);
    }

    const onPointerDown = (e: PointerEvent) => {
      if (mobilePortraitRef.current) {
        e.preventDefault();
        return;
      }
      if (e.button === 2) {
        const room = session.getRoom();
        const me = snapsFrom(session).find((p) => p.id === session.myId());
        if (me && room.phase === "hunt" && isHunter(room, me.id) && room.hunterTps) world.toggleHunterView();
        e.preventDefault();
        return;
      }
      if (e.button !== 0) return;
      // Touch drives movement/look through the on-screen pads, so stage taps are ignored —
      // except while painting, where the finger is the dropper/brush.
      if (e.pointerType && e.pointerType !== "mouse" && !paintOpenRef.current) return;
      const el = e.target as HTMLElement;
      if (el.closest('[data-touch-control="true"]')) {
        viewActiveRef.current = false;
        return;
      }
      if (el.closest("button, input, select, textarea, aside, label")) {
        viewActiveRef.current = false;
        return;
      }
      const room = session.getRoom();
      const me = snapsFrom(session).find((p) => p.id === session.myId());
      if (!me || room.phase === "reveal" || room.phase === "result") return;

      if (paintOpenRef.current) {
        if (toolRef.current === "dropper") {
          const surface = world.sampleSurface(e.clientX, e.clientY);
          if (surface) {
            pickColor(surface.color);
            colorRef.current = surface.color;
            sampleOrigin = { x: world.localX, z: world.localZ };
            setTargetColor(surface.color);
            setTargetSamples(null);
            setTargetRoughness(surface.roughness);
            setTool("brush");
            toolRef.current = "brush";
          }
          return;
        }
        if (toolRef.current === "fill") {
          // Shift+click floods the whole body; a plain click floods the part under the pointer.
          const part = e.shiftKey ? null : world.partAt(e.clientX, e.clientY, me.id);
          if (e.shiftKey) {
            session.me().set("fill", colorRef.current, true);
            session.me().set("blobs", [], true);
          } else if (part) {
            const blobs = (session.me().get("blobs") as PaintBlob[]) || [];
            const fill = String(session.me().get("fill") ?? WHITE);
            session.me().set("blobs", bakePaint(blobs, fill, { [part]: Array<string>(PAINT_GRID ** 2).fill(colorRef.current) }), true);
          }
          return;
        }
        if (toolRef.current === "pattern") {
          const copy = world.capturePattern(me.id);
          if (!copy) return;
          const blobs = (session.me().get("blobs") as PaintBlob[]) || [];
          const fill = String(session.me().get("fill") ?? WHITE);
          session.me().set("blobs", bakePaint(blobs, fill, copy.cells), true);
          const counts = new Map<string, number>();
          for (const c of copy.samples) counts.set(c, (counts.get(c) ?? 0) + 1);
          const main = [...counts].sort((a, b) => b[1] - a[1])[0][0];
          const surface = world.sampleSurface(e.clientX, e.clientY);
          sampleOrigin = { x: world.localX, z: world.localZ };
          setTargetColor(main);
          setTargetSamples(copy.samples);
          if (surface) setTargetRoughness(surface.roughness);
          return;
        }
        paintHeld = true;
        // Keep the browser from turning a brush drag into a scroll/zoom gesture.
        if (e.pointerType !== "mouse") e.preventDefault();
        try {
          stage?.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        strokePaint(e.clientX, e.clientY, false);
        return;
      }

      viewActiveRef.current = true;
      canvas.focus({ preventScroll: true });
      tryLock();

      if (room.phase === "hunt" && isHunter(room, me.id)) {
        if (document.pointerLockElement === canvas) fire(room, me.id);
        else fire(room, me.id, e.clientX, e.clientY);
      }
    };
    const onPointerMovePaint = (e: PointerEvent) => {
      if (!paintHeld || !paintOpenRef.current) return;
      if (toolRef.current !== "brush") return;
      e.preventDefault();
      strokePaint(e.clientX, e.clientY, true);
    };
    const onPointerUpPaint = () => {
      if (!paintHeld) return;
      paintHeld = false;
      const blobs = ((session.me().get("blobs") as PaintBlob[]) || []) as PaintBlob[];
      session.me().set("blobs", blobs, true);
    };

    stage?.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMovePaint);
    window.addEventListener("pointerup", onPointerUpPaint);
    window.addEventListener("pointercancel", onPointerUpPaint);

    /** Bonus points join the Missed Spot pool (paid at round end, scaled by body size) and the round stats. */
    function awardBonus(room: RoomState, ids: string[], points: number, key: "nearMiss" | "tauntBonus") {
      if (!ids.length) return room;
      const stats = { ...room.stats };
      for (const id of ids) {
        missedAcc.set(id, (missedAcc.get(id) ?? 0) + points);
        stats[id] = { ...stats[id], [key]: (stats[id]?.[key] ?? 0) + (key === "nearMiss" ? 1 : points) };
      }
      return { ...room, stats };
    }

    function flushMissed(room: RoomState) {
      if (room.phase !== "hunt") return room;
      if (closestAcc.size) {
        const stats = { ...room.stats };
        for (const [id, d] of closestAcc) {
          const prev = stats[id]?.closest;
          if (prev === undefined || d < prev) stats[id] = { ...stats[id], closest: Math.round(d * 10) / 10 };
        }
        closestAcc.clear();
        room = { ...room, stats };
      }
      if (!missedAcc.size) return room;
      const missed = { ...room.missed };
      for (const [id, pts] of missedAcc) missed[id] = Math.round(((missed[id] ?? 0) + pts) * 100) / 100;
      missedAcc.clear();
      lastMissedFlush = session.serverNow();
      return { ...room, missed };
    }

    publishPending.current = () => {
      if (session.kind !== "online") return;
      const room = session.getRoom();
      if (session.isHost() && room.phase === "hunt" && missedAcc.size) session.setRoom(flushMissed(room));
    };

    const unshot = session.onShot((hunterId, targetId) => {
      if (!session.isHost()) return;
      const result = processFire(
        flushMissed(session.getRoom()),
        snapsFrom(session),
        hunterId,
        targetId,
        session.serverNow(),
        !targetId || world.hasLineOfSight(hunterId, targetId, true),
      );
      session.setRoom(result.room);
    });
    const undoor = session.onDoor((id, actorId) => {
      if (!session.isHost()) return;
      const room = session.getRoom();
      const door = getMap(room.mapId).doors.find((candidate) => candidate.id === id);
      const actor = actorId ? snapsFrom(session).find((player) => player.id === actorId) : undefined;
      if (!canToggleDoor(room, actor, door)) return;
      const doors = { ...(room.doors ?? {}) };
      doors[id] = !doors[id];
      session.setRoom({ ...room, doors });
    });

    const resize = () => {
      syncMobileOrientation();
      world.resize();
    };
    window.addEventListener("resize", resize);
    const ro = new ResizeObserver(resize);
    ro.observe(canvas.parentElement ?? canvas);

    let raf = 0;
    let shownSpread = "";
    const loop = (t: number) => {
      const dt = Math.min(0.05, (t - last) / 1000);
      // Bots are a simulation, not player physics: on a slow frame they still cover real time
      // (capped so a backgrounded tab does not teleport them) instead of crawling at 30% speed.
      const botDt = Math.min(0.25, (t - last) / 1000);
      last = t;
      let room = session.getRoom();
      if (room.mapId !== bakedId) {
        world.loadMap(room.mapId);
        bakedId = room.mapId;
        const s = getMap(room.mapId).spawns[0];
        world.setLocal(s.x, s.z);
      }
      const map = getMap(room.mapId);
      let players = snapsFrom(session);
      const me = players.find((p) => p.id === session.myId());

      if (touchFireRef.current !== seenTouchFire) {
        seenTouchFire = touchFireRef.current;
        if (!mobilePortraitRef.current && !paintOpenRef.current && !helpRef.current && !watchingRef.current && me && room.phase === "hunt" && isHunter(room, me.id)) {
          fire(room, me.id);
        }
      }

      if (room.round !== seenRound) {
        missedAcc.clear();
        hostTauntSeq.clear();
        seenRound = room.round;
        seenPhase = room.phase;
        if (me && room.round > 0) {
          const role = roleOf(room, me.id);
          // Everyone meets on the gather ring for the roulette; role spawns come with the hide phase.
          const spot = gatherPositions(map, room.participantIds).get(me.id);
          const idx = Math.max(0, players.findIndex((p) => p.id === me.id));
          const spawn = spot ?? map.spawns[idx % map.spawns.length];
          world.setLocal(spawn.x, spawn.z, spot?.yaw);
          session.me().set("x", spawn.x, true);
          session.me().set("y", 0, true);
          session.me().set("z", spawn.z, true);
          session.me().set("fill", WHITE, true);
          session.me().set("blobs", [], true);
          session.me().set("twin", null, true);
          session.me().set("tauntSeq", 0, true);
          session.me().set("camoScore", 0, true);
          session.me().set("pose", "stand", true);
          session.me().set("role", role, true);
          session.me().set("alive", role !== "spectator", true);
          session.me().set("ready", session.kind === "practice", true);
          setTargetColor("");
        setTargetSamples(null);
          setTargetRoughness(null);
          setPaintOpen(false);
          world.exitWatch();
          watchingRef.current = false;
          setWatching(false);
          if (session.kind === "practice") resetSoloBots(session, map, room);
        }
      }
      if (room.phase !== seenPhase) {
        const from = seenPhase;
        seenPhase = room.phase;
        if (room.phase === "hunt") {
          playCue(audio, "huntStart");
          huntStart = { at: session.serverNow(), hunters: room.hunterIds.length };
        }
        // Balance log: the online host reports each finished round once (no player names or ids).
        // Production builds only: local QA runs share the production Redis and would skew the numbers.
        if (process.env.NODE_ENV === "production" && from === "hunt" && session.kind === "online" && session.isHost() && session.roomCode && huntStart.at) {
          const record = {
            id: `${session.roomCode}:${room.round}`,
            mode: room.mode,
            mapId: room.mapId,
            winner: isSearchRace(room) ? "none" : room.winner ?? "none",
            players: room.participantIds.length,
            hunters: Math.min(huntStart.hunters, room.participantIds.length),
            caught: Math.min(room.caughtIds.length, room.participantIds.length),
            huntSec: Math.max(0, Math.round((session.serverNow() - huntStart.at) / 1000)),
            huntTime: room.huntTime,
          };
          huntStart = { at: 0, hunters: 0 };
          void fetch("/api/rounds", { method: "POST", body: JSON.stringify(record), keepalive: true }).catch(() => {});
        }
        if (from === "hunt" && room.winner && me && isParticipant(room, me.id)) {
          playCue(audio, room.winner === (isHunter(room, me.id) ? "hunters" : "hiders") ? "win" : "lose");
        }
        if (room.phase === "hunt") {
          lastWhistle.clear();
          nearMiss.clear();
          closestAcc.clear();
          pendingTaunts.clear();
          lastForced = lastMissedShown = lastMissedFlush = session.serverNow();
          if (isSearchRace(room) && me && isParticipant(room, me.id)) {
            const idx = room.participantIds.indexOf(me.id);
            const start = map.spawns[(idx + 1) % room.participantIds.length];
            world.setLocal(start.x, start.z, 0);
            session.me().set("pose", "stand", true);
            session.me().set("x", start.x, true);
            session.me().set("y", 0, true);
            session.me().set("z", start.z, true);
          }
        }
        if (room.phase === "reveal" || room.phase === "result") {
          exitPointerLockSafely();
          world.exitWatch();
          watchingRef.current = paintOpenRef.current = paintHeld = false;
          setWatching(false);
          setPaintOpen(false);
          setReviewIndex(null);
          input.clearAll();
        }
        if (from === "prepare" && room.phase === "hide" && me && isParticipant(room, me.id)) {
          // Roulette is over: hiders scatter to their spawns, hunters wait at theirs.
          const spawn = roleSpawn(map, room, me.id);
          world.setLocal(spawn.x, spawn.z, 0);
          session.me().set("x", spawn.x, true);
          session.me().set("y", 0, true);
          session.me().set("z", spawn.z, true);
        }
      }

      if (session.kind === "practice") {
        botSimDt += botDt;
        if (botSimDt >= 1 / BOT_TICK_HZ) {
          const simDt = Math.min(0.25, botSimDt);
          botSimDt = 0;
          tickSoloBots(session, map, room, simDt, session.serverNow(), (id, blobs, fill) => {
            const cells = world.captureBotPattern(id);
            return cells && bakePaint(blobs, fill, cells);
          });
          players = snapsFrom(session);
        }
      }
      const frameKeys = mobilePortraitRef.current ? new Set<string>() : new Set(keys);
      if (!mobilePortraitRef.current) {
        for (const key of input.touchKeys) frameKeys.add(key);
      }
      const look = input.touchLook;
      if (!mobilePortraitRef.current && !paintOpenRef.current && !helpRef.current && (look.dx !== 0 || look.dy !== 0)) {
        world.lookDelta(look.dx, look.dy);
        look.dx = 0;
        look.dy = 0;
      }
      world.syncDoors(room.doors ?? {});
      // A miss on a still target freezes the hunter for a moment (room option).
      const hunterWait = !!(me && isHunter(room, me.id) && (room.phase === "hide" || isStunned(room, me.id, session.serverNow())));
      world.moveCap = me && room.phase === "hunt" && !isSearchRace(room) && hiderAlive(room, me.id) ? HIDER_HUNT_SPEED : Infinity;
      // The body type picked in the lobby holds across rounds: keep the pose on that body.
      if (me) {
        const want = poseForShape(myShape(session, room), me.pose);
        if (want !== me.pose) {
          world.exitCling();
          session.me().set("pose", want, true);
        }
      }
      const pose = ((session.me().get("pose") as Pose) || "stand") as Pose;
      const ghost = !!me && isGhost(room, me.id);
      // Infection: a caught hider becomes a hunter mid-hunt. Drop every hider-only
      // mode (watch camera, paint panel, wall cling) so aiming and shooting work.
      const hunterNow = !!me && room.phase === "hunt" && isHunter(room, me.id);
      if (hunterNow && !wasHunterRole) {
        if (pose !== "stand") session.me().set("pose", "stand", true);
        if (watchingRef.current) {
          world.exitWatch();
          watchingRef.current = false;
          setWatching(false);
        }
        if (paintOpenRef.current) {
          paintOpenRef.current = false;
          setPaintOpen(false);
        }
        if (world.clinging() || pose === "stick") {
          world.exitCling();
          session.me().set("pose", "stand", true);
        }
        input.clearAll();
      }
      wasHunterRole = hunterNow;
      if (watchingRef.current && !mobilePortraitRef.current) world.stepSpectate(dt, frameKeys);
      const localMoving =
        room.phase !== "reveal" && room.phase !== "result" && !hunterWait && !mobilePortraitRef.current &&
        !watchingRef.current &&
        (frameKeys.has("w") ||
          frameKeys.has("a") ||
          frameKeys.has("s") ||
          frameKeys.has("d") ||
          frameKeys.has("arrowup") ||
          frameKeys.has("arrowdown") ||
          frameKeys.has("arrowleft") ||
          frameKeys.has("arrowright"));
      world.bodySize = effectiveBodySize(room, me?.bodySize);
      const moved = world.stepLocal(
        dt,
        { keys: frameKeys, paintOpen: paintOpenRef.current, tool: toolRef.current, color: colorRef.current, brush: brushRef.current },
        !mobilePortraitRef.current && !hunterWait && room.phase !== "reveal" && room.phase !== "result" && room.phase !== "prepare" && !watchingRef.current,
        pose,
        ghost,
      );
      if (sampleOrigin && Math.hypot(moved.x - sampleOrigin.x, moved.z - sampleOrigin.z) > 2) {
        sampleOrigin = undefined;
        setTargetColor("");
        setTargetSamples(null);
        setTargetRoughness(null);
      }
      // A caught player bursts off the wall: drop the cling so the ghost can roam.
      if (ghost && world.clinging()) world.exitCling();
      // Clinging always shows the stick pose; letting go of the wall (Space/E over the top)
      // stands the body back up. A stick pose picked away from any wall is left alone.
      const clingingNow = world.clinging();
      if (clingingNow) {
        if (pose !== "stick") session.me().set("pose", "stick", true);
      } else if (wasClinging && pose === "stick") {
        session.me().set("pose", "stand", true);
      }
      if (hunterNow && !clingingNow && (pose === "stand" || pose === "crouch")) {
        const stance = world.crouching ? "crouch" : "stand";
        if (pose !== stance) session.me().set("pose", stance, true);
      }
      wasClinging = clingingNow;

      if (paintOpenRef.current && room.phase !== "lobby" && !hiderAlive(room, session.myId())) {
        paintHeld = paintOpenRef.current = false;
        setPaintOpen(false);
      }
      if (me && room.phase === "hunt" && hiderAlive(room, me.id)) {
        if (session.serverNow() - lastForced > (room.forcedTauntSec || 45) * 1000) {
          lastForced = session.serverNow();
          tryTaunt();
        }
      }

      if (t - lastSync > 1000 / SYNC_HZ) {
        lastSync = t;
        // Unreliable updates may never reach a reconnecting client. Keep the last resting position.
        const reliable = session.kind === "online" && (!localMoving || t - lastPresence > 2000);
        session.me().set("x", moved.x, reliable);
        session.me().set("y", world.localY, reliable);
        session.me().set("z", moved.z, reliable);
        session.me().set("yaw", world.yaw, reliable);
        // Running targets are free to shoot at (original ammo rule); publish it with the position.
        if (Boolean(session.me().get("moving")) !== localMoving) session.me().set("moving", localMoving, false);
        if (session.kind === "online" && t - lastPresence > 2000) {
          lastPresence = t;
          session.me().set("presenceAt", session.serverNow(), false);
        }
      } else if (world.localY > 0.02) {
        session.me().set("y", world.localY, false);
      }

      // Touch shots and practice bots can synchronously change the room during this frame.
      room = session.getRoom();
      if (session.isHost()) {
        const livePlayers = session.kind === "online"
          ? withLeaveGrace(players, room.participantIds, absentSince, session.serverNow(), LEAVE_GRACE_MS)
          : players;
        if (!wasHost) {
          // Host acquisition (initial or migration): adopt every player's current
          // sequence so already-played taunts are not replayed by the new host.
          wasHost = true;
          for (const p of session.players()) hostTauntSeq.set(p.id, Number(p.get("tauntSeq") ?? 0));
        }
        const reconciled = reconcileRoomPlayers(room, livePlayers);
        const nowMs = session.serverNow();
        let next = tickRoom(reconciled, livePlayers, nowMs);
        if (reconciled.phase === "hunt" && next.phase === "reveal" && (missedAcc.size || closestAcc.size)) {
          next = tickRoom(flushMissed(reconciled), livePlayers, nowMs);
        }
        // Missed Spot: still hiders in a hunter's view earn points; flush to the room every few seconds.
        if (room.phase === "hunt" && next.phase === "hunt") {
          missedSightDt += dt;
          const hunters = livePlayers.filter((p) => isHunter(room, p.id));
          const hiders = livePlayers.filter((p) => hiderAlive(room, p.id));
          if (missedSightDt >= 1 / MISSED_SIGHT_HZ) {
            const sightDt = missedSightDt;
            missedSightDt = 0;
            for (const [id, pts] of accrueMissed(hunters, hiders, sightDt, (a, b) => world.hasLineOfSight(a.id, b.id))) {
              missedAcc.set(id, (missedAcc.get(id) ?? 0) + pts);
            }
            if (!isSearchRace(room)) {
              const { awarded, closest } = stepNearMiss(nearMiss, hunters, hiders, nowMs);
              for (const [id, d] of closest) closestAcc.set(id, Math.min(d, closestAcc.get(id) ?? Infinity));
              next = awardBonus(next, awarded, NEAR_MISS_POINTS, "nearMiss");
            }
          }
          next = awardBonus(next, settleTaunts(pendingTaunts, nowMs, (id) => hiderAlive(next, id)), TAUNT_BONUS_POINTS, "tauntBonus");
          if (nowMs - lastMissedFlush > MISSED_FLUSH_MS) next = flushMissed(next);
          if (nowMs - lastMissedShown > MISSED_SHOWN_MS) {
            lastMissedShown = nowMs;
            next = { ...next, missedShown: { ...next.missed } };
          }
        } else {
          missedSightDt = 0;
        }
        const myName = String(session.me().get("name") ?? "").trim().slice(0, 12);
        next = claimHost(next, session.myId(), myName, nowMs);
        for (const p of session.players()) {
          const seq = Number(p.get("tauntSeq") ?? 0);
          const prev = hostTauntSeq.get(p.id) ?? 0;
          if (seq > prev) {
            hostTauntSeq.set(p.id, seq);
            if (next.phase !== "hunt" || isHunter(next, p.id) || !isParticipant(next, p.id)) continue;
            if (nowMs - (lastWhistle.get(p.id) ?? 0) < TAUNT_COOLDOWN) continue;
            lastWhistle.set(p.id, nowMs);
            const at = { x: Number(p.get("x") ?? 0), z: Number(p.get("z") ?? 0) };
            if (!isSearchRace(next) && hiderAlive(next, p.id) && !pendingTaunts.has(p.id)
              && isCloseTaunt(at, livePlayers.filter((h) => isHunter(next, h.id)))) pendingTaunts.set(p.id, nowMs);
            next = {
              ...next,
              taunts: [
                ...next.taunts,
                {
                  id: p.id,
                  x: Number(p.get("x") ?? 0),
                  y: Number(p.get("z") ?? 0),
                  at: nowMs,
                },
              ].slice(-12),
            };
          }
        }
        const myId = session.myId();
        const bodies = players.map((p) =>
          p.id === myId ? { id: p.id, x: world.localX, z: world.localZ } : { id: p.id, x: p.x, z: p.z },
        );
        const closeIds = world.doorsToClose(next.doors ?? {}, bodies);
        if (closeIds.length) {
          const doors = { ...(next.doors ?? {}) };
          for (const id of closeIds) doors[id] = false;
          next = { ...next, doors };
        }
        if (
          next.phase !== room.phase ||
          next.clueEndsAt !== room.clueEndsAt ||
          next.passed !== room.passed ||
          next.imprints !== room.imprints ||
          next.phaseEndsAt !== room.phaseEndsAt ||
          next.caughtIds.length !== room.caughtIds.length ||
          JSON.stringify(next.hunterIds) !== JSON.stringify(room.hunterIds) ||
          JSON.stringify(next.caughtIds) !== JSON.stringify(room.caughtIds) ||
          next.taunts !== room.taunts ||
          next.winner !== room.winner ||
          next.round !== room.round ||
          next.hostId !== room.hostId ||
          next.hostName !== room.hostName ||
          next.missed !== room.missed ||
          next.missedShown !== room.missedShown ||
          next.stats !== room.stats ||
          next.stuns !== room.stuns ||
          next.lastTag?.at !== room.lastTag?.at ||
          (next.feed?.length ?? 0) !== (room.feed?.length ?? 0) ||
          JSON.stringify(next.ammo) !== JSON.stringify(room.ammo) ||
          closeIds.length
        ) {
          session.setRoom(next);
          if (closeIds.length) world.syncDoors(next.doors ?? {});
        }
      } else {
        wasHost = false;
        missedAcc.clear();
        absentSince.clear();
      }

      if (room.lastTag && room.lastTag.at !== seenTagAt) {
        seenTagAt = room.lastTag.at;
        const victim = room.lastTag.id === session.myId() ? undefined : players.find((p) => p.id === room.lastTag?.id);
        cueAt("caught", victim?.x, victim?.z);
      }
      const myStun = me ? room.stuns?.[me.id] ?? 0 : 0;
      if (myStun > seenStun && myStun > session.serverNow()) playCue(audio, "stun");
      seenStun = myStun;
      if (room.phase === "hide") {
        const left = Math.ceil((room.phaseEndsAt - session.serverNow()) / 1000);
        if (left >= 1 && left <= 3 && left !== lastTick) playCue(audio, "tick");
        lastTick = left;
      }
      if (room.phase === "hunt") {
        for (const t of room.taunts) {
          if ((heard.get(t.id) ?? 0) >= t.at) continue;
          heard.set(t.id, t.at);
          const dx = t.x - world.localX, dz = t.y - world.localZ;
          const distance = Math.hypot(dx, dz);
          if (!audio || audio.state !== "running" || !Number.isFinite(distance)) continue;
          const tone = audio.createOscillator();
          const pan = audio.createStereoPanner();
          const volume = audio.createGain();
          const start = audio.currentTime;
          pan.pan.value = (Math.cos(world.yaw) * dx - Math.sin(world.yaw) * dz) / Math.max(1, distance);
          tone.frequency.setValueAtTime(980, start);
          tone.frequency.linearRampToValueAtTime(1480, start + 0.13);
          tone.frequency.linearRampToValueAtTime(1120, start + 0.39);
          volume.gain.setValueAtTime(0, start);
          volume.gain.linearRampToValueAtTime(0.11 / (1 + distance / 8), start + 0.04);
          volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.46);
          tone.connect(volume).connect(pan).connect(audio.destination);
          tone.start(start);
          tone.stop(start + 0.47);
        }
      }
      const fpsHunt = !!(me && isHunter(room, me.id) && room.phase === "hunt");
      if (fpsHunt) {
        const spread = `${Math.round(world.spreadPx())}px`;
        if (spread !== shownSpread) document.documentElement.style.setProperty("--shot-spread", (shownSpread = spread));
      }
      world.syncPlayers(withImprints(room, players), session.myId(), room, { localMoving, dt, hideLocal: fpsHunt && !world.hunterTps, now: session.serverNow() });
      world.updateCamera({
        paintOpen: paintOpenRef.current,
        hunterHide: hunterWait,
        fps: fpsHunt,
        moving: localMoving,
      });
      try {
        world.render();
      } catch (error) {
        console.error("[camelon] render failed", error);
        setGraphicsError("그래픽 렌더링 중 오류가 발생했습니다. 저사양 모드로 다시 시작해 주세요.");
        return;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    // HUD refresh: only publish new React state when the UI-relevant part changed,
    // so memoized panels keep their props stable between frames (B8).
    let lastRoomSig = "";
    let lastPeopleSig = "";
    let lastTickBucket = 0;
    const hudIv = window.setInterval(() => {
      const room = session.getRoom();
      const roomSig = JSON.stringify(room);
      if (roomSig !== lastRoomSig) {
        lastRoomSig = roomSig;
        setHud({ ...room });
      }
      const snaps = snapsFrom(session);
      const peopleSig = hudSignature(snaps);
      if (peopleSig !== lastPeopleSig) {
        lastPeopleSig = peopleSig;
        setPeople(snaps);
      }
      const bucket = Math.floor(session.serverNow() / 500);
      if (bucket !== lastTickBucket) {
        lastTickBucket = bucket;
        setNowTick(bucket * 500);
      }
      setAtDoor(!!worldRef.current?.nearDoor());
      setClinging(!!worldRef.current?.clinging());
      if (showStats && worldRef.current) setPerf(worldRef.current.perfSnapshot());
    }, 120);

    return () => {
      cancelAnimationFrame(raf);
      clearInterval(hudIv);
      window.removeEventListener("keydown", kd);
      window.removeEventListener("keyup", ku);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      document.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("pointermove", onTouchLookMove);
      window.removeEventListener("pointerup", onTouchLookEnd);
      window.removeEventListener("pointercancel", onTouchLookEnd);
      window.removeEventListener("resize", resize);
      document.removeEventListener("pointerlockchange", onLock);
      canvas.parentElement?.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMovePaint);
      window.removeEventListener("pointerup", onPointerUpPaint);
      window.removeEventListener("pointercancel", onPointerUpPaint);
      window.removeEventListener("pointermove", trackMouse);
      canvas.parentElement?.removeEventListener("contextmenu", onContext);
      if (typeof mobilePortrait.removeEventListener === "function") {
        mobilePortrait.removeEventListener("change", syncMobileOrientation);
      } else {
        mobilePortrait.removeListener(syncMobileOrientation);
      }
      window.removeEventListener("orientationchange", syncMobileOrientation);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      ro.disconnect();
      input.clearAll();
      window.removeEventListener("pointerdown", enableSound);
      window.removeEventListener("keydown", enableSound);
      void audio?.close();
      publishPending.current = () => {};
      unshot();
      undoor();
      world.dispose();
      viewActiveRef.current = false;
      worldRef.current = null;
    };
  }, [session, toggleNearbyDoor, pickColor, showStats, pickPose]);

  useEffect(() => {
    const c = previewRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const me = people.find((p) => p.id === session.myId());
    drawBodyPreview(ctx, me?.fill ?? WHITE, me?.blobs ?? []);
  }, [people, session, paintOpen]);

  useRoomDirectorySync(session, hud, people.length);

  const me = people.find((p) => p.id === session.myId());
  // While the roulette spins nobody is the hunter yet, not even in my own HUD.
  const shownRoom = publicRoom(hud, nowTick);
  const drawing = shownRoom !== hud;
  const myRole = me ? roleOf(shownRoom, me.id) : "spectator";
  const canTaunt = hud.phase === "hunt" && myRole !== "hunter" && isParticipant(hud, me?.id ?? "");
  const canWatch =
    !!me && !(isSearchRace(hud) && hud.phase === "hide") &&
    (watching || hud.phase === "lobby" || ((hud.phase === "hide" || hud.phase === "hunt") && (hiderAlive(hud, me.id) || myRole === "spectator")));
  const showPoses = !watching && (hud.phase === "lobby" || ((hud.phase === "hide" || hud.phase === "hunt") && myRole === "hider"));
  const myFill = me?.fill ?? WHITE;
  const myBlobs = me?.blobs;
  const camouflage = camouflageMeter(myFill, myBlobs ?? [], targetColor, roughness, targetRoughness ?? undefined, targetSamples ?? undefined, isCubePose(me?.pose) ? ["torso"] : undefined);
  useEffect(() => {
    if (!clinging || !autoFinish) return;
    const r = worldRef.current?.clingRoughness();
    if (r !== null && r !== undefined) setRoughness(r);
  }, [clinging, autoFinish]);
  // Surface finish is visible on remote bodies.
  useEffect(() => {
    if (Number(session.me().get("roughness") ?? 0.7) !== roughness) {
      session.me().set("roughness", roughness, true);
    }
  }, [roughness, session]);
  useEffect(() => {
    const score = camouflage.score ?? 0;
    if (Number(session.me().get("camoScore") ?? 0) !== score) {
      session.me().set("camoScore", score, false);
    }
  }, [camouflage.score, session]);
  // Hider-only pop when the host pays a near-miss or close-taunt bonus.
  const myStats: RoundStats | undefined = me ? hud.stats?.[me.id] : undefined;
  const seenBonus = useRef({ round: 0, nearMiss: 0, tauntBonus: 0 });
  const [bonusToast, setBonusToast] = useState<{ text: string; at: number } | null>(null);
  useEffect(() => {
    const seen = seenBonus.current;
    if (seen.round !== hud.round) {
      seenBonus.current = { round: hud.round, nearMiss: myStats?.nearMiss ?? 0, tauntBonus: myStats?.tauntBonus ?? 0 };
      return;
    }
    const near = myStats?.nearMiss ?? 0;
    const taunt = myStats?.tauntBonus ?? 0;
    if (near > seen.nearMiss) setBonusToast({ text: `아슬아슬! 술래를 속였어요 +${NEAR_MISS_POINTS}`, at: session.serverNow() });
    else if (taunt > seen.tauntBonus) setBonusToast({ text: `도발 성공! +${TAUNT_BONUS_POINTS}`, at: session.serverNow() });
    seenBonus.current = { round: hud.round, nearMiss: near, tauntBonus: taunt };
  }, [hud.round, myStats?.nearMiss, myStats?.tauntBonus, session]);
  const clue = hud.mode === "clue" && hud.phase === "hunt" ? people.find((p) => p.id === activeClue(hud)) : undefined;
  const clueCanvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = clueCanvas.current?.getContext("2d");
    if (ctx && clue) drawBodyPreview(ctx, clue.fill, clue.blobs);
  }, [clue]);
  const hunterHide = myRole === "hunter" && hud.phase === "hide";
  /** Hiders creep during the hunt (no sprint) and leave footprints when they move. */
  const creeping = myRole === "hider" && hud.phase === "hunt" && !isSearchRace(hud);
  const stunLeft = me && myRole === "hunter" && hud.phase === "hunt" ? Math.ceil(((hud.stuns?.[me.id] ?? 0) - nowTick) / 1000) : 0;
  const timeLeft = remaining(hud, nowTick);
  const reviewOrder = [...new Set([...Object.keys(hud.missed), ...hud.participantIds])];
  const hideouts = people.filter((p) => hud.participantIds.includes(p.id) && !hud.hunterIds.includes(p.id))
    .sort((a, b) => reviewOrder.indexOf(a.id) - reviewOrder.indexOf(b.id));
  const count = hideouts.length;
  const current = count ? (reviewIndex ?? Math.min(count - 1, Math.floor(Math.max(0, hud.revealTime - timeLeft) * count / hud.revealTime))) % count : 0;
  const focus = hud.phase === "reveal" ? hideouts[current] : undefined;
  useEffect(() => {
    reviewStep.current = (step) => {
      if (count) setReviewIndex((current + step + count) % count);
    };
    if (worldRef.current) worldRef.current.reviewId = focus?.id ?? "";
  }, [count, current, focus?.id]);
  const phaseAnnouncement =
    hud.phase === "lobby"
      ? "대기실"
      : hud.phase === "prepare"
        ? "역할 확인"
        : hud.phase === "hide"
          ? "위장 시간"
          : hud.phase === "hunt"
            ? "수색 중"
            : hud.phase === "reveal"
              ? "은신처 공개"
              : isSearchRace(hud) ? "개인전 결과" : hud.winner === "hiders"
                ? "카멜레온 승리"
                : "술래 승리";

  const startRound = (force = false) => {
    if (!session.isHost()) return;
    const players = snapsFrom(session);
    const room = session.getRoom();
    if (!force && !canStartRound(room, players)) return;
    if (force && !["lobby", "result"].includes(room.phase)) return;
    if (players.length < 2) return;
    session.setRoom(beginRound(room, players.map((p) => p.id), session.serverNow()));
    setTargetColor("");
        setTargetSamples(null);
    setTargetRoughness(null);
  };

  const toggleWatching = () => {
    const world = worldRef.current;
    if (!world) return;
    const room = session.getRoom();
    const snap = snapsFrom(session).find((p) => p.id === session.myId());
    const canWatch =
      watchingRef.current ||
      (!!snap &&
        (room.phase === "lobby" ||
          ((room.phase === "hide" || room.phase === "hunt") &&
            (hiderAlive(room, snap.id) || roleOf(room, snap.id) === "spectator"))));
    if (!canWatch) return;
    const on = world.toggleWatch();
    watchingRef.current = on;
    setWatching(on);
    if (on) {
      setPaintOpen(false);
      clearTouchJoystick();
      inputRef.current.touchKeys.delete(" ");
      inputRef.current.touchKeys.delete("space");
      inputRef.current.touchKeys.delete("shift");
      inputRef.current.touchKeys.delete("control");
    }
  };

  const touchPress = (key: string, event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is optional on older mobile browsers.
    }
    inputRef.current.touchKeys.add(key);
  };

  const touchRelease = (key: string, event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    inputRef.current.touchKeys.delete(key);
  };

  const touchKeyboardPress = (key: string, event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    inputRef.current.touchKeys.add(key);
  };

  const touchKeyboardRelease = (key: string, event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    inputRef.current.touchKeys.delete(key);
  };

  const setTouchJoystickKeys = (keys: string[]) => {
    inputRef.current.setJoystick(keys);
  };

  const clearTouchJoystick = () => {
    inputRef.current.clearJoystick();
  };

  const triggerTouchFire = () => {
    touchFireRef.current += 1;
  };

  const touchLookStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (mobilePortraitRef.current || paintOpenRef.current || helpRef.current || watchingRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is optional on older mobile browsers; window listeners keep the drag alive.
    }
    Object.assign(inputRef.current.touchLook, {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      dx: 0,
      dy: 0,
    });
  };

  const touchLookMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const look = inputRef.current.touchLook;
    if (look.pointerId !== event.pointerId) return;
    if (mobilePortraitRef.current || paintOpenRef.current || helpRef.current || watchingRef.current) {
      look.pointerId = -1;
      look.dx = 0;
      look.dy = 0;
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    look.dx += event.clientX - look.x;
    look.dy += event.clientY - look.y;
    look.x = event.clientX;
    look.y = event.clientY;
  };

  const touchLookEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (inputRef.current.touchLook.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    inputRef.current.touchLook.pointerId = -1;
    inputRef.current.touchLook.dx = 0;
    inputRef.current.touchLook.dy = 0;
  };

  const touchLookKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const delta = {
      ArrowLeft: [-12, 0],
      ArrowRight: [12, 0],
      ArrowUp: [0, -12],
      ArrowDown: [0, 12],
    }[event.key];
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    inputRef.current.touchLook.dx += delta[0];
    inputRef.current.touchLook.dy += delta[1];
  };

  return (
    <main id="main-content" aria-label="카멜레온 게임" className="game-shell safe-screen relative flex h-dvh w-full flex-col overflow-hidden bg-[#0b100d] text-paper md:flex-row">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-lime focus:px-3 focus:py-2 focus:text-sm focus:text-black"
      >
        본문으로 건너뛰기
      </a>
      <h1 className="sr-only">카멜레온 게임</h1>
      <p id="game-accessibility-help" className="sr-only">
        게임 화면에 포커스를 둔 뒤 WASD로 이동하고 마우스로 시점을 조작합니다. 화면의 자세 버튼과 페인트 도구를 사용하고, Tab으로 현황을 확인하고 Escape로 열린 패널을 닫습니다.
      </p>
      {hud.phase === "lobby" && (
        <Lobby
          session={session}
          room={hud}
          people={people}
          serverName={serverName}
          roomLabel={roomTitle}
          onStart={() => startRound(false)}
        />
      )}

      <div className="relative min-h-0 min-w-0 flex-1">
        <canvas
          ref={canvasRef}
          tabIndex={0}
          aria-label="3D 게임 화면"
          aria-describedby="game-accessibility-help"
          aria-keyshortcuts="W A S D 1 2 3 4 5 6 7 T V Tab Escape"
          className={`absolute inset-0 h-full w-full touch-none ${paintOpen ? "cursor-crosshair" : locked ? "cursor-none" : "cursor-default"}`}
        />

        {graphicsError && (
          <div className="pointer-events-auto absolute inset-0 z-[90] flex items-center justify-center bg-[#0b100d]/95 px-6 text-center" role="alert">
            <div className="max-w-sm">
              <div className="text-4xl" aria-hidden="true">⚠</div>
              <h2 className="mt-3 font-display text-2xl text-lime">게임 그래픽을 준비하지 못했어요</h2>
              <p className="mt-2 text-sm leading-relaxed text-white/75">{graphicsError}</p>
              <button
                type="button"
                className="mt-5 rounded-full bg-lime px-5 py-2.5 font-display text-black transition hover:bg-lime/85"
                onClick={retryGraphics}
              >
                저사양 모드로 다시 시작
              </button>
            </div>
          </div>
        )}

        {hud.phase !== "lobby" && (
          <div
            className="mobile-portrait-guard pointer-events-auto absolute inset-0 z-[80] hidden flex-col items-center justify-center bg-[#0b100d] px-6 text-center"
            role="status"
            aria-live="polite"
          >
            <div className="text-4xl" aria-hidden="true">↔</div>
            <h2 className="text-wrap-balance mt-3 font-display text-3xl text-lime">휴대폰을 가로로 돌려주세요</h2>
            <p className="mt-2 max-w-sm text-sm leading-relaxed text-white/75">
              카멜레온 게임은 가로 화면에서만 플레이할 수 있습니다.
            </p>
            <button
              type="button"
              className="mt-5 rounded-full bg-lime px-5 py-2.5 font-display text-black"
              onClick={() => void requestMobileLandscape()}
            >
              가로 화면으로 시작
            </button>
          </div>
        )}

        <div aria-live="polite" aria-atomic="false" className={`hud-feed pointer-events-none absolute left-3 top-[4.5rem] z-30 flex w-[min(100%,300px)] flex-col gap-1.5 ${clue ? "hidden" : ""}`}>
          {(hud.feed ?? [])
            .filter((f) => nowTick - f.at < 9000)
            .slice(-6)
            .map((f) => (
              <div
                key={`${f.at}-${f.id}`}
                className="flex items-center gap-2 rounded-lg border-l-4 border-pink bg-black/70 px-2.5 py-1.5 text-[13px] leading-snug backdrop-blur-sm"
              >
                <span className="font-display text-[11px] tracking-wide text-pink">발견</span>
                <span className="font-display text-white">{f.byName}</span>
                <span className="text-white/60">→</span>
                <span className="font-display text-lime">{f.name}</span>
              </div>
            ))}
        </div>

        <header className="game-topbar pointer-events-none absolute left-0 right-0 top-0 z-10 grid grid-cols-[1fr_auto_1fr] items-start gap-2 p-3">
          <div className="min-w-0 justify-self-start rounded-2xl bg-black/45 px-3 py-2 backdrop-blur-sm">
            <div className="text-[11px] tracking-wide text-lime/80">
              {hud.phase === "lobby" ? "맵 미리보기" : `${serverName} · ${roomTitle}`}
            </div>
            <div className="font-display text-lg leading-none">
              {hud.phase === "lobby" && getMap(hud.mapId).name}
              {hud.phase === "prepare" && "역할 확인 · 곧 위장 시작"}
              {hud.phase === "hide" && "위장 시간"}
              {hud.phase === "hunt" && "수색 중"}
              {hud.phase === "reveal" && "은신처 공개"}
              {hud.phase === "result" && (isSearchRace(hud) ? "개인전 결과" : hud.winner === "hiders" ? "카멜레온 승리" : "술래 승리")}
            </div>
          </div>
          {hud.phase === "prepare" || hud.phase === "hide" || hud.phase === "hunt" || hud.phase === "reveal" ? (
            <div className="rounded-2xl bg-black/50 px-4 py-2 text-center backdrop-blur-sm">
              <div className="text-[11px] text-white/60">남은 시간</div>
              <div className="font-display text-3xl leading-none text-lime tabular-nums">{timeLeft}</div>
            </div>
          ) : (
            <div aria-hidden="true" />
          )}
          <div className="topbar-right flex min-w-0 items-start justify-self-end gap-2">
          <div className="min-w-0 rounded-2xl bg-black/45 px-3 py-2 text-right backdrop-blur-sm">
            <div className="text-[11px] text-white/60">나</div>
            <div className="font-display text-lg leading-none">
              {hud.phase === "lobby"
                ? me?.name
                : drawing
                  ? "추첨 중"
                : myRole === "hunter"
                  ? "술래"
                  : myRole === "hider"
                    ? "카멜레온"
                    : "관전"}
            </div>
          </div>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            aria-label="메뉴"
            onClick={() => setMenuOpen(true)}
            className="game-menu-button pointer-events-auto grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-black/45 text-xl backdrop-blur-sm transition hover:bg-black/65 active:scale-95"
          >
            ☰
          </button>
          </div>
        </header>

        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          현재 상태: {phaseAnnouncement}
          {drawing ? " · 술래 추첨 중" : myRole === "hunter" ? " · 술래" : myRole === "hider" ? " · 카멜레온" : " · 관전"}
        </div>

        {hud.phase === "hunt" && myRole === "hunter" && me && (
          <>
            <div
              className="pointer-events-none absolute inset-0 z-[6] flex items-center justify-center"
              aria-hidden="true"
            >
              {/* The ring is the pellet cone: anything inside it can be hit. */}
              <div className="relative rounded-full border-2 border-lime shadow-[0_0_10px_rgba(198,255,74,0.8)]" style={{ width: "var(--shot-spread, 64px)", height: "var(--shot-spread, 64px)" }}>
                <div className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-lime shadow-[0_0_6px_rgba(198,255,74,1)]" />
                <div className="absolute -left-1.5 top-1/2 h-0.5 w-2 -translate-y-1/2 bg-lime" />
                <div className="absolute -right-1.5 top-1/2 h-0.5 w-2 -translate-y-1/2 bg-lime" />
                <div className="absolute left-1/2 -top-1.5 h-2 w-0.5 -translate-x-1/2 bg-lime" />
                <div className="absolute left-1/2 -bottom-1.5 h-2 w-0.5 -translate-x-1/2 bg-lime" />
              </div>
            </div>
            {!isSearchRace(hud) && hud.ammoEnabled && (
              <div className="pointer-events-none absolute bottom-28 left-1/2 z-20 -translate-x-1/2 rounded-full bg-black/60 px-4 py-2 text-center">
                <div className="text-[11px] tracking-wide text-white/65">탄약</div>
                <div className="flex items-center justify-center gap-1">
                  {Array.from({ length: Math.min(12, hud.ammoCount || 5) }).map((_, i) => (
                    <span
                      key={i}
                      className={`inline-block h-3 w-2 rounded-sm ${
                        i < (hud.ammo?.[me.id] ?? 0) ? "bg-amber-300" : "bg-white/20"
                      }`}
                    />
                  ))}
                </div>
                <div className="font-display text-lg text-amber-200">
                  {hud.ammo?.[me.id] ?? 0}/{hud.ammoCount || 5}
                  {(hud.ammo?.[me.id] ?? 0) <= 0 ? " · 탄 없음" : ""}
                </div>
              </div>
            )}
          </>
        )}

        {hud.phase === "prepare" && (isSearchRace(hud)
          ? <div className="absolute left-1/2 top-1/3 -translate-x-1/2 rounded-2xl bg-black/80 p-5 text-center font-display text-2xl text-lime">모두 위장한 뒤 서로 찾으세요</div>
          : <RoulettePanel room={hud} people={people} myId={session.myId()} serverNow={session.serverNow} />)}
        {clue && <aside className="pointer-events-none absolute left-3 top-20 z-20 rounded-xl bg-black/80 p-2 text-center text-xs">
          <canvas width={104} height={104} ref={clueCanvas} aria-label="이번 표적의 페인트" />
          {clue.id === session.myId() ? "내 위장 방어 중" : "이 무늬를 찾으세요"} · {Math.max(0, Math.ceil(((hud.clueEndsAt ?? 0) - nowTick) / 1000))}초
        </aside>}
        {hud.mode === "twin" && hud.phase === "hide" && myRole === "hider" && (
          <button className="absolute left-1/2 top-20 z-20 -translate-x-1/2 rounded-xl bg-black/70 px-4 py-3 text-sm text-lime"
            onClick={() => twinRef.current()}>{me?.twin ? "분신 회수" : "분신 놓기"} · Q</button>
        )}

        {hunterHide && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#0b100d] text-center">
            <p className="text-sm text-lime">술래는 아직 입장할 수 없습니다</p>
            <h2 className="text-wrap-balance mt-2 font-display text-5xl">위장 중…</h2>
            <p className="mt-3 text-white/70">카멜레온들이 3D 맵에서 몸을 칠하고 있습니다</p>
            <div className="mt-8 font-display text-7xl text-lime">{timeLeft}</div>
          </div>
        )}

        {atDoor && !paintOpen && hud.phase !== "reveal" && hud.phase !== "result" && (
          <div className="pointer-events-none absolute left-1/2 bottom-28 z-30 -translate-x-1/2 rounded-full bg-black/70 px-4 py-2 text-sm">
            <span className="font-display text-lime">E / 문 버튼</span> 문 열기/닫기
          </div>
        )}

        {/* Every centred status banner lives in this one stack, so none of them can ever overlap. */}
        <div className="hud-center-stack pointer-events-none absolute left-1/2 top-24 z-30 flex w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-col items-center gap-2">
          {hud.lastTag && nowTick - hud.lastTag.at < 2200 && hud.phase === "hunt" && (
            <div className="rounded-2xl bg-pink px-6 py-2 text-center text-black shadow-lg" role="status" aria-live="polite">
              <div className="text-[11px] font-semibold tracking-[0.2em]">발견</div>
              <div className="font-display text-2xl leading-none">
                {hud.lastTag.byName} → {hud.lastTag.name}
              </div>
            </div>
          )}

          {stunLeft > 0 && (
            <div className="rounded-2xl bg-pink/90 px-6 py-2 text-center text-black shadow-lg" role="status" aria-live="assertive">
              <div className="font-display text-xl leading-none">오발! {stunLeft}초 경직</div>
              <p className="mt-1 text-xs font-semibold">멈춰 있는 대상은 확신할 때만 쏘세요</p>
            </div>
          )}
          {bonusToast && myRole === "hider" && nowTick - bonusToast.at < 2500 && (
            <div className="rounded-2xl bg-lime px-6 py-2 text-center text-black shadow-lg" role="status" aria-live="polite">
              <div className="font-display text-xl leading-none">{bonusToast.text}</div>
            </div>
          )}
          {nowTick - poseRefusedAt < 1800 && (
            <div className="rounded-2xl bg-black/70 px-5 py-2 text-center" role="status">
              <div className="font-display text-base text-pink">공간이 좁아 이 자세를 취할 수 없어요</div>
            </div>
          )}
          {clinging && (
            <div className="rounded-2xl bg-black/70 px-5 py-3 text-center">
              <div className="font-display text-xl text-lime">벽에 붙음</div>
              <p className="text-sm text-white/75">{isTouch ? "조이스틱 좌우 · 오르기 · 내려가기 · 떼기 버튼" : "A/D 좌우 · E 오르기 · Q 내려가기 · Space 떼기"}</p>
            </div>
          )}
          {watching && (myRole === "hider" || myRole === "spectator" || hud.phase === "lobby") && (
            <div className="rounded-2xl bg-black/70 px-5 py-3 text-center">
              <div className="font-display text-xl text-lime">{hud.phase === "lobby" ? "대기실 관전" : "숨은 채 관전"}</div>
              <p className="text-sm text-white/75">
                {hud.phase === "lobby"
                  ? "WASD·Q/E로 맵 둘러보기 · V 복귀"
                  : "몸은 그대로 있습니다. WASD·Q/E로 카메라 이동 · 5 술래 따라가기 · V 복귀"}
              </p>
            </div>
          )}
          {me && hud.phase !== "lobby" && !isParticipant(hud, me.id) && (
            <div
              className="rounded-2xl border border-cyan-200/40 bg-[#123038]/85 px-5 py-3 text-center backdrop-blur-sm"
              role="status"
              aria-live="polite"
            >
              <div className="font-display text-2xl text-cyan-100">관전 중</div>
              <p className="text-sm text-cyan-50/80">
                라운드가 진행 중입니다. 다음 라운드부터 참가해요.
                {hud.phase === "hunt" || hud.phase === "hide" || hud.phase === "prepare" ? ` 이번 단계 종료까지 ${timeLeft}초.` : ""}
              </p>
              <p className="mt-1 text-[11px] text-cyan-50/60">벽을 지나 맵을 둘러볼 수 있어요.</p>
            </div>
          )}
          {me && myRole === "spectator" && hud.phase === "hunt" && isParticipant(hud, me.id) && (
            <div className="rounded-2xl border border-cyan-200/40 bg-[#123038]/85 px-5 py-3 text-center backdrop-blur-sm">
              <div className="font-display text-2xl text-cyan-100">유령</div>
              <p className="text-sm text-cyan-50/80">잡혔습니다. 몸은 투명하고, 벽을 지나 맵을 둘러볼 수 있어요.</p>
            </div>
          )}
        </div>


        {hud.phase === "result" && (
          <ResultPanel room={hud} people={people} host={session.isHost()} onNext={() => startRound(true)} />
        )}

        {focus && <RevealPanel room={hud} player={focus} onStep={(step) => reviewStep.current(step)} />}

        {hud.phase !== "lobby" && !hunterHide && !clue && !hud.feed.some((f) => nowTick - f.at < 9000) && hud.phase !== "result" && hud.phase !== "reveal" && (
          <div id="game-instructions" className="absolute left-3 top-[4.6rem] z-10 max-w-[360px] rounded-2xl bg-black/40 px-3 py-2 text-[12px] leading-relaxed text-white/80 backdrop-blur-sm">
            {myRole === "hunter" && hud.phase === "hunt" ? (
              <>
                <div>술래 1인칭 · 우클릭 3인칭 · WASD · Shift 달리기 · Ctrl 숙이기</div>
                <div className="mt-1 text-pink">좌클릭 발견 · {!isSearchRace(hud) && hud.missPenaltySec > 0 ? `멈춘 대상 빗나가면 ${hud.missPenaltySec}초 경직 · ` : ""}{!isSearchRace(hud) && hud.ammoEnabled ? "빗나가면 탄 −1 · " : ""}Tab 현황</div>
                {!isSearchRace(hud) && <div className="mt-1 text-white/70">바닥 발자국 = 방금 움직인 카멜레온</div>}
              </>
            ) : (
              <>
                <div>{creeping ? "수색 중엔 달릴 수 없음 · 움직이면 술래에게 발자국이 보임" : "WASD 걷기 · Shift 달리기 · Space 점프 · 벽 앞 Space 붙기"}</div>
                {creeping && <div className="text-lime">멈춘 채 술래를 가까이서 속이면 큰 점수 · 근처에서 T 도발 후 버티면 보너스</div>}
                <div>화면 버튼으로 자세·페인트 · T 도발 · V 관전 · E 문 · Tab 현황</div>
              </>
            )}
            {!locked && !paintOpen && (
              <div className="mt-1 text-lime">
                {myRole === "hunter" && hud.phase === "hunt" ? "화면 클릭 → 마우스 조준 · 좌클릭 발사" : "화면 클릭 → 마우스로 시점 이동"}
              </div>
            )}
          </div>
        )}

        <div className="game-action-controls absolute bottom-3 right-3 z-10 flex flex-col items-end gap-1.5" role="toolbar" aria-label="게임 조작">
          <div className="flex gap-1.5" role="group" aria-label="행동">
            <button
              type="button"
              aria-keyshortcuts="H"
              className="shortcut-control hud-button bg-black/50"
              onClick={() => setHelp(true)}
            >
              <span className="shortcut-key-badge" aria-hidden="true">H</span>
              도움말
            </button>
            {canTaunt && (
              <button
                type="button"
                aria-keyshortcuts="T"
                title="휘파람으로 술래를 유인합니다 (5초마다)"
                className="shortcut-control hud-button desktop-only bg-black/50"
                onClick={() => tauntRef.current()}
              >
                <span className="shortcut-key-badge" aria-hidden="true">T</span>
                도발
              </button>
            )}
            {canWatch && (
              <button
                type="button"
                aria-keyshortcuts="V"
                aria-pressed={watching}
                className={`shortcut-control hud-button desktop-only ${watching ? "bg-lime text-black" : "bg-black/50"}`}
                onClick={toggleWatching}
              >
                <span className="shortcut-key-badge" aria-hidden="true">V</span>
                {watching ? "관전 중" : "관전"}
              </button>
            )}
            {showPoses && (
              <button
                type="button"
                aria-keyshortcuts="F"
                aria-pressed={paintOpen}
                className={`shortcut-control hud-button desktop-only ${paintOpen ? "bg-lime text-black" : "bg-black/50"}`}
                onClick={() => setPaintOpen((v) => !v)}
              >
                <span className="shortcut-key-badge" aria-hidden="true">F</span>
                페인트
              </button>
            )}
          </div>
          {showPoses && (
            <div className="pose-action-row flex w-[29.5rem] max-w-full flex-wrap justify-end gap-1.5 pt-1.5" role="group" aria-label="자세 선택">
              {posesFor(myShape(session, hud)).map((p, index) => (
                <button
                  key={p.id}
                  type="button"
                  aria-keyshortcuts={POSE_KEYS[index]}
                  aria-label={p.label}
                  aria-pressed={me?.pose === p.id}
                  title={`${p.hint} · ${POSE_KEYS[index]} 키`}
                  onClick={() => pickPose(p.id)}
                  className={`shortcut-control hud-button ${me?.pose === p.id ? "bg-lime text-black" : "bg-black/45"}`}
                >
                  <span className="shortcut-key-badge" aria-hidden="true">{POSE_KEYS[index]}</span>
                  {p.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {!hunterHide && hud.phase !== "result" && hud.phase !== "reveal" && !paintOpen && (
          <TouchControls
            canWatch={canWatch}
            canRun={!creeping}
            canFire={myRole === "hunter" && hud.phase === "hunt"}
            clinging={clinging}
            canOpenDoor={atDoor && !watching && !clinging}
            canPaint={showPoses}
            watching={watching}
            paintOpen={paintOpen}
            onTogglePaint={() => setPaintOpen((v) => !v)}
            onToggleWatch={toggleWatching}
            onOpenDoor={toggleNearbyDoor}
            onFire={triggerTouchFire}
            onJoystickChange={setTouchJoystickKeys}
            onJoystickEnd={clearTouchJoystick}
            onPress={touchPress}
            onRelease={touchRelease}
            onKeyboardPress={touchKeyboardPress}
            onKeyboardRelease={touchKeyboardRelease}
            onLookStart={touchLookStart}
            onLookMove={touchLookMove}
            onLookEnd={touchLookEnd}
            onLookKey={touchLookKey}
          />
        )}

        {paintOpen && showPoses && (
          <aside
            className="paint-panel absolute bottom-24 right-3 z-20 max-h-[calc(100dvh-6rem)] w-[260px] overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-[#121a16]/95 p-3 shadow-xl"
            role="dialog"
            aria-modal="false"
            aria-labelledby="paint-panel-title"
          >
            <div className="paint-head mb-2 flex items-center justify-between text-lb-body">
              <span id="paint-panel-title" className="font-bold">위장 팔레트</span>
              <button type="button" onClick={() => setPaintOpen(false)}>
                닫기
              </button>
            </div>
            <canvas ref={previewRef} width={200} height={200} aria-label="현재 내 캐릭터 미리보기" className="paint-preview w-full rounded-xl bg-[#0b100d]" />
            <div className="paint-orbit mt-2 flex gap-1 text-lb-meta">
              <button type="button" aria-label="왼쪽으로 돌려 보기" className="rounded-lg bg-white/10 px-3 py-2" onClick={() => { if (worldRef.current) worldRef.current.paintAngle -= Math.PI / 4; }}>↶</button>
              <button type="button" className="flex-1 rounded-lg bg-white/10" onClick={() => {
                const world = worldRef.current;
                if (world) world.paintPreview = !world.paintPreview;
              }}>술래 거리 보기</button>
              <button type="button" aria-label="오른쪽으로 돌려 보기" className="rounded-lg bg-white/10 px-3 py-2" onClick={() => { if (worldRef.current) worldRef.current.paintAngle += Math.PI / 4; }}>↷</button>
            </div>
            <div className="paint-tools mt-2 grid grid-cols-2 gap-1">
              {(
                [
                  ["pattern", "무늬 복사", "X"],
                  ["dropper", "스포이드", "E"],
                  ["brush", "붓", "B"],
                  ["fill", "부위 채우기", "G"],
                ] as const
              ).map(([id, label, key]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={tool === id}
                  onClick={() => setTool(id)}
                  className={`flex min-w-0 items-center justify-between gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-lb-meta ${tool === id ? "bg-lime text-black" : "bg-white/10"}`}
                >
                  <span>{label}</span>
                  <kbd className="hidden opacity-60 sm:inline">{key}</kbd>
                </button>
              ))}
            </div>

            <div className="paint-wheel">
              <ColorWheel value={color} onChange={pickColor} recent={recentColors} />
            </div>
            <label className="paint-finish mt-1 flex items-center gap-2 whitespace-nowrap text-lb-meta">
              재질
              <input
                type="range"
                name="surfaceRoughness"
                autoComplete="off"
                min={0}
                max={100}
                value={Math.round(roughness * 100)}
                onChange={(e) => setRoughness(Number(e.target.value) / 100)}
                aria-valuetext={finishLabel(roughness)}
                className="w-full"
              />
              <span className="w-10 shrink-0 text-right text-lb-meta text-white/70">{finishLabel(roughness)}</span>
            </label>
            <label className="paint-auto-finish mt-1 flex items-center gap-2 text-lb-meta text-white/75">
              <input type="checkbox" name="autoFinish" checked={autoFinish} onChange={(e) => setAutoFinish(e.target.checked)} />
              벽에 붙으면 재질을 벽에 맞추기
            </label>
            <label className="paint-brush mt-1 flex items-center gap-2 text-lb-meta">
              붓
              <input
                type="range"
                name="brushSize"
                autoComplete="off"
                min={6}
                max={56}
                value={brush}
                onChange={(e) => setBrush(Number(e.target.value))}
                className="w-full"
              />
            </label>
            <section className="paint-suggest mt-3" aria-labelledby="paint-suggest-title">
              <div className="flex items-center justify-between text-lb-meta">
                <span id="paint-suggest-title" className="font-semibold">주변 추천 색</span>
                <button
                  type="button"
                  className="rounded-md bg-white/10 px-2 py-0.5"
                  onClick={() => worldRef.current && setSwatches(worldRef.current.nearbySwatches())}
                >
                  다시 찾기
                </button>
              </div>
              {swatches.length ? (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {swatches.map((s, i) => (
                    <button
                      key={s.color}
                      type="button"
                      aria-label={`${i === 0 ? "가장 가까운 표면 색" : "주변 색"} ${s.color}로 몸 전체 칠하기`}
                      title={s.color}
                      className={`h-8 w-8 rounded-lg border-2 ${i === 0 ? "border-lime" : "border-white/25"}`}
                      style={{ backgroundColor: s.color }}
                      onClick={() => {
                        pickColor(s.color);
                        colorRef.current = s.color;
                        setTargetColor(s.color);
                        setTargetRoughness(s.roughness);
                        setRoughness(s.roughness);
                        session.me().set("fill", s.color, true);
                        session.me().set("blobs", [], true);
                      }}
                    />
                  ))}
                </div>
              ) : (
                <p className="mt-1 text-lb-meta text-white/60">근처에 색을 읽을 표면이 없습니다.</p>
              )}
              <p className="mt-1 text-lb-meta text-white/60">누르면 몸 전체가 그 색과 재질로 바뀝니다. 테두리가 밝은 칸이 가장 가까운 표면입니다.</p>
            </section>
            <div className="paint-meter mt-3 rounded-xl border border-white/10 bg-white/5 p-2.5">
              <div className="flex items-center justify-between text-lb-meta">
                <span className="font-semibold">표본 위장도</span>
                <span className={camouflage.score !== null && camouflage.score >= 68 ? "text-lime" : "text-pink"}>
                  {camouflage.score === null ? "—" : `${camouflage.score}%`}
                </span>
              </div>
              <div
                className="mt-2 h-2 overflow-hidden rounded-full bg-black/45"
                role="progressbar"
                aria-label="위장도"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={camouflage.score ?? 0}
                aria-valuetext={camouflage.score === null ? "측정 전" : `${camouflage.score}%`}
              >
                <div
                  className={`h-full rounded-full transition-[width] ${camouflage.score !== null && camouflage.score >= 68 ? "bg-lime" : "bg-pink"}`}
                  style={{ width: `${camouflage.score ?? 0}%` }}
                />
              </div>
              <div className="mt-2 text-lb-meta font-semibold text-white/85">{camouflage.label}</div>
              <div className="mt-1 text-lb-meta leading-snug text-white/60">{camouflage.detail}</div>
              <div className="mt-2 flex items-center gap-2 text-lb-meta text-white/60">
                <span
                  className="h-4 w-4 shrink-0 rounded-full border border-white/25"
                  style={{ backgroundColor: targetColor || "#2a332d" }}
                  aria-hidden="true"
                />
                <span>
                  {targetColor ? `찍은 표면 ${targetColor}` : "찍은 표면 없음"}
                  {targetRoughness !== null ? ` · ${finishLabel(targetRoughness)}` : ""}
                </span>
              </div>
              {targetRoughness !== null && Math.abs(targetRoughness - roughness) > 0.08 && (
                <button
                  type="button"
                  className="mt-2 w-full rounded-lg bg-white/15 py-1.5 text-lb-meta font-semibold"
                  onClick={() => setRoughness(targetRoughness)}
                >
                  추천 재질로 맞추기 ({finishLabel(targetRoughness)})
                </button>
              )}
              {targetColor && (
                <button
                  type="button"
                  className="mt-2 w-full rounded-lg bg-lime/90 py-1.5 text-lb-meta font-semibold text-black"
                  onClick={() => {
                    pickColor(targetColor);
                    colorRef.current = targetColor;
                    session.me().set("fill", targetColor, true);
                    session.me().set("blobs", [], true);
                  }}
                >
                  추천 색으로 몸 전체 칠하기
                </button>
              )}
            </div>
            <div className="paint-actions mt-2 flex gap-1">
              <button
                type="button"
                aria-pressed={mirror}
                title="좌우 대칭 (M): 왼팔에 칠하면 오른팔에도"
                onClick={() => setMirror((v) => !v)}
                className={`flex-1 rounded-lg py-1 text-lb-meta ${mirror ? "bg-lime text-black" : "bg-white/10"}`}
              >
                대칭 {mirror ? "켬" : "끔"}
              </button>
              <button
                type="button"
                className="flex-1 rounded-lg bg-white/10 py-1 text-lb-meta"
                onClick={() => {
                  session.me().set("fill", color, true);
                  session.me().set("blobs", [], true);
                }}
              >
                몸 전체
              </button>
              <button
                type="button"
                className="flex-1 rounded-lg bg-white/10 py-1 text-lb-meta"
                onClick={() => {
                  session.me().set("fill", WHITE, true);
                  session.me().set("blobs", [], true);
                }}
              >
                지우기
              </button>
            </div>
            <p className="mt-2 text-lb-meta leading-snug text-white/65">
              {tool === "pattern"
                ? "숨을 표면이 몸 뒤로 보이게 시점을 맞추고 화면을 클릭하면, 그 시점에서 몸 뒤에 보이는 무늬가 몸에 그대로 입혀집니다."
                : tool === "fill"
                  ? "몸의 부위(머리·몸통·팔·다리)를 클릭하면 그 부위만 채웁니다. Shift+클릭은 몸 전체."
                  : "스포이드로 표면을 클릭하면 추천 색으로 저장되고 붓 도구로 자동 전환됩니다. 몸을 클릭한 채 드래그하면 선이 그어집니다."}
            </p>
          </aside>
        )}
      </div>

      {tabOpen && (
        <ScoreTab
          room={shownRoom}
          people={people}
          myId={session.myId()}
        />
      )}

      {/* The chat toggle shares the top-right corner with the paint panel; yield to the palette while it is open. */}
      {(!paintOpen || socialVisible) && (
        <RoomSocialPanel
          session={session}
          room={hud}
          people={people}
          nowTick={nowTick}
          open={socialVisible}
          onToggle={() => setSocialOpen((value) => !value)}
        />
      )}

      {showStats && perf && (
        <div className="pointer-events-none absolute right-3 top-16 z-30 rounded-lg bg-black/70 px-2 py-1 font-mono text-[11px] text-lime" aria-hidden="true">
          {perf.avgMs > 0 ? `${(1000 / perf.avgMs).toFixed(0)}fps ${perf.avgMs.toFixed(1)}ms` : "측정 중"} · q{perf.quality}{perf.lowSpec ? " · safe" : ""} · dpr{perf.pixelRatio.toFixed(2)} · {perf.shadows ? "shadow" : "noshadow"} · {perf.calls}calls · {(perf.triangles / 1000).toFixed(0)}k tri · {perf.lights} lights
        </div>
      )}

      {menuOpen && (
        <AccessibleModal titleId="game-menu-title" onClose={() => setMenuOpen(false)} panelClassName="w-full max-w-sm rounded-3xl bg-[#17241c] p-5 shadow-2xl break-keep">
          <h2 id="game-menu-title" className="font-display text-2xl">메뉴</h2>
          <p className="mt-1 truncate text-xs text-white/60">
            {serverName} · {roomTitle} · {hud.phase === "lobby" ? "대기실" : hud.phase === "hunt" ? "수색 중" : hud.phase === "hide" ? "위장 중" : "라운드"}
          </p>
          <label className="mt-4 block rounded-xl bg-white/6 p-3">
            <span className="flex items-center justify-between text-sm">
              <span>시야 감도</span>
              <span className="tabular-nums text-lime">{lookScale.toFixed(1)}×</span>
            </span>
            <input
              type="range"
              name="lookScale"
              min={0.4}
              max={2}
              step={0.1}
              value={lookScale}
              onChange={(e) => setLookScale(Number(e.target.value))}
              className="mt-2 w-full"
            />
          </label>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              className="h-11 rounded-full bg-white/10 text-sm font-semibold transition hover:bg-white/15 active:scale-[0.98]"
              onClick={() => {
                setMenuOpen(false);
                setHelp(true);
              }}
            >
              도움말
            </button>
            <button
              type="button"
              className="h-11 rounded-full bg-white/10 text-sm font-semibold transition hover:bg-white/15 active:scale-[0.98]"
              onClick={() => {
                setMenuOpen(false);
                setTabOpen(true);
              }}
            >
              현황 (Tab)
            </button>
          </div>
          <button
            type="button"
            className="mt-3 h-11 w-full rounded-full border border-pink/50 text-sm font-semibold text-pink transition hover:bg-pink/10 active:scale-[0.98]"
            onClick={() => {
              if (window.confirm("방을 나갈까요? 진행 중인 라운드에서는 빠지게 됩니다.")) {
                publishPending.current();
                session.leave();
              }
            }}
          >
            방 나가기
          </button>
          <button type="button" className="mt-2 h-11 w-full rounded-full bg-lime font-display text-black transition hover:brightness-110 active:scale-[0.98]" onClick={() => setMenuOpen(false)}>
            계속하기
          </button>
        </AccessibleModal>
      )}

      {help && (
        <AccessibleModal titleId="game-help-title" onClose={() => setHelp(false)} panelClassName="max-h-[90dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-3xl bg-[#17241c] p-6 shadow-2xl">
          <h2 id="game-help-title" className="text-wrap-balance font-display text-2xl">3D 카멜론</h2>
          <ol className="mt-3 list-decimal space-y-2 pl-4 text-sm text-white/80">
            <li>위치 → 자세 → 스포이드 → 페인트 순서가 정석입니다. 색만 맞추면 윤곽으로 들킵니다.</li>
            <li>WASD 걷기, Shift 달리기, Space 점프. 벽 앞에서 Space를 누르면 붙고, 붙은 뒤 E로 오르고 Q로 내려가며 Space로 뗍니다.</li>
            <li>화면의 자세 버튼으로 몸의 형태를 고르고, F로 페인트를 엽니다. 도구는 무늬 복사(X)·스포이드(E)·붓(B)·부위 채우기(G) 네 가지이고 M은 좌우 대칭입니다. 무늬 복사는 지금 시점에서 몸 뒤에 보이는 표면을 몸에 그대로 입힙니다. T로 휘파람, V로 관전, E로 문을 엽니다.</li>
            <li>위장도는 찍은 표면과의 유사도입니다. 몸의 윤곽과 무늬를 배경에 맞추세요. 사거리는 위장도와 관계없이 8m입니다.</li>
            <li>술래는 1인칭으로 맵을 수색합니다. 우클릭으로 3인칭을 전환하고, 총은 산탄이라 8m 안에서 조준 원에 몸이 걸치면 맞습니다. 멈춰 있는 대상을 쏘다 빗나가면 잠시 경직되니 확신할 때만 쏘세요. 움직이는 카멜레온은 바닥에 발자국을 남깁니다.</li>
            <li>수색이 시작되면 카멜레온은 달릴 수 없습니다. 멈춘 채 술래를 가까이서 속일수록 점수가 크게 오르고, 술래가 2m 안까지 왔다가 그냥 지나가면 아슬아슬 보너스를 받습니다. 술래 근처에서 도발(T)하고 10초 버티면 추가 점수입니다.</li>
            <li>기본 숨바꼭질에서는 발견된 Hider가 관전 상태가 됩니다. 감염은 별도 커스텀 모드입니다.</li>
            <li>Tab을 누르면 참여자·생존자·탈락자와 점수가 나옵니다. 발견 +{SCORE_TAG}, 생존 승리 +{SCORE_SURVIVE}, 술래 승리 +{SCORE_HUNT_WIN}.</li>
            <li>우측 접속자 패널에서 현재 참여자와 방 채팅을 대기실·라운드 중 모두 확인할 수 있습니다.</li>
          </ol>
          <button
            type="button"
            className="mt-5 w-full rounded-full bg-lime py-2 font-display text-black"
            onClick={() => setHelp(false)}
          >
            닫기
          </button>
        </AccessibleModal>
      )}
    </main>
  );
}

function TouchControls({
  canWatch,
  canRun,
  canFire,
  canOpenDoor,
  clinging,
  canPaint,
  watching,
  paintOpen,
  onTogglePaint,
  onToggleWatch,
  onOpenDoor,
  onPress,
  onRelease,
  onKeyboardPress,
  onKeyboardRelease,
  onLookStart,
  onLookMove,
  onLookEnd,
  onLookKey,
  onFire,
  onJoystickChange,
  onJoystickEnd,
}: {
  canWatch: boolean;
  /** Hiders cannot sprint during the hunt. */
  canRun: boolean;
  canFire: boolean;
  canOpenDoor: boolean;
  clinging: boolean;
  canPaint: boolean;
  watching: boolean;
  paintOpen: boolean;
  onTogglePaint: () => void;
  onToggleWatch: () => void;
  onOpenDoor: () => void;
  onPress: (key: string, event: ReactPointerEvent<HTMLButtonElement>) => void;
  onRelease: (key: string, event: ReactPointerEvent<HTMLButtonElement>) => void;
  onKeyboardPress: (key: string, event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  onKeyboardRelease: (key: string, event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  onLookStart: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onLookMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onLookEnd: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onLookKey: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onFire: () => void;
  onJoystickChange: (keys: string[]) => void;
  onJoystickEnd: () => void;
}) {
  const joystickKnobRef = useRef<HTMLSpanElement>(null);
  const joystickRef = useRef<HTMLDivElement>(null);
  const joystickPointerRef = useRef(-1);
  const onJoystickChangeRef = useRef(onJoystickChange);
  const onJoystickEndRef = useRef(onJoystickEnd);

  onJoystickChangeRef.current = onJoystickChange;
  onJoystickEndRef.current = onJoystickEnd;

  const updateJoystickAt = (clientX: number, clientY: number) => {
    const rect = joystickRef.current?.getBoundingClientRect();
    if (!rect) return;
    const max = Math.max(1, Math.min(rect.width, rect.height) / 2 - 25);
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const input = joystickInput(clientX - centerX, clientY - centerY, max);
    if (joystickKnobRef.current) {
      joystickKnobRef.current.style.transform = `translate(calc(-50% + ${input.x}px), calc(-50% + ${input.y}px))`;
    }
    onJoystickChangeRef.current(input.keys);
  };

  const resetJoystick = () => {
    joystickPointerRef.current = -1;
    if (joystickKnobRef.current) joystickKnobRef.current.style.transform = "translate(-50%, -50%)";
    onJoystickEndRef.current();
  };

  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (joystickPointerRef.current !== event.pointerId) return;
      event.preventDefault();
      updateJoystickAt(event.clientX, event.clientY);
    };
    const end = (event: PointerEvent) => {
      if (joystickPointerRef.current !== event.pointerId) return;
      event.preventDefault();
      resetJoystick();
    };
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", end, { passive: false });
    window.addEventListener("pointercancel", end, { passive: false });
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, []);

  const joystickStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is optional on older mobile browsers; window listeners keep the drag alive.
    }
    joystickPointerRef.current = event.pointerId;
    updateJoystickAt(event.clientX, event.clientY);
  };

  const joystickMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (joystickPointerRef.current !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    updateJoystickAt(event.clientX, event.clientY);
  };

  const joystickEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (joystickPointerRef.current !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    resetJoystick();
  };

  const joystickKey = (key: string) => ({
    ArrowUp: "w",
    ArrowDown: "s",
    ArrowLeft: "a",
    ArrowRight: "d",
    w: "w",
    a: "a",
    s: "s",
    d: "d",
  })[key];

  const joystickKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const key = joystickKey(event.key);
    if (!key) return;
    event.preventDefault();
    onJoystickChange([key]);
  };

  const joystickKeyUp = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!joystickKey(event.key)) return;
    event.preventDefault();
    onJoystickEnd();
  };

  const button = (key: string, label: string, className = "") => (
    <button
      type="button"
      aria-label={label}
      data-touch-control="true"
      className={`mobile-touch-button pointer-events-auto h-10 select-none whitespace-nowrap rounded-xl border border-white/15 bg-black/65 px-2.5 text-[11px] font-semibold text-white shadow-lg backdrop-blur-sm ${className}`}
      onPointerDown={(event) => onPress(key, event)}
      onPointerUp={(event) => onRelease(key, event)}
      onPointerCancel={(event) => onRelease(key, event)}
      onLostPointerCapture={(event) => onRelease(key, event)}
      onKeyDown={(event) => onKeyboardPress(key, event)}
      onKeyUp={(event) => onKeyboardRelease(key, event)}
    >
      {label}
    </button>
  );

  return (
    <div className="mobile-touch-controls pointer-events-none absolute inset-0 z-20 select-none" role="group" aria-label="터치 게임 조작">
      {/* Whole-screen look surface: dragging anywhere outside a control turns the camera. It sits
          under every button (z-index) so taps on controls still land on them. */}
      <div
        className="mobile-look-layer pointer-events-auto absolute inset-0 touch-none"
        data-touch-control="true"
        tabIndex={0}
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
        onPointerDown={onLookStart}
        onPointerMove={onLookMove}
        onPointerUp={onLookEnd}
        onPointerCancel={onLookEnd}
        onLostPointerCapture={onLookEnd}
        onKeyDown={onLookKey}
        aria-label="시야 조작 영역. 화면을 드래그해서 시점을 회전합니다."
        role="group"
      />

      <div
        ref={joystickRef}
        className="mobile-joystick pointer-events-auto absolute bottom-3 left-3 h-28 w-28 touch-none rounded-full border border-white/20 bg-black/35 shadow-lg backdrop-blur-sm"
        data-touch-control="true"
        role="group"
        tabIndex={0}
        aria-label="이동 조이스틱. 드래그해서 이동합니다."
        aria-keyshortcuts="W A S D ArrowUp ArrowDown ArrowLeft ArrowRight"
        onPointerDown={joystickStart}
        onPointerMove={joystickMove}
        onPointerUp={joystickEnd}
        onPointerCancel={joystickEnd}
        onLostPointerCapture={joystickEnd}
        onKeyDown={joystickKeyDown}
        onKeyUp={joystickKeyUp}
      >
        <span ref={joystickKnobRef} className="pointer-events-none absolute left-1/2 top-1/2 h-14 w-14 -translate-x-1/2 -translate-y-1/2 rounded-full border border-lime/70 bg-lime/25 shadow-[0_0_18px_rgba(198,255,74,0.3)]" />
        <span className="pointer-events-none absolute inset-0 grid place-items-center text-[10px] font-semibold tracking-widest text-white/60">이동</span>
      </div>

      {/* Right thumb: fire / run / jump (or climb controls while stuck to a wall). */}
      <div className="mobile-right-cluster pointer-events-auto absolute bottom-3 right-3 grid grid-cols-2 gap-1.5" role="group" aria-label="행동 버튼">
        {canFire && (
          <button
            type="button"
            data-touch-control="true"
            className="mobile-touch-button col-span-2 h-14 whitespace-nowrap rounded-2xl border border-pink/40 bg-pink text-base font-bold text-black shadow-lg backdrop-blur-sm active:brightness-90"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onFire();
            }}
          >
            발사
          </button>
        )}
        {clinging ? (
          <>
            {button("e", "오르기", "h-12")}
            {button("q", "내려가기", "h-12")}
            {button(" ", "떼기", "col-span-2 h-12")}
          </>
        ) : (
          <>
            {canRun && button("shift", "달리기", "h-12")}
            {button(" ", "점프", canRun ? "h-12" : "col-span-2 h-12")}
          </>
        )}
      </div>

      {/* Middle bar: the occasional actions. */}
      <div className="mobile-touch-actions pointer-events-auto absolute bottom-3 flex gap-1.5">
        {canOpenDoor && (
          <button
            type="button"
            data-touch-control="true"
            aria-label="근처 문 열기 또는 닫기"
            className="mobile-touch-button h-10 whitespace-nowrap rounded-xl border border-lime/40 bg-black/65 px-2.5 text-[11px] font-semibold text-lime shadow-lg backdrop-blur-sm"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onOpenDoor();
            }}
          >
            문 열기/닫기
          </button>
        )}
        {canWatch && (
          <button
            type="button"
            data-touch-control="true"
            aria-pressed={watching}
            className={`mobile-touch-button h-10 whitespace-nowrap rounded-xl border border-white/15 px-2.5 text-[11px] font-semibold shadow-lg backdrop-blur-sm ${watching ? "bg-lime text-black" : "bg-black/65 text-white"}`}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onToggleWatch();
            }}
          >
            {watching ? "관전 종료" : "관전"}
          </button>
        )}
        {!watching && canPaint && (
          <button
            type="button"
            data-touch-control="true"
            aria-pressed={paintOpen}
            className={`mobile-touch-button h-10 whitespace-nowrap rounded-xl border border-white/15 px-2.5 text-[11px] font-semibold shadow-lg backdrop-blur-sm ${paintOpen ? "bg-lime text-black" : "bg-black/65 text-white"}`}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onTogglePaint();
            }}
          >
            페인트
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Stick is a real pose, not just "cling": picking it always flattens the body, and if an
 * axis-aligned wall is within reach the body also snaps onto it (E/Q climb, Space detach).
 * Picking it again lets go and stands up.
 */
function applyPosePick(session: Session, world: GameWorld, pose: Pose): boolean {
  const cur = ((session.me().get("pose") as Pose) || "stand") as Pose;
  if (isCubePose(cur) !== isCubePose(pose)) return false;
  // Poses with a wider footprint (lying, ball) are refused where they would not fit,
  // otherwise the body renders inside the wall or furniture next to it.
  if (pose !== "stick" && pose !== cur && !world.poseFits(pose)) return false;
  if (pose === "stick") {
    if (cur === "stick") {
      world.exitCling();
      session.me().set("pose", "stand", true);
      return true;
    }
    world.tryCling(cur);
    session.me().set("pose", "stick", true);
    return true;
  }
  world.exitCling();
  session.me().set("pose", pose, true);
  return true;
}

/** Human label for a 0‥1 roughness value (0 = mirror-like, 1 = chalky). */
function finishLabel(roughness: number) {
  if (roughness < 0.25) return "광택";
  if (roughness < 0.55) return "반광";
  if (roughness < 0.8) return "무광";
  return "거침";
}

function cyclePose(session: Session, world: GameWorld, dir: number) {
  const cur = (session.me().get("pose") as Pose) || "stand";
  const list = posesFor(myShape(session, session.getRoom()));
  const i = list.findIndex((p) => p.id === cur);
  const next = list[(i + dir + list.length) % list.length];
  applyPosePick(session, world, next.id);
}

/**
 * This player's body type: the lobby pick, if the host allows cubes. Hunters stay human (they hold
 * the gun), but only from the hide phase on: changing body during the roulette would give them away.
 */
function myShape(session: Session, room: RoomState): BodyShape {
  return room.allowCube !== false && session.me().get("shape") === "cube" && (room.phase === "prepare" || !isHunter(room, session.myId())) ? "cube" : "human";
}

function posesFor(shape: BodyShape) {
  return shape === "cube" ? CUBE_POSES : POSES;
}
