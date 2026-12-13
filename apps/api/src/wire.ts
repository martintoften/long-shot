import type { BonusResult, BonusRound, Game, Membership, RoundResult } from "@maptap/shared";
import type { BonusOutcome, NorwayPlace } from "./domain/bonus.ts";
import { gameScore, type GameState, type PlayedRound } from "./domain/game.ts";
import { cityOf, countryOf, type World } from "./domain/world.ts";
import type { MemberRecord, StoredBonusRound } from "./store.ts";

export function wireMembership(m: MemberRecord): Membership {
  return { id: m.id, group: m.group, displayName: m.displayName, role: m.role, createdAt: m.createdAt };
}

export function wireResult(round: PlayedRound, world: World): RoundResult {
  const city = cityOf(world, round.cityId);
  return {
    index: round.index,
    city: city.name,
    country: countryOf(world, city.country).name,
    countryCode: city.country,
    truth: { lat: city.lat, lng: city.lng },
    ...round.outcome,
  };
}

/** The current round is rendered as a prompt only: name and country, never coordinates. */
export function wireGame(game: GameState, world: World): Game {
  const base = {
    id: game.id,
    roundsTotal: game.status === "finished" ? game.played.length : game.played.length + 1 + game.upcoming.length,
    completed: game.played.map((r) => wireResult(r, world)),
    score: gameScore(game),
  };
  if (game.status === "finished") return { ...base, status: "finished", finishedAt: game.finishedAt };
  const city = cityOf(world, game.current.cityId);
  return {
    ...base,
    status: "in_progress",
    current: { index: game.current.index, city: city.name, country: countryOf(world, city.country).name },
  };
}

/** A bonus round being played: the place's name and kind only, never its coordinates or county. */
export function wireBonusRound(round: Pick<StoredBonusRound, "id" | "index">, place: NorwayPlace): BonusRound {
  return { id: round.id, index: round.index, place: place.name, kind: place.kind };
}

export function wireBonusResult(
  round: Pick<StoredBonusRound, "id" | "index"> & { outcome: BonusOutcome; guessedAt: string },
  place: NorwayPlace,
): BonusResult {
  return { ...wireBonusRound(round, place), truth: { lat: place.lat, lng: place.lng }, ...round.outcome, guessedAt: round.guessedAt };
}
