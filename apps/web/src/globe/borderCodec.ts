/**
 * The border files' format (`public/borders/*.bin`, written by `scripts/build-borders.ts`): unsigned LEB128 varints.
 * Header: the format version, then the units per degree (Q), then the number of lines. Each line: its point count,
 * then per point the change in longitude and latitude from the previous point (across lines too), as zigzag varints
 * in 1/Q degree. Deltas of neighbouring points are small, so most take one or two bytes before gzip.
 */
export const BORDER_FORMAT = 1;

/** One polyline as [lng0, lat0, lng1, lat1, ...] in degrees. */
export type BorderLine = number[];

export function encodeBorders(lines: BorderLine[], unitsPerDegree: number): Uint8Array {
  const out: number[] = [];
  const varint = (v: number) => {
    while (v >= 0x80) {
      out.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    out.push(v);
  };
  const zigzag = (v: number) => varint(v < 0 ? -2 * v - 1 : 2 * v);
  varint(BORDER_FORMAT);
  varint(unitsPerDegree);
  varint(lines.length);
  let x = 0;
  let y = 0;
  for (const line of lines) {
    varint(line.length / 2);
    for (let i = 0; i < line.length; i += 2) {
      const qx = Math.round(line[i]! * unitsPerDegree);
      const qy = Math.round(line[i + 1]! * unitsPerDegree);
      zigzag(qx - x);
      zigzag(qy - y);
      x = qx;
      y = qy;
    }
  }
  return Uint8Array.from(out);
}

export function decodeBorders(bytes: Uint8Array): BorderLine[] {
  let at = 0;
  const varint = () => {
    let v = 0;
    let scale = 1;
    for (;;) {
      if (at >= bytes.length) throw new Error("border file ends early");
      const b = bytes[at++]!;
      v += (b & 0x7f) * scale;
      if (b < 0x80) return v;
      scale *= 128;
    }
  };
  const zigzag = () => {
    const v = varint();
    return v % 2 ? -(v + 1) / 2 : v / 2;
  };
  const version = varint();
  if (version !== BORDER_FORMAT) throw new Error(`border file format ${version}, expected ${BORDER_FORMAT}`);
  const q = varint();
  const count = varint();
  const lines: BorderLine[] = [];
  let x = 0;
  let y = 0;
  for (let l = 0; l < count; l++) {
    const n = varint();
    const line: BorderLine = new Array(n * 2);
    for (let i = 0; i < n; i++) {
      x += zigzag();
      y += zigzag();
      line[2 * i] = x / q;
      line[2 * i + 1] = y / q;
    }
    lines.push(line);
  }
  return lines;
}
