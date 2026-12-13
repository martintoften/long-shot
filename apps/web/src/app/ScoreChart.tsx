import { useState, type PointerEvent } from "react";
import type { StatsResponse } from "@maptap/shared";
import { nearestIndex, scoreChart, type ChartBox } from "./chart.ts";
import { formatDay, formatInt } from "./format.ts";

const BOX: ChartBox = { width: 360, height: 170, pad: { top: 26, right: 70, bottom: 30, left: 8 } };

/** Game scores, oldest left. Signal yellow line, the average dashed in Dusk, endpoints labeled, a crosshair on hover. */
export function ScoreChart({ timeline }: { timeline: StatsResponse["timeline"] }) {
  const chart = scoreChart(timeline, BOX);
  const [hover, setHover] = useState<number | null>(null);
  const first = chart.points[0];
  const last = chart.points.at(-1);
  if (!first || !last) return null;

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setHover(nearestIndex(chart.points, ((e.clientX - r.left) / r.width) * BOX.width));
  };
  const h = hover === null ? null : chart.points[hover]!;
  const bottom = BOX.height - BOX.pad.bottom;

  return (
    <figure className="chart">
      <svg
        viewBox={`0 0 ${BOX.width} ${BOX.height}`}
        role="img"
        aria-label={`Score over ${timeline.length} games, from ${formatInt(first.score)} to ${formatInt(last.score)}, average ${formatInt(chart.avg)}.`}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
      >
        <line className="chart-base" x1={BOX.pad.left} x2={BOX.width - BOX.pad.right} y1={bottom} y2={bottom} />
        <line className="chart-avg" x1={BOX.pad.left} x2={BOX.width - BOX.pad.right} y1={chart.avgY} y2={chart.avgY} />
        <text className="chart-label muted" x={BOX.width - BOX.pad.right + 6} y={chart.avgY + 4}>
          avg {formatInt(chart.avg)}
        </text>
        {chart.line && <path className="chart-line" d={chart.line} />}
        {(chart.points.length === 1 ? [first] : [first, last]).map((p, i) => (
          <g key={i}>
            <circle className="chart-dot" cx={p.x} cy={p.y} r={4} />
            {/* Below the point only when it sits under the average and clear of the dates, so a label never lands on the dashed line or the axis. */}
            <text
              className="chart-label"
              x={p.x}
              y={p.y > chart.avgY && p.y < bottom - 30 ? p.y + 20 : p.y - 10}
              textAnchor={i === 0 && chart.points.length > 1 ? "start" : "end"}
            >
              {formatInt(p.score)}
            </text>
          </g>
        ))}
        <text className="chart-label muted" x={first.x} y={BOX.height - 6} textAnchor="start">
          {formatDay(first.finishedAt)}
        </text>
        {chart.points.length > 1 && (
          <text className="chart-label muted" x={last.x} y={BOX.height - 6} textAnchor="end">
            {formatDay(last.finishedAt)}
          </text>
        )}
        {h && (
          <g className="chart-hover">
            <line x1={h.x} x2={h.x} y1={BOX.pad.top - 8} y2={bottom} />
            <circle cx={h.x} cy={h.y} r={5} />
          </g>
        )}
        <rect width={BOX.width} height={BOX.height} fill="transparent" />
      </svg>
      <figcaption className="chart-readout">
        {h ? `${formatInt(h.score)} on ${formatDay(h.finishedAt)}` : `${timeline.length} ${timeline.length === 1 ? "game" : "games"}`}
      </figcaption>
    </figure>
  );
}
