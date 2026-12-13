import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeBorders, encodeBorders } from "./borderCodec.ts";
import { BORDER_LEVELS, LODS, chunkFacesCamera, fade, lodFor, segmentChunks } from "./borders.ts";
import { simplifyLine } from "./simplify.ts";

describe("border codec", () => {
  it("round trips lines to the grid, across the antimeridian and both hemispheres", () => {
    const lines = [
      [10.75, 59.91, 10.7512, 59.9, -179.9999, -85],
      [179.5, 65.1, 180, 65.2],
    ];
    const back = decodeBorders(encodeBorders(lines, 2000));
    expect(back).toHaveLength(2);
    back.flat().forEach((v, i) => expect(Math.abs(v - lines.flat()[i]!)).toBeLessThanOrEqual(0.00025));
  });

  it("rejects a file of another format version", () => {
    const bytes = encodeBorders([[0, 0, 1, 1]], 2000);
    bytes[0] = 9;
    expect(() => decodeBorders(bytes)).toThrow(/format 9/);
  });

  it.each(["admin0", "admin1-major", "admin1-minor", "admin1-fine"])("the shipped %s.bin decodes to lines on the globe", (name) => {
    const lines = decodeBorders(new Uint8Array(readFileSync(new URL(`../../public/borders/${name}.bin`, import.meta.url))));
    expect(lines.length).toBeGreaterThan(100);
    for (const line of lines) {
      expect(line.length % 2).toBe(0);
      for (let i = 0; i < line.length; i += 2) {
        expect(Math.abs(line[i]!)).toBeLessThanOrEqual(180);
        expect(Math.abs(line[i + 1]!)).toBeLessThanOrEqual(90);
      }
    }
  });
});

describe("fade", () => {
  it("is 0 above the start, 1 below the end and rises in between", () => {
    expect(fade(2, 1.5, 1)).toBe(0);
    expect(fade(1.5, 1.5, 1)).toBe(0);
    expect(fade(1, 1.5, 1)).toBe(1);
    expect(fade(0.06, 1.5, 1)).toBe(1);
    expect(fade(1.25, 1.5, 1)).toBeCloseTo(0.5);
  });

  it("keeps the opening globe clean, shows countries before states, and every level at the closest zoom", () => {
    const level = (name: string) => BORDER_LEVELS.find((l) => l.name === name)!;
    // The fit altitude is about 1.86 on a landscape screen and about 4 on a portrait phone.
    for (const l of BORDER_LEVELS) {
      expect(fade(1.86, l.fadeFrom, l.fadeTo)).toBe(0);
      expect(fade(0.06, l.fadeFrom, l.fadeTo)).toBe(1);
      expect(l.loadBelow).toBeGreaterThan(l.fadeFrom);
    }
    // Over the Alps at 0.5: countries and the big states in full, cantons on their way in.
    const at = (name: string, altitude: number) => fade(altitude, level(name).fadeFrom, level(name).fadeTo);
    expect(at("country", 0.5)).toBe(1);
    expect(at("state-major", 0.5)).toBe(1);
    expect(at("state-minor", 0.5)).toBeGreaterThan(0.3);
    expect(at("state-minor", 0.5)).toBeLessThan(1);
    expect(at("state-minor", 0.3)).toBe(1);
    expect(at("country", 1.2)).toBeGreaterThan(0);
    expect(at("state-major", 1.2)).toBe(0);
    expect(level("country").core.width).toBeGreaterThan(level("state-major").core.width);
    // Countries draw last, on top.
    expect(BORDER_LEVELS.at(-1)!.name).toBe("country");
  });
});

