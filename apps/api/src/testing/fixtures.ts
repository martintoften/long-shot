import { haversineKm, type CountryCode, type LatLng } from "@maptap/shared";
import type { City, Country, CountryLookup } from "../domain/types.ts";
import type { CityUnits } from "../geo/city-units.ts";
import type { RegionLookup } from "../geo/region-lookup.ts";

export const COUNTRIES: Country[] = [
  { code: "NO", name: "Norway", continent: "EU" },
  { code: "SE", name: "Sweden", continent: "EU" },
  { code: "FR", name: "France", continent: "EU" },
  { code: "DE", name: "Germany", continent: "EU" },
  { code: "IT", name: "Italy", continent: "EU" },
  { code: "ES", name: "Spain", continent: "EU" },
  { code: "US", name: "United States", continent: "NA" },
  { code: "CA", name: "Canada", continent: "NA" },
  { code: "MX", name: "Mexico", continent: "NA" },
  { code: "JP", name: "Japan", continent: "AS" },
  { code: "IN", name: "India", continent: "AS" },
  { code: "CN", name: "China", continent: "AS" },
  { code: "TH", name: "Thailand", continent: "AS" },
  { code: "BR", name: "Brazil", continent: "SA" },
  { code: "AR", name: "Argentina", continent: "SA" },
  { code: "CL", name: "Chile", continent: "SA" },
  { code: "AU", name: "Australia", continent: "OC" },
  { code: "NZ", name: "New Zealand", continent: "OC" },
  { code: "EG", name: "Egypt", continent: "AF" },
  { code: "NG", name: "Nigeria", continent: "AF" },
  { code: "KE", name: "Kenya", continent: "AF" },
  { code: "ZA", name: "South Africa", continent: "AF" },
];

const raw: [string, CountryCode, number, number, number][] = [
  ["Oslo", "NO", 59.913, 10.752, 700_000],
  ["Bergen", "NO", 60.393, 5.324, 285_000],
  ["Tromsø", "NO", 69.649, 18.955, 77_000],
  ["Stockholm", "SE", 59.329, 18.069, 975_000],
  ["Gothenburg", "SE", 57.709, 11.975, 580_000],
  ["Paris", "FR", 48.857, 2.352, 2_100_000],
  ["Marseille", "FR", 43.297, 5.37, 870_000],
  ["Berlin", "DE", 52.52, 13.405, 3_600_000],
  ["Munich", "DE", 48.137, 11.575, 1_500_000],
  ["Rome", "IT", 41.903, 12.496, 2_800_000],
  ["Milan", "IT", 45.464, 9.19, 1_400_000],
  ["Madrid", "ES", 40.417, -3.704, 3_300_000],
  ["Seville", "ES", 37.389, -5.984, 690_000],
  ["New York", "US", 40.713, -74.006, 8_300_000],
  ["Chicago", "US", 41.878, -87.63, 2_700_000],
  ["Denver", "US", 39.739, -104.99, 715_000],
  ["Toronto", "CA", 43.653, -79.383, 2_800_000],
  ["Vancouver", "CA", 49.283, -123.121, 660_000],
  ["Mexico City", "MX", 19.433, -99.133, 9_200_000],
  ["Monterrey", "MX", 25.686, -100.316, 1_100_000],
  ["Tokyo", "JP", 35.676, 139.65, 14_000_000],
  ["Sapporo", "JP", 43.062, 141.354, 1_900_000],
  ["Mumbai", "IN", 19.076, 72.878, 12_400_000],
  ["Delhi", "IN", 28.704, 77.102, 16_800_000],
  ["Beijing", "CN", 39.904, 116.407, 21_500_000],
  ["Chengdu", "CN", 30.573, 104.066, 16_000_000],
  ["Bangkok", "TH", 13.756, 100.502, 10_500_000],
  ["Chiang Mai", "TH", 18.788, 98.985, 130_000],
  ["São Paulo", "BR", -23.551, -46.633, 12_300_000],
  ["Manaus", "BR", -3.119, -60.022, 2_200_000],
  ["Buenos Aires", "AR", -34.604, -58.382, 3_000_000],
  ["Mendoza", "AR", -32.889, -68.845, 115_000],
  ["Santiago", "CL", -33.449, -70.669, 6_200_000],
  ["Sydney", "AU", -33.869, 151.209, 5_300_000],
  ["Perth", "AU", -31.952, 115.861, 2_100_000],
  ["Auckland", "NZ", -36.849, 174.763, 1_700_000],
  ["Christchurch", "NZ", -43.532, 172.636, 380_000],
  ["Cairo", "EG", 30.044, 31.236, 9_500_000],
  ["Lagos", "NG", 6.524, 3.379, 15_000_000],
  ["Kano", "NG", 12.002, 8.592, 3_600_000],
  ["Nairobi", "KE", -1.292, 36.822, 4_400_000],
  ["Mombasa", "KE", -4.043, 39.668, 1_200_000],
  ["Cape Town", "ZA", -33.925, 18.424, 4_600_000],
  ["Johannesburg", "ZA", -26.204, 28.047, 5_600_000],
];

export const CITIES: City[] = raw.map(([name, country, lat, lng, pop], i) => ({ id: 1000 + i, name, country, lat, lng, pop }));

/** Stand-in for the polygon lookup: the country of the nearest fixture city within 300 km, else open water. */
export const fakeLookup: CountryLookup = (point: LatLng) => {
  let best: { city: City; km: number } | undefined;
  for (const city of CITIES) {
    const km = haversineKm(point, city);
    if (!best || km < best.km) best = { city, km };
  }
  return best && best.km <= 300 ? best.city.country : null;
};

/** Fake units: every fixture city has its own state (150 km around it) and its own county (15 km around it). */
export const FAKE_STATE_KM = 150;
export const FAKE_COUNTY_KM = 15;
const unitsOf = (city: City): CityUnits => ({
  region: { id: `state-${city.id}`, name: `${city.name} State` },
  county: { id: `county-${city.id}`, name: `${city.name} County` },
});

export const fakeCityUnits = (cityId: number): CityUnits => {
  const city = CITIES.find((c) => c.id === cityId);
  if (!city) throw new Error(`no fixture city ${cityId}`);
  return unitsOf(city);
};

/** Stand-in for the region lookup over the fake units: the units of the nearest fixture city of that country, within their radius. */
export const fakeRegions: RegionLookup = {
  hasLevel: () => true,
  async lookup(point, country, level) {
    let best: { city: City; km: number } | undefined;
    for (const city of CITIES.filter((c) => c.country === country)) {
      const km = haversineKm(point, city);
      if (!best || km < best.km) best = { city, km };
    }
    if (!best) return null;
    if (level === "region") return best.km <= FAKE_STATE_KM ? unitsOf(best.city).region : null;
    return best.km <= FAKE_COUNTY_KM ? unitsOf(best.city).county : null;
  },
};

export function cityByPrompt(prompt: { city: string; country: string }): City {
  const country = COUNTRIES.find((c) => c.name === prompt.country);
  const city = CITIES.find((c) => c.name === prompt.city && c.country === country?.code);
  if (!city) throw new Error(`no fixture city for ${prompt.city}, ${prompt.country}`);
  return city;
}
