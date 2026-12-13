import { describe, expect, it, vi } from "vitest";
import { ApiRequestError, createApiClient } from "./client.ts";

const TOKEN = `mt_${"t".repeat(43)}`;

function client(responses: { status: number; body: unknown }[], token: string | null = TOKEN) {
  const calls: { url: string; init: RequestInit }[] = [];
  const onUnauthorized = vi.fn();
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses.shift()!;
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
  });
  const api = createApiClient({ getToken: () => token, onUnauthorized, fetch: fetch as unknown as typeof globalThis.fetch });
  return { api, calls, onUnauthorized };
}

const err = (code: string) => ({ error: { code, message: `server says ${code}` } });
const membership = { id: "m1", group: { id: "g1", name: "Fjell" }, displayName: "Ada", role: "admin", createdAt: "2026-12-12T10:00:00.000Z" };

describe("api client", () => {
  it("sends the bearer and JSON body to the relative /api path and returns the parsed response", async () => {
    const { api, calls } = client([{ status: 200, body: { membership } }]);
    const res = await api.joinGroup({ groupName: "Fjell", groupPassword: "pass1", displayName: "Ada" });
    expect(res.membership.group.name).toBe("Fjell");
    expect(calls[0]!.url).toBe("/api/groups/join");
    expect(calls[0]!.init.method).toBe("POST");
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ groupName: "Fjell", groupPassword: "pass1", displayName: "Ada" });
  });

  it("sends no Authorization header without a token", async () => {
    const { api, calls } = client([{ status: 201, body: { token: TOKEN, membership } }], null);
    await api.createGroup({ groupName: "Fjell", groupPassword: "pass1", displayName: "Ada" });
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("turns an ApiError body into an ApiRequestError carrying the code and status", async () => {
    const { api } = client([{ status: 401, body: err("bad_password") }]);
    const e = await api.joinGroup({ groupName: "Fjell", groupPassword: "nope", displayName: "Ada" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiRequestError);
    expect(e).toMatchObject({ code: "bad_password", status: 401 });
  });

  it("ends the session when a stored token is rejected, but not when there was no token", async () => {
    const withToken = client([{ status: 401, body: err("unauthorized") }]);
    await expect(withToken.api.me()).rejects.toMatchObject({ code: "unauthorized" });
    expect(withToken.onUnauthorized).toHaveBeenCalledOnce();

    const without = client([{ status: 401, body: err("unauthorized") }], null);
    await expect(without.api.me()).rejects.toMatchObject({ code: "unauthorized" });
    expect(without.onUnauthorized).not.toHaveBeenCalled();

    const forbidden = client([{ status: 403, body: err("forbidden") }]);
    await expect(forbidden.api.myStats("g1")).rejects.toMatchObject({ code: "forbidden" });
    expect(forbidden.onUnauthorized).not.toHaveBeenCalled();
  });

  it("rejects a response that does not match the shared schema", async () => {
    const { api } = client([{ status: 200, body: { accountId: 42 } }]);
    await expect(api.me()).rejects.toMatchObject({ code: "bad_response" });
  });

  it("reads today for the group and encodes the leaderboard query", async () => {
    const { api, calls } = client([
      { status: 200, body: { status: "played", game: { id: "x", status: "finished", roundsTotal: 5, completed: [], score: 0, finishedAt: "2026-12-12T12:00:00.000Z" }, nextAt: "2026-12-12T23:00:00.000Z" } },
      { status: 200, body: { period: "week", sort: "avg", entries: [] } },
    ]);
    expect(await api.today("g 1")).toMatchObject({ status: "played", nextAt: "2026-12-12T23:00:00.000Z" });
    expect(calls[0]!.url).toBe("/api/groups/g%201/today");
    await api.leaderboard("g1", { period: "week", sort: "avg" });
    expect(calls[1]!.url).toBe("/api/groups/g1/leaderboard?period=week&sort=avg");
  });

  it("reads the group's scores per city for a game", async () => {
    const scores = { memberId: "m2", displayName: "Bea", distanceKm: 12, distanceScore: 100, countryBonus: 50, stateBonus: 30, countyBonus: 0, score: 180 };
    const { api, calls } = client([{ status: 200, body: { gameId: "x 1", rounds: [{ index: 0, city: "Bergen", scores: [scores] }] } }]);
    const res = await api.peers("g1", "x 1");
    expect(calls[0]!.url).toBe("/api/groups/g1/games/x%201/peers");
    expect(calls[0]!.init.method).toBe("GET");
    expect(res.rounds[0]!.scores[0]!.displayName).toBe("Bea");
  });

  it("reads, starts, guesses and compares the bonus round", async () => {
    const round = { id: "b 1", index: 0, place: "Reine", kind: null };
    const area = { id: "a", name: "Nordland" };
    const result = {
      ...round,
      truth: { lat: 67.93, lng: 13.09 },
      guess: { lat: 67.9, lng: 13.1 },
      guessCountryCode: "NO",
      distanceKm: 3.4,
      distanceScore: 99,
      countyBonus: 60,
      municipalityBonus: 40,
      score: 199,
      areas: { county: { truth: area, guess: area }, municipality: { truth: area, guess: area } },
      guessedAt: "2026-12-12T12:00:00.000Z",
    };
    const { api, calls } = client([
      { status: 200, body: { status: "available", index: 0, played: [] } },
      { status: 201, body: round },
      { status: 200, body: { result } },
      { status: 200, body: { roundId: "b 1", rounds: [] } },
      { status: 409, body: err("bonus_locked") },
    ]);
    expect(await api.bonusToday("g1")).toEqual({ status: "available", index: 0, played: [] });
    expect(await api.startBonus("g1")).toEqual(round);
    expect((await api.bonusGuess("g1", "b 1", { guess: result.guess })).result.score).toBe(199);
    expect(await api.bonusPeers("g1", "b 1")).toEqual({ roundId: "b 1", rounds: [] });
    await expect(api.startBonus("g1")).rejects.toMatchObject({ code: "bonus_locked", status: 409 });
    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual([
      "GET /api/groups/g1/bonus",
      "POST /api/groups/g1/bonus",
      "POST /api/groups/g1/bonus/b%201/guesses",
      "GET /api/groups/g1/bonus/b%201/peers",
      "POST /api/groups/g1/bonus",
    ]);
  });
});
