import type { NorwayPlace } from "../domain/bonus.ts";
import { CITIES } from "./fixtures.ts";

/**
 * A small bonus list that agrees with the fake units of `fixtures.ts`: every place lies within FAKE_COUNTY_KM of a
 * Norwegian fixture city, so `fakeRegions` puts a pin on it in that city's fake state and county.
 */
const city = (name: string) => {
  const c = CITIES.find((x) => x.name === name && x.country === "NO");
  if (!c) throw new Error(`no fixture city ${name}`);
  return c;
};
const unitsNear = (name: string) => {
  const c = city(name);
  return { county: { id: `state-${c.id}`, name: `${c.name} State` }, municipality: { id: `county-${c.id}`, name: `${c.name} County` } };
};

export const NORWAY_PLACES: NorwayPlace[] = [
  { id: 9001, name: "Holmenkollen", lat: 59.963, lng: 10.667, pop: 5000, kind: null, ...unitsNear("Oslo") },
  { id: 9002, name: "Bygdøy", lat: 59.905, lng: 10.685, pop: 3000, kind: null, ...unitsNear("Oslo") },
  { id: 9003, name: "Åsane", lat: 60.465, lng: 5.322, pop: 40000, kind: null, ...unitsNear("Bergen") },
  { id: 9004, name: "Ulriken", lat: 60.378, lng: 5.387, pop: 0, kind: "mountain", ...unitsNear("Bergen") },
  { id: 9005, name: "Kvaløysletta", lat: 69.696, lng: 18.88, pop: 7000, kind: null, ...unitsNear("Tromsø") },
  { id: 9006, name: "Tromsdalen", lat: 69.646, lng: 19.0, pop: 9000, kind: null, ...unitsNear("Tromsø") },
];

export function placeByName(name: string): NorwayPlace {
  const place = NORWAY_PLACES.find((p) => p.name === name);
  if (!place) throw new Error(`no fixture place ${name}`);
  return place;
}
