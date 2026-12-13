import { test, expect, type Page } from "@playwright/test";
import { MAGENTA_TILE, expectPinNear, freezeTime, getPin, getView, openGlobe, pointer, screenOf, tick, viewDelta, type LatLng } from "./globe-helpers.ts";

// Country and state borders: absent on the zoomed out globe, loaded and drawn once zoomed in, and never in the way of
// a hold or a drag. Offline: the tile host answers with a magenta tile, so a light border pixel is easy to tell apart.

/** On the US and Canada land border along the 49th parallel, in open prairie. */
const ON_BORDER: LatLng = { lat: 49, lng: -100 };
/** A degree north, inside Manitoba: about 100 km from any border line. */
const OFF_BORDER: LatLng = { lat: 50, lng: -100 };
const CLOSEST = 0.06;
const HOLD = 450;

test.describe.configure({ timeout: 90_000 });

async function routeOffline(page: Page) {
  await page.route(/^https?:\/\/(?!localhost[:/])/, (route) =>
    route.request().url().startsWith("https://gibs.earthdata.nasa.gov/")
      ? route.fulfill({ body: MAGENTA_TILE, contentType: "image/jpeg", headers: { "access-control-allow-origin": "*" } })
      : route.abort(),
  );
}

/** Border files the page asked for, by name. */
function borderRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (r) => {
    const m = /\/borders\/([\w-]+)\.bin$/.exec(new URL(r.url()).pathname);
    if (m) seen.push(m[1]!);
  });
  return seen;
}

const borders = (page: Page) => page.evaluate(() => window.__maptap!.borders().levels);
const setView = (page: Page, v: LatLng & { altitude: number }) => page.evaluate((v) => window.__maptap!.setView(v), v);

/** Light, near white pixels (the country line's Ice core) in a box of `size` CSS px around a point. */
async function lightPixels(page: Page, p: { x: number; y: number }, size = 40) {
  const png = (await page.screenshot()).toString("base64");
  const vp = page.viewportSize()!;
  return page.evaluate(
    async ({ png, p, vp, size }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const s = img.width / vp.width;
      const n = Math.round(size * s);
      const d = ctx.getImageData(Math.round(p.x * s - n / 2), Math.round(p.y * s - n / 2), n, n).data;
      let light = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i]! > 180 && d[i + 1]! > 180 && d[i + 2]! > 180) light++;
      return light;
    },
    { png, p, vp, size },
  );
}

test("no borders on the opening globe; zooming in loads country lines, then states, and draws them", async ({ page }) => {
  await routeOffline(page);
  const requested = borderRequests(page);
  await openGlobe(page);
  await page.waitForTimeout(500);
  expect(requested, "the zoomed out globe fetched border data").toEqual([]);
  for (const l of Object.values(await borders(page))) expect(l.opacity).toBe(0);

  // Halfway in: countries fade in, states are not even fetched yet.
  await setView(page, { ...ON_BORDER, altitude: 1.2 });
  await expect.poll(async () => (await borders(page)).country!.state, { timeout: 20_000 }).toBe("ready");
  const half = await borders(page);
  expect(half.country!.opacity).toBeGreaterThan(0);
  expect(half.country!.opacity).toBeLessThan(1);
  expect(half["state-major"]!.state).toBe("idle");

  // Over a continent: countries and the big states in full, the finest level still not fetched.
  await setView(page, { ...ON_BORDER, altitude: 0.5 });
  await expect.poll(async () => (await borders(page))["state-major"]!.state, { timeout: 20_000 }).toBe("ready");
  const continent = await borders(page);
  expect(continent.country!.opacity).toBe(1);
  expect(continent["state-major"]!.opacity).toBe(1);
  expect(continent["state-fine"]!.state).toBe("idle");
  expect(requested).not.toContain("admin1-fine");

  // Closest zoom: every level, and the country line is on screen where the border is, and only there.
  await setView(page, { ...ON_BORDER, altitude: CLOSEST });
  await expect
    .poll(async () => Object.values(await borders(page)).every((l) => l.state === "ready" && l.opacity === 1), { timeout: 20_000 })
    .toBe(true);
  await expect.poll(async () => lightPixels(page, await screenOf(page, ON_BORDER)), { timeout: 20_000 }).toBeGreaterThan(40);
  expect(await lightPixels(page, await screenOf(page, OFF_BORDER))).toBe(0);
  expect([...new Set(requested)].sort()).toEqual(["admin0", "admin1-fine", "admin1-major", "admin1-minor"]);
  expect(requested, "each file is fetched once").toHaveLength(4);

  // Back out: the lines fade away again, and nothing is fetched twice.
  await setView(page, { ...ON_BORDER, altitude: 2.5 });
  await expect.poll(async () => Object.values(await borders(page)).every((l) => l.opacity === 0), { timeout: 20_000 }).toBe(true);
  expect(requested).toHaveLength(4);
});

test("a hold on a border line drops the pin on the held spot, and a drag that starts on one turns the globe and drops none", async ({ page }, info) => {
  await routeOffline(page);
  // The clock runs on while the border files load and the camera settles; then time stops for the hold.
  await openGlobe(page, { clock: true });
  await setView(page, { ...ON_BORDER, altitude: CLOSEST });
  await expect
    .poll(async () => Object.values(await borders(page)).every((l) => l.state === "ready" && l.opacity === 1), { timeout: 30_000 })
    .toBe(true);
  await freezeTime(page);
  // Still for longer than the 100 ms a hold needs before it arms.
  await tick(page, 200);

  const touch = !!info.project.use.hasTouch;
  const ptr = await pointer(page, touch);
  await ptr.down(await screenOf(page, ON_BORDER));
  await tick(page, HOLD + 150);
  await ptr.up();
  await expectPinNear(page, ON_BORDER);
  const pin = (await getPin(page))!;
  // Within about 2 km: the line is drawn above the globe, but the pick goes through it to the ground.
  expect(Math.abs(pin.lat - ON_BORDER.lat)).toBeLessThan(0.02);
  expect(Math.abs(pin.lng - ON_BORDER.lng)).toBeLessThan(0.03);

  // A drag from a point on the line, along it and away from it.
  await tick(page, 300);
  const before = await getView(page);
  const start = await screenOf(page, { lat: ON_BORDER.lat, lng: ON_BORDER.lng + 0.3 });
  await ptr.down(start);
  for (let i = 1; i <= 8; i++) {
    await ptr.move({ x: start.x + 15 * i, y: start.y + 10 * i });
    await tick(page, 30);
  }
  await ptr.up();
  await tick(page, 500);
  expect(viewDelta(before, await getView(page)).degrees, "the drag should turn the globe").toBeGreaterThan(0.05);
  const after = (await getPin(page))!;
  expect(after, "the drag must not move the pin").toEqual(pin);
});
