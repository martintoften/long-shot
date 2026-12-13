import {
  GameSchema,
  GroupSchema,
  GuessResponseSchema,
  haversineKm,
  LeaderboardResponseSchema,
  MAX_GAME_SCORE,
  MAX_ROUND_SCORE,
  MeResponseSchema,
  SCORING,
  scoreRound,
  StatsResponseSchema,
  TOKEN_PATTERN,
} from "@maptap/shared";
import { describe, expect, it, vi } from "vitest";
import type { City } from "./domain/types.ts";
import { CITIES, cityByPrompt, fakeLookup } from "./testing/fixtures.ts";
import { DAY_MS, harness, MANY_GAMES, near, perfect, T0, water } from "./testing/harness.ts";
import { TodayResponseSchema } from "@maptap/shared";

describe("groups and accounts", () => {
  it("creates a group with a new account, and reuses the account when a bearer is sent", async () => {
    const h = harness();
    const first = await h.createGroup("Finn Friends", "Ada");
    expect(first.token).toMatch(TOKEN_PATTERN);
    expect(first.membership).toMatchObject({ displayName: "Ada", role: "admin", group: { name: "Finn Friends" } });

    const second = await h.createGroup("Other Group", "Ada", first.token);
    expect(second.token).toBeUndefined();
    const me = await h.expectOk(MeResponseSchema, 200, "GET", "/api/me", { token: first.token! });
    expect(me.memberships.map((m) => m.group.name)).toEqual(["Finn Friends", "Other Group"]);
    expect(me.memberships.map((m) => m.role)).toEqual(["admin", "admin"]);
  });

  it("rejects an oversized body with an ApiError before reading it", async () => {
    const h = harness();
    const body = await h.expectError("invalid_request", 400, "POST", "/api/groups", {
      body: { groupName: "x".repeat(100_000), groupPassword: "secret-pass", displayName: "Ada" },
    });
    expect(JSON.stringify(body)).toContain("too large");
  });

  it("rejects a group name that differs only in case", async () => {
    const h = harness();
    await h.createGroup("Finn Friends", "Ada");
    await h.expectError("group_name_taken", 409, "POST", "/api/groups", {
      body: { groupName: "FINN friends", groupPassword: "secret-pass", displayName: "Bob" },
    });
  });

  it("gates group creation behind the optional creation password", async () => {
    const gated = harness({ groupCreationPassword: "let-me-in" });
    const body = { groupName: "Gated", groupPassword: "secret-pass", displayName: "Ada" };
    await gated.expectError("bad_password", 401, "POST", "/api/groups", { body });
    await gated.expectError("bad_password", 401, "POST", "/api/groups", { body: { ...body, creationPassword: "nope" } });
    const res = await gated.call("POST", "/api/groups", { body: { ...body, creationPassword: "let-me-in" } });
    expect(res.status).toBe(201);

    const open = harness();
    expect((await open.call("POST", "/api/groups", { body: { ...body, creationPassword: "anything" } })).status).toBe(201);
  });

  it("answers an unknown group and a wrong password with the same 401", async () => {
    const h = harness();
    await h.createGroup("Finn Friends", "Ada");
    const wrong = await h.expectError("bad_password", 401, "POST", "/api/groups/join", {
      body: { groupName: "Finn Friends", groupPassword: "wrong-pass", displayName: "Bob" },
    });
    const unknown = await h.expectError("bad_password", 401, "POST", "/api/groups/join", {
      body: { groupName: "No Such Group", groupPassword: "wrong-pass", displayName: "Bob" },
    });
    expect(unknown).toEqual(wrong);

    const joined = await h.joinGroup("finn friends", "Bob");
    expect(joined.token).toMatch(TOKEN_PATTERN);
    expect(joined.membership).toMatchObject({ displayName: "Bob", role: "member" });
  });

  it("scopes display names to the group", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    await h.createGroup("Group Two", "Bob");
    await h.expectError("name_taken", 409, "POST", "/api/groups/join", {
      body: { groupName: "Group One", groupPassword: "secret-pass", displayName: "ADA" },
    });
    const otherAda = await h.joinGroup("Group Two", "Ada");
    expect(otherAda.token).not.toBe(ada.token);
  });

  it("refuses to join a group twice with the same account", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    await h.expectError("already_member", 409, "POST", "/api/groups/join", {
      token: ada.token!,
      body: { groupName: "Group One", groupPassword: "secret-pass", displayName: "Ada Again" },
    });
  });

  it("rejects create and join with a malformed or unknown bearer instead of making a new account", async () => {
    const h = harness();
    await h.createGroup("Group One", "Ada");
    const body = { groupName: "Group One", groupPassword: "secret-pass", displayName: "Bob" };
    await h.expectError("unauthorized", 401, "POST", "/api/groups/join", { body, authorization: "Bearer nope" });
    await h.expectError("unauthorized", 401, "POST", "/api/groups/join", { body, token: `mt_${"A".repeat(43)}` });
  });

  it("lets only the admin rename the group and change its password", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    const bob = await h.joinGroup("Group One", "Bob");
    const groupId = ada.membership.group.id;

    await h.expectError("forbidden", 403, "PATCH", `/api/groups/${groupId}`, { token: bob.token!, body: { name: "Bobland" } });
    await h.expectError("invalid_request", 400, "PATCH", `/api/groups/${groupId}`, { token: ada.token!, body: {} });

    await h.createGroup("Taken Name", "Cy");
    await h.expectError("group_name_taken", 409, "PATCH", `/api/groups/${groupId}`, { token: ada.token!, body: { name: "taken name" } });

    const renamed = await h.expectOk(GroupSchema, 200, "PATCH", `/api/groups/${groupId}`, {
      token: ada.token!,
      body: { name: "Renamed", password: "new-secret" },
    });
    expect(renamed).toEqual({ id: groupId, name: "Renamed" });
    const me = await h.expectOk(MeResponseSchema, 200, "GET", "/api/me", { token: bob.token! });
    expect(me.memberships[0]!.group.name).toBe("Renamed");

    await h.expectError("bad_password", 401, "POST", "/api/groups/join", {
      body: { groupName: "Renamed", groupPassword: "secret-pass", displayName: "Dee" },
    });
    await h.expectError("bad_password", 401, "POST", "/api/groups/join", {
      body: { groupName: "Group One", groupPassword: "new-secret", displayName: "Dee" },
    });
    await h.joinGroup("Renamed", "Dee", undefined, "new-secret");
  });
});

