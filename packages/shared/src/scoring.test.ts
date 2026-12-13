import { describe, expect, it } from "vitest";
import { MAX_GAME_SCORE, MAX_ROUND_SCORE, SCORING, haversineKm, scoreRound } from "./scoring.ts";

describe("haversineKm", () => {
  it("is zero for the same point", () => {
    expect(haversineKm({ lat: 59.9, lng: 10.7 }, { lat: 59.9, lng: 10.7 })).toBe(0);
  });
  it("matches Oslo to Bergen (about 305 km)", () => {
    const d = haversineKm({ lat: 59.9139, lng: 10.7522 }, { lat: 60.3913, lng: 5.3221 });
    expect(d).toBeGreaterThan(295);
    expect(d).toBeLessThan(315);
  });
  it("wraps the antimeridian", () => {
    const d = haversineKm({ lat: 0, lng: 179 }, { lat: 0, lng: -179 });
    expect(d).toBeCloseTo(222.4, 0);
  });
  it("is half the circumference for antipodes", () => {
    expect(haversineKm({ lat: 10, lng: 20 }, { lat: -10, lng: -160 })).toBeCloseTo(20015.1, 0);
  });
});

const ALL = { country: true, state: true, county: true };
const NONE = { country: false, state: false, county: false };
const COUNTRY_ONLY = { country: true, state: false, county: false };

describe("scoreRound", () => {
  it("gives the maximum for an exact hit that earns every tier", () => {
    expect(scoreRound(0, ALL).score).toBe(MAX_ROUND_SCORE);
    expect(scoreRound(25, ALL).score).toBe(MAX_ROUND_SCORE);
  });
  it("gives the full distance score inside the grace distance", () => {
    expect(scoreRound(SCORING.graceKm, ALL)).toEqual({ distanceScore: 100, countryBonus: 50, stateBonus: 30, countyBonus: 20, score: 200 });
  });
  it("pays each tier on its own: 50 country, 30 state, 20 county", () => {
    const miss = scoreRound(500, NONE);
    expect(scoreRound(500, COUNTRY_ONLY).score - miss.score).toBe(50);
    expect(scoreRound(500, { country: true, state: true, county: false }).score - miss.score).toBe(80);
    expect(scoreRound(500, ALL).score - miss.score).toBe(100);
    expect(scoreRound(500, ALL).distanceScore).toBe(miss.distanceScore);
  });
  it("decays monotonically and approaches zero", () => {
    const scores = [0, 100, 500, 1000, 3000, 8000, 20000].map((d) => scoreRound(d, NONE).score);
    for (let i = 1; i < scores.length; i++) expect(scores[i]!).toBeLessThanOrEqual(scores[i - 1]!);
    expect(scores.at(-1)).toBe(0);
  });
  it("makes a perfect city worth 200 and a perfect game worth 1000", () => {
    expect(MAX_ROUND_SCORE).toBe(200);
    expect(MAX_GAME_SCORE).toBe(1000);
  });
  it("components sum to the total", () => {
    const r = scoreRound(1234, { country: true, state: true, county: false });
    expect(r.distanceScore + r.countryBonus + r.stateBonus + r.countyBonus).toBe(r.score);
  });
});
