import type { Continent, CountryCode, LatLng } from "@maptap/shared";

export interface City {
  /** GeoNames id. Stable across rebuilds. */
  id: number;
  name: string;
  country: CountryCode;
  lat: number;
  lng: number;
  pop: number;
}

export interface Country {
  code: CountryCode;
  name: string;
  continent: Continent;
}

/** Country under a point, snapping coastal water to the nearest coast. null in open water. */
export type CountryLookup = (point: LatLng) => CountryCode | null;
