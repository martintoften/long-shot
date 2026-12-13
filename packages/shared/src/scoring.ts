import type { LatLng } from "./schemas.ts";

/** One source of truth for scoring. Server scores rounds, web explains the rules from these numbers. */
export const SCORING = {
  roundsPerGame: 5,
  /** Points for distance alone, at or inside `perfectKm`. Each city is worth 0 to 100 on distance. */
  distanceMax: 100,
  /** Extra points when the guess lands inside the city's country. */
  countryBonus: 50,
  /** Extra points for the city's state or province. Needs the country. */
  stateBonus: 30,
  /** Extra points for the city's county or municipality. Needs the state. */
  countyBonus: 20,
  /** A guess this close to the city earns every bonus, whatever unit the pin falls in. */
  graceKm: 2,
  /** Distance score decays as exp(-(d - perfectKm) / scaleKm). */
  scaleKm: 2000,
  /** Guesses this close count as exact. */
  perfectKm: 25,
} as const;

export const MAX_ROUND_SCORE = SCORING.distanceMax + SCORING.countryBonus + SCORING.stateBonus + SCORING.countyBonus;
export const MAX_GAME_SCORE = MAX_ROUND_SCORE * SCORING.roundsPerGame;

const EARTH_RADIUS_KM = 6371.0088;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in km (haversine). */
export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Which nested bonuses a guess earned. The rules that decide them live with the server's domain. */
export interface TierHits {
  country: boolean;
  state: boolean;
  county: boolean;
}

export interface RoundScore {
  distanceScore: number;
  countryBonus: number;
  stateBonus: number;
  countyBonus: number;
  score: number;
}

export function scoreRound(distanceKm: number, hits: TierHits): RoundScore {
  const beyond = Math.max(0, distanceKm - SCORING.perfectKm);
  const distanceScore = Math.round(SCORING.distanceMax * Math.exp(-beyond / SCORING.scaleKm));
  const countryBonus = hits.country ? SCORING.countryBonus : 0;
  const stateBonus = hits.state ? SCORING.stateBonus : 0;
  const countyBonus = hits.county ? SCORING.countyBonus : 0;
  return { distanceScore, countryBonus, stateBonus, countyBonus, score: distanceScore + countryBonus + stateBonus + countyBonus };
}
