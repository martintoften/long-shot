import { z } from "zod";
import { gameCalendar } from "./domain/game-day.ts";

const knownTimeZone = (name: string) => {
  try {
    gameCalendar(name);
    return true;
  } catch {
    return false;
  }
};

const EnvSchema = z.object({
  GROUP_CREATION_PASSWORD: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === "" ? null : v)),
  DATABASE_PATH: z.string().min(1).default("./data/maptap.sqlite"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  GAMES_PER_DAY: z.coerce.number().int().min(1).max(1000).default(1),
  GAME_TIMEZONE: z.string().min(1).default("Europe/Oslo").refine(knownTimeZone, { message: "unknown IANA timezone" }),
});

export interface Config {
  /** null means anyone may create a group. */
  groupCreationPassword: string | null;
  databasePath: string;
  port: number;
  /** PBKDF2 rounds for new group password hashes. OWASP 2023 guidance for SHA-256. */
  pbkdf2Iterations: number;
  /** Games a membership may start per game day. */
  gamesPerDay: number;
  /** IANA name. A game day is a calendar date in this zone. */
  gameTimeZone: string;
}

/** What `createApp` needs. The node shell owns the rest. */
export type AppConfig = Pick<Config, "groupCreationPassword" | "pbkdf2Iterations" | "gamesPerDay" | "gameTimeZone">;

export function parseConfig(env: Record<string, string | undefined>): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) throw new Error(`invalid environment: ${z.prettifyError(parsed.error)}`);
  const { GROUP_CREATION_PASSWORD, DATABASE_PATH, PORT, GAMES_PER_DAY, GAME_TIMEZONE } = parsed.data;
  return {
    groupCreationPassword: GROUP_CREATION_PASSWORD,
    databasePath: DATABASE_PATH,
    port: PORT,
    pbkdf2Iterations: 600_000,
    gamesPerDay: GAMES_PER_DAY,
    gameTimeZone: GAME_TIMEZONE,
  };
}
