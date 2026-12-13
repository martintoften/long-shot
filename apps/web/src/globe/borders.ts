import * as THREE from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { decodeBorders, type BorderLine } from "./borderCodec.ts";
import { simplifyLine } from "./simplify.ts";

/**
 * One kind of border. Data loads the first time the camera comes below `loadBelow`, then the lines fade in from
 * `fadeFrom` to fully shown at `fadeTo` (altitudes in globe radii above the surface). Widths are CSS px on screen at
 * any zoom: a core line over a wider casing of the opposite tone, so a line reads over forest, desert, snow and sea.
 */
export interface BorderLevel {
  name: "country" | "state-major" | "state-minor" | "state-fine";
  url: string;
  loadBelow: number;
  fadeFrom: number;
  fadeTo: number;
  core: { color: string; width: number; opacity: number };
  casing: { color: string; width: number; opacity: number };
}

const DEEP_WATER = "#0A1530";
const ICE = "#E7EDF6";
/**
 * Countries: a bright line with a dark edge, the heaviest mark on the globe. Blue Marble is mostly dark forest and
 * sea, where a light line reads best; the dark edge carries it over desert and snow. (A dark line with a light halo
 * was tried first and read as two thin light lines over the Norwegian forest.)
 */
const COUNTRY_LINE = { core: { color: ICE, width: 2, opacity: 0.95 }, casing: { color: DEEP_WATER, width: 5, opacity: 0.6 } };
/** States and provinces: a thin light line with a faint dark edge, so it never competes with a country line. */
const STATE_LINE = { core: { color: ICE, width: 1, opacity: 0.75 }, casing: { color: DEEP_WATER, width: 2.5, opacity: 0.35 } };
const FINE_LINE = { core: { color: ICE, width: 0.75, opacity: 0.6 }, casing: { color: DEEP_WATER, width: 2, opacity: 0.25 } };

/**
 * Drawn in this order, finest first, so country lines lie on top. The fit altitude is about 1.86 on a landscape screen
 * and about 4 on a portrait phone, so the opening globe stays clean. Natural Earth's own scale classes pick the step a line shows at
 * (see scripts/build-borders.ts): US states and other big units come in over a continent, cantons and départements
 * once a few countries fill the screen, and the small units some countries use as their first level only up close.
 */
export const BORDER_LEVELS: readonly BorderLevel[] = [
  { name: "state-fine", url: "/borders/admin1-fine.bin", loadBelow: 0.4, fadeFrom: 0.3, fadeTo: 0.15, ...FINE_LINE },
  { name: "state-minor", url: "/borders/admin1-minor.bin", loadBelow: 0.8, fadeFrom: 0.65, fadeTo: 0.35, ...STATE_LINE },
  { name: "state-major", url: "/borders/admin1-major.bin", loadBelow: 1.1, fadeFrom: 0.9, fadeTo: 0.6, ...STATE_LINE },
  { name: "country", url: "/borders/admin0.bin", loadBelow: 1.8, fadeFrom: 1.5, fadeTo: 1.0, ...COUNTRY_LINE },
];

/**
 * Detail by zoom, built from the file at load. The file is simplified for the closest zoom (about 400 m per CSS px);
 * farther out a pixel spans kilometres, and drawing every point only costs time: over Europe at altitude 0.5 the
 * full detail is about 200,000 segments. Each step's tolerance stays under a CSS px at its lowest altitude
 * (about 6.6 km per px per unit of altitude on a 900 px tall screen). `stepDeg` is the longest drawn piece: a chord
 * of 0.5 degrees sags 60 m under the sphere, within the lines' lift.
 */
export const LODS = [
  { above: 0.7, tolerance: 0.04, stepDeg: 0.5 },
  { above: 0.25, tolerance: 0.014, stepDeg: 0.5 },
  { above: 0, tolerance: 0, stepDeg: 0.25 },
] as const;

export const lodFor = (altitude: number) => LODS.findIndex((l) => altitude > l.above);
/** About 130 m above the surface: clears the tiles' half degree facets without a visible offset at any zoom. */
const LIFT = 2e-5;
/**
 * Chunk size for culling. Every chunk wholly behind the horizon or off screen is skipped. The frustum alone does not
 * do it: looking down at the ocean it still holds the far side of the globe, and the depth test only hides those
 * lines after they cost their draw. In software WebGL (the e2e runs) that took a frame from 0.1 s to 4 s.
 */
