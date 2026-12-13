// Scenario 7 of the multi-user verification: restart the api on the database the multi-user spec left behind, with
// GAMES_PER_DAY=3, and check that the group's deal and the peers data persist and that game N of the day is shared.
// Run after `MAPTAP_MU_DB=<path> npx playwright test -c e2e/playwright.multi-user.config.ts`:
//   node e2e/multi-user-restart.mts [.scratch/multi-user/evidence-latest.json]
// Starts and stops its own api processes (port 8852) by pid. Exits non-zero on the first failed check.
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = fileURLToPath(new URL("..", import.meta.url));
const evidencePath = process.argv[2] ?? join(root, ".scratch/multi-user/evidence-latest.json");
const ev = JSON.parse(readFileSync(evidencePath, "utf8"));
const PORT = 8852;
const API = `http://localhost:${PORT}/api`;
const out: Record<string, unknown> = { evidence: evidencePath, db: ev.db, checks: [] as string[] };
const checks = out.checks as string[];

function check(label: string, cond: boolean, detail?: unknown) {
  checks.push(`${cond ? "PASS" : "FAIL"} ${label}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`);
  console.log(checks.at(-1));
  if (!cond) {
    finish(1);
  }
}

let server: ChildProcess | null = null;
async function startApi(gamesPerDay: string) {
  server = spawn("node", ["src/server.ts"], {
    cwd: join(root, "apps/api"),
    env: { ...process.env, PORT: String(PORT), DATABASE_PATH: ev.db, GROUP_CREATION_PASSWORD: "mu-create", GAMES_PER_DAY: gamesPerDay },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout!.on("data", (d) => process.stdout.write(`[api ${server?.pid}] ${d}`));
  server.stderr!.on("data", (d) => process.stdout.write(`[api ${server?.pid} err] ${d}`));
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${API}/health`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("api did not start");
}
async function stopApi() {
  if (!server) return;
  const s = server;
  server = null;
  await new Promise<void>((resolve) => {
    s.once("exit", () => resolve());
    s.kill("SIGTERM");
  });
}
function finish(code: number) {
  writeFileSync(join(root, ".scratch/multi-user/restart-latest.json"), JSON.stringify(out, null, 2));
  void stopApi().then(() => process.exit(code));
}

async function api(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}
async function playAll(token: string, groupId: string, guess = { lat: 10, lng: 10 }) {
  const start = await api("POST", `/groups/${groupId}/games`, token);
  if (start.status >= 300) return { status: start.status, json: start.json, cities: [] as string[], game: null as any };
  let game = start.json;
  for (let i = game.completed.length; i < 5; i++) {
    game = (await api("POST", `/groups/${groupId}/games/${game.id}/guesses`, token, { roundIndex: i, guess })).json.game;
  }
  return { status: start.status, json: start.json, cities: game.completed.map((r: any) => `${r.city}, ${r.country}`) as string[], game };
}
const peersKey = (p: any) => JSON.stringify(p.rounds.map((r: any) => [r.index, r.city, r.scores.map((s: any) => [s.displayName, s.score])]));

const { Ada, Bob, Cara, Dan } = ev.users;
const G = Ada.groupId;

// Before the restart: what the database holds (the spec's api is stopped already).
const db = new DatabaseSync(ev.db, { readOnly: true });
const deals = db.prepare("SELECT group_id, game_day, seq, COUNT(*) AS n FROM group_deals GROUP BY group_id, game_day, seq").all();
db.close();
out.dealsBefore = deals;
check("group_deals holds one five-city deal per group (seq 0)", deals.length === 2 && deals.every((d: any) => d.n === 5 && d.seq === 0), deals);

await startApi("3");
out.pid1 = server!.pid;
const adaPeers = await api("GET", `/groups/${G}/games/${Ada.gameId}/peers`, Ada.token);
out.adaPeersAfterRestart = adaPeers.json;
check("Ada's peers after restart: 5 rounds, Bob and Cara on each", adaPeers.status === 200 && adaPeers.json.rounds.length === 5 && adaPeers.json.rounds.every((r: any) => r.scores.map((s: any) => s.displayName).sort().join() === "Bob,Cara"));
const cities1 = adaPeers.json.rounds.map((r: any) => r.city);
check("peers city order equals the cities Ada was shown", cities1.join("|") === Ada.shown.map((s: string) => s.split(", ")[0]).join("|"), cities1);
const board = await api("GET", `/groups/${G}/leaderboard?sort=total`, Ada.token);
out.boardAfterRestart = board.json.entries;
check("leaderboard persisted (3 entries)", board.json.entries.length === 3);

// A late joiner after the restart gets the group's game 1 deal.
const eve = await api("POST", "/groups/join", undefined, { groupName: ev.group, groupPassword: "atlas-pass", displayName: "Eve" });
check("Eve joins", eve.status === 200, eve.status);
const eveToken = eve.json.token;
const eveGame = await playAll(eveToken, G);
out.eveGame1 = eveGame.cities;
check("Eve's game 1 = the group's five cities, same order", eveGame.cities.join("|") === Ada.shown.join("|"), eveGame.cities);

// Game 2 of the day: Ada and Bob get the same five, none from game 1.
const ada2 = await playAll(Ada.token, G, { lat: 40, lng: 0 });
const bob2 = await playAll(Bob.token, G, { lat: -10, lng: 30 });
out.ada2 = ada2.cities;
out.bob2 = bob2.cities;
check("Ada starts game 2 (201)", ada2.status === 201, ada2.status);
check("Bob's game 2 = Ada's game 2", bob2.cities.join("|") === ada2.cities.join("|"), { ada2: ada2.cities, bob2: bob2.cities });
check("game 2 shares no city with game 1", ada2.cities.every((c) => !Ada.shown.includes(c)));
const bob2Peers = await api("GET", `/groups/${G}/games/${bob2.game.id}/peers`, Bob.token);
check("Bob's game 2 peers show only Ada, on every city", bob2Peers.json.rounds.every((r: any) => r.scores.map((s: any) => s.displayName).join() === "Ada"), peersKey(bob2Peers.json));

// Restart again: game 2's deal persists for Cara, and game 3 is the last one allowed.
await stopApi();
await startApi("3");
out.pid2 = server!.pid;
const bob2PeersAgain = await api("GET", `/groups/${G}/games/${bob2.game.id}/peers`, Bob.token);
check("Bob's game 2 peers unchanged after second restart", peersKey(bob2PeersAgain.json) === peersKey(bob2Peers.json));
const cara2 = await playAll(Cara.token, G, { lat: 0, lng: 0 });
out.cara2 = cara2.cities;
check("Cara's game 2 after restart = Ada's game 2", cara2.cities.join("|") === ada2.cities.join("|"), cara2.cities);
const cara2Peers = await api("GET", `/groups/${G}/games/${cara2.game.id}/peers`, Cara.token);
check("Cara's game 2 peers show Ada and Bob (not Eve, who played game 1 only)", cara2Peers.json.rounds.every((r: any) => r.scores.map((s: any) => s.displayName).sort().join() === "Ada,Bob"), peersKey(cara2Peers.json));
const ada3 = await playAll(Ada.token, G);
const bob3 = await playAll(Bob.token, G);
out.ada3 = ada3.cities;
check("game 3 shared too", ada3.cities.length === 5 && bob3.cities.join("|") === ada3.cities.join("|"), { ada3: ada3.cities, bob3: bob3.cities });
const ada4 = await api("POST", `/groups/${G}/games`, Ada.token);
check("Ada's 4th game refused with GAMES_PER_DAY=3", ada4.status === 409 && ada4.json?.error?.code === "already_played_today", { status: ada4.status, body: ada4.json });
const today = await api("GET", `/groups/${G}/today`, Ada.token);
check("Ada's today is played (game 3) with nextAt", today.json.status === "played" && today.json.game.id === ada3.game.id && !!today.json.nextAt, today.json.status);

// Dan's group is independent of all of this.
const danPeers = await api("GET", `/groups/${Dan.groupId}/games/${Dan.gameId}/peers`, Dan.token);
check("Dan's peers still empty", danPeers.json.rounds.every((r: any) => r.scores.length === 0));
check("Dan still 403 on Ada's group", (await api("GET", `/groups/${G}/games/${Ada.gameId}/peers`, Dan.token)).status === 403);

const db2 = new DatabaseSync(ev.db, { readOnly: true });
out.dealsAfter = db2.prepare("SELECT group_id, game_day, seq, COUNT(*) AS n FROM group_deals GROUP BY group_id, game_day, seq ORDER BY group_id, seq").all();
db2.close();
check("group_deals now has seq 0,1,2 for Ada's group", (out.dealsAfter as any[]).filter((d) => d.group_id === G).map((d) => d.seq).join() === "0,1,2", out.dealsAfter);
finish(0);
