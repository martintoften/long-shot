import type { BorderLine } from "./borderCodec.ts";

/**
 * Douglas-Peucker on one [lng0, lat0, lng1, lat1, ...] line, tolerance in degrees, with longitude scaled by
 * cos(latitude) so the tolerance is about the same distance on the ground everywhere. Keeps both ends.
 */
export function simplifyLine(line: BorderLine, tolerance: number): BorderLine {
  const n = line.length / 2;
  if (n <= 2) return line;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const k = Math.cos((((line[2 * a + 1]! + line[2 * b + 1]!) / 2) * Math.PI) / 180);
    const ax = line[2 * a]! * k, ay = line[2 * a + 1]!, bx = line[2 * b]! * k, by = line[2 * b + 1]!;
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    let worst = -1;
    let worstAt = -1;
    for (let i = a + 1; i < b; i++) {
      const px = line[2 * i]! * k, py = line[2 * i + 1]!;
      const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
      const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
      if (d > worst) {
        worst = d;
        worstAt = i;
      }
    }
    if (worst > tolerance) {
      keep[worstAt] = 1;
      stack.push([a, worstAt], [worstAt, b]);
    }
  }
  const out: BorderLine = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(line[2 * i]!, line[2 * i + 1]!);
  return out;
}
