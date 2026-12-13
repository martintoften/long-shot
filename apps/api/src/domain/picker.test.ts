import { CONTINENTS, type CountryCode } from "@maptap/shared";
import { describe, expect, it } from "vitest";
import { CITIES, COUNTRIES } from "../testing/fixtures.ts";
import { drawGameCities, lapFor, pickGameCities, seededRng, type RoundHistoryEntry } from "./picker.ts";
import type { City, Country } from "./types.ts";
import { buildWorld, type World } from "./world.ts";

/** 30 countries over 6 continents. Country C00 has 400 cities, the rest 20 to 49: a heavily skewed pool. */
function skewedWorld(): World {
  const continents = CONTINENTS.filter((c) => c !== "AN");
  const countries: Country[] = Array.from({ length: 30 }, (_, i) => ({
    code: String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26)),
    name: `Country ${i}`,
    continent: continents[i % continents.length]!,
  }));
  const rng = seededRng(99);
  const cities: City[] = countries.flatMap((country, i) =>
    Array.from({ length: i === 0 ? 400 : 20 + i }, (_, j) => ({
      id: i * 1000 + j,
      name: `City ${i}-${j}`,
      country: country.code,
      lat: 0,
      lng: 0,
      pop: Math.floor(1000 + rng() * 1_000_000),
    })),
  );
  return buildWorld(cities, countries);
}

const continentOf = (world: World, code: CountryCode) => world.countryByCode.get(code)!.continent;

function expectGameRules(world: World, cities: readonly City[]) {
  expect(new Set(cities.map((c) => c.id)).size).toBe(cities.length);
  expect(new Set(cities.map((c) => c.country)).size).toBe(cities.length);
  const perContinent = new Map<string, number>();
  for (const c of cities) perContinent.set(continentOf(world, c.country), (perContinent.get(continentOf(world, c.country)) ?? 0) + 1);
  expect(Math.max(...perContinent.values())).toBeLessThanOrEqual(2);
}

/** Plays `games` games for one membership, feeding each draw back as history. */
function simulate(world: World, games: number, seed: number) {
  const rng = seededRng(seed);
  const history: RoundHistoryEntry[] = [];
  const draws: { lap: number; cities: City[] }[] = [];
  for (let g = 0; g < games; g++) {
    const draw = drawGameCities(world, history, rng, 5);
    draws.push(draw);
    history.push(...draw.cities.map((c) => ({ cityId: c.id, lap: draw.lap })));
  }
  return draws;
}

