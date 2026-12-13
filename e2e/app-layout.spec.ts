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
    for (let lat = -60; lat <= 60; lat += 5) {
      for (let lng = -180; lng < 180; lng += 5) {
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
      await page.waitForTimeout(400); // the sheet slides up over 260 ms
      expect(await reach(page, "See your game")).toEqual(reachable);
      expect(await placesInView(page)).toBeGreaterThanOrEqual(places);
      await page.getByRole("button", { name: "See your game" }).click();

      await expect(page.locator(".summary-sheet .row")).toHaveCount(5);
      await page.waitForTimeout(400);
      expect(await reach(page, "See your stats")).toEqual(reachable);
      expect(await reach(page, "See the board")).toEqual(reachable);
    });
  });
}
