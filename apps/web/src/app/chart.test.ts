import { describe, expect, it } from "vitest";
import { MAX_GAME_SCORE } from "@maptap/shared";
import { nearestIndex, niceMax, scoreChart, type ChartBox } from "./chart.ts";

const box: ChartBox = { width: 300, height: 120, pad: { top: 10, right: 20, bottom: 10, left: 0 } };
const games = (...scores: number[]) => scores.map((score, i) => ({ score, finishedAt: `2026-12-${String(i + 1).padStart(2, "0")}T00:00:00.000Z` }));

describe("niceMax", () => {
  const tenth = MAX_GAME_SCORE / 10;
  it("rounds up to the next tenth of the best game with room above the top value, between half and all of it", () => {
    expect(niceMax([])).toBe(MAX_GAME_SCORE / 2);
    expect(niceMax([tenth * 2])).toBe(MAX_GAME_SCORE / 2);
    expect(niceMax([tenth * 6.3])).toBe(tenth * 7);
    expect(niceMax([tenth * 7])).toBe(tenth * 8);
    expect(niceMax([MAX_GAME_SCORE - 1])).toBe(MAX_GAME_SCORE);
    expect(niceMax([MAX_GAME_SCORE])).toBe(MAX_GAME_SCORE);
  });
});

describe("scoreChart", () => {
  it("puts the oldest game on the left edge, the newest on the right, 0 on the floor and yMax at the top", () => {
    const c = scoreChart(games(0, 300, 600), box);
    expect(c.yMax).toBe(MAX_GAME_SCORE * 0.7);
    expect(c.points.map((p) => p.x)).toEqual([0, 140, 280]);
    expect(c.points[0]!.y).toBe(110);
    expect(c.points[2]!.y).toBeCloseTo(10 + 100 * (1 - 600 / c.yMax));
    expect(c.line.startsWith("M0.0,110.0L140.0")).toBe(true);
  });

  it("draws the average at the mean score", () => {
    const c = scoreChart(games(400, 600), box);
    expect(c.avg).toBe(500);
    expect(c.avgY).toBeCloseTo(10 + 100 * (1 - 500 / c.yMax));
  });

  it("centers a single game and draws no line through it", () => {
    const c = scoreChart(games(420), box);
    expect(c.points[0]!.x).toBe(140);
    expect(c.line).toBe("");
  });
});

describe("nearestIndex", () => {
  it("finds the game closest along the time axis", () => {
    const { points } = scoreChart(games(1, 2, 3, 4), box);
    expect(nearestIndex(points, -50)).toBe(0);
    expect(nearestIndex(points, 100)).toBe(1);
    expect(nearestIndex(points, 999)).toBe(3);
  });
});
