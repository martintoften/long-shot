import { describe, expect, it } from "vitest";
import { parseConfig } from "./config.ts";

describe("config", () => {
  it("defaults to one game per day in Europe/Oslo", () => {
    expect(parseConfig({})).toMatchObject({ gamesPerDay: 1, gameTimeZone: "Europe/Oslo" });
    expect(parseConfig({ GAMES_PER_DAY: "1000", GAME_TIMEZONE: "Asia/Kolkata" })).toMatchObject({ gamesPerDay: 1000, gameTimeZone: "Asia/Kolkata" });
  });

  it.each([["0"], ["1001"], ["1.5"], ["many"]])("rejects GAMES_PER_DAY=%s", (value) => {
    expect(() => parseConfig({ GAMES_PER_DAY: value })).toThrow(/GAMES_PER_DAY/);
  });

  it("rejects a timezone Intl does not know", () => {
    expect(() => parseConfig({ GAME_TIMEZONE: "Europe/Atlantis" })).toThrow(/GAME_TIMEZONE/);
  });
});
