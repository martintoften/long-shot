import {
  CreateGroupRequestSchema,
  GuessRequestSchema,
  JoinGroupRequestSchema,
  LeaderboardQuerySchema,
  SCORING,
  UpdateGroupRequestSchema,
  type ApiError,
  type ApiErrorCode,
  type EnterGroupResponse,
  type Game,
  type Group,
  type GuessResponse,
  type LeaderboardResponse,
  type MeResponse,
  type StatsResponse,
  type TodayResponse,
} from "@maptap/shared";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { decoyPasswordHash, generateToken, hashPassword, hashToken, resolveCaller, safeEqual, verifyPassword } from "./auth.ts";
import type { AppConfig } from "./config.ts";
import { buildStats, rankLeaderboard } from "./domain/aggregates.ts";
import { applyGuess, gameScore, restoreGame, startGame } from "./domain/game.ts";
import { gameCalendar } from "./domain/game-day.ts";
import { createJudge } from "./domain/judge.ts";
import { newId, type AccountId, type GameId, type GroupId, type MembershipId } from "./domain/ids.ts";
import { drawGameCities, type Rng } from "./domain/picker.ts";
import type { City, Country, CountryLookup } from "./domain/types.ts";
import { buildWorld, cityOf } from "./domain/world.ts";
import type { CityUnits } from "./geo/city-units.ts";
import type { RegionLookup } from "./geo/region-lookup.ts";
import type { AccountRef, MemberRecord, Store } from "./store.ts";
import { wireGame, wireMembership, wireResult } from "./wire.ts";

export interface AppDeps {
  store: Store;
  cities: readonly City[];
  countries: readonly Country[];
  lookupCountry: CountryLookup;
  /** State and county under a point, within a country. */
  regions: RegionLookup;
  /** A city's true state and county. */
  cityUnits: (cityId: number) => CityUnits;
  config: AppConfig;
  rng?: Rng;
  now?: () => Date;
}

interface Env {
  Variables: { accountId: AccountId; member: MemberRecord };
}

const STATUS: Record<ApiErrorCode, ContentfulStatusCode> = {
  invalid_request: 400,
  bad_password: 401,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  name_taken: 409,
  group_name_taken: 409,
  already_member: 409,
  stale_round: 409,
  game_finished: 409,
  already_played_today: 409,
  internal: 500,
};

const fail = (c: Context, code: ApiErrorCode, message: string) =>
  c.json({ error: { code, message } } satisfies ApiError, STATUS[code]);

type Parsed<T> = { ok: true; data: T } | { ok: false; message: string };

function parse<T>(schema: z.ZodType<T>, input: unknown): Parsed<T> {
  const result = schema.safeParse(input);
  return result.success ? { ok: true, data: result.data } : { ok: false, message: z.prettifyError(result.error) };
}

const parseJson = async <T>(c: Context, schema: z.ZodType<T>) => parse(schema, await c.req.json().catch(() => undefined));

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Pure Web app: no fs, no process, no driver. Everything it touches comes in through `deps`. */
const MAX_BODY_BYTES = 16 * 1024;