describe("auth on protected routes", () => {
  it("returns 401 for a missing, malformed or unknown token", async () => {
    const h = harness();
    await h.expectError("unauthorized", 401, "GET", "/api/me");
    await h.expectError("unauthorized", 401, "GET", "/api/me", { authorization: "Token abc" });
    await h.expectError("unauthorized", 401, "GET", "/api/me", { authorization: "Bearer mt_short" });
    await h.expectError("unauthorized", 401, "GET", "/api/me", { token: `mt_${"A".repeat(43)}` });
  });

  it("returns 403 to a non-member on every group route", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    const outsider = await h.createGroup("Elsewhere", "Eve");
    const groupId = ada.membership.group.id;
    const game = await h.expectOk(GameSchema, 201, "POST", `/api/groups/${groupId}/games`, { token: ada.token! });

    const routes: [string, string, unknown?][] = [
      ["PATCH", `/api/groups/${groupId}`, { name: "Mine Now" }],
      ["POST", `/api/groups/${groupId}/games`],
      ["GET", `/api/groups/${groupId}/games/current`],
      ["GET", `/api/groups/${groupId}/today`],
      ["POST", `/api/groups/${groupId}/games/${game.id}/guesses`, { roundIndex: 0, guess: { lat: 0, lng: 0 } }],
      ["GET", `/api/groups/${groupId}/leaderboard`],
      ["GET", `/api/groups/${groupId}/stats/me`],
    ];
    for (const [method, path, body] of routes) {
      await h.expectError("forbidden", 403, method, path, { token: outsider.token!, body });
      await h.expectError("unauthorized", 401, method, path, { body });
    }
    await h.expectError("forbidden", 403, "GET", "/api/groups/not-a-group/leaderboard", { token: ada.token! });
  });
});

