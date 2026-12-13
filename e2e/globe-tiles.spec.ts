import { test, expect, type Page } from "@playwright/test";
import { expectPinNear, freezeTime, getPin, getView, openGlobe, pointer, screenOf, tick, waitForStill } from "./globe-helpers.ts";

// Detail tiles over the base texture, offline: the tile host is intercepted and answers with one magenta tile.

const TILE_HOST = "https://gibs.earthdata.nasa.gov/";
/** A 256 px magenta JPEG. Nothing on the base imagery is magenta, so the screen shows where tiles are drawn. */
const MAGENTA_TILE = Buffer.from("/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACBAQExATFhYWFhYWGhgaGxsbGhoaGhsbGx0dHSIiIh0dHRsbHR0gICIiJSYlIyMiIyYmKCgoMDAuLjg4OkVFU//EAEwAAQEAAAAAAAAAAAAAAAAAAAAFAQEBAAAAAAAAAAAAAAAAAAAABxABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAQABAAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AJACqLWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//Z", "base64");
const OSLO = { lat: 59.91, lng: 10.75 };
/** The tile layer's cap on requests at once. */
const MAX_IN_FLIGHT = 6;

type TileHost = { requests: number; keys: Set<string>; inFlight: number; maxInFlight: number };

/**
 * Answers tile requests with the fixture after `delayMs`, or fails them, and blocks every other host off this machine.
 * The delay keeps requests open long enough that the in-flight cap shows.
 */
async function routeTiles(page: Page, mode: "serve" | "fail", delayMs = 0): Promise<TileHost> {
  const host: TileHost = { requests: 0, keys: new Set(), inFlight: 0, maxInFlight: 0 };
  await page.route(/^https?:\/\/(?!localhost[:/])/, async (route) => {
    const url = route.request().url();
    if (!url.startsWith(TILE_HOST)) return route.abort();
    host.requests++;
    const q = new URL(url).searchParams;
    host.keys.add(`${q.get("TILEMATRIX")}/${q.get("TILECOL")}/${q.get("TILEROW")}`);
    host.inFlight++;
    host.maxInFlight = Math.max(host.maxInFlight, host.inFlight);
    try {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (mode === "fail") await route.abort("failed");
      else await route.fulfill({ body: MAGENTA_TILE, contentType: "image/jpeg", headers: { "access-control-allow-origin": "*" } });
    } catch {
      // The page aborted the request first (the tile left the screen).
    } finally {
      host.inFlight--;
    }
  });
  return host;
}

/** The closest zoom the globe allows. */
const CLOSEST = 0.06;
const tileStats = (page: Page) => page.evaluate(() => window.__maptap!.tiles());

/** Moves the camera, then waits until the tile layer has looked at it at rest. */
async function zoomTo(page: Page, altitude: number, at = OSLO) {
  const before = (await tileStats(page)).updates;
  await page.evaluate((v) => window.__maptap!.setView(v), { ...at, altitude });
  await expect.poll(async () => (await tileStats(page)).updates, { timeout: 20_000 }).toBeGreaterThan(before);
}

/** Waits until every tile the view wants has loaded or failed. */
async function tilesSettled(page: Page) {
  await expect
    .poll(async () => {
      const s = await tileStats(page);
      return s.pending === 0 && s.inFlight === 0;
    }, { timeout: 20_000 })
    .toBe(true);
}

/** Mean color of a 60 px square at the screen point, decoded from a real screenshot. */
async function colorAt(page: Page, p: { x: number; y: number }) {
  const png = (await page.screenshot()).toString("base64");
  const vp = page.viewportSize()!;
  return page.evaluate(
    async ({ png, p, vp }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const s = img.width / vp.width;
      const size = Math.round(60 * s);
      const d = ctx.getImageData(Math.round(p.x * s - size / 2), Math.round(p.y * s - size / 2), size, size).data;
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < d.length; i += 4) {
        r += d[i]!;
        g += d[i + 1]!;
        b += d[i + 2]!;
      }
      const n = d.length / 4;
      return { r: r / n, g: g / n, b: b / n };
    },
    { png, p, vp },
  );
}

const isMagenta = (c: { r: number; g: number; b: number }) => c.r > 100 && c.b > 100 && c.g < 0.4 * Math.min(c.r, c.b);

test.describe.configure({ timeout: 60_000 });

