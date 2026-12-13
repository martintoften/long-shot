import { MAX_GAME_SCORE, MAX_ROUND_SCORE } from "@maptap/shared";
import { describe, expect, it } from "vitest";
import { CITIES, COUNTRIES, fakeCityUnits, fakeLookup, fakeRegions } from "../testing/fixtures.ts";
import { applyGuess, gameScore, restoreGame, startGame, type GameState } from "./game.ts";
import type { GameId } from "./ids.ts";
import { createJudge } from "./judge.ts";

const ids = CITIES.slice(0, 5).map((c) => c.id);
const ctx = {
  cityOf: (id: number) => CITIES.find((c) => c.id === id)!,
  judge: createJudge({
    lookupCountry: fakeLookup,
    regions: fakeRegions,
    cityUnits: fakeCityUnits,
    countryName: (code: string) => COUNTRIES.find((c) => c.code === code)!.name,
  }),
  now: "2026-12-01T12:00:00.000Z",
};
const at = (id: number) => {
  const c = ctx.cityOf(id);
  return { lat: c.lat, lng: c.lng };
};

async function playAll(game: GameState): Promise<GameState> {
  let state = game;
  for (const id of ids) {
    if (state.status === "finished") break;
    const step = await applyGuess(state, { roundIndex: state.current.index, guess: at(id) }, ctx);
    if (!step.ok) throw new Error(step.error);
    state = step.game;
  }
  return state;
}

describe("game state machine", () => {
  it("starts at round 0 with the rest upcoming", () => {
    const game = startGame("g1" as GameId, ids);
    expect(game.current).toEqual({ index: 0, cityId: ids[0] });
    expect(game.upcoming.map((r) => r.index)).toEqual([1, 2, 3, 4]);
    expect(() => startGame("g0" as GameId, [])).toThrow();
  });

  it("scores a guess, advances, and finishes after the last round", async () => {
    const finished = await playAll(startGame("g1" as GameId, ids));
    expect(finished.status).toBe("finished");
    if (finished.status !== "finished") return;
    expect(finished.finishedAt).toBe(ctx.now);
    expect(finished.played.map((r) => r.outcome.score)).toEqual(Array(5).fill(MAX_ROUND_SCORE));
    expect(gameScore(finished)).toBe(MAX_GAME_SCORE);
  });

  it("rejects a stale or future round index without changing the game", async () => {
    const game = startGame("g1" as GameId, ids);
    const first = await applyGuess(game, { roundIndex: 0, guess: at(ids[0]!) }, ctx);
    if (!first.ok) throw new Error("first guess failed");
    expect(await applyGuess(first.game, { roundIndex: 0, guess: at(ids[0]!) }, ctx)).toEqual({ ok: false, error: "stale_round" });
    expect(await applyGuess(first.game, { roundIndex: 2, guess: at(ids[0]!) }, ctx)).toEqual({ ok: false, error: "stale_round" });
  });

  it("rejects any guess on a finished game", async () => {
    const finished = await playAll(startGame("g1" as GameId, ids));
    expect(await applyGuess(finished, { roundIndex: 4, guess: { lat: 0, lng: 0 } }, ctx)).toEqual({ ok: false, error: "game_finished" });
  });

  it("restores the same state from stored rows and refuses inconsistent rows", async () => {
    const game = startGame("g1" as GameId, ids);
    const step = await applyGuess(game, { roundIndex: 0, guess: at(ids[0]!) }, ctx);
    if (!step.ok || step.game.status !== "in_progress") throw new Error("unexpected");
    const { played, current, upcoming } = step.game;
    const rows = [...played, ...[current, ...upcoming].map((r) => ({ ...r, outcome: null }))];
    expect(restoreGame({ id: game.id, finishedAt: null, rounds: [...rows].reverse() })).toEqual(step.game);

    const outcome = played[0]!.outcome;
    const gap = [{ index: 0, cityId: 1, outcome: null }, { index: 1, cityId: 2, outcome }];
    expect(() => restoreGame({ id: game.id, finishedAt: null, rounds: gap })).toThrow();
    expect(() => restoreGame({ id: game.id, finishedAt: ctx.now, rounds: rows })).toThrow();
    expect(() => restoreGame({ id: game.id, finishedAt: null, rounds: [{ index: 0, cityId: 1, outcome }] })).toThrow();
  });
});