describe("games", () => {
  it("returns the game in progress on a repeated POST", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    const path = `/api/groups/${ada.membership.group.id}/games`;
    const first = await h.expectOk(GameSchema, 201, "POST", path, { token: ada.token! });
    const again = await h.expectOk(GameSchema, 200, "POST", path, { token: ada.token! });
    expect(again).toEqual(first);
    expect(first).toMatchObject({ status: "in_progress", roundsTotal: 5, score: 0, completed: [] });
  });

  it("resumes the current game after a reload without leaking the target coordinates", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    const groupId = ada.membership.group.id;
    await h.expectError("not_found", 404, "GET", `/api/groups/${groupId}/games/current`, { token: ada.token! });

    const game = await h.expectOk(GameSchema, 201, "POST", `/api/groups/${groupId}/games`, { token: ada.token! });
    if (game.status !== "in_progress") throw new Error("expected in progress");
    const first = cityByPrompt(game.current);
    await h.expectOk(GuessResponseSchema, 200, "POST", `/api/groups/${groupId}/games/${game.id}/guesses`, {
      token: ada.token!,
      body: { roundIndex: 0, guess: perfect(first) },
    });

    const res = await h.call("GET", `/api/groups/${groupId}/games/current`, { token: ada.token! });
    const current = GameSchema.parse(res.json);
    if (current.status !== "in_progress") throw new Error("expected in progress");
    expect(current.id).toBe(game.id);
    expect(current.completed).toHaveLength(1);
    expect(Object.keys(current.current).sort()).toEqual(["city", "country", "index"]);
    const target = cityByPrompt(current.current);
    const body = JSON.stringify(res.json);
    expect(body).not.toContain(String(target.lat));
    expect(body).not.toContain(String(target.lng));
  });

  it("answers a stale or double submitted round with 409 stale_round", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    const groupId = ada.membership.group.id;
    const game = await h.expectOk(GameSchema, 201, "POST", `/api/groups/${groupId}/games`, { token: ada.token! });
    const path = `/api/groups/${groupId}/games/${game.id}/guesses`;
    const guess = { lat: 10, lng: 10 };
    await h.expectError("stale_round", 409, "POST", path, { token: ada.token!, body: { roundIndex: 1, guess } });
    await h.expectOk(GuessResponseSchema, 200, "POST", path, { token: ada.token!, body: { roundIndex: 0, guess } });
    await h.expectError("stale_round", 409, "POST", path, { token: ada.token!, body: { roundIndex: 0, guess } });
    await h.expectError("invalid_request", 400, "POST", path, { token: ada.token!, body: { roundIndex: 1, guess: { lat: 91, lng: 0 } } });
    await h.expectError("not_found", 404, "POST", `/api/groups/${groupId}/games/nope/guesses`, { token: ada.token!, body: { roundIndex: 1, guess } });
  });

  it("rejects a guess on a finished game and starts a fresh game afterwards", async () => {
    const h = harness({ env: MANY_GAMES });
    const ada = await h.createGroup("Group One", "Ada");
    const groupId = ada.membership.group.id;
    const { game } = await h.playGame(ada.token!, groupId, perfect);
    expect(game).toMatchObject({ status: "finished", finishedAt: T0.toISOString(), score: MAX_GAME_SCORE });
    await h.expectError("game_finished", 409, "POST", `/api/groups/${groupId}/games/${game.id}/guesses`, {
      token: ada.token!,
      body: { roundIndex: 4, guess: { lat: 0, lng: 0 } },
    });
    await h.expectError("not_found", 404, "GET", `/api/groups/${groupId}/games/current`, { token: ada.token! });
    const next = await h.expectOk(GameSchema, 201, "POST", `/api/groups/${groupId}/games`, { token: ada.token! });
    expect(next.id).not.toBe(game.id);
  });

  it("scores a perfect round 200 and a perfect game 1000", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    const { game } = await h.playGame(ada.token!, ada.membership.group.id, perfect);
    expect(game.completed.map((r) => [r.distanceScore, r.countryBonus, r.stateBonus, r.countyBonus, r.score])).toEqual(
      Array(5).fill([100, 50, 30, 20, 200]),
    );
    expect(game.score).toBe(1000);
  });

  it("scores a game that only finds the countries", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    // 200 km north: the right country in the fake lookup, outside the fake 150 km state.
    const countryOnly = (t: City) => ({ lat: t.lat + 1.8, lng: t.lng });
    const inCountry = (t: City) => fakeLookup(countryOnly(t)) === t.country;
    // Keep to fixture cities where 200 km north is still the same country.
    const { game } = await h.playGame(ada.token!, ada.membership.group.id, (t) => (inCountry(t) ? countryOnly(t) : { lat: t.lat, lng: t.lng }));
    const misses = game.completed.filter((r) => r.distanceKm > SCORING.graceKm);
    expect(misses.length).toBeGreaterThan(0);
    for (const r of misses) {
      expect(r).toMatchObject({ countryBonus: 50, stateBonus: 0, countyBonus: 0, score: r.distanceScore + 50 });
      expect(r.areas.state.truth?.name).toBe(`${r.city} State`);
      expect(r.areas.state.guess).toBeNull();
    }
  });

  it("gives every bonus for a pin within 2 km, even where the lookup finds no country", async () => {
    const noCountry = harness({ lookup: () => null });
    const bob = await noCountry.createGroup("Group One", "Bob");
    const { game } = await noCountry.playGame(bob.token!, bob.membership.group.id, (t) => ({ lat: t.lat + 0.015, lng: t.lng }));
    for (const r of game.completed) {
      expect(r.distanceKm).toBeGreaterThan(1);
      expect(r).toMatchObject({ guessCountryCode: null, countryBonus: 50, stateBonus: 30, countyBonus: 20, score: 200 });
    }
  });

  it("gives no bonus beyond 2 km where the lookup finds no country", async () => {
    const noCountry = harness({ lookup: () => null });
    const bob = await noCountry.createGroup("Group One", "Bob");
    const { game } = await noCountry.playGame(bob.token!, bob.membership.group.id, (t) => ({ lat: t.lat + 0.05, lng: t.lng }));
    for (const r of game.completed) {
      expect(r).toMatchObject({ distanceScore: SCORING.distanceMax, countryBonus: 0, stateBonus: 0, countyBonus: 0, score: SCORING.distanceMax });
      expect(r.areas.country).toEqual({ truth: { id: r.countryCode, name: r.country }, guess: null });
    }
  });

  it("names the city's places and the pin's in every result", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    const { game } = await h.playGame(ada.token!, ada.membership.group.id, near);
    for (const r of game.completed) {
      expect(r).toMatchObject({ countryBonus: 50, stateBonus: 30, countyBonus: 0 });
      expect(r.areas).toEqual({
        country: { truth: { id: r.countryCode, name: r.country }, guess: { id: r.countryCode, name: r.country } },
        state: { truth: { id: expect.any(String), name: `${r.city} State` }, guess: { id: expect.any(String), name: `${r.city} State` } },
        county: { truth: { id: expect.any(String), name: `${r.city} County` }, guess: null },
      });
    }
  });

  it("gives no country bonus for a guess in the wrong country", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    // Land on another fixture city in a different country: real distance, wrong country.
    const elsewhere = (t: { country: string }) => {
      const other = CITIES.find((c) => c.country !== t.country)!;
      return { lat: other.lat, lng: other.lng };
    };
    const { game } = await h.playGame(ada.token!, ada.membership.group.id, elsewhere);
    for (const r of game.completed) {
      expect(r.guessCountryCode).not.toBe(r.countryCode);
      expect(r.countryBonus).toBe(0);
      expect(r.score).toBe(r.distanceScore);
    }
  });

  it("never repeats a city for a membership until the pool runs out, then keeps dealing", async () => {
    const h = harness({ env: MANY_GAMES });
    const ada = await h.createGroup("Group One", "Ada");
    const seen: number[] = [];
    for (let i = 0; i < 10; i++) {
      const { targets } = await h.playGame(ada.token!, ada.membership.group.id, water);
      seen.push(...targets.map((t) => t.id));
    }
    const fullGames = Math.floor(CITIES.length / 5);
    expect(new Set(seen.slice(0, fullGames * 5)).size).toBe(fullGames * 5);
    expect(seen).toHaveLength(50);
  });
});