const CELL_DEG = 10;

export type BorderState = "idle" | "loading" | "ready" | "failed";

export interface BorderStats {
  /** Per level: whether its data is loaded, how strongly it is drawn now (0 hidden, 1 full), segments at full detail. */
  levels: Record<BorderLevel["name"], { state: BorderState; opacity: number; segments: number }>;
}

export interface GlobeBorders {
  object: THREE.Group;
  /**
   * Call on every camera change and resize, with the camera's position (globe center at the origin) and the canvas
   * size in CSS px. Cheap: a few uniforms, a horizon test per chunk, and a fetch the first time a level is needed.
   */
  update(camera: THREE.Vector3, width: number, height: number): void;
  stats(): BorderStats;
  dispose(): void;
}

/** 0 at or above `from`, 1 at or below `to`, smooth between. */
export function fade(altitude: number, from: number, to: number): number {
  const t = Math.min(1, Math.max(0, (from - altitude) / (from - to)));
  return t * t * (3 - 2 * t);
}

/**
 * Line segments on the sphere, as consecutive xyz pairs, in chunks of `cellDeg` square cells (by each source
 * segment's start), so the renderer can skip every chunk off screen. Each source segment is cut into pieces of at
 * most `stepDeg`, interpolated in longitude and latitude (Natural Earth lines are drawn that way, the 49th parallel
 * stays on the parallel), so no chord dips under the globe. A jump of over 180 degrees in longitude is dropped.
 */
export interface SegmentChunk {
  positions: Float32Array;
  /** Unit vector toward the chunk's middle, and the largest angle (radians) from it to any of its points. */
  center: THREE.Vector3;
  spread: number;
}

export function segmentChunks(lines: BorderLine[], radius: number, cellDeg = CELL_DEG, stepDeg = 0.25): SegmentChunk[] {
  const cells = new Map<number, number[]>();
  let out: number[] = [];
  const push = (lng: number, lat: number) => {
    const phi = (lat * Math.PI) / 180;
    const lambda = (lng * Math.PI) / 180;
    out.push(radius * Math.cos(phi) * Math.sin(lambda), radius * Math.sin(phi), radius * Math.cos(phi) * Math.cos(lambda));
  };
  for (const line of lines) {
    for (let i = 2; i < line.length; i += 2) {
      const lng0 = line[i - 2]!, lat0 = line[i - 1]!, lng1 = line[i]!, lat1 = line[i + 1]!;
      if (Math.abs(lng1 - lng0) > 180) continue;
      const cell = Math.floor((lng0 + 180) / cellDeg) * 1000 + Math.floor((lat0 + 90) / cellDeg);
      if (!cells.has(cell)) cells.set(cell, []);
      out = cells.get(cell)!;
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(lng1 - lng0), Math.abs(lat1 - lat0)) / stepDeg));
      for (let s = 0; s < steps; s++) {
        push(lng0 + ((lng1 - lng0) * s) / steps, lat0 + ((lat1 - lat0) * s) / steps);
        push(lng0 + ((lng1 - lng0) * (s + 1)) / steps, lat0 + ((lat1 - lat0) * (s + 1)) / steps);
      }
    }
  }
  return [...cells.values()].map((c) => {
    const center = new THREE.Vector3();
    const p = new THREE.Vector3();
    for (let i = 0; i < c.length; i += 3) center.add(p.set(c[i]!, c[i + 1]!, c[i + 2]!));
    center.normalize();
    let spread = 0;
    for (let i = 0; i < c.length; i += 3) spread = Math.max(spread, center.angleTo(p.set(c[i]!, c[i + 1]!, c[i + 2]!)));
    return { positions: Float32Array.from(c), center, spread };
  });
}

/**
 * Whether any of a chunk can show: the camera sees the sphere out to the angle acos(R / d) from the point under it,
 * and the chunk reaches `spread` beyond its center. A small margin covers the lines' lift and width.
 */
export function chunkFacesCamera(chunk: Pick<SegmentChunk, "center" | "spread">, camera: THREE.Vector3, radius: number): boolean {
  const d = camera.length();
  if (d <= radius) return true;
  const horizon = Math.acos(radius / d);
  return chunk.center.angleTo(camera) < horizon + chunk.spread + 0.01;
}

/**
 * Country and state or province borders, drawn only when zoomed in. Pure WebGL lines added to the scene beside the
 * globe, so they never take pointer events or raycasts: the hold and the orbit controls see only the globe.
 */
