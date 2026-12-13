import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  MAX_BONUS_SCORE,
  type BonusPeerScore,
  type BonusResult,
  type BonusRound,
  type BonusTodayResponse,
  type LatLng,
  type Membership,
} from "@maptap/shared";
import { ApiRequestError } from "../api/client.ts";
import { heatColor, isCloseRound } from "../theme/heat.ts";
import { useGlobe } from "./AppShell.tsx";
import { formatInt } from "./format.ts";
import { useCountUp } from "./motion.ts";
import {
  BONUS_RULES,
  BONUS_TITLE,
  NORWAY_VIEW,
  bonusBreakdown,
  bonusLegend,
  bonusPinPlace,
  bonusScoresFor,
  bonusSentence,
  norwayAltitude,
  playedLine,
  promptLine,
} from "./norway-round.ts";
import { bonusPeerLabel, peerHeadline } from "./peer-scores.ts";
import { api, errorMessage, useAsync } from "./store.ts";

/**
 * Under today's finished game: what the bonus round is, its round in progress, or how it went. The button that opens
 * it sits in the day sheet's pinned actions, so it is on screen without scrolling. Nothing while
 * it loads, when it is locked, or when the request failed: today's game result matters more.
 */
export function BonusCall({ today: t }: { today: BonusTodayResponse | null }) {
  if (!t || t.status === "locked") return null;
  return (
    <section className="bonus-call" aria-labelledby="bonus-call-title" data-bonus={t.status}>
      <h2 id="bonus-call-title" className="bonus-call-title">
        {BONUS_TITLE}
      </h2>
      {t.status === "available" && <p className="bonus-call-text">{BONUS_RULES}</p>}
      {t.status === "in_progress" && <p className="bonus-call-text">Your place in Norway is waiting: {t.round.place}.</p>}
      {t.status === "played" && (
        <p className="bonus-call-text">
          {playedLine(t.played)} The next bonus round opens with the next game.
        </p>
      )}
    </section>
  );
}

type Screen =
  | { kind: "starting" }
  | { kind: "failed"; message: string }
  | { kind: "guessing"; round: BonusRound; pin: LatLng | null; locking: boolean; error: string | null }
  | { kind: "result"; result: BonusResult };

