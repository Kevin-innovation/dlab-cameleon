/**
 * Shared-clock check: three real browser sessions in one Playroom room, two of them with
 * deliberately wrong device clocks (+4s and −3s). Every client must agree on the room clock
 * and on the phase countdown, before and after the host leaves.
 *
 *   NODE_PATH=$(npm root -g) node scripts/qa/clock.cjs [http://localhost:4881]
 */
const { chromium } = require("playwright");

const BASE = process.argv[2] || "http://localhost:4881";
const ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];
const TOLERANCE_MS = 150;
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " · " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(browser, nick, skewMs) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  // Shift this tab's device clock; performance.now stays honest like a real wrong wall clock.
  if (skewMs) await ctx.addInitScript((skew) => {
    const realNow = Date.now.bind(Date);
    Date.now = () => realNow() + skew;
  }, skewMs);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log(`[${nick}] pageerror ${e.message}`));
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.fill("#nickname", nick);
  await page.click("button:has-text('한국 서버 입장')");
  await page.waitForSelector("button:has-text('방 만들기')", { timeout: 40000 });
  return page;
}
const inLobby = (page) => page.waitForSelector("aside h2", { timeout: 40000 });
const joinByCode = async (page, code) => {
  await page.click("button:has-text('코드로 참가')");
  await page.fill("input[name=roomCode]", code);
  await page.click("form:has(input[name=roomCode]) button[type=submit]");
  await inLobby(page);
};
/** Room clock and countdown of each page, sampled together. */
const readClocks = (pages) => Promise.all(pages.map((p) => p.evaluate(() => {
  const s = window.__camelonSession;
  const now = s.serverNow();
  return { now, device: Date.now(), endsAt: s.getRoom().phaseEndsAt, phase: s.getRoom().phase };
})));
const spread = (values) => Math.max(...values) - Math.min(...values);

(async () => {
  const browser = await chromium.launch({ headless: true, args: ARGS });
  try {
    const a = await open(browser, "시계A", 0);
    await a.click("button:has-text('방 만들기')");
    await a.fill("input[name=roomName]", `CLK${Date.now().toString(36).slice(-4)}`);
    await a.click("form:has(input[name=roomName]) button[type=submit]");
    await inLobby(a);
    const code = (await a.$eval('button[title="초대 링크 복사"]', (e) => e.textContent.trim())).replace(/복사.*$/, "").trim();
    const b = await open(browser, "빠른B", 4000);
    await joinByCode(b, code);
    const c = await open(browser, "느린C", -3000);
    await joinByCode(c, code);
    await sleep(4000); // first clock sync (5 pings)

    let clocks = await readClocks([a, b, c]);
    check("device clocks really differ", spread(clocks.map((x) => x.device)) > 6000, clocks.map((x) => x.device - clocks[0].device).join(", "));
    check("room clocks agree in lobby", spread(clocks.map((x) => x.now)) < TOLERANCE_MS, `spread ${spread(clocks.map((x) => x.now))}ms`);

    for (const p of [a, b, c]) await p.click('aside button:has-text("준비")');
    await a.fill("input[name=prepareTime]", "3");
    await a.fill("input[name=hideTime]", "120");
    await a.waitForSelector("button:has-text('라운드 시작'):not([disabled])", { timeout: 20000 });
    await a.click("button:has-text('라운드 시작')");
    await c.waitForFunction(() => window.__camelonSession.getRoom().phase === "hide", null, { timeout: 30000 });
    await sleep(1000);
    clocks = await readClocks([a, b, c]);
    const left = clocks.map((x) => x.endsAt - x.now);
    check("hide countdown agrees on every client", spread(left) < TOLERANCE_MS, left.map((ms) => (ms / 1000).toFixed(2)).join(" / "));
    // HUD seconds tick on 500ms buckets of the room clock; sample all tabs together.
    const hud = await Promise.all([a, b, c].map((p) => p.evaluate(() => document.querySelector(".text-3xl.tabular-nums")?.textContent?.trim() ?? "")));
    check("HUD timers show the same value", new Set(hud).size === 1 && hud[0] !== "", hud.join(" / "));

    // Host leaves: whoever is promoted keeps the same timeline.
    await a.evaluate(() => window.__camelonSession.leave());
    await sleep(7000);
    const hosts = await Promise.all([b, c].map((p) => p.evaluate(() => window.__camelonSession.isHost())));
    check("a guest became host", hosts.some(Boolean), `B:${hosts[0]} C:${hosts[1]}`);
    clocks = await readClocks([b, c]);
    check("room clocks agree after host change", spread(clocks.map((x) => x.now)) < TOLERANCE_MS, `spread ${spread(clocks.map((x) => x.now))}ms`);
    const after = clocks.map((x) => x.endsAt - x.now);
    check("countdown agrees after host change", spread(after) < TOLERANCE_MS, `${clocks[0].phase} ${after.map((ms) => (ms / 1000).toFixed(2)).join(" / ")}`);
    if (clocks[0].phase === "hide") {
      const expected = left[0] - 7000 - 1000;
      check("countdown continued without a jump", Math.abs(after[0] - expected) < 2500, `${(after[0] / 1000).toFixed(1)}s vs ~${(expected / 1000).toFixed(1)}s`);
    }
    for (const p of [b, c]) await p.evaluate(() => window.__camelonSession?.leave()).catch(() => {});
  } catch (err) {
    check("script", false, err.message.slice(0, 200));
  }
  await browser.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n=== clock: ${results.length - failed}/${results.length} passed ===`);
  process.exit(failed ? 1 : 0);
})();