describe("segmentChunks", () => {
  const segmentPositions = (lines: number[][], r: number) => Float32Array.from(segmentChunks(lines, r).flatMap((c) => [...c.positions]));
  const R = 100;
  const pairs = (p: Float32Array) => p.length / 6;

  it("cuts long segments so no chord dips under the sphere", () => {
    // The 49th parallel from 123 W to 95 W: 28 degrees, one source segment.
    const p = segmentPositions([[-123, 49, -95, 49]], R);
    expect(pairs(p)).toBe(112);
    for (let i = 0; i < p.length; i += 6) {
      const mid = [(p[i]! + p[i + 3]!) / 2, (p[i + 1]! + p[i + 4]!) / 2, (p[i + 2]! + p[i + 5]!) / 2];
      expect(R - Math.hypot(mid[0]!, mid[1]!, mid[2]!)).toBeLessThan(0.001);
    }
  });

  it("puts points where globe.gl does: y up, longitude 0 toward +z, 90 E toward +x", () => {
    const p = segmentPositions([[0, 0, 0.1, 0], [90, 0, 90, 0.1], [0, 90, 0.1, 89.9]], R);
    expect([p[0], p[1], p[2]].map((v) => Math.round(v!))).toEqual([0, 0, 100]);
    expect([p[6], p[7], p[8]].map((v) => Math.round(v!))).toEqual([100, 0, 0]);
    expect(Math.round(p[13]!)).toBe(100);
  });

  it("groups segments by the 20 degree cell they start in", () => {
    const chunks = segmentChunks([[10, 59, 10.1, 59], [11, 59.5, 11.1, 59.5], [-100, 49, -99.9, 49]], R, 20);
    expect(chunks.map((c) => c.positions.length / 6).sort()).toEqual([1, 2]);
  });

  it("skips chunks behind the horizon, which the frustum alone would draw through the globe", () => {
    // A chunk over Oslo, seen from 0.06 radii above Oslo, from above the antipode, and from far out over Greenwich.
    const [oslo] = segmentChunks([[10.7, 59.9, 10.8, 59.9]], R);
    const above = (lat: number, lng: number, altitude: number) => {
      const [c] = segmentChunks([[lng, lat, lng + 1e-6, lat]], R * (1 + altitude));
      return c!.center.clone().multiplyScalar(R * (1 + altitude));
    };
    expect(chunkFacesCamera(oslo!, above(59.9, 10.75, 0.06), R)).toBe(true);
    expect(chunkFacesCamera(oslo!, above(-59.9, -169.25, 0.06), R)).toBe(false);
    expect(chunkFacesCamera(oslo!, above(0, 0, 3), R)).toBe(true);
    // At the closest zoom the horizon is 19 degrees away: Oslo is 33 degrees from Cairo, 4 from Copenhagen.
    expect(chunkFacesCamera(oslo!, above(30, 31, 0.06), R)).toBe(false);
    expect(chunkFacesCamera(oslo!, above(55.7, 12.6, 0.06), R)).toBe(true);
  });

  it("drops a segment that jumps across the antimeridian instead of drawing it around the globe", () => {
    expect(pairs(segmentPositions([[179.9, 65, -179.9, 65]], R))).toBe(0);
  });
});

describe("detail by zoom", () => {
  it("uses the file's full detail only up close, and coarser steps farther out", () => {
    expect(LODS[lodFor(0.06)]!.tolerance).toBe(0);
    expect(LODS[lodFor(0.25)]!.tolerance).toBe(0);
    expect(LODS[lodFor(0.5)]!.tolerance).toBe(0.014);
    expect(LODS[lodFor(1.2)]!.tolerance).toBe(0.04);
    // Under one CSS px at the lowest altitude each step is used at, on a 900 px tall screen.
    const kmPerPx = (altitude: number) => (2 * Math.tan((25 * Math.PI) / 180) * 6371 * altitude) / 900;
    for (const l of LODS) if (l.tolerance) expect(l.tolerance * 111).toBeLessThanOrEqual(kmPerPx(l.above));
  });

  it("simplifies a line within the tolerance and keeps its ends", () => {
    const wiggle = Array.from({ length: 101 }, (_, i) => [i * 0.01, 60 + (i % 2) * 0.001]).flat();
    const out = simplifyLine(wiggle, 0.002);
    expect(out).toEqual([0, 60, 1, 60]);
    expect(simplifyLine(wiggle, 0.0001)).toHaveLength(wiggle.length);
  });
});
