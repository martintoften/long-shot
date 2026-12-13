import { test, expect, devices, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { execSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

// Independent requirements verification. Real api and web (see playwright.requirements.config.ts), real Chromium.
// Numbers are recomputed here from apps/api/data and the API's own responses, never from server aggregate code.
// Evidence goes to .scratch/verify-req/ (screenshots, facts.json, problems.json).
//   npx playwright test -c e2e/playwright.requirements.config.ts
//   npm run build -w @maptap/web && REQ_PROD=1 npx playwright test -c e2e/playwright.requirements.config.ts

const root = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(root, ".scratch/verify-req");
mkdirSync(OUT, { recursive: true });
const PROD = process.env.REQ_PROD === "1";
const OFFLINE = process.env.REQ_OFFLINE === "1";
const WEB1 = "http://localhost:5301";
const WEB2 = "http://localhost:5302";
const API1 = "http://localhost:8901/api";
const API2 = "http://localhost:8902/api";
const CREATION = "req-creation";
const RUN = process.env.MAPTAP_REQ_RUN ?? Date.now().toString(36).slice(-5);
const PROBLEMS_LOG = join(OUT, `problems-${RUN}.jsonl`);
const DESKTOP = { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } };
const PHONE = devices["Pixel 7"];

type Point = { x: number; y: number };
type LatLng = { lat: number; lng: number };
type City = { id: number; name: string; country: string; lat: number; lng: number; pop: number };
type Country = { code: string; name: string; continent: string };
type Area = { id: string; name: string } | null;
type RoundResult = {
  index: number; city: string; country: string; countryCode: string; truth: LatLng; guess: LatLng; guessCountryCode: string | null;
  distanceKm: number; distanceScore: number; countryBonus: number; stateBonus: number; countyBonus: number; score: number;
  areas: { country: { truth: Area; guess: Area }; state: { truth: Area; guess: Area }; county: { truth: Area; guess: Area } };
};
type Game = { id: string; status: string; score: number; completed: RoundResult[]; current?: { index: number; city: string; country: string }; finishedAt?: string };
type Membership = { id: string; group: { id: string; name: string }; displayName: string; role: string };

const cities: City[] = JSON.parse(readFileSync(join(root, "apps/api/data/cities.json"), "utf8"));
const countries: Country[] = JSON.parse(readFileSync(join(root, "apps/api/data/countries.json"), "utf8"));
const cityById = new Map(cities.map((c) => [c.id, c]));
const continentOf = new Map(countries.map((c) => [c.code, c.continent]));
const countryName = new Map(countries.map((c) => [c.code, c.name]));

// ---- independent math (deliberately not imported from packages/shared) ----
function haversine(a: LatLng, b: LatLng): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const distanceScore = (km: number) => Math.round(100 * Math.exp(-Math.max(0, km - 25) / 2000));
const int = (n: number) => new Intl.NumberFormat("en").format(Math.round(n));
const kmText = (km: number) => (km < 1 ? "Under 1 km" : `${int(km)} km`);

// ---- evidence ----
type Problem = { test: string; kind: "console" | "pageerror" | "requestfailed" | "http"; text: string };
/** Appended to a file per run, so a worker restarted after a failing test keeps what earlier tests saw. */
const problems = { push: (p: Problem) => appendFileSync(PROBLEMS_LOG, JSON.stringify(p) + "\n") };
const readProblems = (): Problem[] => (existsSync(PROBLEMS_LOG) ? readFileSync(PROBLEMS_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const facts: Record<string, unknown> = existsSync(join(OUT, PROD ? "facts-prod.json" : "facts.json"))
  ? JSON.parse(readFileSync(join(OUT, PROD ? "facts-prod.json" : "facts.json"), "utf8"))
  : {};
const fact = (key: string, value: unknown) => {
  facts[key] = value;
  writeFileSync(join(OUT, PROD ? "facts-prod.json" : "facts.json"), JSON.stringify(facts, null, 1));
};
/** Evidence only: a screenshot that times out under load is recorded, not fatal. */
const shot = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: join(OUT, `${PROD ? "prod-" : ""}${name}.png`), fullPage, timeout: 90_000 }).catch((e: Error) => fact(`screenshot failed ${name}`, e.message.slice(0, 120)));

const TILE_HOST = "https://gibs.earthdata.nasa.gov/";
/** The offline tile fixture of the builders' own tile spec, a 256 px magenta JPEG. Read from its file, not copied. */
const MAGENTA = Buffer.from(/Buffer\.from\("([^"]+)", "base64"\)/.exec(readFileSync(join(root, "e2e/globe-tiles.spec.ts"), "utf8"))![1]!, "base64");
type Tiles = "fixture" | "fail" | "real";
const tileCount = { requests: 0 };

/** A browser context with the tile host pinned (fixture, failing, or real), and every console error, page error, failed request and 4xx/5xx recorded. */
async function context(browser: Browser, kind: "desktop" | "phone" | { width: number; height: number }, tiles: Tiles = "fixture", extra: Parameters<Browser["newContext"]>[0] = {}) {
  const base = kind === "desktop" ? DESKTOP : kind === "phone" ? PHONE : { ...DESKTOP, viewport: kind, hasTouch: kind.width < 900, isMobile: kind.width < 900 };
  const ctx = await browser.newContext({ ...base, ...extra });
  if (tiles !== "real")
    await ctx.route((u) => u.href.startsWith(TILE_HOST), (route) => {
      tileCount.requests++;
      return tiles === "fail" ? route.abort("failed") : route.fulfill({ body: MAGENTA, contentType: "image/jpeg", headers: { "access-control-allow-origin": "*" } });
    });
  const title = test.info().title.slice(0, 60);
  ctx.on("page", (page) => watch(page, title, tiles));
  return ctx;
}
function watch(page: Page, title: string, tiles: Tiles) {
  page.on("console", (m) => m.type() === "error" && problems.push({ test: title, kind: "console", text: m.text().slice(0, 300) }));
  page.on("pageerror", (e) => problems.push({ test: title, kind: "pageerror", text: e.message }));
  page.on("requestfailed", (r) => {
    // Failing tiles on purpose, and tile requests the page cancels when a tile leaves the screen, are not findings.
    if (r.url().startsWith(TILE_HOST) && (tiles === "fail" || r.failure()?.errorText === "net::ERR_ABORTED")) return;
    problems.push({ test: title, kind: "requestfailed", text: `${r.method()} ${r.url().slice(0, 140)} ${r.failure()?.errorText}` });
  });
  page.on("response", (r) => r.status() >= 400 && problems.push({ test: title, kind: "http", text: `${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}` }));
}

// ---- API ----
async function call<T = any>(base: string, method: string, path: string, token?: string | null, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as T };
}
async function ok<T = any>(base: string, method: string, path: string, token?: string | null, body?: unknown): Promise<T> {
  const r = await call<T>(base, method, path, token, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const PASS = "pass-1234";
async function newGroup(base: string, groupName: string, displayName: string, token?: string, extra: object = {}) {
  const r = await ok<{ token?: string; membership: Membership }>(base, "POST", "/groups", token, { groupName, groupPassword: PASS, displayName, ...extra });
  return { token: (r.token ?? token)!, membership: r.membership };
}
async function joinGroup(base: string, groupName: string, displayName: string, token?: string, groupPassword = PASS) {
  const r = await ok<{ token?: string; membership: Membership }>(base, "POST", "/groups/join", token, { groupName, groupPassword, displayName });
  return { token: (r.token ?? token)!, membership: r.membership };
}

// ---- stack 1's database (test setup only: which city a round asks, and scenario cities) ----
function db() {
  const d = new DatabaseSync(process.env.MAPTAP_REQ_DB!);
  d.exec("PRAGMA busy_timeout = 5000");
  return d;
}
function roundCities(gameId: string): number[] {
  const d = db();
  try {
    return (d.prepare("SELECT city_id FROM rounds WHERE game_id = ? ORDER BY idx").all(gameId) as { city_id: number }[]).map((r) => r.city_id);
  } finally {
    d.close();
  }
}
function setRoundCities(gameId: string, ids: number[]) {
  const d = db();
  try {
    ids.forEach((id, idx) => d.prepare("UPDATE rounds SET city_id = ? WHERE game_id = ? AND idx = ?").run(id, gameId, idx));
  } finally {
    d.close();
  }
}

/** Plays every remaining round of a game through the API, guessing `guessFor(truth city)`. Returns the finished game and all results. */
async function playApi(base: string, token: string, groupId: string, guessFor: (c: City) => LatLng = (c) => ({ lat: c.lat + 1, lng: c.lng })) {
  let game = await ok<Game>(base, "POST", `/groups/${groupId}/games`, token);
  const ids = base === API1 ? roundCities(game.id) : [];
  const results: RoundResult[] = [];
  while (game.status === "in_progress") {
    const idx = game.current!.index;
    const city = base === API1 ? cityById.get(ids[idx]!)! : ({ lat: 0, lng: 0 } as City);
    const r = await ok<{ result: RoundResult; game: Game }>(base, "POST", `/groups/${groupId}/games/${game.id}/guesses`, token, {
      roundIndex: idx,
      guess: clampLatLng(guessFor(city)),
    });
    results.push(r.result);
    game = r.game;
  }
  return { game, results, cityIds: ids };
}
const clampLatLng = (p: LatLng) => ({ lat: Math.max(-89.9, Math.min(89.9, p.lat)), lng: ((((p.lng + 180) % 360) + 360) % 360) - 180 });

// ---- browser helpers ----
async function openSignedIn(ctx: BrowserContext, base: string, token: string, groupId: string, opts: { clock?: boolean; hash?: string } = {}) {
  await ctx.addInitScript(
    ([t, g]) => {
      if (!sessionStorage.getItem("req-seeded")) {
        localStorage.setItem("maptap.token", t!);
        localStorage.setItem("maptap.group", g!);
        sessionStorage.setItem("req-seeded", "1");
      }
    },
    [token, groupId],
  );
  const page = await ctx.newPage();
  if (opts.clock) await page.clock.install();
  await page.goto(`${base}/${opts.hash ?? "#/"}`);
  return page;
}
const seamReady = (page: Page) => page.waitForFunction(() => (window as any).__maptap?.ready === true, null, { timeout: 60_000 });
const toScreen = (page: Page, p: LatLng) => page.evaluate(({ lat, lng }) => (window as any).__maptap.latLngToScreen(lat, lng) as Point | null, p);
const getPin = (page: Page) => page.evaluate(() => (window as any).__maptap.getPin() as LatLng | null);
const getView = (page: Page) => page.evaluate(() => (window as any).__maptap.view() as LatLng & { altitude: number });
const setView = (page: Page, v: LatLng & { altitude: number }) => page.evaluate((v) => (window as any).__maptap.setView(v), v);
const tiles = (page: Page) => page.evaluate(() => (window as any).__maptap.tiles());
/** Moves the camera, then waits until the tile layer has looked at the new view at rest and every tile it wants is done. */
async function viewAndTiles(page: Page, v: LatLng & { altitude: number }, timeout = 90_000) {
  const before = (await tiles(page)).updates;
  await setView(page, v);
  await waitStill(page);
  await expect.poll(async () => { const t = await tiles(page); return t.updates > before && t.pending === 0 && t.inFlight === 0; }, { timeout }).toBe(true);
}

async function pointer(page: Page, touch: boolean) {
  const cdp = await page.context().newCDPSession(page);
  let last: Point = { x: 0, y: 0 };
  const t = (type: string, touchPoints: Point[]) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  const m = (type: string, p: Point, buttons: number) => cdp.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: "left", buttons, clickCount: 1 });
  return {
    down: async (p: Point) => {
      last = p;
      if (touch) return t("touchStart", [p]);
      await m("mouseMoved", p, 0);
      return m("mousePressed", p, 1);
    },
    move: (p: Point) => {
      last = p;
      return touch ? t("touchMove", [p]) : m("mouseMoved", p, 1);
    },
    up: () => (touch ? t("touchEnd", []) : m("mouseReleased", last, 0)),
    second: (p: Point) => t("touchStart", [last, p]),
    secondMove: (a: Point, b: Point) => t("touchMove", [a, b]),
    wheel: (p: Point, deltaY: number) => cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: p.x, y: p.y, deltaX: 0, deltaY }),
  };
}
/** A real-time hold, 900 ms (threshold 450). */
async function hold(page: Page, p: Point, touch: boolean) {
  const ptr = await pointer(page, touch);
  await ptr.down(p);
  await page.waitForTimeout(900);
  await ptr.up();
}
function angle(a: LatLng, b: LatLng) {
  return haversine(a, b) / 111.195;
}
async function waitStill(page: Page) {
  let prev = await getView(page);
  await expect
    .poll(async () => {
      await page.waitForTimeout(200);
      const next = await getView(page);
      const still = angle(prev, next) < 0.005 && Math.abs(prev.altitude - next.altitude) < 1e-4;
      prev = next;
      return still;
    }, { timeout: 30_000 })
    .toBe(true);
}
const lockIn = (page: Page) => page.getByRole("button", { name: "Lock in guess" });

