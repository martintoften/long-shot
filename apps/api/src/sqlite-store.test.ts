import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { GameSchema, GuessResponseSchema, StatsResponseSchema, TodayResponseSchema } from "@maptap/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GameDay } from "./domain/game-day.ts";
import type { GroupId, MembershipId } from "./domain/ids.ts";
import { cityByPrompt } from "./testing/fixtures.ts";
import { DAY_MS, harness, MANY_GAMES, near, perfect, water } from "./testing/harness.ts";
import { openSqliteStore } from "./sqlite-store.ts";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), "maptap-"));
  dirs.push(dir);
  return join(dir, "test.sqlite");
}

/** Every text value in every table, straight from the file. */
function allText(path: string): string[] {
  const db = new DatabaseSync(path, { readOnly: true });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
  const values = tables.flatMap(({ name }) =>
    db.prepare(`SELECT * FROM "${name}"`).all().flatMap((row) => Object.values(row).filter((v) => typeof v === "string")),
  );
  db.close();
  return values as string[];
}

describe("sqlite store on disk", () => {
  it("stores the token only as its SHA-256 hash and the group password only as a salted hash", async () => {
    const path = tempDb();
    const h = harness({ databasePath: path });
    const { token } = await h.createGroup("Group One", "Ada", undefined, "plain-group-pass");
    h.store.close();

    const text = allText(path);
    expect(text.some((v) => v.includes(token!))).toBe(false);
    expect(text.some((v) => v.includes(token!.slice(3)))).toBe(false);
    expect(text.some((v) => v.includes("plain-group-pass"))).toBe(false);
    expect(text).toContain(createHash("sha256").update(token!).digest("hex"));
    expect(text.some((v) => v.startsWith("pbkdf2-sha256$1000$"))).toBe(true);
  });

  it("opens an existing file again without losing data", async () => {
    const path = tempDb();
    const first = harness({ databasePath: path });
    const { token } = await first.createGroup("Group One", "Ada");
    first.store.close();

    const reopened = openSqliteStore(path);
    const me = await reopened.memberships((await reopened.accountByTokenHash(createHash("sha256").update(token!).digest("hex") as never))!);
    expect(me.map((m) => m.displayName)).toEqual(["Ada"]);
    reopened.close();
  });
});

describe("round results on disk", () => {
  it("reads back every bonus and the place names after a restart", async () => {
    const path = tempDb();
    const first = harness({ databasePath: path });
    const ada = await first.createGroup("Group One", "Ada");
    const g = ada.membership.group.id;
    const { game } = await first.playGame(ada.token!, g, [perfect, near, water, near, perfect]);
    first.store.close();
    expect(new Set(game.completed.map((r) => r.countyBonus))).toEqual(new Set([0, 20]));
    expect(game.completed[2]!.areas.country.guess).toBeNull();

    const restarted = harness({ databasePath: path });
    const today = await restarted.expectOk(TodayResponseSchema, 200, "GET", `/api/groups/${g}/today`, { token: ada.token! });
    if (today.status !== "played") throw new Error(`expected played, got ${today.status}`);
    expect(today.game).toEqual(game);
    restarted.store.close();
  });
});

