import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { serve } from "@hono/node-server";
import { z } from "zod";
import { CONTINENTS, CountryCodeSchema } from "@maptap/shared";
import cities from "../data/cities.json" with { type: "json" };
import countries from "../data/countries.json" with { type: "json" };
import norwayPlaces from "../data/norway-places.json" with { type: "json" };
import { createApp } from "./app.ts";
import { parseNorwayPlaces } from "./domain/bonus.ts";
import { parseConfig } from "./config.ts";
import { cityUnits } from "./geo/city-units.ts";
import { lookupCountry } from "./geo/country-lookup.ts";
import { regionLookup } from "./geo/region-data.ts";
import { openSqliteStore } from "./sqlite-store.ts";

const CitiesSchema = z.array(
  z.object({ id: z.number().int(), name: z.string(), country: CountryCodeSchema, lat: z.number(), lng: z.number(), pop: z.number() }),
);
const CountriesSchema = z.array(z.object({ code: CountryCodeSchema, name: z.string(), continent: z.enum(CONTINENTS) }));

const config = parseConfig(process.env);
if (config.databasePath !== ":memory:") mkdirSync(dirname(config.databasePath), { recursive: true });
const store = openSqliteStore(config.databasePath);

const app = createApp({
  store,
  cities: CitiesSchema.parse(cities),
  countries: CountriesSchema.parse(countries),
  lookupCountry,
  regions: regionLookup,
  cityUnits,
  norwayPlaces: parseNorwayPlaces(norwayPlaces),
  config,
});

serve({
  port: config.port,
  // One line per request. Path only: no query string, no headers, no bodies, so no token ever reaches the log.
  fetch: async (request) => {
    const started = performance.now();
    const response = await app.fetch(request);
    const ms = (performance.now() - started).toFixed(1);
    console.log(`${request.method} ${new URL(request.url).pathname} ${response.status} ${ms}ms`);
    return response;
  },
});
console.log(`maptap api on http://localhost:${config.port} (db ${config.databasePath})`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    store.close();
    process.exit(0);
  });
}