describe("pickGameCities", () => {
  it("keeps countries distinct and continents at most twice over thousands of seeded games", () => {
    const world = skewedWorld();
    for (let seed = 1; seed <= 3000; seed++) {
      const cities = pickGameCities({
        cities: world.cities,
        countries: world.countryByCode,
        takenCityIds: new Set(),
        countrySeenCounts: new Map(),
        rng: seededRng(seed),
        n: 5,
      });
      expect(cities).toHaveLength(5);
      expectGameRules(world, cities);
    }
  });

  it("reproduces a game from the same seed", () => {
    const world = skewedWorld();
    const ids = (seed: number) => simulate(world, 20, seed).flatMap((d) => d.cities.map((c) => c.id));
    expect(ids(7)).toEqual(ids(7));
    expect(ids(7)).not.toEqual(ids(8));
  });

  it("evens out countries instead of following city counts", () => {
    const world = skewedWorld();
    const counts = new Map<CountryCode, number>();
    for (const draw of simulate(world, 120, 3)) {
      expectGameRules(world, draw.cities);
      for (const c of draw.cities) counts.set(c.country, (counts.get(c.country) ?? 0) + 1);
    }
    const picks = [...counts.values()];
    const total = picks.reduce((a, b) => a + b, 0);
    expect(counts.size).toBe(30);
    // 600 rounds over 30 countries is 20 each. The seen weighting keeps every country within 30% of that.
    expect(Math.min(...picks)).toBeGreaterThanOrEqual(14);
    expect(Math.max(...picks)).toBeLessThanOrEqual(26);
    // A city-count weighted picker would give the 400-city country about 28% of rounds.
    const bigShare = (counts.get(world.cities[0]!.country) ?? 0) / total;
    const baselineShare = 400 / world.cities.length;
    expect(baselineShare).toBeGreaterThan(0.25);
    expect(bigShare).toBeLessThan(0.05);
  });

  it("never repeats a city until the pool is exhausted, then starts a new lap", () => {
    const world = buildWorld(CITIES, COUNTRIES);
    const draws = simulate(world, 30, 11);
    let lap = 0;
    let taken = new Set<number>();
    for (const draw of draws) {
      if (draw.lap !== lap) {
        expect(draw.lap).toBe(lap + 1);
        expect(world.cities.length - taken.size).toBeLessThan(5);
        lap = draw.lap;
        taken = new Set();
      }
      for (const c of draw.cities) {
        expect(taken.has(c.id)).toBe(false);
        taken.add(c.id);
      }
      expect(new Set(draw.cities.map((c) => c.id)).size).toBe(5);
    }
    expect(lap).toBeGreaterThanOrEqual(2);
  });

  it("uses every remaining untaken city before reusing taken ones", () => {
    const world = buildWorld(CITIES, COUNTRIES);
    const untaken = [CITIES[0]!.id, CITIES[20]!.id];
    const takenCityIds = new Set(CITIES.map((c) => c.id).filter((id) => !untaken.includes(id)));
    const draw = drawGameCities(world, [...takenCityIds].map((cityId) => ({ cityId, lap: 0 })), seededRng(5), 5);
    expect(draw.cities).toHaveLength(5);
    expect(draw.cities.map((c) => c.id)).toEqual(expect.arrayContaining(untaken));
    expect(draw.lap).toBe(1);
  });

  it("relaxes the continent cap, then country distinctness, in a tiny pool", () => {
    const countries: Country[] = [
      { code: "AA", name: "A", continent: "EU" },
      { code: "BB", name: "B", continent: "EU" },
      { code: "CC", name: "C", continent: "EU" },
    ];
    const cities: City[] = [
      ...["AA", "BB", "CC"].map((country, i) => ({ id: i, name: `x${i}`, country, lat: 0, lng: 0, pop: 1 })),
      ...[3, 4, 5].map((id) => ({ id, name: `y${id}`, country: "AA", lat: 0, lng: 0, pop: 1 })),
    ];
    const world = buildWorld(cities, countries);
    for (let seed = 1; seed <= 200; seed++) {
      const picked = pickGameCities({
        cities: world.cities,
        countries: world.countryByCode,
        takenCityIds: new Set(),
        countrySeenCounts: new Map(),
        rng: seededRng(seed),
        n: 5,
      });
      expect(picked).toHaveLength(5);
      expect(new Set(picked.map((c) => c.id)).size).toBe(5);
      // Relaxing continent first means all three countries appear before any country repeats.
      expect(new Set(picked.slice(0, 3).map((c) => c.country)).size).toBe(3);
    }
  });

  it("favours big cities within a country without excluding small ones", () => {
    const countries: Country[] = [{ code: "AA", name: "A", continent: "EU" }];
    const cities: City[] = [
      { id: 1, name: "big", country: "AA", lat: 0, lng: 0, pop: 1_000_000 },
      { id: 2, name: "small", country: "AA", lat: 0, lng: 0, pop: 10_000 },
    ];
    const rng = seededRng(1);
    let big = 0;
    for (let i = 0; i < 2000; i++) {
      const [city] = pickGameCities({ cities, countries: new Map(countries.map((c) => [c.code, c])), takenCityIds: new Set(), countrySeenCounts: new Map(), rng, n: 1 });
      if (city!.id === 1) big++;
    }
    // sqrt weights 1000 : 100, so about 91% big.
    expect(big / 2000).toBeGreaterThan(0.87);
    expect(big / 2000).toBeLessThan(0.95);
  });
});

describe("lapFor", () => {
  const history: RoundHistoryEntry[] = [
    { cityId: 1, lap: 0 },
    { cityId: 2, lap: 0 },
    { cityId: 2, lap: 1 },
    { cityId: 3, lap: 1 },
  ];

  it("starts at lap 0", () => {
    expect(lapFor([], [1, 2])).toBe(0);
  });

  it("stays in the current lap when none of the cities is taken in it, whatever earlier laps had", () => {
    expect(lapFor(history, [1, 4])).toBe(1);
  });

  it("moves to the next lap when any city is taken in the current one", () => {
    expect(lapFor(history, [4, 3])).toBe(2);
  });
});
