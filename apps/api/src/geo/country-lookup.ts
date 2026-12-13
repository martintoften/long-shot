import shapes from "../../data/country-shapes.json" with { type: "json" };
import type { CountryLookup } from "../domain/types.ts";
import { createCountryLookup } from "./point-in-country.ts";

export { createCountryLookup, SNAP_KM, type CountryShapes } from "./point-in-country.ts";

/** Lookup over the committed Natural Earth shapes. Imported, not read from disk, so a bundler ships it. */
export const lookupCountry: CountryLookup = createCountryLookup(shapes);
