import table from "../../data/regions/city-units.json" with { type: "json" };
import type { RegionHit } from "./region-lookup.ts";

/** A city's true units: the region and county under its own point, as ids and names the region lookup also returns. */
export interface CityUnits {
  region: RegionHit | null;
  county: RegionHit | null;
}

/**
 * Written by scripts/build-regions.ts from the unsimplified polygons. Use this, not a lookup of the
 * city's point, for the city side of a comparison: the shipped files are simplified to about 1 km, so
 * a lookup puts a city near a boundary in the neighbour (Tokyo in Shibuya, not Shinjuku). A guess still
 * goes through the lookup, so a pin within about 1 km of a boundary can be off by one unit.
 */
const units: RegionHit[] = table.units.map(([id, name]) => ({ id: id!, name: name! }));
const byCity = new Map<number, CityUnits>(
  table.cities.map(([city, region, county]) => [city!, { region: region == null ? null : units[region]!, county: county == null ? null : units[county]! }]),
);

/** Null for a tier the city's country has no data for, or where its point lies in no unit. Throws for an id that is not in data/cities.json. */
export function cityUnits(cityId: number): CityUnits {
  const found = byCity.get(cityId);
  if (!found) throw new Error(`city ${cityId} has no entry in data/regions/city-units.json, rerun scripts/build-regions.ts`);
  return found;
}
