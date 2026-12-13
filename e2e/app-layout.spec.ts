import { test, expect, type Page, type APIRequestContext } from "@playwright/test";

// Short and sideways phones: the primary action of the result sheet and the game summary must be on screen and
// tappable, never under the tab bar. Runs under playwright.app.config.ts (it needs the api), on the phone project.
test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.app, "needs the api: run with -c e2e/playwright.app.config.ts");
  test.skip(!info.project.use.hasTouch, "phone layouts only");
});

type Point = { x: number; y: number };

async function api<T>(request: APIRequestContext, path: string, token: string | null, body?: unknown): Promise<T> {
  const res = await request.post(`/api${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    data: body,
  });
  expect(res.ok(), `${path} ${res.status()}`).toBe(true);
  return res.json() as Promise<T>;
}

type Game = { id: string; status: string; current: { index: number } };

/** A new group with one player who has already guessed rounds one to four, so the page opens on round five. */
async function playerOnLastRound(request: APIRequestContext, name: string) {
  const entered = await api<{ token: string; membership: { group: { id: string } } }>(request, "/groups", null, {
    groupName: name,
    groupPassword: "layout-pass",
    displayName: "Short",
  });
  const groupId = entered.membership.group.id;
  let game = await api<Game>(request, `/groups/${groupId}/games`, entered.token);
  for (let i = 0; i < 4; i++) {
    const res = await api<{ game: Game }>(request, `/groups/${groupId}/games/${game.id}/guesses`, entered.token, {
      roundIndex: i,
      guess: { lat: 10, lng: 10 },
    });
    game = res.game;
  }
  return { token: entered.token, groupId };
}

/** The globe point facing the camera nearest the middle of the screen, clear of the HUD and the bottom bar. */
async function visibleSpot(page: Page): Promise<Point> {
  const spot = await page.evaluate(() => {
    const target = { x: innerWidth / 2, y: innerHeight * 0.45 };
    let best: { x: number; y: number } | null = null;
    // Up to 75 degrees: the bonus round looks at Norway, close in.
    for (let lat = -75; lat <= 75; lat += 2.5) {
      for (let lng = -180; lng < 180; lng += 2.5) {
        const p = window.__maptap!.latLngToScreen(lat, lng);
        if (!p || p.y < innerHeight * 0.25 || p.y > innerHeight * 0.65) continue;
        if (!best || Math.hypot(p.x - target.x, p.y - target.y) < Math.hypot(best.x - target.x, best.y - target.y)) best = p;
      }
    }
    return best;
  });
  if (!spot) throw new Error("no globe point faces the camera");
  return spot;
}

/** A touch held past the 450 ms threshold, through CDP so the press is not delayed by slow software frames. */
async function hold(page: Page, p: Point) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
  await page.waitForTimeout(800);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

/** Where the button sits: fully inside the viewport, above the tab bar, and the topmost element at its center. */
function reach(page: Page, name: string) {
  return page.getByRole("button", { name }).evaluate((el) => {
    const b = el.getBoundingClientRect();
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    const tabbar = document.querySelector(".tabbar")!.getBoundingClientRect();
    return {
      insideViewport: b.top >= 0 && b.left >= 0 && b.bottom <= innerHeight && b.right <= innerWidth,
      aboveTabbar: b.bottom <= tabbar.top,
      notCovered: hit !== null && (hit === el || el.contains(hit)),
    };
  });
}

const reachable = { insideViewport: true, aboveTabbar: true, notCovered: true };

/** Once the sheet has slid up: a fixed wait is not enough when software WebGL keeps the CPU busy and the slide starts late. */
async function settled(page: Page, sheet: string, wait = 0) {
  await page.locator(sheet).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await page.waitForTimeout(wait);
}

/** Place rows of the result sheet that show in full above its pinned button, without scrolling the sheet. */
function placesInView(page: Page) {
  return page.locator(".result-sheet").evaluate((sheet) => {
    const actions = sheet.querySelector(".sheet-actions")!.getBoundingClientRect();
    const top = sheet.getBoundingClientRect().top;
    return [...sheet.querySelectorAll(".place")].filter((row) => {
      const b = row.getBoundingClientRect();
      return b.top >= top && b.bottom <= actions.top + 1;
    }).length;
  });
}

// The three place rows (country, state, county) fit above the button, except on the shortest phone, where the
// last one scrolls up from under it.
for (const { places, ...viewport } of [
  { width: 360, height: 640, places: 3 },
  { width: 320, height: 568, places: 2 },
  { width: 844, height: 390, places: 3 },
]) {
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test("the result and summary buttons are on screen and tappable", async ({ page, request }) => {
      const { token, groupId } = await playerOnLastRound(request, `Layout ${viewport.width}x${viewport.height} ${Date.now().toString(36)}`);
      await page.addInitScript(
        ([t, g]) => {
          localStorage.setItem("maptap.token", t);
          localStorage.setItem("maptap.group", g);
        },
        [token, groupId],
      );
      await page.goto("/");
      await expect(page.locator('.marker[data-kind="current"]')).toHaveText("5");
      await page.waitForFunction(() => window.__maptap?.ready === true);
      await page.waitForTimeout(1200);

      const lockIn = page.getByRole("button", { name: "Lock in guess" });
      for (let attempt = 0; attempt < 3 && !(await lockIn.isVisible()); attempt++) {
        await hold(page, await visibleSpot(page));
        await page.waitForTimeout(300);
      }
      await lockIn.click();

      await expect(page.locator(".result-sheet")).toContainText("km away");
      await settled(page, ".result-sheet");
      expect(await reach(page, "See your game")).toEqual(reachable);
      expect(await placesInView(page)).toBeGreaterThanOrEqual(places);
      await page.getByRole("button", { name: "See your game" }).click();

      await expect(page.locator(".summary-sheet .row")).toHaveCount(5);
      await expect(page.getByRole("button", { name: "Play bonus round" })).toBeVisible();
      await settled(page, ".summary-sheet");
      // While the bonus round can be played it takes the place of "See your stats" in the pinned actions.
      expect(await reach(page, "Play bonus round")).toEqual(reachable);
      expect(await reach(page, "See the board")).toEqual(reachable);
    });
  });
}

// The others' scores are the moment after a guess: the headline and every name show without scrolling the sheet,
// above its pinned button, on the city result and on the Norway bonus result. Long names and a long group name too.
const OTHERS = ["Ada", "Bartholomew Featherstone", "Cara", "Dagny Wolfeschlegelstein", "Eve", "Finnegan O'Shaughnessy", "Gus"];

type Guessed = { result: { truth: { lat: number; lng: number } }; game: Game };

/** Others who have played the group's five cities and its bonus round, each at their own distance from the answers. */
async function othersPlayed(request: APIRequestContext, groupName: string, count: number) {
  let truths: { lat: number; lng: number }[] | null = null;
  let bonusTruth: { lat: number; lng: number } | null = null;
  for (let p = 0; p < count; p++) {
    const joined = await api<{ token: string; membership: { group: { id: string } } }>(request, "/groups/join", null, {
      groupName,
      groupPassword: "layout-pass",
      displayName: OTHERS[p]!,
    });
    const groupId = joined.membership.group.id;
    // The first player guesses far off and learns the answers. The rest guess near them, each a little further away.
    const near = (t: { lat: number; lng: number } | undefined) => (t ? { lat: t.lat + 0.15 * p * p, lng: t.lng + 0.2 * p } : { lat: 10, lng: 10 });
    const game = await api<Game>(request, `/groups/${groupId}/games`, joined.token);
    const seen: { lat: number; lng: number }[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await api<Guessed>(request, `/groups/${groupId}/games/${game.id}/guesses`, joined.token, { roundIndex: i, guess: near(truths?.[i]) });
      seen.push(res.result.truth);
    }
    truths ??= seen;
    const round = await api<{ id: string }>(request, `/groups/${groupId}/bonus`, joined.token);
    const bonus = await api<Guessed>(request, `/groups/${groupId}/bonus/${round.id}/guesses`, joined.token, {
      guess: bonusTruth ? { lat: bonusTruth.lat + 0.05 * p, lng: bonusTruth.lng + 0.1 * p } : { lat: 61, lng: 9 },
    });
    bonusTruth ??= bonus.result.truth;
  }
}

/** The others' block of a result sheet: fully inside the viewport and above the pinned button, with the sheet unscrolled. */
function peersInView(page: Page, sheet: string) {
  return page.locator(sheet).evaluate((el) => {
    const actions = el.querySelector(".sheet-actions")!.getBoundingClientRect();
    const top = el.getBoundingClientRect().top;
    const inView = (b: DOMRect) => b.top >= top && b.top >= 0 && b.bottom <= actions.top + 1 && b.left >= 0 && b.right <= innerWidth + 1;
    const headline = el.querySelector(".peers-headline");
    const list = el.querySelector(".peer-list");
    return {
      scrolled: el.scrollTop,
      headline: headline !== null && inView(headline.getBoundingClientRect()),
      names: list !== null && inView(list.getBoundingClientRect()),
    };
  });
}

const peersShown = { scrolled: 0, headline: true, names: true };

/** On wide screens the tabs are a rail on the left, so there is no tab bar to stay above. */
async function reachOnAnyWidth(page: Page, name: string, width: number) {
  const r = await reach(page, name);
  return width >= 900 ? { ...r, aboveTabbar: true } : r;
}

for (const { others, groupName, ...viewport } of [
  { width: 360, height: 640, others: 6, groupName: "Fjellklatrerne fra Vestlandet" },
  { width: 390, height: 844, others: 4, groupName: "Fjell" },
  { width: 1440, height: 900, others: 6, groupName: "Fjellklatrerne fra Vestlandet" },
  // Fewer others, and none: then "Nobody else has played it" waits under the place rows.
  { width: 360, height: 640, others: 3, groupName: "Fjell" },
  { width: 360, height: 640, others: 1, groupName: "Fjellklatrerne fra Vestlandet" },
  { width: 360, height: 640, others: 0, groupName: "Fjell" },
]) {
  test.describe(`${viewport.width}x${viewport.height} with ${others} others`, () => {
    test.use({ viewport });

    test("the others' scores show without scrolling, on the city and the bonus result", async ({ page, request }) => {
      const name = `${groupName.slice(0, 23)} ${Date.now().toString(36)}`;
      const { token, groupId } = await playerOnLastRound(request, name);
      await othersPlayed(request, name, others);
      await page.addInitScript(
        ([t, g]) => {
          localStorage.setItem("maptap.token", t);
          localStorage.setItem("maptap.group", g);
        },
        [token, groupId],
      );
      const shots = process.env.MAPTAP_LAYOUT_SHOTS;
      const shot = (what: string) => shots && page.screenshot({ path: `${shots}/${what}-${viewport.width}x${viewport.height}-${others}others.png` });

      await page.goto("/");
      await expect(page.locator('.marker[data-kind="current"]')).toHaveText("5");
      await page.waitForFunction(() => window.__maptap?.ready === true);
      await page.waitForTimeout(1200);
      const lockIn = page.getByRole("button", { name: "Lock in guess" });
      for (let attempt = 0; attempt < 3 && !(await lockIn.isVisible()); attempt++) {
        await hold(page, await visibleSpot(page));
        await page.waitForTimeout(300);
      }
      await lockIn.click();

      await expect(page.locator(".result-sheet .peers-headline")).toBeVisible();
      await expect(page.locator(".result-sheet .peer")).toHaveCount(others);
      await settled(page, ".result-sheet", 1200); // and the distance counts up
      await shot("result");
      if (others > 0) expect(await peersInView(page, ".result-sheet")).toEqual(peersShown);
      else await expect(page.locator(".result-sheet .places + .peers")).toContainText("Nobody else");
      expect(await reachOnAnyWidth(page, "See your game", viewport.width)).toEqual(reachable);
      if (viewport.width === 360) expect(await placesInView(page)).toBeGreaterThanOrEqual(3);
      await page.getByRole("button", { name: "See your game" }).click();

      await page.getByRole("button", { name: "Play bonus round" }).click();
      await page.waitForTimeout(2000); // the camera flies to Norway
      for (let attempt = 0; attempt < 3 && !(await lockIn.isVisible()); attempt++) {
        await hold(page, await visibleSpot(page));
        await page.waitForTimeout(300);
      }
      await lockIn.click();

      await expect(page.locator(".bonus-result .peers-headline")).toBeVisible();
      await expect(page.locator(".bonus-result .peer")).toHaveCount(others);
      await settled(page, ".bonus-result", 1200);
      await shot("bonus");
      if (others > 0) expect(await peersInView(page, ".bonus-result")).toEqual(peersShown);
      else await expect(page.locator(".bonus-result .places + .peers")).toContainText("Nobody else");
      expect(await reachOnAnyWidth(page, "Back to today", viewport.width)).toEqual(reachable);
    });
  });
}
