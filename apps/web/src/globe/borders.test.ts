import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeBorders, encodeBorders } from "./borderCodec.ts";
import * as THREE from "three";
import {
  BORDER_LEVELS,
  LOD_TOLERANCES,
  cellBounds,
  cellInFrustum,
  cellLod,
  cellSegments,
  chunkFacesCamera,
  clipToCells,
  fade,
  kmPerPx,
  lodForScale,
} from "./borders.ts";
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
    // Over Europe at 0.5: countries and the big states in full, the busy minor step (départements, provinces) not yet;
    // cantons nearly full by 0.3, where they start to read, and full at 0.25.
    const at = (name: string, altitude: number) => fade(altitude, level(name).fadeFrom, level(name).fadeTo);
    expect(at("country", 0.5)).toBe(1);
    expect(at("state-major", 0.5)).toBe(1);
    expect(at("state-minor", 0.5)).toBe(0);
    expect(at("state-minor", 0.4)).toBeGreaterThan(0.3);
    expect(at("state-minor", 0.3)).toBeGreaterThan(0.9);
    expect(at("state-minor", 0.25)).toBe(1);
    expect(at("country", 1.2)).toBeGreaterThan(0);
    expect(at("state-major", 1.2)).toBe(0);
    expect(level("country").core.width).toBeGreaterThan(level("state-major").core.width);
    // Countries draw last, on top.
    expect(BORDER_LEVELS.at(-1)!.name).toBe("country");
  });
});

const R = 100;
const pairs = (p: Float32Array) => p.length / 6;
/** All of a set of lines as drawn at one detail step: clipped to cells, then simplified per cell. */
const drawn = (lines: number[][], tolerance = 0, stepDeg = 0.25) =>
  Float32Array.from([...clipToCells(lines).values()].flatMap((pieces) => [...cellSegments(pieces, R, tolerance, stepDeg)]));
/** A camera `altitude` radii above a point, looking at the globe's center as globe.gl's does. */
function cameraAbove(lat: number, lng: number, altitude: number, aspect = 1440 / 900) {
  const camera = new THREE.PerspectiveCamera(50, aspect, 0.1, 10_000);
  const [c] = [...clipToCells([[lng, lat, lng + 1e-6, lat]]).values()].map(cellBounds);
  camera.position.copy(c!.center).multiplyScalar(R * (1 + altitude));
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  return { camera, frustum };
}
const cellAt = (lat: number, lng: number) => cellBounds([...clipToCells([[lng, lat, lng + 0.1, lat]]).values()][0]!);

describe("cells", () => {
  it("cuts lines at cell edges, with each cut point kept by both cells", () => {
    // From the North Sea into Sweden: crosses 10 and 15 E, and 60 N.
    const cells = clipToCells([[8, 58, 12, 59, 16, 61]], 5);
    expect([...cells.keys()].length).toBe(4);
    const ends = new Set<string>();
    let starts = 0;
    for (const pieces of cells.values()) {
      for (const piece of pieces) {
        const xs = piece.filter((_, i) => i % 2 === 0), ys = piece.filter((_, i) => i % 2 === 1);
        // Every point of a piece lies in (or on the edge of) one 5 degree cell.
        expect(Math.floor(Math.max(...xs) / 5 - 1e-9) - Math.floor(Math.min(...xs) / 5 + 1e-9)).toBeLessThanOrEqual(0);
        expect(Math.floor(Math.max(...ys) / 5 - 1e-9) - Math.floor(Math.min(...ys) / 5 + 1e-9)).toBeLessThanOrEqual(0);
        ends.add(piece.slice(-2).map((v) => v.toFixed(9)).join());
        if (ends.has(piece.slice(0, 2).map((v) => v.toFixed(9)).join())) starts++;
      }
    }
    // Each piece but the first starts where another ends: no gap at any edge.
    expect(starts).toBe(3);
  });

  it("cuts long segments so no chord dips under the sphere", () => {
    // The 49th parallel from 123 W to 95 W: 28 degrees, one source segment.
    const p = drawn([[-123, 49, -95, 49]]);
    expect(pairs(p)).toBe(112);
    for (let i = 0; i < p.length; i += 6) {
      const mid = [(p[i]! + p[i + 3]!) / 2, (p[i + 1]! + p[i + 4]!) / 2, (p[i + 2]! + p[i + 5]!) / 2];
      expect(R - Math.hypot(mid[0]!, mid[1]!, mid[2]!)).toBeLessThan(0.001);
    }
  });

  it("puts points where globe.gl does: y up, longitude 0 toward +z, 90 E toward +x", () => {
    const at = (line: number[]) => [...drawn([line]).slice(0, 3)].map((v) => Math.round(v));
    expect(at([0.05, 0, 0.1, 0])).toEqual([0, 0, 100]);
    expect(at([90, 0.05, 90, 0.1])).toEqual([100, 0, 0]);
    expect(at([0, 89.95, 0.1, 89.9])[1]).toBe(100);
  });

  it("drops a segment that jumps across the antimeridian instead of drawing it around the globe", () => {
    expect(pairs(drawn([[179.9, 65, -179.9, 65]]))).toBe(0);
  });

  it("meets its neighbours at any mix of detail steps: simplification keeps the cut points", () => {
    const wiggle = Array.from({ length: 401 }, (_, i) => [8 + i * 0.01, 58 + (i % 2) * 0.003]).flat();
    const cells = [...clipToCells([wiggle], 5).values()];
    expect(cells).toHaveLength(2);
    const fine = cellSegments(cells[0]!, R, 0, 0.25);
    const coarse = cellSegments(cells[1]!, R, 0.056, 0.5);
    const lastFine = [...fine.slice(-3)];
    const firstCoarse = [...coarse.slice(0, 3)];
    const meet = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
    expect(Math.min(meet(lastFine, firstCoarse), meet([...fine.slice(0, 3)], [...coarse.slice(-3)]))).toBeLessThan(1e-4);
    expect(pairs(coarse)).toBeLessThan(pairs(cellSegments(cells[1]!, R, 0, 0.25)) / 10);
  });
});

