import { useState } from "react";
import { LEADERBOARD_PERIODS, LEADERBOARD_SORTS, type LeaderboardEntry, type LeaderboardQuery, type Membership } from "@maptap/shared";
import { CITIES_PER_GAME, formatInt } from "./format.ts";
import { Segmented } from "./Segmented.tsx";
import { api, useAsync } from "./store.ts";

type Sort = LeaderboardQuery["sort"];

const SORTS: Record<Sort, { label: string; value: (e: LeaderboardEntry) => number; short: string }> = {
  best: { label: "Best game", short: "best", value: (e) => e.bestGame },
  avg: { label: "Average", short: "avg", value: (e) => e.avgGame },
  total: { label: "Total", short: "total", value: (e) => e.totalScore },
};
const PERIODS: Record<LeaderboardQuery["period"], string> = { all: "All time", week: "This week" };

export function Board({ membership }: { membership: Membership }) {
  const [query, setQuery] = useState<LeaderboardQuery>({ period: "all", sort: "best" });
  const board = useAsync(() => api.leaderboard(membership.group.id, query), [membership.group.id, query.period, query.sort]);
  const entries = board.data?.entries ?? [];
  const sort = SORTS[query.sort];
  const others = LEADERBOARD_SORTS.filter((s) => s !== query.sort);

  return (
    <section className="sheet tab-sheet" aria-labelledby="board-title">
      <header className="sheet-head">
        <h2 id="board-title" className="sheet-title">
          {membership.group.name}
        </h2>
        <p className="sheet-sub">Board</p>
      </header>
      <div className="controls">
        <Segmented
          label="Period"
          options={LEADERBOARD_PERIODS.map((p) => ({ value: p, label: PERIODS[p] }))}
          value={query.period}
          onChange={(period) => setQuery((q) => ({ ...q, period }))}
        />
        <Segmented
          label="Sort by"
          options={LEADERBOARD_SORTS.map((s) => ({ value: s, label: SORTS[s].label }))}
          value={query.sort}
          onChange={(s) => setQuery((q) => ({ ...q, sort: s }))}
        />
      </div>

      {board.status === "error" && (
        <div className="hint-row">
          <p className="field-error">{board.message}</p>
          <button className="button secondary" onClick={board.reload}>
            Try again
          </button>
        </div>
      )}
      {board.status === "ready" && entries.length === 0 && (
        <p className="empty">
          {query.period === "week" ? "No finished games this week." : "No finished games yet."} Play {CITIES_PER_GAME} cities to get on the board.
        </p>
      )}
      <ol className="rows board-rows" aria-busy={board.status === "loading"}>
        {entries.map((e) => (
          <li key={e.memberId} className="row" aria-current={e.memberId === membership.id ? "true" : undefined}>
            <span className="row-rank">{e.rank}</span>
            <span className="row-main">
              <span className="row-name">
                {e.displayName}
                {e.memberId === membership.id && <span className="sr-only"> (you)</span>}
              </span>
              <span className="row-sub">
                {others.map((s) => `${formatInt(SORTS[s].value(e))} ${SORTS[s].short}`).join(", ")}, {e.games}{" "}
                {e.games === 1 ? "game" : "games"}
              </span>
              {e.bonusRounds > 0 && (
                <span className="row-sub row-bonus">
                  Bonus {formatInt(e.bonusTotal)} in {e.bonusRounds} {e.bonusRounds === 1 ? "round" : "rounds"}
                </span>
              )}
            </span>
            <span className="row-value">{formatInt(sort.value(e))}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
