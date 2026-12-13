import { describe, expect, it } from "vitest";
import { BONUS_ROUNDS_PER_DAY, BONUS_SCORING, MAX_BONUS_SCORE, bonusHits, scoreBonusRound } from "./bonus-scoring.ts";
import { MAX_GAME_SCORE, scoreRound } from "./scoring.ts";

const BOTH = { county: true, municipality: true };
const NONE = { county: false, municipality: false };
const distance = (km: number) => scoreBonusRound(km, NONE).distanceScore;

describe("bonus round scoring", () => {
  it("is one round a day, worth 200, kept apart from the 1000 of a game", () => {
    expect(BONUS_ROUNDS_PER_DAY).toBe(1);
    expect(MAX_BONUS_SCORE).toBe(200);
    expect(MAX_GAME_SCORE).toBe(1000);
  });

  it("gives everything for a pin on the place", () => {
    expect(scoreBonusRound(0, BOTH)).toEqual({ distanceScore: 100, countyBonus: 60, municipalityBonus: 40, score: 200 });
    expect(scoreBonusRound(BONUS_SCORING.perfectKm, BOTH).score).toBe(200);
  });

  it("falls off on a Norway scale", () => {
    expect([10, 25, 50, 100, 200, 300, 500].map(distance)).toEqual([94, 84, 69, 47, 22, 10, 2]);
    expect(distance(680)).toBe(1);
    expect(distance(700)).toBe(0);
    expect(distance(1750)).toBe(0);
  });

  it("is much stricter than the world scale", () => {
    expect(distance(300)).toBeLessThan(scoreRound(300, { country: false, state: false, county: false }).distanceScore / 5);
  });

  it("pays 60 for the county and 40 more for the municipality, never the municipality alone", () => {
    expect(scoreBonusRound(100, { county: true, municipality: false }).score).toBe(47 + 60);
    expect(scoreBonusRound(100, BOTH).score).toBe(47 + 100);
    expect(scoreBonusRound(100, { county: false, municipality: true }).municipalityBonus).toBe(0);
  });

  it("decides hits with the grace distance and the nesting", () => {
    expect(bonusHits(1.5, false, false)).toEqual(BOTH);
    expect(bonusHits(30, true, true)).toEqual(BOTH);
    expect(bonusHits(30, true, false)).toEqual({ county: true, municipality: false });
    expect(bonusHits(30, false, true)).toEqual(NONE);
  });

  it("components sum to the total", () => {
    const r = scoreBonusRound(77, { county: true, municipality: false });
    expect(r.distanceScore + r.countyBonus + r.municipalityBonus).toBe(r.score);
  });
});
