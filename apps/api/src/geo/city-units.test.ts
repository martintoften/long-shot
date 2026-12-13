import { describe, expect, it } from "vitest";
import citiesJson from "../../data/cities.json" with { type: "json" };
import type { City } from "../domain/types.ts";
import { cityUnits } from "./city-units.ts";
import { regionLookup } from "./region-data.ts";
import { REGION_LOADERS } from "./region-loaders.js";
import { regionsAt } from "./region-lookup.ts";

const cities: City[] = citiesJson;
const tokyo = cities.find((c) => c.name === "Tokyo" && c.country === "JP")!;

describe("cityUnits", () => {
  it("puts Tokyo's point, the Metropolitan Government building, in Shinjuku where the simplified lookup says Shibuya", async () => {
    expect((await regionLookup.lookup(tokyo, "JP", "county"))?.name).toBe("Shibuya");
    expect(cityUnits(tokyo.id).county?.name).toBe("Shinjuku");
    expect(cityUnits(tokyo.id).region?.name).toBe("Tokyo");
  });

  it("throws for a city id it does not know", () => {
    expect(() => cityUnits(-1)).toThrow(/no entry/);
  });

  it("covers every city with units from its country's file, nested, agreeing with the lookup except near a boundary", async () => {
    const units = new Map<string, { country: string; level: string; parent: string | null }>();
    for (const [country, load] of Object.entries(REGION_LOADERS)) {
      const file = (await load!()).default.units;
      for (const u of file) units.set(u.id, { country, level: u.level, parent: u.parent === null ? null : file[u.parent]!.id });
    }
    const problems: string[] = [];
    let differ = 0, noRegion = 0, noCounty = 0;
    for (const c of cities) {
      const label = `${c.name}, ${c.country}`;
      const { region, county } = cityUnits(c.id);
      const looked = await regionsAt(regionLookup, c, c.country);
      for (const [level, hit] of [["region", region], ["county", county]] as const) {
        if (hit === null) {
          if (regionLookup.hasLevel(c.country, level)) level === "region" ? noRegion++ : noCounty++;
          continue;
        }
        const unit = units.get(hit.id);
        if (!regionLookup.hasLevel(c.country, level)) problems.push(`${label}: ${level} ${hit.id} where the country has no ${level} tier`);
        if (unit?.country !== c.country) problems.push(`${label}: ${level} ${hit.id} is not in ${c.country}.json`);
      }
      // A county is a child of the city's region, or the region itself where it has no county under the point.
      if (county && county.id !== region?.id && units.get(county.id)?.parent !== (region?.id ?? null)) problems.push(`${label}: county not in its region`);
      if (region?.id !== looked.region?.id || county?.id !== looked.county?.id) differ++;
    }
    console.log(`city units: ${differ} cities differ from the simplified lookup of their point, ${noRegion} have no region, ${noCounty} no county`);
    expect(problems).toEqual([]);
    expect(differ).toBeGreaterThan(0);
    expect(differ).toBeLessThan(cities.length / 100);
    // Abyei, which Sudan and South Sudan both claim, is in no Sudanese state, as for the lookup.
    expect([noRegion, noCounty]).toEqual([1, 1]);
  }, 120_000);
});