test("no tiles while the base texture is enough; zoomed in past it, the tiles on screen load once each and draw over it", async ({ page }) => {
  const host = await routeTiles(page, "serve");
  await openGlobe(page);
  await zoomTo(page, 1);
  await page.waitForTimeout(1000);
  expect(host.requests, "tiles were fetched while the base texture was enough").toBe(0);
  expect((await tileStats(page)).level).toBeNull();

  await zoomTo(page, CLOSEST);
  await tilesSettled(page);
  const s = await tileStats(page);
  expect(s.level).toBe(8);
  // What covers the screen, each tile once: a 256 px tile shows at 180 to 360 CSS px, so a screen needs a few dozen.
  expect(host.requests).toBe(s.wanted);
  expect(host.keys.size).toBe(s.wanted);
  expect(s.wanted).toBeGreaterThan(4);
  expect(s.wanted).toBeLessThan(80);
  await expect.poll(async () => isMagenta(await colorAt(page, await screenOf(page, OSLO))), { timeout: 10_000 }).toBe(true);
});

test("panning at the closest zoom fetches only tiles not held, at most six at once, into a bounded cache", async ({ page }) => {
  const host = await routeTiles(page, "serve", 300);
  await openGlobe(page);
  const visit = async (lng: number) => {
    const before = (await tileStats(page)).requested;
    await zoomTo(page, CLOSEST, { lat: OSLO.lat, lng });
    await tilesSettled(page);
    const s = await tileStats(page);
    expect(s.requested - before, "fetched more than the view shows").toBeLessThanOrEqual(s.wanted);
    return s.requested - before;
  };
  await visit(10.75);
  await visit(12.5);
  expect(await visit(10.75), "the first view's tiles should still be cached").toBe(0);
  for (const lng of [16, 20, 24, 28, 32, 36, 40, 44]) await visit(lng);
  const s = await tileStats(page);
  expect(host.requests, "every request the page made was counted").toBe(s.requested);
  expect(host.maxInFlight).toBeLessThanOrEqual(MAX_IN_FLIGHT);
  expect(host.maxInFlight, "the delay should have let requests overlap").toBeGreaterThan(1);
  expect(s.requested, "enough was fetched to fill the cache").toBeGreaterThan(96);
  expect(s.cached).toBeLessThanOrEqual(96);
});

test("zoomed back out, the tiles go and no more are fetched", async ({ page }) => {
  const host = await routeTiles(page, "serve");
  await openGlobe(page);
  await zoomTo(page, CLOSEST);
  await tilesSettled(page);

  await zoomTo(page, 2.5);
  const settled = host.requests;
  expect((await tileStats(page)).level).toBeNull();
  // Turn the globe around at that altitude: new ground comes into view, and none of it is fetched.
  await zoomTo(page, 2.5, { lat: -20, lng: 120 });
  expect(host.requests).toBe(settled);
  await zoomTo(page, 2.5);
  await waitForStill(page);
  expect(isMagenta(await colorAt(page, await screenOf(page, OSLO)))).toBe(false);
});

test("when the tile host fails, the base texture stays and nothing breaks", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const host = await routeTiles(page, "fail");
  await openGlobe(page);
  await zoomTo(page, CLOSEST);
  await tilesSettled(page);
  expect(host.requests).toBeGreaterThan(0);
  const c = await colorAt(page, await screenOf(page, OSLO));
  expect(isMagenta(c)).toBe(false);
  // Southern Norway: dark green forest and fjord water from the base texture, not a black hole.
  expect(c.r + c.g + c.b).toBeGreaterThan(40);
  expect((await tileStats(page)).cached).toBe(0);
  // A failed tile is not asked for again at once: out and back to the same view fetches nothing.
  const failed = host.requests;
  await zoomTo(page, 2.5);
  await zoomTo(page, CLOSEST);
  expect(host.requests).toBe(failed);
  expect(errors).toEqual([]);
});

test("a hold at the closest zoom lands on the held spot, within 2 km", async ({ page }, info) => {
  await routeTiles(page, "serve");
  await openGlobe(page, { clock: true });
  await freezeTime(page);
  // Asks for the surface itself: the orbit controls hold the camera at the zoom limit.
  await page.evaluate((v) => window.__maptap!.setView(v), { ...OSLO, altitude: 0 });
  await tick(page, 500);
  expect((await getView(page)).altitude, "the zoom limit should apply").toBeCloseTo(CLOSEST, 3);
  const target = { lat: OSLO.lat + 0.2, lng: OSLO.lng - 0.3 };
  const ptr = await pointer(page, !!info.project.use.hasTouch);
  await ptr.down(await screenOf(page, target));
  await tick(page, 600);
  await ptr.up();
  await expectPinNear(page, target);
  const pin = (await getPin(page))!;
  expect(Math.abs(pin.lat - target.lat)).toBeLessThan(0.02);
  expect(Math.abs(pin.lng - target.lng)).toBeLessThan(0.04);
});