describe("a group shares its cities", () => {
  /** The ordered prompts of a game, as the client sees them. */
  async function prompts(h: ReturnType<typeof harness>, token: string, groupId: string) {
    const { targets } = await h.playGame(token, groupId, water);
    return targets.map((t) => t.id);
  }

  it("deals every member of a group the same five cities in the same order", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    const bob = await h.joinGroup("Group One", "Bob");
    const g = ada.membership.group.id;
    const adas = await prompts(h, ada.token!, g);
    expect(adas).toHaveLength(5);
    expect(await prompts(h, bob.token!, g)).toEqual(adas);
  });

  it("deals a member who joins later in the day the cities the group got that morning", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    const g = ada.membership.group.id;
    const adas = await prompts(h, ada.token!, g);
    h.advance(10 * 60 * 60 * 1000); // 23:00 in Oslo, the same game day
    const carl = await h.joinGroup("Group One", "Carl");
    expect(await prompts(h, carl.token!, g)).toEqual(adas);
  });

  it("deals two members who start at the same moment one set of cities", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    const bob = await h.joinGroup("Group One", "Bob");
    const g = ada.membership.group.id;
    // Hold each lookup of the day's deal until both requests have made one, so both find none.
    const lookup = h.store.deal.bind(h.store);
    let release!: () => void;
    const bothLooked = new Promise<void>((resolve) => (release = resolve));
    let looks = 0;
    vi.spyOn(h.store, "deal").mockImplementation(async (...args) => {
      const result = await lookup(...args);
      if (++looks === 2) release();
      await bothLooked;
      return result;
    });
    const claims = vi.spyOn(h.store, "claimDeal");
    const [a, b] = await Promise.all([ada, bob].map((m) => h.call("POST", `/api/groups/${g}/games`, { token: m.token! })));
    // Both drew before either had stored a deal, and the second got the first one's cities back.
    expect(claims).toHaveBeenCalledTimes(2);
    expect([a!.status, b!.status]).toEqual([201, 201]);
    const [ga, gb] = [GameSchema.parse(a!.json), GameSchema.parse(b!.json)];
    if (ga.status !== "in_progress" || gb.status !== "in_progress") throw new Error("expected in progress");
    expect(gb.current).toEqual(ga.current);
    expect(await prompts(h, bob.token!, g)).toEqual(await prompts(h, ada.token!, g));
  });

  it("deals two groups their own cities", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    const bob = await h.createGroup("Group Two", "Bob");
    const one = await prompts(h, ada.token!, ada.membership.group.id);
    expect(await prompts(h, bob.token!, bob.membership.group.id)).not.toEqual(one);
  });

  it("deals game N of the day the same for everyone when GAMES_PER_DAY is above 1", async () => {
    const h = harness({ env: { GAMES_PER_DAY: "3" } });
    const ada = await h.createGroup("Group One", "Ada");
    const bob = await h.joinGroup("Group One", "Bob");
    const g = ada.membership.group.id;
    const adas = [await prompts(h, ada.token!, g), await prompts(h, ada.token!, g), await prompts(h, ada.token!, g)];
    expect(new Set(adas.flat()).size).toBe(15);
    for (const game of adas) expect(await prompts(h, bob.token!, g)).toEqual(game);
    await h.expectError("already_played_today", 409, "POST", `/api/groups/${g}/games`, { token: bob.token! });
  });

  it("never deals a group a city twice across days, whoever plays, until the pool runs out", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    const bob = await h.joinGroup("Group One", "Bob");
    const g = ada.membership.group.id;
    const dealt: number[] = [];
    for (let day = 0; day < 8; day++) {
      // Ada plays every day, Bob every other day: a day only Ada played still counts for the group.
      const adas = await prompts(h, ada.token!, g);
      if (day % 2 === 0) expect(await prompts(h, bob.token!, g)).toEqual(adas);
      dealt.push(...adas);
      h.advance(DAY_MS);
    }
    expect(new Set(dealt).size).toBe(40);
    // 4 cities left: day 9 must reuse some, and still deals both members the same.
    const adas = await prompts(h, ada.token!, g);
    expect(adas.filter((id) => !dealt.includes(id))).toHaveLength(4);
    expect(await prompts(h, bob.token!, g)).toEqual(adas);
  });

  it("returns a game started yesterday before dealing today's", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    const bob = await h.joinGroup("Group One", "Bob");
    const g = ada.membership.group.id;
    const yesterday = await h.expectOk(GameSchema, 201, "POST", `/api/groups/${g}/games`, { token: ada.token! });
    h.advance(DAY_MS);
    const bobs = await prompts(h, bob.token!, g);
    expect(await h.expectOk(GameSchema, 200, "POST", `/api/groups/${g}/games`, { token: ada.token! })).toEqual(yesterday);
    await h.playGame(ada.token!, g, water);
    expect(await prompts(h, ada.token!, g)).toEqual(bobs);
  });
});

