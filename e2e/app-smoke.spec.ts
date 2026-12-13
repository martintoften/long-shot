import { test, expect, type Page } from "@playwright/test";
import { MAX_GAME_SCORE } from "@maptap/shared";

type Point = { x: number; y: number };

// The globe specs' config (testDir ".") also finds this file. It needs the api, so it only runs under playwright.app.config.ts.
test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.app, "needs the api: run with -c e2e/playwright.app.config.ts");
});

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

/** A press held past the 450 ms threshold, as mouse on desktop and as touch on the phone project, through CDP like the globe specs. */
async function hold(page: Page, p: Point, touch: boolean) {
  const cdp = await page.context().newCDPSession(page);
  if (touch) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
    await page.waitForTimeout(800);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    const mouse = (type: string, buttons: number) => cdp.send("Input.dispatchMouseEvent", { type, ...p, button: "left", buttons, clickCount: 1 });
    await mouse("mouseMoved", 0);
    await mouse("mousePressed", 1);
    await page.waitForTimeout(800);
    await mouse("mouseReleased", 0);
  }
  await cdp.detach();
}

async function placePin(page: Page, touch: boolean) {
  const lockIn = page.getByRole("button", { name: "Lock in guess" });
  for (let attempt = 0; attempt < 3; attempt++) {
    await hold(page, await visibleSpot(page), touch);
    if (await lockIn.isVisible()) return;
    await page.waitForTimeout(500);
  }
  await expect(lockIn).toBeVisible();
}

test("create a group, play five cities, see the result, the board and the stats", async ({ page }, info) => {
  const touch = !!info.project.use.hasTouch;
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const groupName = `Smoke ${info.project.name} ${Date.now().toString(36)}`;

  await page.goto("/");
  await page.getByRole("button", { name: "Create a group" }).click();
  await page.getByLabel("Group name").fill(groupName);
  await page.getByLabel("Group password").fill("smoke-pass");
  await page.getByLabel("Your name in this group").fill("Tester");
  await page.locator("form").getByRole("button", { name: "Create a group" }).click();

  await page.getByRole("button", { name: "Play today's five cities" }).click();
  await expect(page.getByText("Hold on the globe to place your guess")).toBeVisible();
  await page.waitForFunction(() => window.__maptap?.ready === true);
  await expect(page.locator(".hud-group")).toHaveText(groupName);

  for (let round = 1; round <= 5; round++) {
    await expect(page.locator('.marker[data-kind="current"]')).toHaveText(String(round));
    if (round === 2) {
      // An unfinished game resumes after a reload, at the same city.
      const city = await page.locator(".city").textContent();
      await page.reload();
      await page.waitForFunction(() => window.__maptap?.ready === true);
      await expect(page.locator(".city")).toHaveText(city!);
      await expect(page.locator('.marker[data-kind="current"]')).toHaveText("2");
    }
    await page.waitForTimeout(1200); // let the camera settle after the previous round's pull back
    await placePin(page, touch);
    expect(await page.evaluate(() => window.__maptap!.getPin())).not.toBeNull();

    await page.getByRole("button", { name: "Lock in guess" }).click();
    const sheet = page.locator(".result-sheet");
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText("km away");
    await expect(page.locator("[aria-live=polite]").first()).toContainText("from your pin");
    await page.getByRole("button", { name: round === 5 ? "See your game" : "Next city" }).click();
  }

  const summary = page.locator(".summary-sheet");
  await expect(summary).toContainText(`of ${MAX_GAME_SCORE.toLocaleString("en")} points`);
  await expect(summary.locator(".row")).toHaveCount(5);
  const total = (await summary.locator(".summary-number").textContent())!;

  await summary.getByRole("button", { name: "See the board" }).click();
  const mine = page.locator('.board-rows .row[aria-current="true"]');
  await expect(mine).toContainText("Tester");
  await expect(mine.locator(".row-value")).toHaveText(total);

  await page.getByRole("link", { name: "Stats" }).click();
  await expect(page.locator(".stats-sheet")).toContainText("1 game played");
  await expect(page.locator(".chart svg")).toBeVisible();
  // One heat dot per country played. Dots on the far side of the globe are not in the page, so expect at least one.
  await expect.poll(() => page.locator(".heat-dot").count()).toBeGreaterThan(0);

  expect(errors).toEqual([]);
});