export function globeBorders(opts: { radius: number }): GlobeBorders {
  const group = new THREE.Group();
  group.name = "borders";
  let disposed = false;
  let lastAltitude = Infinity;
  const lastCamera = new THREE.Vector3();

  const levels = BORDER_LEVELS.map((level, i) => {
    // Each pixel is drawn once per material (stencil), so the joints of a see-through line do not show as beads.
    // Refs rise in draw order, so a later material always paints over an earlier one.
    const material = (style: BorderLevel["core"], ref: number) =>
      new LineMaterial({
        color: new THREE.Color(style.color).getHex(),
        linewidth: style.width,
        worldUnits: false,
        transparent: true,
        depthWrite: false,
        stencilWrite: true,
        stencilRef: ref,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilZPass: THREE.ReplaceStencilOp,
        // The detail tiles pull themselves up to 512 depth units toward the camera. Come out in front of them.
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1024,
      });
    const casing = material(level.casing, 2 * i + 1);
    const core = material(level.core, 2 * i + 2);
    const chunks: (Pick<SegmentChunk, "center" | "spread"> & { lod: number; lines: LineSegments2[] })[] = [];
    return { level, casing, core, state: "idle" as BorderState, opacity: 0, segments: 0, chunks };
  });

  const apply = (l: (typeof levels)[number]) => {
    l.opacity = fade(lastAltitude, l.level.fadeFrom, l.level.fadeTo);
    l.casing.opacity = l.opacity * l.level.casing.opacity;
    l.core.opacity = l.opacity * l.level.core.opacity;
    const lod = lodFor(lastAltitude);
    for (const chunk of l.chunks) {
      const visible = l.opacity > 0 && chunk.lod === lod && chunkFacesCamera(chunk, lastCamera, opts.radius);
      for (const line of chunk.lines) line.visible = visible;
    }
  };

  const load = async (l: (typeof levels)[number]) => {
    l.state = "loading";
    try {
      const res = await fetch(l.level.url);
      if (!res.ok) throw new Error(`${l.level.url}: HTTP ${res.status}`);
      const lines = decodeBorders(new Uint8Array(await res.arrayBuffer()));
      if (disposed) return;
      const lodChunks = LODS.flatMap(({ tolerance, stepDeg }, lod) => {
        const simple = tolerance ? lines.map((line) => simplifyLine(line, tolerance)) : lines;
        return segmentChunks(simple, opts.radius * (1 + LIFT), CELL_DEG, stepDeg).map((c) => ({ ...c, lod }));
      });
      for (const { positions, center, spread, lod } of lodChunks) {
        const geometry = new LineSegmentsGeometry();
        geometry.setPositions(positions);
        if (lod === LODS.length - 1) l.segments += positions.length / 6;
        const chunkLines = [l.casing, l.core].map((m, k) => {
          const line = new LineSegments2(geometry, m);
          // Transparent objects draw in render order: finest level first, each level's casing before its core.
          line.renderOrder = 10 + 2 * levels.indexOf(l) + k;
          return line;
        });
        l.chunks.push({ center, spread, lod, lines: chunkLines });
        group.add(...chunkLines);
      }
      l.state = "ready";
      apply(l);
    } catch {
      // No borders is the globe as it was. Try again on a later zoom.
      l.state = "failed";
      setTimeout(() => l.state === "failed" && (l.state = "idle"), 30_000);
    }
  };

  return {
    object: group,
    update(camera, width, height) {
      lastCamera.copy(camera);
      const altitude = camera.length() / opts.radius - 1;
      lastAltitude = altitude;
      for (const l of levels) {
        l.casing.resolution.set(width, height);
        l.core.resolution.set(width, height);
        if (l.state === "idle" && altitude < l.level.loadBelow) void load(l);
        apply(l);
      }
    },
    stats: () => ({
      levels: Object.fromEntries(
        levels.map((l) => [l.level.name, { state: l.state, opacity: l.state === "ready" ? l.opacity : 0, segments: l.segments }]),
      ) as BorderStats["levels"],
    }),
    dispose() {
      disposed = true;
      for (const l of levels) {
        for (const chunk of l.chunks) chunk.lines[0]!.geometry.dispose();
        l.casing.dispose();
        l.core.dispose();
      }
      group.clear();
    },
  };
}
