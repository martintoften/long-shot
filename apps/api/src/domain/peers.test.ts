import { describe, expect, it } from "vitest";
import type { PlayedRound } from "./game.ts";
import { peerScores, type PeerRound } from "./peers.ts";

const outcome = {} as PlayedRound["outcome"];
const guessed = (index: number) => ({ index, cityId: 100 + index, outcome, city: `City ${index}` });

function row(index: number, displayName: string, score: number, distanceKm: number, guessedAt = "2026-12-01T12:00:00.000Z"): PeerRound {
  return {
    index,
    memberId: `m-${displayName}`,
    displayName,
    distanceKm,
    distanceScore: score,
    countryBonus: 0,
    stateBonus: 0,
    countyBonus: 0,
    score,
    guessedAt,
  };
}

describe("peerScores", () => {
  it("orders by score, then distance, then name", () => {
    const res = peerScores("g", [guessed(0)], [row(0, "Cy", 80, 300), row(0, "Bo", 150, 40), row(0, "Al", 80, 300), row(0, "Di", 80, 120)]);
    expect(res.rounds[0]!.scores.map((s) => s.displayName)).toEqual(["Bo", "Di", "Al", "Cy"]);
  });

  it("keeps a member's first guess when they met the city twice that day", () => {
    const res = peerScores("g", [guessed(0)], [row(0, "Bo", 190, 1, "2026-12-01T15:00:00.000Z"), row(0, "Bo", 40, 900, "2026-12-01T09:00:00.000Z")]);
    expect(res.rounds[0]!.scores).toEqual([expect.objectContaining({ displayName: "Bo", score: 40 })]);
  });

  it("answers only for guessed rounds, in round order, even if the rows say more", () => {
    const res = peerScores("g", [guessed(2), guessed(0)], [row(1, "Bo", 100, 10), row(2, "Bo", 90, 20)]);
    expect(res).toEqual({
      gameId: "g",
      rounds: [
        { index: 0, city: "City 0", scores: [] },
        { index: 2, city: "City 2", scores: [expect.objectContaining({ displayName: "Bo", score: 90 })] },
      ],
    });
    expect(res.rounds[1]!.scores[0]).not.toHaveProperty("guessedAt");
  });
});