export function createApp(deps: AppDeps) {
  const { store, config } = deps;
  const rng = deps.rng ?? Math.random;
  const now = deps.now ?? (() => new Date());
  const calendar = gameCalendar(config.gameTimeZone);
  const world = buildWorld(deps.cities, deps.countries);
  if (world.cities.length < SCORING.roundsPerGame) {
    throw new Error(`need at least ${SCORING.roundsPerGame} cities with a known country, got ${world.cities.length}`);
  }
  const judge = createJudge({
    lookupCountry: deps.lookupCountry,
    regions: deps.regions,
    cityUnits: deps.cityUnits,
    // A pin can land in a country no city of the dataset is in (Antarctica, a territory): it is still named, by code.
    countryName: (code) => world.countryByCode.get(code)?.name ?? code,
  });

  const requireAccount = createMiddleware<Env>(async (c, next) => {
    const caller = await resolveCaller(store, c.req.header("Authorization"));
    if (caller.kind !== "account") return fail(c, "unauthorized", "missing or unknown token");
    c.set("accountId", caller.id);
    await next();
  });

  const requireMember = createMiddleware<Env>(async (c, next) => {
    const member = await store.membership(c.var.accountId, c.req.param("groupId") as GroupId);
    if (!member) return fail(c, "forbidden", "not a member of this group");
    c.set("member", member);
    await next();
  });

  /** Create and join take an optional bearer. Without one, a new account is made in the same write. */
  async function enteringAccount(c: Context): Promise<{ account: AccountRef; token?: string } | null> {
    const caller = await resolveCaller(store, c.req.header("Authorization"));
    if (caller.kind === "invalid") return null;
    if (caller.kind === "account") return { account: { kind: "existing", id: caller.id } };
    const token = generateToken();
    const account = { kind: "new", id: newId<AccountId>(), tokenHash: await hashToken(token), createdAt: now().toISOString() } as const;
    return { account, token };
  }

  async function entered(account: AccountRef, groupId: GroupId, token: string | undefined): Promise<EnterGroupResponse> {
    const member = await store.membership(account.id, groupId);
    if (!member) throw new Error("membership missing right after it was written");
    return { ...(token !== undefined && { token }), membership: wireMembership(member) };
  }

  const app = new Hono<Env>();

  // Every request body here is a few hundred bytes of JSON. Reject anything big before it is read.
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => fail(c, "invalid_request", "request body is too large"),
    }),
  );

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.post("/api/groups", async (c) => {
    const req = await parseJson(c, CreateGroupRequestSchema);
    if (!req.ok) return fail(c, "invalid_request", req.message);
    if (config.groupCreationPassword !== null && !(await safeEqual(req.data.creationPassword ?? "", config.groupCreationPassword))) {
      return fail(c, "bad_password", "wrong creation password");
    }
    const entering = await enteringAccount(c);
    if (!entering) return fail(c, "unauthorized", "unknown token");

    const createdAt = now().toISOString();
    const groupId = newId<GroupId>();
    const result = await store.createGroup({
      group: { id: groupId, name: req.data.groupName, passwordHash: await hashPassword(req.data.groupPassword, config.pbkdf2Iterations), createdAt },
      account: entering.account,
      admin: { id: newId<MembershipId>(), displayName: req.data.displayName, createdAt },
    });
    if (result === "group_name_taken") return fail(c, "group_name_taken", "a group with that name exists");
    return c.json(await entered(entering.account, groupId, entering.token), 201);
  });

  app.post("/api/groups/join", async (c) => {
    const req = await parseJson(c, JoinGroupRequestSchema);
    if (!req.ok) return fail(c, "invalid_request", req.message);
    const group = await store.groupPasswordHash(req.data.groupName);
    const passwordOk = await verifyPassword(req.data.groupPassword, group?.passwordHash ?? decoyPasswordHash(config.pbkdf2Iterations));
    if (!group || !passwordOk) return fail(c, "bad_password", "unknown group or wrong password");
    const entering = await enteringAccount(c);
    if (!entering) return fail(c, "unauthorized", "unknown token");

    const result = await store.joinGroup({
      groupId: group.groupId,
      account: entering.account,
      member: { id: newId<MembershipId>(), displayName: req.data.displayName, createdAt: now().toISOString() },
    });
    if (result === "already_member") return fail(c, "already_member", "already a member of this group");
    if (result === "name_taken") return fail(c, "name_taken", "that name is taken in this group");
    return c.json(await entered(entering.account, group.groupId, entering.token), 200);
  });

  app.get("/api/me", requireAccount, async (c) => {
    const memberships = await store.memberships(c.var.accountId);
    return c.json({ accountId: c.var.accountId, memberships: memberships.map(wireMembership) } satisfies MeResponse);
  });

  app.patch("/api/groups/:groupId", requireAccount, requireMember, async (c) => {
    const member = c.var.member;
    if (member.role !== "admin") return fail(c, "forbidden", "only the group admin can change the group");
    const req = await parseJson(c, UpdateGroupRequestSchema);
    if (!req.ok) return fail(c, "invalid_request", req.message);
    const { name, password } = req.data;
    const result = await store.updateGroup(member.group.id, {
      ...(name !== undefined && { name }),
      ...(password !== undefined && { passwordHash: await hashPassword(password, config.pbkdf2Iterations) }),
    });
    if (result === "group_name_taken") return fail(c, "group_name_taken", "a group with that name exists");
    return c.json(result satisfies Group);
  });

  app.post("/api/groups/:groupId/games", requireAccount, requireMember, async (c) => {
    const member = c.var.member;
    const { lap, cities } = drawGameCities(world, await store.roundHistory(member.id), rng, SCORING.roundsPerGame);
    const draft = startGame(newId<GameId>(), cities.map((city) => city.id));
    const startedAt = now();
    const result = await store.createGame({
      memberId: member.id,
      id: draft.id,
      lap,
      rounds: [draft.current, ...draft.upcoming],
      createdAt: startedAt.toISOString(),
      gameDay: calendar.dayOf(startedAt),
      dailyLimit: config.gamesPerDay,
    });
    if (result === "already_played_today") return fail(c, "already_played_today", "today's games are played, come back tomorrow");
    return c.json(wireGame(restoreGame(result.game), world) satisfies Game, result.created ? 201 : 200);
  });

  app.get("/api/groups/:groupId/today", requireAccount, requireMember, async (c) => {
    const member = c.var.member;
    const current = await store.currentGame(member.id);
    if (current) return c.json({ status: "in_progress", game: wireGame(restoreGame(current), world) } satisfies TodayResponse);
    const at = now();
    const day = calendar.dayOf(at);
    const last = (await store.countGames(member.id, day)) >= config.gamesPerDay ? await store.lastFinishedGame(member.id, day) : null;
    // `last` is null also when another device started a game between the reads; POST games then returns that game.
    if (!last) return c.json({ status: "available" } satisfies TodayResponse);
    return c.json({
      status: "played",
      game: wireGame(restoreGame(last), world),
      nextAt: calendar.nextDayStart(at).toISOString(),
    } satisfies TodayResponse);
  });

  app.get("/api/groups/:groupId/games/current", requireAccount, requireMember, async (c) => {
    const game = await store.currentGame(c.var.member.id);
    if (!game) return fail(c, "not_found", "no game in progress");
    return c.json(wireGame(restoreGame(game), world) satisfies Game);
  });

  app.post("/api/groups/:groupId/games/:gameId/guesses", requireAccount, requireMember, async (c) => {
    const req = await parseJson(c, GuessRequestSchema);
    if (!req.ok) return fail(c, "invalid_request", req.message);
    const stored = await store.game(c.var.member.id, c.req.param("gameId") as GameId);
    if (!stored) return fail(c, "not_found", "no such game");

    const guessedAt = now().toISOString();
    const step = await applyGuess(restoreGame(stored), req.data, { cityOf: (id) => cityOf(world, id), judge, now: guessedAt });
    if (!step.ok) {
      return step.error === "game_finished"
        ? fail(c, "game_finished", "this game is already finished")
        : fail(c, "stale_round", `round ${req.data.roundIndex} is not the current round`);
    }
    const recorded = await store.recordGuess({
      gameId: stored.id,
      round: step.round,
      guessedAt,
      finished: step.game.status === "finished" ? { finishedAt: step.game.finishedAt, score: gameScore(step.game) } : null,
    });
    if (!recorded) return fail(c, "stale_round", "this round was already scored");
    return c.json({ result: wireResult(step.round, world), game: wireGame(step.game, world) } satisfies GuessResponse);
  });

  app.get("/api/groups/:groupId/leaderboard", requireAccount, requireMember, async (c) => {
    const query = parse(LeaderboardQuerySchema, c.req.query());
    if (!query.ok) return fail(c, "invalid_request", query.message);
    const { period, sort } = query.data;
    const since = period === "week" ? new Date(now().getTime() - WEEK_MS).toISOString() : null;
    const rows = await store.leaderboard(c.var.member.group.id, since);
    return c.json({ period, sort, entries: rankLeaderboard(rows, sort) } satisfies LeaderboardResponse);
  });

  app.get("/api/groups/:groupId/stats/me", requireAccount, requireMember, async (c) => {
    const { rounds, games } = await store.playerHistory(c.var.member.id);
    return c.json(buildStats(rounds, games, world) satisfies StatsResponse);
  });

  app.notFound((c) => fail(c, "not_found", "no such route"));
  app.onError((err, c) => {
    console.error(`unhandled ${c.req.method} ${c.req.path}: ${err instanceof Error ? err.message : "unknown error"}`);
    return fail(c, "internal", "something went wrong");
  });

  return app;
}
