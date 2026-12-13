import { SCORING, type Area, type RoundAreas, type RoundResult } from "@maptap/shared";
import { formatInt } from "./format.ts";

export type TierKey = keyof RoundAreas;

/**
 * The bonuses a round can earn on top of distance, in the order the result bar, the place list and the summary rows
 * draw them. Each reads its size from SCORING, and its points and places from the round result.
 */
export interface BonusTier {
  key: TierKey;
  /** For tight spaces: "State". */
  label: string;
  /** For sentences: "state or province", read as "the right state or province". */
  name: string;
  max: number;
  points: (r: RoundResult) => number;
}

export const BONUS_TIERS: readonly BonusTier[] = [
  { key: "country", label: "Country", name: "country", max: SCORING.countryBonus, points: (r) => r.countryBonus },
  { key: "state", label: "State", name: "state or province", max: SCORING.stateBonus, points: (r) => r.stateBonus },
  { key: "county", label: "County", name: "county or municipality", max: SCORING.countyBonus, points: (r) => r.countyBonus },
];

/** What all the bonuses together can add to a city. */
export const BONUS_MAX = BONUS_TIERS.reduce((sum, t) => sum + t.max, 0);

export interface BonusPart {
  key: TierKey;
  label: string;
  name: string;
  max: number;
  points: number;
  earned: boolean;
  /** Where the city is in this tier. null where its country has no data for the tier. */
  truth: Area | null;
  /** Where the pin was, in the pin's own country. null in open water or outside every unit. */
  guess: Area | null;
}

export interface RoundBreakdown {
  distance: { points: number; max: number };
  bonuses: BonusPart[];
}

export function roundBreakdown(r: RoundResult, tiers: readonly BonusTier[] = BONUS_TIERS): RoundBreakdown {
  return {
    distance: { points: r.distanceScore, max: SCORING.distanceMax },
    bonuses: tiers.map((t) => {
      const points = t.points(r);
      const { truth, guess } = r.areas[t.key];
      return { key: t.key, label: t.label, name: t.name, max: t.max, points, earned: points > 0, truth, guess };
    }),
  };
}

const bonusText = (b: BonusPart) => (b.earned ? `${formatInt(b.points)} for the right ${b.name}` : `no ${b.name} bonus`);

/** "143 points: 43 of 100 for distance, 50 for the right country, no state or province bonus, ..." */
export function legendText(r: RoundResult, tiers: readonly BonusTier[] = BONUS_TIERS): string {
  const { distance, bonuses } = roundBreakdown(r, tiers);
  const parts = [`${formatInt(distance.points)} of ${formatInt(distance.max)} for distance`, ...bonuses.map(bonusText)];
  return `${formatInt(r.score)} points: ${parts.join(", ")}.`;
}

const capitalize = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}`;

/** For screen readers on the bar: "Country bonus of 50 earned." per tier. */
export function bonusLabel(b: BonusPart): string {
  return `${capitalize(b.name)} bonus of ${formatInt(b.max)} ${b.earned ? "earned" : "not earned"}.`;
}

/** For screen readers on a summary row: "Earned 50 for the country and 30 for the state or province." or "No bonus." */
export function earnedText(bonuses: readonly BonusPart[]): string {
  const earned = bonuses.filter((b) => b.earned).map((b) => `${formatInt(b.points)} for the ${b.name}`);
  if (earned.length === 0) return "No bonus.";
  const list = earned.length === 1 ? earned[0]! : `${earned.slice(0, -1).join(", ")} and ${earned.at(-1)!}`;
  return `Earned ${list}.`;
}

/** What the place list shows for the pin: nothing when it earned the tier, else where it was. */
export function pinPlace(b: BonusPart): string | null {
  if (b.earned) return null;
  if (b.guess) return b.guess.name;
  return b.key === "country" ? "the sea" : null;
}

/**
 * The line under the bar: the first tier the pin missed, named on both sides, or that it found every tier.
 * "Bergen is in Vestland. Your pin was in Rogaland." A city that is its own unit reads "Oslo is its own county or municipality."
 * `subject` replaces the city's name at the start, "It" when the sentence before already named the city.
 */
export function placeSentence(r: RoundResult, subject = r.city, tiers: readonly BonusTier[] = BONUS_TIERS): string {
  const miss = roundBreakdown(r, tiers).bonuses.find((b) => !b.earned);
  if (!miss) return `You found the right ${tiers.map((t) => t.name).join(", ").replace(/, ([^,]*)$/, ", and $1")}.`;
  const truth = miss.truth ?? { name: r.country };
  const where = truth.name === r.city ? `${subject} is its own ${miss.name}.` : `${subject} is in ${truth.name}.`;
  const pin = pinPlace(miss);
  return `${where} ${pin ? `Your pin was in ${pin}.` : `Your pin was outside ${truth.name}.`}`;
}
