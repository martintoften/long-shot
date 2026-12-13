import { test, expect, type Page } from "@playwright/test";
import { PARIS, expectPinNear, freezeTime, getPin, getView, openGlobe, pointer, screenOf, tick, viewDelta, type Point } from "./globe-helpers.ts";

// A pin must never drop while the globe moves. A hold arms only on a still camera, and any camera motion during it
// (drag, zoom, coasting, a fly-to) cancels it. Time is frozen and stepped by hand, so every case is exact under load.

const HOLD = 450; // the sandbox's hold time
const PAST_HOLD = HOLD + 150;

// Every frozen frame still renders in software WebGL, which is slow on the mobile project's 2.6x canvas.
test.describe.configure({ timeout: 90_000 });

test.beforeEach(async ({ page }) => {
  await openGlobe(page, { clock: true });
  await freezeTime(page);
});

const isTouch = (info: { project: { use: { hasTouch?: boolean } } }) => !!info.project.use.hasTouch;

/** Moves the held pointer in equal steps, `ms` of frozen time apart. */
async function drag(page: Page, ptr: Awaited<ReturnType<typeof pointer>>, from: Point, steps: number, d: Point, ms: number) {
  for (let i = 1; i <= steps; i++) {
    await ptr.move({ x: from.x + d.x * i, y: from.y + d.y * i });
    await tick(page, ms);
  }
}

/** Steps frozen time until the camera stops: under a thousandth of a degree in 100 ms. */
async function settle(page: Page) {
  let prev = await getView(page);
  for (let i = 0; i < 50; i++) {
    await tick(page, 100);
    const next = await getView(page);
    if (viewDelta(prev, next).degrees < 0.001) return;
    prev = next;
  }
  throw new Error("the camera did not stop");
}

/** A deliberate hold under the middle of the screen, which must land there. */
async function holdAtCenter(page: Page, touch: boolean) {
  const v = await getView(page);
  const ptr = await pointer(page, touch);
  await ptr.down(await screenOf(page, v));
  await tick(page, PAST_HOLD);
  await ptr.up();
  await expectPinNear(page, v);
}

test("(a) a slow drift inside the slop never turns the globe under a hold, and the pin lands where it was pressed", async ({ page }, info) => {
  const start = await screenOf(page, PARIS);
  const atPress = await getView(page);
  const ptr = await pointer(page, isTouch(info));
  await ptr.down(start);
  // Out to 3 px and back to 1 px over 400 ms: a finger resting on the glass, or a very slow drag that turns back.
  for (const dx of [1, 2, 3, 2, 1]) {
    await ptr.move({ x: start.x + dx, y: start.y });
    await tick(page, 80);
  }
  await tick(page, PAST_HOLD - 400);
  const atComplete = await getView(page);
  await ptr.up();
  expect(viewDelta(atPress, atComplete).degrees, "the globe turned during the hold").toBeLessThan(0.001);
  await expectPinNear(page, PARIS);
});

test("(a) a slow drag of 6 px over the hold time, which turned the globe on the old 8 px slop, places no pin", async ({ page }, info) => {
  const start = await screenOf(page, PARIS);
  const ptr = await pointer(page, isTouch(info));
  await ptr.down(start);
  await drag(page, ptr, start, 6, { x: 1, y: 0 }, 70);
  await tick(page, PAST_HOLD);
  await ptr.up();
  await tick(page, 300);
  expect(await getPin(page)).toBeNull();
  await expect(page.locator(".hold-ring")).toHaveCount(0);
});

