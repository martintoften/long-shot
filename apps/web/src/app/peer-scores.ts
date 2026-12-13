import type { BonusPeerScore, PeerScore, PeerScoresResponse } from "@maptap/shared";
import { BONUS_TIERS } from "./bonus-tiers.ts";
import { formatInt, formatKm, ordinal } from "./format.ts";

/** The others' scores on round `index`, or null when the server has not answered for it (not guessed yet, or still loading). */
export function scoresFor(response: PeerScoresResponse | null, index: number): readonly PeerScore[] | null {
  return response?.rounds.find((r) => r.index === index)?.scores ?? null;
}

/** Where the player stands on a city among those who played it. Equal scores share a place. */
export function standing(myScore: number, others: readonly { score: number }[]): { place: number; of: number } {
  return { place: 1 + others.filter((s) => s.score > myScore).length, of: others.length + 1 };
}

/** "2nd of 3", or "joint 1st of 2" when another has the same score. */
function rank(myScore: number, others: readonly { score: number }[]): string {
  const { place, of } = standing(myScore, others);
  return `${others.some((s) => s.score === myScore) ? "joint " : ""}${ordinal(place)} of ${of}`;
}

/** The line above the others' scores on a city. */
export function peerHeadline(city: string, groupName: string, myScore: number, others: readonly { score: number }[]): string {
  if (others.length === 0) return `Nobody else in ${groupName} has played ${city} yet.`;
  return `You are ${rank(myScore, others)} in ${groupName} on ${city}.`;
}

/** The same line for short phones, where it leads the row of names: "You are 2nd of 3". The HUD already names the city and group. */
export function peerHeadlineShort(myScore: number, others: readonly { score: number }[]): string | null {
  return others.length === 0 ? null : `You are ${rank(myScore, others)}`;
}

const POINTS: Record<(typeof BONUS_TIERS)[number]["key"], (s: PeerScore) => number> = {
  country: (s) => s.countryBonus,
  state: (s) => s.stateBonus,
  county: (s) => s.countyBonus,
};

/** For screen readers and the tooltip: "Bea, 180 points, 12 km away, found the country and state." */
export function peerLabel(s: PeerScore): string {
  return label(s, BONUS_TIERS.filter((t) => POINTS[t.key](s) > 0).map((t) => t.label.toLowerCase()));
}

/** The same for the bonus round: "Bea, 160 points, 3 km away, found the county and municipality." */
export function bonusPeerLabel(s: BonusPeerScore): string {
  return label(s, [...(s.countyBonus > 0 ? ["county"] : []), ...(s.municipalityBonus > 0 ? ["municipality"] : [])]);
}

function label(s: { displayName: string; score: number; distanceKm: number }, found: readonly string[]): string {
  const tiers =
    found.length === 0 ? "no bonus" : `found the ${found.length === 1 ? found[0]! : `${found.slice(0, -1).join(", ")} and ${found.at(-1)!}`}`;
  const km = s.distanceKm < 1 ? "under 1 km away" : `${formatKm(s.distanceKm)} away`;
  return `${s.displayName}, ${formatInt(s.score)} ${s.score === 1 ? "point" : "points"}, ${km}, ${tiers}.`;
}