/** Flies the camera onto `target` at `altitude`, holds exactly there, checks the pin landed within `maxKm`. */
async function holdOn(page: Page, target: LatLng, altitude: number, touch = false, maxKm = 1) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await setView(page, { ...target, altitude });
    await waitStill(page);
    const p = await toScreen(page, target);
    expect(p).not.toBeNull();
    await hold(page, p!, touch);
    const pin = await getPin(page);
    if (pin && haversine(pin, target) <= maxKm) return pin;
    await page.waitForTimeout(500);
  }
  const pin = await getPin(page);
  throw new Error(`pin ${JSON.stringify(pin)} not within ${maxKm} km of ${JSON.stringify(target)}`);
}
async function lockAndRead(page: Page) {
  const resP = page.waitForResponse((r) => r.url().includes("/guesses") && r.request().method() === "POST");
  await lockIn(page).click();
  const res = await resP;
  expect(res.status()).toBe(200);
  return (await res.json()) as { result: RoundResult; game: Game };
}

test.describe.configure({ mode: "default" });

// =================================================================================================================
test("1 globe: imagery, drag rotates, zoom limits, tile fallback and volume", async ({ browser }) => {
  const { token, membership } = await newGroup(API1, `Globe ${RUN}`, "Globe");
  await ok(API1, "POST", `/groups/${membership.group.id}/games`, token);
  const ctx = await context(browser, "desktop");
  const page = await openSignedIn(ctx, WEB1, token, membership.group.id);
  await seamReady(page);
  await expect(page.getByText("Hold on the globe to place your guess")).toBeVisible();
  await waitStill(page);
  await shot(page, "1-play-fit");

  // Drag rotates.
  const before = await getView(page);
  const c = (await toScreen(page, before))!;
  const ptr = await pointer(page, false);
  await ptr.down(c);
  for (let i = 1; i <= 10; i++) await ptr.move({ x: c.x + i * 20, y: c.y });
  await ptr.up();
  await waitStill(page);
  const afterDrag = await getView(page);
  expect(angle(before, afterDrag), "drag turned the globe").toBeGreaterThan(5);
  expect(await getPin(page), "a drag placed no pin").toBeNull();

  // Wheel zoom in until it stops, then out until it stops.
  const mid = { x: 640, y: 400 };
  for (let i = 0; i < 60; i++) await ptr.wheel(mid, -400);
  await waitStill(page);
  const closest = (await getView(page)).altitude;
  for (let i = 0; i < 80; i++) await ptr.wheel(mid, 600);
  await waitStill(page);
  const farthest = (await getView(page)).altitude;
  fact("1.zoom", { closest, farthest, dragDegrees: angle(before, afterDrag) });
  expect(closest).toBeGreaterThan(0.05);
  expect(closest).toBeLessThan(0.08);
  expect(farthest).toBeLessThan(10);

  // Tile volume over a tour of close zooms, served by the fixture.
  const t0 = tileCount.requests;
  const tour: Record<string, unknown> = {};
  for (const [name, v] of [["oslo", { lat: 59.91, lng: 10.75 }], ["alps", { lat: 46.5, lng: 9.0 }], ["juarez", { lat: 31.74, lng: -106.46 }]] as const) {
    const s = tileCount.requests;
    await viewAndTiles(page, { ...v, altitude: 0.06 });
    tour[name] = { requests: tileCount.requests - s, ...(await tiles(page)) };
  }
  fact("1.tileTour", { total: tileCount.requests - t0, tour });
  expect(tileCount.requests - t0, "tile requests for three close views").toBeLessThan(250);
  await ctx.close();

  // Tiles fail: the base texture still shows the Earth, nothing breaks.
  const ctx2 = await context(browser, "desktop", "fail");
  const page2 = await openSignedIn(ctx2, WEB1, token, membership.group.id);
  await seamReady(page2);
  await setView(page2, { lat: 59.91, lng: 10.75, altitude: 0.06 });
  await waitStill(page2);
  await page2.waitForTimeout(2000);
  await shot(page2, "1-oslo-closest-tiles-failing");
  const t = await tiles(page2);
  fact("1.tilesFailing", t);
  await expect(page2.getByText("Hold on the globe to place your guess")).toBeVisible();
  await ctx2.close();
});

