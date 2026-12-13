import { describe, expect, it } from "vitest";
import { gameCalendar } from "./game-day.ts";

const HOUR_MS = 60 * 60 * 1000;

/** [zone, an instant, its game day, start of the next game day]. Transitions checked against a minute-by-minute offset scan. */
const CASES: [string, string, string, string][] = [
  // Oslo, last Sunday of March 2027: 02:00 CET jumps to 03:00 CEST at 01:00 UTC.
  ["Europe/Oslo", "2027-03-27T11:00:00.000Z", "2027-03-27", "2027-03-27T23:00:00.000Z"],
  ["Europe/Oslo", "2027-03-27T23:00:00.000Z", "2027-03-28", "2027-03-28T22:00:00.000Z"],
  // Oslo, last Sunday of October 2027: 03:00 CEST falls back to 02:00 CET at 01:00 UTC.
  ["Europe/Oslo", "2027-10-30T12:00:00.000Z", "2027-10-30", "2027-10-30T22:00:00.000Z"],
  ["Europe/Oslo", "2027-10-31T01:30:00.000Z", "2027-10-31", "2027-10-31T23:00:00.000Z"],
  // Kolkata is UTC+05:30 all year.
  ["Asia/Kolkata", "2026-12-12T20:00:00.000Z", "2026-12-13", "2026-12-13T18:30:00.000Z"],
  ["Asia/Kolkata", "2026-12-12T18:29:59.999Z", "2026-12-12", "2026-12-12T18:30:00.000Z"],
  // Auckland is UTC+13 in December, so its day starts while the UTC date is the day before.
  ["Pacific/Auckland", "2026-12-12T10:00:00.000Z", "2026-12-12", "2026-12-12T11:00:00.000Z"],
  ["Pacific/Auckland", "2026-12-12T11:00:00.000Z", "2026-12-13", "2026-12-13T11:00:00.000Z"],
  // Auckland DST ends on Sunday 4 April 2027 and starts on Sunday 26 September 2027.
  ["Pacific/Auckland", "2027-04-03T11:00:00.000Z", "2027-04-04", "2027-04-04T12:00:00.000Z"],
  ["Pacific/Auckland", "2027-09-25T12:00:00.000Z", "2027-09-26", "2027-09-26T11:00:00.000Z"],
  // Santiago skips local 00:00 to 01:00 on 5 September 2027, so that day starts at 01:00.
  ["America/Santiago", "2027-09-04T16:00:00.000Z", "2027-09-04", "2027-09-05T04:00:00.000Z"],
  // Santiago falls back from 24:00 to 23:00 on Saturday 3 April 2027, so that Saturday lasts 25 hours.
  ["America/Santiago", "2027-04-03T03:00:00.000Z", "2027-04-03", "2027-04-04T04:00:00.000Z"],
];

describe("game calendar", () => {
  it.each(CASES)("%s at %s is day %s, next day starts %s", (zone, at, day, next) => {
    const calendar = gameCalendar(zone);
    expect(calendar.dayOf(new Date(at))).toBe(day);
    const nextAt = calendar.nextDayStart(new Date(at));
    expect(nextAt.toISOString()).toBe(next);
    expect(calendar.dayOf(new Date(nextAt.getTime() - 1))).toBe(day);
    expect(calendar.dayOf(nextAt) > day).toBe(true);
  });

  it("makes the DST days 23 and 25 hours long in Oslo", () => {
    const oslo = gameCalendar("Europe/Oslo");
    const length = (dayStart: string) => (oslo.nextDayStart(new Date(dayStart)).getTime() - new Date(dayStart).getTime()) / HOUR_MS;
    expect(length("2027-03-27T23:00:00.000Z")).toBe(23);
    expect(length("2027-10-30T22:00:00.000Z")).toBe(25);
    expect(length("2027-11-01T23:00:00.000Z")).toBe(24);
  });

  it("rejects a timezone Intl does not know", () => {
    expect(() => gameCalendar("Mars/Olympus_Mons")).toThrow(RangeError);
  });
});
