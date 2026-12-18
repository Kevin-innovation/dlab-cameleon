/**
 * Online play-through with four real browser sessions on one Playroom room: create → join by
 * code → join from the list → kick → round with a late joiner → host leaves → succession →
 * everyone leaves. Needs the dev server (with KV env) and a global playwright:
 *
 *   NODE_PATH=$(npm root -g) node scripts/qa/online.cjs [http://localhost:4881]
 */
const { chromium } = require("playwright");

const BASE = process.argv[2] || "http://localhost:4881";
const ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " · " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(browser, nick) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log(`[${nick}] pageerror ${e.message}`));
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.fill("#nickname", nick);
  await page.click("button:has-text('한국 서버 입장')");
  await page.waitForSelector("button:has-text('방 만들기')", { timeout: 40000 });
  return page;
}
const inLobby = (page) => page.waitForSelector("aside h2", { timeout: 40000 });
const names = (page) => page.$$eval('aside ul[aria-label="참가자"] li', (els) => els.map((e) => e.textContent.replace(/\s+/g, " ").trim()));
const joinByCode = async (page, code) => {
  await page.click("button:has-text('코드로 참가')");
  await page.fill("input[name=roomCode]", code);
  await page.click("form:has(input[name=roomCode]) button[type=submit]");
  await inLobby(page);
};

