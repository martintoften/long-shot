import { MAX_GAME_SCORE } from "@maptap/shared";

export interface ChartBox {
  width: number;
  height: number;
  /** Inner padding, room for endpoint labels. */
  pad: { top: number; right: number; bottom: number; left: number };
}

export interface ChartPoint {
  x: number;
  y: number;
  score: number;
  finishedAt: string;
}

export interface ScoreChart {
  points: ChartPoint[];
  /** SVG path through every point, empty below two points. */
  line: string;
  avg: number;
  avgY: number;
  yMax: number;
}

const STEP = MAX_GAME_SCORE / 10;
const FLOOR = MAX_GAME_SCORE / 2;

/** Top of the y scale: the next tenth of the best possible game above the highest value, at least half of it, at most all of it. */
export function niceMax(values: number[]): number {
  const top = Math.max(0, ...values);
  return Math.min(MAX_GAME_SCORE, Math.max(FLOOR, Math.ceil((top + 1) / STEP) * STEP));
}

/** Games evenly spaced left to right, oldest first. Scores from 0 at the bottom to `yMax` at the top. */
export function scoreChart(timeline: { score: number; finishedAt: string }[], box: ChartBox): ScoreChart {
  const { width, height, pad } = box;
  const scores = timeline.map((t) => t.score);
  const avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  const yMax = niceMax(scores);
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const xAt = (i: number) => (timeline.length === 1 ? pad.left + innerW / 2 : pad.left + (innerW * i) / (timeline.length - 1));
  const yAt = (v: number) => pad.top + innerH * (1 - v / yMax);

  const points = timeline.map((t, i) => ({ x: xAt(i), y: yAt(t.score), score: t.score, finishedAt: t.finishedAt }));
  const line = points.length < 2 ? "" : points.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join("");
  return { points, line, avg, avgY: yAt(avg), yMax };
}

/** Index of the point closest to `x` along the time axis, for the hover crosshair. */
export function nearestIndex(points: ChartPoint[], x: number): number {
  let best = 0;
  for (let i = 1; i < points.length; i++) {
    if (Math.abs(points[i]!.x - x) < Math.abs(points[best]!.x - x)) best = i;
  }
  return best;
}
