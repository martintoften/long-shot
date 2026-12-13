import type { z } from "zod";
import {
  ApiErrorSchema,
  EnterGroupResponseSchema,
  GameSchema,
  GroupSchema,
  GuessResponseSchema,
  LeaderboardResponseSchema,
  MeResponseSchema,
  StatsResponseSchema,
  TodayResponseSchema,
  type ApiErrorCode,
  type CreateGroupRequest,
  type GuessRequest,
  type JoinGroupRequest,
  type LeaderboardQuery,
  type UpdateGroupRequest,
} from "@maptap/shared";

/** Every failed call surfaces as this. `network` and `bad_response` are client-side codes for failures the server never described. */
export class ApiRequestError extends Error {
  readonly code: ApiErrorCode | "network" | "bad_response";
  readonly status: number;

  constructor(code: ApiRequestError["code"], status: number, message: string) {
    super(message);
    this.name = "ApiRequestError";
    this.code = code;
    this.status = status;
  }
}

export interface ApiClientOptions {
  /** Read on every call, so a token stored mid-session is used at once. */
  getToken: () => string | null;
  /** A stored token was rejected (401 unauthorized). The session should end. */
  onUnauthorized: () => void;
  fetch?: typeof fetch;
}

type Method = "GET" | "POST" | "PATCH";

export function createApiClient({ getToken, onUnauthorized, fetch: fetchImpl = fetch }: ApiClientOptions) {
  async function call<S extends z.ZodType>(schema: S, method: Method, path: string, body?: unknown): Promise<z.infer<S>> {
    const token = getToken();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    let response: Response;
    try {
      response = await fetchImpl(`/api${path}`, { method, headers, body: body === undefined ? null : JSON.stringify(body) });
    } catch {
      throw new ApiRequestError("network", 0, "Could not reach the server. Check your connection and try again.");
    }
    const json: unknown = await response.json().catch(() => undefined);

    if (!response.ok) {
      const parsed = ApiErrorSchema.safeParse(json);
      if (!parsed.success) throw new ApiRequestError("bad_response", response.status, `Unexpected ${response.status} from the server.`);
      const { code, message } = parsed.data.error;
      if (code === "unauthorized" && token) onUnauthorized();
      throw new ApiRequestError(code, response.status, message);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new ApiRequestError("bad_response", response.status, `Unexpected response from ${method} ${path}.`);
    return parsed.data;
  }

  const group = (groupId: string) => `/groups/${encodeURIComponent(groupId)}`;

  return {
    createGroup: (req: CreateGroupRequest) => call(EnterGroupResponseSchema, "POST", "/groups", req),
    joinGroup: (req: JoinGroupRequest) => call(EnterGroupResponseSchema, "POST", "/groups/join", req),
    me: () => call(MeResponseSchema, "GET", "/me"),
    updateGroup: (groupId: string, req: UpdateGroupRequest) => call(GroupSchema, "PATCH", group(groupId), req),
    /** Starts today's game, or answers with the one in progress. 409 already_played_today when today's limit is used. */
    startGame: (groupId: string) => call(GameSchema, "POST", `${group(groupId)}/games`),
    /** What Play opens on: today's game is available, in progress, or played (with when the next one opens). */
    today: (groupId: string) => call(TodayResponseSchema, "GET", `${group(groupId)}/today`),
    guess: (groupId: string, gameId: string, req: GuessRequest) =>
      call(GuessResponseSchema, "POST", `${group(groupId)}/games/${encodeURIComponent(gameId)}/guesses`, req),
    leaderboard: (groupId: string, query: LeaderboardQuery) =>
      call(LeaderboardResponseSchema, "GET", `${group(groupId)}/leaderboard?${new URLSearchParams(query)}`),
    myStats: (groupId: string) => call(StatsResponseSchema, "GET", `${group(groupId)}/stats/me`),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
