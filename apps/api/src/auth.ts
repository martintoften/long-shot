import { TOKEN_PATTERN } from "@maptap/shared";
import type { AccountId, TokenHash } from "./domain/ids.ts";
import type { Store } from "./store.ts";

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** `mt_` + 32 random bytes as base64url (43 chars). Returned once to the client, never stored or logged. */
export function generateToken(): string {
  return `mt_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
}

export async function hashToken(token: string): Promise<TokenHash> {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(token))) as TokenHash;
}

/** What an Authorization header says, before any lookup. */
export type Bearer = { kind: "none" } | { kind: "malformed" } | { kind: "token"; token: string };

export function parseBearer(header: string | undefined): Bearer {
  if (header === undefined) return { kind: "none" };
  const match = /^Bearer (\S+)$/.exec(header.trim());
  const token = match?.[1];
  return token !== undefined && TOKEN_PATTERN.test(token) ? { kind: "token", token } : { kind: "malformed" };
}

export type Caller = { kind: "anonymous" } | { kind: "invalid" } | { kind: "account"; id: AccountId };

/** No header is anonymous. A malformed header or an unknown token is invalid, never silently anonymous. */
export async function resolveCaller(store: Store, header: string | undefined): Promise<Caller> {
  const bearer = parseBearer(header);
  if (bearer.kind === "none") return { kind: "anonymous" };
  if (bearer.kind === "malformed") return { kind: "invalid" };
  const id = await store.accountByTokenHash(await hashToken(bearer.token));
  return id ? { kind: "account", id } : { kind: "invalid" };
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/** Constant-time string compare: both sides are hashed to the same length first, then compared without early exit. */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", encoder.encode(s))));
  return equalBytes(new Uint8Array(ha!), new Uint8Array(hb!));
}

const PBKDF2_PREFIX = "pbkdf2-sha256";

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}

/** `pbkdf2-sha256$<iterations>$<salt>$<hash>`. The iteration count travels with the hash so it can be raised later. */
export async function hashPassword(password: string, iterations: number): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return [PBKDF2_PREFIX, iterations, base64url(salt), base64url(await pbkdf2(password, salt, iterations))].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [prefix, iterations, salt, hash] = stored.split("$");
  if (prefix !== PBKDF2_PREFIX || !iterations || salt === undefined || hash === undefined) {
    throw new Error("unrecognised password hash format");
  }
  return equalBytes(await pbkdf2(password, fromBase64url(salt), Number(iterations)), fromBase64url(hash));
}

/** Verifying against this costs the same as a real hash, so an unknown group answers as slowly as a wrong password. */
export const decoyPasswordHash = (iterations: number) =>
  [PBKDF2_PREFIX, iterations, base64url(new Uint8Array(16)), base64url(new Uint8Array(32))].join("$");
