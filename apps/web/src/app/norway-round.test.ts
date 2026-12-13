import type { BonusResult } from "@maptap/shared";
import { describe, expect, it } from "vitest";
import { BONUS_RULES, bonusBreakdown, bonusLegend, bonusPinPlace, bonusScoresFor, bonusSentence, playedLine, promptLine } from "./norway-round.ts";
import { bonusPeerLabel, peerHeadline } from "./peer-scores.ts";

const nordland = { id: "n", name: "Nordland" };
const troms = { id: "t", name: "Troms" };
const moskenes = { id: "m", name: "Moskenes" };
const tromso = { id: "tr", name: "Tromsø" };

function result(over: Partial<BonusResult> = {}): BonusResult {
  return {
    id: "b1",
    index: 0,
    place: "Reine",
    kind: null,
    truth: { lat: 67.93, lng: 13.09 },
    guess: { lat: 69.6, lng: 18.9 },
    guessCountryCode: "NO",
    distanceKm: 312.4,
    distanceScore: 9,
    countyBonus: 0,
    municipalityBonus: 0,
    score: 9,
    areas: { county: { truth: nordland, guess: troms }, municipality: { truth: moskenes, guess: tromso } },
    guessedAt: "2026-12-12T12:00:00.000Z",
    ...over,
  };
}

describe("bonus round text", () => {
  it("builds the rules from the shared constants", () => {
    expect(BONUS_RULES).toBe(
      "One place in Norway a day, up to 200 points: 100 for distance, 60 for the county and 40 for the municipality. Kept apart from the game score.",
    );
  });

  it("names a landmark's kind under its name", () => {
    expect(promptLine({ kind: null })).toBe("Norway");
    expect(promptLine({ kind: "mountain" })).toBe("Mountain in Norway");
  });

  it("splits the bar into distance, county and municipality", () => {
    const { distance, parts } = bonusBreakdown(result({ countyBonus: 60, score: 69 }));
    expect(distance).toEqual({ points: 9, max: 100 });
    expect(parts.map((p) => [p.label, p.max, p.points, p.earned])).toEqual([
      ["County", 60, 60, true],
      ["Municipality", 40, 0, false],
    ]);
  });

  it("explains the points and the first miss", () => {
    const r = result();
    expect(bonusLegend(r)).toBe("9 bonus points: 9 of 100 for distance, no county bonus, no municipality bonus.");
    expect(bonusSentence(r)).toBe("Reine is 312 km from your pin. It is in Nordland. Your pin was in Troms.");
    const found = result({ distanceKm: 0.4, distanceScore: 100, countyBonus: 60, municipalityBonus: 40, score: 200 });
    expect(bonusSentence(found)).toBe("Your pin is right on Reine. You found the right county and municipality.");
  });

  it("says where a pin outside Norway was", () => {
    const sweden = result({ guessCountryCode: "SE", areas: { county: { truth: nordland, guess: { id: "s", name: "Norrbotten" } }, municipality: { truth: moskenes, guess: null } } });
    expect(bonusPinPlace(sweden, bonusBreakdown(sweden).parts[0]!)).toBe("outside Norway");
    const sea = result({ guessCountryCode: null });
    expect(bonusSentence(sea)).toBe("Reine is 312 km from your pin. It is in Nordland. Your pin was in the sea.");
  });

  it("reads the group's scores and words them like the regular game", () => {
    const bea = { memberId: "m2", displayName: "Bea", distanceKm: 3, distanceScore: 99, countyBonus: 60, municipalityBonus: 40, score: 199 };
    expect(bonusScoresFor(null, 0)).toBeNull();
    expect(bonusScoresFor({ roundId: "b1", rounds: [] }, 0)).toBeNull();
    expect(bonusScoresFor({ roundId: "b1", rounds: [{ index: 0, place: "Reine", scores: [bea] }] }, 0)).toEqual([bea]);
    expect(bonusPeerLabel(bea)).toBe("Bea, 199 points, 3 km away, found the county and municipality.");
    expect(peerHeadline("Reine", "Fjell", 9, [bea])).toBe("You are 2nd of 2 in Fjell on Reine.");
  });

  it("sums up today's bonus", () => {
    expect(playedLine([result()])).toBe("Reine: 9 of 200 bonus points.");
  });
});
