import { describe, expect, it } from "vitest";
import citiesJson from "../../data/cities.json" with { type: "json" };
import index from "../../data/regions/index.json" with { type: "json" };
import type { City } from "../domain/types.ts";
import { regionLookup } from "./region-data.ts";
import { REGION_LOADERS } from "./region-loaders.js";
import { regionsAt } from "./region-lookup.ts";

const cities: City[] = citiesJson;

describe("regionLookup on the committed region files", () => {
  it.each([
    ["Bergen", 60.3913, 5.3221, "NO", "Vestland", "Bergen"],
    ["Oslo", 59.9139, 10.7522, "NO", "Oslo", "Oslo"],
    ["Sandvika, Bærum, next to Oslo", 59.889, 10.5229, "NO", "Akershus", "Bærum"],
    ["Brooklyn", 40.6782, -73.9442, "US", "New York", "Kings County, New York"],
    ["Manhattan", 40.7831, -73.9712, "US", "New York", "New York County"],
    ["Newark", 40.7357, -74.1724, "US", "New Jersey", "Essex County, New Jersey"],
    ["Munich", 48.1351, 11.582, "DE", "Bayern", "München"],
    ["Zurich", 47.3769, 8.5417, "CH", "Zürich", "Zürich"],
    ["Mumbai", 19.076, 72.8777, "IN", "Maharashtra", "Mumbai Suburban District"],
    ["São Paulo, county from geoBoundaries", -23.5505, -46.6333, "BR", "São Paulo", "São Paulo"],
    ["Campinas", -22.9056, -47.0608, "BR", "São Paulo", "Campinas"],
    ["Prague, a region with no counties is its own county", 50.0755, 14.4378, "CZ", "Praha", "Praha"],
    ["Washington DC", 38.8977, -77.0365, "US", "District of Columbia", "District of Columbia"],
    ["Kazan, county name transliterated", 55.7963, 49.1088, "RU", "Tatarstan", "Kazan"],
    ["Suva, Fiji west of the antimeridian", -18.1416, 178.4419, "FJ", "Central", "Rewa"],
    ["Lakeba, Fiji east of the antimeridian", -18.2, -178.8, "FJ", "Eastern", "Lau"],
    ["Anadyr, Chukotka west of the antimeridian", 64.7337, 177.4968, "RU", "Chukotka Autonomous Okrug", "Anadyr Urban Okrug"],
    ["Uelen, Chukotka east of the antimeridian", 66.16, -169.81, "RU", "Chukotka Autonomous Okrug", "Chukotsky District"],
  ])("%s", async (_name, lat, lng, country, region, county) => {
    const got = await regionsAt(regionLookup, { lat, lng }, country);
    expect([got.region?.name, got.county?.name]).toEqual([region, county]);
  });

  it("tells Bærum from Oslo", async () => {
    const oslo = await regionLookup.lookup({ lat: 59.9139, lng: 10.7522 }, "NO", "county");
    const baerum = await regionLookup.lookup({ lat: 59.889, lng: 10.5229 }, "NO", "county");
    expect(oslo?.id).toBeTruthy();
    expect(baerum?.id).not.toBe(oslo?.id);
  });

  it("returns null in open sea far from the country's units", async () => {
    expect(await regionLookup.lookup({ lat: 66, lng: 2 }, "NO", "region")).toBeNull();
    expect(await regionLookup.lookup({ lat: 66, lng: 2 }, "NO", "county")).toBeNull();
  });

  it("has no county tier for Ireland or Taiwan, but has their regions", async () => {
    for (const [country, lat, lng] of [["IE", 53.3498, -6.2603], ["TW", 25.033, 121.5654]] as const) {
      expect(regionLookup.hasLevel(country, "county")).toBe(false);
      expect(await regionLookup.lookup({ lat, lng }, country, "county")).toBeNull();
      expect(regionLookup.hasLevel(country, "region")).toBe(true);
      expect(await regionLookup.lookup({ lat, lng }, country, "region")).not.toBeNull();
    }
  });

  it("has no data for a country left out of the files", async () => {
    for (const country of ["AQ", "ZZ"]) {
      expect(regionLookup.hasLevel(country, "region")).toBe(false);
      expect(regionLookup.hasLevel(country, "county")).toBe(false);
      expect(await regionLookup.lookup({ lat: -80, lng: 0 }, country, "region")).toBeNull();
    }
    expect(REGION_LOADERS.AQ).toBeUndefined();
  });

  it("has a loader for every country in the index and nothing else", () => {
    expect(Object.keys(REGION_LOADERS).sort()).toEqual(Object.keys(index.countries).sort());
  });

  it("resolves every city's own point in each tier its country has, and nests the county in the region", async () => {
    const noRegion: string[] = [];
    const noCounty: string[] = [];
    const notNested: string[] = [];
    const parentOf = new Map<string, string | null>();
    for (const cc of Object.keys(REGION_LOADERS)) {
      const { units } = (await REGION_LOADERS[cc]!()).default;
      for (const u of units) parentOf.set(u.id, u.parent === null ? null : units[u.parent]!.id);
    }
    for (const c of cities) {
      const { region, county } = await regionsAt(regionLookup, c, c.country);
      const label = `${c.name}, ${c.country}`;
      if (!region && regionLookup.hasLevel(c.country, "region")) noRegion.push(label);
      if (!county && regionLookup.hasLevel(c.country, "county")) noCounty.push(label);
      if (region && county && county.id !== region.id && parentOf.get(county.id) !== region.id) notNested.push(label);
    }
    console.log(`cities ${cities.length}: no region ${noRegion.length} (research 1), no county ${noCounty.length} (research 191)`);
    expect(cities.length).toBe(30_793);
    expect(notNested).toEqual([]);
    // Abyei, an area Sudan and South Sudan both claim, is in no Sudanese state and no county.
    expect(noRegion).toEqual(["Abyei, SD"]);
    expect(noCounty).toEqual(["Abyei, SD"]);
  }, 120_000);
});
