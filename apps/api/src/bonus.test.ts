import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  BONUS_ROUNDS_PER_DAY,
  BonusGuessResponseSchema,
  BonusPeerScoresResponseSchema,
  BonusRoundSchema,
  BonusTodayResponseSchema,
  GameSchema,
  LeaderboardResponseSchema,
  MAX_BONUS_SCORE,
  StatsResponseSchema,
  TodayResponseSchema,
  haversineKm,
  scoreBonusRound,
  type BonusRound,
  type LatLng,
} from "@maptap/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DAY_MS, harness, perfect, water } from "./testing/harness.ts";
import { NORWAY_PLACES, placeByName } from "./testing/norway-fixtures.ts";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), "maptap-bonus-"));
  dirs.push(dir);
  return join(dir, "test.sqlite");
}

type H = ReturnType<typeof harness>;

/** A group with Ada and Bea, plus helpers for the bonus endpoints. */
async function group(h: H = harness()) {
  const ada = await h.createGroup("Fjell", "Ada");
  const g = ada.membership.group.id;
  const bea = await h.joinGroup("Fjell", "Bea");
  const today = (token: string) => h.expectOk(BonusTodayResponseSchema, 200, "GET", `/api/groups/${g}/bonus`, { token });
  const start = (token: string, status = 201) => h.expectOk(BonusRoundSchema, status, "POST", `/api/groups/${g}/bonus`, { token });
  const guess = (token: string, round: BonusRound, at: LatLng) =>
    h.expectOk(BonusGuessResponseSchema, 200, "POST", `/api/groups/${g}/bonus/${round.id}/guesses`, { token, body: { guess: at } });
  const peers = (token: string, round: BonusRound) =>
    h.expectOk(BonusPeerScoresResponseSchema, 200, "GET", `/api/groups/${g}/bonus/${round.id}/peers`, { token });
  const play = (token: string) => h.playGame(token, g, water);
  return { h, g, ada: ada.token!, bea: bea.token!, today, start, guess, peers, play };
}

const onPlace = (round: BonusRound): LatLng => {
  const p = placeByName(round.place);
  return { lat: p.lat, lng: p.lng };
};