describe("memberships are independent players", () => {
  it("keeps games, taken cities, leaderboard and stats apart for one account in two groups", async () => {
    const h = harness({ env: MANY_GAMES });
    const ada = await h.createGroup("Group One", "Ada");
    const two = await h.createGroup("Group Two", "Ada", ada.token);
    const g1 = ada.membership.group.id;
    const g2 = two.membership.group.id;

    const inOne = await h.expectOk(GameSchema, 201, "POST", `/api/groups/${g1}/games`, { token: ada.token! });
    const inTwo = await h.expectOk(GameSchema, 201, "POST", `/api/groups/${g2}/games`, { token: ada.token! });
    expect(inTwo.id).not.toBe(inOne.id);
    await h.expectError("not_found", 404, "POST", `/api/groups/${g2}/games/${inOne.id}/guesses`, {
      token: ada.token!,
      body: { roundIndex: 0, guess: { lat: 0, lng: 0 } },
    });

    // 8 games each deal 40 distinct cities per membership out of 44, so the two sets must overlap.
    const cities = { [g1]: [] as number[], [g2]: [] as number[] };
    for (let i = 0; i < 8; i++) {
      for (const g of [g1, g2]) cities[g]!.push(...(await h.playGame(ada.token!, g, i === 0 && g === g1 ? perfect : water)).targets.map((t) => t.id));
    }
    for (const g of [g1, g2]) expect(new Set(cities[g]).size).toBe(40);
    expect(cities[g1]!.filter((id) => cities[g2]!.includes(id)).length).toBeGreaterThan(0);

    const board1 = await h.expectOk(LeaderboardResponseSchema, 200, "GET", `/api/groups/${g1}/leaderboard`, { token: ada.token! });
    const board2 = await h.expectOk(LeaderboardResponseSchema, 200, "GET", `/api/groups/${g2}/leaderboard`, { token: ada.token! });
    expect(board1.entries.map((e) => e.memberId)).toEqual([ada.membership.id]);
    expect(board2.entries.map((e) => e.memberId)).toEqual([two.membership.id]);
    expect(board1.entries[0]!.bestGame).toBe(MAX_GAME_SCORE);
    expect(board2.entries[0]!.bestGame).toBeLessThan(MAX_GAME_SCORE);

    const stats1 = await h.expectOk(StatsResponseSchema, 200, "GET", `/api/groups/${g1}/stats/me`, { token: ada.token! });
    const stats2 = await h.expectOk(StatsResponseSchema, 200, "GET", `/api/groups/${g2}/stats/me`, { token: ada.token! });
    expect(stats1.bestGame).toBe(MAX_GAME_SCORE);
    expect(stats2.bestGame).toBe(board2.entries[0]!.bestGame);
    expect(stats1.timeline.map((t) => t.gameId)).not.toEqual(expect.arrayContaining(stats2.timeline.map((t) => t.gameId)));
  });
});

