import { useEffect, type CSSProperties } from "react";
import { MAX_GAME_SCORE, MAX_ROUND_SCORE, type Membership, type StatsResponse } from "@maptap/shared";
import { heatColor } from "../theme/heat.ts";
import { useGlobe } from "./AppShell.tsx";
import { formatInt, formatKm, formatPercent } from "./format.ts";
import { rankRegions, type Region } from "./regions.ts";
import { ScoreChart } from "./ScoreChart.tsx";
import { api, useAsync } from "./store.ts";

export function Stats({ membership }: { membership: Membership }) {
  const stats = useAsync(() => api.myStats(membership.group.id), [membership.group.id]);
  const { globe } = useGlobe();
  const data = stats.data;

  // The globe is the hero here: heat dots replace the game's pin and result while this tab is open.
  useEffect(() => {
    if (!globe) return;
    globe.showResult(null);
    globe.setPin(null);
    globe.showHeat(
      data?.byCountry.map((c) => ({
        lat: c.center.lat,
        lng: c.center.lng,
        value: c.avgScore / MAX_ROUND_SCORE,
        label: `${c.countryName}: ${formatInt(c.avgScore)} points on average, ${c.rounds} ${c.rounds === 1 ? "round" : "rounds"}`,
      })) ?? null,
    );
    return () => globe.showHeat(null);
  }, [data, globe]);

  return (
    <section className="sheet tab-sheet stats-sheet" aria-labelledby="stats-title">
      <header className="sheet-head">
        <h2 id="stats-title" className="sheet-title">
          Your stats
        </h2>
        <p className="sheet-sub">
          As {membership.displayName} in {membership.group.name}
        </p>
      </header>
      {stats.status === "error" && (
        <div className="hint-row">
          <p className="field-error">{stats.message}</p>
          <button className="button secondary" onClick={stats.reload}>
            Try again
          </button>
        </div>
      )}
      {data && data.games === 0 && <p className="empty">Finish a game to see how you do around the world.</p>}
      {data && data.games > 0 && <StatsBody stats={data} />}
    </section>
  );
}

function StatsBody({ stats }: { stats: StatsResponse }) {
  const { strongest, weakest } = rankRegions(stats);
  return (
    <>
      <RegionList title="Strongest regions" regions={strongest} empty="Play a few more games to find your strong places." />
      <RegionList title="Needs work" regions={weakest} empty="Nothing stands out as weak yet." />
      <h3 className="section-title">Score over time</h3>
      <ScoreChart timeline={stats.timeline} />
      <div className="headline-lines">
        <p>
          <strong>{formatInt(stats.games)}</strong> {stats.games === 1 ? "game" : "games"} played, best game{" "}
          <strong>{formatInt(stats.bestGame)}</strong> of {formatInt(MAX_GAME_SCORE)}.
        </p>
        <p>
          Your pin lands <strong>{formatKm(stats.avgDistanceKm)}</strong> from the city on average.
        </p>
        <p>
          You land in the right country <strong>{formatPercent(stats.countryHitRate)}</strong> of the time.
        </p>
      </div>
    </>
  );
}

function RegionList({ title, regions, empty }: { title: string; regions: Region[]; empty: string }) {
  return (
    <>
      <h3 className="section-title">{title}</h3>
      {regions.length === 0 ? (
        <p className="empty small">{empty}</p>
      ) : (
        <ul className="rows region-rows">
          {regions.map((r) => (
            <li key={`${r.kind}-${r.key}`} className="row">
              <span className="row-main">
                <span className="row-name">{r.name}</span>
                <span className="row-sub">
                  {r.rounds} {r.rounds === 1 ? "round" : "rounds"}, {formatKm(r.avgDistanceKm)} off, right country{" "}
                  {formatPercent(r.countryHitRate)}
                </span>
              </span>
              <span className="row-value" style={{ "--dot": heatDot(r.avgScore) } as CSSProperties}>
                {formatInt(r.avgScore)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const heatDot = (avgScore: number) => heatColor(avgScore / MAX_ROUND_SCORE);
