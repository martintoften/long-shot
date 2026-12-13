import { describe, expect, it } from "vitest";
import type { Game, RoundResult, TodayResponse } from "@maptap/shared";
import { initialPlayState, playReducer, type PlayAction, type PlayState, type Screen } from "./play-state.ts";

const result = (index: number): RoundResult => ({
  index,
  city: `City ${index}`,
  country: "Norway",
  countryCode: "NO",
  truth: { lat: 60, lng: 10 },
  guess: { lat: 61, lng: 11 },
  guessCountryCode: "NO",
  distanceKm: 120,
  distanceScore: 97,
  countryBonus: 50,
  stateBonus: 30,
  countyBonus: 0,
  score: 177,
  areas: {
    country: { truth: { id: "NO", name: "Norway" }, guess: { id: "NO", name: "Norway" } },
    state: { truth: { id: "s1", name: "Innlandet" }, guess: { id: "s1", name: "Innlandet" } },
    county: { truth: { id: "c1", name: "Hamar" }, guess: { id: "c2", name: "Løten" } },
  },
});

function inProgress(id: string, round: number): Extract<Game, { status: "in_progress" }> {
  const completed = Array.from({ length: round }, (_, i) => result(i));
  return {
    id,
    status: "in_progress",
    roundsTotal: 5,
    completed,
    score: completed.reduce((s, r) => s + r.score, 0),
    current: { index: round, city: `City ${round}`, country: "Norway" },
  };
}

function finished(id: string): Extract<Game, { status: "finished" }> {
  const completed = Array.from({ length: 5 }, (_, i) => result(i));
  return { id, status: "finished", roundsTotal: 5, completed, score: 985, finishedAt: "2026-12-12T12:00:00.000Z" };
}

const NEXT_AT = "2026-12-12T23:00:00.000Z";
const today = (response: TodayResponse): PlayAction => ({ type: "today", response });
const run = (actions: PlayAction[], from: PlayState = initialPlayState) => actions.reduce(playReducer, from);
const screen = (actions: PlayAction[], from?: PlayState): Screen => run(actions, from).screen;

describe("Play opens on what the server says about today", () => {
  it("available opens the start state, and starting goes into the first city", () => {
    expect(screen([today({ status: "available" })])).toEqual({ kind: "available", starting: false, error: null });
    const started = screen([today({ status: "available" }), { type: "start" }, { type: "started", game: inProgress("g1", 0) }]);
    expect(started).toMatchObject({ kind: "guessing", game: { id: "g1" }, pin: null });
  });

  it("in progress resumes at the right round with no start screen", () => {
    expect(screen([today({ status: "in_progress", game: inProgress("g1", 3) })])).toMatchObject({
      kind: "guessing",
      game: { current: { index: 3 } },
    });
  });

  it("played shows today's finished game and when the next one opens", () => {
    expect(screen([today({ status: "played", game: finished("g1"), nextAt: NEXT_AT })])).toMatchObject({
      kind: "played",
      game: { id: "g1" },
      nextAt: NEXT_AT,
    });
  });

  it("a failed first load can be retried", () => {
    const failed = screen([{ type: "today_failed", message: "Could not reach the server." }]);
    expect(failed).toEqual({ kind: "failed", message: "Could not reach the server." });
    expect(screen([{ type: "retry" }], { screen: failed, conflict: false })).toEqual({ kind: "loading" });
  });
});

describe("starting", () => {
  it("does not start twice while the first start is on its way", () => {
    const s = run([today({ status: "available" }), { type: "start" }]);
    expect(playReducer(s, { type: "start" })).toBe(s);
  });

  it("a refused start (the limit was used on another device) lands on played after the refetch", () => {
    const s = screen([today({ status: "available" }), { type: "start" }, today({ status: "played", game: finished("g1"), nextAt: NEXT_AT })]);
    expect(s.kind).toBe("played");
  });

  it("any other failed start says so and can be tried again", () => {
    const s = screen([today({ status: "available" }), { type: "start" }, { type: "start_failed", message: "Try again." }]);
    expect(s).toEqual({ kind: "available", starting: false, error: "Try again." });
  });
});

