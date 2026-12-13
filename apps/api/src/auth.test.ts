import { createHash } from "node:crypto";
import { TOKEN_PATTERN } from "@maptap/shared";
import { describe, expect, it } from "vitest";
import { decoyPasswordHash, generateToken, hashPassword, hashToken, parseBearer, safeEqual, verifyPassword } from "./auth.ts";
import { parseConfig } from "./config.ts";

describe("tokens", () => {
  it("are mt_ plus 43 base64url chars, unique, and hash to hex SHA-256", async () => {
    const tokens = Array.from({ length: 200 }, generateToken);
    for (const t of tokens) expect(t).toMatch(TOKEN_PATTERN);
    expect(new Set(tokens).size).toBe(200);
    expect(await hashToken(tokens[0]!)).toBe(createHash("sha256").update(tokens[0]!).digest("hex"));
  });

  it("parse from the Authorization header only in the Bearer form", () => {
    const token = generateToken();
    expect(parseBearer(undefined)).toEqual({ kind: "none" });
    expect(parseBearer(`Bearer ${token}`)).toEqual({ kind: "token", token });
    expect(parseBearer(`Basic ${token}`)).toEqual({ kind: "malformed" });
    expect(parseBearer(`Bearer ${token}x`)).toEqual({ kind: "malformed" });
    expect(parseBearer("Bearer")).toEqual({ kind: "malformed" });
  });
});

describe("passwords", () => {
  it("verify against their own salted hash only", async () => {
    const a = await hashPassword("hunter22", 1000);
    const b = await hashPassword("hunter22", 1000);
    expect(a).not.toBe(b);
    expect(await verifyPassword("hunter22", a)).toBe(true);
    expect(await verifyPassword("hunter23", a)).toBe(false);
    expect(await verifyPassword("hunter22", decoyPasswordHash(1000))).toBe(false);
  });

  it("compare plain strings by value", async () => {
    expect(await safeEqual("abc", "abc")).toBe(true);
    expect(await safeEqual("abc", "abd")).toBe(false);
    expect(await safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("config", () => {
  it("defaults everything and treats an empty creation password as unset", () => {
    expect(parseConfig({})).toMatchObject({ groupCreationPassword: null, databasePath: "./data/maptap.sqlite", port: 8787 });
    expect(parseConfig({ GROUP_CREATION_PASSWORD: "", PORT: "9000" })).toMatchObject({ groupCreationPassword: null, port: 9000 });
    expect(parseConfig({ GROUP_CREATION_PASSWORD: "x" }).groupCreationPassword).toBe("x");
    expect(() => parseConfig({ PORT: "nope" })).toThrow(/PORT/);
  });
});
