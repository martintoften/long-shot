import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { MAX_GAME_SCORE, MAX_ROUND_SCORE, SCORING, type Game, type Membership, type PeerScore, type RoundResult } from "@maptap/shared";
import { ApiRequestError } from "../api/client.ts";
import { heatColor, isCloseRound } from "../theme/heat.ts";
import { useGlobe } from "./AppShell.tsx";
import { BonusCall, BonusPlay } from "./BonusRound.tsx";
import { BONUS_MAX, BONUS_TIERS, bonusLabel, earnedText, legendText, pinPlace, placeSentence, roundBreakdown, type BonusPart } from "./bonus-tiers.ts";
import { countdown, recheckDelayMs } from "./countdown.ts";
import { capitalize, CITIES_PER_GAME, formatInt, formatKm, ordinal } from "./format.ts";
import { peerHeadline, peerLabel, scoresFor } from "./peer-scores.ts";
import { initialPlayState, playReducer, type Finished } from "./play-state.ts";
import { navigate } from "./router.ts";
import { api, errorMessage, useAsync } from "./store.ts";
import { useCountUp } from "./motion.ts";

/** Guess errors that mean another device moved this game on. The answer is to ask the server about today again. */
const ANSWERED_ELSEWHERE = new Set(["stale_round", "game_finished"]);
const CONFLICT_LINE = "This round was already answered on another device.";

const TIER_WORDS = BONUS_TIERS.map((t) => t.label.toLowerCase());
const RULES_LINE =
  `${capitalize(CITIES_PER_GAME)} cities, one game a day. Up to ${formatInt(MAX_ROUND_SCORE)} points a city: ` +
  `${formatInt(SCORING.distanceMax)} for distance, ${formatInt(BONUS_MAX)} for ${TIER_WORDS.slice(0, -1).join(", ")} and ${TIER_WORDS.at(-1)!}. ` +
  `${formatInt(MAX_GAME_SCORE)} a game. Then a bonus round: one place in Norway.`;
const START_LABEL = `Play today's ${CITIES_PER_GAME} cities`;