/** The bonus round itself: one place in Norway on the same globe and with the same hold to place, then its result. */
export function BonusPlay({ membership, active, onClose }: { membership: Membership; active: boolean; onClose: () => void }) {
  const groupId = membership.group.id;
  const { globe, setSelect } = useGlobe();
  const [screen, setScreen] = useState<Screen>({ kind: "starting" });
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (screen.kind !== "starting") return;
    api.startBonus(groupId).then(
      (round) => live.current && setScreen({ kind: "guessing", round, pin: null, locking: false, error: null }),
      (e: unknown) => {
        if (!live.current) return;
        // Played or still locked, maybe on another device: the day sheet shows which.
        if (e instanceof ApiRequestError && (e.code === "already_played_today" || e.code === "bonus_locked")) onClose();
        else setScreen({ kind: "failed", message: errorMessage(e) });
      },
    );
  }, [screen.kind, groupId, onClose]);

  // A new round flies to Norway. The player can still pan and zoom away.
  const roundId = screen.kind === "guessing" ? screen.round.id : null;
  useEffect(() => {
    if (!active || !globe || !roundId) return;
    globe.flyTo(NORWAY_VIEW, { altitude: norwayAltitude(innerWidth / innerHeight), ms: 1200 });
  }, [active, globe, roundId]);

  useEffect(() => {
    if (!active || !globe) return;
    if (screen.kind === "result") {
      globe.showResult({ truth: screen.result.truth, guess: screen.result.guess });
    } else {
      globe.showResult(null);
      globe.setPin(screen.kind === "guessing" ? screen.pin : null);
    }
  }, [active, screen, globe]);

  const canHold = active && screen.kind === "guessing" && !screen.locking;
  useEffect(() => {
    if (!canHold) return;
    setSelect((pin) => setScreen((s) => (s.kind === "guessing" && !s.locking ? { ...s, pin, error: null } : s)));
    return () => setSelect(null);
  }, [canHold, setSelect]);

  async function lockIn() {
    if (screen.kind !== "guessing" || !screen.pin) return;
    const { round, pin } = screen;
    setScreen({ ...screen, locking: true, error: null });
    try {
      const { result } = await api.bonusGuess(groupId, round.id, { guess: pin });
      if (live.current) setScreen({ kind: "result", result });
    } catch (e) {
      if (!live.current) return;
      if (e instanceof ApiRequestError && (e.code === "game_finished" || e.code === "not_found")) {
        // Answered on another device: show that answer when today has it.
        const today = await api.bonusToday(groupId).catch(() => null);
        const done = today && today.status !== "locked" ? today.played.find((r) => r.id === round.id) : undefined;
        if (!live.current) return;
        if (done) setScreen({ kind: "result", result: done });
        else onClose();
      } else {
        setScreen({ kind: "guessing", round, pin, locking: false, error: errorMessage(e) });
      }
    }
  }

  function close() {
    const truth = screen.kind === "result" ? screen.result.truth : NORWAY_VIEW;
    flushSync(onClose);
    globe?.flyTo(truth, { altitude: "fit", ms: 900 });
  }

  const prompt = screen.kind === "guessing" ? screen.round : screen.kind === "result" ? screen.result : null;
  return (
    <>
      <header className="hud">
        <div className="hud-city">
          {prompt ? (
            <>
              <h1 className="city">{prompt.place}</h1>
              <p className="country">{promptLine(prompt)}</p>
            </>
          ) : (
            <h1 className="city">{BONUS_TITLE}</h1>
          )}
        </div>
        <div className="hud-score">
          <p className="hud-bonus">Bonus</p>
          <p className="hud-group">{membership.group.name}</p>
        </div>
      </header>

      <p className="sr-only" aria-live="polite">
        {screen.kind === "result" ? `${bonusSentence(screen.result)} ${bonusLegend(screen.result)}` : ""}
      </p>

      <div className="play-bottom">
        {screen.kind === "starting" && <p className="hint">Opening the bonus round</p>}
        {screen.kind === "failed" && (
          <div className="hint-row">
            <p className="hint">{screen.message}</p>
            <button className="button secondary" onClick={() => setScreen({ kind: "starting" })}>
              Try again
            </button>
            <button className="button secondary" onClick={onClose}>
              Back to today
            </button>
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

      {screen.kind === "result" && <BonusResultSheet result={screen.result} membership={membership} onDone={close} />}
    </>
  );
}

function BonusResultSheet({ result, membership, onDone }: { result: BonusResult; membership: Membership; onDone: () => void }) {
  const km = useCountUp(result.distanceKm, 700, 900);
  const progress = result.distanceKm > 0 ? km / result.distanceKm : 1;
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current?.focus({ preventScroll: true }), []);
  const { distance, parts } = bonusBreakdown(result);
  const share = distance.points / distance.max;

  return (
    <section className="sheet result-sheet bonus-result" aria-label={`Bonus result for ${result.place}`}>
      <p className="distance">
        <span className="distance-number">{formatInt(km)}</span>
        <span className="distance-unit"> km away</span>
        <span className="bonus-points">
          {formatInt(result.score)}
          <span className="bonus-points-of"> of {formatInt(MAX_BONUS_SCORE)} bonus</span>
        </span>
      </p>
      <div
        className="scorebar"
        role="img"
        aria-label={[
          `${distance.points} of ${distance.max} distance points.`,
          ...parts.map((p) => `${p.label} bonus of ${p.max} ${p.earned ? "earned" : "not earned"}.`),
        ].join(" ")}
      >
        <div className="scorebar-distance" style={{ flexGrow: distance.max }}>
          <span style={{ width: `${share * progress * 100}%`, background: heatColor(share) }} />
        </div>
        {parts.map((p) => {
          const shown = p.earned && progress >= 1;
          return (
            <div key={p.key} className="scorebar-bonus" style={{ flexGrow: p.max }} data-tier={p.key} data-earned={shown ? "" : undefined}>
              {shown ? `+${formatInt(p.points)}` : ""}
            </div>
          );
        })}
      </div>
      <p className="bar-legend">{bonusLegend(result)}</p>
      <ul className="places places-bonus" aria-label="Places">
        {parts.map((p) => {
          const pin = bonusPinPlace(result, p);
          return (
            <li key={p.key} className="place" data-tier={p.key} data-earned={p.earned ? "" : undefined}>
              <span className="place-label">{p.label}</span>
              <span className="place-names">
                <span className="place-truth">{p.truth.name}</span>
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
                  {p.earned ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <path d="M7 7l10 10M17 7L7 17" />}
                </svg>
                <span className="sr-only">{p.earned ? `right, ${formatInt(p.points)} points` : "missed"}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <BonusPeers result={result} membership={membership} />
      <p className="result-sentence">{bonusSentence(result)}</p>
      <div className="sheet-actions">
        <button ref={button} className="button primary wide" onClick={onDone}>
          Back to today
        </button>
      </div>
    </section>
  );
}

/** What the others in the group scored on the place. The server answers only once this player has guessed it. */
function BonusPeers({ result, membership }: { result: BonusResult; membership: Membership }) {
  const peers = useAsync(() => api.bonusPeers(membership.group.id, result.id), [membership.group.id, result.id]);
  const scores = bonusScoresFor(peers.data, result.index);
  if (!scores) return null;
  return (
    <section className="peers" aria-label={`Your group on ${result.place}`}>
      <p className="peers-headline">{peerHeadline(result.place, membership.group.name, result.score, scores)}</p>
      {scores.length > 0 && <BonusPeerList scores={scores} />}
    </section>
  );
}

function BonusPeerList({ scores }: { scores: readonly BonusPeerScore[] }) {
  return (
    <ol className="peer-list">
      {scores.map((s) => {
        const label = bonusPeerLabel(s);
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
