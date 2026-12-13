import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Game, GuessResponse, LeaderboardResponse, PeerScoresResponse, TodayResponse } from "@maptap/shared";
import { getPin, getView, screenOf, viewDelta, type LatLng } from "./globe-helpers.ts";

// Several members of one group, each in their own browser context (own localStorage, own account), against one api.
// Checks: the group's shared deal (same five cities in the same order for everyone, late joiners included, other
// groups independent) and the others' scores per city (only after your own guess, on the result sheet and the summary,
// numbers equal to the api and to each player's own result). Runs under playwright.multi-user.config.ts.
// Evidence (observed cities, scores, status codes, tokens for the restart check) goes to .scratch/multi-user/.

test.beforeEach(({}, info) => {
  test.skip(!info.project.metadata.multiUser, "needs its own api: run with -c e2e/playwright.multi-user.config.ts");
});
test.describe.configure({ mode: "serial" });

const root = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(root, ".scratch/multi-user");
mkdirSync(OUT, { recursive: true });
const RUN = Date.now().toString(36).slice(-5);
const GROUP = `Atlas ${RUN}`;
const OTHER = `other group ${RUN}`;
const PASS = "atlas-pass";
const CREATION = "mu-create";
const shot = (name: string) => join(OUT, `${name}.png`);

type City = { id: number; name: string; country: string; lat: number; lng: number };
const cities: City[] = JSON.parse(readFileSync(join(root, "apps/api/data/cities.json"), "utf8"));
const countries: { code: string; name: string }[] = JSON.parse(readFileSync(join(root, "apps/api/data/countries.json"), "utf8"));
const codeOf = new Map(countries.map((c) => [c.name, c.code]));
function truthOf(name: string, countryName: string): LatLng {
  const code = codeOf.get(countryName);
  const c = cities.find((x) => x.name === name && x.country === code);
  if (!c) throw new Error(`no city ${name}, ${countryName} in cities.json`);
  return { lat: c.lat, lng: c.lng };
}

// ---- api -------------------------------------------------------------------------------------------------------

let API = "";
async function api<T = unknown>(method: string, path: string, token?: string | null, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    /* empty body */
  }
  return { status: res.status, json: json as T };
}
async function ok<T>(method: string, path: string, token: string, body?: unknown): Promise<T> {
  const r = await api<T>(method, path, token, body);
  expect(r.status, `${method} ${path} -> ${JSON.stringify(r.json)}`).toBeLessThan(300);
  return r.json;
}

// ---- users -----------------------------------------------------------------------------------------------------

type User = {
  name: string;
  context: BrowserContext;
  page: Page;
  token: string;
  groupId: string;
  gameId: string;
  /** The city prompt the UI showed per round, as "City, Country". */
  shown: string[];
  results: GuessResponse["result"][];
  problems: string[];
};
const users: Record<string, User> = {};
const pinRetries: string[] = [];
const evidence: Record<string, unknown> = { run: RUN, group: GROUP, other: OTHER, statuses: {} as Record<string, number> };
const status = (label: string, code: number) => ((evidence.statuses as Record<string, number>)[label] = code);

async function newUser(browser: Browser, name: string): Promise<User> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const u: User = { name, context, page: null as unknown as Page, token: "", groupId: "", gameId: "", shown: [], results: [], problems: [] };
  users[name] = u;
  await focus(u);
  return u;
}