describe("leaderboard", () => {
  it("orders by best, average and total, ties share a rank, and week uses the clock", async () => {
    const h = harness({ env: MANY_GAMES });
    const ada = await h.createGroup("Group One", "Ada");
    const bob = await h.joinGroup("Group One", "Bob");
    const cy = await h.joinGroup("Group One", "Cy");
    const dee = await h.joinGroup("Group One", "Dee");
    const g = ada.membership.group.id;

    // Ada: one near game. Bob: one perfect, one in the water. Cy: three near games, the last one 8 days later.
    await h.playGame(ada.token!, g, near);
    await h.playGame(bob.token!, g, perfect);
    const bobWater = await h.playGame(bob.token!, g, water);
    await h.playGame(cy.token!, g, near);
    await h.playGame(cy.token!, g, near);
    // Dee only has a game in progress, which never counts.
    await h.expectOk(GameSchema, 201, "POST", `/api/groups/${g}/games`, { token: dee.token! });

    const board = async (query: string) =>
      (await h.expectOk(LeaderboardResponseSchema, 200, "GET", `/api/groups/${g}/leaderboard${query}`, { token: ada.token! })).entries.map(
        (e) => [e.rank, e.displayName, e.games, e.bestGame, e.avgGame, e.totalScore],
      );

    const nearRound = scoreRound(haversineKm(CITIES[0]!, near(CITIES[0]!)), { country: true, state: true, county: false }).score;
    expect(nearRound).toBeLessThan(MAX_ROUND_SCORE);
    const nearGame = SCORING.roundsPerGame * nearRound;
    const best = MAX_GAME_SCORE;
    const bobTotal = best + bobWater.game.score;
    expect(await board("")).toEqual([
      [1, "Bob", 2, best, Math.round(bobTotal / 2), bobTotal],
      [2, "Cy", 2, nearGame, nearGame, 2 * nearGame],
      [2, "Ada", 1, nearGame, nearGame, nearGame],
    ]);
    expect((await board("?sort=avg")).map((e) => e.slice(0, 2))).toEqual([
      [1, "Cy"],
      [1, "Ada"],
      [3, "Bob"],
    ]);
    expect((await board("?sort=total")).map((e) => e.slice(0, 2))).toEqual([
      [1, "Cy"],
      [2, "Bob"],
      [3, "Ada"],
    ]);

    h.advance(8 * DAY_MS);
    await h.playGame(cy.token!, g, perfect);
    expect(await board("?period=week")).toEqual([[1, "Cy", 1, best, best, best]]);
    expect(await board("?period=all&sort=total")).toEqual([
      [1, "Cy", 3, best, Math.round((2 * nearGame + best) / 3), 2 * nearGame + best],
      [2, "Bob", 2, best, Math.round(bobTotal / 2), bobTotal],
      [3, "Ada", 1, nearGame, nearGame, nearGame],
    ]);
    await h.expectError("invalid_request", 400, "GET", `/api/groups/${g}/leaderboard?sort=worst`, { token: ada.token! });
  });
});

