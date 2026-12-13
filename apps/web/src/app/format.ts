import { SCORING } from "@maptap/shared";

const int = new Intl.NumberFormat("en");
const pct = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 0 });
const day = new Intl.DateTimeFormat("en", { day: "numeric", month: "short" });

export const formatInt = (n: number) => int.format(Math.round(n));
export const formatPercent = (share: number) => pct.format(share);
export const formatDay = (iso: string) => day.format(new Date(iso));

export function formatKm(km: number): string {
  return km < 1 ? "Under 1 km" : `${int.format(Math.round(km))} km`;
}

export function ordinal(n: number): string {
  const rem100 = n % 100;
  const suffix = rem100 >= 11 && rem100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/** Small counts in running text read as words ("five cities"), larger ones as figures. */
export const numberWord = (n: number) => WORDS[n] ?? formatInt(n);

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "five", the cities in a game, for running text. */
export const CITIES_PER_GAME = numberWord(SCORING.roundsPerGame);