const closing = new WeakSet<Page>();
function watch(u: User, page: Page) {
  page.on("console", (m) => {
    if (m.type() === "error") u.problems.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => u.problems.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => {
    // Closing a page aborts its open requests (globe tiles mostly): that is the test closing it, not a failure.
    if (!closing.has(page)) u.problems.push(`requestfailed: ${r.method()} ${r.url()} ${r.failure()?.errorText}`);
  });
  page.on("response", (r) => {
    if (r.status() >= 400) u.problems.push(`http ${r.status()}: ${r.request().method()} ${r.url()}`);
  });
}

/**
 * Software WebGL renders every open globe on the CPU. With three or four players open at once the frames slow down so
 * much that holds and camera moves become unreliable (and freezing idle pages through CDP hung the next click), so
 * only the player being driven has a page open. Each context keeps its localStorage, so reopening a page is the same
 * person coming back to the app: it resumes the game in progress, or shows today's result.
 */
let focused: User | null = null;
async function focus(u: User) {
  if (focused === u && u.page && !u.page.isClosed()) return;
  for (const o of Object.values(users)) {
    if (o !== u && o.page && !o.page.isClosed()) {
      closing.add(o.page);
      await o.page.close();
    }
  }
  if (!u.page || u.page.isClosed()) {
    u.page = await u.context.newPage();
    watch(u, u.page);
    if (u.token) {
      await u.page.goto("/");
      await expect(u.page.locator(".play")).toHaveAttribute("data-play", /^(available|guessing|result|summary|played)$/);
    }
  }
  focused = u;
}
const ownerOf = (page: Page) => Object.values(users).find((x) => x.page === page)!;

/** Like waitForStill in globe-helpers, but gives up quietly after 20 s: the hold retries if the camera was still moving. */
async function settleCamera(page: Page) {
  let prev = await getView(page);
  for (let i = 0; i < 100; i++) {
    await page.waitForTimeout(200);
    const next = await getView(page);
    const d = viewDelta(prev, next);
    prev = next;
    if (d.degrees < 0.01 && d.altitude < 1e-4) return;
  }
}

async function session(u: User) {
  const s = await u.page.evaluate(() => ({ token: localStorage.getItem("maptap.token"), group: localStorage.getItem("maptap.group") }));
  expect(s.token, `${u.name} has a token`).toMatch(/^mt_/);
  u.token = s.token!;
  u.groupId = s.group!;
}

async function createGroupUI(u: User, groupName: string) {
  await focus(u);
  await u.page.goto("/");
  await u.page.getByRole("button", { name: "Create a group" }).click();
  await u.page.getByLabel("Group name").fill(groupName);
  await u.page.getByLabel("Group password").fill(PASS);
  await u.page.getByLabel("Your name in this group").fill(u.name);
  await u.page.locator("form").getByRole("button", { name: "Create a group" }).click();
  // The server asks for a creation password: the form shows the field after the first refusal.
  await expect(u.page.getByLabel("Creation password")).toBeVisible();
  await u.page.getByLabel("Creation password").fill(CREATION);
  await u.page.locator("form").getByRole("button", { name: "Create a group" }).click();
  await expect(u.page.getByRole("button", { name: "Play today's five cities" })).toBeVisible();
  await session(u);
}

async function joinGroupUI(u: User, groupName: string) {
  await focus(u);
  await u.page.goto("/");
  await u.page.getByRole("button", { name: "Join a group" }).click();
  await u.page.getByLabel("Group name").fill(groupName);
  await u.page.getByLabel("Group password").fill(PASS);
  await u.page.getByLabel("Your name in this group").fill(u.name);
  await u.page.locator("form").getByRole("button", { name: "Join the group" }).click();
  await expect(u.page.getByRole("button", { name: "Play today's five cities" })).toBeVisible();
  await session(u);
}

async function prompt(u: User) {
  const city = (await u.page.locator(".hud-city .city").textContent())!.trim();
  const country = (await u.page.locator(".hud-city .country").textContent())!.trim();
  return { city, country };
}

async function startUI(u: User) {
  await focus(u);
  const [res] = await Promise.all([
    u.page.waitForResponse((r) => r.request().method() === "POST" && /\/games$/.test(r.url())),
    u.page.getByRole("button", { name: "Play today's five cities" }).click(),
  ]);
  const game = (await res.json()) as Game;
  u.gameId = game.id;
  await expect(u.page.getByText("Hold on the globe to place your guess")).toBeVisible();
  await u.page.waitForFunction(() => window.__maptap?.ready === true);
  const p = await prompt(u);
  u.shown.push(`${p.city}, ${p.country}`);
  return game;
}

/** A mouse press held past the 450 ms threshold, through CDP like the globe specs. */
async function hold(page: Page, p: { x: number; y: number }) {
  const cdp = await page.context().newCDPSession(page);
  const mouse = (type: "mouseMoved" | "mousePressed" | "mouseReleased", buttons: number) => cdp.send("Input.dispatchMouseEvent", { type, ...p, button: "left", buttons, clickCount: 1 });
  await mouse("mouseMoved", 0);
  await mouse("mousePressed", 1);
  await page.waitForTimeout(800);
  await mouse("mouseReleased", 0);
  await cdp.detach();
}

// Degrees of latitude each player's pin sits off the true city, per round: varied so the best-first order changes.
const OFFSET: Record<string, number[]> = {
  Ada: [0.02, 3, 0.02, 1.0, 6],
  Bob: [1.2, 0.02, 2.5, 0.02, 0.5],
  Cara: [4, 1.0, 0.3, 5, 0.02],
};

/** Places the pin near the current city (offset by the player's table) and locks it in. Returns the guess response. */
async function guessUI(u: User, round: number): Promise<GuessResponse> {
  await focus(u);
  const page = u.page;
  await expect(page.locator('.marker[data-kind="current"]')).toHaveText(String(round + 1));
  const p = await prompt(u);
  if (u.shown.length === round) u.shown.push(`${p.city}, ${p.country}`);
  const truth = truthOf(p.city, p.country);
  const off = OFFSET[u.name]?.[round] ?? 2;
  const target = { lat: Math.max(-80, Math.min(80, truth.lat + (truth.lat > 70 ? -off : off))), lng: truth.lng };
  await page.waitForFunction(() => window.__maptap?.ready === true);
  await page.waitForTimeout(1200); // the pull back after the previous round
  const lockIn = page.getByRole("button", { name: "Lock in guess" });
  // A hold that lands while the camera still moves can drop the pin elsewhere (globe input is out of scope here):
  // hold again, which moves the pin, until it sits near the target.
  const near = (pin: LatLng | null) => !!pin && Math.abs(pin.lat - target.lat) < 1.5 && Math.abs(((pin.lng - target.lng + 540) % 360) - 180) < 1.5;
  for (let attempt = 0; attempt < 6; attempt++) {
    if ((await lockIn.isVisible()) && near(await getPin(page))) break;
    if (attempt > 0) pinRetries.push(`${u.name} round ${round + 1}: attempt ${attempt + 1}, pin ${JSON.stringify(await getPin(page))}, target ${JSON.stringify(target)}`);
    await page.evaluate((v) => window.__maptap!.setView(v), { ...target, altitude: 1.0 });
    await settleCamera(page);
    await hold(page, await screenOf(page, target));
    await page.waitForTimeout(300);
  }
  await expect(lockIn).toBeVisible();
  expect(near(await getPin(page)), `pin near target ${JSON.stringify(target)}: ${JSON.stringify(await getPin(page))}`).toBe(true);
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && /\/guesses$/.test(r.url())),
    lockIn.click(),
  ]);
  expect(res.status()).toBe(200);
  const body = (await res.json()) as GuessResponse;
  u.results[round] = body.result;
  await expect(page.locator(".result-sheet")).toBeVisible();
  return body;
}

