import { describe, expect, it } from "vitest";
import citiesJson from "../../data/cities.json" with { type: "json" };
import countriesJson from "../../data/countries.json" with { type: "json" };
import { cityUnits } from "../geo/city-units.ts";
import { lookupCountry } from "../geo/country-lookup.ts";
import { regionLookup } from "../geo/region-data.ts";
import { createJudge, judgeHits, type HitInput } from "./judge.ts";
import type { City } from "./types.ts";

const BERGEN = { country: "NO", state: "vestland", county: "bergen" } as const;
const BOTH = { state: true, county: true };

const row = (distanceKm: number, guess: HitInput["guess"], over: Partial<HitInput> = {}): HitInput => ({
  distanceKm,
  tiers: BOTH,
  truth: BERGEN,
  guess,
  ...over,
});

describe("judgeHits", () => {
  it.each<[string, HitInput, [boolean, boolean, boolean]]>([
    ["same county, far from the point", row(40, { country: "NO", state: "vestland", county: "bergen" }), [true, true, true]],
    ["same state, other county", row(40, { country: "NO", state: "vestland", county: "askoy" }), [true, true, false]],
    ["other state", row(90, { country: "NO", state: "rogaland", county: "stavanger" }), [true, false, false]],
    ["a county id that matches under another state still misses: no county without the state", row(90, { country: "NO", state: "rogaland", county: "bergen" }), [true, false, false]],
    ["another country, even with matching ids", row(400, { country: "SE", state: "vestland", county: "bergen" }), [false, false, false]],
    ["open sea", row(300, { country: null, state: null, county: null }), [false, false, false]],
    ["within 2 km in another country and units", row(1.9, { country: "SE", state: "x", county: "y" }), [true, true, true]],
    ["exactly 2 km in another county", row(2, { country: "NO", state: "vestland", county: "askoy" }), [true, true, true]],
    ["just over 2 km in another county", row(2.01, { country: "NO", state: "vestland", county: "askoy" }), [true, true, false]],
    ["no state tier in the country: the right country pays the state", row(40, { country: "NO", state: null, county: "bergen" }, { tiers: { state: false, county: true } }), [true, true, true]],
    ["no state tier, other county", row(40, { country: "NO", state: null, county: "askoy" }, { tiers: { state: false, county: true } }), [true, true, false]],
    ["no county tier: the right state pays the county", row(40, { country: "NO", state: "vestland", county: null }, { tiers: { state: true, county: false } }), [true, true, true]],
    ["no county tier, other state", row(90, { country: "NO", state: "rogaland", county: null }, { tiers: { state: true, county: false } }), [true, false, false]],
    ["no tiers at all: the country decides everything", row(5, { country: "MC", state: null, county: null }, { tiers: { state: false, county: false }, truth: { country: "MC", state: null, county: null } }), [true, true, true]],
    ["no tiers at all, wrong country", row(5, { country: "FR", state: null, county: null }, { tiers: { state: false, county: false }, truth: { country: "MC", state: null, county: null } }), [false, false, false]],
    ["city in no state of a country with states (Abyei)", row(40, { country: "SD", state: "kordofan", county: "k1" }, { truth: { country: "SD", state: null, county: null } }), [true, true, true]],
    ["city in no county: the right state pays the county", row(40, { country: "NO", state: "vestland", county: "askoy" }, { truth: { ...BERGEN, county: null } }), [true, true, true]],
    ["pin in no unit of the right country", row(40, { country: "NO", state: null, county: null }), [true, false, false]],
  ])("%s", (_name, input, [country, state, county]) => {
    expect(judgeHits(input)).toEqual({ country, state, county });
  });
});

describe("createJudge on the real data", () => {
  const cities: City[] = citiesJson;
  const names = new Map(countriesJson.map((c) => [c.code, c.name]));
  const judge = createJudge({ lookupCountry, regions: regionLookup, cityUnits, countryName: (code) => names.get(code) ?? code });
  const city = (name: string, country: string) => cities.find((c) => c.name === name && c.country === country)!;
  const tokyo = city("Tokyo", "JP");

  it("Tokyo: a pin in Shinjuku 2.8 km from the point earns the county, one in Shibuya does not", async () => {
    const shinjuku = await judge(tokyo, { lat: 35.7128, lng: 139.7036 }); // Takadanobaba
    expect(shinjuku.distanceKm).toBeGreaterThan(2);
    expect(shinjuku).toMatchObject({ countryBonus: 50, stateBonus: 30, countyBonus: 20, score: 200 });
    expect(shinjuku.areas.county).toEqual({ truth: expect.objectContaining({ name: "Shinjuku" }), guess: expect.objectContaining({ name: "Shinjuku" }) });

    const shibuya = await judge(tokyo, { lat: 35.658, lng: 139.7016 }); // Shibuya station
    expect(shibuya.distanceKm).toBeGreaterThan(2);
    expect(shibuya).toMatchObject({ countryBonus: 50, stateBonus: 30, countyBonus: 0, score: 180 });
    expect([shibuya.areas.county.truth?.name, shibuya.areas.county.guess?.name]).toEqual(["Shinjuku", "Shibuya"]);
  });

  it("Tokyo: the city's own point, which the simplified lookup puts in Shibuya, earns everything", async () => {
    expect((await regionLookup.lookup(tokyo, "JP", "county"))?.name).toBe("Shibuya");
    expect(await judge(tokyo, { lat: tokyo.lat, lng: tokyo.lng })).toMatchObject({ distanceKm: 0, score: 200 });
  });

  it("names the pin's places in its own country when it lands in another country", async () => {
    const out = await judge(city("Bergen", "NO"), { lat: 57.709, lng: 11.975 }); // Gothenburg
    expect(out).toMatchObject({ guessCountryCode: "SE", countryBonus: 0, stateBonus: 0, countyBonus: 0 });
    expect(out.areas.country).toEqual({ truth: { id: "NO", name: "Norway" }, guess: { id: "SE", name: "Sweden" } });
    expect(out.areas.state.truth?.name).toBe("Vestland");
    expect(out.areas.state.guess?.name).toBe("Västra Götalands län");
    expect(out.areas.county.guess?.name).toBe("Göteborgs Stad");
  });

  it("names nothing for a pin in the open sea", async () => {
    const out = await judge(city("Bergen", "NO"), { lat: 63, lng: -5 });
    expect(out).toMatchObject({ guessCountryCode: null, countryBonus: 0, stateBonus: 0, countyBonus: 0 });
    expect([out.areas.country.guess, out.areas.state.guess, out.areas.county.guess]).toEqual([null, null, null]);
  });
});
