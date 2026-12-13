import type { Group } from "@maptap/shared";
import type { LeaderboardRow, StatsGame, StatsRound } from "./domain/aggregates.ts";
import type { Outcome, PlayedRound, Round } from "./domain/game.ts";
import type { GameDay } from "./domain/game-day.ts";
import type { PeerRound } from "./domain/peers.ts";
import type { BonusHistoryEntry, BonusOutcome, BonusPeerRound } from "./domain/bonus.ts";
import type { AccountId, BonusRoundId, GameId, GroupId, MembershipId, TokenHash } from "./domain/ids.ts";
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

/** One bonus round of a membership: the place it was dealt, and once guessed, the outcome. */
export interface StoredBonusRound {
  id: BonusRoundId;
  gameDay: GameDay;
  /** Which of the membership's bonus rounds of `gameDay`, from 0. Also the group's bonus deal it came from. */
  index: number;
  placeId: number;
  outcome: BonusOutcome | null;
  guessedAt: string | null;
}

/** Bonus points per membership, for the leaderboard's bonus column. */
export interface BonusLeaderboardRow {
  memberId: MembershipId;
  rounds: number;
  total: number;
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
  /** Every round ever assigned to the membership, for its own lap bookkeeping. */
  roundHistory(memberId: MembershipId): Promise<RoundHistoryEntry[]>;
  /** Every city ever dealt to the group, for the picker. */
  dealHistory(groupId: GroupId): Promise<RoundHistoryEntry[]>;
  /** The cities dealt to the group for game `seq` (0 based) of `day`, in round order, or null when none are dealt yet. */
  deal(groupId: GroupId, day: GameDay, seq: number): Promise<number[] | null>;
  /**
   * Insert or read: stores `cityIds` as the group's game `seq` of `day` unless a deal is already there,
   * and returns whichever deal is stored. Two members dealing at the same moment both get the first one written.
   * "stale" when another deal took one of `cityIds` in `lap` since the caller read `dealHistory`; nothing is written.
   */
  claimDeal(input: {
    groupId: GroupId;
    day: GameDay;
    seq: number;
    lap: number;
    cityIds: readonly number[];
  }): Promise<number[] | "stale">;
  /** Games the membership started on `day`, finished or not. */
  countGames(memberId: MembershipId, day: GameDay): Promise<number>;
  /** The most recently finished game among those started on `day`. */
  lastFinishedGame(memberId: MembershipId, day: GameDay): Promise<StoredGame | null>;
  /**
   * Idempotent: when the membership already has a game in progress, returns that one with `created: false`,
   * whatever day it was started. Otherwise creates a game on `gameDay` unless `dailyLimit` games already started that day.
   * `seq` is the number of games the caller saw started that day, the deal the rounds come from. When another game
   * was started since, returns "stale" and nothing is written. All checks and the insert are one atomic step.
   */
  createGame(input: {
    memberId: MembershipId;
    id: GameId;
    lap: number;
    rounds: readonly Round[];
    createdAt: string;
    gameDay: GameDay;
    seq: number;
    dailyLimit: number;
  }): Promise<{ created: boolean; game: StoredGame } | "already_played_today" | "stale">;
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
  /**
   * For each round of the membership's game `gameId` that it has guessed: the guessed rounds of every other member of
   * the same group on the same city, in games started on the same game day. Empty when the game is not the membership's.
   * Read only.
   */
  peerRounds(memberId: MembershipId, gameId: GameId): Promise<PeerRound[]>;

  // ---- the bonus round: same dealing and daily limit as games, in their own tables ----

  /** Every place ever dealt to the group as a bonus, for the picker. */
  bonusDealHistory(groupId: GroupId): Promise<BonusHistoryEntry[]>;
  /** The place dealt to the group as bonus round `index` of `day`, or null when none is dealt yet. */
  bonusDeal(groupId: GroupId, day: GameDay, index: number): Promise<number | null>;
  /**
   * Insert or read, like `claimDeal`: stores `placeId` as the group's bonus round `index` of `day` unless one is stored,
   * and returns the stored one. "stale" when another deal took `placeId` in `lap` since the caller read the history.
   */
  claimBonusDeal(input: { groupId: GroupId; day: GameDay; index: number; lap: number; placeId: number }): Promise<number | "stale">;
  /** The membership's unguessed bonus round, whatever day it began. */
  currentBonusRound(memberId: MembershipId): Promise<StoredBonusRound | null>;
  bonusRound(memberId: MembershipId, roundId: BonusRoundId): Promise<StoredBonusRound | null>;
  /** The membership's bonus rounds of `day`, guessed or not, by index. */
  bonusRoundsOn(memberId: MembershipId, day: GameDay): Promise<StoredBonusRound[]>;
  /**
   * Idempotent like `createGame`: a round in progress is returned with `created: false`. Otherwise inserts round `index`
   * of `day` unless `dailyLimit` rounds already began that day ("limit"), or a round began since the caller counted
   * ("stale", nothing written). One atomic step.
   */
  createBonusRound(input: {
    memberId: MembershipId;
    id: BonusRoundId;
    day: GameDay;
    index: number;
    placeId: number;
    createdAt: string;
    dailyLimit: number;
  }): Promise<{ created: boolean; round: StoredBonusRound } | "limit" | "stale">;
  /** Compare-and-set on the round still being unguessed. false means another request scored it first. */
  recordBonusGuess(input: { roundId: BonusRoundId; outcome: BonusOutcome; guessedAt: string }): Promise<boolean>;
  /**
   * The other members' guessed bonus rounds on the same place and game day as the membership's round `roundId`, only
   * when that round is the membership's and already guessed. Read only.
   */
  bonusPeerRounds(memberId: MembershipId, roundId: BonusRoundId): Promise<BonusPeerRound[]>;
  /** Guessed bonus rounds of the group per membership, guessed at or after `since` (ISO) or all time when null. */
  bonusLeaderboard(groupId: GroupId, since: string | null): Promise<BonusLeaderboardRow[]>;
}