test("(b) a press while the globe still coasts after a flick places no pin; after it stops, a fresh hold does", async ({ page }, info) => {
  const touch = isTouch(info);
  const start = await screenOf(page, { lat: 20, lng: 0 });
  const ptr = await pointer(page, touch);
  await ptr.down(start);
  await drag(page, ptr, start, 6, { x: 15, y: 0 }, 16);
  await ptr.up();
  await tick(page, 50);

  const center = await screenOf(page, await getView(page));
  const atPress = await getView(page);
  await ptr.down(center);
  await tick(page, PAST_HOLD);
  const afterHold = await getView(page);
  await ptr.up();
  // Without coasting this case proves nothing.
  expect(viewDelta(atPress, afterHold).degrees, "the globe was not coasting at the press").toBeGreaterThan(0.05);
  await tick(page, 300);
  expect(await getPin(page)).toBeNull();

  await settle(page);
  await holdAtCenter(page, touch);
});

test("(c) a pan released and pressed again at once, while the globe glides on, places no pin; a hold once still does", async ({ page }, info) => {
  const touch = isTouch(info);
  const start = await screenOf(page, PARIS);
  const ptr = await pointer(page, touch);
  await ptr.down(start);
  await drag(page, ptr, start, 8, { x: 8, y: 3 }, 30);
  await ptr.up();
  await tick(page, 30);

  await ptr.down(await screenOf(page, await getView(page)));
  await tick(page, PAST_HOLD);
  await ptr.up();
  await tick(page, 300);
  expect(await getPin(page)).toBeNull();

  await settle(page);
  await holdAtCenter(page, touch);
});

test("(c) a pan that stops and holds still without lifting places no pin", async ({ page }, info) => {
  const start = await screenOf(page, PARIS);
  const ptr = await pointer(page, isTouch(info));
  await ptr.down(start);
  await drag(page, ptr, start, 6, { x: 10, y: 3 }, 30);
  await tick(page, PAST_HOLD * 2);
  await ptr.up();
  await tick(page, 300);
  expect(await getPin(page)).toBeNull();
});

test("(d) a zoom under a held pointer cancels the hold", async ({ page }, info) => {
  const ptr = await pointer(page, isTouch(info));
  await ptr.down(await screenOf(page, PARIS));
  await tick(page, 150);
  // A pinch cannot reach the camera while one pointer holds (the second finger cancels first, and the orbit controls
  // ignore the wheel while a button is down), so this zooms the camera directly, as a fly-to or a resize would.
  await page.evaluate(() => {
    const v = window.__maptap!.view();
    window.__maptap!.setView({ ...v, altitude: v.altitude * 0.8 });
  });
  await tick(page, PAST_HOLD);
  await ptr.up();
  await tick(page, 300);
  expect(await getPin(page)).toBeNull();
});

test("(d) the camera turning under a held pointer cancels the hold", async ({ page }, info) => {
  const ptr = await pointer(page, isTouch(info));
  await ptr.down(await screenOf(page, PARIS));
  await tick(page, 150);
  await page.evaluate(() => {
    const v = window.__maptap!.view();
    window.__maptap!.setView({ ...v, lng: v.lng + 3 });
  });
  await tick(page, PAST_HOLD);
  await ptr.up();
  await tick(page, 300);
  expect(await getPin(page)).toBeNull();
});

test("(d) a second finger during a hold cancels it", async ({ page }, info) => {
  test.skip(!isTouch(info), "touch only");
  const start = await screenOf(page, PARIS);
  const ptr = await pointer(page, true);
  await ptr.down(start);
  await tick(page, 100);
  await ptr.secondFinger({ x: start.x + 80, y: start.y + 80 });
  await tick(page, PAST_HOLD);
  await ptr.up();
  await tick(page, 300);
  expect(await getPin(page)).toBeNull();
});

test("(d) a wheel during a mouse hold cannot zoom, so the pin lands where it was pressed", async ({ page }, info) => {
  test.skip(isTouch(info), "mouse wheel only");
  const before = await getView(page);
  const p = await screenOf(page, PARIS);
  const ptr = await pointer(page, false);
  await ptr.down(p);
  await ptr.wheel(p, -120, 3);
  await tick(page, PAST_HOLD);
  await ptr.up();
  expect(viewDelta(before, await getView(page)).altitude, "the wheel zoomed during the hold").toBeLessThan(1e-4);
  await expectPinNear(page, PARIS);
});
