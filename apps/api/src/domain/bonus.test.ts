import { scoreBonusRound } from "@maptap/shared";
import { describe, expect, it } from "vitest";
import { fakeLookup, fakeRegions } from "../testing/fixtures.ts";
import { NORWAY_PLACES, placeByName } from "../testing/norway-fixtures.ts";
import { bonusPeerScores, createBonusJudge, drawBonusPlace, parseNorwayPlaces, type BonusHistoryEntry, type NorwayPlace } from "./bonus.ts";
import { seededRng } from "./picker.ts";

describe("parseNorwayPlaces", () => {
  it("joins each place to its municipality and county", () => {
    const places = parseNorwayPlaces({
      counties: [["c1", "Vestland"]],
      municipalities: [["m1", "Bergen", 0]],
      places: [[1, "Åsane", 60.46, 5.32, 40000, 0, null], [2, "Ulriken", 60.38, 5.39, 0, 0, "mountain"]],
    });
    expect(places[1]).toEqual({
      id: 2,
      name: "Ulriken",
      lat: 60.38,
      lng: 5.39,
      pop: 0,
      kind: "mountain",
      county: { id: "c1", name: "Vestland" },
      municipality: { id: "m1", name: "Bergen" },
    });
  });

  it("throws on a dangling index", () => {
    expect(() => parseNorwayPlaces({ counties: [], municipalities: [["m1", "Bergen", 3]], places: [] })).toThrow(/county 3/);
  });
});

describe("drawBonusPlace", () => {
  it("never repeats a place within a lap, then starts the next lap", () => {
    const rng = seededRng(3);
    const history: BonusHistoryEntry[] = [];
    for (let i = 0; i < NORWAY_PLACES.length; i++) {
      const { lap, place } = drawBonusPlace(NORWAY_PLACES, history, rng);
      expect(lap).toBe(0);
      history.push({ placeId: place.id, lap });
    }
    expect(new Set(history.map((h) => h.placeId)).size).toBe(NORWAY_PLACES.length);
    const next = drawBonusPlace(NORWAY_PLACES, history, rng);
    expect(next.lap).toBe(1);
    history.push({ placeId: next.place.id, lap: next.lap });
    expect(drawBonusPlace(NORWAY_PLACES, history, rng).place.id).not.toBe(next.place.id);
  });

  it("spreads over the counties rather than the populous one", () => {
    // 30 big towns in one county, a village each in two others. Weighted by population alone the villages would almost
    // never come up; by county first they take about two of the first three draws.
    const unit = (id: string) => ({ id, name: id });
    const place = (id: number, county: string, pop: number): NorwayPlace => ({
      id, name: `P${id}`, lat: 60, lng: 10, pop, kind: null, county: unit(county), municipality: unit(`m${id}`),
    });
    const places = [...Array.from({ length: 30 }, (_, i) => place(i, "big", 100_000)), place(100, "north", 300), place(101, "west", 300)];
    let lone = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const rng = seededRng(seed);
      const history: BonusHistoryEntry[] = [];
      for (let i = 0; i < 3; i++) history.push({ placeId: drawBonusPlace(places, history, rng).place.id, lap: 0 });
      lone += history.filter((h) => h.placeId >= 100).length;
    }
    expect(lone / 200).toBeGreaterThan(1.5);
  });
});

describe("bonus judge", () => {
  const judge = createBonusJudge({ lookupCountry: fakeLookup, regions: fakeRegions });
  const place = placeByName("Holmenkollen");

  it("gives everything on the place", async () => {
    const o = await judge(place, { lat: place.lat, lng: place.lng });
    expect(o).toMatchObject({ distanceScore: 100, countyBonus: 60, municipalityBonus: 40, score: 200, guessCountryCode: "NO" });
    expect(o.areas.county).toEqual({ truth: place.county, guess: place.county });
  });

  it("pays the county but not the municipality about 60 km off inside the county", async () => {
    const o = await judge(place, { lat: place.lat - 0.55, lng: place.lng });
    expect(o.distanceKm).toBeGreaterThan(55);
    expect(o).toMatchObject({ ...scoreBonusRound(o.distanceKm, { county: true, municipality: false }), countyBonus: 60, municipalityBonus: 0 });
    expect(o.areas.municipality.guess).toBeNull();
  });

  it("pays nothing but distance for a pin in Sweden, and names the pin's own units", async () => {
    const o = await judge(place, { lat: 59.33, lng: 18.07 });
    expect(o).toMatchObject({ guessCountryCode: "SE", countyBonus: 0, municipalityBonus: 0 });
    expect(o.areas.county.guess?.name).toBe("Stockholm State");
  });

  it("pays nothing at all in open water far away", async () => {
    const o = await judge(place, { lat: -30, lng: -15 });
    expect(o).toMatchObject({ guessCountryCode: null, score: 0 });
  });
});

describe("bonusPeerScores", () => {
  const row = (memberId: string, score: number, guessedAt: string, distanceKm = 10) => ({
    memberId, displayName: memberId, distanceKm, distanceScore: score, countyBonus: 0, municipalityBonus: 0, score, guessedAt,
  });

  it("shows nothing before the caller has guessed, whatever the rows", () => {
    expect(bonusPeerScores({ id: "r", index: 0, place: "Åsane", guessed: false }, [row("bea", 50, "t1")])).toEqual({ roundId: "r", rounds: [] });
  });

  it("lists each other member once, with their first guess, best first", () => {
    const res = bonusPeerScores({ id: "r", index: 0, place: "Åsane", guessed: true }, [
      row("bea", 50, "t2"),
      row("bea", 90, "t9"),
      row("cy", 120, "t3"),
      row("dan", 50, "t4", 5),
    ]);
    expect(res.rounds).toHaveLength(1);
    expect(res.rounds[0]!.scores.map((s) => [s.displayName, s.score])).toEqual([["cy", 120], ["dan", 50], ["bea", 50]]);
    expect(res.rounds[0]!.scores[0]).not.toHaveProperty("guessedAt");
  });
});