test("1b real GIBS tiles at the closest zoom (screenshots to inspect for borders and labels)", async ({ browser }) => {
  test.skip(OFFLINE, "REQ_OFFLINE=1");
  const { token, membership } = await newGroup(API1, `Real ${RUN}`, "Real");
  await ok(API1, "POST", `/groups/${membership.group.id}/games`, token);
  const ctx = await context(browser, { width: 1440, height: 900 }, "real");
  const page = await openSignedIn(ctx, WEB1, token, membership.group.id);
  await seamReady(page);
  const views: [string, LatLng, number][] = [
    ["oslo", { lat: 59.91, lng: 10.75 }, 0.06],
    ["oslo-mid", { lat: 59.91, lng: 10.75 }, 0.3],
    ["alps", { lat: 46.5, lng: 9.0 }, 0.06],
    ["el-paso-juarez", { lat: 31.74, lng: -106.46 }, 0.06],
    ["benelux", { lat: 51.0, lng: 4.5 }, 0.12],
  ];
  const seen: Record<string, unknown> = {};
  for (const [name, v, altitude] of views) {
    await viewAndTiles(page, { ...v, altitude });
    await page.waitForTimeout(800);
    seen[name] = await tiles(page);
    await shot(page, `1-real-${name}`);
  }
  fact("1.realTiles", seen);
  await ctx.close();
});

// =================================================================================================================
for (const device of ["desktop", "phone"] as const) {
  test(`2 hold to select in the Play screen (${device}), frozen clock`, async ({ browser }) => {
    const touch = device === "phone";
    const { token, membership } = await newGroup(API1, `Hold ${device} ${RUN}`, "Holder");
    await ok(API1, "POST", `/groups/${membership.group.id}/games`, token);
    const ctx = await context(browser, device);
    const page = await openSignedIn(ctx, WEB1, token, membership.group.id, { clock: true });
    await seamReady(page);
    await expect(page.getByText("Hold on the globe to place your guess")).toBeVisible();
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now + 50);
    const tick = (ms: number) => page.clock.runFor(ms);
    // 3 s of frozen frames: the orbit controls' damping tail is over, the camera counts as still.
    const settle = async () => { for (let i = 0; i < 30; i++) await tick(100); };
    const PARIS = { lat: 48.85, lng: 2.35 };
    const P = async () => (await toScreen(page, PARIS))!;
    const ptr = await pointer(page, touch);
    const outcome: Record<string, unknown> = {};
    const home = async () => { await setView(page, { ...PARIS, altitude: 1.2 }); await settle(); };
    let k = 0;
    /** A deliberate hold at a fresh spot, which must place the pin there: the gesture before it broke nothing. */
    const control = async (label: string) => {
      const t = { lat: 25 + k * 4, lng: -15 + k * 9 };
      k++;
      await setView(page, { ...t, altitude: 1.2 });
      await settle();
      await ptr.down((await toScreen(page, t))!);
      await tick(700);
      await ptr.up();
      await tick(400);
      const pin = await getPin(page);
      expect(pin, `hold after ${label}`).not.toBeNull();
      expect(angle(pin!, t), `hold after ${label} lands within 1 degree`).toBeLessThan(1);
      outcome[`control after ${label}`] = +angle(pin!, t).toFixed(4);
      await home();
      return pin;
    };
    /** Runs a gesture that must not drop or move a pin, then a control hold. */
    const mustNotPlace = async (label: string, gesture: () => Promise<void>) => {
      const before = await getPin(page);
      await home();
      await gesture();
      await tick(400);
      const after = await getPin(page);
      outcome[label] = after === null ? "no pin" : JSON.stringify(after) === JSON.stringify(before) ? "pin unchanged" : `PIN MOVED ${JSON.stringify(after)}`;
      expect(after, `${label} must not place or move a pin`).toEqual(before);
      await control(label);
    };
    await home();

    await mustNotPlace("quick press 150 ms", async () => {
      await ptr.down(await P());
      await tick(150);
      await ptr.up();
    });
    await mustNotPlace("move 12 px during a hold", async () => {
      const s = await P();
      await ptr.down(s);
      await tick(50);
      await ptr.move({ x: s.x + 12, y: s.y });
      await tick(800);
      await ptr.up();
    });
    await mustNotPlace("slow drag 20 px over 1.2 s", async () => {
      const s = await P();
      await ptr.down(s);
      for (let i = 1; i <= 20; i++) {
        await ptr.move({ x: s.x + i, y: s.y + i / 3 });
        await tick(60);
      }
      await tick(600);
      await ptr.up();
    });
    await mustNotPlace("flick then press while coasting", async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await home();
        const coast = await flickAndPress();
        if (coast > 0.05) return;
      }
      throw new Error("three flicks never left the globe coasting at the press");
    });
    async function flickAndPress() {
      const c = await P();
      const s = { x: c.x - 100, y: c.y };
      await ptr.down(s);
      for (let i = 1; i <= 6; i++) {
        await ptr.move({ x: s.x + i * 25, y: s.y });
        await tick(16);
      }
      await ptr.up();
      await tick(40);
      const moving = await getView(page);
      await tick(16);
      // Only press if the globe is still coasting, else a press here would be a legitimate hold.
      if (angle(moving, await getView(page)) < 0.002) return 0;
      const atPress = await getView(page);
      await ptr.down((await toScreen(page, atPress))!);
      await tick(700);
      const afterPress = await getView(page);
      await ptr.up();
      outcome.coastDegreesDuringPress = +angle(atPress, afterPress).toFixed(3);
      return angle(atPress, afterPress);
    }
    await mustNotPlace("pan then hold still without lifting", async () => {
      const s = await P();
      await ptr.down(s);
      for (let i = 1; i <= 6; i++) {
        await ptr.move({ x: s.x + i * 10, y: s.y + 3 * i });
        await tick(30);
      }
      await tick(1200);
      await ptr.up();
    });
    await mustNotPlace("camera zoom during a hold", async () => {
      await ptr.down(await P());
      await tick(150);
      const v = await getView(page);
      await setView(page, { ...v, altitude: v.altitude * 0.8 });
      await tick(700);
      await ptr.up();
    });

    // A hold places the pin within 1 degree; a second hold moves it; a quick press leaves it.
    await ptr.down(await P());
    await tick(700);
    await ptr.up();
    await tick(400);
    const pin1 = await getPin(page);
    expect(angle(pin1!, PARIS)).toBeLessThan(1);
    await expect(lockIn(page)).toBeVisible();
    const BERLIN = { lat: 52.52, lng: 13.4 };
    await ptr.down((await toScreen(page, BERLIN))!);
    await tick(700);
    await ptr.up();
    await tick(400);
    const pin2 = await getPin(page);
    expect(angle(pin2!, BERLIN)).toBeLessThan(1);
    outcome.holdThenSecondHold = { pin1, pin2 };

    // Last: a pinch (touch) or wheel (mouse) during a hold. Last because CDP's synthetic second finger can linger in
    // its touch state and make later holds in this page start as a second pointer.
    const s = await P();
    await ptr.down(s);
    await tick(120);
    if (touch) {
      await ptr.second({ x: s.x + 80, y: s.y + 80 });
      await ptr.secondMove({ x: s.x - 10, y: s.y - 10 }, { x: s.x + 120, y: s.y + 120 });
    } else {
      for (let i = 0; i < 3; i++) await ptr.wheel(s, -200);
    }
    await tick(700);
    await ptr.up();
    await tick(400);
    const pin3 = await getPin(page);
    outcome.pinchOrWheelDuringHold = pin3;
    // Touch: the pinch cancels the hold, the pin stays in Berlin. Mouse: the wheel is ignored while a button is down
    // (by design), so the hold completes where it was pressed.
    if (touch) expect(pin3, "a pinch during a hold does not move the pin").toEqual(pin2);
    else expect(angle(pin3!, PARIS)).toBeLessThan(1);
    fact(`2.${device}`, outcome);
    await page.clock.resume();
    await shot(page, `2-pin-${device}`);
    await ctx.close();
  });
}

// =================================================================================================================
const scenarios = JSON.parse(readFileSync(join(OUT, "scenarios.json"), "utf8")) as Record<
  string,
  { city: City; pin: LatLng; truthUnits: { region: Area; county: Area }; units: { country: string | null; state: Area; county: Area } }
