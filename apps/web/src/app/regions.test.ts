import { describe, expect, it } from "vitest";
import type { ContinentStats, CountryStats } from "@maptap/shared";
import { MIN_COUNTRY_ROUNDS, rankRegions } from "./regions.ts";

const continent = (code: ContinentStats["continent"], avgScore: number, rounds = 4): ContinentStats => ({
  continent: code,
  rounds,
  avgScore,
  avgDistanceKm: 100,
  countryHitRate: 0.5,
});
const country = (code: string, avgScore: number, rounds: number): CountryStats => ({
  countryCode: code,
  countryName: `Land ${code}`,
  continent: "EU",
  center: { lat: 0, lng: 0 },
  rounds,
  avgScore,
  avgDistanceKm: 100,
  countryHitRate: 0.5,
});

describe("rankRegions", () => {
  it("lists continents before countries, best first in strongest and worst first in needs work", () => {
    const r = rankRegions({
      byContinent: [continent("EU", 140), continent("AF", 60), continent("AS", 180), continent("SA", 20)],
      byCountry: [country("NO", 190, 3), country("SE", 40, 4), country("FI", 120, 5), country("DK", 80, 3)],
    });
    expect(r.strongest.map((x) => x.name)).toEqual(["Asia", "Europe", "Land NO", "Land FI"]);
    expect(r.weakest.map((x) => x.name)).toEqual(["South America", "Africa", "Land SE", "Land DK"]);
  });

  it(`leaves out countries with fewer than ${MIN_COUNTRY_ROUNDS} rounds`, () => {
    const r = rankRegions({
      byContinent: [],
      byCountry: [country("NO", 198, MIN_COUNTRY_ROUNDS - 1), country("SE", 2, 1), country("FI", 160, 3), country("DK", 20, 3)],
    });
    expect(r.strongest.map((x) => x.key)).toEqual(["FI"]);
    expect(r.weakest.map((x) => x.key)).toEqual(["DK"]);
  });

  it("never puts a region in both lists, and a lone region in neither", () => {
    const one = rankRegions({ byContinent: [continent("EU", 100)], byCountry: [] });
    expect(one).toEqual({ strongest: [], weakest: [] });
    const three = rankRegions({ byContinent: [continent("EU", 100), continent("AF", 180), continent("AS", 20)], byCountry: [] });
    expect(three.strongest.map((x) => x.key)).toEqual(["AF"]);
    expect(three.weakest.map((x) => x.key)).toEqual(["AS"]);
  });

  it("shows at most three of each kind per list", () => {
    const codes = ["AF", "AN", "AS", "EU", "NA", "OC", "SA"] as const;
    const r = rankRegions({ byContinent: codes.map((c, i) => continent(c, i * 20)), byCountry: [] });
    expect(r.strongest).toHaveLength(3);
    expect(r.weakest).toHaveLength(3);
    expect(r.strongest[0]!.key).toBe("SA");
    expect(r.weakest[0]!.key).toBe("AF");
  });
});