async function nextUI(u: User, round: number) {
  await focus(u);
  // The result sheet is there only when the player stayed on the page since their guess; a reopened page has moved on.
  const button = u.page.getByRole("button", { name: round === 4 ? "See your game" : "Next city" });
  if (await u.page.locator(".result-sheet").isVisible()) await button.click();
  if (round < 4) {
    await expect(u.page.locator('.marker[data-kind="current"]')).toHaveText(String(round + 2));
    const p = await prompt(u);
    if (u.shown.length === round + 1) u.shown.push(`${p.city}, ${p.country}`);
  }
}

const peersOf = (u: User, gameId = u.gameId) => api<PeerScoresResponse>("GET", `/groups/${u.groupId}/games/${gameId}/peers`, u.token);

const ordinal = (n: number) => `${n}${["th", "st", "nd", "rd"][n % 100 >= 11 && n % 100 <= 13 ? 0 : n % 10] ?? "th"}`;
const fmt = (n: number) => n.toLocaleString("en");

/** The result sheet's others' scores equal the api's, best first, and each equals that player's own result score. */
async function expectResultPeers(u: User, round: number, others: User[]) {
  await focus(u);
  const sheet = u.page.locator(".result-sheet");
  const city = u.results[round]!.city;
  const mine = u.results[round]!.score;
  const peers = await peersOf(u);
  expect(peers.status).toBe(200);
  const fromApi = peers.json.rounds.find((r) => r.index === round)!;
  expect(fromApi, `peers has round ${round}`).toBeTruthy();
  // Independent expectation: the others' own result scores, best first (score, then distance, then name).
  const expected = others
    .map((o) => ({ name: o.name, score: o.results[round]!.score, km: o.results[round]!.distanceKm }))
    .sort((a, b) => b.score - a.score || a.km - b.km || a.name.localeCompare(b.name));
  expect(fromApi.scores.map((s) => [s.displayName, s.score])).toEqual(expected.map((e) => [e.name, e.score]));
  const headline = sheet.locator(".peers-headline");
  if (expected.length === 0) {
    await expect(headline).toHaveText(`Nobody else in ${GROUP} has played ${city} yet.`);
    await expect(sheet.locator(".peer")).toHaveCount(0);
  } else {
    const place = 1 + expected.filter((e) => e.score > mine).length;
    const tied = expected.some((e) => e.score === mine);
    await expect(headline).toHaveText(`You are ${tied ? "joint " : ""}${ordinal(place)} of ${expected.length + 1} in ${GROUP} on ${city}.`);
    await expect(sheet.locator(".peer .peer-name")).toHaveText(expected.map((e) => e.name));
    await expect(sheet.locator(".peer .peer-score")).toHaveText(expected.map((e) => fmt(e.score)));
  }
  return { city, mine, shown: expected };
}

