import type { CountryCode } from "@maptap/shared";
import type { City, Country } from "./types.ts";

/** The static dataset, indexed once at startup. Cities whose country is unknown are dropped here so nothing downstream has to check. */
export interface World {
  cities: readonly City[];
  cityById: ReadonlyMap<number, City>;
  countryByCode: ReadonlyMap<CountryCode, Country>;
}

export function buildWorld(cities: readonly City[], countries: readonly Country[]): World {
  const countryByCode = new Map(countries.map((c) => [c.code, c]));
  const known = cities.filter((c) => countryByCode.has(c.country));
  return { cities: known, cityById: new Map(known.map((c) => [c.id, c])), countryByCode };
}

export function cityOf(world: World, id: number): City {
  const city = world.cityById.get(id);
  if (!city) throw new Error(`city ${id} is not in the dataset`);
  return city;
}

export function countryOf(world: World, code: CountryCode): Country {
  const country = world.countryByCode.get(code);
  if (!country) throw new Error(`country ${code} is not in the dataset`);
  return country;
}
