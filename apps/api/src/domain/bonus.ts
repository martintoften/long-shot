import {
  bonusHits,
  haversineKm,
  scoreBonusRound,
  type Area,
  type BonusAreas,
  type BonusPeerScore,
  type BonusPeerScoresResponse,
  type BonusScore,
  type CountryCode,
  type LatLng,
} from "@maptap/shared";
import { z } from "zod";
import type { RegionLookup } from "../geo/region-lookup.ts";
import type { Rng } from "./picker.ts";
import type { CountryLookup } from "./types.ts";

/** The country every bonus place is in. */
export const BONUS_COUNTRY: CountryCode = "NO";

/** One place of the bonus round's Norway list (`data/norway-places.json`, built by `scripts/build-norway.ts`). */
export interface NorwayPlace {
  /** GeoNames id. Stable across rebuilds. */
  id: number;
  name: string;
  lat: number;
  lng: number;
  /** 0 for landmarks and for seats GeoNames has no population for. */
  pop: number;
  /** "mountain", "cape", ... for landmarks, null for towns and villages. */
  kind: string | null;
  /** The fylke and kommune under the place's own point, with the ids the region lookup returns for a pin. */
  county: Area;
  municipality: Area;
}

const Unit = z.tuple([z.string(), z.string()]);
const NorwayFile = z.object({
  counties: z.array(Unit),
  municipalities: z.array(z.tuple([z.string(), z.string(), z.number().int()])),
  places: z.array(z.tuple([z.number().int(), z.string(), z.number(), z.number(), z.number().int(), z.number().int(), z.string().nullable()])),
});

/** Parses the committed file into places. Throws on anything malformed, so a broken file stops the server at startup. */
export function parseNorwayPlaces(json: unknown): NorwayPlace[] {
  const file = NorwayFile.parse(json);
  const area = ([id, name]: readonly [string, string]): Area => ({ id, name });
  const counties = file.counties.map(area);
  const municipalities = file.municipalities.map(([id, name, county]) => {
    const c = counties[county];
    if (!c) throw new Error(`municipality ${name}: no county ${county}`);
    return { municipality: { id, name }, county: c };
  });
  return file.places.map(([id, name, lat, lng, pop, municipality, kind]) => {
    const m = municipalities[municipality];
    if (!m) throw new Error(`place ${name}: no municipality ${municipality}`);
    return { id, name, lat, lng, pop, kind, ...m };
  });
}

// ---- picker ---------------------------------------------------------------------

export interface BonusHistoryEntry {
  placeId: number;
  /** Laps restart the taken set once every place has been dealt. */
  lap: number;
}

/** Weight floor for places without a population, so a small seat still comes up now and then. */
const MIN_WEIGHT_POP = 300;
/** Landmarks are famous: weighted like a town of this size. */
const LANDMARK_WEIGHT_POP = 5000;

const placeWeight = (p: NorwayPlace) => Math.sqrt(p.kind === null ? Math.max(p.pop, MIN_WEIGHT_POP) : LANDMARK_WEIGHT_POP);

/**
 * Draws the group's next bonus place. Not taken in the current lap; a new lap starts when every place is taken.
 * Like the world picker it chooses a county first, weighted 1 / (1 + times the group has had it)^2, so the places spread
 * over all of Norway rather than piling up in the populous south, then a place in it weighted by sqrt(population).
 */