describe("culling", () => {
  it("skips cells behind the horizon, which the frustum alone would draw through the globe", () => {
    const oslo = cellAt(59.9, 10.7);
    const above = (lat: number, lng: number, altitude: number) => cameraAbove(lat, lng, altitude).camera.position;
    expect(chunkFacesCamera(oslo, above(59.9, 10.75, 0.06), R)).toBe(true);
    expect(chunkFacesCamera(oslo, above(-59.9, -169.25, 0.06), R)).toBe(false);
    expect(chunkFacesCamera(oslo, above(0, 0, 3), R)).toBe(true);
    // At the closest zoom the horizon is 19 degrees away: Oslo is 33 degrees from Cairo, 4 from Copenhagen.
    expect(chunkFacesCamera(oslo, above(30, 31, 0.06), R)).toBe(false);
    expect(chunkFacesCamera(oslo, above(55.7, 12.6, 0.06), R)).toBe(true);
  });

  it("skips cells off screen that still face the camera", () => {
    // At the closest zoom over Oslo the screen spans a few degrees: Stockholm (8 degrees east) faces the camera but is
    // off screen; Oslo's own cell and the one just north of it are on it.
    const { camera, frustum } = cameraAbove(59.91, 10.75, 0.06);
    expect(cellInFrustum(cellAt(59.9, 10.7), frustum, R)).toBe(true);
    expect(cellInFrustum(cellAt(60.5, 10.7), frustum, R)).toBe(true);
    expect(chunkFacesCamera(cellAt(59.3, 18.1), camera.position, R)).toBe(true);
    expect(cellInFrustum(cellAt(59.3, 18.1), frustum, R)).toBe(false);
    // From far out the whole disc is on screen.
    expect(cellInFrustum(cellAt(59.3, 18.1), cameraAbove(50, 10, 2).frustum, R)).toBe(true);
  });
});

describe("detail by zoom", () => {
  const kmPerDeg = (Math.PI * 6371) / 180;

  it("picks the coarsest step under one CSS px, and the file's full detail only up close", () => {
    expect(LOD_TOLERANCES[lodForScale(kmPerPx(0.06, 900))]).toBe(0);
    for (const altitude of [0.06, 0.1, 0.25, 0.5, 0.9, 1.5]) {
      for (const height of [844, 900]) {
        const scale = kmPerPx(altitude, height);
        const lod = lodForScale(scale);
        expect(LOD_TOLERANCES[lod]! * kmPerDeg).toBeLessThanOrEqual(scale);
        // and not needlessly fine: the next step would be over a pixel.
        if (lod < LOD_TOLERANCES.length - 1) expect(LOD_TOLERANCES[lod + 1]! * kmPerDeg).toBeGreaterThan(scale);
      }
    }
    expect(lodForScale(kmPerPx(0.5, 900))).toBeGreaterThan(lodForScale(kmPerPx(0.25, 900)));
  });

  it("draws cells toward the limb coarser than the cell under the camera", () => {
    const { camera } = cameraAbove(50, 10, 0.9);
    const under = cellLod(cellAt(50, 10), camera.position, R, 900, 50);
    const limb = cellLod(cellAt(50, 60), camera.position, R, 900, 50);
    expect(limb).toBeGreaterThan(under);
    expect(cellLod(cellAt(59.9, 10.7), cameraAbove(59.91, 10.75, 0.06).camera.position, R, 900, 50)).toBe(0);
  });

  it("simplifies a line within the tolerance and keeps its ends", () => {
    const wiggle = Array.from({ length: 101 }, (_, i) => [i * 0.01, 60 + (i % 2) * 0.001]).flat();
    const out = simplifyLine(wiggle, 0.002);
    expect(out).toEqual([0, 60, 1, 60]);
    expect(simplifyLine(wiggle, 0.0001)).toHaveLength(wiggle.length);
  });
});
