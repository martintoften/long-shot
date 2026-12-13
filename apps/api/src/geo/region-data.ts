import index from "../../data/regions/index.json" with { type: "json" };
import { REGION_LOADERS } from "./region-loaders.js";
import { createRegionLookup, type RegionLookup } from "./region-lookup.ts";

/**
 * Lookup over the committed region files. Each country file is imported on first use, not read
 * from disk, so a bundler ships every file and the lookup runs without node:fs. Inject a lookup
 * built with createRegionLookup to fake it.
 */
export const regionLookup: RegionLookup = createRegionLookup(async (country) => {
  const load = REGION_LOADERS[country];
  return load ? (await load()).default : null;
}, index.countries);