/** Waits for the sheets' slide-in animations and a couple of frames, so a screenshot shows the settled screen. */
async function settle(page: Page) {
  await page.evaluate(() =>
    Promise.race([
      Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
      new Promise((r) => setTimeout(r, 4000)), // an endless animation must not hang the screenshot
    ]),
  );
  await page.waitForTimeout(1500);
}
async function snap(stale: Page, name: string, fullPage = false) {
  const owner = ownerOf(stale);
  await focus(owner);
  const page = owner.page;
  await settle(page);
  await page.screenshot({ path: shot(name), fullPage });
}

// ---- the scenarios ---------------------------------------------------------------------------------------------

test.beforeAll(async ({}, info) => {
  API = `http://localhost:${info.project.metadata.apiPort}/api`;
  evidence.db = info.project.metadata.db;
});

test.afterAll(async () => {
  evidence.users = Object.fromEntries(
    Object.values(users).map((u) => [
      u.name,
      { token: u.token, groupId: u.groupId, gameId: u.gameId, shown: u.shown, scores: u.results.map((r) => r?.score), problems: u.problems },
    ]),
  );
  evidence.pinRetries = pinRetries;
  writeFileSync(join(OUT, `evidence-${RUN}.json`), JSON.stringify(evidence, null, 2));
  writeFileSync(join(OUT, "evidence-latest.json"), JSON.stringify(evidence, null, 2));
  for (const u of Object.values(users)) await u.context.close();
});

test("1. Ada creates, Bob joins, both start; Cara joins late and starts; all see the same first city", async ({ browser }) => {
  const ada = await newUser(browser, "Ada");
  const bob = await newUser(browser, "Bob");
  const cara = await newUser(browser, "Cara");

  await createGroupUI(ada, GROUP);
  await joinGroupUI(bob, GROUP);
  expect(bob.groupId).toBe(ada.groupId);
  const adaGame = await startUI(ada);
  const bobGame = await startUI(bob);
  await joinGroupUI(cara, GROUP); // after Ada and Bob started
  expect(cara.groupId).toBe(ada.groupId);
  const caraGame = await startUI(cara);

  expect(new Set([adaGame.id, bobGame.id, caraGame.id]).size, "three separate games").toBe(3);
  for (const g of [adaGame, bobGame, caraGame]) expect(g.status).toBe("in_progress");
  const firsts = [ada, bob, cara].map((u) => u.shown[0]);
  evidence.firstCity = Object.fromEntries([ada, bob, cara].map((u) => [u.name, u.shown[0]]));
  expect(new Set(firsts).size, `first city per user: ${firsts.join(" | ")}`).toBe(1);

  // Cross-check with each token: /today is in progress at the same prompt.
  for (const u of [ada, bob, cara]) {
    const t = await ok<TodayResponse>("GET", `/groups/${u.groupId}/today`, u.token);
    expect(t.status).toBe("in_progress");
    if (t.status !== "in_progress" || t.game.status !== "in_progress") throw new Error("not in progress");
    expect(`${t.game.current.city}, ${t.game.current.country}`).toBe(u.shown[0]);
    expect(t.game.current.index).toBe(0);
    await snap(u.page, `s1-${u.name.toLowerCase()}-city1`);
  }
  // Nobody has guessed: the peers endpoint has no rounds for anyone.
  for (const u of [ada, bob, cara]) {
    const p = await peersOf(u);
    expect(p.status).toBe(200);
    expect(p.json.rounds).toEqual([]);
  }
});

