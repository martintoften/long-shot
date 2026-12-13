import { describe, expect, it } from "vitest";
import { hrefFor, parseRoute } from "./router.ts";

const TOKEN = `mt_${"a".repeat(40)}-_9`;

describe("parseRoute", () => {
  it("maps the design's hash paths to screens", () => {
    expect(parseRoute("")).toEqual({ name: "play" });
    expect(parseRoute("#/")).toEqual({ name: "play" });
    expect(parseRoute("#/leaderboard")).toEqual({ name: "board" });
    expect(parseRoute("#/stats")).toEqual({ name: "stats" });
    expect(parseRoute("#/account")).toEqual({ name: "you" });
    expect(parseRoute("#/welcome")).toEqual({ name: "welcome" });
  });

  it("falls back to play for paths it does not know", () => {
    expect(parseRoute("#/nope")).toEqual({ name: "play" });
    expect(parseRoute("#leaderboard/extra")).toEqual({ name: "board" });
  });

  it("reads the token out of a device link", () => {
    expect(parseRoute(`#/join/${TOKEN}`)).toEqual({ name: "join", token: TOKEN });
  });

  it("marks a join link with a malformed token as null, so nothing bogus is stored", () => {
    expect(parseRoute("#/join/")).toEqual({ name: "join", token: null });
    expect(parseRoute("#/join/mt_short")).toEqual({ name: "join", token: null });
    expect(parseRoute(`#/join/${TOKEN}x`)).toEqual({ name: "join", token: null });
    expect(parseRoute(`#/join/${TOKEN.replace("mt_", "xx_")}`)).toEqual({ name: "join", token: null });
  });

  it("round-trips every screen through hrefFor", () => {
    for (const name of ["play", "board", "stats", "you", "welcome"] as const) {
      expect(parseRoute(hrefFor(name))).toEqual({ name });
    }
  });
});
