import { test, expect, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { MAX_GAME_SCORE, SCORING, type Game, type GuessResponse, type TodayResponse } from "@maptap/shared";
import { BONUS_MAX, legendText, roundBreakdown } from "../apps/web/src/app/bonus-tiers.ts";
import { countdown } from "../apps/web/src/app/countdown.ts";

// One game a day, in a real browser against a real api with the default limit. Runs under playwright.daily.config.ts.
test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.daily, "needs the api with the default daily limit: run with -c e2e/playwright.daily.config.ts");
});

type Point = { x: number; y: number };
const fmt = (n: number) => n.toLocaleString("en");
const earnedTiers = (r: Game["completed"][number]) => roundBreakdown(r).bonuses.filter((b) => b.earned);

// ---- api seeding -----------------------------------------------------------------------------------------------

async function call<T>(request: APIRequestContext, method: "GET" | "POST", path: string, token: string | null, body?: unknown) {
  const res = await request.fetch(`/api${path}`, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    data: body,
  });
  return { status: res.status(), json: (await res.json()) as T };
}

async function ok<T>(request: APIRequestContext, method: "GET" | "POST", path: string, token: string | null, body?: unknown): Promise<T> {
  const res = await call<T>(request, method, path, token, body);
  expect(res.status, `${method} ${path}`).toBeLessThan(300);
  return res.json;
}

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

/** A new group with a new account. Pass a token to add the group to that account. */
async function newGroup(request: APIRequestContext, label: string, token: string | null = null) {
  const entered = await ok<{ token?: string; membership: { group: { id: string; name: string } } }>(request, "POST", "/groups", token, {
    groupName: unique(label),
    groupPassword: "daily-pass",
    displayName: "Daily",
  });
  return { token: (entered.token ?? token)!, groupId: entered.membership.group.id, groupName: entered.membership.group.name };
}

/** Starts today's game through the api and guesses `rounds` of it at a fixed point. */
async function playRounds(request: APIRequestContext, token: string, groupId: string, rounds: number): Promise<Game> {
  let game = await ok<Game>(request, "POST", `/groups/${groupId}/games`, token);
  for (let i = 0; i < rounds; i++) {
    game = (await ok<GuessResponse>(request, "POST", `/groups/${groupId}/games/${game.id}/guesses`, token, { roundIndex: i, guess: { lat: 10, lng: 10 } })).game;
  }
  return game;
}

const today = (request: APIRequestContext, token: string, groupId: string) => ok<TodayResponse>(request, "GET", `/groups/${groupId}/today`, token);

async function signedInPage(browser: Browser, token: string, groupId: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(
    ([t, g]) => {
      localStorage.setItem("maptap.token", t);
      localStorage.setItem("maptap.group", g);
    },
    [token, groupId],
  );
  const page = await context.newPage();
  await page.goto("/");
  return page;
}

// ---- globe input -----------------------------------------------------------------------------------------------

/** The globe point that faces the camera closest to the middle of the open globe area, clear of the HUD and the bottom bar. */
async function visibleSpot(page: Page): Promise<Point> {
  const spot = await page.evaluate(() => {
    const target = { x: innerWidth / 2, y: innerHeight * 0.45 };
    let best: { x: number; y: number } | null = null;
    for (let lat = -60; lat <= 60; lat += 5) {
      for (let lng = -180; lng < 180; lng += 5) {
        const p = window.__maptap!.latLngToScreen(lat, lng);
        if (!p || p.y < innerHeight * 0.2 || p.y > innerHeight * 0.7) continue;
        if (!best || Math.hypot(p.x - target.x, p.y - target.y) < Math.hypot(best.x - target.x, best.y - target.y)) best = p;
      }
    }
    return best;
  });
  if (!spot) throw new Error("no globe point faces the camera");
  return spot;
}

