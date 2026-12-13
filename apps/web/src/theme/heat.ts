import { SCORING, type RoundResult } from "@maptap/shared";

/** Hex values of the semantic colors, for places CSS variables cannot reach (WebGL, globe markers). Keep in step with tokens.css. */
export const COLORS = {
  deepWater: "#0A1530",
  chartBlue: "#15264D",
  ice: "#E7EDF6",
  dusk: "#8EA0C2",
  signal: "#FFD23F",
  reef: "#2FC4B2",
  coral: "#FF7A66",
} as const;

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const RAMP = [rgb(COLORS.coral), rgb(COLORS.signal), rgb(COLORS.reef)];

/** Coral (0, weak) through Signal yellow to Reef (1, strong). Validated for deutan and protan separation of the ends, see docs/ui-notes.md. */
export function heatColor(value: number): string {
  const v = Math.min(1, Math.max(0, value)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(v));
  const t = v - i;
  const [a, b] = [RAMP[i]!, RAMP[i + 1]!];
  const mix = a.map((c, k) => Math.round(c + (b[k]! - c) * t));
  return `rgb(${mix.join(", ")})`;
}

/**
 * A round is close at half the distance points or better (about 1,400 km). Distance alone decides it: the country
 * bonus has its own mark, and a pin just over a border is still a close guess. Reef or Coral on markers and rows.
 */
export const isCloseRound = (r: Pick<RoundResult, "distanceScore">) => r.distanceScore >= SCORING.distanceMax / 2;