>;
const EXPECTED_HITS: Record<string, [boolean, boolean, boolean]> = {
  exact: [true, true, true],
  otherCounty: [true, true, false],
  otherState: [true, false, false],
  otherCountry: [false, false, false],
  sea: [false, false, false],
  tokyo: [true, true, true],
};

/** Reads the result sheet and checks it against the API result and the formula. */
async function checkResultSheet(page: Page, key: string, r: RoundResult, cityId: number) {
  const city = cityById.get(cityId)!;
  expect(r.truth, "truth equals data/cities.json").toEqual({ lat: city.lat, lng: city.lng });
  const km = haversine(r.guess, r.truth);
  expect(Math.abs(km - r.distanceKm)).toBeLessThan(0.01);
  const [c, s, k] = EXPECTED_HITS[key]!;
  const expected = { distanceScore: distanceScore(km), countryBonus: c ? 50 : 0, stateBonus: s ? 30 : 0, countyBonus: k ? 20 : 0 };
  const total = expected.distanceScore + expected.countryBonus + expected.stateBonus + expected.countyBonus;
  expect({ distanceScore: r.distanceScore, countryBonus: r.countryBonus, stateBonus: r.stateBonus, countyBonus: r.countyBonus }, `${key}: API = formula`).toEqual(expected);
  expect(r.score).toBe(total);

  const sheet = page.locator(".result-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.locator(".distance-number")).toHaveText(int(r.distanceKm), { timeout: 10_000 });
  for (const [tier, pts] of [["country", r.countryBonus], ["state", r.stateBonus], ["county", r.countyBonus]] as const) {
    const seg = sheet.locator(`.scorebar-bonus[data-tier="${tier}"]`);
    await expect(seg).toHaveText(pts ? `+${pts}` : "");
    const row = sheet.locator(`.place[data-tier="${tier}"]`);
    expect(await row.getAttribute("data-earned"), `${key} ${tier} row earned`).toBe(pts ? "" : null);
  }
  const legend = (await sheet.locator(".bar-legend").textContent())!;
  expect(legend.startsWith(`${int(total)} points: ${int(expected.distanceScore)} of 100 for distance`), legend).toBe(true);
  // The true places named: from city-units.json (truthUnits), not from the API.
  const sc = scenarios[key]!;
  const truthCountry = countryName.get(city.country)!;
  await expect(sheet.locator('.place[data-tier="country"] .place-truth')).toHaveText(truthCountry);
  if (sc.truthUnits.region) await expect(sheet.locator('.place[data-tier="state"] .place-truth')).toHaveText(sc.truthUnits.region.name);
  if (sc.truthUnits.county) await expect(sheet.locator('.place[data-tier="county"] .place-truth')).toHaveText(sc.truthUnits.county.name);
  const sheetText = (await sheet.innerText()).replace(/\s+/g, " ");
  const sentence = (await sheet.locator(".result-sentence").textContent())!;
  return { key, km: +km.toFixed(2), api: { ...expected, score: r.score, areas: r.areas, guessCountry: r.guessCountryCode }, legend, sentence, sheetText };
}

test("3 scoring through the UI: exact, other county, other state, other country, sea; Tokyo Shinjuku", async ({ browser }) => {
  const { token, membership } = await newGroup(API1, `Score ${RUN}`, "Scorer");
  const gid = membership.group.id;
  const order = ["exact", "otherCounty", "otherState", "otherCountry", "sea"];
  const game = await ok<Game>(API1, "POST", `/groups/${gid}/games`, token);
  setRoundCities(game.id, order.map((k) => scenarios[k]!.city.id));
  const ctx = await context(browser, "desktop");
  const page = await openSignedIn(ctx, WEB1, token, gid);
  await seamReady(page);
  const report: unknown[] = [];
  let running = 0;
  let lastGame: Game | null = null;
  for (const [i, key] of order.entries()) {
    const sc = scenarios[key]!;
    await expect(page.locator(".hud .city")).toHaveText(sc.city.name);
    await expect(page.locator(".hud .country")).toHaveText(countryName.get(sc.city.country)!);
    const pin = await holdOn(page, sc.pin, key === "sea" ? 0.2 : 0.08, false, key === "exact" ? 1.5 : 1);
    const { result, game: g } = await lockAndRead(page);
    running += result.score;
    lastGame = g;
    expect(g.score).toBe(running);
    const row = await checkResultSheet(page, key, result, sc.city.id);
    await expect(page.locator(".running-score")).toHaveText(int(running));
    report.push({ ...row, pinOnGlobe: pin });
    await shot(page, `3-result-${i + 1}-${key}`);
    await page.getByRole("button", { name: i === 4 ? "See your game" : "Next city" }).click();
  }
  // Summary: one row per round, only earned bonuses carry a mark.
  const summary = page.locator(".summary-sheet");
  await expect(summary.locator(".summary-number")).toHaveText(int(running));
  const rows = summary.locator(".summary-rows .row");
  await expect(rows).toHaveCount(5);
  const final = { game: lastGame! };
  expect(final.game.status).toBe("finished");
  for (let i = 0; i < 5; i++) {
    const r = final.game.completed[i]!;
    for (const [tier, pts] of [["country", r.countryBonus], ["state", r.stateBonus], ["county", r.countyBonus]] as const)
      await expect(rows.nth(i).locator(`.bonus-mark[data-tier="${tier}"]`)).toHaveText(pts ? `+${pts}` : "");
    await expect(rows.nth(i).locator(".row-num.strong")).toContainText(int(r.score));
  }
  await page.waitForTimeout(1500); // the sheet slides up
  await shot(page, "3-summary");
  fact("3.scenarios", report);

  // Tokyo: a pin in Shinjuku more than 2 km from the city point is a county hit, not grace.
  const g2 = await ok<Game>(API1, "POST", `/groups/${gid}/games`, token);
  const filler = roundCities(g2.id).slice(1);
  setRoundCities(g2.id, [scenarios.tokyo!.city.id, ...filler]);
  await page.reload();
  await seamReady(page);
  await expect(page.locator(".hud .city")).toHaveText("Tokyo");
  const tPin = await holdOn(page, scenarios.tokyo!.pin, 0.06, false, 0.3);
  const { result } = await lockAndRead(page);
  expect(result.distanceKm).toBeGreaterThan(2);
  expect(result.areas.county.guess?.name).toBe("Shinjuku");
  const tokyoRow = await checkResultSheet(page, "tokyo", result, scenarios.tokyo!.city.id);
  fact("3.tokyo", { ...tokyoRow, pinOnGlobe: tPin });
  await shot(page, "3-result-tokyo");
  await ctx.close();
});

// =================================================================================================================
test("4 taken cities and variety through the API (GAMES_PER_DAY high)", async () => {
  const a = await newGroup(API1, `Variety A ${RUN}`, "Wanderer");
  const b = await newGroup(API1, `Variety B ${RUN}`, "Wanderer");
  const seen = new Set<number>();
  const perCountry = new Map<string, number>();
  const gameViolations: string[] = [];
  const all: number[] = [];
  for (let g = 0; g < 40; g++) {
    const { results, cityIds } = await playApi(API1, a.token, a.membership.group.id);
    // The API's truth coordinates name the same cities as the database ids.
    results.forEach((r, i) => expect(r.truth).toEqual({ lat: cityById.get(cityIds[i]!)!.lat, lng: cityById.get(cityIds[i]!)!.lng }));
    const cs = cityIds.map((id) => cityById.get(id)!.country);
    if (new Set(cs).size !== 5) gameViolations.push(`game ${g}: countries ${cs.join(",")}`);
    const conts = new Map<string, number>();
    cs.forEach((c) => conts.set(continentOf.get(c)!, (conts.get(continentOf.get(c)!) ?? 0) + 1));
    if ([...conts.values()].some((n) => n > 2)) gameViolations.push(`game ${g}: continents ${cs.map((c) => continentOf.get(c)).join(",")}`);
    for (const id of cityIds) {
      expect(seen.has(id), `city ${id} repeated`).toBe(false);
      seen.add(id);
      all.push(id);
      const c = cityById.get(id)!.country;
      perCountry.set(c, (perCountry.get(c) ?? 0) + 1);
    }
  }
  const datasetCount = new Map<string, number>();
  cities.forEach((c) => datasetCount.set(c.country, (datasetCount.get(c.country) ?? 0) + 1));
  const topDataset = [...datasetCount.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5);
  const datasetTop5Share = topDataset.reduce((s, [, n]) => s + n, 0) / cities.length;
  const observedOfThose = topDataset.reduce((s, [c]) => s + (perCountry.get(c) ?? 0), 0) / all.length;
  const topObserved = [...perCountry.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5);
  const observedTop5Share = topObserved.reduce((s, [, n]) => s + n, 0) / all.length;

  const otherMembership: number[] = [];
  for (let g = 0; g < 40; g++) otherMembership.push(...(await playApi(API1, b.token, b.membership.group.id)).cityIds);
  const overlap = otherMembership.filter((id) => seen.has(id));
  fact("4.variety", {
    rounds: all.length, distinct: seen.size, distinctCountries: perCountry.size, gameViolations,
    datasetTop5: topDataset, datasetTop5Share, observedShareOfDatasetTop5: observedOfThose, observedTop5: topObserved, observedTop5Share,
    otherMembershipOverlap: overlap.length, overlapExamples: overlap.slice(0, 5).map((id) => `${cityById.get(id)!.name}, ${cityById.get(id)!.country}`),
  });
  expect(seen.size).toBe(200);
  expect(gameViolations).toEqual([]);
  expect(observedOfThose).toBeLessThan(datasetTop5Share / 2);
});

// =================================================================================================================
test("5 one game per day (stack 2, default limit): played state, countdown to Oslo midnight, 409, no start", async ({ browser }) => {
  const { token, membership } = await newGroup(API2, `Daily ${RUN}`, "Daily", undefined, { creationPassword: CREATION });
  const gid = membership.group.id;
  expect((await ok<{ status: string }>(API2, "GET", `/groups/${gid}/today`, token)).status).toBe("available");
  await playApi(API2, token, gid);
  const today = await ok<{ status: string; nextAt: string }>(API2, "GET", `/groups/${gid}/today`, token);
  expect(today.status).toBe("played");
  const again = await call<{ error: { code: string } }>(API2, "POST", `/groups/${gid}/games`, token);
  expect(again.status).toBe(409);
  expect(again.body.error.code).toBe("already_played_today");
  // nextAt is the next midnight in Europe/Oslo.
  const osloParts = (d: Date) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(d).map((p) => [p.type, p.value]));
  const at = new Date(today.nextAt);
  const p = osloParts(at);
  const nowP = osloParts(new Date());
  const tomorrow = new Date(Date.UTC(+nowP.year!, +nowP.month! - 1, +nowP.day! + 1)).toISOString().slice(0, 10);
  fact("5.nextAt", { nextAt: today.nextAt, oslo: `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`, expectedDate: tomorrow });
  expect(`${p.hour}:${p.minute}:${p.second}`).toBe("00:00:00");
  expect(`${p.year}-${p.month}-${p.day}`).toBe(tomorrow);
  expect(at.getTime() - 1000 < Date.now() + 25 * 3600_000).toBe(true);

  for (const tz of ["Europe/Oslo", "America/New_York"]) {
    const ctx = await context(browser, tz === "Europe/Oslo" ? "phone" : "desktop", "fixture", { timezoneId: tz });
    const page = await ctx.newPage();
    await ctx.addInitScript(([t, g]) => { localStorage.setItem("maptap.token", t!); localStorage.setItem("maptap.group", g!); }, [token, gid]);
    await page.goto(`${WEB2}/#/`);
    const sheet = page.locator(".summary-sheet");
    await expect(sheet).toBeVisible();
    await expect(sheet.locator(".next-game-line")).toContainText("Next game opens in");
    const when = (await sheet.locator(".next-game-when").textContent())!;
    const local = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
    expect(when).toContain(local);
    await expect(page.getByRole("button", { name: /Play today/ })).toHaveCount(0);
    // Leave Play and come back: still no way to start.
    await page.getByRole("link", { name: "Board" }).click();
    await page.getByRole("link", { name: "Play" }).click();
    await expect(sheet).toBeVisible();
    await expect(page.getByRole("button", { name: /Play today/ })).toHaveCount(0);
    fact(`5.played.${tz}`, { left: await sheet.locator(".next-game-left").textContent(), when });
    await page.waitForTimeout(1500);
    await shot(page, `5-played-${tz.replace("/", "-")}`);
    await ctx.close();
  }
});