/** A mouse press held past the 450 ms threshold, through CDP like the globe specs. */
async function hold(page: Page, p: Point) {
  const cdp = await page.context().newCDPSession(page);
  const mouse = (type: string, buttons: number) => cdp.send("Input.dispatchMouseEvent", { type, ...p, button: "left", buttons, clickCount: 1 });
  await mouse("mouseMoved", 0);
  await mouse("mousePressed", 1);
  await page.waitForTimeout(800);
  await mouse("mouseReleased", 0);
  await cdp.detach();
}

async function placePin(page: Page) {
  const lockIn = page.getByRole("button", { name: "Lock in guess" });
  for (let attempt = 0; attempt < 3; attempt++) {
    await hold(page, await visibleSpot(page));
    if (await lockIn.isVisible()) return;
    await page.waitForTimeout(500);
  }
  await expect(lockIn).toBeVisible();
}

// ---- the played state ------------------------------------------------------------------------------------------

const START = "Play today's five cities";

/** Today's result as the screen: the total, five rows, a countdown that matches `nextAt`, and no way to start a game. */
async function expectPlayed(page: Page, game: Game, nextAt: string) {
  const sheet = page.getByRole("region", { name: "Today's game" });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator(".summary-number")).toHaveText(fmt(game.score));
  await expect(sheet).toContainText(`of ${fmt(MAX_GAME_SCORE)} points`);
  await expect(sheet.locator(".row")).toHaveCount(SCORING.roundsPerGame);
  await expect(sheet.locator(".bonus-mark[data-earned]")).toHaveText(game.completed.flatMap((r) => earnedTiers(r).map((b) => `+${fmt(b.points)}`)));
  const before = countdown(Date.now(), nextAt).left;
  const shown = await sheet.locator(".next-game-left").textContent();
  const after = countdown(Date.now(), nextAt).left;
  expect([before, after]).toContain(shown);
  await expect(sheet.locator(".next-game-when")).toHaveText(/^(Today|Tomorrow) at \d\d:\d\d$/);
  await expect(sheet.getByRole("button", { name: "See the board" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "See your stats" })).toBeVisible();
  await expect(page.getByRole("button", { name: START })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Lock in guess" })).toHaveCount(0);
  await expect(page.getByText("Hold on the globe to place your guess")).toHaveCount(0);
}

// ---- specs -----------------------------------------------------------------------------------------------------

