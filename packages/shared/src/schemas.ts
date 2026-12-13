import { z } from "zod";

// ---- primitives -----------------------------------------------------------

export const LatLngSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
export type LatLng = z.infer<typeof LatLngSchema>;

/** ISO 3166-1 alpha-2, uppercase. Territories use their own code (GL, PR, ...). */
export const CountryCodeSchema = z.string().regex(/^[A-Z]{2}$/);
export type CountryCode = z.infer<typeof CountryCodeSchema>;

export const CONTINENTS = ["AF", "AN", "AS", "EU", "NA", "OC", "SA"] as const;
export const ContinentSchema = z.enum(CONTINENTS);
export type Continent = z.infer<typeof ContinentSchema>;

export const CONTINENT_NAMES: Record<Continent, string> = {
  AF: "Africa",
  AN: "Antarctica",
  AS: "Asia",
  EU: "Europe",
  NA: "North America",
  OC: "Oceania",
  SA: "South America",
};

// ---- errors ---------------------------------------------------------------

export const ERROR_CODES = [
  "invalid_request",
  "bad_password", // wrong group password, wrong creation password, or unknown group (same answer on purpose)
  "name_taken", // display name already used in this group
  "group_name_taken",
  "already_member",
  "unauthorized", // missing or unknown token
  "forbidden", // known token, not allowed (not a member, not the admin)
  "not_found",
  "stale_round",
  "already_played_today", // POST games after the daily limit is used
  "internal",
  "game_finished",
] as const;
export const ApiErrorSchema = z.object({
  error: z.object({ code: z.enum(ERROR_CODES), message: z.string() }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
export type ApiErrorCode = (typeof ERROR_CODES)[number];

// ---- accounts, groups, memberships ----------------------------------------
//
// Account: an anonymous token holder (one per person). Created implicitly the first time
//   someone creates or joins a group. The token is the credential, kept in localStorage.
// Group: a named room with a password set by its admin.
// Membership: account + group + display name (unique per group) + role. Games, taken cities,
//   leaderboard rows and stats all belong to a membership, so a person in two groups is two players.

export const GroupSchema = z.object({ id: z.string(), name: z.string() });
export type Group = z.infer<typeof GroupSchema>;

export const ROLES = ["admin", "member"] as const;
export const MembershipSchema = z.object({
  /** The player id used on leaderboards. */
  id: z.string(),
  group: GroupSchema,
  displayName: z.string(),
  role: z.enum(ROLES),
  createdAt: z.iso.datetime(),
});
export type Membership = z.infer<typeof MembershipSchema>;

/** GET /api/me */
export const MeResponseSchema = z.object({
  accountId: z.string(),
  memberships: z.array(MembershipSchema),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

const groupName = z.string().trim().min(2).max(32);
const groupPassword = z.string().min(4).max(200);
const displayName = z.string().trim().min(2).max(24);

/**
 * POST /api/groups. Bearer is optional: without it a new account is created and its token returned.
 * `creationPassword` is checked only when the server sets GROUP_CREATION_PASSWORD.
 */
export const CreateGroupRequestSchema = z.object({
  groupName,
  groupPassword,
  displayName,
  creationPassword: z.string().max(200).optional(),
});
export type CreateGroupRequest = z.infer<typeof CreateGroupRequestSchema>;

/** POST /api/groups/join. Bearer optional, same as create. Group is found by its unique name. */
export const JoinGroupRequestSchema = z.object({ groupName, groupPassword, displayName });
export type JoinGroupRequest = z.infer<typeof JoinGroupRequestSchema>;

/**
 * Response of create and join. `token` is present only when this call created a new account.
 * Token format `mt_` + 43 base64url chars (256 bits), sent as `Authorization: Bearer <token>`.
 * The cross-device link is `${origin}/#/join/${token}` (fragment, never sent to a server).
 */
export const EnterGroupResponseSchema = z.object({
  token: z.string().optional(),
  membership: MembershipSchema,
});
export type EnterGroupResponse = z.infer<typeof EnterGroupResponseSchema>;

/** PATCH /api/groups/:groupId. Admin only. At least one field. */
export const UpdateGroupRequestSchema = z
  .object({ name: groupName.optional(), password: groupPassword.optional() })
  .refine((v) => v.name !== undefined || v.password !== undefined, { message: "nothing to update" });
export type UpdateGroupRequest = z.infer<typeof UpdateGroupRequestSchema>;

export const TOKEN_PATTERN = /^mt_[A-Za-z0-9_-]{43}$/;

// ---- game -----------------------------------------------------------------

/** What the player is asked to find. Never contains coordinates. */
export const RoundPromptSchema = z.object({
  index: z.number().int().nonnegative(),
  city: z.string(),
  country: z.string(), // display name, e.g. "Norway"
});
export type RoundPrompt = z.infer<typeof RoundPromptSchema>;

/** A named place: a country (id is its code), a state or province, or a county or municipality (ids from the region data). */
export const AreaSchema = z.object({ id: z.string(), name: z.string() });
export type Area = z.infer<typeof AreaSchema>;

/**
 * Where the city is and where the pin was, per bonus tier, so the result can name both.
 * `truth` of the state and county tiers is null where the city's country has no data for that tier (the tier then
 * pays whenever the tier above does). `guess` is looked up in the pin's own country, so it has a name even when the
 * pin is in another country than the city. A null guess country means open water.
 */
export const RoundAreasSchema = z.object({
  country: z.object({ truth: AreaSchema, guess: AreaSchema.nullable() }),
  state: z.object({ truth: AreaSchema.nullable(), guess: AreaSchema.nullable() }),
  county: z.object({ truth: AreaSchema.nullable(), guess: AreaSchema.nullable() }),
});
export type RoundAreas = z.infer<typeof RoundAreasSchema>;

export const RoundResultSchema = z.object({
  index: z.number().int().nonnegative(),
  city: z.string(),
  country: z.string(),
  countryCode: CountryCodeSchema,
  truth: LatLngSchema,
  guess: LatLngSchema,
  /** Country under the guess. null when the guess is in open water beyond the snap distance. */
  guessCountryCode: CountryCodeSchema.nullable(),
  distanceKm: z.number().nonnegative(),
  distanceScore: z.number().int().nonnegative(),
  countryBonus: z.number().int().nonnegative(),
  stateBonus: z.number().int().nonnegative(),
  countyBonus: z.number().int().nonnegative(),
  score: z.number().int().nonnegative(),
  areas: RoundAreasSchema,
});
export type RoundResult = z.infer<typeof RoundResultSchema>;

const gameBase = {
  id: z.string(),
  roundsTotal: z.number().int().positive(),
  completed: z.array(RoundResultSchema),
  score: z.number().int().nonnegative(),
};
export const GameSchema = z.discriminatedUnion("status", [
  z.object({ ...gameBase, status: z.literal("in_progress"), current: RoundPromptSchema }),
  z.object({ ...gameBase, status: z.literal("finished"), finishedAt: z.iso.datetime() }),
]);
export type Game = z.infer<typeof GameSchema>;

/**
 * GET /api/groups/:groupId/today. One game per membership per day, counted by the day the game started,
 * in the server's GAME_TIMEZONE. An in progress game from an earlier day is still `in_progress` until finished.
 * `played` carries the last finished game of today and `nextAt`, the start of the next game day.
 * The Play screen is driven by this, not by POST.
 */
export const TodayResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("available") }),
  z.object({ status: z.literal("in_progress"), game: GameSchema }),
  z.object({ status: z.literal("played"), game: GameSchema, nextAt: z.iso.datetime() }),
]);
export type TodayResponse = z.infer<typeof TodayResponseSchema>;

/** POST /api/games/:id/guesses. `roundIndex` makes a double submit from two devices a 409 stale_round. */
export const GuessRequestSchema = z.object({
  roundIndex: z.number().int().nonnegative(),
  guess: LatLngSchema,
});
export type GuessRequest = z.infer<typeof GuessRequestSchema>;
export const GuessResponseSchema = z.object({ result: RoundResultSchema, game: GameSchema });
export type GuessResponse = z.infer<typeof GuessResponseSchema>;

// ---- leaderboard ----------------------------------------------------------

export const LEADERBOARD_PERIODS = ["all", "week"] as const;
export const LEADERBOARD_SORTS = ["best", "avg", "total"] as const;
export const LeaderboardQuerySchema = z.object({
  period: z.enum(LEADERBOARD_PERIODS).default("all"),
  sort: z.enum(LEADERBOARD_SORTS).default("best"),
});
export type LeaderboardQuery = z.infer<typeof LeaderboardQuerySchema>;

export const LeaderboardEntrySchema = z.object({
  rank: z.number().int().positive(),
  memberId: z.string(),
  displayName: z.string(),
  games: z.number().int().positive(),
  bestGame: z.number().int().nonnegative(),
  avgGame: z.number().int().nonnegative(),
  totalScore: z.number().int().nonnegative(),
});
export type LeaderboardEntry = z.infer<typeof LeaderboardEntrySchema>;
export const LeaderboardResponseSchema = z.object({
  period: z.enum(LEADERBOARD_PERIODS),
  sort: z.enum(LEADERBOARD_SORTS),
  entries: z.array(LeaderboardEntrySchema),
});
export type LeaderboardResponse = z.infer<typeof LeaderboardResponseSchema>;

// ---- stats ----------------------------------------------------------------

const regionStats = {
  rounds: z.number().int().positive(),
  avgScore: z.number(),
  avgDistanceKm: z.number(),
  /** 0..1, share of rounds where the guess landed in the right country. */
  countryHitRate: z.number().min(0).max(1),
};
export const ContinentStatsSchema = z.object({ continent: ContinentSchema, ...regionStats });
export const CountryStatsSchema = z.object({
  countryCode: CountryCodeSchema,
  countryName: z.string(),
  continent: ContinentSchema,
  /** Mean of the true city locations in this country. Where to draw the dot on the globe. */
  center: LatLngSchema,
  ...regionStats,
});
export const StatsResponseSchema = z.object({
  games: z.number().int().nonnegative(),
  rounds: z.number().int().nonnegative(),
  avgGame: z.number(),
  bestGame: z.number().int().nonnegative(),
  avgDistanceKm: z.number(),
  countryHitRate: z.number().min(0).max(1),
  /** Finished games, oldest first, capped at the latest 200. */
  timeline: z.array(z.object({ gameId: z.string(), finishedAt: z.iso.datetime(), score: z.number().int() })),
  byContinent: z.array(ContinentStatsSchema),
  byCountry: z.array(CountryStatsSchema),
});
export type StatsResponse = z.infer<typeof StatsResponseSchema>;
export type ContinentStats = z.infer<typeof ContinentStatsSchema>;
export type CountryStats = z.infer<typeof CountryStatsSchema>;