// =================================================================================================================
async function fillEnter(page: Page, mode: "Create a group" | "Join a group", v: { group: string; password: string; name: string }) {
  // Under load the first click can land before React has hydrated the welcome sheet, so retry until the form opens.
  await expect(async () => {
    if (!(await page.getByLabel("Group name").isVisible())) await page.getByRole("button", { name: mode, exact: true }).first().click({ timeout: 5000 });
    await expect(page.getByLabel("Group name")).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 60_000 });
  await page.getByLabel("Group name").fill(v.group);
  await page.getByLabel("Group password").fill(v.password);
  await page.getByLabel("Your name in this group").fill(v.name);
  await page.locator("form").getByRole("button", { name: mode === "Create a group" ? "Create a group" : "Join the group" }).click();
}
const storage = (page: Page) => page.evaluate(() => ({ token: localStorage.getItem("maptap.token"), group: localStorage.getItem("maptap.group") }));
const gotoYou = async (page: Page) => {
  await page.getByRole("link", { name: "You" }).click();
  await expect(page.locator(".you-sheet")).toBeVisible();
};

test("6 groups through the UI: create, wrong then right password, two groups, names per group, admin rename and password, member 403, creation password", async ({ browser }) => {
  const g1 = `Fjord ${RUN}`, g2 = `Delta ${RUN}`;
  const A = await (await context(browser, "desktop")).newPage();
  await A.goto(`${WEB1}/`);
  await fillEnter(A, "Create a group", { group: g1, password: "fjord-pass", name: "Alex" });
  await expect(A.getByRole("button", { name: "Play today's five cities" })).toBeVisible();
  const aStore = await storage(A);
  expect(aStore.token).toMatch(/^mt_[A-Za-z0-9_-]{43}$/);

  const B = await (await context(browser, "phone")).newPage();
  await B.goto(`${WEB1}/`);
  await fillEnter(B, "Join a group", { group: g1, password: "wrong-pass", name: "Sam" });
  await expect(B.getByText("That password does not match this group.")).toBeVisible();
  expect(await storage(B)).toEqual({ token: null, group: null });
  await shot(B, "6-join-wrong-password-phone");
  await B.getByLabel("Group password").fill("fjord-pass");
  await B.locator("form").getByRole("button", { name: "Join the group" }).click();
  await expect(B.getByRole("button", { name: "Play today's five cities" })).toBeVisible();
  const bToken = (await storage(B)).token!;

  // A creates a second group from You; B joins it under another name, same token.
  await gotoYou(A);
  await A.getByRole("link", { name: "Create or join another group" }).click();
  await fillEnter(A, "Create a group", { group: g2, password: "delta-pass", name: "Alex" });
  await expect(A.locator(".hud .city")).toHaveText(g2);
  await gotoYou(B);
  await B.getByRole("link", { name: "Create or join another group" }).click();
  await fillEnter(B, "Join a group", { group: g2, password: "delta-pass", name: "Robin" });
  await expect(B.locator(".hud .city")).toHaveText(g2);
  expect((await storage(B)).token).toBe(bToken);
  await gotoYou(B);
  await expect(B.locator(".group-rows .row-name")).toHaveText([g1, g2]);
  await expect(B.locator(".group-rows .row-sub")).toHaveText(["As Sam", "As Robin"]);
  await shot(B, "6-you-two-groups-phone");

  // Same display name in two groups works; twice in one does not (case-insensitive).
  const C = await (await context(browser, "desktop")).newPage();
  await C.goto(`${WEB1}/`);
  await fillEnter(C, "Join a group", { group: g2, password: "delta-pass", name: "Sam" });
  await expect(C.getByRole("button", { name: "Play today's five cities" })).toBeVisible();
  const D = await (await context(browser, "desktop")).newPage();
  await D.goto(`${WEB1}/`);
  await fillEnter(D, "Join a group", { group: g1, password: "fjord-pass", name: "sam" });
  await expect(D.getByText("Someone in this group already uses that name.")).toBeVisible();
  expect((await storage(D)).token).toBeNull();
  await shot(D, "6-name-taken");

  // Admin renames g1 and changes its password in You.
  const aMe = await ok<{ memberships: Membership[] }>(API1, "GET", "/me", aStore.token);
  const g1Id = aMe.memberships.find((m) => m.group.name === g1)!.group.id;
  await gotoYou(A);
  await A.locator(".group-rows .row-button", { hasText: g1 }).click();
  await expect(A.locator("#you-title")).toHaveText(g1);
  await expect(A.getByText("Group settings")).toBeVisible();
  const renamed = `Fjord renamed ${RUN}`;
  await A.getByLabel("Group name", { exact: true }).fill(renamed);
  await A.getByRole("button", { name: "Rename group" }).click();
  await expect(A.getByRole("status").filter({ hasText: /^Renamed$/ })).toBeVisible();
  await A.getByLabel("New group password").fill("fjord-new");
  await A.getByRole("button", { name: "Change password" }).click();
  await expect(A.getByText("Password changed. Tell your group the new one.")).toBeVisible();
  await expect(A.locator("#you-title")).toHaveText(renamed);
  await shot(A, "6-admin-settings");
  const E = await (await context(browser, "desktop")).newPage();
  await E.goto(`${WEB1}/`);
  await fillEnter(E, "Join a group", { group: renamed, password: "fjord-pass", name: "Eve" });
  await expect(E.getByText("That password does not match this group.")).toBeVisible();
  await E.getByLabel("Group password").fill("fjord-new");
  await E.locator("form").getByRole("button", { name: "Join the group" }).click();
  await expect(E.getByRole("button", { name: "Play today's five cities" })).toBeVisible();

  // Member sees no admin controls and gets 403 on PATCH. B's open page still shows the old name (no refresh
  // without a reload), so record that, then reload.
  fact("6.memberSeesOldNameBeforeReload", await B.locator(".group-rows .row-name").allTextContents());
  await B.reload();
  await gotoYou(B);
  await B.locator(".group-rows .row-button", { hasText: renamed }).click();
  await expect(B.locator("#you-title")).toHaveText(renamed);
  await expect(B.getByText("Group settings")).toHaveCount(0);
  await expect(B.getByRole("button", { name: "Rename group" })).toHaveCount(0);
  const patch = await call(API1, "PATCH", `/groups/${g1Id}`, bToken, { name: "Hijacked" });
  expect(patch.status).toBe(403);

  // GROUP_CREATION_PASSWORD on stack 2.
  const F = await (await context(browser, "desktop")).newPage();
  await F.goto(`${WEB2}/`);
  await fillEnter(F, "Create a group", { group: `Gated ${RUN}`, password: "gated-pass", name: "Gina" });
  await expect(F.getByLabel("Creation password")).toBeVisible();
  await expect(F.getByText("This server asks for a creation password.")).toBeVisible();
  expect((await storage(F)).token).toBeNull();
  await shot(F, "6-creation-password-asked");
  await F.getByLabel("Creation password").fill("nope-nope");
  await F.locator("form").getByRole("button", { name: "Create a group" }).click();
  await expect(F.getByText("That creation password is not right. Ask whoever runs this server.")).toBeVisible();
  await F.getByLabel("Creation password").fill(CREATION);
  await F.locator("form").getByRole("button", { name: "Create a group" }).click();
  await expect(F.getByRole("button", { name: "Play today's five cities" })).toBeVisible();
  fact("6.groups", { g1, renamed, g2, patchStatus: patch.status });
  for (const p of [A, B, C, D, E, F]) await p.context().close();
});