test("a new group starts today's game, plays five cities, and sees today's result with a countdown from then on", async ({ page, browser, request }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const guesses: GuessResponse[] = [];
  page.on("response", async (res) => {
    if (res.request().method() === "POST" && /\/guesses$/.test(res.url()) && res.ok()) guesses.push((await res.json()) as GuessResponse);
  });

  const groupName = unique("Daily");
  await page.goto("/");
  await page.getByRole("button", { name: "Create a group" }).click();
  await page.getByLabel("Group name").fill(groupName);
  await page.getByLabel("Group password").fill("daily-pass");
  await page.getByLabel("Your name in this group").fill("Daily");
  await page.locator("form").getByRole("button", { name: "Create a group" }).click();

  // The start state: one action and one line of rules, no city yet.
  const start = page.getByRole("button", { name: START });
  await expect(start).toBeVisible();
  await expect(page.locator(".start-rules")).toHaveText(
    `Five cities, one game a day. Up to ${fmt(SCORING.distanceMax + BONUS_MAX)} points a city: ${fmt(SCORING.distanceMax)} for distance, ${fmt(BONUS_MAX)} for country, state and county. ${fmt(MAX_GAME_SCORE)} a game.`,
  );
  await expect(page.locator(".city")).toHaveText(groupName);
  await page.waitForFunction(() => window.__maptap?.ready === true);
  await start.click();

  for (let round = 1; round <= SCORING.roundsPerGame; round++) {
    await expect(page.locator('.marker[data-kind="current"]')).toHaveText(String(round));
    await page.waitForTimeout(1200); // let the camera settle after the previous round's pull back
    await placePin(page);
    await page.getByRole("button", { name: "Lock in guess" }).click();
    const sheet = page.locator(".result-sheet");
    await expect(sheet).toBeVisible();
    await expect.poll(() => guesses.length).toBe(round);

    // The numbers on screen are the api's numbers.
    const { result, game } = guesses[round - 1]!;
    expect(result.score).toBe(result.distanceScore + result.countryBonus + result.stateBonus + result.countyBonus);
    await expect(sheet.locator(".bar-legend")).toHaveText(legendText(result));
    const { bonuses } = roundBreakdown(result);
    await expect(sheet.locator(".scorebar-bonus")).toHaveText(bonuses.map((b) => (b.earned ? `+${fmt(b.points)}` : "")));
    await expect(sheet.locator(".scorebar-bonus[data-earned]")).toHaveCount(bonuses.filter((b) => b.earned).length);
    // One place row per tier, the city's place first, marked found or missed.
    await expect(sheet.locator(".place-label")).toHaveText(["Country", "State", "County"]);
    await expect(sheet.locator(".place-truth").first()).toHaveText(result.country);
    await expect(sheet.locator(".place[data-earned]")).toHaveCount(bonuses.filter((b) => b.earned).length);
    await expect(page.locator(".running-score")).toHaveText(fmt(game.score));
    await page.getByRole("button", { name: round === SCORING.roundsPerGame ? "See your game" : "Next city" }).click();
  }

  const finished = guesses.at(-1)!.game;
  expect(finished.status).toBe("finished");
  const summary = page.getByRole("region", { name: "Your game" });
  await expect(summary.locator(".summary-number")).toHaveText(fmt(finished.score));
  const rows = summary.locator(".row");
  await expect(rows).toHaveCount(SCORING.roundsPerGame);
  for (const [i, r] of finished.completed.entries()) {
    await expect(rows.nth(i).locator(".row-name")).toHaveText(r.city);
    await expect(rows.nth(i).locator(".row-num.strong")).toContainText(fmt(r.score));
    await expect(rows.nth(i).locator(".bonus-mark[data-earned]")).toHaveText(earnedTiers(r).map((b) => `+${fmt(b.points)}`));
    await expect(rows.nth(i).locator(".bonus-mark:not([data-earned])")).toHaveText(Array(3 - earnedTiers(r).length).fill(""));
  }
  await expect(summary.locator(".next-game-left")).toBeVisible();
  await expect(page.getByRole("button", { name: START })).toHaveCount(0);

  // The server holds the line too.
  const token = (await page.evaluate(() => localStorage.getItem("maptap.token")))!;
  const groupId = (await page.evaluate(() => localStorage.getItem("maptap.group")))!;
  const refused = await call<{ error: { code: string } }>(request, "POST", `/groups/${groupId}/games`, token);
  expect(refused.status).toBe(409);
  expect(refused.json.error.code).toBe("already_played_today");

  const day = await today(request, token, groupId);
  if (day.status !== "played") throw new Error(`expected played, got ${day.status}`);
  expect(day.game.score).toBe(finished.score);

  // Leaving the summary and coming back shows the played state.
  await summary.getByRole("button", { name: "See the board" }).click();
  await expect(page.locator('.board-rows .row[aria-current="true"] .row-value')).toHaveText(fmt(finished.score));
  await page.getByRole("link", { name: "Play" }).click();
  await expectPlayed(page, finished, day.nextAt);

  // A reload opens on the played state.
  await page.reload();
  await expectPlayed(page, finished, day.nextAt);

  // Another device on the same account sees the same.
  const other = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const second = await other.newPage();
  await second.goto(`/#/join/${token}`);
  await expectPlayed(second, finished, day.nextAt);
  await other.close();

  expect(errors).toEqual([]);
});

