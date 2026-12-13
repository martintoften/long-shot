import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { GameSchema, GuessResponseSchema, TodayResponseSchema } from "@maptap/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GameDay } from "./domain/game-day.ts";
import type { MembershipId } from "./domain/ids.ts";
import { cityByPrompt } from "./testing/fixtures.ts";
import { harness, near, perfect, water } from "./testing/harness.ts";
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
    expect(version(path)).toBe(3);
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
    expect(version(path)).toBe(3);

    writeOldDatabase(`${path}.second`, 2);
    writeFileSync(`${path}.second.pre-regions.bak`, "earlier");
    openSqliteStore(`${path}.second`).close();
    expect(readFileSync(`${path}.second.pre-regions.bak`, "utf8")).toBe("earlier");
    expect(oldGames(`${path}.second.pre-regions.1.bak`)).toEqual([{ id: "old-game", score: 4210 }]);
  });

  it("refuses a file from a newer server and leaves it in place", () => {
    const path = tempDb();
    writeOldDatabase(path, 99);
    expect(() => openSqliteStore(path)).toThrow(/newer/);
    expect(oldGames(path)).toEqual([{ id: "old-game", score: 4210 }]);
    expect(existsSync(`${path}.pre-daily.bak`)).toBe(false);
  });
});