// =================================================================================================================
test("7 device link: desktop to phone, fragment cleared, resume same round, double guess, corrupt token, sign out", async ({ browser }) => {
  const { token, membership } = await newGroup(API1, `Link ${RUN}`, "Linker");
  const other = await newGroup(API1, `Link two ${RUN}`, "Linker2", token);
  const gid = membership.group.id;
  const desk = await context(browser, "desktop", "fixture", { permissions: ["clipboard-read", "clipboard-write"] });
  const A = await openSignedIn(desk, WEB1, token, gid);
  await A.getByRole("button", { name: "Play today's five cities" }).click();
  await seamReady(A);
  await expect(A.locator('.marker[data-kind="current"]')).toHaveText("1");
  // Round 1 on A through the UI.
  const v = await getView(A);
  await holdOn(A, { lat: v.lat, lng: v.lng }, 1.5, false, 50);
  await lockAndRead(A);
  await A.getByRole("button", { name: "Next city" }).click();
  await expect(A.locator('.marker[data-kind="current"]')).toHaveText("2");
  const cityOnA = await A.locator(".hud .city").textContent();

  await gotoYou(A);
  await A.getByRole("button", { name: "Copy link" }).click();
  await expect(A.getByRole("button", { name: "Copied" }).or(A.getByLabel("Device link"))).toBeVisible();
  const link = (await A.getByRole("button", { name: "Copied" }).isVisible())
    ? await A.evaluate(() => navigator.clipboard.readText())
    : await A.getByLabel("Device link").inputValue();
  expect(link).toBe(`${WEB1}/#/join/${token}`);

  const phone = await context(browser, "phone");
  const B = await phone.newPage();
  await B.goto(link);
  await expect(B.locator('.marker[data-kind="current"]')).toHaveText("2");
  await expect(B.locator(".hud .city")).toHaveText(cityOnA!);
  expect(B.url()).not.toContain(token);
  expect(await B.evaluate(() => location.hash)).not.toContain("join");
  const st = await storage(B);
  expect(st.token).toBe(token);
  expect(st.group).toBeTruthy();
  await shot(B, "7-phone-resumed");
  await gotoYou(B);
  await expect(B.locator(".group-rows .row-name")).toHaveText([membership.group.name, other.membership.group.name]);
  await B.reload();
  await expect(B.locator(".you-sheet")).toBeVisible();
  expect((await storage(B)).token).toBe(token);

  // Both devices on round 2: A answers first, B gets a clear message.
  await B.getByRole("link", { name: "Play" }).click();
  await A.getByRole("link", { name: "Play" }).click();
  await seamReady(B);
  await seamReady(A);
  const vb = await getView(B);
  await holdOn(B, { lat: vb.lat, lng: vb.lng }, 1.5, true, 80);
  const va = await getView(A);
  await holdOn(A, { lat: va.lat, lng: va.lng }, 1.5, false, 50);
  await lockAndRead(A);
  const resB = B.waitForResponse((r) => r.url().includes("/guesses"));
  await lockIn(B).click();
  expect((await resB).status()).toBe(409);
  await expect(B.getByText("This round was already answered on another device.")).toBeVisible();
  await expect(B.locator('.marker[data-kind="current"]')).toHaveText("3");
  await shot(B, "7-phone-conflict");

  // Corrupt token, reload: Welcome, no crash.
  await B.evaluate(() => localStorage.setItem("maptap.token", "mt_corrupt"));
  await B.reload();
  await expect(B.getByRole("button", { name: "Create a group" })).toBeVisible();
  const welcomeText = await B.locator(".welcome-sheet").innerText();
  fact("7.corruptToken", { welcomeText, storage: await storage(B) });
  await shot(B, "7-corrupt-token-welcome");

  // Sign out on A clears storage.
  await gotoYou(A);
  await A.getByRole("button", { name: "Sign out on this device" }).click();
  await A.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(A.getByRole("button", { name: "Create a group" })).toBeVisible();
  expect(await storage(A)).toEqual({ token: null, group: null });
  // The token still works on the server: sign out is local only.
  expect((await call(API1, "GET", "/me", token)).status).toBe(200);
  await desk.close();
  await phone.close();
});