export function Play({ membership, active, notice }: { membership: Membership; active: boolean; notice: ReactNode }) {
  const groupId = membership.group.id;
  const [state, dispatch] = useReducer(playReducer, initialPlayState);
  const { screen, conflict } = state;
  const { globe, setSelect } = useGlobe();
  // The bonus round takes over the screen from today's finished game, and hands it back when done.
  const [bonusOpen, setBonusOpen] = useState(false);
  const openBonus = useCallback(() => setBonusOpen(true), []);
  const closeBonus = useCallback(() => setBonusOpen(false), []);

  // Play is keyed by group in AppShell, so a group switch mounts a fresh Play that asks about its own today.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const loadToday = useCallback(() => {
    api.today(groupId).then(
      (response) => mounted.current && dispatch({ type: "today", response }),
      (e: unknown) => mounted.current && dispatch({ type: "today_failed", message: errorMessage(e) }),
    );
  }, [groupId]);

  useEffect(() => {
    if (screen.kind === "loading") loadToday();
  }, [screen.kind, loadToday]);

  // Leaving Play closes the summary. Coming back asks again, so a day that rolled over meanwhile offers the new game.
  const kindRef = useRef(screen.kind);
  kindRef.current = screen.kind;
  const wasActive = useRef(active);
  useEffect(() => {
    if (active === wasActive.current) return;
    wasActive.current = active;
    if (!active) dispatch({ type: "settle" });
    else if (kindRef.current === "played" || kindRef.current === "available") loadToday();
  }, [active, loadToday]);

  // When the next game day starts, ask the server. Each answer is a new screen object, so this reschedules itself.
  useEffect(() => {
    if ((screen.kind !== "played" && screen.kind !== "summary") || !screen.nextAt) return;
    const timer = setTimeout(() => {
      dispatch({ type: "settle" });
      loadToday();
    }, recheckDelayMs(Date.now(), screen.nextAt));
    return () => clearTimeout(timer);
  }, [screen, loadToday]);

  // The summary asks once when the next game opens, so it can say so too.
  const summaryGameId = screen.kind === "summary" && !screen.nextAt ? screen.game.id : null;
  useEffect(() => {
    if (summaryGameId) loadToday();
  }, [summaryGameId, loadToday]);

  // The globe shows what this screen needs whenever Play is the visible tab.
  useEffect(() => {
    if (!active || !globe || bonusOpen) return;
    if (screen.kind === "result") {
      globe.showResult({ truth: screen.result.truth, guess: screen.result.guess });
    } else {
      globe.showResult(null);
      globe.setPin(screen.kind === "guessing" ? screen.pin : null);
    }
  }, [active, screen, globe, bonusOpen]);

  const canHold = active && !bonusOpen && screen.kind === "guessing" && !screen.locking;
  useEffect(() => {
    if (!canHold) return;
    setSelect((pin) => dispatch({ type: "pin", pin }));
    return () => setSelect(null);
  }, [canHold, setSelect]);

  async function start() {
    if (screen.kind !== "available" || screen.starting) return;
    dispatch({ type: "start" });
    try {
      dispatch({ type: "started", game: await api.startGame(groupId) });
    } catch (e) {
      // Another device used today's game first. Today now says played.
      if (e instanceof ApiRequestError && e.code === "already_played_today") loadToday();
      else dispatch({ type: "start_failed", message: errorMessage(e) });
    }
  }

  async function lockIn() {
    if (screen.kind !== "guessing" || !screen.pin) return;
    dispatch({ type: "lock" });
    try {
      const response = await api.guess(groupId, screen.game.id, { roundIndex: screen.game.current.index, guess: screen.pin });
      dispatch({ type: "guessed", response });
    } catch (e) {
      if (e instanceof ApiRequestError && ANSWERED_ELSEWHERE.has(e.code)) {
        dispatch({ type: "conflict" });
        loadToday();
      } else if (e instanceof ApiRequestError && e.code === "not_found") {
        loadToday();
      } else {
        dispatch({ type: "lock_failed", message: errorMessage(e) });
      }
    }
  }

  function next() {
    if (screen.kind !== "result") return;
    const { truth } = screen.result;
    // Close the sheet first: on phones the globe area grows back, and the pull-back must fit the whole globe in it.
    flushSync(() => dispatch({ type: "next" }));
    // Pull back from the close-up so the next city is not hinted by where the camera sits.
    globe?.flyTo(truth, { altitude: "fit", ms: 900 });
  }

  const game = screen.kind === "guessing" || screen.kind === "result" || screen.kind === "summary" || screen.kind === "played" ? screen.game : null;
  const prompt = screen.kind === "guessing" ? screen.game.current : screen.kind === "result" ? screen.result : null;

  if (bonusOpen) {
    return (
      <div className="play" hidden={!active} data-play="bonus">
        <BonusPlay membership={membership} active={active} onClose={closeBonus} />
        {notice}
      </div>
    );
  }

  return (
    <div className="play" hidden={!active} data-play={screen.kind}>
      <header className="hud">
        <div className="hud-city">
          {prompt && (
            <>
              <h1 className="city">{prompt.city}</h1>
              <p className="country">{prompt.country}</p>
            </>
          )}
          {screen.kind === "available" && (
            <>
              <h1 className="city">{membership.group.name}</h1>
              <p className="country">Today's cities are ready</p>
            </>
          )}
        </div>
        {game && (
          <div className="hud-score">
            <RoundMarkers game={game} current={screen.kind === "guessing" ? screen.game.current.index : null} />
            <p className="running-score" aria-label={`Score ${formatInt(game.score)} of ${formatInt(MAX_GAME_SCORE)}`}>
              {formatInt(game.score)}
            </p>
            <p className="hud-group">{membership.group.name}</p>
          </div>
        )}
      </header>
      {notice}

      <p className="sr-only" aria-live="polite">
        {screen.kind === "result" ? `${resultSentence(screen.result)} ${legendText(screen.result)}` : ""}
      </p>

      <div className="play-bottom">
        {conflict && screen.kind === "guessing" && (
          <p className="hint play-note" role="status">
            {CONFLICT_LINE}
          </p>
        )}
        {screen.kind === "loading" && <p className="hint">Opening today's game</p>}
        {screen.kind === "failed" && (
          <div className="hint-row">
            <p className="hint">{screen.message}</p>
            <button className="button secondary" onClick={() => dispatch({ type: "retry" })}>
              Try again
            </button>
          </div>
        )}
        {screen.kind === "available" && (
          <div className="start">
            <p className="start-rules">{RULES_LINE}</p>
            <button className="button primary wide" onClick={start} disabled={screen.starting}>
              {START_LABEL}
            </button>
            {screen.error && <p className="field-error">{screen.error}</p>}
          </div>
        )}
        {screen.kind === "guessing" &&
          (screen.pin ? (
            <button className="button primary wide" onClick={lockIn} disabled={screen.locking}>
              {screen.locking ? "Locked in" : "Lock in guess"}
            </button>
          ) : (
            <p className="hint">Hold on the globe to place your guess</p>
          ))}
        {screen.kind === "guessing" && screen.error && <p className="field-error">{screen.error}</p>}
      </div>

      {screen.kind === "result" && (
        <ResultSheet
          key={screen.result.index}
          result={screen.result}
          gameId={screen.game.id}
          membership={membership}
          last={screen.game.status === "finished"}
          onNext={next}
        />
      )}
      {(screen.kind === "summary" || screen.kind === "played") && (
        <DaySheet
          key={screen.game.id}
          game={screen.game}
          nextAt={screen.nextAt}
          membership={membership}
          justFinished={screen.kind === "summary"}
          note={conflict ? CONFLICT_LINE : null}
          onBonus={openBonus}
        />
      )}
    </div>
  );
}