describe("stats", () => {
  it("aggregates by continent and country and keeps a timeline oldest first", async () => {
    const h = harness();
    const ada = await h.createGroup("Group One", "Ada");
    const g = ada.membership.group.id;
    const empty = await h.expectOk(StatsResponseSchema, 200, "GET", `/api/groups/${g}/stats/me`, { token: ada.token! });
    expect(empty).toMatchObject({ games: 0, rounds: 0, avgGame: 0, bestGame: 0, timeline: [], byContinent: [], byCountry: [] });

    const first = await h.playGame(ada.token!, g, [perfect, perfect, perfect, water, water]);
    h.advance(DAY_MS);
    const second = await h.playGame(ada.token!, g, perfect);

    const stats = await h.expectOk(StatsResponseSchema, 200, "GET", `/api/groups/${g}/stats/me`, { token: ada.token! });
    expect(stats.games).toBe(2);
    expect(stats.rounds).toBe(10);
    expect(stats.bestGame).toBe(MAX_GAME_SCORE);
    expect(stats.avgGame).toBeCloseTo((first.game.score + MAX_GAME_SCORE) / 2, 1);
    expect(stats.countryHitRate).toBeCloseTo(0.8);
    expect(stats.timeline).toEqual([
      { gameId: first.game.id, finishedAt: T0.toISOString(), score: first.game.score },
      { gameId: second.game.id, finishedAt: new Date(T0.getTime() + DAY_MS).toISOString(), score: MAX_GAME_SCORE },
    ]);

    expect(Math.max(...stats.byCountry.map((c) => c.avgScore))).toBe(MAX_ROUND_SCORE);

    const targets = [...first.targets, ...second.targets];
    expect(stats.byContinent.reduce((n, c) => n + c.rounds, 0)).toBe(10);
    expect(stats.byCountry.reduce((n, c) => n + c.rounds, 0)).toBe(10);
    expect(new Set(stats.byCountry.map((c) => c.countryCode))).toEqual(new Set(targets.map((t) => t.country)));

    const missed = first.targets[3]!;
    const missedCountry = stats.byCountry.find((c) => c.countryCode === missed.country)!;
    const roundsThere = targets.filter((t) => t.country === missed.country);
    expect(missedCountry.rounds).toBe(roundsThere.length);
    if (roundsThere.length === 1) {
      expect(missedCountry.countryHitRate).toBe(0);
      expect(missedCountry.center.lat).toBeCloseTo(missed.lat, 6);
      expect(missedCountry.center.lng).toBeCloseTo(missed.lng, 6);
    }
  });
});

