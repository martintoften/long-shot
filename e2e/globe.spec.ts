import { test, expect, type Page } from "@playwright/test";
import { CAIRO, PARIS, expectPinNear, freezeTime, getPin, openGlobe, pointer, screenOf, tick } from "./globe-helpers.ts";

// Hold tests run on frozen time (see freezeTime): the hold's 450 ms is exact however slowly software WebGL renders.
const PAST_HOLD = 600;

test.describe.configure({ timeout: 60_000 });

const isTouch = (info: { project: { use: { hasTouch?: boolean } } }) => !!info.project.use.hasTouch;

async function holdAt(page: Page, touch: boolean, p: { x: number; y: number }) {
  const ptr = await pointer(page, touch);
  await ptr.down(p);
  await tick(page, PAST_HOLD);
  await ptr.up();
}

test.describe("imagery", () => {
  test.beforeEach(async ({ page }) => {
    await openGlobe(page);
  });

  test("WebGL runs and the globe canvas shows imagery, not a blank frame", async ({ page }) => {
    const gl = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>(".globe-mount canvas");
      const ctx = canvas?.getContext("webgl2") ?? null;
      const info = ctx?.getExtension("WEBGL_debug_renderer_info");
      return { ok: !!ctx, renderer: ctx && info ? String(ctx.getParameter(info.UNMASKED_RENDERER_WEBGL)) : null };
    });
    expect(gl.ok).toBe(true);
    test.info().annotations.push({ type: "webgl", description: gl.renderer ?? "unknown" });

    // Decode a real screenshot in the page (no PNG dependency) and compare globe center with empty space.
    const png = (await page.screenshot()).toString("base64");
    const vp = page.viewportSize()!;
    const center = await screenOf(page, { lat: 30, lng: 12 });
    const stats = await page.evaluate(
      async ({ png, center, vp }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${png}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        const scale = img.width / vp.width;
        const region = (x: number, y: number, size: number) => {
          const d = ctx.getImageData(Math.round(x * scale - size / 2), Math.round(y * scale - size / 2), size, size).data;
          let sum = 0;
          const colors = new Set<number>();
          for (let i = 0; i < d.length; i += 4) {
            sum += (d[i]! + d[i + 1]! + d[i + 2]!) / 3;
            colors.add((d[i]! >> 3) * 1024 + (d[i + 1]! >> 3) * 32 + (d[i + 2]! >> 3));
          }
          return { mean: sum / (d.length / 4), colors: colors.size };
        };
        return { globe: region(center.x, center.y, 120), space: region(4, vp.height * 0.25, 40) };
      },
      { png, center, vp },
    );
    expect(stats.globe.mean).toBeGreaterThan(40);
    expect(stats.globe.colors).toBeGreaterThan(150);
    expect(stats.space.mean).toBeLessThan(25);
  });
});

test.describe("hold to select", () => {
  test.beforeEach(async ({ page }) => {
    await openGlobe(page, { clock: true });
    await freezeTime(page);
  });

  test("dragging rotates the globe and places no pin", async ({ page }, info) => {
    const before = await screenOf(page, PARIS);
    const start = await screenOf(page, { lat: 20, lng: 12 });
    const ptr = await pointer(page, isTouch(info));
    await ptr.down(start);
    for (let i = 1; i <= 10; i++) {
      await ptr.move({ x: start.x + i * 12, y: start.y });
      await tick(page, 16);
    }
    await ptr.up();
    await tick(page, 1500); // let the damping settle
    const after = await page.evaluate(({ lat, lng }) => window.__maptap!.latLngToScreen(lat, lng), PARIS);
    expect(after === null || Math.abs(after.x - before.x) > 40).toBe(true);
    expect(await getPin(page)).toBeNull();
  });

  test("a quick tap or click places no pin", async ({ page }, info) => {
    const ptr = await pointer(page, isTouch(info));
    await ptr.down(await screenOf(page, PARIS));
    await tick(page, 80);
    await ptr.up();
    await tick(page, 800);
    expect(await getPin(page)).toBeNull();
  });

  test("holding drops the pin at the held spot, and holding again moves it", async ({ page }, info) => {
    const touch = isTouch(info);
    await holdAt(page, touch, await screenOf(page, PARIS));
    await expectPinNear(page, PARIS);
    await expect(page.getByTestId("readout")).toContainText("48.");

    await holdAt(page, touch, await screenOf(page, CAIRO));
    await expectPinNear(page, CAIRO);
  });

  test("moving past the slop during the hold cancels it", async ({ page }, info) => {
    const start = await screenOf(page, PARIS);
    const ptr = await pointer(page, isTouch(info));
    await ptr.down(start);
    for (let i = 1; i <= 5; i++) {
      await ptr.move({ x: start.x + i * 6, y: start.y + i * 2 });
      await tick(page, 16);
    }
    await tick(page, PAST_HOLD);
    await ptr.up();
    await tick(page, 300);
    expect(await getPin(page)).toBeNull();
  });

  test("holding on empty space beside the globe does nothing", async ({ page }, info) => {
    const vp = page.viewportSize()!;
    await holdAt(page, isTouch(info), { x: 10, y: vp.height * 0.25 });
    await tick(page, 300);
    expect(await getPin(page)).toBeNull();
    await expect(page.locator(".hold-ring")).toHaveCount(0);
  });
});
