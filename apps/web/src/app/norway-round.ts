import {
  BONUS_ROUNDS_PER_DAY,
  BONUS_SCORING,
  MAX_BONUS_SCORE,
  type Area,
  type BonusPeerScore,
  type BonusPeerScoresResponse,
  type BonusResult,
  type BonusRound,
} from "@maptap/shared";
import { formatInt, formatKm, numberWord } from "./format.ts";

/** Where the camera goes for the bonus round: all of mainland Norway, from Lindesnes to the Russian border. */
export const NORWAY_VIEW = { lat: 64.9, lng: 16.5 } as const;
/** Altitude in globe radii that fits Norway's 1,750 km on a phone in portrait, and with room to spare on a wide screen. */
export function norwayAltitude(aspect: number): number {
  return aspect < 1 ? 0.47 : 0.36;
}

export const BONUS_TITLE = "Bonus round: Norway";

/** "One place in Norway a day, up to 200 points: 100 for distance, 60 for the county and 40 for the municipality. Kept apart from the game score." */
export const BONUS_RULES =
  `${capitalize(numberWord(BONUS_ROUNDS_PER_DAY))} ${BONUS_ROUNDS_PER_DAY === 1 ? "place" : "places"} in Norway a day, up to ${formatInt(MAX_BONUS_SCORE)} points: ` +
  `${formatInt(BONUS_SCORING.distanceMax)} for distance, ${formatInt(BONUS_SCORING.countyBonus)} for the county and ` +
  `${formatInt(BONUS_SCORING.municipalityBonus)} for the municipality. Kept apart from the game score.`;

function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The line under the place's name: "Norway", or "Mountain in Norway" for a landmark. */
export function promptLine(round: Pick<BonusRound, "kind">): string {
  return round.kind ? `${capitalize(round.kind)} in Norway` : "Norway";
}

export type BonusTierKey = "county" | "municipality";

export interface BonusRoundPart {
  key: BonusTierKey;
  label: string;
  max: number;
  points: number;
  earned: boolean;
  truth: Area;
  guess: Area | null;
}

/** Distance first, then the county and the municipality, sized from BONUS_SCORING like the regular bar is from SCORING. */
export function bonusBreakdown(r: BonusResult): { distance: { points: number; max: number }; parts: BonusRoundPart[] } {
  const part = (key: BonusTierKey, label: string, max: number, points: number): BonusRoundPart => ({
    key,
    label,
    max,
    points,
    earned: points > 0,
    truth: r.areas[key].truth,
    guess: r.areas[key].guess,
  });
  return {
    distance: { points: r.distanceScore, max: BONUS_SCORING.distanceMax },
    parts: [
      part("county", "County", BONUS_SCORING.countyBonus, r.countyBonus),
      part("municipality", "Municipality", BONUS_SCORING.municipalityBonus, r.municipalityBonus),
    ],
  };
}

/** "107 bonus points: 47 of 100 for distance, 60 for the right county, no municipality bonus." */
export function bonusLegend(r: BonusResult): string {
  const { distance, parts } = bonusBreakdown(r);
  const words = parts.map((p) => (p.earned ? `${formatInt(p.points)} for the right ${p.key}` : `no ${p.key} bonus`));
  return `${formatInt(r.score)} bonus points: ${formatInt(distance.points)} of ${formatInt(distance.max)} for distance, ${words.join(", ")}.`;
}

/** The pin's place for a missed tier: where it was, "outside Norway" in another country, "the sea" in open water. */
export function bonusPinPlace(r: BonusResult, p: BonusRoundPart): string | null {
  if (p.earned) return null;
  if (r.guessCountryCode === null) return "the sea";
  if (r.guessCountryCode !== "NO") return "outside Norway";
  return p.guess?.name ?? null;
}

/** "Reine is 40 km from your pin. It is in Nordland. Your pin was in Troms." or the found-everything line. */
export function bonusSentence(r: BonusResult): string {
  const lead = r.distanceKm < 1 ? `Your pin is right on ${r.place}.` : `${r.place} is ${formatKm(r.distanceKm)} from your pin.`;
  const miss = bonusBreakdown(r).parts.find((p) => !p.earned);
  if (!miss) return `${lead} You found the right county and municipality.`;
  const pin = bonusPinPlace(r, miss);
  return `${lead} It is in ${miss.truth.name}. ${pin ? `Your pin was in ${pin}.` : `Your pin was outside ${miss.truth.name}.`}`;
}

/** The others' scores on the round, or null until the server answers for it (not guessed yet, or still loading). */
export function bonusScoresFor(response: BonusPeerScoresResponse | null, index: number): readonly BonusPeerScore[] | null {
  return response?.rounds.find((r) => r.index === index)?.scores ?? null;
}

/** The status line for today's bonus in the day sheet: "Reine: 147 of 200 bonus points." */
export function playedLine(played: readonly BonusResult[]): string {
  return played.map((r) => `${r.place}: ${formatInt(r.score)} of ${formatInt(MAX_BONUS_SCORE)} bonus points.`).join(" ");
}
