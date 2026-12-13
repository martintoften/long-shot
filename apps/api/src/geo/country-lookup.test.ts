import { describe, expect, it } from "vitest";
import citiesJson from "../../data/cities.json" with { type: "json" };
import countriesJson from "../../data/countries.json" with { type: "json" };
import shapesJson from "../../data/country-shapes.json" with { type: "json" };
import type { City, Country } from "../domain/types.ts";
import { createCountryLookup, lookupCountry, SNAP_KM } from "./country-lookup.ts";

const cities: City[] = citiesJson;
const countries = countriesJson as Country[];

describe("lookupCountry on the committed dataset", () => {
  it("gives every city its own country, so a perfect guess earns the bonus", () => {
    const wrong = cities.filter((c) => lookupCountry(c) !== c.country).map((c) => `${c.name}, ${c.country}`);
    expect(wrong).toEqual([]);
    expect(cities.length).toBeGreaterThan(25_000);
  });

  it("knows every code it can return and every code a city has", () => {
    const known = new Set(countries.map((c) => c.code));
    expect(shapesJson.countries.map((c) => c.code).filter((code) => !known.has(code))).toEqual([]);
    expect([...new Set(cities.map((c) => c.country))].filter((code) => !known.has(code))).toEqual([]);
  });

  it("has unique ids and unambiguous City, Country prompts", () => {
    expect(new Set(cities.map((c) => c.id)).size).toBe(cities.length);
    expect(new Set(cities.map((c) => `${c.country}|${c.name.toLowerCase()}`)).size).toBe(cities.length);
  });

  it.each([
    ["Oslo", 59.9139, 10.7522, "NO"],
    ["Paris", 48.8566, 2.3522, "FR"],
    ["St Peter's Basilica", 41.9022, 12.4539, "VA"],
    ["Rome", 41.8933, 12.4829, "IT"],
    ["Maseru", -29.31, 27.48, "LS"],
    ["Lesotho highlands", -29.6, 28.6, "LS"],
    ["Bloemfontein", -29.1, 26.2, "ZA"],
    ["Pristina", 42.6629, 21.1655, "XK"],
    ["Nuuk", 64.1814, -51.6941, "GL"],
    ["Greenland ice sheet", 72, -40, "GL"],
    ["Kowloon", 22.3193, 114.1694, "HK"],
    ["Shenzhen", 22.5431, 114.0579, "CN"],
    ["Puerto Rico interior", 18.22, -66.5, "PR"],
    ["Longyearbyen", 78.2233, 15.6469, "SJ"],
    ["Saint-Denis, Reunion", -20.8823, 55.4504, "RE"],
    ["Laayoune", 27.1418, -13.188, "EH"],
    ["10 km off Cabo da Roca", 38.78, -9.615, "PT"],
    ["Suva", -18.1416, 178.4419, "FJ"],
    ["Chukotka west of 180", 68, 179, "RU"],
    ["Chukotka east of 180", 68, -179, "RU"],
    ["near the south pole", -89.9, 45, "AQ"],
  ])("%s (%f, %f) is %s", (_name, lat, lng, code) => {
    expect(lookupCountry({ lat, lng })).toBe(code);
  });

  it.each([
    ["mid Atlantic", 30, -40],
    ["mid Pacific on the antimeridian", 0, 180],
    ["north pole", 90, 0],
    ["Arctic Ocean", 88, -120],
  ])("%s (%f, %f) is open water", (_name, lat, lng) => {
    expect(lookupCountry({ lat, lng })).toBeNull();
  });
});

describe("createCountryLookup", () => {
  // AA: 170..180 E, 0..10 N with a hole at 173..177 E, 3..7 N. BB: an enclave at 178..179 E, 8..9 N.
  const deg = (x: number) => Math.round(x * 1e4);
  const ring = (pts: [number, number][]) =>
    pts.flatMap(([x, y], i) => (i === 0 ? [deg(x), deg(y)] : [deg(x - pts[i - 1]![0]), deg(y - pts[i - 1]![1])]));
  const box = (x0: number, y0: number, x1: number, y1: number) => ring([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
  const lookup = createCountryLookup({
    scale: 1e4,
    countries: [
      { code: "AA", polygons: [[box(170, 0, 180, 10), box(173, 3, 177, 7)]] },
      { code: "BB", polygons: [[box(178, 8, 179, 9)]] },
    ],
  });

  it("finds the polygon under a point and lets an overlapping enclave win", () => {
    expect(lookup({ lat: 1, lng: 171 })).toBe("AA");
    expect(lookup({ lat: 8.5, lng: 178.5 })).toBe("BB");
  });

  it("treats a hole as outside: open water in its middle, snapped near its edge", () => {
    expect(lookup({ lat: 5, lng: 175 })).toBeNull();
    expect(lookup({ lat: 3.1, lng: 175 })).toBe("AA");
  });

  it("snaps across the antimeridian within the snap distance and not beyond", () => {
    // 0.1 deg is about 11 km at the equator, 0.5 deg about 56 km.
    expect(SNAP_KM).toBeGreaterThan(11);
    expect(SNAP_KM).toBeLessThan(56);
    expect(lookup({ lat: 5, lng: -179.9 })).toBe("AA");
    expect(lookup({ lat: 5, lng: -179.5 })).toBeNull();
    expect(lookup({ lat: 10.1, lng: 171 })).toBe("AA");
    expect(lookup({ lat: 10.5, lng: 171 })).toBeNull();
  });

  it("returns null with no shapes at all", () => {
    expect(createCountryLookup({ scale: 1e4, countries: [] })({ lat: 0, lng: 0 })).toBeNull();
  });
});
