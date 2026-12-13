import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeBorders, type BorderLine } from "./borderCodec.ts";

// Norway's county lines on the globe must be the counties the scoring uses: the state tier of
// apps/api/data/regions/NO.json (Overture, the 15 current fylker), not Natural Earth's 19 from before 2020.
// The check reads the shipped files: every Norwegian line must have a different county on each side.

interface Unit {
  level: string;
  name: string;
  polygons: number[][][];
}
const NO = JSON.parse(readFileSync(new URL("../../../api/data/regions/NO.json", import.meta.url), "utf8")) as { scale: number; units: Unit[] };
const OLD_COUNTIES = ["Hedmark", "Oppland", "Sør-Trøndelag", "Nord-Trøndelag", "Aust-Agder", "Vest-Agder", "Hordaland", "Sogn og Fjordane"];

/** NO.json's state units, rings decoded to degrees ([lng0, lat0, lng1, lat1, ...]). */
const counties = NO.units
  .filter((u) => u.level === "region")
  .map((u) => ({
    name: u.name,
    polygons: u.polygons.map((polygon) =>
      polygon.map((ring) => {
        const out: number[] = [];
        let x = 0, y = 0;
        for (let i = 0; i < ring.length; i += 2) {
          x += ring[i]!;
          y += ring[i + 1]!;
          out.push(x / NO.scale, y / NO.scale);
        }
        return out;
      }),
    ),
  }))
  .map((c) => {
    const ring = c.polygons.flatMap((p) => p[0]!);
    const lngs = ring.filter((_, i) => i % 2 === 0), lats = ring.filter((_, i) => i % 2 === 1);
    return { ...c, box: [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)] as const };
  });

function countyAt(lng: number, lat: number): string | null {
  for (const c of counties) {
    if (lng < c.box[0] || lat < c.box[1] || lng > c.box[2] || lat > c.box[3]) continue;
    for (const polygon of c.polygons) {
      let inside = false;
      for (const ring of polygon) {
        for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
          const xi = ring[i]!, yi = ring[i + 1]!, xj = ring[j]!, yj = ring[j + 1]!;
          if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
        }
      }
      if (inside) return c.name;
    }
  }
  return null;
}

const load = (name: string) => decodeBorders(new Uint8Array(readFileSync(new URL(`../../public/borders/${name}.bin`, import.meta.url))));
/** Lines with most of their points in a Norwegian county. */
const norwegian = (lines: BorderLine[]) =>
  lines.filter((l) => {
    let inside = 0;
    for (let i = 0; i < l.length; i += 2) if (countyAt(l[i]!, l[i + 1]!)) inside++;
    return inside > l.length / 4;
  });

/** 2.5 km: past NO.json's 1 km simplification on either side, short of most neighbouring units. */
const SIDE_KM = 2.5;

/** The county on the left and on the right of each segment's middle, where both sides are on land in a county. */
function sides(line: BorderLine): [string, string][] {
  const out: [string, string][] = [];
  for (let i = 2; i < line.length; i += 2) {
    const lng0 = line[i - 2]!, lat0 = line[i - 1]!, lng1 = line[i]!, lat1 = line[i + 1]!;
    const lat = (lat0 + lat1) / 2, lng = (lng0 + lng1) / 2;
    const k = Math.cos((lat * Math.PI) / 180);
    const dx = (lng1 - lng0) * k * 111.32, dy = (lat1 - lat0) * 110.57;
    const len = Math.hypot(dx, dy);
    if (len < 0.3) continue;
    const nx = (-dy / len) * SIDE_KM, ny = (dx / len) * SIDE_KM;
    const left = countyAt(lng + nx / (111.32 * k), lat + ny / 110.57);
    const right = countyAt(lng - nx / (111.32 * k), lat - ny / 110.57);
    if (left && right) out.push([left, right]);
  }
  return out;
}

describe("Norway's county lines", () => {
  const major = norwegian(load("admin1-major"));
  const samples = major.map(sides);

  it("NO.json has the 15 current counties and none of the old ones", () => {
    expect(counties).toHaveLength(15);
    expect(counties.map((c) => c.name)).not.toEqual(expect.arrayContaining([expect.stringMatching(new RegExp(`^(${OLD_COUNTIES.join("|")})$`))]));
  });

  it("are all in the major file", () => {
    expect(major.length).toBeGreaterThan(15);
    expect(norwegian(load("admin1-minor"))).toHaveLength(0);
    expect(norwegian(load("admin1-fine"))).toHaveLength(0);
  });

  it("separate exactly NO.json's counties, every one of them", () => {
    const named = new Set(samples.flat().filter(([l, r]) => l !== r).flat());
    expect([...named].sort()).toEqual(counties.map((c) => c.name).sort());
    for (const old of OLD_COUNTIES) expect(named).not.toContain(old);
  });

  it("have a different county on each side, so no old county line (Hedmark and Oppland, the two Agders, the two Trøndelags) is left", () => {
    const all = samples.flat();
    expect(all.length).toBeGreaterThan(500);
    expect(all.filter(([l, r]) => l !== r).length / all.length).toBeGreaterThan(0.9);
    // Line by line too, so one whole old line cannot hide in the total.
    for (const [i, s] of samples.entries()) {
      if (s.length < 4) continue;
      const differ = s.filter(([l, r]) => l !== r).length / s.length;
      expect(differ, `line ${i} at ${major[i]![0]!.toFixed(2)},${major[i]![1]!.toFixed(2)}: ${JSON.stringify(s.slice(0, 3))}`).toBeGreaterThan(0.5);
    }
  });
});
