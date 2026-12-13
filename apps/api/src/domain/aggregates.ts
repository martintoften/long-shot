import type {
  Continent,
  ContinentStats,
  CountryCode,
  CountryStats,
  LatLng,
  LeaderboardEntry,
  LeaderboardQuery,
  StatsResponse,
} from "@maptap/shared";
import type { World } from "./world.ts";

export interface LeaderboardRow {
  memberId: string;
  displayName: string;
  games: number;
  bestGame: number;
  totalScore: number;
}

const SORT_KEY: Record<LeaderboardQuery["sort"], (e: Omit<LeaderboardEntry, "rank">) => number> = {
  best: (e) => e.bestGame,
  avg: (e) => e.avgGame,
  total: (e) => e.totalScore,
};

/** A membership's bonus round points, shown beside its game scores. */
export interface BonusRow {
  memberId: string;
  rounds: number;
  total: number;
}

/**
 * Highest first. Equal keys share a rank (1, 1, 3) and are ordered by total, then name. Ranked by game scores only:
 * bonus points ride along in their own fields and never move a rank.
 */
export function rankLeaderboard(rows: readonly LeaderboardRow[], sort: LeaderboardQuery["sort"], bonus: readonly BonusRow[] = []): LeaderboardEntry[] {
  const key = SORT_KEY[sort];
  const bonusOf = new Map(bonus.map((b) => [b.memberId, b]));
  const sorted = rows
    .map((r) => ({
      ...r,
      avgGame: Math.round(r.totalScore / r.games),
      bonusRounds: bonusOf.get(r.memberId)?.rounds ?? 0,
      bonusTotal: bonusOf.get(r.memberId)?.total ?? 0,
    }))
    .sort((a, b) => key(b) - key(a) || b.totalScore - a.totalScore || a.displayName.localeCompare(b.displayName));
  return sorted.map((entry, i) => {
    const firstEqual = sorted.findIndex((e) => key(e) === key(entry));
    return { ...entry, rank: (firstEqual === -1 ? i : firstEqual) + 1 };
  });
}

export interface StatsRound {
  cityId: number;
  distanceKm: number;
  score: number;
  countryBonus: number;
}

export interface StatsGame {
  gameId: string;
  finishedAt: string;
  score: number;
}

const TIMELINE_CAP = 200;

/** `games` must be oldest first. `rounds` are every guessed round of the membership. */
export function buildStats(rounds: readonly StatsRound[], games: readonly StatsGame[], world: World): StatsResponse {
  const byContinent = new Map<Continent, StatsRound[]>();
  const byCountry = new Map<CountryCode, { rounds: StatsRound[]; points: LatLng[] }>();
  for (const round of rounds) {
    const city = world.cityById.get(round.cityId);
    const country = city && world.countryByCode.get(city.country);
    if (!city || !country) continue;
    push(byContinent, country.continent, round);
    const entry = byCountry.get(country.code) ?? { rounds: [], points: [] };
    entry.rounds.push(round);
    entry.points.push(city);
    byCountry.set(country.code, entry);
  }

  const continentStats: ContinentStats[] = [...byContinent].map(([continent, rs]) => ({ continent, ...regionStats(rs) }));
  const countryStats: CountryStats[] = [...byCountry].map(([code, { rounds: rs, points }]) => {
    const country = world.countryByCode.get(code)!;
    return {
      countryCode: code,
      countryName: country.name,
      continent: country.continent,
      center: sphericalMean(points),
      ...regionStats(rs),
    };
  });
  const byRoundsThen = <T extends { rounds: number }>(label: (x: T) => string) => (a: T, b: T) =>
    b.rounds - a.rounds || label(a).localeCompare(label(b));

  return {
    games: games.length,
    rounds: rounds.length,
    avgGame: round1(mean(games.map((g) => g.score))),
    bestGame: games.reduce((max, g) => Math.max(max, g.score), 0),
    avgDistanceKm: round1(mean(rounds.map((r) => r.distanceKm))),
    countryHitRate: hitRate(rounds),
    timeline: games.slice(-TIMELINE_CAP),
    byContinent: continentStats.sort(byRoundsThen((s) => s.continent)),
    byCountry: countryStats.sort(byRoundsThen((s) => s.countryName)),
  };
}

function regionStats(rounds: readonly StatsRound[]) {
  return {
    rounds: rounds.length,
    avgScore: round1(mean(rounds.map((r) => r.score))),
    avgDistanceKm: round1(mean(rounds.map((r) => r.distanceKm))),
    countryHitRate: hitRate(rounds),
  };
}

const mean = (xs: readonly number[]) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const round1 = (x: number) => Math.round(x * 10) / 10;
const hitRate = (rounds: readonly StatsRound[]) => mean(rounds.map((r) => (r.countryBonus > 0 ? 1 : 0)));

/** Mean on the sphere, so a country spanning the antimeridian gets a center inside it. */
function sphericalMean(points: readonly LatLng[]): LatLng {
  const rad = Math.PI / 180;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of points) {
    x += Math.cos(p.lat * rad) * Math.cos(p.lng * rad);
    y += Math.cos(p.lat * rad) * Math.sin(p.lng * rad);
    z += Math.sin(p.lat * rad);
  }
  return { lat: Math.atan2(z, Math.hypot(x, y)) / rad, lng: Math.atan2(y, x) / rad };
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