test("a game left unfinished on one device resumes at the same round on another", async ({ browser, request }) => {
  const { token, groupId } = await newGroup(request, "Resume");
  const game = await playRounds(request, token, groupId, 2);
  if (game.status !== "in_progress") throw new Error("expected a game in progress");

  const a = await signedInPage(browser, token, groupId);
  await expect(a.locator('.marker[data-kind="current"]')).toHaveText("3");
  await expect(a.locator(".city")).toHaveText(game.current.city);
  await expect(a.getByRole("button", { name: START })).toHaveCount(0);

  const otherDevice = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const b = await otherDevice.newPage();
  await b.goto(`/#/join/${token}`);
  await expect(b.locator('.marker[data-kind="current"]')).toHaveText("3");
  await expect(b.locator(".city")).toHaveText(game.current.city);
  await expect(b.locator(".running-score")).toHaveText(fmt(game.score));
  await otherDevice.close();
  await a.context().close();
});

test("a round answered on another device shows the next round with one clear line", async ({ browser, request }) => {
  const { token, groupId } = await newGroup(request, "Conflict");
  const game = await playRounds(request, token, groupId, 1);

  const page = await signedInPage(browser, token, groupId);
  await expect(page.locator('.marker[data-kind="current"]')).toHaveText("2");
  await page.waitForFunction(() => window.__maptap?.ready === true);
  await page.waitForTimeout(1200);
  await placePin(page);

  // The other device answers round two first.
  await ok(request, "POST", `/groups/${groupId}/games/${game.id}/guesses`, token, { roundIndex: 1, guess: { lat: 10, lng: 10 } });
  await page.getByRole("button", { name: "Lock in guess" }).click();

  await expect(page.getByText("This round was already answered on another device.")).toBeVisible();
  await expect(page.locator('.marker[data-kind="current"]')).toHaveText("3");
  await expect(page.locator(".result-sheet")).toHaveCount(0);
  await page.context().close();
});

test("each group has its own day: switching groups asks again", async ({ browser, request }) => {
  const first = await newGroup(request, "Played");
  const played = await playRounds(request, first.token, first.groupId, SCORING.roundsPerGame);
  const second = await newGroup(request, "Fresh", first.token);

  const page = await signedInPage(browser, first.token, first.groupId);
  const day = await today(request, first.token, first.groupId);
  if (day.status !== "played") throw new Error("expected played");
  await expectPlayed(page, played, day.nextAt);

  await page.getByRole("link", { name: "You" }).click();
  await page.getByRole("button", { name: new RegExp(second.groupName) }).click();
  await page.getByRole("link", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: START })).toBeVisible();
  await expect(page.locator(".city")).toHaveText(second.groupName);

  await page.getByRole("link", { name: "You" }).click();
  await page.getByRole("button", { name: new RegExp(first.groupName) }).click();
  await page.getByRole("link", { name: "Play" }).click();
  await expectPlayed(page, played, day.nextAt);
  await page.context().close();
});

test("when the countdown reaches zero the start state comes back", async ({ browser, request }) => {
  const { token, groupId } = await newGroup(request, "Rollover");
  await playRounds(request, token, groupId, SCORING.roundsPerGame);
  const real = await today(request, token, groupId);
  if (real.status !== "played") throw new Error("expected played");

  // The server's day cannot be moved from here, so its answer is: today played, the next game in a few seconds.
  // Once that moment has passed the server answers that today is available again.
  const nextAt = new Date(Date.now() + 6_000).toISOString();
  let calls = 0;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(
    ([t, g]) => {
      localStorage.setItem("maptap.token", t);
      localStorage.setItem("maptap.group", g);
    },
    [token, groupId],
  );
  await context.route(`**/api/groups/${groupId}/today`, (route) => {
    calls++;
    const body: TodayResponse = Date.now() < Date.parse(nextAt) ? { ...real, nextAt } : { status: "available" };
    return route.fulfill({ json: body });
  });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page.locator(".next-game-left")).toHaveText("1 min");
  await expect(page.locator(".next-game-line")).toHaveText("The next game is open.", { timeout: 10_000 });
  await expect(page.getByRole("button", { name: START })).toBeVisible({ timeout: 10_000 });
  // One load, one recheck after the rollover (two loads in a dev build, where React runs effects twice): no polling loop.
  expect(calls).toBeLessThanOrEqual(3);
  await context.close();
});