/** `current` is the round being guessed. While a result shows, no round is current yet. */
function RoundMarkers({ game, current }: { game: Game; current: number | null }) {
  return (
    <ol className="markers" aria-label={`Round ${Math.min(game.completed.length + 1, game.roundsTotal)} of ${game.roundsTotal}`}>
      {Array.from({ length: game.roundsTotal }, (_, i) => {
        const done = game.completed.find((r) => r.index === i);
        const kind = done ? (isCloseRound(done) ? "close" : "far") : i === current ? "current" : "upcoming";
        return (
          <li key={i} className="marker" data-kind={kind}>
            {i + 1}
          </li>
        );
      })}
    </ol>
  );
}

export function resultSentence(r: RoundResult): string {
  if (r.distanceKm < 1) return `Your pin is right on ${r.city}. ${placeSentence(r)}`;
  return `${r.city} is ${formatKm(r.distanceKm)} from your pin. ${placeSentence(r, "It")}`;
}

function ResultSheet({
  result,
  gameId,
  membership,
  last,
  onNext,
}: {
  result: RoundResult;
  gameId: string;
  membership: Membership;
  last: boolean;
  onNext: () => void;
}) {
  // The arc draws first, then the distance counts up. Reduced motion shows the final numbers at once.
  const km = useCountUp(result.distanceKm, 700, 900);
  const progress = result.distanceKm > 0 ? km / result.distanceKm : 1;
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current?.focus({ preventScroll: true }), []);

  return (
    <section className="sheet result-sheet" aria-label={`Result for ${result.city}`}>
      <p className="distance">
        <span className="distance-number">{formatInt(km)}</span>
        <span className="distance-unit"> km away</span>
      </p>
      <ScoreBar result={result} progress={progress} />
      <p className="bar-legend">{legendText(result)}</p>
      <PlaceList bonuses={roundBreakdown(result).bonuses} />
      <RoundPeers result={result} gameId={gameId} membership={membership} />
      <p className="result-sentence">{resultSentence(result)}</p>
      <div className="sheet-actions">
        <button ref={button} className="button primary wide" onClick={onNext}>
          {last ? "See your game" : "Next city"}
        </button>
      </div>
    </section>
  );
}

/** One segment per part, each as wide as the points it can give: distance (filled by share), then each bonus tier (earned or not). */
function ScoreBar({ result, progress }: { result: RoundResult; progress: number }) {
  const { distance, bonuses } = roundBreakdown(result);
  const share = distance.points / distance.max;
  return (
    <div
      className="scorebar"
      role="img"
      aria-label={[`${distance.points} of ${distance.max} distance points.`, ...bonuses.map(bonusLabel)].join(" ")}
    >
      <div className="scorebar-distance" style={{ flexGrow: distance.max }}>
        <span style={{ width: `${share * progress * 100}%`, background: heatColor(share) }} />
      </div>
      {bonuses.map((b) => {
        const shown = b.earned && progress >= 1;
        return (
          <div key={b.key} className="scorebar-bonus" style={{ flexGrow: b.max }} data-tier={b.key} data-earned={shown ? "" : undefined}>
            {shown ? `+${formatInt(b.points)}` : ""}
          </div>
        );
      })}
    </div>
  );
}

