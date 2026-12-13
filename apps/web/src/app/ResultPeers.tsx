import { useLayoutEffect, useRef, useState } from "react";
import { isCloseRound } from "../theme/heat.ts";
import { formatInt } from "./format.ts";
import { peerHeadline, peerHeadlineShort } from "./peer-scores.ts";

type Peer = { memberId: string; displayName: string; score: number; distanceScore: number };

/**
 * What the others in the group scored, on a result sheet (a city's or the bonus round's). It sits right under the score
 * bar, so it shows without scrolling the sheet. On phones the names are one line that scrolls sideways, faded at the
 * edge where more names are hidden. Nothing until the server has answered.
 */
export function ResultPeers<T extends Peer>({
  place,
  groupName,
  myScore,
  scores,
  label,
}: {
  place: string;
  groupName: string;
  myScore: number;
  scores: readonly T[] | null;
  label: (s: T) => string;
}) {
  if (!scores) return null;
  const headline = peerHeadline(place, groupName, myScore, scores);
  const short = peerHeadlineShort(myScore, scores);
  return (
    <section className="peers result-peers" aria-label={`Your group on ${place}`}>
      <p className="peers-headline" title={headline}>
        {short ? (
          <>
            <span className="peers-headline-long">{headline}</span>
            <span className="peers-headline-short">{short}</span>
          </>
        ) : (
          headline
        )}
      </p>
      {scores.length > 0 && <PeerRow scores={scores} label={label} />}
    </section>
  );
}

/** Best first. Marks which ends hide names (`data-more="start end"`), so the CSS can fade them. */
function PeerRow<T extends Peer>({ scores, label }: { scores: readonly T[]; label: (s: T) => string }) {
  const list = useRef<HTMLOListElement>(null);
  const [more, setMore] = useState("");
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const update = () => {
      const max = el.scrollWidth - el.clientWidth;
      const ends = max > 1 ? [el.scrollLeft > 1 && "start", el.scrollLeft < max - 1 && "end"].filter(Boolean).join(" ") : "";
      setMore(ends);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    // The width changes with the viewport and once the fonts have loaded.
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    resize?.observe(el);
    for (const child of el.children) resize?.observe(child);
    return () => {
      el.removeEventListener("scroll", update);
      resize?.disconnect();
    };
  }, [scores]);

  return (
    <ol
      ref={list}
      className="peer-list"
      data-more={more || undefined}
      // A row that scrolls sideways can be scrolled with the keyboard too.
      tabIndex={more ? 0 : undefined}
      aria-label={more ? "Others' scores, scrolls sideways" : undefined}
    >
      {scores.map((s) => (
        <PeerItem key={s.memberId} peer={s} label={label(s)} />
      ))}
    </ol>
  );
}

/** One of the others: name and points, read out in full ("Bea, 180 points, 12 km away, found the country."). */
export function PeerItem({ peer, label }: { peer: Peer; label: string }) {
  return (
    <li className="peer" title={label}>
      <span className="peer-name" aria-hidden>
        {peer.displayName}
      </span>
      <span className="peer-score" data-close={isCloseRound(peer) ? "" : undefined} aria-hidden>
        {formatInt(peer.score)}
      </span>
      <span className="sr-only">{label}</span>
    </li>
  );
}
