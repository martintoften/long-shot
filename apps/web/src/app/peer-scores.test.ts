import type { PeerScore } from "@maptap/shared";
import { describe, expect, it } from "vitest";
import { peerHeadline, peerHeadlineShort, peerLabel, scoresFor, standing } from "./peer-scores.ts";

const peer = (displayName: string, score: number, extra: Partial<PeerScore> = {}): PeerScore => ({
  memberId: `m-${displayName}`,
  displayName,
  distanceKm: 100,
  distanceScore: Math.min(score, 100),
  countryBonus: 0,
  stateBonus: 0,
  countyBonus: 0,
  score,
  ...extra,
});

describe("peer scores", () => {
  it("finds a round's scores, and null for a round the server left out", () => {
    const response = { gameId: "g", rounds: [{ index: 0, city: "Bergen", scores: [peer("Bea", 120)] }] };
    expect(scoresFor(response, 0)).toHaveLength(1);
    expect(scoresFor(response, 1)).toBeNull();
    expect(scoresFor(null, 0)).toBeNull();
  });

  it("places the player among the others, sharing a place on equal scores", () => {
    expect(standing(150, [peer("Bea", 180), peer("Cy", 90)])).toEqual({ place: 2, of: 3 });
    expect(standing(180, [peer("Bea", 180), peer("Cy", 90)])).toEqual({ place: 1, of: 3 });
    expect(standing(10, [])).toEqual({ place: 1, of: 1 });
  });

  it("says where the player stands, or that nobody else has played the city", () => {
    expect(peerHeadline("Bergen", "Fjell", 150, [])).toBe("Nobody else in Fjell has played Bergen yet.");
    expect(peerHeadline("Bergen", "Fjell", 150, [peer("Bea", 180), peer("Cy", 90)])).toBe("You are 2nd of 3 in Fjell on Bergen.");
    expect(peerHeadline("Bergen", "Fjell", 180, [peer("Bea", 180)])).toBe("You are joint 1st of 2 in Fjell on Bergen.");
  });

  it("has a short form that leads the names on short phones, and none when nobody else has played", () => {
    expect(peerHeadlineShort(150, [peer("Bea", 180), peer("Cy", 90)])).toBe("You are 2nd of 3");
    expect(peerHeadlineShort(180, [peer("Bea", 180)])).toBe("You are joint 1st of 2");
    expect(peerHeadlineShort(150, [])).toBeNull();
  });

  it("reads out a score with distance and the tiers found", () => {
    expect(peerLabel(peer("Bea", 180, { distanceKm: 12.4, countryBonus: 50, stateBonus: 30 }))).toBe(
      "Bea, 180 points, 12 km away, found the country and state.",
    );
    expect(peerLabel(peer("Cy", 20, { distanceKm: 0.3 }))).toBe("Cy, 20 points, under 1 km away, no bonus.");
    expect(peerLabel(peer("Ed", 1, { distanceKm: 9000 }))).toBe("Ed, 1 point, 9,000 km away, no bonus.");
    expect(peerLabel(peer("Di", 200, { countryBonus: 50, stateBonus: 30, countyBonus: 20 }))).toBe(
      "Di, 200 points, 100 km away, found the country, state and county.",
    );
  });
});
