const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const GRACE = 2_000;

export interface Countdown {
  /** The next game day has started. Time to ask the server again. */
  done: boolean;
  /** "7 h 12 min", "45 min", "1 min". Minutes round up, so it reads "1 min" until the moment it opens. */
  left: string;
  /** "Tomorrow at 00:00", in the player's own clock. */
  when: string;
  /** For the polite live region. Changes once an hour, then once under the hour, so a screen reader is not told every minute. */
  announce: string;
  /** Milliseconds until `left` next changes. */
  nextChangeMs: number;
}

export function formatLeft(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

function announcement(minutes: number): string {
  const h = Math.ceil(minutes / 60);
  return h === 1 ? "Next game opens in under an hour." : `Next game opens in under ${h} hours.`;
}

/** Days between the calendar dates of two instants in `timeZone`. */
function dayDiff(fromMs: number, toMs: number, timeZone: string | undefined): number {
  const key = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const utcDay = (ms: number) => Date.parse(`${key.format(ms)}T00:00:00Z`);
  return Math.round((utcDay(toMs) - utcDay(fromMs)) / DAY);
}

/** "Today at 18:00", "Tomorrow at 00:00", or the weekday when it is further off. `timeZone` is for tests, the app uses the device's. */
export function formatWhen(nowMs: number, atMs: number, timeZone?: string): string {
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(atMs);
  const diff = dayDiff(nowMs, atMs, timeZone);
  const day = diff <= 0 ? "Today" : diff === 1 ? "Tomorrow" : new Intl.DateTimeFormat("en", { timeZone, weekday: "long" }).format(atMs);
  return `${day} at ${time}`;
}

export function countdown(nowMs: number, nextAt: string, timeZone?: string): Countdown {
  const atMs = Date.parse(nextAt);
  const ms = atMs - nowMs;
  const when = formatWhen(nowMs, atMs, timeZone);
  if (ms <= 0) return { done: true, left: "0 min", when, announce: "The next game is open.", nextChangeMs: 0 };
  const minutes = Math.ceil(ms / MINUTE);
  return { done: false, left: formatLeft(minutes), when, announce: announcement(minutes), nextChangeMs: ms - (minutes - 1) * MINUTE };
}

/**
 * When to ask the server again about today, counted from now. A short grace after `nextAt`, so the server's clock has
 * crossed midnight too. If it answers "played" again (the device clock runs ahead) the screen is past its `nextAt` by
 * more each time, so the wait grows, up to a minute, instead of asking in a tight loop.
 */
export function recheckDelayMs(nowMs: number, nextAt: string): number {
  const left = Date.parse(nextAt) - nowMs;
  return left > 0 ? left + GRACE : Math.min(MINUTE, Math.max(GRACE, -left));
}
