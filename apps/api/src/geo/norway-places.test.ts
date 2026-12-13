import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { haversineKm } from "@maptap/shared";
import { describe, expect, it } from "vitest";
import json from "../../data/norway-places.json" with { type: "json" };
import { parseNorwayPlaces } from "../domain/bonus.ts";
import { lookupCountry } from "./country-lookup.ts";
import { regionLookup } from "./region-data.ts";

const places = parseNorwayPlaces(json);
const key = (name: string) => name.toLocaleLowerCase("nb");

describe("the committed Norway list for the bonus round", () => {
  it("has between 300 and 1000 places in under 200 KB", () => {
    expect(places.length).toBeGreaterThanOrEqual(300);
    expect(places.length).toBeLessThanOrEqual(1000);
    expect(statSync(fileURLToPath(new URL("../../data/norway-places.json", import.meta.url))).size).toBeLessThan(200_000);
  });

  it("has unique ids and unique names, written with Norwegian letters", () => {
    expect(new Set(places.map((p) => p.id)).size).toBe(places.length);
    expect(new Set(places.map((p) => key(p.name))).size).toBe(places.length);
    for (const name of ["Tromsø", "Ålesund", "Bodø", "Mo i Rana", "Karasjok", "Å"]) expect(places.map((p) => p.name)).toContain(name);
    expect(places.some((p) => /[^\p{L} .'-]/u.test(p.name))).toBe(false);
  });

  it("keeps every place inside Norway, on the mainland or its coast (no Svalbard)", () => {
    const outside = places.filter((p) => lookupCountry(p) !== "NO");
    expect(outside.map((p) => p.name)).toEqual([]);
    expect(places.every((p) => p.lat > 57.9 && p.lat < 71.2 && p.lng > 4.5 && p.lng < 31.2)).toBe(true);
  });

  it("stores the county and municipality the region lookup gives a pin on the place", async () => {
    for (const p of places) {
      const [county, municipality] = await Promise.all([regionLookup.lookup(p, "NO", "region"), regionLookup.lookup(p, "NO", "county")]);
      expect([p.name, county?.id, municipality?.id]).toEqual([p.name, p.county.id, p.municipality.id]);
    }
  });

  it("covers all 15 counties and most municipalities", () => {
    const counties = new Map<string, number>();
    for (const p of places) counties.set(p.county.name, (counties.get(p.county.name) ?? 0) + 1);
    expect(counties.size).toBe(15);
    expect(new Set(places.map((p) => p.municipality.id)).size).toBeGreaterThan(300);
    // Spread, not just the big cities: most places are small.
    expect(places.filter((p) => p.kind === null && p.pop < 2000).length).toBeGreaterThan(places.length / 3);
  });

  it("has no two places with the same name close together (duplicates)", () => {
    const byName = new Map<string, typeof places>();
    for (const p of places) byName.set(key(p.name), [...(byName.get(key(p.name)) ?? []), p]);
    for (const [, same] of byName) for (const a of same) for (const b of same) if (a !== b) expect(haversineKm(a, b)).toBeGreaterThan(15);
  });

  it("names landmarks with their kind", () => {
    const nordkapp = places.find((p) => p.name === "Nordkapp");
    expect(nordkapp?.kind).toBe("cape");
    expect(nordkapp?.county.name).toBe("Finnmark");
  });
});
