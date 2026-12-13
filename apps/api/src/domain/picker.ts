import type { Continent, CountryCode } from "@maptap/shared";
import type { City, Country } from "./types.ts";
import type { World } from "./world.ts";

/** Uniform in [0, 1). */
export type Rng = () => number;

/** mulberry32: small, fast, good enough for game variety, reproducible from a seed. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface PickInput {
  cities: readonly City[];
  countries: ReadonlyMap<CountryCode, Country>;
  takenCityIds: ReadonlySet<number>;
  countrySeenCounts: ReadonlyMap<CountryCode, number>;
  rng: Rng;
  n: number;
}

interface Rule {
  distinctCountries: boolean;
  maxPerContinent: number;
}

/** Strict first. A tiny pool relaxes the continent cap, then country distinctness. */
const RULES: readonly Rule[] = [
  { distinctCountries: true, maxPerContinent: 2 },
  { distinctCountries: true, maxPerContinent: Infinity },
  { distinctCountries: false, maxPerContinent: Infinity },
];

/**
 * Picks up to `n` distinct cities. Untaken cities always come first. Only when fewer than `n`
 * untaken cities remain does it fill the game from already taken ones.
 */
export function pickGameCities(input: PickInput): City[] {
  const picked: City[] = [];
  const fresh = input.cities.filter((c) => !input.takenCityIds.has(c.id));
  const reused = input.cities.filter((c) => input.takenCityIds.has(c.id));
  for (const pool of [fresh, reused]) {
    const byCountry = groupBy(pool, (c) => c.country);
    for (const rule of RULES) {
      while (picked.length < input.n) {
        const city = pickOne(byCountry, picked, rule, input);
        if (!city) break;
        picked.push(city);
      }
    }
  }
  return picked;
}

function pickOne(
  byCountry: ReadonlyMap<CountryCode, readonly City[]>,
  picked: readonly City[],
  rule: Rule,
  { countries, countrySeenCounts, rng }: PickInput,
): City | undefined {
  const pickedIds = new Set(picked.map((c) => c.id));
  const inGame = countBy(picked, (c) => c.country);
  const continentOf = (code: CountryCode): Continent | undefined => countries.get(code)?.continent;
  const perContinent = countBy(picked, (c) => continentOf(c.country));

  const options: { available: City[]; weight: number }[] = [];
  for (const [code, cities] of byCountry) {
    const continent = continentOf(code);
    if (continent === undefined) continue;
    if (rule.distinctCountries && inGame.has(code)) continue;
    if ((perContinent.get(continent) ?? 0) >= rule.maxPerContinent) continue;
    const available = cities.filter((c) => !pickedIds.has(c.id));
    if (available.length === 0) continue;
    const seen = (countrySeenCounts.get(code) ?? 0) + (inGame.get(code) ?? 0);
    options.push({ available, weight: 1 / (1 + seen) ** 2 });
  }
  const country = weightedChoice(options, (o) => o.weight, rng);
  return country && weightedChoice(country.available, (c) => Math.sqrt(Math.max(c.pop, 1)), rng);
}

export interface RoundHistoryEntry {
  cityId: number;
  /** Laps restart the taken set once the pool is exhausted. */
  lap: number;
}

function currentLap(history: readonly RoundHistoryEntry[]) {
  const lap = history.reduce((max, h) => Math.max(max, h.lap), 0);
  return { lap, takenCityIds: new Set(history.filter((h) => h.lap === lap).map((h) => h.cityId)) };
}

/** The lap `cityIds` belong to after `history`: the current one, or the next when any of them is taken in it. */
export function lapFor(history: readonly RoundHistoryEntry[], cityIds: readonly number[]): number {
  const { lap, takenCityIds } = currentLap(history);
  return cityIds.some((id) => takenCityIds.has(id)) ? lap + 1 : lap;
}

/**
 * The picker plus the "taken" bookkeeping, over a group's dealt cities. Taken is the set of cities in the current lap.
 * A deal that had to reuse a taken city starts the next lap, so `(group, lap, city)` stays unique.
 */
export function drawGameCities(world: World, history: readonly RoundHistoryEntry[], rng: Rng, n: number) {
  const { takenCityIds } = currentLap(history);
  const countrySeenCounts = countBy(history, (h) => world.cityById.get(h.cityId)?.country);
  const cities = pickGameCities({
    cities: world.cities,
    countries: world.countryByCode,
    takenCityIds,
    countrySeenCounts,
    rng,
    n,
  });
  return { lap: lapFor(history, cities.map((c) => c.id)), cities };
}

function weightedChoice<T>(items: readonly T[], weight: (item: T) => number, rng: Rng): T | undefined {
  const total = items.reduce((sum, item) => sum + weight(item), 0);
  let r = rng() * total;
  for (const item of items) {
    r -= weight(item);
    if (r < 0) return item;
  }
  return items.at(-1);
}

function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

function countBy<T, K>(items: readonly T[], key: (item: T) => K | undefined): Map<K, number> {
  const counts = new Map<K, number>();
  for (const item of items) {
    const k = key(item);
    if (k !== undefined) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}
