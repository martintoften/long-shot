import { haversineKm, SCORING, scoreRound, type Area, type CountryCode, type LatLng, type TierHits } from "@maptap/shared";
import type { CityUnits } from "../geo/city-units.ts";
import type { RegionLookup } from "../geo/region-lookup.ts";
import type { Outcome } from "./game.ts";
import type { City, CountryLookup } from "./types.ts";

/** What the hit rules look at. Unit ids only: names never decide a bonus. */
export interface HitInput {
  distanceKm: number;
  /** Whether the city's country has polygons for the state and county tiers at all. */
  tiers: { state: boolean; county: boolean };
  /** The city's own units. A null state or county means the city lies in no unit of that tier. */
  truth: { country: CountryCode; state: string | null; county: string | null };
  /** The pin's units. country null in open water. */
  guess: { country: CountryCode | null; state: string | null; county: string | null };
}

/**
 * The bonus rules, nested: state needs the country, county needs the state. A tier the city's country has no data
 * for, or where the city lies in no unit, pays whenever the tier above pays. A pin within `graceKm` earns every tier.
 */
export function judgeHits({ distanceKm, tiers, truth, guess }: HitInput): TierHits {
  if (distanceKm <= SCORING.graceKm) return { country: true, state: true, county: true };
  const country = guess.country === truth.country;
  const state = country && (!tiers.state || truth.state === null || guess.state === truth.state);
  const county = state && (!tiers.county || truth.county === null || guess.county === truth.county);
  return { country, state, county };
}

export interface JudgeDeps {
  lookupCountry: CountryLookup;
  regions: RegionLookup;
  cityUnits: (cityId: number) => CityUnits;
  /** Display name of a country code. */
  countryName: (code: CountryCode) => string;
}

export type Judge = (city: City, guess: LatLng) => Promise<Outcome>;

/**
 * Scores one guess against one city. The city's units come from `cityUnits` (unsimplified polygons), the pin's from
 * the simplified lookup in the pin's own country, so the result can name where the pin was even in another country.
 */
export function createJudge({ lookupCountry, regions, cityUnits, countryName }: JudgeDeps): Judge {
  const area = (code: CountryCode): Area => ({ id: code, name: countryName(code) });
  return async (city, guess) => {
    const distanceKm = haversineKm(guess, city);
    const guessCountry = lookupCountry(guess);
    const [guessState, guessCounty] = guessCountry
      ? await Promise.all([regions.lookup(guess, guessCountry, "region"), regions.lookup(guess, guessCountry, "county")])
      : [null, null];
    const truth = cityUnits(city.id);
    const hits = judgeHits({
      distanceKm,
      tiers: { state: regions.hasLevel(city.country, "region"), county: regions.hasLevel(city.country, "county") },
      truth: { country: city.country, state: truth.region?.id ?? null, county: truth.county?.id ?? null },
      guess: { country: guessCountry, state: guessState?.id ?? null, county: guessCounty?.id ?? null },
    });
    return {
      guess,
      guessCountryCode: guessCountry,
      distanceKm,
      ...scoreRound(distanceKm, hits),
      areas: {
        country: { truth: area(city.country), guess: guessCountry === null ? null : area(guessCountry) },
        state: { truth: truth.region, guess: guessState },
        county: { truth: truth.county, guess: guessCounty },
      },
    };
  };
}