describe("one game per day across servers", () => {
  it("creates exactly one game when two servers on one database get simultaneous starts", async () => {
    const path = tempDb();
    const one = harness({ databasePath: path });
    const two = harness({ databasePath: path });
    const ada = await one.createGroup("Group One", "Ada");
    const games = `/api/groups/${ada.membership.group.id}/games`;
    const token = ada.token!;

    const [a, b] = await Promise.all([one.call("POST", games, { token }), two.call("POST", games, { token })]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const game = GameSchema.parse(a.json);
    expect(GameSchema.parse(b.json).id).toBe(game.id);
    expect(await one.store.countGames(ada.membership.id as MembershipId, "2026-12-01" as GameDay)).toBe(1);

    if (game.status !== "in_progress") throw new Error("expected in progress");
    let current = game;
    for (;;) {
      const { game: next } = await one.expectOk(GuessResponseSchema, 200, "POST", `${games}/${game.id}/guesses`, {
        token,
        body: { roundIndex: current.current.index, guess: perfect(cityByPrompt(current.current)) },
      });
      if (next.status !== "in_progress") break;
      current = next;
    }
    const again = await Promise.all([one.call("POST", games, { token }), two.call("POST", games, { token })]);
    expect(again.map((r) => r.status)).toEqual([409, 409]);
    expect(await two.store.countGames(ada.membership.id as MembershipId, "2026-12-01" as GameDay)).toBe(1);
    one.store.close();
    two.store.close();
  });
});

describe("group deals across servers", () => {
  it("deals two members starting at the same moment on two servers the same cities", async () => {
    const path = tempDb();
    // Different seeds, so the two servers would draw different cities if each kept its own draw.
    const one = harness({ databasePath: path, seed: 1 });
    const two = harness({ databasePath: path, seed: 2 });
    const ada = await one.createGroup("Group One", "Ada");
    const bob = await one.joinGroup("Group One", "Bob");
    const games = `/api/groups/${ada.membership.group.id}/games`;

    const [a, b] = await Promise.all([one.call("POST", games, { token: ada.token! }), two.call("POST", games, { token: bob.token! })]);
    expect([a.status, b.status]).toEqual([201, 201]);
    const [ga, gb] = [GameSchema.parse(a.json), GameSchema.parse(b.json)];
    expect(gb.id).not.toBe(ga.id);
    if (ga.status !== "in_progress" || gb.status !== "in_progress") throw new Error("expected in progress");
    expect(gb.current).toEqual(ga.current);
    expect(await one.store.dealHistory(ada.membership.group.id as GroupId)).toHaveLength(5);
    one.store.close();
    two.store.close();
  });
});

describe("schema versions", () => {
  const version = (path: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
    db.close();
    return row.user_version;
  };

  /** A database from before versioning: games without game_day, one row on the old 0 to 1000 round scale. */
  function writeOldDatabase(path: string, userVersion = 0) {
    const db = new DatabaseSync(path);
    db.exec(`PRAGMA journal_mode = WAL; CREATE TABLE games (id TEXT PRIMARY KEY, score INTEGER);
      INSERT INTO games VALUES ('old-game', 4210); PRAGMA user_version = ${userVersion};`);
    db.close();
  }

  const oldGames = (path: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    const rows = db.prepare("SELECT id, score FROM games").all();
    db.close();
    return rows;
  };

  it("moves an older file aside, logs one line, and starts fresh", async () => {
    const path = tempDb();
    writeOldDatabase(path);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const h = harness({ databasePath: path });
    await h.createGroup("Group One", "Ada");
    h.store.close();

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toContain(`${path}.pre-daily.bak`);
    expect(oldGames(`${path}.pre-daily.bak`)).toEqual([{ id: "old-game", score: 4210 }]);
    expect(version(path)).toBe(5);
    expect(oldGames(path)).toEqual([]);

    openSqliteStore(path).close();
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("never overwrites an earlier backup", () => {
    const path = tempDb();
    writeFileSync(`${path}.pre-daily.bak`, "earlier backup");
    writeOldDatabase(path, 1);
    vi.spyOn(console, "log").mockImplementation(() => {});

    openSqliteStore(path).close();
    expect(readFileSync(`${path}.pre-daily.bak`, "utf8")).toBe("earlier backup");
    expect(oldGames(`${path}.pre-daily.1.bak`)).toEqual([{ id: "old-game", score: 4210 }]);
    expect(existsSync(`${path}.pre-daily.2.bak`)).toBe(false);
  });

  it("moves a file from before the state and county bonuses to its own backup, beside an older one", () => {
    const path = tempDb();
    writeFileSync(`${path}.pre-daily.bak`, "daily backup");
    writeOldDatabase(path, 2);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    openSqliteStore(path).close();
    expect(log.mock.calls[0]![0]).toContain(`${path}.pre-regions.bak`);
    expect(oldGames(`${path}.pre-regions.bak`)).toEqual([{ id: "old-game", score: 4210 }]);
    expect(readFileSync(`${path}.pre-daily.bak`, "utf8")).toBe("daily backup");
    expect(version(path)).toBe(5);

    writeOldDatabase(`${path}.second`, 2);
    writeFileSync(`${path}.second.pre-regions.bak`, "earlier");
    openSqliteStore(`${path}.second`).close();
    expect(readFileSync(`${path}.second.pre-regions.bak`, "utf8")).toBe("earlier");
    expect(oldGames(`${path}.second.pre-regions.1.bak`)).toEqual([{ id: "old-game", score: 4210 }]);
  });

  it("upgrades a file from before group deals in place, keeping its games, and deals from then on", async () => {
    const path = tempDb();
    const before = harness({ databasePath: path, env: MANY_GAMES });
    const ada = await before.createGroup("Group One", "Ada");
    const g = ada.membership.group.id;
    // 40 of the 44 fixture cities dealt to Ada on her own, in lap 0, the way games were dealt at version 3.
    for (let i = 0; i < 8; i++) await before.playGame(ada.token!, g, water);
    before.store.close();
    const db = new DatabaseSync(path);
    db.exec("DROP TABLE group_deals; DROP TABLE group_bonus_deals; DROP TABLE bonus_rounds; PRAGMA user_version = 3;");
    db.close();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const after = harness({ databasePath: path, env: MANY_GAMES, seed: 7 });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toContain("upgraded from schema version 3 to 5");
    expect(version(path)).toBe(5);
    expect(readdirSync(dirname(path)).some((f) => f.includes(".bak"))).toBe(false);
    const stats = await after.expectOk(StatsResponseSchema, 200, "GET", `/api/groups/${g}/stats/me`, { token: ada.token! });
    expect(stats.games).toBe(8);

    // The group has no deals yet, so its first deal overlaps Ada's old cities: her rounds move to the next lap.
    after.advance(DAY_MS);
    const bob = await after.joinGroup("Group One", "Bob");
    const adas = (await after.playGame(ada.token!, g, water)).targets;
    expect((await after.playGame(bob.token!, g, water)).targets).toEqual(adas);
    after.store.close();
  });

  it("refuses a file from a newer server and leaves it in place", () => {
    const path = tempDb();
    writeOldDatabase(path, 99);
    expect(() => openSqliteStore(path)).toThrow(/newer/);
    expect(oldGames(path)).toEqual([{ id: "old-game", score: 4210 }]);
    expect(existsSync(`${path}.pre-daily.bak`)).toBe(false);
  });
});