(async () => {
  const browser = await chromium.launch({ headless: true, args: ARGS });
  const roomName = `QA${Date.now().toString(36).slice(-4)}`;
  try {
    // 1. Host creates a 4-player room.
    const a = await open(browser, "방장A");
    await a.click("button:has-text('방 만들기')");
    await a.fill("input[name=roomName]", roomName);
    await a.click('[role=radiogroup] [role=radio]:has-text("4")');
    await a.click("form:has(input[name=roomName]) button[type=submit]");
    await inLobby(a);
    const code = (await a.$eval('button[title="초대 링크 복사"]', (e) => e.textContent.trim())).replace(/복사.*$/, "").trim();
    check("host created room", /^[A-Z0-9]{8}$/.test(code), roomName);

    // 2. Guest joins by code; both see two names, guest sees the crown on the host.
    const b = await open(browser, "손님B");
    await joinByCode(b, code);
    await sleep(2500);
    const bNames = await names(b);
    check("guest sees host + self", bNames.length === 2 && bNames.some((n) => n.includes("방장A")) && bNames.some((n) => n.includes("손님B")), bNames.join(" | "));
    check("guest sees crown on host", bNames.some((n) => n.includes("👑") && n.includes("방장A")));
    check("host sees 2/4", (await names(a)).length === 2);
    // Only the host gets rule steppers and kick buttons; the guest reads a summary.
    check("guest sees read-only rules summary", !!(await b.$("aside dl")) && !(await b.$('aside button[aria-label="수색 시간 늘리기"]')));
    check("kick button only for host", !!(await a.$('button[aria-label="손님B 강퇴"]')) && !(await b.$('button[aria-label$="강퇴"]')));

    // Both players request the same closed door before the update reaches the other tab.
    const door = await a.evaluate(() => window.__camelonWorld.map.doors[0]);
    const pair = [a, b];
    await Promise.all(pair.map((page) => page.evaluate((d) => {
      window.__camelonWorld.setLocal(d.x + Number(d.along === "z"), d.z + Number(d.along === "x"), 0);
    }, door)));
    await a.waitForFunction((d) => window.__camelonSession.players().every((p) =>
      Math.hypot(p.get("x") - d.x, p.get("z") - d.z) < 2), door);
    await Promise.all(pair.map((page) => page.evaluate((id) => window.__camelonSession.callDoor(id), door.id)));
    await sleep(1500);
    const states = await Promise.all(pair.map((page) => page.evaluate((id) => window.__camelonSession.getRoom().doors[id], door.id)));
    check("simultaneous open leaves door open on both clients", states.every(Boolean));

    // 3. Third player joins from the room list.
    const c = await open(browser, "손님C");
    await c.waitForSelector(`text=${roomName}`, { timeout: 30000 });
    await c.click(`article:has-text("${roomName}") button:has-text("입장")`);
    await a.waitForFunction(() => document.querySelectorAll('aside ul[aria-label="참가자"] li').length === 3, null, { timeout: 40000 }).catch(() => {});
    check("list join → 3 players", (await names(a)).length === 3, (await names(a)).join(" | "));

    // 4. Host kicks C; C lands on home with the kick notice.
    a.once("dialog", (d) => d.accept());
    await a.click('button[aria-label="손님C 강퇴"]');
    await c.waitForSelector("text=방장이 당신을 방에서 내보냈습니다", { timeout: 20000 }).then(() => check("kicked guest sees notice", true)).catch(() => check("kicked guest sees notice", false));
    await sleep(1500);
    check("host list drops kicked guest", (await names(a)).length === 2);

    // 5. Round with a late joiner: D enters during hide and must spectate.
    for (const p of [a, b]) await p.click('aside button:has-text("준비")');
    // Rule steppers (P5): walk hide/hunt down to their minimum through the real buttons.
    for (const label of ["위장 시간", "수색 시간"]) {
      const minus = `aside button[aria-label="${label} 줄이기"]`;
      while (await a.$(`${minus}:not([disabled])`)) await a.click(minus);
    }
    await a.evaluate(() => window.__camelonSession.patchRoom({ prepareTime: 3 }));
    await sleep(800);
    const timing = await b.evaluate(() => { const r = window.__camelonSession.getRoom(); return [r.prepareTime, r.hideTime, r.huntTime]; });
    check("stepper settings reach the guest", timing.join() === "3,30,60", timing.join());
    await a.waitForSelector("button:has-text('라운드 시작'):not([disabled])", { timeout: 20000 });
    await a.click("button:has-text('라운드 시작')");
    await b.waitForFunction(() => window.__camelonSession.getRoom().phase === "hide");
    const guest = await b.evaluate(() => {
      const s = window.__camelonSession;
      window.__camelonWorld.setLocal(10, 9, 1);
      s.me().set("fill", "#ff1122", true);
      s.me().set("pose", "sit", true);
      return s.myId();
    });
    await a.waitForFunction((id) => window.__camelonSession.players().find((p) => p.id === id)?.get("x") === 10, guest);
    await b.reload({ waitUntil: "domcontentloaded" });
    await b.waitForFunction(() => window.__camelonWorld && window.__camelonSession?.getRoom().phase === "hide");
    await sleep(1200);
    check("reconnected player keeps identity, position and disguise", await b.evaluate((id) => {
      const s = window.__camelonSession;
      const me = s.me();
      return s.myId() === id && s.getRoom().participantIds.includes(id) && me.get("x") === 10 &&
        me.get("z") === 9 && me.get("pose") === "sit" && me.get("fill") === "#ff1122";
    }, guest));
    const d = await open(browser, "늦은D");
    await d.click("button:has-text('코드로 참가')");
    await d.fill("input[name=roomCode]", code);
    await d.click("form:has(input[name=roomCode]) button[type=submit]");
    const spectating = await d.waitForSelector("text=관전 중", { timeout: 30000 }).then(() => true).catch(() => false);
    check("late joiner spectates", spectating);
    const hunting = await b.waitForSelector("text=수색 중", { timeout: 40000 }).then(() => true).catch(() => false);
    check("guest reaches hunt phase", hunting);
    // A shot at nothing stuns the hunter (P1 miss stun), synced to the other client.
    const hunterPage = await a.evaluate(() => window.__camelonSession.getRoom().hunterIds.includes(window.__camelonSession.myId())) ? a : b;
    const hunterId = await hunterPage.evaluate(() => window.__camelonSession.myId());
    await hunterPage.evaluate(() => window.__camelonSession.callShot("", undefined, 1));
    const otherPage = hunterPage === a ? b : a;
    const stunned = await otherPage.waitForFunction((id) => {
      const s = window.__camelonSession; return (s.getRoom().stuns?.[id] ?? 0) > s.serverNow();
    }, hunterId, { timeout: 8000 }).then(() => true).catch(() => false);
    check("missed shot stuns the hunter on both clients", stunned);

    // 6. Host leaves mid-round: the room survives and someone else becomes host.
    await a.evaluate(() => window.__camelonSession?.leave());
    await sleep(6000);
    // Mid-round there is no lobby list, so ask the sessions directly (dev handle).
    const bHost = await b.evaluate(() => window.__camelonSession?.isHost() ?? null);
    const dHost = await d.evaluate(() => window.__camelonSession?.isHost() ?? null);
    const hostName = await b.evaluate(() => window.__camelonSession?.getRoom().hostName ?? "");
    check("host succession after host leaves", bHost === true || dHost === true, `B:${bHost} D:${dHost} hostName:${hostName}`);
    // Only B played the round. D is spectating, so either the last hunter or the last hider left.
    const afterExit = await b.evaluate(() => window.__camelonSession.getRoom());
    check("round ends when one team leaves", ["reveal", "result"].includes(afterExit.phase)
      && afterExit.winner === (afterExit.hunterIds.includes(guest) ? "hunters" : "hiders"), afterExit.phase);

    // 7. Everyone leaves; the listing disappears.
    for (const p of [b, d]) await p.evaluate(() => window.__camelonSession?.leave()).catch(() => {});
    await sleep(3000);
    const e = await open(browser, "확인E");
    await sleep(6000);
    const listed = await e.$(`text=${roomName}`);
    check("listing removed after last player leaves", !listed);
  } catch (err) {
    check("script", false, err.message.slice(0, 200));
    if (process.env.QA_SHOTS) {
      for (const [i, pg] of browser.contexts().flatMap((c) => c.pages()).entries()) await pg.screenshot({ path: `${process.env.QA_SHOTS}/fail-${i}.png` }).catch(() => {});
    }
  }
  await browser.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n=== online: ${results.length - failed}/${results.length} passed ===`);
  process.exit(failed ? 1 : 0);
})();
