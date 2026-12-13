/**
 * The daily bonus round: one place in Norway, scored on its own 0 to 200 scale. It never adds to a game's 0 to 1000.
 * One source of truth: the server scores with these numbers, the web explains the rules from them.
 */
export const BONUS_ROUNDS_PER_DAY = 1;

export const BONUS_SCORING = {
  /** Points for distance alone, at or inside `perfectKm`. */
  distanceMax: 100,
  /** Extra points when the pin lands in the place's county (fylke). */
  countyBonus: 60,
  /** Extra points when the pin lands in the place's municipality (kommune). Needs the county. */
  municipalityBonus: 40,
  /** A pin this close earns both bonuses, whatever unit it falls in (the unit polygons are simplified to about 1 km). */
  graceKm: 2,
  /** Pins this close count as exact. */
  perfectKm: 2,
  /**
   * Distance score decays as exp(-(d - perfectKm) / scaleKm). At 130 km: 94 at 10 km, 69 at 50 km, 47 at 100 km,
   * 10 at 300 km (Oslo to Bergen), 2 at 500 km, 0 from about 690 km. Norway is 1,750 km long, so a guess at the wrong
   * end scores nothing, while the world game's 2,000 km scale would give it 45.
   */
  scaleKm: 130,
} as const;

export const MAX_BONUS_SCORE = BONUS_SCORING.distanceMax + BONUS_SCORING.countyBonus + BONUS_SCORING.municipalityBonus;

export interface BonusHits {
  county: boolean;
  municipality: boolean;
}

export interface BonusScore {
  distanceScore: number;
  countyBonus: number;
  municipalityBonus: number;
  score: number;
}

/** The pin's hits: within the grace distance both, else the county, and the municipality only with the county. */
export function bonusHits(distanceKm: number, sameCounty: boolean, sameMunicipality: boolean): BonusHits {
  if (distanceKm <= BONUS_SCORING.graceKm) return { county: true, municipality: true };
  return { county: sameCounty, municipality: sameCounty && sameMunicipality };
}

export function scoreBonusRound(distanceKm: number, hits: BonusHits): BonusScore {
  const beyond = Math.max(0, distanceKm - BONUS_SCORING.perfectKm);
  const distanceScore = Math.round(BONUS_SCORING.distanceMax * Math.exp(-beyond / BONUS_SCORING.scaleKm));
  const countyBonus = hits.county ? BONUS_SCORING.countyBonus : 0;
  const municipalityBonus = hits.county && hits.municipality ? BONUS_SCORING.municipalityBonus : 0;
  return { distanceScore, countyBonus, municipalityBonus, score: distanceScore + countyBonus + municipalityBonus };
}
