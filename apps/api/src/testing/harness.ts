import {
  ApiErrorSchema,
  EnterGroupResponseSchema,
  GameSchema,
  GuessResponseSchema,
  type Game,
  type LatLng,
} from "@maptap/shared";
import { expect } from "vitest";
import type { z } from "zod";
import { createApp } from "../app.ts";
import { parseConfig } from "../config.ts";
import { seededRng } from "../domain/picker.ts";
import type { City, CountryLookup } from "../domain/types.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import type { NorwayPlace } from "../domain/bonus.ts";
import { CITIES, COUNTRIES, cityByPrompt, fakeCityUnits, fakeLookup, fakeRegions } from "./fixtures.ts";
import { NORWAY_PLACES } from "./norway-fixtures.ts";

export const T0 = new Date("2026-12-01T12:00:00.000Z");
export const DAY_MS = 24 * 60 * 60 * 1000;

/** How a scripted player places the pin, given the true city. */
export type Strategy = (target: City) => LatLng;
export const perfect: Strategy = (t) => ({ lat: t.lat, lng: t.lng });
/** About 56 km due north of every target: the right country and state (fake units), not the county, a little short of the full distance score. */
export const near: Strategy = (t) => ({ lat: t.lat + 0.5, lng: t.lng });
/** Open South Atlantic: no country. */
export const water: Strategy = () => ({ lat: -30, lng: -15 });

/** For tests that play many games in one game day. The same switch the e2e and seed runs use. */
export const MANY_GAMES = { GAMES_PER_DAY: "1000" };

/**
 * `env` goes through the real `parseConfig`, so a test runs on the production defaults
 * (one game per day, Europe/Oslo) unless it sets GAMES_PER_DAY or GAME_TIMEZONE.
 */
export function harness(
  opts: {
    groupCreationPassword?: string;
    lookup?: CountryLookup;
    databasePath?: string;
    env?: Record<string, string>;
    seed?: number;
    norwayPlaces?: readonly NorwayPlace[];
  } = {},
) {
  const store = openSqliteStore(opts.databasePath ?? ":memory:");
  let clock = T0;
  const config = { ...parseConfig({ GROUP_CREATION_PASSWORD: opts.groupCreationPassword, ...opts.env }), pbkdf2Iterations: 1000 };
  const app = createApp({
    store,
    cities: CITIES,
    countries: COUNTRIES,
    lookupCountry: opts.lookup ?? fakeLookup,
    regions: fakeRegions,
    cityUnits: fakeCityUnits,
    norwayPlaces: opts.norwayPlaces ?? NORWAY_PLACES,
    config,
    rng: seededRng(opts.seed ?? 42),
    now: () => clock,
  });

  async function call(method: string, path: string, init: { token?: string; body?: unknown; authorization?: string } = {}) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    const authorization = init.authorization ?? (init.token && `Bearer ${init.token}`);
    if (authorization) headers.authorization = authorization;
    const res = await app.request(path, {
      method,
      headers,
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
    });
    return { status: res.status, json: (await res.json()) as unknown };
  }

  /** Asserts status, parses the body with the shared schema, returns the typed body. */
  async function expectOk<S extends z.ZodType>(schema: S, status: number, method: string, path: string, init?: Parameters<typeof call>[2]) {
    const res = await call(method, path, init);
    expect(res, JSON.stringify(res.json)).toMatchObject({ status });
    return schema.parse(res.json) as z.infer<S>;
  }

  async function expectError(code: string, status: number, method: string, path: string, init?: Parameters<typeof call>[2]) {
    const res = await call(method, path, init);
    expect(res.status).toBe(status);
    expect(ApiErrorSchema.parse(res.json).error.code).toBe(code);
    return res.json;
  }

  async function createGroup(groupName: string, displayName: string, token?: string, groupPassword = "secret-pass") {
    return expectOk(EnterGroupResponseSchema, 201, "POST", "/api/groups", {
      body: { groupName, groupPassword, displayName },
      ...(token && { token }),
    });
  }

  async function joinGroup(groupName: string, displayName: string, token?: string, groupPassword = "secret-pass") {
    return expectOk(EnterGroupResponseSchema, 200, "POST", "/api/groups/join", {
      body: { groupName, groupPassword, displayName },
      ...(token && { token }),
    });
  }

  /** Starts (or resumes) a game and plays it out, one strategy per round or one for all. */
  async function playGame(token: string, groupId: string, strategies: Strategy | Strategy[]) {
    const started = await call("POST", `/api/groups/${groupId}/games`, { token });
    expect([200, 201]).toContain(started.status);
    let game: Game = GameSchema.parse(started.json);
    const targets: City[] = [];
    while (game.status === "in_progress") {
      const target = cityByPrompt(game.current);
      targets.push(target);
      const strategy = Array.isArray(strategies) ? strategies[game.current.index]! : strategies;
      const res = await expectOk(GuessResponseSchema, 200, "POST", `/api/groups/${groupId}/games/${game.id}/guesses`, {
        token,
        body: { roundIndex: game.current.index, guess: strategy(target) },
      });
      game = res.game;
    }
    return { game, targets };
  }

  return {
    store,
    call,
    expectOk,
    expectError,
    createGroup,
    joinGroup,
    playGame,
    advance: (ms: number) => {
      clock = new Date(clock.getTime() + ms);
    },
  };
}
