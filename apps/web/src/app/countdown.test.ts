import { describe, expect, it } from "vitest";
import { countdown, formatLeft, formatWhen, recheckDelayMs } from "./countdown.ts";

// Oslo midnight between 12 and 13 December 2026 (CET, UTC+1).
const NEXT_AT = "2026-12-12T23:00:00.000Z";
const at = (iso: string) => Date.parse(iso);
const OSLO = "Europe/Oslo";

describe("formatLeft", () => {
  it("writes hours and minutes, dropping a zero part", () => {
    expect(formatLeft(432)).toBe("7 h 12 min");
    expect(formatLeft(420)).toBe("7 h");
    expect(formatLeft(45)).toBe("45 min");
    expect(formatLeft(1)).toBe("1 min");
    expect(formatLeft(25 * 60 + 5)).toBe("25 h 5 min");
  });
});

describe("countdown", () => {
  it("rounds minutes up, so the last minute reads 1 min and zero means open", () => {
    expect(countdown(at("2026-12-12T15:48:00.000Z"), NEXT_AT, OSLO).left).toBe("7 h 12 min");
    expect(countdown(at("2026-12-12T15:48:30.000Z"), NEXT_AT, OSLO).left).toBe("7 h 12 min");
    expect(countdown(at("2026-12-12T22:59:59.000Z"), NEXT_AT, OSLO)).toMatchObject({ done: false, left: "1 min" });
    expect(countdown(at(NEXT_AT), NEXT_AT, OSLO)).toMatchObject({ done: true });
    expect(countdown(at("2026-12-12T23:00:05.000Z"), NEXT_AT, OSLO)).toMatchObject({ done: true });
  });

  it("says when the next minute ticks, so the screen wakes once a minute and exactly at the rollover", () => {
    expect(countdown(at("2026-12-12T15:48:30.000Z"), NEXT_AT, OSLO).nextChangeMs).toBe(30_000);
    expect(countdown(at("2026-12-12T15:48:00.000Z"), NEXT_AT, OSLO).nextChangeMs).toBe(60_000);
    expect(countdown(at("2026-12-12T22:59:20.000Z"), NEXT_AT, OSLO).nextChangeMs).toBe(40_000);
  });

  it("changes the announcement once an hour, not every minute", () => {
    const say = (iso: string) => countdown(at(iso), NEXT_AT, OSLO).announce;
    expect(say("2026-12-12T15:48:00.000Z")).toBe("Next game opens in under 8 hours.");
    expect(say("2026-12-12T15:59:00.000Z")).toBe("Next game opens in under 8 hours.");
    expect(say("2026-12-12T16:00:00.000Z")).toBe("Next game opens in under 7 hours.");
    expect(say("2026-12-12T22:30:00.000Z")).toBe("Next game opens in under an hour.");
    expect(say("2026-12-12T22:59:00.000Z")).toBe("Next game opens in under an hour.");
    expect(say(NEXT_AT)).toBe("The next game is open.");
  });
});

describe("formatWhen", () => {
  it("says tomorrow for the next calendar day in the player's clock", () => {
    expect(formatWhen(at("2026-12-12T15:48:00.000Z"), at(NEXT_AT), OSLO)).toBe("Tomorrow at 00:00");
  });

  it("says today when the next game day starts before the player's own midnight", () => {
    // Oslo midnight is 18:00 the same evening in New York.
    expect(formatWhen(at("2026-12-12T15:48:00.000Z"), at(NEXT_AT), "America/New_York")).toBe("Today at 18:00");
  });

  it("names the weekday when it is further off", () => {
    expect(formatWhen(at("2026-12-12T15:48:00.000Z"), at("2026-12-14T23:00:00.000Z"), OSLO)).toBe("Tuesday at 00:00");
  });
});

describe("recheckDelayMs", () => {
  it("asks again just after the rollover", () => {
    expect(recheckDelayMs(at("2026-12-12T22:00:00.000Z"), NEXT_AT)).toBe(3_600_000 + 2_000);
  });

  it("waits a short grace at the rollover and longer the further past it the screen is, at most a minute", () => {
    expect(recheckDelayMs(at(NEXT_AT), NEXT_AT)).toBe(2_000);
    expect(recheckDelayMs(at("2026-12-12T23:00:10.000Z"), NEXT_AT)).toBe(10_000);
    expect(recheckDelayMs(at("2026-12-13T05:00:00.000Z"), NEXT_AT)).toBe(60_000);
  });
});
