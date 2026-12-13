import { CONTINENT_NAMES, type StatsResponse } from "@maptap/shared";

/** A country needs this many rounds before it counts as strong or weak. One lucky guess is not a strength. */
export const MIN_COUNTRY_ROUNDS = 3;
const LIST_LENGTH = 3;

export interface Region {
  key: string;
  name: string;
  kind: "continent" | "country";
  rounds: number;
  avgScore: number;
  avgDistanceKm: number;
  countryHitRate: number;
}

export interface RegionRanking {
  strongest: Region[];
  weakest: Region[];
}

/**
 * Splits one kind of region by average score: the top half can be strong, the bottom half can need work, and a
 * middle region (odd count) is neither. So no region is in both lists, and a single region is in none.
 */
function split(regions: Region[]): RegionRanking {
  const sorted = [...regions].sort((a, b) => b.avgScore - a.avgScore || b.rounds - a.rounds);
  const half = Math.floor(sorted.length / 2);
  return {
    strongest: sorted.slice(0, Math.min(half, LIST_LENGTH)),
    weakest: sorted.slice(sorted.length - Math.min(half, LIST_LENGTH)).reverse(),
  };
}

/** Continents first, then countries with at least MIN_COUNTRY_ROUNDS rounds. Best first in strongest, worst first in weakest. */
export function rankRegions(stats: Pick<StatsResponse, "byContinent" | "byCountry">): RegionRanking {
  const continents = split(
    stats.byContinent.map((c) => ({
      key: c.continent,
      name: CONTINENT_NAMES[c.continent],
      kind: "continent" as const,
      rounds: c.rounds,
      avgScore: c.avgScore,
      avgDistanceKm: c.avgDistanceKm,
      countryHitRate: c.countryHitRate,
    })),
  );
  const countries = split(
    stats.byCountry
      .filter((c) => c.rounds >= MIN_COUNTRY_ROUNDS)
      .map((c) => ({
        key: c.countryCode,
        name: c.countryName,
        kind: "country" as const,
        rounds: c.rounds,
        avgScore: c.avgScore,
        avgDistanceKm: c.avgDistanceKm,
        countryHitRate: c.countryHitRate,
      })),
  );
  return {
    strongest: [...continents.strongest, ...countries.strongest],
    weakest: [...continents.weakest, ...countries.weakest],
  };
}
