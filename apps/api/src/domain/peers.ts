import type { PeerScore, PeerScoresResponse } from "@maptap/shared";
import type { PlayedRound } from "./game.ts";

/** Another member's guessed round on the same city and game day as round `index` of the caller's game. */
export interface PeerRound extends PeerScore {
  index: number;
  guessedAt: string;
}

/** Best first: score, then distance, then name. */
const byScore = (a: PeerScore, b: PeerScore) =>
  b.score - a.score || a.distanceKm - b.distanceKm || a.displayName.localeCompare(b.displayName);

/**
 * One entry per round the caller has guessed, in round order, with each other member once (their first guess at the
 * city that day), best first. Rows for a round the caller has not guessed are dropped here too, whatever the store sent:
 * the caller must place their own pin before they learn how close anyone else got.
 */
export function peerScores(
  gameId: string,
  guessed: readonly (PlayedRound & { city: string })[],
  rows: readonly PeerRound[],
): PeerScoresResponse {
  return {
    gameId,
    rounds: [...guessed]
      .sort((a, b) => a.index - b.index)
      .map((round) => {
        const first = new Map<string, PeerRound>();
        for (const row of rows) {
          if (row.index !== round.index) continue;
          const seen = first.get(row.memberId);
          if (!seen || row.guessedAt < seen.guessedAt) first.set(row.memberId, row);
        }
        const scores = [...first.values()]
          .map(
            (r): PeerScore => ({
              memberId: r.memberId,
              displayName: r.displayName,
              distanceKm: r.distanceKm,
              distanceScore: r.distanceScore,
              countryBonus: r.countryBonus,
              stateBonus: r.stateBonus,
              countyBonus: r.countyBonus,
              score: r.score,
            }),
          )
          .sort(byScore);
        return { index: round.index, city: round.city, scores };
      }),
  };
}