test("2. Ada guesses city 1 first and sees the empty state; the api has round 1 only, with no scores", async () => {
  const { Ada: ada, Bob: bob } = users as Record<string, User>;
  await guessUI(ada!, 0);
  const r = await expectResultPeers(ada!, 0, []);
  await snap(ada!.page, "s2-ada-result-city1-empty");
  const p = await peersOf(ada!);
  expect(p.json.rounds).toHaveLength(1);
  expect(p.json.rounds[0]).toMatchObject({ index: 0, city: r.city, scores: [] });
  evidence.s2 = { adaPeers: p.json, headline: await ada!.page.locator(".result-sheet .peers-headline").textContent() };
  // Bob has not guessed: he must not learn Ada's score yet.
  const b = await peersOf(bob!);
  expect(b.json.rounds).toEqual([]);
});

test("3. Bob and Cara guess city 1 and see the others' scores best first, equal to the api and their own results", async () => {
  const { Ada: ada, Bob: bob, Cara: cara } = users as Record<string, User>;
  await guessUI(bob!, 0);
  const bobView = await expectResultPeers(bob!, 0, [ada!]);
  await snap(bob!.page, "s3-bob-result-city1");
  await guessUI(cara!, 0);
  const caraView = await expectResultPeers(cara!, 0, [ada!, bob!]);
  await snap(cara!.page, "s3-cara-result-city1");

  // Ada (already past the sheet) and Bob now see everyone through the api.
  const ap = await peersOf(ada!);
  const bp = await peersOf(bob!);
  const exp = (others: User[]) =>
    others
      .map((o) => ({ n: o.name, s: o.results[0]!.score, km: o.results[0]!.distanceKm }))
      .sort((a, b) => b.s - a.s || a.km - b.km || a.n.localeCompare(b.n))
      .map((x) => [x.n, x.s]);
  expect(ap.json.rounds[0]!.scores.map((s) => [s.displayName, s.score])).toEqual(exp([bob!, cara!]));
  expect(bp.json.rounds[0]!.scores.map((s) => [s.displayName, s.score])).toEqual(exp([ada!, cara!]));
  // The peer rows carry the same parts as each player's own result.
  for (const s of ap.json.rounds[0]!.scores) {
    const own = users[s.displayName]!.results[0]!;
    expect([s.distanceScore, s.countryBonus, s.stateBonus, s.countyBonus, s.score]).toEqual([
      own.distanceScore,
      own.countryBonus,
      own.stateBonus,
      own.countyBonus,
      own.score,
    ]);
    expect(Math.abs(s.distanceKm - own.distanceKm)).toBeLessThan(0.01);
  }
  evidence.s3 = {
    ownScores: Object.fromEntries([ada!, bob!, cara!].map((u) => [u.name, u.results[0]])),
    bobSheet: bobView,
    caraSheet: caraView,
    adaPeersRound1: ap.json.rounds[0],
    bobPeersRound1: bp.json.rounds[0],
  };
  for (const u of [ada!, bob!, cara!]) await nextUI(u, 0);
  expect(new Set([ada!, bob!, cara!].map((u) => u.shown[1])).size, "second city the same for all").toBe(1);
});

