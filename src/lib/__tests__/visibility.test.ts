import { expect, it } from "vitest";
import { canSee } from "../engine/world";
import { emptyRoom } from "../round";
import type { PlayerSnap, RoomState } from "../types";

const p = (id: string) => ({ id }) as PlayerSnap;

it("never shows hiders each other's spots before or during the hunt", () => {
  for (const mode of ["normal", "infection", "twin"] as const) {
    const room: RoomState = { ...emptyRoom(), mode, round: 1, participantIds: ["h", "a", "b"], hunterIds: ["h"] };
    for (const phase of ["hide", "hunt"] as const) {
      expect(canSee({ ...room, phase }, p("a"), p("b")), `${mode} ${phase}`).toBe(false);
      expect(canSee({ ...room, phase }, p("a"), p("a"))).toBe(true);
    }
    expect(canSee({ ...room, phase: "hide" }, p("a"), p("h"))).toBe(false);
    expect(canSee({ ...room, phase: "hunt" }, p("a"), p("h"))).toBe(true);
    expect(canSee({ ...room, phase: "hide" }, p("a"), p("copy:b"))).toBe(false);
    expect(canSee({ ...room, phase: "lobby" }, p("a"), p("b"))).toBe(true);
    expect(canSee({ ...room, phase: "reveal" }, p("a"), p("b"))).toBe(true);
  }
});
