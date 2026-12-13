import { describe, expect, it } from "vitest";
import { MAX_ROUND_SCORE, SCORING, scoreRound, type RoundResult, type TierHits } from "@maptap/shared";
import { BONUS_TIERS, bonusLabel, earnedText, legendText, pinPlace, placeSentence, roundBreakdown } from "./bonus-tiers.ts";

const area = (name: string) => ({ id: name.toLowerCase(), name });
const BERGEN_TRUTH = { country: area("Norway"), state: area("Vestland"), county: area("Bergen") };

function result(distanceKm: number, hits: TierHits, guess: { country: string | null; state: string | null; county: string | null }, city = "Bergen"): RoundResult {
  const g = (name: string | null) => (name === null ? null : area(name));
  return {
    index: 0,
    city,
    country: "Norway",
    countryCode: "NO",
    truth: { lat: 60.39, lng: 5.32 },
    guess: { lat: 60, lng: 6 },
    guessCountryCode: guess.country === null ? null : "XX",
    distanceKm,
    ...scoreRound(distanceKm, hits),
    areas: {
      country: { truth: BERGEN_TRUTH.country, guess: g(guess.country) },
      state: { truth: BERGEN_TRUTH.state, guess: g(guess.state) },
      county: { truth: BERGEN_TRUTH.county, guess: g(guess.county) },
    },
  };
}

const ALL = { country: true, state: true, county: true };
const NONE = { country: false, state: false, county: false };
const perfect = result(10, ALL, { country: "Norway", state: "Vestland", county: "Bergen" });
const countyMiss = result(30, { country: true, state: true, county: false }, { country: "Norway", state: "Vestland", county: "Bjørnafjorden" });
const stateMiss = result(150, { country: true, state: false, county: false }, { country: "Norway", state: "Rogaland", county: "Stavanger" });
const abroad = result(500, NONE, { country: "Sweden", state: "Västra Götaland", county: "Göteborg" });
const sea = result(400, NONE, { country: null, state: null, county: null });

describe("bonus tiers", () => {
  it("distance and the tiers together are worth exactly the best round", () => {
    expect(SCORING.distanceMax + BONUS_TIERS.reduce((s, t) => s + t.max, 0)).toBe(MAX_ROUND_SCORE);
    expect(BONUS_TIERS.map((t) => [t.key, t.max])).toEqual([["country", 50], ["state", 30], ["county", 20]]);
  });

  it("breaks a round into distance and each tier, with the server's points and places", () => {
    const parts = roundBreakdown(countyMiss);
    expect(parts.distance).toEqual({ points: countyMiss.distanceScore, max: SCORING.distanceMax });
    expect(parts.bonuses.map((b) => [b.key, b.points, b.earned, b.truth?.name, b.guess?.name])).toEqual([
      ["country", 50, true, "Norway", "Norway"],
      ["state", 30, true, "Vestland", "Vestland"],
      ["county", 0, false, "Bergen", "Bjørnafjorden"],
    ]);
  });

  it("the legend names what each part gave, with the full tier names", () => {
    expect(legendText(countyMiss)).toBe(
      `${countyMiss.score} points: ${countyMiss.distanceScore} of 100 for distance, 50 for the right country, 30 for the right state or province, no county or municipality bonus.`,
    );
    expect(legendText(sea)).toBe(`${sea.score} points: ${sea.distanceScore} of 100 for distance, no country bonus, no state or province bonus, no county or municipality bonus.`);
  });

  it("says what a summary row earned, and nothing about tiers it did not", () => {
    expect(earnedText(roundBreakdown(perfect).bonuses)).toBe("Earned 50 for the country, 30 for the state or province and 20 for the county or municipality.");
    expect(earnedText(roundBreakdown(stateMiss).bonuses)).toBe("Earned 50 for the country.");
    expect(earnedText(roundBreakdown(sea).bonuses)).toBe("No bonus.");
  });

  it("the bar labels each tier as earned or not", () => {
    expect(roundBreakdown(stateMiss).bonuses.map(bonusLabel)).toEqual([
      "Country bonus of 50 earned.",
      "State or province bonus of 30 not earned.",
      "County or municipality bonus of 20 not earned.",
    ]);
  });

  it("names the pin's place only for tiers it missed", () => {
    expect(roundBreakdown(stateMiss).bonuses.map(pinPlace)).toEqual([null, "Rogaland", "Stavanger"]);
    expect(roundBreakdown(sea).bonuses.map(pinPlace)).toEqual(["the sea", null, null]);
  });
});

describe("placeSentence", () => {
  it.each([
    ["every tier found", perfect, "You found the right country, state or province, and county or municipality."],
    ["the state missed", stateMiss, "Bergen is in Vestland. Your pin was in Rogaland."],
    ["another country", abroad, "Bergen is in Norway. Your pin was in Sweden."],
    ["the sea", sea, "Bergen is in Norway. Your pin was in the sea."],
    ["a city that is its own county", countyMiss, "Bergen is its own county or municipality. Your pin was in Bjørnafjorden."],
  ])("%s", (_name, r, text) => {
    expect(placeSentence(r)).toBe(text);
  });

  it("says outside when the pin is in no unit of the right country", () => {
    const r = result(60, { country: true, state: false, county: false }, { country: "Norway", state: null, county: null });
    expect(placeSentence(r)).toBe("Bergen is in Vestland. Your pin was outside Vestland.");
  });
});