test("4. Cara cannot see city 3 scores before guessing it; auth and ownership checks", async ({ browser }) => {
  const { Ada: ada, Bob: bob, Cara: cara } = users as Record<string, User>;
  // Round 2 (city 2): everyone, in order.
  for (const u of [ada!, bob!, cara!]) {
    await guessUI(u, 1);
    await expectResultPeers(u, 1, [ada!, bob!, cara!].filter((o) => o !== u && o.results[1]));
    await nextUI(u, 1);
  }
  expect(new Set([ada!, bob!, cara!].map((u) => u.shown[2])).size, "third city the same for all").toBe(1);
  // Ada and Bob guess city 3; Cara has not.
  for (const u of [ada!, bob!]) {
    await guessUI(u, 2);
    await expectResultPeers(u, 2, [ada!, bob!].filter((o) => o !== u && o.results[2]));
  }
  const before = await api<PeerScoresResponse>("GET", `/groups/${cara!.groupId}/games/${cara!.gameId}/peers`, cara!.token);
  expect(before.status).toBe(200);
  expect(before.json.rounds.map((r) => r.index)).toEqual([0, 1]);
  const city3 = ada!.results[2]!.city;
  expect(JSON.stringify(before.json)).not.toContain(city3);
  evidence.s4 = { caraBefore: before.json, city3 };

  await guessUI(cara!, 2);
  await expectResultPeers(cara!, 2, [ada!, bob!]);
  const after = await peersOf(cara!);
  expect(after.json.rounds.map((r) => r.index)).toEqual([0, 1, 2]);
  expect(after.json.rounds[2]!.scores.map((s) => s.displayName).sort()).toEqual(["Ada", "Bob"]);
  (evidence.s4 as Record<string, unknown>).caraAfter = after.json.rounds[2];

  // Auth: no token, bad token, non-member, another member's game.
  const path = `/groups/${ada!.groupId}/games/${ada!.gameId}/peers`;
  status("peers no token", (await api("GET", path)).status);
  status("peers bad token", (await api("GET", path, `mt_${"x".repeat(43)}`)).status);
  status("peers Bob token on Ada's game", (await api("GET", path, bob!.token)).status);
  status("peers Cara token on Ada's game", (await api("GET", path, cara!.token)).status);
  status("peers unknown game id", (await api("GET", `/groups/${ada!.groupId}/games/nope/peers`, ada!.token)).status);

  const dan = await newUser(browser, "Dan");
  await createGroupUI(dan, OTHER);
  status("peers Dan (other group) on Ada's group+game", (await api("GET", path, dan.token)).status);
  status("peers Dan own group with Ada's game id", (await api("GET", `/groups/${dan.groupId}/games/${ada!.gameId}/peers`, dan.token)).status);
  status("today Dan on Ada's group", (await api("GET", `/groups/${ada!.groupId}/today`, dan.token)).status);
  status("leaderboard Dan on Ada's group", (await api("GET", `/groups/${ada!.groupId}/leaderboard`, dan.token)).status);
  status("start game Dan in Ada's group", (await api("POST", `/groups/${ada!.groupId}/games`, dan.token)).status);
  const s = evidence.statuses as Record<string, number>;
  expect(s["peers no token"]).toBe(401);
  expect(s["peers bad token"]).toBe(401);
  expect(s["peers Bob token on Ada's game"]).toBe(404);
  expect(s["peers Cara token on Ada's game"]).toBe(404);
  expect(s["peers unknown game id"]).toBe(404);
  expect(s["peers Dan (other group) on Ada's group+game"]).toBe(403);
  expect(s["peers Dan own group with Ada's game id"]).toBe(404);
  expect(s["today Dan on Ada's group"]).toBe(403);
  expect(s["leaderboard Dan on Ada's group"]).toBe(403);
  expect(s["start game Dan in Ada's group"]).toBe(403);

  await nextUI(ada!, 2);
  await nextUI(bob!, 2);
  await nextUI(cara!, 2);
});

