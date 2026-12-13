import type { CountryCode, LatLng, RoundAreas, RoundScore } from "@maptap/shared";
import type { GameId } from "./ids.ts";
import type { Judge } from "./judge.ts";
import type { City } from "./types.ts";

export interface Round {
  index: number;
  cityId: number;
}

export interface Outcome extends RoundScore {
  guess: LatLng;
  guessCountryCode: CountryCode | null;
  distanceKm: number;
  areas: RoundAreas;
}

export interface PlayedRound extends Round {
  outcome: Outcome;
}

/** Played rounds are always a prefix. An in-progress game always has exactly one current round. */
export interface InProgressGame {
  status: "in_progress";
  id: GameId;
  played: readonly PlayedRound[];
  current: Round;
  upcoming: readonly Round[];
}

export interface FinishedGame {
  status: "finished";
  id: GameId;
  played: readonly PlayedRound[];
  finishedAt: string;
}

export type GameState = InProgressGame | FinishedGame;

export function startGame(id: GameId, cityIds: readonly number[]): InProgressGame {
  const [current, ...upcoming] = cityIds.map((cityId, index) => ({ index, cityId }));
  if (!current) throw new Error("a game needs at least one round");
  return { status: "in_progress", id, played: [], current, upcoming };
}

export interface GuessContext {
  cityOf: (id: number) => City;
  judge: Judge;
  now: string;
}

export type GuessStep =
  | { ok: true; game: GameState; round: PlayedRound }
  | { ok: false; error: "game_finished" | "stale_round" };

/** The only place a guess moves a game on. A finished game or a round index other than the current one is rejected here. */
export async function applyGuess(game: GameState, guess: { roundIndex: number; guess: LatLng }, ctx: GuessContext): Promise<GuessStep> {
  if (game.status === "finished") return { ok: false, error: "game_finished" };
  if (guess.roundIndex !== game.current.index) return { ok: false, error: "stale_round" };

  const round: PlayedRound = { ...game.current, outcome: await ctx.judge(ctx.cityOf(game.current.cityId), guess.guess) };
  const played = [...game.played, round];
  const [next, ...upcoming] = game.upcoming;
  const nextGame: GameState = next
    ? { status: "in_progress", id: game.id, played, current: next, upcoming }
    : { status: "finished", id: game.id, played, finishedAt: ctx.now };
  return { ok: true, game: nextGame, round };
}

export const gameScore = (game: GameState): number => game.played.reduce((sum, r) => sum + r.outcome.score, 0);

/** Rebuilds the state from persisted rows. Rows that break the invariants mean a corrupt store, so this throws. */
export function restoreGame(stored: {
  id: GameId;
  finishedAt: string | null;
  rounds: readonly (Round & { outcome: Outcome | null })[];
}): GameState {
  const rounds = [...stored.rounds].sort((a, b) => a.index - b.index);
  const played: PlayedRound[] = [];
  const pending: Round[] = [];
  for (const { outcome, ...round } of rounds) {
    if (outcome) {
      if (pending.length > 0) throw new Error(`game ${stored.id}: played round after a pending one`);
      played.push({ ...round, outcome });
    } else {
      pending.push(round);
    }
  }
  const [current, ...upcoming] = pending;
  if (stored.finishedAt !== null) {
    if (current) throw new Error(`game ${stored.id}: finished with pending rounds`);
    return { status: "finished", id: stored.id, played, finishedAt: stored.finishedAt };
  }
  if (!current) throw new Error(`game ${stored.id}: in progress without a pending round`);
  return { status: "in_progress", id: stored.id, played, current, upcoming };
}