// =================================================================================================================
test("8 leaderboard and stats equal an independent recomputation", async ({ browser }) => {
  const g = `Board ${RUN}`;
  const m1 = await newGroup(API1, g, "Ada");
  const m2 = await joinGroup(API1, g, "Bo");
  const m3 = await joinGroup(API1, g, "Cy");
  const outsider = await newGroup(API1, `Board other ${RUN}`, "Outsider");
  await playApi(API1, outsider.token, outsider.membership.group.id, (c) => c);
  const gid = m1.membership.group.id;
  const plan: [typeof m1, number[]][] = [
    [m1, [0.05, 2, 6]],
    [m2, [0.5, 1, 4, 9]],
    [m3, [3, 3]],
  ];
  const games = new Map<string, { score: number; finishedAt: string; results: RoundResult[]; cityIds: number[] }[]>();
  for (const [m, offsets] of plan) {
    const list = [];
    for (const off of offsets) {
      const { game, results, cityIds } = await playApi(API1, m.token, gid, (c) => ({ lat: c.lat + off, lng: c.lng + off }));
      list.push({ score: game.score, finishedAt: game.finishedAt!, results, cityIds });
    }
    games.set(m.membership.id, list);
  }
  // Move Bo's best game and Cy's first game to 10 days ago, so This week differs from All time.
  const boBest = games.get(m2.membership.id)!.reduce((a, b) => (b.score > a.score ? b : a));
  const old = new Date(Date.now() - 10 * 86400_000).toISOString();
  const d = db();
  const moveOld = (score: number, mid: string) => {
    const row = d.prepare("SELECT id FROM games WHERE membership_id = ? AND score = ? AND finished_at IS NOT NULL LIMIT 1").get(mid, score) as { id: string };
    d.prepare("UPDATE games SET finished_at = ?, created_at = ? WHERE id = ?").run(old, old, row.id);
  };
  moveOld(boBest.score, m2.membership.id);
  boBest.finishedAt = old;
  const cyFirst = games.get(m3.membership.id)![0]!;
  moveOld(cyFirst.score, m3.membership.id);
  cyFirst.finishedAt = old;
  d.close();

  const names = new Map([[m1.membership.id, "Ada"], [m2.membership.id, "Bo"], [m3.membership.id, "Cy"]]);
  const weekAgo = Date.now() - 7 * 86400_000;
  const expectBoard = (period: "all" | "week", sort: "best" | "avg" | "total") => {
    const rows = [...games.entries()].map(([id, list]) => {
      const l = list.filter((x) => period === "all" || Date.parse(x.finishedAt) >= weekAgo);
      const scores = l.map((x) => x.score);
      return { memberId: id, name: names.get(id)!, games: l.length, best: Math.max(...scores), avg: Math.round(scores.reduce((a, b) => a + b, 0) / (l.length || 1)), total: scores.reduce((a, b) => a + b, 0) };
    }).filter((r) => r.games > 0);
    return rows.sort((a, b) => b[sort] - a[sort]);
  };
  const ctx = await context(browser, "desktop");
  const page = await openSignedIn(ctx, WEB1, m1.token, gid, { hash: "#/leaderboard" });
  const boardRecord: Record<string, unknown> = {};
  for (const period of ["all", "week"] as const)
    for (const sort of ["best", "avg", "total"] as const) {
      await page.locator(".segment", { hasText: period === "all" ? "All time" : "This week" }).click();
      await page.locator(".segment", { hasText: { best: "Best game", avg: "Average", total: "Total" }[sort] }).click();
      const exp = expectBoard(period, sort);
      const rows = page.locator(".board-rows .row");
      await expect(rows).toHaveCount(exp.length);
      await expect(rows.locator(".row-name")).toHaveText(exp.map((r) => (r.name === "Ada" ? /^Ada/ : r.name)));
      await expect(rows.locator(".row-value")).toHaveText(exp.map((r) => int(r[sort])));
      const api = await ok<{ entries: { displayName: string; bestGame: number; avgGame: number; totalScore: number; games: number }[] }>(API1, "GET", `/groups/${gid}/leaderboard?period=${period}&sort=${sort}`, m1.token);
      expect(api.entries.map((e) => [e.displayName, e.games, e.bestGame, e.avgGame, e.totalScore])).toEqual(exp.map((r) => [r.name, r.games, r.best, r.avg, r.total]));
      boardRecord[`${period}/${sort}`] = exp.map((r) => `${r.name} ${r[sort]}`);
    }
  await expect(page.locator('.board-rows .row[aria-current="true"] .row-name')).toContainText("Ada");
  await expect(page.locator(".board-rows")).not.toContainText("Outsider");
  await shot(page, "8-board");
  fact("8.board", boardRecord);

  // Stats for Ada, recomputed from her own results.
  const mine = games.get(m1.membership.id)!;
  const rounds = mine.flatMap((x) => x.results.map((r, i) => ({ r, cityId: x.cityIds[i]! })));
  const by = new Map<string, { n: number; score: number; km: number; hit: number }>();
  const byCountry = new Map<string, { n: number; score: number; km: number; hit: number }>();
  for (const { r, cityId } of rounds) {
    const c = cityById.get(cityId)!;
    for (const [map, key] of [[by, continentOf.get(c.country)!], [byCountry, c.country]] as const) {
      const e = map.get(key) ?? { n: 0, score: 0, km: 0, hit: 0 };
      e.n++; e.score += r.score; e.km += r.distanceKm; e.hit += r.guessCountryCode === c.country ? 1 : 0;
      map.set(key, e);
    }
  }
  const stats = await ok<any>(API1, "GET", `/groups/${gid}/stats/me`, m1.token);
  const expStats = {
    games: mine.length,
    rounds: rounds.length,
    bestGame: Math.max(...mine.map((x) => x.score)),
    avgGame: mine.reduce((a, b) => a + b.score, 0) / mine.length,
    avgDistanceKm: rounds.reduce((a, b) => a + b.r.distanceKm, 0) / rounds.length,
    countryHitRate: rounds.filter(({ r, cityId }) => r.guessCountryCode === cityById.get(cityId)!.country).length / rounds.length,
  };
  expect(stats.games).toBe(expStats.games);
  expect(stats.rounds).toBe(expStats.rounds);
  expect(stats.bestGame).toBe(expStats.bestGame);
  expect(stats.avgGame).toBeCloseTo(expStats.avgGame, 0);
  expect(stats.avgDistanceKm).toBeCloseTo(expStats.avgDistanceKm, 0);
  expect(stats.countryHitRate).toBeCloseTo(expStats.countryHitRate, 3);
  expect(stats.timeline.map((t: any) => t.score)).toEqual(mine.map((x) => x.score));
  const contApi = Object.fromEntries(stats.byContinent.map((c: any) => [c.continent, [c.rounds, Math.round(c.avgScore), Math.round(c.avgDistanceKm)]]));
  const contMine = Object.fromEntries([...by.entries()].map(([k, e]) => [k, [e.n, Math.round(e.score / e.n), Math.round(e.km / e.n)]]));
  expect(contApi).toEqual(contMine);
  const ctryApi = Object.fromEntries(stats.byCountry.map((c: any) => [c.countryCode, [c.rounds, Math.round(c.avgScore)]]));
  const ctryMine = Object.fromEntries([...byCountry.entries()].map(([k, e]) => [k, [e.n, Math.round(e.score / e.n)]]));
  expect(ctryApi).toEqual(ctryMine);

  await page.getByRole("link", { name: "Stats" }).click();
  const sheet = page.locator(".stats-sheet");
  await expect(sheet.getByText("Strongest regions")).toBeVisible();
  const headline = (await sheet.locator(".headline-lines").innerText()).replace(/\s+/g, " ");
  expect(headline).toContain(`${expStats.games} games played, best game ${int(expStats.bestGame)} of 1,000.`);
  expect(headline).toContain(`Your pin lands ${kmText(expStats.avgDistanceKm)} from the city on average.`);
  expect(headline).toContain(`You land in the right country ${Math.round(expStats.countryHitRate * 100)}% of the time.`);
  const contRanked = [...by.entries()].map(([k, e]) => ({ k, avg: e.score / e.n, n: e.n })).sort((a, b) => b.avg - a.avg || b.n - a.n);
  const half = Math.floor(contRanked.length / 2);
  const CN: Record<string, string> = { AF: "Africa", AN: "Antarctica", AS: "Asia", EU: "Europe", NA: "North America", OC: "Oceania", SA: "South America" };
  const strongestNames = await sheet.locator(".region-rows").first().locator(".row-name").allTextContents();
  expect(strongestNames.slice(0, Math.min(half, 3))).toEqual(contRanked.slice(0, Math.min(half, 3)).map((c) => CN[c.k]));
  await expect(sheet.locator(".chart")).toBeVisible();
  await page.waitForTimeout(1500);
  await shot(page, "8-stats");
  fact("8.stats", { expStats, contMine, strongestNames, headline });
  await ctx.close();
});