test("5. everyone finishes; summaries list each city with the others' scores; leaderboard totals add up", async () => {
  const { Ada: ada, Bob: bob, Cara: cara } = users as Record<string, User>;
  const all = [ada!, bob!, cara!];
  // City 4: Cara first, then Ada, then Bob. City 5: Ada, Bob, Cara.
  for (const u of [cara!, ada!, bob!]) {
    await guessUI(u, 3);
    await expectResultPeers(u, 3, all.filter((o) => o !== u && o.results[3]));
    await nextUI(u, 3);
  }
  for (const u of all) {
    await guessUI(u, 4);
    await expectResultPeers(u, 4, all.filter((o) => o !== u && o.results[4]));
    if (u === cara) {
      // Layouts of a result sheet with two others' scores.
      const layout: Record<string, unknown> = {};
      for (const [w, h] of [[390, 844], [360, 640], [1440, 900]] as const) {
        await focus(u);
        await u.page.setViewportSize({ width: w, height: h });
        await u.page.waitForTimeout(600);
        await snap(u.page, `s8-result-${w}x${h}`);
        const peersBox = await u.page.locator(".result-sheet .peers").boundingBox();
        const actionsBox = await u.page.locator(".result-sheet .sheet-actions").boundingBox();
        const sheet = await u.page.locator(".result-sheet").evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, top: el.getBoundingClientRect().top }));
        // Visible without scrolling: inside the viewport, below the sheet's top and above the pinned button.
        const visibleBottom = Math.min(h, actionsBox?.y ?? h);
        const listBox = await u.page.locator(".result-sheet .peer-list").boundingBox();
        layout[`${w}x${h}`] = {
          peersBox,
          listBox,
          actionsBox,
          sheet,
          headlineVisible: !!peersBox && peersBox.y >= sheet.top && peersBox.y + 20 <= visibleBottom,
          scoresFullyVisible: !!listBox && listBox.y >= sheet.top && listBox.y + listBox.height <= visibleBottom,
        };
        if (!listBox || listBox.y + listBox.height > visibleBottom) {
          // scrollIntoView counts the list as visible under the pinned button, so scroll the sheet itself to its end.
          await u.page.locator(".result-sheet").evaluate((el) => (el.scrollTop = el.scrollHeight));
          await snap(u.page, `s8-result-${w}x${h}-scrolled`);
        }
      }
      evidence.s8result = layout;
      await u.page.setViewportSize({ width: 1280, height: 800 });
    }
    await nextUI(u, 4);
    await expect(u.page.locator(".summary-sheet")).toBeVisible();
  }
  // Same five cities in the same order, from the UI prompts and from the finished games.
  const games: Record<string, Game> = {};
  for (const u of all) {
    const t = await ok<TodayResponse>("GET", `/groups/${u.groupId}/today`, u.token);
    if (t.status === "available") throw new Error(`${u.name} today is available`);
    games[u.name] = t.game;
    expect(t.game.status).toBe("finished");
    expect(t.game.completed.map((r) => `${r.city}, ${r.country}`)).toEqual(u.shown);
  }
  evidence.fiveCities = Object.fromEntries(all.map((u) => [u.name, u.shown]));
  expect(bob!.shown).toEqual(ada!.shown);
  expect(cara!.shown).toEqual(ada!.shown);
  expect(new Set(ada!.shown).size).toBe(5);

  // Revisit (reload): the played summary lists each city with the others' scores, equal to the api.
  const summaries: Record<string, unknown> = {};
  for (const u of all) {
    await focus(u);
    await u.page.reload();
    const sheet = u.page.getByRole("region", { name: "Today's game" });
    await expect(sheet).toBeVisible();
    await expect(sheet.locator(".summary-row")).toHaveCount(5);
    const peers = (await peersOf(u)).json;
    expect(peers.rounds.map((r) => r.index)).toEqual([0, 1, 2, 3, 4]);
    const rows: unknown[] = [];
    for (let i = 0; i < 5; i++) {
      const row = sheet.locator(".summary-row").nth(i);
      await expect(row.locator(".row-name")).toHaveText(games[u.name]!.completed[i]!.city);
      const exp = all
        .filter((o) => o !== u)
        .map((o) => ({ n: o.name, s: o.results[i]!.score, km: o.results[i]!.distanceKm }))
        .sort((a, b) => b.s - a.s || a.km - b.km || a.n.localeCompare(b.n));
      expect(peers.rounds[i]!.scores.map((s) => [s.displayName, s.score])).toEqual(exp.map((e) => [e.n, e.s]));
      await expect(row.locator(".row-peers .peer-name")).toHaveText(exp.map((e) => e.n));
      await expect(row.locator(".row-peers .peer-score")).toHaveText(exp.map((e) => fmt(e.s)));
      rows.push({ city: games[u.name]!.completed[i]!.city, mine: u.results[i]!.score, others: exp.map((e) => `${e.n} ${e.s}`) });
    }
    await expect(sheet.locator(".summary-peers-empty")).toHaveCount(0);
    summaries[u.name] = { total: games[u.name]!.score, rows };
    await snap(u.page, `s5-${u.name.toLowerCase()}-summary`, true);
  }
  evidence.summaries = summaries;

  // Summary layouts for Ada.
  const layout: Record<string, unknown> = {};
  for (const [w, h] of [[390, 844], [360, 640], [1440, 900]] as const) {
    await focus(ada!);
    await ada!.page.setViewportSize({ width: w, height: h });
    await ada!.page.waitForTimeout(600);
    await snap(ada!.page, `s8-summary-${w}x${h}`);
    const firstPeers = await ada!.page.locator(".summary-row .row-peers").first().boundingBox();
    layout[`${w}x${h}`] = { firstRowPeers: firstPeers };
    await ada!.page.locator(".summary-row").last().scrollIntoViewIfNeeded();
    await snap(ada!.page, `s8-summary-${w}x${h}-scrolled`);
  }
  evidence.s8summary = layout;
  await ada!.page.setViewportSize({ width: 1280, height: 800 });

  // Leaderboard: each member's total and best game equal the sum of their five city scores.
  const board = await ok<LeaderboardResponse>("GET", `/groups/${ada!.groupId}/leaderboard?period=all&sort=total`, ada!.token);
  evidence.leaderboard = board.entries;
  expect(board.entries).toHaveLength(3);
  for (const u of all) {
    const sum = u.results.reduce((a, r) => a + r!.score, 0);
    expect(games[u.name]!.score).toBe(sum);
    const e = board.entries.find((x) => x.displayName === u.name)!;
    expect([e.games, e.totalScore, e.bestGame, e.avgGame]).toEqual([1, sum, sum, sum]);
  }
  await ada!.page.getByRole("link", { name: "Board" }).click();
  await ada!.page.waitForTimeout(800);
  await snap(ada!.page, "s5-ada-board");
});