/**
 * What the others in the group scored on this city. Asked once the result shows: the server answers only for cities
 * this player has guessed. Says nothing while loading or when the request fails, the result itself matters more.
 */
function RoundPeers({ result, gameId, membership }: { result: RoundResult; gameId: string; membership: Membership }) {
  const peers = useAsync(() => api.peers(membership.group.id, gameId), [membership.group.id, gameId, result.index]);
  const scores = scoresFor(peers.data, result.index);
  if (!scores) return null;
  return (
    <section className="peers" aria-label={`Your group on ${result.city}`}>
      <p className="peers-headline">{peerHeadline(result.city, membership.group.name, result.score, scores)}</p>
      {scores.length > 0 && <PeerList scores={scores} />}
    </section>
  );
}

/** Others' scores on one city, best first, as one wrapping line of names and points. */
function PeerList({ scores }: { scores: readonly PeerScore[] }) {
  return (
    <ol className="peer-list">
      {scores.map((s) => {
        const label = peerLabel(s);
        return (
          <li key={s.memberId} className="peer" title={label}>
            <span className="peer-name" aria-hidden>
              {s.displayName}
            </span>
            <span className="peer-score" data-close={isCloseRound(s) ? "" : undefined} aria-hidden>
              {formatInt(s.score)}
            </span>
            <span className="sr-only">{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** Where the city is and where the pin was, one ruled row per tier. A tier the pin found names the place once. */
function PlaceList({ bonuses }: { bonuses: readonly BonusPart[] }) {
  return (
    <ul className="places" aria-label="Places">
      {bonuses.map((b, i) => {
        const pin = pinPlace(b);
        const above = bonuses[i - 1]?.label.toLowerCase() ?? "country";
        return (
          <li key={b.key} className="place" data-tier={b.key} data-earned={b.earned ? "" : undefined}>
            <span className="place-label">{b.label}</span>
            <span className="place-names">
              <span className="place-truth">{b.truth?.name ?? `No ${b.label.toLowerCase()} data, the ${above} decides`}</span>
              {pin && (
                <span className="place-pin">
                  <span className="place-pin-long">Your pin: </span>
                  <span className="place-pin-short">Pin: </span>
                  {pin}
                </span>
              )}
            </span>
            <span className="place-mark">
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
                {b.earned ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <path d="M7 7l10 10M17 7L7 17" />}
              </svg>
              <span className="sr-only">{b.earned ? `right, ${formatInt(b.points)} points` : "missed"}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Today's finished game: right after the fifth round (the summary) and on every later visit that day (played).
 * There is no way to start another game here. The countdown says when the next one opens.
 */
function DaySheet({
  game,
  nextAt,
  membership,
  justFinished,
  note,
  onBonus,
}: {
  game: Finished;
  nextAt: string | null;
  membership: Membership;
  justFinished: boolean;
  note: string | null;
  onBonus: () => void;
}) {
  const board = useAsync(() => api.leaderboard(membership.group.id, { period: "all", sort: "best" }), [membership.group.id]);
  const peers = useAsync(() => api.peers(membership.group.id, game.id), [membership.group.id, game.id]);
  // Asked again whenever the game changes, so a summary that turns into today's game learns the bonus has opened.
  const bonus = useAsync(() => api.bonusToday(membership.group.id), [membership.group.id, game.id]);
  // While the bonus round can be played it is the one primary action here.
  const bonusFirst = bonus.data?.status === "available" || bonus.data?.status === "in_progress";
  const nobodyElse = peers.data !== null && peers.data.rounds.every((r) => r.scores.length === 0);
  const mine = board.data?.entries.find((e) => e.memberId === membership.id);
  const primary = useRef<HTMLButtonElement>(null);
  // Focus follows the player only when the button they pressed went away: after the fifth round or a conflict.
  const takeFocus = justFinished || note !== null;
  useEffect(() => {
    if (takeFocus) primary.current?.focus({ preventScroll: true });
  }, [takeFocus]);

  return (
    <section className="sheet summary-sheet" aria-label={justFinished ? "Your game" : "Today's game"}>
      {note && (
        <p className="sheet-note" role="status">
          {note}
        </p>
      )}
      <p className="summary-total">
        <span className="summary-number">{formatInt(game.score)}</span>
        <span className="summary-of"> of {formatInt(MAX_GAME_SCORE)} points</span>
      </p>
      {mine && board.data && (
        <p className="summary-rank">
          {ordinal(mine.rank)} of {board.data.entries.length} in {membership.group.name}, by best game.
        </p>
      )}
      {nextAt && <NextGame nextAt={nextAt} />}
      {nobodyElse && <p className="peers-headline summary-peers-empty">Nobody else in {membership.group.name} has played these cities yet.</p>}
      <BonusCall today={bonus.data} />
      <ol className="rows summary-rows">
        {game.completed.map((r) => (
          <li key={r.index} className="row summary-row">
            <span className="row-rank">{r.index + 1}</span>
            <span className="row-main">
              <span className="row-name">{r.city}</span>
              <span className="row-sub">
                {r.country}
                <span className="row-sub-km">, {formatKm(r.distanceKm).toLowerCase()}</span>
              </span>
            </span>
            <span className="row-num row-km">{formatKm(r.distanceKm)}</span>
            <BonusMarks bonuses={roundBreakdown(r).bonuses} />
            <span className="row-num strong" style={{ color: isCloseRound(r) ? "var(--reef)" : "var(--coral)" }}>
              {formatInt(r.score)}
              <span className="sr-only"> points</span>
            </span>
            <RowPeers scores={scoresFor(peers.data, r.index)} />
          </li>
        ))}
      </ol>
      {/* While the bonus round can be played, it is the one primary action, pinned where the board button was. Stats stay one tab away. */}
      <div className="actions sheet-actions">
        {bonusFirst && (
          <button className="button primary" onClick={onBonus}>
            {bonus.data?.status === "in_progress" ? "Finish bonus round" : "Play bonus round"}
          </button>
        )}
        <button ref={bonusFirst ? undefined : primary} className={`button ${bonusFirst ? "secondary" : "primary"}`} onClick={() => navigate("board")}>
          See the board
        </button>
        {!bonusFirst && (
          <button className="button secondary" onClick={() => navigate("stats")}>
            See your stats
          </button>
        )}
      </div>
    </section>
  );
}

/** Under a summary row: the others' scores on that city. Nothing when nobody else has played it. */
function RowPeers({ scores }: { scores: readonly PeerScore[] | null }) {
  if (!scores || scores.length === 0) return null;
  return (
    <div className="row-peers">
      <span className="sr-only">Others in your group: </span>
      <PeerList scores={scores} />
    </div>
  );
}

/** One slot per tier: a filled mark with its points when earned, an empty slot when not, so the columns line up. */
function BonusMarks({ bonuses }: { bonuses: readonly BonusPart[] }) {
  return (
    <span className="bonus-marks">
      {bonuses.map((b) => (
        <span key={b.key} className="bonus-mark" data-tier={b.key} data-earned={b.earned ? "" : undefined} aria-hidden>
          {b.earned ? `+${formatInt(b.points)}` : ""}
        </span>
      ))}
      <span className="sr-only">{earnedText(bonuses)}</span>
    </span>
  );
}

/** Ticks once a minute, exactly when the shown minute changes. The live region speaks only when its hourly line changes. */
function NextGame({ nextAt }: { nextAt: string }) {
  const [now, setNow] = useState(Date.now);
  const cd = countdown(now, nextAt);
  useEffect(() => {
    if (cd.done) return;
    const timer = setTimeout(() => setNow(Date.now()), cd.nextChangeMs + 50);
    return () => clearTimeout(timer);
  }, [now, cd.done, cd.nextChangeMs]);

  return (
    <div className="next-game">
      <p className="next-game-line">
        {cd.done ? (
          "The next game is open."
        ) : (
          <>
            Next game opens in <strong className="next-game-left">{cd.left}</strong>
          </>
        )}
      </p>
      {!cd.done && <p className="next-game-when">{cd.when}</p>}
      <p className="sr-only" aria-live="polite">
        {cd.announce}
      </p>
    </div>
  );
}