describe("playing to the end", () => {
  const lastRound = run([today({ status: "in_progress", game: inProgress("g1", 4) })]);
  const guessedLast: PlayAction = {
    type: "guessed",
    response: { result: result(4), game: finished("g1") },
  };

  it("after the fifth result comes the summary", () => {
    const s = screen([{ type: "pin", pin: { lat: 1, lng: 2 } }, { type: "lock" }, guessedLast, { type: "next" }], lastRound);
    expect(s).toMatchObject({ kind: "summary", game: { id: "g1" }, nextAt: null });
  });

  it("the summary learns when the next game opens but stays on screen", () => {
    const summary = run([{ type: "pin", pin: { lat: 1, lng: 2 } }, { type: "lock" }, guessedLast, { type: "next" }], lastRound);
    expect(screen([today({ status: "played", game: finished("g1"), nextAt: NEXT_AT })], summary)).toMatchObject({ kind: "summary", nextAt: NEXT_AT });
    // With more than one game a day, the server says available. The summary still stays until the player leaves.
    expect(screen([today({ status: "available" })], summary).kind).toBe("summary");
  });

  it("leaving the summary turns it into today's played state", () => {
    const summary = run([{ type: "pin", pin: { lat: 1, lng: 2 } }, { type: "lock" }, guessedLast, { type: "next" }], lastRound);
    const withNext = run([today({ status: "played", game: finished("g1"), nextAt: NEXT_AT })], summary);
    expect(screen([{ type: "settle" }], withNext)).toMatchObject({ kind: "played", nextAt: NEXT_AT });
    // Not yet known when the next game opens: ask the server.
    expect(screen([{ type: "settle" }], summary)).toEqual({ kind: "loading" });
  });
});

describe("two devices", () => {
  it("a guess already answered elsewhere refetches and shows the next round with the conflict line", () => {
    const s = run([
      today({ status: "in_progress", game: inProgress("g1", 1) }),
      { type: "pin", pin: { lat: 1, lng: 2 } },
      { type: "lock" },
      { type: "conflict" },
      today({ status: "in_progress", game: inProgress("g1", 2) }),
    ]);
    expect(s.conflict).toBe(true);
    expect(s.screen).toMatchObject({ kind: "guessing", game: { current: { index: 2 } }, pin: null, locking: false });
    expect(playReducer(s, { type: "pin", pin: { lat: 3, lng: 4 } }).conflict).toBe(false);
  });

  it("when the other device finished the game, the refetch shows played", () => {
    const s = run([
      today({ status: "in_progress", game: inProgress("g1", 4) }),
      { type: "pin", pin: { lat: 1, lng: 2 } },
      { type: "lock" },
      { type: "conflict" },
      today({ status: "played", game: finished("g1"), nextAt: NEXT_AT }),
    ]);
    expect(s).toMatchObject({ conflict: true, screen: { kind: "played" } });
  });

  it("a background refresh of the same round keeps the placed pin", () => {
    const s = run([today({ status: "in_progress", game: inProgress("g1", 1) }), { type: "pin", pin: { lat: 1, lng: 2 } }]);
    expect(screen([today({ status: "in_progress", game: inProgress("g1", 1) })], s)).toMatchObject({ pin: { lat: 1, lng: 2 } });
  });

  it("a failed refetch after a conflict unlocks the button with the error", () => {
    const s = screen([
      today({ status: "in_progress", game: inProgress("g1", 1) }),
      { type: "pin", pin: { lat: 1, lng: 2 } },
      { type: "lock" },
      { type: "conflict" },
      { type: "today_failed", message: "Could not reach the server." },
    ]);
    expect(s).toMatchObject({ kind: "guessing", locking: false, error: "Could not reach the server." });
  });
});

describe("the day rolls over", () => {
  it("played becomes the start state when the server says today is available again", () => {
    expect(
      screen([today({ status: "played", game: finished("g1"), nextAt: NEXT_AT }), { type: "settle" }, today({ status: "available" })]),
    ).toEqual({ kind: "available", starting: false, error: null });
  });

  it("a failed background refresh keeps today's result on screen", () => {
    const played = run([today({ status: "played", game: finished("g1"), nextAt: NEXT_AT })]);
    expect(playReducer(played, { type: "today_failed", message: "x" })).toBe(played);
  });
});