test("6. a second group gets its own deal and sees nothing of Ada's group", async () => {
  const { Ada: ada, Dan: dan } = users as Record<string, User>;
  const g = await startUI(dan!);
  // Finish Dan's game through the api, to read all five cities.
  let game: Game = g;
  for (let i = 0; i < 5; i++) {
    game = (await ok<GuessResponse>("POST", `/groups/${dan!.groupId}/games/${g.id}/guesses`, dan!.token, { roundIndex: i, guess: { lat: 10, lng: 10 } })).game;
  }
  const danCities = game.completed.map((r) => `${r.city}, ${r.country}`);
  evidence.s6 = { danCities, adaCities: ada!.shown, overlap: danCities.filter((c) => ada!.shown.includes(c)) };
  expect(danCities[0]).toBe(dan!.shown[0]);
  // Dan's peers: his group has nobody else, so every round is empty even where a city overlaps Ada's group.
  const p = await peersOf(dan!);
  expect(p.json.rounds).toHaveLength(5);
  for (const r of p.json.rounds) expect(r.scores).toEqual([]);
  const board = await ok<LeaderboardResponse>("GET", `/groups/${dan!.groupId}/leaderboard`, dan!.token);
  expect(board.entries.map((e) => e.displayName)).toEqual(["Dan"]);
  // Ada's group's board does not list Dan.
  const adaBoard = await ok<LeaderboardResponse>("GET", `/groups/${ada!.groupId}/leaderboard`, ada!.token);
  expect(adaBoard.entries.map((e) => e.displayName)).not.toContain("Dan");
  await focus(dan!);
  await dan!.page.reload();
  await expect(dan!.page.getByRole("region", { name: "Today's game" })).toBeVisible();
  await expect(dan!.page.locator(".summary-peers-empty")).toHaveText(`Nobody else in ${OTHER} has played these cities yet.`);
  await snap(dan!.page, "s6-dan-summary");
});

test("9. no console errors, page errors or failed requests in any browser", async () => {
  const report = Object.fromEntries(Object.values(users).map((u) => [u.name, u.problems]));
  evidence.problems = report;
  // The first create attempt is refused with 400 bad_password on purpose (the creation password step).
  const unexpected = Object.values(users).flatMap((u) =>
    u.problems.filter((p) => !/http 40\d: POST .*\/api\/groups$/.test(p) && !/Failed to load resource: the server responded with a status of 40\d/.test(p)).map((p) => `${u.name}: ${p}`),
  );
  expect(unexpected).toEqual([]);
});