// =================================================================================================================
test("9 persistence: the api restarts on the same sqlite file and everything survives", async ({ browser }) => {
  const a = await newGroup(API1, `Persist ${RUN}`, "Keeper");
  const gid = a.membership.group.id;
  const done = await playApi(API1, a.token, gid);
  const inProgress = await ok<Game>(API1, "POST", `/groups/${gid}/games`, a.token);
  await ok(API1, "POST", `/groups/${gid}/games/${inProgress.id}/guesses`, a.token, { roundIndex: 0, guess: { lat: 10, lng: 10 } });
  const snap = async () => ({
    me: await ok(API1, "GET", "/me", a.token),
    current: await ok<Game>(API1, "GET", `/groups/${gid}/games/current`, a.token),
    board: await ok(API1, "GET", `/groups/${gid}/leaderboard`, a.token),
    stats: await ok(API1, "GET", `/groups/${gid}/stats/me`, a.token),
  });
  const before = await snap();
  const pidBefore = execSync("lsof -t -nP -iTCP:8901 -sTCP:LISTEN").toString().trim();
  const cmd = execSync(`ps -o command= -p ${pidBefore}`).toString().trim();
  expect(cmd).toContain("src/server.ts");
  process.kill(Number(pidBefore), "SIGTERM");
  await expect.poll(async () => {
    try {
      const pid = execSync("lsof -t -nP -iTCP:8901 -sTCP:LISTEN").toString().trim();
      return pid && pid !== pidBefore ? (await fetch(`${API1}/health`)).status : 0;
    } catch {
      return 0;
    }
  }, { timeout: 30_000 }).toBe(200);
  const pidAfter = execSync("lsof -t -nP -iTCP:8901 -sTCP:LISTEN").toString().trim();
  const after = await snap();
  expect(after).toEqual(before);
  // Taken cities survive: the next game's cities are none of the six already assigned.
  // The game in progress resumes at round 2 after the restart (POST is idempotent); finish it, then start a new one.
  const resumed = await playApi(API1, a.token, gid);
  expect(resumed.game.id).toBe(inProgress.id);
  const next = await playApi(API1, a.token, gid);
  expect(next.game.id).not.toBe(inProgress.id);
  const ids = new Set([...done.cityIds, ...roundCities(inProgress.id)]);
  expect(next.cityIds.some((id) => ids.has(id))).toBe(false);
  // The UI on the same token lands in the same group.
  const ctx = await context(browser, "desktop");
  const page = await openSignedIn(ctx, WEB1, a.token, gid, { hash: "#/account" });
  await expect(page.locator("#you-title")).toHaveText(a.membership.group.name);
  fact("9.persistence", { pidBefore, pidAfter, current: after.current.current, completed: after.current.completed.length });
  await ctx.close();
});

// =================================================================================================================
test("10 production build: no seam, no sandbox, signup and one round by dragging and holding @prod", async ({ browser }) => {
  const ctx = await context(browser, "desktop");
  const page = await ctx.newPage();
  await page.goto(`${WEB1}/#/sandbox`);
  await page.waitForTimeout(2500);
  expect(await page.evaluate(() => typeof (window as any).__maptap)).toBe("undefined");
  const sandboxText = await page.locator("body").innerText();
  expect(await page.locator(".sandbox").count()).toBe(0);
  fact("10.sandboxRoute", sandboxText.slice(0, 200));
  await page.goto(`${WEB1}/#/`);
  await fillEnter(page, "Create a group", { group: `Prod ${RUN}`, password: "prod-pass", name: "Pat" });
  await page.getByRole("button", { name: "Play today's five cities" }).click();
  await expect(page.getByText("Hold on the globe to place your guess")).toBeVisible();
  await page.waitForTimeout(3000);
  const canvas = page.locator(".globe-mount canvas").first();
  const box = (await canvas.boundingBox())!;
  const c = { x: box.x + box.width / 2, y: box.y + box.height * 0.45 };
  const ptr = await pointer(page, false);
  await ptr.down(c);
  for (let i = 1; i <= 8; i++) await ptr.move({ x: c.x + i * 15, y: c.y });
  await ptr.up();
  await page.waitForTimeout(2500);
  await expect(lockIn(page)).toHaveCount(0);
  for (let attempt = 0; attempt < 3 && !(await lockIn(page).isVisible()); attempt++) {
    await hold(page, c, false);
    await page.waitForTimeout(600);
  }
  await expect(lockIn(page)).toBeVisible();
  const { result } = await lockAndRead(page);
  await expect(page.locator(".result-sheet .distance-number")).toHaveText(int(result.distanceKm), { timeout: 10_000 });
  await shot(page, "10-prod-result");
  fact("10.prodRound", { city: result.city, km: result.distanceKm, score: result.score });
  await ctx.close();
});

// =================================================================================================================
const VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 360, height: 640 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 1440, height: 900 },
];
test("12 layout at five viewports: every screen, clipped text and offscreen controls", async ({ browser }) => {
  const { token, membership } = await newGroup(API1, `Layout long group name ${RUN}`, "Bartholomew-Longname");
  const gid = membership.group.id;
  await joinGroup(API1, `Layout long group name ${RUN}`, "Second Player");
  // A finished game with a long city name, then one in progress on a long name.
  const g = await ok<Game>(API1, "POST", `/groups/${gid}/games`, token);
  const assigned = new Set(roundCities(g.id));
  const long = [...cities].filter((c) => !assigned.has(c.id)).sort((a, b) => b.name.length - a.name.length).slice(0, 10);
  setRoundCities(g.id, long.slice(0, 5).map((c) => c.id));
  await playApi(API1, token, gid);
  const g2 = await ok<Game>(API1, "POST", `/groups/${gid}/games`, token);
  setRoundCities(g2.id, long.slice(5, 10).map((c) => c.id));
  const findings: Record<string, unknown> = {};
  for (const vp of VIEWPORTS) {
    const name = `${vp.width}x${vp.height}`;
    const ctx = await context(browser, vp);
    const page = await openSignedIn(ctx, WEB1, token, gid);
    await seamReady(page);
    await waitStill(page);
    const audit = async (screen: string) => {
      await page.waitForTimeout(400);
      await shot(page, `12-${name}-${screen}`);
      findings[`${name} ${screen}`] = await page.evaluate(() => {
        const out: string[] = [];
        for (const el of Array.from(document.querySelectorAll<HTMLElement>("button, a, h1, h2, h3, p, span, li, input, label"))) {
          const cs = getComputedStyle(el);
          if (!el.offsetParent || cs.visibility === "hidden" || el.closest(".sr-only")) continue;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          const text = (el.innerText || (el as HTMLInputElement).value || "").trim().slice(0, 40);
          if (el.scrollWidth > el.clientWidth + 1 && cs.overflow !== "visible" && cs.textOverflow !== "ellipsis" && el.children.length === 0)
            out.push(`clipped: <${el.tagName.toLowerCase()} class="${el.className}"> "${text}"`);
          if ((el.tagName === "BUTTON" || el.tagName === "A") && (r.right > innerWidth + 1 || r.left < -1))
            out.push(`offscreen x: <${el.tagName.toLowerCase()}> "${text}"`);
        }
        return out;
      });
    };
    await audit("guessing");
    const v = await getView(page);
    await holdOn(page, { lat: v.lat, lng: v.lng }, 1.5, vp.width < 900, 80);
    await audit("pin");
    await lockAndRead(page);
    await page.waitForTimeout(2000);
    await audit("result");
    await page.getByRole("link", { name: "Board" }).click();
    await audit("board");
    await page.getByRole("link", { name: "Stats" }).click();
    await audit("stats");
    await page.getByRole("link", { name: "You" }).click();
    await audit("you");
    if (vp.width === 360) {
      const credits = await page.locator(".credits").innerText();
      fact("12.credits", credits);
      for (const s of ["GeoNames", "Natural Earth", "Blue Marble", "GIBS", "Overture", "OpenStreetMap", "ODbL", "geoBoundaries", "IBGE"]) expect(credits).toContain(s);
    }
    await ctx.close();
  }
  // Welcome and forms when signed out.
  for (const vp of VIEWPORTS) {
    const ctx = await context(browser, vp);
    const page = await ctx.newPage();
    await page.goto(`${WEB1}/`);
    await page.getByRole("button", { name: "Join a group" }).click();
    await page.locator("form").getByRole("button", { name: "Join the group" }).click();
    await page.waitForTimeout(500);
    await shot(page, `12-${vp.width}x${vp.height}-join-errors`);
    await ctx.close();
  }
  fact("12.layout", findings);
});

// =================================================================================================================
test("11 console errors and failed requests across the run (runs last)", async () => {
  // Expected: 4xx from forms (401 bad password, 409 name taken), 409 for the daily limit and the double guess, and
  // the browser's own console line for each of those responses.
  const expectedHttp = /^(POST \/api\/groups(\/join)? (401|409)|POST \/api\/groups\/[^/]+\/games 409|POST \/api\/groups\/[^/]+\/games\/[^/]+\/guesses 409|GET \/api\/me 401)$/;
  const problems = readProblems();
  const unexpected = problems.filter((p) => {
    if (p.kind === "http") return !expectedHttp.test(p.text);
    if (p.kind === "console") return !/Failed to load resource: the server responded with a status of (401|409)/.test(p.text);
    return true;
  });
  writeFileSync(join(OUT, PROD ? "problems-prod.json" : "problems.json"), JSON.stringify({ all: problems, unexpected }, null, 1));
  fact("11.problems", { total: problems.length, unexpected });
  expect(unexpected).toEqual([]);
});
