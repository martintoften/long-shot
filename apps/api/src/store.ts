import type { Group } from "@maptap/shared";
import type { LeaderboardRow, StatsGame, StatsRound } from "./domain/aggregates.ts";
import type { Outcome, PlayedRound, Round } from "./domain/game.ts";
import type { GameDay } from "./domain/game-day.ts";
import type { AccountId, GameId, GroupId, MembershipId, TokenHash } from "./domain/ids.ts";
import type { RoundHistoryEntry } from "./domain/picker.ts";

/** Group names and display names are unique under this key. Every Store implementation uses it. */
export const nameKey = (name: string): string => name.normalize("NFC").toLowerCase();

export type Role = "admin" | "member";

export interface MemberRecord {
  id: MembershipId;
  accountId: AccountId;
  group: { id: GroupId; name: string };
  displayName: string;
  role: Role;
  createdAt: string;
}

/** Who a create or join is for: the bearer's account, or a new one created in the same transaction. */
export type AccountRef =
  | { kind: "existing"; id: AccountId }
  | { kind: "new"; id: AccountId; tokenHash: TokenHash; createdAt: string };

export interface NewMembership {
  id: MembershipId;
  displayName: string;
  createdAt: string;
}

export interface StoredGame {
  id: GameId;
  finishedAt: string | null;
  rounds: readonly (Round & { outcome: Outcome | null })[];
}

/**
 * Persistence as the app needs it. All methods are async so a networked database can implement the same contract.
 * Multi-step writes are atomic. Conflicts come back as values, never as thrown driver errors.
 */
export interface Store {
  accountByTokenHash(hash: TokenHash): Promise<AccountId | null>;
  memberships(accountId: AccountId): Promise<MemberRecord[]>;
  membership(accountId: AccountId, groupId: GroupId): Promise<MemberRecord | null>;

  groupPasswordHash(name: string): Promise<{ groupId: GroupId; passwordHash: string } | null>;
  /** Creates the group and its admin membership, and the account when `account.kind` is "new". */
  createGroup(input: {
    group: { id: GroupId; name: string; passwordHash: string; createdAt: string };
    account: AccountRef;
    admin: NewMembership;
  }): Promise<"ok" | "group_name_taken">;
  joinGroup(input: {
    groupId: GroupId;
    account: AccountRef;
    member: NewMembership;
  }): Promise<"ok" | "already_member" | "name_taken">;
  updateGroup(groupId: GroupId, patch: { name?: string; passwordHash?: string }): Promise<Group | "group_name_taken">;

  currentGame(memberId: MembershipId): Promise<StoredGame | null>;
  game(memberId: MembershipId, gameId: GameId): Promise<StoredGame | null>;
  /** Every round ever assigned to the membership, for the picker. */
  roundHistory(memberId: MembershipId): Promise<RoundHistoryEntry[]>;
  /** Games the membership started on `day`, finished or not. */
  countGames(memberId: MembershipId, day: GameDay): Promise<number>;
  /** The most recently finished game among those started on `day`. */
  lastFinishedGame(memberId: MembershipId, day: GameDay): Promise<StoredGame | null>;
  /**
   * Idempotent: when the membership already has a game in progress, returns that one with `created: false`,
   * whatever day it was started. Otherwise creates a game on `gameDay` unless `dailyLimit` games already started that day.
   * Both checks and the insert are one atomic step.
   */
  createGame(input: {
    memberId: MembershipId;
    id: GameId;
    lap: number;
    rounds: readonly Round[];
    createdAt: string;
    gameDay: GameDay;
    dailyLimit: number;
  }): Promise<{ created: boolean; game: StoredGame } | "already_played_today">;
  /** Compare-and-set on the round still being unplayed. false means another request scored it first. */
  recordGuess(input: {
    gameId: GameId;
    round: PlayedRound;
    guessedAt: string;
    finished: { finishedAt: string; score: number } | null;
  }): Promise<boolean>;

  /** Finished games of the group, grouped per membership. `since` is an ISO time or null for all time. */
  leaderboard(groupId: GroupId, since: string | null): Promise<LeaderboardRow[]>;
  /** Guessed rounds and finished games (oldest first) of one membership. */
  playerHistory(memberId: MembershipId): Promise<{ rounds: StatsRound[]; games: StatsGame[] }>;
}
