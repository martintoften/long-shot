import { existsSync, renameSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { BonusAreasSchema, RoundAreasSchema } from "@maptap/shared";
import { z } from "zod";
import type { GameDay } from "./domain/game-day.ts";
import type { AccountId, BonusRoundId, GameId, GroupId, MembershipId } from "./domain/ids.ts";
import { nameKey, type AccountRef, type MemberRecord, type NewMembership, type Store, type StoredBonusRound, type StoredGame } from "./store.ts";

/**
 * Stored in `PRAGMA user_version`. Each version whose rows the next one cannot read, with the label of the backup
 * an older file is moved to (`<path>.pre-<label>.bak`). A file is labelled by the first version above its own.
 */
const VERSIONS = [
  // games.game_day, rounds on the 0 to 200 scale with a 100 point country bonus.
  { version: 2, label: "daily" },
  // rounds.state_bonus, rounds.county_bonus, rounds.areas; the country bonus is 50.
  { version: 3, label: "regions" },
] as const;

/**
 * The cities each group is dealt per game of the day, so every member plays the same ones. Round `idx` of game `seq`
 * (0 based, the member's how-many-th game that day) on `game_day`. `(group_id, lap, city_id)` keeps a group from being
 * dealt a city twice until it has seen the whole pool.
 */
const GROUP_DEALS = `
CREATE TABLE IF NOT EXISTS group_deals (
  group_id TEXT NOT NULL REFERENCES groups(id),
  game_day TEXT NOT NULL CHECK (game_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  seq INTEGER NOT NULL CHECK (seq >= 0),
  idx INTEGER NOT NULL CHECK (idx >= 0),
  lap INTEGER NOT NULL,
  city_id INTEGER NOT NULL,
  PRIMARY KEY (group_id, game_day, seq, idx),
  UNIQUE (group_id, lap, city_id)
);
`;

/**
 * The daily bonus round. `group_bonus_deals` is `group_deals` for the bonus: the place each group is dealt as bonus round
 * `idx` of `game_day`, with `(group_id, lap, place_id)` keeping a group from getting a place twice before it has had them
 * all. `bonus_rounds` holds each membership's bonus rounds, one row per round, the outcome columns all null until guessed.
 * At most one unguessed round per membership, and round `idx` of a day once.
 */
const BONUS_TABLES = `
CREATE TABLE IF NOT EXISTS group_bonus_deals (
  group_id TEXT NOT NULL REFERENCES groups(id),
  game_day TEXT NOT NULL CHECK (game_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  idx INTEGER NOT NULL CHECK (idx >= 0),
  lap INTEGER NOT NULL,
  place_id INTEGER NOT NULL,
  PRIMARY KEY (group_id, game_day, idx),
  UNIQUE (group_id, lap, place_id)
);
CREATE TABLE IF NOT EXISTS bonus_rounds (
  id TEXT PRIMARY KEY,
  membership_id TEXT NOT NULL REFERENCES memberships(id),
  game_day TEXT NOT NULL CHECK (game_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  idx INTEGER NOT NULL CHECK (idx >= 0),
  place_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  guess_lat REAL,
  guess_lng REAL,
  guess_country TEXT,
  distance_km REAL,
  distance_score INTEGER,
  county_bonus INTEGER,
  municipality_bonus INTEGER,
  score INTEGER,
  -- BonusAreas as JSON: the place's county and municipality and the pin's.
  areas TEXT,
  guessed_at TEXT,
  UNIQUE (membership_id, game_day, idx),
  CHECK ((guessed_at IS NULL) = (score IS NULL)
     AND (guessed_at IS NULL) = (guess_lat IS NULL)
     AND (guessed_at IS NULL) = (guess_lng IS NULL)
     AND (guessed_at IS NULL) = (distance_km IS NULL)
     AND (guessed_at IS NULL) = (distance_score IS NULL)
     AND (guessed_at IS NULL) = (county_bonus IS NULL)
     AND (guessed_at IS NULL) = (municipality_bonus IS NULL)
     AND (guessed_at IS NULL) = (areas IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS bonus_rounds_one_in_progress ON bonus_rounds(membership_id) WHERE guessed_at IS NULL;
CREATE INDEX IF NOT EXISTS bonus_rounds_by_place ON bonus_rounds(game_day, place_id);
`;

/**
 * Upgrades in place, for versions whose rows the next one can still read. A file at `from` runs `sql` and becomes `to`.
 * Each `sql` is idempotent, so two servers upgrading the same file at once both succeed.
 */
const UPGRADES = [
  // group_deals. Games played before keep the cities each member was dealt on their own.
  { from: 3, to: 4, sql: GROUP_DEALS },
  // The bonus round's two tables. Nothing else changes, so every game, round and deal stays.
  { from: 4, to: 5, sql: BONUS_TABLES },
] as const;
const SCHEMA_VERSION = UPGRADES.at(-1)!.to;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memberships (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  group_id TEXT NOT NULL REFERENCES groups(id),
  display_name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  created_at TEXT NOT NULL,
  UNIQUE (account_id, group_id),
  UNIQUE (group_id, name_key)
);
CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  membership_id TEXT NOT NULL REFERENCES memberships(id),
  created_at TEXT NOT NULL,
  game_day TEXT NOT NULL CHECK (game_day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  finished_at TEXT,
  score INTEGER,
  CHECK ((finished_at IS NULL) = (score IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS games_one_in_progress ON games(membership_id) WHERE finished_at IS NULL;
CREATE INDEX IF NOT EXISTS games_by_day ON games(membership_id, game_day);
CREATE INDEX IF NOT EXISTS games_finished ON games(membership_id, finished_at) WHERE finished_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS rounds (
  game_id TEXT NOT NULL REFERENCES games(id),
  idx INTEGER NOT NULL,
  membership_id TEXT NOT NULL REFERENCES memberships(id),
  lap INTEGER NOT NULL,
  city_id INTEGER NOT NULL,
  guess_lat REAL,
  guess_lng REAL,
  guess_country TEXT,
  distance_km REAL,
  distance_score INTEGER,
  country_bonus INTEGER,
  state_bonus INTEGER,
  county_bonus INTEGER,
  score INTEGER,
  -- RoundAreas as JSON: where the city is and where the pin was, per tier, with names.
  areas TEXT,
  guessed_at TEXT,
  PRIMARY KEY (game_id, idx),
  UNIQUE (membership_id, lap, city_id),
  CHECK ((guessed_at IS NULL) = (score IS NULL)
     AND (guessed_at IS NULL) = (guess_lat IS NULL)
     AND (guessed_at IS NULL) = (guess_lng IS NULL)
     AND (guessed_at IS NULL) = (distance_km IS NULL)
     AND (guessed_at IS NULL) = (distance_score IS NULL)
     AND (guessed_at IS NULL) = (country_bonus IS NULL)
     AND (guessed_at IS NULL) = (state_bonus IS NULL)
     AND (guessed_at IS NULL) = (county_bonus IS NULL)
     AND (guessed_at IS NULL) = (areas IS NULL))
);
${GROUP_DEALS}
${BONUS_TABLES}`;

const MemberRow = z.object({
  id: z.string(),
  account_id: z.string(),
  group_id: z.string(),
  group_name: z.string(),
  display_name: z.string(),
  role: z.enum(["admin", "member"]),
  created_at: z.string(),
});
const GameRow = z.object({ id: z.string(), finished_at: z.string().nullable() });
const roundKey = { idx: z.number(), city_id: z.number(), guess_country: z.string().nullable() };
/** The table CHECK keeps the outcome columns all null or all set, so a row is one of exactly two shapes. */
const RoundRow = z.union([
  z.object({
    ...roundKey,
    guess_lat: z.number(),
    guess_lng: z.number(),
    distance_km: z.number(),
    distance_score: z.number(),
    country_bonus: z.number(),
    state_bonus: z.number(),
    county_bonus: z.number(),
    score: z.number(),
    areas: z.string().transform((json) => RoundAreasSchema.parse(JSON.parse(json))),
  }),
  z.object({ ...roundKey, score: z.null() }),
]);
const HistoryRow = z.object({ city_id: z.number(), lap: z.number() });
const DealRow = z.object({ city_id: z.number() });
const LeaderboardRowSchema = z.object({
  member_id: z.string(),
  display_name: z.string(),
  games: z.number(),
  best: z.number(),
  total: z.number(),
});
const StatsRoundRow = z.object({ city_id: z.number(), distance_km: z.number(), score: z.number(), country_bonus: z.number() });
const StatsGameRow = z.object({ id: z.string(), finished_at: z.string(), score: z.number() });
const bonusKey = { id: z.string(), game_day: z.string(), idx: z.number(), place_id: z.number(), guess_country: z.string().nullable() };
/** Like RoundRow: the table CHECK keeps the outcome columns all null or all set. */
const BonusRoundRow = z.union([
  z.object({
    ...bonusKey,
    guess_lat: z.number(),
    guess_lng: z.number(),
    distance_km: z.number(),
    distance_score: z.number(),
    county_bonus: z.number(),
    municipality_bonus: z.number(),
    score: z.number(),
    areas: z.string().transform((json) => BonusAreasSchema.parse(JSON.parse(json))),
    guessed_at: z.string(),
  }),
  z.object({ ...bonusKey, score: z.null(), guessed_at: z.null() }),
]);
const BonusHistoryRow = z.object({ place_id: z.number(), lap: z.number() });
const BonusPeerRow = z.object({
  member_id: z.string(),
  display_name: z.string(),
  distance_km: z.number(),
  distance_score: z.number(),
  county_bonus: z.number(),
  municipality_bonus: z.number(),
  score: z.number(),
  guessed_at: z.string(),
});
const BonusLeaderboardRowSchema = z.object({ member_id: z.string(), rounds: z.number(), total: z.number() });
const BONUS_ROUND_COLUMNS = `id, game_day, idx, place_id, guess_lat, guess_lng, guess_country, distance_km, distance_score,
  county_bonus, municipality_bonus, score, areas, guessed_at`;

const toBonusRound = (raw: unknown): StoredBonusRound => {
  const r = BonusRoundRow.parse(raw);
  return {
    id: r.id as BonusRoundId,
    gameDay: r.game_day as GameDay,
    index: r.idx,
    placeId: r.place_id,
    guessedAt: r.guessed_at,
    outcome:
      r.score === null
        ? null
        : {
            guess: { lat: r.guess_lat, lng: r.guess_lng },
            guessCountryCode: r.guess_country,
            distanceKm: r.distance_km,
            distanceScore: r.distance_score,
            countyBonus: r.county_bonus,
            municipalityBonus: r.municipality_bonus,
            score: r.score,
            areas: r.areas,
          },
  };
};

const PeerRoundRow = z.object({
  idx: z.number(),
  member_id: z.string(),
  display_name: z.string(),
  distance_km: z.number(),
  distance_score: z.number(),
  country_bonus: z.number(),
  state_bonus: z.number(),
  county_bonus: z.number(),
  score: z.number(),
  guessed_at: z.string(),
});

const MEMBER_SELECT = `
SELECT m.id, m.account_id, m.group_id, g.name AS group_name, m.display_name, m.role, m.created_at
FROM memberships m JOIN groups g ON g.id = m.group_id`;

const toMember = (row: unknown): MemberRecord => {
  const r = MemberRow.parse(row);
  return {
    id: r.id as MembershipId,
    accountId: r.account_id as AccountId,
    group: { id: r.group_id as GroupId, name: r.group_name },
    displayName: r.display_name,
    role: r.role,
    createdAt: r.created_at,
  };
};

function connect(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
  return db;
}

/** All or nothing, so a crash leaves either an empty file or a complete current schema. */
function initialize(db: DatabaseSync): DatabaseSync {
  db.exec(`BEGIN IMMEDIATE; ${SCHEMA} PRAGMA user_version = ${SCHEMA_VERSION}; COMMIT;`);
  return db;
}

/** The first of `<path>.pre-<label>.bak`, `<path>.pre-<label>.1.bak`, ... that no file (or its -wal, -shm) uses yet. */
function freeBackupPath(path: string, label: string): string {
  for (let n = 0; ; n++) {
    const candidate = n === 0 ? `${path}.pre-${label}.bak` : `${path}.pre-${label}.${n}.bak`;
    if (!["", "-wal", "-shm"].some((suffix) => existsSync(candidate + suffix))) return candidate;
  }
}

const userVersion = (db: DatabaseSync): number =>
  z.object({ user_version: z.number() }).parse(db.prepare("PRAGMA user_version").get()).user_version;

/** Applies every in-place upgrade from the file's version on, each in its own transaction. */
function upgrade(db: DatabaseSync, version: number): number {
  for (const step of UPGRADES) {
    if (version !== step.from) continue;
    db.exec(`BEGIN IMMEDIATE; ${step.sql} PRAGMA user_version = ${step.to}; COMMIT;`);
    version = step.to;
  }
  return version;
}

/**
 * Opens the database at the current schema version. A file at a version with an in-place upgrade is upgraded.
 * A file at an older version, or from before versioning, is moved aside (never overwriting a backup) and replaced
 * by a fresh database: its rounds were scored by other rules.
 */
function openDatabase(path: string): DatabaseSync {
  const db = connect(path);
  if (path === ":memory:") return initialize(db);
  const hasTables = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table'").get() !== undefined;
  const found = userVersion(db);
  const version = found > 0 && found < SCHEMA_VERSION ? upgrade(db, found) : found;
  if (version !== found) console.log(`database ${path} upgraded from schema version ${found} to ${version}`);
  if (version === SCHEMA_VERSION) return db;
  if (version === 0 && !hasTables) return initialize(db);
  if (version > SCHEMA_VERSION) {
    db.close();
    throw new Error(`${path} has schema version ${version}, newer than this server's ${SCHEMA_VERSION}`);
  }
  db.exec("PRAGMA journal_mode = DELETE");
  db.close();
  const backup = freeBackupPath(path, VERSIONS.find((v) => v.version > version)!.label);
  for (const suffix of ["-wal", "-shm", ""]) {
    if (existsSync(path + suffix)) renameSync(path + suffix, backup + suffix);
  }
  console.log(`database ${path} had schema version ${version} (current ${SCHEMA_VERSION}): moved it to ${backup} and started a fresh one`);
  return initialize(connect(path));
}

/** `path` is a file path or ":memory:". */
export function openSqliteStore(path: string): Store & { close(): void } {
  const db = openDatabase(path);

  const all = (sql: string, ...params: SQLInputValue[]): unknown[] => db.prepare(sql).all(...params);
  const get = (sql: string, ...params: SQLInputValue[]): unknown => db.prepare(sql).get(...params);
  const run = (sql: string, ...params: SQLInputValue[]) => db.prepare(sql).run(...params);
  const exists = (sql: string, ...params: SQLInputValue[]) => get(sql, ...params) !== undefined;

  function transaction<T>(fn: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function ensureAccount(account: AccountRef) {
    if (account.kind === "new") {
      run("INSERT INTO accounts (id, token_hash, created_at) VALUES (?, ?, ?)", account.id, account.tokenHash, account.createdAt);
    }
  }

  function insertMembership(accountId: AccountId, groupId: GroupId, m: NewMembership, role: "admin" | "member") {
    run(
      "INSERT INTO memberships (id, account_id, group_id, display_name, name_key, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      m.id,
      accountId,
      groupId,
      m.displayName,
      nameKey(m.displayName),
      role,
      m.createdAt,
    );
  }

  const countGames = (memberId: MembershipId, day: GameDay): number =>
    z.object({ n: z.number() }).parse(get("SELECT COUNT(*) AS n FROM games WHERE membership_id = ? AND game_day = ?", memberId, day)).n;

  function deal(groupId: GroupId, day: GameDay, seq: number): number[] | null {
    const rows = all("SELECT city_id FROM group_deals WHERE group_id = ? AND game_day = ? AND seq = ? ORDER BY idx", groupId, day, seq);
    return rows.length === 0 ? null : rows.map((raw) => DealRow.parse(raw).city_id);
  }

  function bonusDeal(groupId: GroupId, day: GameDay, index: number): number | null {
    const row = get("SELECT place_id FROM group_bonus_deals WHERE group_id = ? AND game_day = ? AND idx = ?", groupId, day, index);
    return row === undefined ? null : z.object({ place_id: z.number() }).parse(row).place_id;
  }

  const countBonusRounds = (memberId: MembershipId, day: GameDay): number =>
    z.object({ n: z.number() }).parse(get("SELECT COUNT(*) AS n FROM bonus_rounds WHERE membership_id = ? AND game_day = ?", memberId, day)).n;

  function loadBonusRound(where: string, ...params: SQLInputValue[]): StoredBonusRound | null {
    const row = get(`SELECT ${BONUS_ROUND_COLUMNS} FROM bonus_rounds WHERE ${where}`, ...params);
    return row === undefined ? null : toBonusRound(row);
  }

  function loadGame(where: string, ...params: SQLInputValue[]): StoredGame | null {
    const row = get(`SELECT id, finished_at FROM games WHERE ${where}`, ...params);
    if (row === undefined) return null;
    const game = GameRow.parse(row);
    const rounds = all(
      `SELECT idx, city_id, guess_lat, guess_lng, guess_country, distance_km, distance_score, country_bonus, state_bonus,
         county_bonus, score, areas
       FROM rounds WHERE game_id = ? ORDER BY idx`,
      game.id,
    ).map((raw) => {
      const r = RoundRow.parse(raw);
      return {
        index: r.idx,
        cityId: r.city_id,
        outcome:
          r.score === null
            ? null
            : {
                guess: { lat: r.guess_lat, lng: r.guess_lng },
                guessCountryCode: r.guess_country,
                distanceKm: r.distance_km,
                distanceScore: r.distance_score,
                countryBonus: r.country_bonus,
                stateBonus: r.state_bonus,
                countyBonus: r.county_bonus,
                score: r.score,
                areas: r.areas,
              },
      };
    });
    return { id: game.id as GameId, finishedAt: game.finished_at, rounds };
  }

  return {
    close: () => db.close(),

    async accountByTokenHash(hash) {
      const row = get("SELECT id FROM accounts WHERE token_hash = ?", hash);
      return row === undefined ? null : (z.object({ id: z.string() }).parse(row).id as AccountId);
    },

    async memberships(accountId) {
      return all(`${MEMBER_SELECT} WHERE m.account_id = ? ORDER BY m.created_at, m.rowid`, accountId).map(toMember);
    },

    async membership(accountId, groupId) {
      const row = get(`${MEMBER_SELECT} WHERE m.account_id = ? AND m.group_id = ?`, accountId, groupId);
      return row === undefined ? null : toMember(row);
    },

    async groupPasswordHash(name) {
      const row = get("SELECT id, password_hash FROM groups WHERE name_key = ?", nameKey(name));
      if (row === undefined) return null;
      const r = z.object({ id: z.string(), password_hash: z.string() }).parse(row);
      return { groupId: r.id as GroupId, passwordHash: r.password_hash };
    },

    async createGroup({ group, account, admin }) {
      return transaction(() => {
        if (exists("SELECT 1 FROM groups WHERE name_key = ?", nameKey(group.name))) return "group_name_taken";
        ensureAccount(account);
        run(
          "INSERT INTO groups (id, name, name_key, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
          group.id,
          group.name,
          nameKey(group.name),
          group.passwordHash,
          group.createdAt,
        );
        insertMembership(account.id, group.id, admin, "admin");
        return "ok";
      });
    },

    async joinGroup({ groupId, account, member }) {
      return transaction(() => {
        if (exists("SELECT 1 FROM memberships WHERE account_id = ? AND group_id = ?", account.id, groupId)) {
          return "already_member";
        }
        if (exists("SELECT 1 FROM memberships WHERE group_id = ? AND name_key = ?", groupId, nameKey(member.displayName))) {
          return "name_taken";
        }
        ensureAccount(account);
        insertMembership(account.id, groupId, member, "member");
        return "ok";
      });
    },

    async updateGroup(groupId, patch) {
      return transaction(() => {
        if (patch.name !== undefined) {
          const key = nameKey(patch.name);
          if (exists("SELECT 1 FROM groups WHERE name_key = ? AND id <> ?", key, groupId)) return "group_name_taken";
          run("UPDATE groups SET name = ?, name_key = ? WHERE id = ?", patch.name, key, groupId);
        }
        if (patch.passwordHash !== undefined) {
          run("UPDATE groups SET password_hash = ? WHERE id = ?", patch.passwordHash, groupId);
        }
        return z.object({ id: z.string(), name: z.string() }).parse(get("SELECT id, name FROM groups WHERE id = ?", groupId));
      });
    },

    async currentGame(memberId) {
      return loadGame("membership_id = ? AND finished_at IS NULL", memberId);
    },

    async game(memberId, gameId) {
      return loadGame("membership_id = ? AND id = ?", memberId, gameId);
    },

    async roundHistory(memberId) {
      return all("SELECT city_id, lap FROM rounds WHERE membership_id = ?", memberId).map((raw) => {
        const r = HistoryRow.parse(raw);
        return { cityId: r.city_id, lap: r.lap };
      });
    },

    async dealHistory(groupId) {
      return all("SELECT city_id, lap FROM group_deals WHERE group_id = ?", groupId).map((raw) => {
        const r = HistoryRow.parse(raw);
        return { cityId: r.city_id, lap: r.lap };
      });
    },

    async deal(groupId, day, seq) {
      return deal(groupId, day, seq);
    },

    async claimDeal({ groupId, day, seq, lap, cityIds }) {
      return transaction(() => {
        const existing = deal(groupId, day, seq);
        if (existing) return existing;
        const placeholders = cityIds.map(() => "?").join(", ");
        // Another deal written since the caller read the history took one of these cities in this lap.
        if (exists(`SELECT 1 FROM group_deals WHERE group_id = ? AND lap = ? AND city_id IN (${placeholders})`, groupId, lap, ...cityIds)) {
          return "stale";
        }
        cityIds.forEach((cityId, idx) => {
          run("INSERT INTO group_deals (group_id, game_day, seq, idx, lap, city_id) VALUES (?, ?, ?, ?, ?, ?)", groupId, day, seq, idx, lap, cityId);
        });
        return [...cityIds];
      });
    },

    async countGames(memberId, day) {
      return countGames(memberId, day);
    },

    async lastFinishedGame(memberId, day) {
      return loadGame(
        "membership_id = ? AND game_day = ? AND finished_at IS NOT NULL ORDER BY finished_at DESC, rowid DESC LIMIT 1",
        memberId,
        day,
      );
    },

    async createGame({ memberId, id, lap, rounds, createdAt, gameDay, seq, dailyLimit }) {
      return transaction(() => {
        const existing = loadGame("membership_id = ? AND finished_at IS NULL", memberId);
        if (existing) return { created: false, game: existing };
        const started = countGames(memberId, gameDay);
        if (started >= dailyLimit) return "already_played_today";
        if (started !== seq) return "stale";
        run("INSERT INTO games (id, membership_id, created_at, game_day) VALUES (?, ?, ?, ?)", id, memberId, createdAt, gameDay);
        for (const round of rounds) {
          run(
            "INSERT INTO rounds (game_id, idx, membership_id, lap, city_id) VALUES (?, ?, ?, ?, ?)",
            id,
            round.index,
            memberId,
            lap,
            round.cityId,
          );
        }
        return { created: true, game: loadGame("id = ?", id)! };
      });
    },

    async recordGuess({ gameId, round, guessedAt, finished }) {
      return transaction(() => {
        const o = round.outcome;
        const { changes } = run(
          `UPDATE rounds SET guess_lat = ?, guess_lng = ?, guess_country = ?, distance_km = ?, distance_score = ?,
             country_bonus = ?, state_bonus = ?, county_bonus = ?, score = ?, areas = ?, guessed_at = ?
           WHERE game_id = ? AND idx = ? AND guessed_at IS NULL`,
          o.guess.lat,
          o.guess.lng,
          o.guessCountryCode,
          o.distanceKm,
          o.distanceScore,
          o.countryBonus,
          o.stateBonus,
          o.countyBonus,
          o.score,
          JSON.stringify(o.areas),
          guessedAt,
          gameId,
          round.index,
        );
        if (changes === 0) return false;
        if (finished) {
          run("UPDATE games SET finished_at = ?, score = ? WHERE id = ?", finished.finishedAt, finished.score, gameId);
        }
        return true;
      });
    },

    async leaderboard(groupId, since) {
      return all(
        `SELECT m.id AS member_id, m.display_name, COUNT(*) AS games, MAX(g.score) AS best, SUM(g.score) AS total
         FROM games g JOIN memberships m ON m.id = g.membership_id
         WHERE m.group_id = ? AND g.finished_at IS NOT NULL AND (? IS NULL OR g.finished_at >= ?)
         GROUP BY m.id`,
        groupId,
        since,
        since,
      ).map((raw) => {
        const r = LeaderboardRowSchema.parse(raw);
        return { memberId: r.member_id, displayName: r.display_name, games: r.games, bestGame: r.best, totalScore: r.total };
      });
    },

    async playerHistory(memberId) {
      const rounds = all(
        "SELECT city_id, distance_km, score, country_bonus FROM rounds WHERE membership_id = ? AND guessed_at IS NOT NULL",
        memberId,
      ).map((raw) => {
        const r = StatsRoundRow.parse(raw);
        return { cityId: r.city_id, distanceKm: r.distance_km, score: r.score, countryBonus: r.country_bonus };
      });
      const games = all(
        "SELECT id, finished_at, score FROM games WHERE membership_id = ? AND finished_at IS NOT NULL ORDER BY finished_at, id",
        memberId,
      ).map((raw) => {
        const r = StatsGameRow.parse(raw);
        return { gameId: r.id, finishedAt: r.finished_at, score: r.score };
      });
      return { rounds, games };
    },

    async peerRounds(memberId, gameId) {
      // Joined on game day and city, not on how the day's cities were dealt: a member counts wherever they met the city that day.
      return all(
        `SELECT mine.idx, m.id AS member_id, m.display_name, r.distance_km, r.distance_score, r.country_bonus,
           r.state_bonus, r.county_bonus, r.score, r.guessed_at
         FROM games g0
         JOIN memberships me ON me.id = g0.membership_id
         JOIN rounds mine ON mine.game_id = g0.id AND mine.guessed_at IS NOT NULL
         JOIN memberships m ON m.group_id = me.group_id AND m.id <> me.id
         JOIN games g ON g.membership_id = m.id AND g.game_day = g0.game_day
         JOIN rounds r ON r.game_id = g.id AND r.city_id = mine.city_id AND r.guessed_at IS NOT NULL
         WHERE g0.id = ? AND g0.membership_id = ?
         ORDER BY mine.idx, r.guessed_at`,
        gameId,
        memberId,
      ).map((raw) => {
        const r = PeerRoundRow.parse(raw);
        return {
          index: r.idx,
          memberId: r.member_id,
          displayName: r.display_name,
          distanceKm: r.distance_km,
          distanceScore: r.distance_score,
          countryBonus: r.country_bonus,
          stateBonus: r.state_bonus,
          countyBonus: r.county_bonus,
          score: r.score,
          guessedAt: r.guessed_at,
        };
      });
    },

    async bonusDealHistory(groupId) {
      return all("SELECT place_id, lap FROM group_bonus_deals WHERE group_id = ?", groupId).map((raw) => {
        const r = BonusHistoryRow.parse(raw);
        return { placeId: r.place_id, lap: r.lap };
      });
    },

    async bonusDeal(groupId, day, index) {
      return bonusDeal(groupId, day, index);
    },

    async claimBonusDeal({ groupId, day, index, lap, placeId }) {
      return transaction(() => {
        const existing = bonusDeal(groupId, day, index);
        if (existing !== null) return existing;
        // Another deal written since the caller read the history took this place in this lap.
        if (exists("SELECT 1 FROM group_bonus_deals WHERE group_id = ? AND lap = ? AND place_id = ?", groupId, lap, placeId)) return "stale";
        run("INSERT INTO group_bonus_deals (group_id, game_day, idx, lap, place_id) VALUES (?, ?, ?, ?, ?)", groupId, day, index, lap, placeId);
        return placeId;
      });
    },

    async currentBonusRound(memberId) {
      return loadBonusRound("membership_id = ? AND guessed_at IS NULL", memberId);
    },

    async bonusRound(memberId, roundId) {
      return loadBonusRound("membership_id = ? AND id = ?", memberId, roundId);
    },

    async bonusRoundsOn(memberId, day) {
      return all(`SELECT ${BONUS_ROUND_COLUMNS} FROM bonus_rounds WHERE membership_id = ? AND game_day = ? ORDER BY idx`, memberId, day).map(toBonusRound);
    },

    async createBonusRound({ memberId, id, day, index, placeId, createdAt, dailyLimit }) {
      return transaction(() => {
        const existing = loadBonusRound("membership_id = ? AND guessed_at IS NULL", memberId);
        if (existing) return { created: false, round: existing };
        const started = countBonusRounds(memberId, day);
        if (started >= dailyLimit) return "limit";
        if (started !== index) return "stale";
        run(
          "INSERT INTO bonus_rounds (id, membership_id, game_day, idx, place_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
          id,
          memberId,
          day,
          index,
          placeId,
          createdAt,
        );
        return { created: true, round: loadBonusRound("id = ?", id)! };
      });
    },

    async recordBonusGuess({ roundId, outcome: o, guessedAt }) {
      const { changes } = run(
        `UPDATE bonus_rounds SET guess_lat = ?, guess_lng = ?, guess_country = ?, distance_km = ?, distance_score = ?,
           county_bonus = ?, municipality_bonus = ?, score = ?, areas = ?, guessed_at = ?
         WHERE id = ? AND guessed_at IS NULL`,
        o.guess.lat,
        o.guess.lng,
        o.guessCountryCode,
        o.distanceKm,
        o.distanceScore,
        o.countyBonus,
        o.municipalityBonus,
        o.score,
        JSON.stringify(o.areas),
        guessedAt,
        roundId,
      );
      return changes > 0;
    },

    async bonusPeerRounds(memberId, roundId) {
      // Joined on game day and place like the regular peers, and only from a round of the caller's that is guessed.
      return all(
        `SELECT m.id AS member_id, m.display_name, b.distance_km, b.distance_score, b.county_bonus, b.municipality_bonus,
           b.score, b.guessed_at
         FROM bonus_rounds mine
         JOIN memberships me ON me.id = mine.membership_id
         JOIN memberships m ON m.group_id = me.group_id AND m.id <> me.id
         JOIN bonus_rounds b ON b.membership_id = m.id AND b.game_day = mine.game_day AND b.place_id = mine.place_id
           AND b.guessed_at IS NOT NULL
         WHERE mine.id = ? AND mine.membership_id = ? AND mine.guessed_at IS NOT NULL
         ORDER BY b.guessed_at`,
        roundId,
        memberId,
      ).map((raw) => {
        const r = BonusPeerRow.parse(raw);
        return {
          memberId: r.member_id,
          displayName: r.display_name,
          distanceKm: r.distance_km,
          distanceScore: r.distance_score,
          countyBonus: r.county_bonus,
          municipalityBonus: r.municipality_bonus,
          score: r.score,
          guessedAt: r.guessed_at,
        };
      });
    },

    async bonusLeaderboard(groupId, since) {
      return all(
        `SELECT m.id AS member_id, COUNT(*) AS rounds, SUM(b.score) AS total
         FROM bonus_rounds b JOIN memberships m ON m.id = b.membership_id
         WHERE m.group_id = ? AND b.guessed_at IS NOT NULL AND (? IS NULL OR b.guessed_at >= ?)
         GROUP BY m.id`,
        groupId,
        since,
        since,
      ).map((raw) => {
        const r = BonusLeaderboardRowSchema.parse(raw);
        return { memberId: r.member_id as MembershipId, rounds: r.rounds, total: r.total };
      });
    },
  };
}