describe("one game per day", () => {
  /** 2026-12-01 13:00 in Oslo. Oslo's next midnight is 23:00 UTC, while the UTC date is still the 1st. */
  const OSLO_MIDNIGHT = new Date("2026-12-01T23:00:00.000Z");

  async function setup(env?: Record<string, string>) {
    const h = harness(env && { env });
    const ada = await h.createGroup("Group One", "Ada");
    const g = ada.membership.group.id;
    const token = ada.token!;
    const today = () => h.expectOk(TodayResponseSchema, 200, "GET", `/api/groups/${g}/today`, { token });
    const start = () => h.call("POST", `/api/groups/${g}/games`, { token });
    return { h, g, token, today, start };
  }

  it("refuses a second game the same day in the game timezone and allows one after its midnight", async () => {
    const { h, g, token, start } = await setup();
    await h.playGame(token, g, water);
    await h.expectError("already_played_today", 409, "POST", `/api/groups/${g}/games`, { token });

    h.advance(OSLO_MIDNIGHT.getTime() - T0.getTime() - 1);
    await h.expectError("already_played_today", 409, "POST", `/api/groups/${g}/games`, { token });
    h.advance(1);
    expect((await start()).status).toBe(201);
  });

  it("returns a game started yesterday first, and finishing it today leaves today's game available", async () => {
    const { h, g, token, today, start } = await setup();
    const started = await h.expectOk(GameSchema, 201, "POST", `/api/groups/${g}/games`, { token });
    if (started.status !== "in_progress") throw new Error("expected in progress");
    await h.expectOk(GuessResponseSchema, 200, "POST", `/api/groups/${g}/games/${started.id}/guesses`, {
      token,
      body: { roundIndex: 0, guess: perfect(cityByPrompt(started.current)) },
    });

    h.advance(DAY_MS);
    expect(await today()).toMatchObject({ status: "in_progress", game: { id: started.id } });
    expect(await h.expectOk(GameSchema, 200, "GET", `/api/groups/${g}/games/current`, { token })).toMatchObject({ id: started.id });
    expect(await start()).toMatchObject({ status: 200, json: { id: started.id } });

    const { game } = await h.playGame(token, g, perfect);
    expect(game.id).toBe(started.id);
    expect(await today()).toEqual({ status: "available" });
    expect((await start()).status).toBe(201);
  });

  it("reports today as available, in progress, then played with the start of the next game day", async () => {
    const { h, g, token, today } = await setup();
    expect(await today()).toEqual({ status: "available" });
    const started = await h.expectOk(GameSchema, 201, "POST", `/api/groups/${g}/games`, { token });
    expect(await today()).toEqual({ status: "in_progress", game: started });

    const { game } = await h.playGame(token, g, perfect);
    expect(await today()).toEqual({ status: "played", game, nextAt: OSLO_MIDNIGHT.toISOString() });

    h.advance(OSLO_MIDNIGHT.getTime() - T0.getTime());
    expect(await today()).toEqual({ status: "available" });
  });

  it("allows GAMES_PER_DAY games per day", async () => {
    const { h, g, token, today } = await setup({ GAMES_PER_DAY: "3" });
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      expect((await today()).status).toBe("available");
      ids.push((await h.playGame(token, g, water)).game.id);
    }
    expect(new Set(ids).size).toBe(3);
    expect(await today()).toMatchObject({ status: "played", game: { id: ids[2] } });
    await h.expectError("already_played_today", 409, "POST", `/api/groups/${g}/games`, { token });
  });

  it("counts the limit per membership", async () => {
    const { h, g, token } = await setup();
    const bob = await h.joinGroup("Group One", "Bob");
    const other = await h.createGroup("Group Two", "Ada", token);
    await h.playGame(token, g, water);
    await h.playGame(bob.token!, g, water);
    await h.playGame(token, other.membership.group.id, water);
  });
});

describe("misc", () => {
  it("serves health and answers unknown routes and bad JSON with ApiError", async () => {
    const h = harness();
    expect(await h.call("GET", "/api/health")).toEqual({ status: 200, json: { ok: true } });
    await h.expectError("not_found", 404, "GET", "/api/nope");
    await h.expectError("invalid_request", 400, "POST", "/api/groups", { body: "not an object" });
  });
});
