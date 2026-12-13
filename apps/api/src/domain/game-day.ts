/** A calendar date in the game timezone, `YYYY-MM-DD`. Sorts as text in date order. */
export type GameDay = string & { readonly __brand: "GameDay" };

export interface GameCalendar {
  timeZone: string;
  dayOf(instant: Date): GameDay;
  /** The first instant after `instant` that belongs to a later game day. */
  nextDayStart(instant: Date): Date;
}

/** The longest real calendar day is 25 hours. Searching 50 hours ahead always brackets the next one. */
const SEARCH_MS = 50 * 60 * 60 * 1000;

/** Throws a RangeError for a timezone that Intl does not know. */
export function gameCalendar(timeZone: string): GameCalendar {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    calendar: "gregory",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  function dayOf(instant: Date): GameDay {
    const parts = format.formatToParts(instant);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)!.value;
    return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}` as GameDay;
  }

  // The local date never goes backwards as time moves forward, even across DST changes
  // (a fall back at midnight lands on 23:00 of the same day), so the first instant of the
  // next day is the boundary of a monotone predicate and a binary search finds it to the millisecond.
  function nextDayStart(instant: Date): Date {
    const today = dayOf(instant);
    let lo = instant.getTime();
    let hi = lo + SEARCH_MS;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (dayOf(new Date(mid)) > today) hi = mid;
      else lo = mid;
    }
    return new Date(hi);
  }

  return { timeZone, dayOf, nextDayStart };
}