export function drawBonusPlace(
  places: readonly NorwayPlace[],
  history: readonly BonusHistoryEntry[],
  rng: Rng,
): { lap: number; place: NorwayPlace } {
  if (places.length === 0) throw new Error("no bonus places");
  const current = history.reduce((max, h) => Math.max(max, h.lap), 0);
  const taken = new Set(history.filter((h) => h.lap === current).map((h) => h.placeId));
  const fresh = places.filter((p) => !taken.has(p.id));
  const [lap, pool] = fresh.length > 0 ? [current, fresh] : [current + 1, places];

  const countyOf = new Map(places.map((p) => [p.id, p.county.id]));
  const seen = new Map<string, number>();
  for (const h of history) {
    const county = countyOf.get(h.placeId);
    if (county !== undefined) seen.set(county, (seen.get(county) ?? 0) + 1);
  }
  const byCounty = new Map<string, NorwayPlace[]>();
  for (const p of pool) {
    const list = byCounty.get(p.county.id);
    if (list) list.push(p);
    else byCounty.set(p.county.id, [p]);
  }
  const counties = [...byCounty].map(([id, list]) => ({ list, weight: 1 / (1 + (seen.get(id) ?? 0)) ** 2 }));
  const county = weightedChoice(counties, (c) => c.weight, rng)!;
  return { lap, place: weightedChoice(county.list, placeWeight, rng)! };
}

function weightedChoice<T>(items: readonly T[], weight: (item: T) => number, rng: Rng): T | undefined {
  const total = items.reduce((sum, item) => sum + weight(item), 0);
  let r = rng() * total;
  for (const item of items) {
    r -= weight(item);
    if (r < 0) return item;
  }
  return items.at(-1);
}

// ---- judge ----------------------------------------------------------------------

export interface BonusOutcome extends BonusScore {
  guess: LatLng;
  guessCountryCode: CountryCode | null;
  distanceKm: number;
  areas: BonusAreas;
}

export type BonusJudge = (place: NorwayPlace, guess: LatLng) => Promise<BonusOutcome>;

/**
 * Scores a pin against a bonus place. The county and municipality bonuses need the pin in Norway (a pin in coastal
 * water snaps to the coast as in the regular game) and in the place's units, compared by id. The pin's units are looked
 * up in the pin's own country, so the result can name where a pin in Sweden was.
 */
export function createBonusJudge({ lookupCountry, regions }: { lookupCountry: CountryLookup; regions: RegionLookup }): BonusJudge {
  return async (place, guess) => {
    const distanceKm = haversineKm(guess, place);
    const guessCountry = lookupCountry(guess);
    const [county, municipality] = guessCountry
      ? await Promise.all([regions.lookup(guess, guessCountry, "region"), regions.lookup(guess, guessCountry, "county")])
      : [null, null];
    const inNorway = guessCountry === BONUS_COUNTRY;
    const hits = bonusHits(distanceKm, inNorway && county?.id === place.county.id, inNorway && municipality?.id === place.municipality.id);
    return {
      guess,
      guessCountryCode: guessCountry,
      distanceKm,
      ...scoreBonusRound(distanceKm, hits),
      areas: {
        county: { truth: place.county, guess: county },
        municipality: { truth: place.municipality, guess: municipality },
      },
    };
  };
}

// ---- the group's scores on the place ----------------------------------------------

/** Another member's guessed bonus round on the same place and game day as the caller's round. */
export interface BonusPeerRound extends BonusPeerScore {
  guessedAt: string;
}

const byScore = (a: BonusPeerScore, b: BonusPeerScore) =>
  b.score - a.score || a.distanceKm - b.distanceKm || a.displayName.localeCompare(b.displayName);

/**
 * The caller's round with the others' scores, best first, each member once (their first guess). Nothing at all until
 * the caller has guessed, whatever the store sent: nobody learns how close the others got before placing their own pin.
 */
export function bonusPeerScores(
  round: { id: string; index: number; place: string; guessed: boolean },
  rows: readonly BonusPeerRound[],
): BonusPeerScoresResponse {
  if (!round.guessed) return { roundId: round.id, rounds: [] };
  const first = new Map<string, BonusPeerRound>();
  for (const row of rows) {
    const seen = first.get(row.memberId);
    if (!seen || row.guessedAt < seen.guessedAt) first.set(row.memberId, row);
  }
  const scores = [...first.values()]
    .map(({ guessedAt: _, ...score }): BonusPeerScore => score)
    .sort(byScore);
  return { roundId: round.id, rounds: [{ index: round.index, place: round.place, scores }] };
}