describe("the daily bonus round", () => {
  it("is locked until the member has finished today's regular game", async () => {
    const { h, g, ada, today, play } = await group();
    expect(await today(ada)).toEqual({ status: "locked" });
    await h.expectError("bonus_locked", 409, "POST", `/api/groups/${g}/bonus`, { token: ada });

    // A game in progress is not enough.
    await h.expectOk(GameSchema, 201, "POST", `/api/groups/${g}/games`, { token: ada });
    await h.expectError("bonus_locked", 409, "POST", `/api/groups/${g}/bonus`, { token: ada });
    await play(ada);
    expect(await today(ada)).toEqual({ status: "available", index: 0, played: [] });
  });

  it("deals one Norwegian place, by name only, and resumes it rather than dealing another", async () => {
    const { h, g, ada, today, start, play } = await group();
    await play(ada);
    const raw = await h.call("POST", `/api/groups/${g}/bonus`, { token: ada });
    expect(raw.status).toBe(201);
    expect(Object.keys(raw.json as object).sort()).toEqual(["id", "index", "kind", "place"]);
    const round = BonusRoundSchema.parse(raw.json);
    expect(NORWAY_PLACES.map((p) => p.name)).toContain(round.place);
    expect(round.index).toBe(0);

    expect(await start(ada, 200)).toEqual(round);
    expect(await today(ada)).toEqual({ status: "in_progress", round, played: [] });
  });

  it("gives the whole group the same place, late joiners too", async () => {
    const { h, ada, bea, start, play } = await group();
    await play(ada);
    const adas = await start(ada);
    h.advance(6 * 60 * 60 * 1000);
    await play(bea);
    const beas = await start(bea);
    const cy = await h.joinGroup("Fjell", "Cy");
    await play(cy.token!);
    const cys = await start(cy.token!);
    expect([beas.place, cys.place]).toEqual([adas.place, adas.place]);
    expect(new Set([adas.id, beas.id, cys.id]).size).toBe(3);
  });

  it("scores on the Norway scale, with 60 for the county and 40 for the municipality", async () => {
    const { ada, bea, start, guess, play } = await group();
    await play(ada);
    await play(bea);
    const round = await start(ada);
    const place = placeByName(round.place);

    const exact = (await guess(ada, round, onPlace(round))).result;
    expect(exact).toMatchObject({ distanceScore: 100, countyBonus: 60, municipalityBonus: 40, score: MAX_BONUS_SCORE });
    expect(exact).toMatchObject({ place: place.name, truth: { lat: place.lat, lng: place.lng }, areas: { county: { truth: place.county } } });

    // About 56 km north: in the fake county (150 km), not in the fake municipality (15 km).
    const beas = await start(bea);
    const north = { lat: place.lat + 0.5, lng: place.lng };
    const km = haversineKm(north, place);
    const near = (await guess(bea, beas, north)).result;
    expect(near).toMatchObject({ ...scoreBonusRound(km, { county: true, municipality: false }), countyBonus: 60, municipalityBonus: 0 });
    expect(near.distanceScore).toBe(Math.round(100 * Math.exp(-(km - 2) / 130)));
    expect(near.areas.municipality).toEqual({ truth: place.municipality, guess: null });
  });

  it("never touches the game score or the game ranking, and shows bonus points apart", async () => {
    const { h, g, ada, bea, start, guess, play } = await group();
    const adaGame = (await h.playGame(ada, g, perfect)).game;
    const beaGame = (await play(bea)).game;
    const board = () => h.expectOk(LeaderboardResponseSchema, 200, "GET", `/api/groups/${g}/leaderboard?sort=total`, { token: ada });
    const before = await board();

    // Bea, who lost the game, gets a perfect bonus; Ada a poor one.
    const beas = await start(bea);
    await guess(bea, beas, onPlace(beas));
    const adas = await start(ada);
    const adaBonus = (await guess(ada, adas, { lat: -30, lng: -15 })).result;

    const after = await board();
    expect(after.entries.map((e) => [e.displayName, e.rank, e.totalScore, e.bestGame])).toEqual(
      before.entries.map((e) => [e.displayName, e.rank, e.totalScore, e.bestGame]),
    );
    expect(after.entries.map((e) => [e.displayName, e.bonusRounds, e.bonusTotal])).toEqual([
      ["Ada", 1, adaBonus.score],
      ["Bea", 1, 200],
    ]);
    expect(before.entries.every((e) => e.bonusRounds === 0 && e.bonusTotal === 0)).toBe(true);
    const today = await h.expectOk(TodayResponseSchema, 200, "GET", `/api/groups/${g}/today`, { token: bea });
    expect(today.status === "played" && today.game.score).toBe(beaGame.score);
    const stats = await h.expectOk(StatsResponseSchema, 200, "GET", `/api/groups/${g}/stats/me`, { token: ada });
    expect([stats.games, stats.rounds, stats.bestGame]).toEqual([1, 5, adaGame.score]);
  });

  it("allows BONUS_ROUNDS_PER_DAY rounds a day and one guess per round, then opens again with the next day's game", async () => {
    expect(BONUS_ROUNDS_PER_DAY).toBe(1);
    const { h, g, ada, today, start, guess, play } = await group(harness({ env: { GAMES_PER_DAY: "3" } }));
    await play(ada);
    const round = await start(ada);
    const result = (await guess(ada, round, onPlace(round))).result;
    await h.expectError("game_finished", 409, "POST", `/api/groups/${g}/bonus/${round.id}/guesses`, { token: ada, body: { guess: onPlace(round) } });
    await h.expectError("already_played_today", 409, "POST", `/api/groups/${g}/bonus`, { token: ada });
    // A second regular game the same day does not open a second bonus round.
    await play(ada);
    await h.expectError("already_played_today", 409, "POST", `/api/groups/${g}/bonus`, { token: ada });
    const played = await today(ada);
    expect(played).toEqual({ status: "played", played: [result], nextAt: "2026-12-01T23:00:00.000Z" });

    h.advance(DAY_MS);
    expect(await today(ada)).toEqual({ status: "locked" });
    await play(ada);
    expect((await start(ada)).place).not.toBe(round.place);
  });

  it("deals the group no place twice until it has had them all", async () => {
    const { h, ada, bea, start, guess, play } = await group();
    const seen: string[] = [];
    // Members take turns, so the rule holds for the group, not per member.
    for (let day = 0; day < NORWAY_PLACES.length + 1; day++) {
      const token = day % 2 === 0 ? ada : bea;
      await play(token);
      const round = await start(token);
      await guess(token, round, onPlace(round));
      seen.push(round.place);
      h.advance(DAY_MS);
    }
    expect(new Set(seen.slice(0, NORWAY_PLACES.length)).size).toBe(NORWAY_PLACES.length);
    expect(seen.slice(0, NORWAY_PLACES.length)).toContain(seen.at(-1));
  });

  it("validates guesses and rounds server-side", async () => {
    const { h, g, ada, bea, start, play } = await group();
    await play(ada);
    const round = await start(ada);
    const path = `/api/groups/${g}/bonus/${round.id}/guesses`;
    await h.expectError("invalid_request", 400, "POST", path, { token: ada, body: { guess: { lat: 91, lng: 0 } } });
    await h.expectError("invalid_request", 400, "POST", path, { token: ada, body: {} });
    // Bea cannot guess, or see, Ada's round.
    await h.expectError("not_found", 404, "POST", path, { token: bea, body: { guess: onPlace(round) } });
    await h.expectError("not_found", 404, "GET", `/api/groups/${g}/bonus/${round.id}/peers`, { token: bea });
    const outsider = await h.createGroup("Other", "Zed");
    await h.expectError("forbidden", 403, "GET", `/api/groups/${g}/bonus`, { token: outsider.token! });
    await h.expectError("unauthorized", 401, "POST", `/api/groups/${g}/bonus`);
  });

  it("shows the group's bonus scores only after the caller has guessed the place", async () => {
    const { h, ada, bea, start, guess, peers, play } = await group();
    await play(ada);
    await play(bea);
    const adas = await start(ada);
    const beas = await start(bea);

    // Nobody has guessed: nothing for anybody.
    expect(await peers(ada, adas)).toEqual({ roundId: adas.id, rounds: [] });
    const adaResult = (await guess(ada, adas, onPlace(adas))).result;
    expect(await peers(ada, adas)).toEqual({ roundId: adas.id, rounds: [{ index: 0, place: adas.place, scores: [] }] });

    // Ada has guessed, Bea not yet: Bea still sees nothing.
    expect(await peers(bea, beas)).toEqual({ roundId: beas.id, rounds: [] });
    h.advance(60_000);
    const beaResult = (await guess(bea, beas, { lat: onPlace(beas).lat + 1, lng: onPlace(beas).lng })).result;

    const beaSees = await peers(bea, beas);
    expect(beaSees.rounds[0]!.scores).toEqual([
      { memberId: expect.any(String), displayName: "Ada", distanceKm: adaResult.distanceKm, distanceScore: 100, countyBonus: 60, municipalityBonus: 40, score: 200 },
    ]);
    expect(beaSees.rounds[0]!.scores[0]).not.toHaveProperty("guess");
    expect((await peers(ada, adas)).rounds[0]!.scores.map((s) => [s.displayName, s.score])).toEqual([["Bea", beaResult.score]]);
  });

  it("keeps bonus rounds across a restart", async () => {
    const path = tempDb();
    const first = await group(harness({ databasePath: path }));
    await first.play(first.ada);
    const round = await first.start(first.ada);
    const result = (await first.guess(first.ada, round, onPlace(round))).result;
    first.h.store.close();

    const h = harness({ databasePath: path });
    const g = first.g;
    const today = await h.expectOk(BonusTodayResponseSchema, 200, "GET", `/api/groups/${g}/bonus`, { token: first.ada });
    expect(today).toMatchObject({ status: "played", played: [result] });
    // Bea, starting after the restart, gets the stored deal, not a new draw.
    await h.playGame(first.bea, g, water);
    expect((await h.expectOk(BonusRoundSchema, 201, "POST", `/api/groups/${g}/bonus`, { token: first.bea })).place).toBe(round.place);
    h.store.close();
  });

  it("deals two members starting at the same moment on two servers the same place", async () => {
    const path = tempDb();
    const one = harness({ databasePath: path, seed: 1 });
    const two = harness({ databasePath: path, seed: 2 });
    const { g, ada, bea, play } = await group(one);
    await play(ada);
    await play(bea);
    const bonus = `/api/groups/${g}/bonus`;
    const [a, b, a2] = await Promise.all([
      one.call("POST", bonus, { token: ada }),
      two.call("POST", bonus, { token: bea }),
      two.call("POST", bonus, { token: ada }),
    ]);
    const [ra, rb, ra2] = [a, b, a2].map((r) => BonusRoundSchema.parse(r.json));
    expect(rb!.place).toBe(ra!.place);
    // Ada's two simultaneous starts made one round.
    expect(ra2!.id).toBe(ra!.id);
    expect([a.status, a2.status].sort()).toEqual([200, 201]);
    one.store.close();
    two.store.close();
  });

  it("upgrades a version 4 file in place, keeping its games, and plays bonus rounds after", async () => {
    const path = tempDb();
    const before = await group(harness({ databasePath: path }));
    const game = (await before.play(before.ada)).game;
    before.h.store.close();
    const db = new DatabaseSync(path);
    db.exec("DROP TABLE group_bonus_deals; DROP TABLE bonus_rounds; PRAGMA user_version = 4;");
    db.close();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const after = { h: harness({ databasePath: path }) };
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toContain("upgraded from schema version 4 to 5");
    const g = before.g;
    const today = await after.h.expectOk(TodayResponseSchema, 200, "GET", `/api/groups/${g}/today`, { token: before.ada });
    expect(today).toMatchObject({ status: "played", game });
    const round = await after.h.expectOk(BonusRoundSchema, 201, "POST", `/api/groups/${g}/bonus`, { token: before.ada });
    expect(NORWAY_PLACES.map((p) => p.name)).toContain(round.place);
    after.h.store.close();
  });
});
