import { expect, type Page } from "@playwright/test";

export type Point = { x: number; y: number };
export type LatLng = { lat: number; lng: number };
export type View = LatLng & { altitude: number };

declare global {
  interface Window {
    __maptap?: {
      latLngToScreen(lat: number, lng: number): Point | null;
      getPin(): LatLng | null;
      view(): View;
      setView(v: View): void;
      tiles(): { level: number | null; wanted: number; pending: number; updates: number; inFlight: number; cached: number; requested: number; bytes: number };
      borders(): { levels: Record<string, { state: "idle" | "loading" | "ready" | "failed"; opacity: number; segments: number }> };
      ready: boolean;
    };
  }
}

export const PARIS: LatLng = { lat: 48.85, lng: 2.35 };
export const CAIRO: LatLng = { lat: 30.04, lng: 31.24 };
export const HOLD_MS = 800; // comfortably past the 450 ms threshold

/**
 * One pointer API over mouse (desktop project) and touch (mobile project), both through CDP Input.dispatch*Event,
 * which Chromium turns into real pointer events. Playwright has no long-press or touch-drag helper.
 * `downAndMove` sends without awaiting each round trip: under SwiftShader every input command waits for a slow
 * frame, and awaiting one by one would let the hold timer fire before the moves arrive. CDP keeps the order.
 */
export async function pointer(page: Page, touch: boolean) {
  const cdp = await page.context().newCDPSession(page);
  let last: Point = { x: 0, y: 0 };
  const touchEvent = (type: string, touchPoints: Point[]) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  const mouseEvent = (type: string, p: Point, pressed: boolean) =>
    cdp.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: "left", buttons: pressed ? 1 : 0, clickCount: 1 });
  const down = (p: Point) => {
    last = p;
    return touch ? touchEvent("touchStart", [p]) : mouseEvent("mousePressed", p, true);
  };
  const move = (p: Point) => {
    last = p;
    return touch ? touchEvent("touchMove", [p]) : mouseEvent("mouseMoved", p, true);
  };
  const up = () => (touch ? touchEvent("touchEnd", []) : mouseEvent("mouseReleased", last, false));
  return {
    down: async (p: Point) => {
      if (!touch) await mouseEvent("mouseMoved", p, false);
      await down(p);
    },
    move,
    downAndMove: async (start: Point, path: Point[]) => {
      if (!touch) await mouseEvent("mouseMoved", start, false);
      await Promise.all([down(start), ...path.map(move)]);
    },
    /** A fast drag released at the end, so the orbit controls coast on after the pointer lifts. */
    flick: async (start: Point, path: Point[]) => {
      if (!touch) await mouseEvent("mouseMoved", start, false);
      await Promise.all([down(start), ...path.map(move), up()]);
    },
    up,
    secondFinger: (p: Point) => touchEvent("touchStart", [last, p]),
    /** Mouse wheel ticks at a point, without a button held. */
    wheel: (p: Point, deltaY: number, ticks: number) =>
      Promise.all(
        Array.from({ length: ticks }, () => cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: p.x, y: p.y, deltaX: 0, deltaY })),
      ),
  };
}

/** `clock: true` installs Playwright's fake clock before the app loads, so a test can freeze time with `freezeTime`. */
export async function openGlobe(page: Page, opts: { clock?: boolean } = {}) {
  if (opts.clock) await page.clock.install();
  await page.goto("/#/sandbox");
  await page.waitForFunction(() => window.__maptap?.ready === true);
  await expect(page.locator(".globe-mount")).toHaveCSS("opacity", "1");
}

/**
 * Stops the page's clock. From here timers, animation frames (the globe's render loop, the orbit controls' damping)
 * and performance.now move only through `tick`, so a hold's 450 ms and a flick's coast are exact however slowly
 * software WebGL renders. Input still arrives in real time, between ticks.
 */
export async function freezeTime(page: Page) {
  // The page's clock runs on between reading it and pausing; under load it can pass the target first. Read again then.
  for (let attempt = 0; ; attempt++) {
    const now = await page.evaluate(() => Date.now());
    try {
      await page.clock.pauseAt(now + 20 + 100 * attempt);
      return;
    } catch (e) {
      if (attempt >= 4 || !/fast-forward to the past/.test(String(e))) throw e;
    }
  }
}

/** Advances frozen time in 16 ms frames. */
export const tick = (page: Page, ms: number) => page.clock.runFor(ms);

export async function screenOf(page: Page, p: LatLng): Promise<Point> {
  const s = await page.evaluate(({ lat, lng }) => window.__maptap!.latLngToScreen(lat, lng), p);
  expect(s, `${p.lat},${p.lng} should face the camera`).not.toBeNull();
  return s!;
}

export const getPin = (page: Page) => page.evaluate(() => window.__maptap!.getPin());
export const getView = (page: Page) => page.evaluate(() => window.__maptap!.view());

export async function holdAt(page: Page, touch: boolean, p: Point) {
  const ptr = await pointer(page, touch);
  await ptr.down(p);
  await page.waitForTimeout(HOLD_MS);
  await ptr.up();
}

export async function expectPinNear(page: Page, target: LatLng) {
  await expect.poll(() => getPin(page)).not.toBeNull();
  const pin = (await getPin(page))!;
  expect(Math.abs(pin.lat - target.lat)).toBeLessThan(1);
  expect(Math.abs(pin.lng - target.lng)).toBeLessThan(1);
}

/** Angle in degrees between two camera views' directions, plus the altitude change. */
export function viewDelta(a: View, b: View) {
  const rad = Math.PI / 180;
  const cos =
    Math.sin(a.lat * rad) * Math.sin(b.lat * rad) + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((a.lng - b.lng) * rad);
  return { degrees: Math.acos(Math.min(1, cos)) / rad, altitude: Math.abs(a.altitude - b.altitude) };
}

/** Polls until the camera stops: two reads 150 ms apart that differ by less than a hundredth of a degree. */
export async function waitForStill(page: Page) {
  let prev = await getView(page);
  await expect
    .poll(
      async () => {
        await page.waitForTimeout(150);
        const next = await getView(page);
        const d = viewDelta(prev, next);
        prev = next;
        return d.degrees < 0.01 && d.altitude < 1e-4;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
}

/** A 256 px magenta JPEG (the same as in globe-tiles.spec.ts). Nothing on the base imagery is magenta. */
export const MAGENTA_TILE = Buffer.from("/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACBAQExATFhYWFhYWGhgaGxsbGhoaGhsbGx0dHSIiIh0dHRsbHR0gICIiJSYlIyMiIyYmKCgoMDAuLjg4OkVFU//EAEwAAQEAAAAAAAAAAAAAAAAAAAAFAQEBAAAAAAAAAAAAAAAAAAAABxABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAQABAAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AJACqLWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//Z", "base64");
