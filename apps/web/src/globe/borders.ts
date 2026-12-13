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
 * The minor step comes in from 0.5 rather than earlier: over Europe at 0.5 the départements and provinces only made
 * the map busy, while cantons read from about 0.3, where it is now nearly full.
 */
export const BORDER_LEVELS: readonly BorderLevel[] = [
  { name: "state-fine", url: "/borders/admin1-fine.bin", loadBelow: 0.4, fadeFrom: 0.3, fadeTo: 0.15, ...FINE_LINE },
  { name: "state-minor", url: "/borders/admin1-minor.bin", loadBelow: 0.65, fadeFrom: 0.5, fadeTo: 0.28, ...STATE_LINE },
  { name: "state-major", url: "/borders/admin1-major.bin", loadBelow: 1.1, fadeFrom: 0.9, fadeTo: 0.6, ...STATE_LINE },
  { name: "country", url: "/borders/admin0.bin", loadBelow: 1.8, fadeFrom: 1.5, fadeTo: 1.0, ...COUNTRY_LINE },
];

/**
 * Detail steps, as Douglas-Peucker tolerances in degrees (about 111 km each). The file itself is simplified for the
 * closest zoom (about 400 m per CSS px); farther out a pixel spans kilometres and drawing every point only costs time.
 * Each cell on screen takes the coarsest step whose tolerance stays under `PX_TOLERANCE` CSS px where the cell is
 * (see `lodForScale`), so a cell near the limb is coarser than one under the camera. Each step is the last times
 * the square root of 2, so the chosen one is never far under the pixel.
 */
export const LOD_TOLERANCES = [0, 0.005, 0.007, 0.01, 0.014, 0.02, 0.028, 0.04, 0.056, 0.08, 0.112] as const;
/** The longest drawn piece per step: a chord of 0.5 degrees sags 60 m under the sphere, within the lines' lift. */
const stepDeg = (lod: number) => (lod ? 0.5 : 0.25);
export const PX_TOLERANCE = 1;
const EARTH_KM = 6371;
const KM_PER_DEG = (Math.PI * EARTH_KM) / 180;
/** Below this a level is not drawn at all: the last few percent of a fade are invisible but would cost a full draw. */
const MIN_OPACITY = 0.02;
/** About 130 m above the surface: clears the tiles' half degree facets without a visible offset at any zoom. */
const LIFT = 2e-5;
/**
 * Cell size for culling and detail. A cell is drawn only when it is in the camera's frustum and not wholly behind the
 * horizon: looking down at the ocean the frustum alone still holds the far side of the globe, which the depth test
 * hides only after it is drawn. All of a level's visible cells go into one buffer, so a level is two draws (casing,
 * core) however many cells it shows, and the cells can be small enough to cull tightly at the closest zoom.
 */
export const CELL_DEG = 5;

export type BorderState = "idle" | "loading" | "ready" | "failed";

export interface BorderStats {
  /**
   * Per level: whether its data is loaded, how strongly it is drawn now (0 hidden, 1 full), segments at full detail,
   * and segments drawn in the last frame (per pass: the casing and the core draw the same ones).
   */
  levels: Record<BorderLevel["name"], { state: BorderState; opacity: number; segments: number; drawn: number }>;
}

export interface GlobeBorders {
  object: THREE.Group;
  /**
   * Call before each render (the scene's onBeforeRender), when the camera's matrices are final. Does nothing unless
   * the camera, the canvas size or the loaded data changed. Then: a fade per level, a frustum and horizon test per
   * cell, and a refill of a level's buffer only if its set of cells or their detail changed.
   */
  update(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera): void;
  stats(): BorderStats;
  dispose(): void;
}

/** 0 at or above `from`, 1 at or below `to`, smooth between. */
export function fade(altitude: number, from: number, to: number): number {
  const t = Math.min(1, Math.max(0, (from - altitude) / (from - to)));
  return t * t * (3 - 2 * t);
}

/** Ground km under one CSS px, `distance` globe radii from the camera, on a screen `heightPx` CSS px tall. */
export function kmPerPx(distance: number, heightPx: number, fovDeg = 50): number {
  return (2 * Math.tan((fovDeg * Math.PI) / 360) * distance * EARTH_KM) / heightPx;
}

/** The coarsest detail step whose tolerance stays under `px` CSS px where a CSS px covers `kmPerPx` km. */
export function lodForScale(kmPerPixel: number, px = PX_TOLERANCE): number {
  let lod = 0;
  for (let i = 1; i < LOD_TOLERANCES.length; i++) if (LOD_TOLERANCES[i]! * KM_PER_DEG <= kmPerPixel * px) lod = i;
  return lod;
}

const cellKey = (lng: number, lat: number, cellDeg: number) =>
  Math.min(Math.floor((lng + 180) / cellDeg), Math.ceil(360 / cellDeg) - 1) * 1000 + Math.min(Math.floor((lat + 90) / cellDeg), Math.ceil(180 / cellDeg) - 1);

/**
 * Lines cut at the edges of `cellDeg` square cells, by cell. A cut adds a point on the edge (interpolated in longitude
 * and latitude, the way the segment is drawn) that both cells keep, and simplification keeps a piece's ends, so
 * neighbouring cells meet at any mix of detail steps. A jump of over 180 degrees in longitude is dropped.
 */
export function clipToCells(lines: BorderLine[], cellDeg = CELL_DEG): Map<number, BorderLine[]> {
  const cells = new Map<number, BorderLine[]>();
  let piece: BorderLine | null = null;
  let pieceCell = -1;
  const ts: number[] = [];
  for (const line of lines) {
    piece = null;
    for (let i = 2; i < line.length; i += 2) {
      const lng0 = line[i - 2]!, lat0 = line[i - 1]!, lng1 = line[i]!, lat1 = line[i + 1]!;
      if (Math.abs(lng1 - lng0) > 180) {
        piece = null;
        continue;
      }
      // Where the segment crosses a cell edge, as fractions of it.
      ts.length = 0;
      ts.push(0);
      for (const [a, b] of [[lng0, lng1], [lat0, lat1]] as const) {
        if (a === b) continue;
        const lo = Math.min(a, b), hi = Math.max(a, b);
        for (let e = Math.floor(lo / cellDeg + 1) * cellDeg; e < hi; e += cellDeg) ts.push((e - a) / (b - a));
      }
      ts.push(1);
      ts.sort((x, y) => x - y);
      for (let k = 1; k < ts.length; k++) {
        const t0 = ts[k - 1]!, t1 = ts[k]!;
        if (t1 - t0 < 1e-12) continue;
        const tm = (t0 + t1) / 2;
        const cell = cellKey(lng0 + (lng1 - lng0) * tm, lat0 + (lat1 - lat0) * tm, cellDeg);
        if (!piece || cell !== pieceCell) {
          piece = [lng0 + (lng1 - lng0) * t0, lat0 + (lat1 - lat0) * t0];
          pieceCell = cell;
          if (!cells.has(cell)) cells.set(cell, []);
          cells.get(cell)!.push(piece);
        }
        piece.push(lng0 + (lng1 - lng0) * t1, lat0 + (lat1 - lat0) * t1);
      }
    }
  }
  return cells;
}

/**
 * A cell's pieces as line segments on the sphere, consecutive xyz pairs, after simplifying to `tolerance` degrees.
 * Each segment is cut into pieces of at most `stepDeg`, interpolated in longitude and latitude (Natural Earth lines
 * are drawn that way, the 49th parallel stays on the parallel), so no chord dips under the globe.
 */
export function cellSegments(pieces: BorderLine[], radius: number, tolerance: number, stepDeg: number): Float32Array {
  const out: number[] = [];
  const push = (lng: number, lat: number) => {
    const phi = (lat * Math.PI) / 180;
    const lambda = (lng * Math.PI) / 180;
    out.push(radius * Math.cos(phi) * Math.sin(lambda), radius * Math.sin(phi), radius * Math.cos(phi) * Math.cos(lambda));
  };
  for (const raw of pieces) {
    const line = tolerance ? simplifyLine(raw, tolerance) : raw;
    for (let i = 2; i < line.length; i += 2) {
      const lng0 = line[i - 2]!, lat0 = line[i - 1]!, lng1 = line[i]!, lat1 = line[i + 1]!;
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(lng1 - lng0), Math.abs(lat1 - lat0)) / stepDeg));
      for (let s = 0; s < steps; s++) {
        push(lng0 + ((lng1 - lng0) * s) / steps, lat0 + ((lat1 - lat0) * s) / steps);
        push(lng0 + ((lng1 - lng0) * (s + 1)) / steps, lat0 + ((lat1 - lat0) * (s + 1)) / steps);
      }
    }
  }
  return Float32Array.from(out);
}

/** A cell's extent on the sphere: the unit vector toward its middle, and the largest angle (radians) to any point. */
export interface CellBounds {
  center: THREE.Vector3;
  spread: number;
}

export function cellBounds(pieces: BorderLine[]): CellBounds {
  const center = new THREE.Vector3();
  const p = new THREE.Vector3();
  const unit = (lng: number, lat: number) => {
    const phi = (lat * Math.PI) / 180;
    const lambda = (lng * Math.PI) / 180;
    return p.set(Math.cos(phi) * Math.sin(lambda), Math.sin(phi), Math.cos(phi) * Math.cos(lambda));
  };
  for (const l of pieces) for (let i = 0; i < l.length; i += 2) center.add(unit(l[i]!, l[i + 1]!));
  center.normalize();
  let spread = 0;
  for (const l of pieces) for (let i = 0; i < l.length; i += 2) spread = Math.max(spread, center.angleTo(unit(l[i]!, l[i + 1]!)));
  return { center, spread };
}

/**
 * Whether any of a cell can show: the camera sees the sphere out to the angle acos(R / d) from the point under it,
 * and the cell reaches `spread` beyond its center. A small margin covers the lines' lift and width.
 */
export function chunkFacesCamera(chunk: CellBounds, camera: THREE.Vector3, radius: number): boolean {
  const d = camera.length();
  if (d <= radius) return true;
  const horizon = Math.acos(radius / d);
  return chunk.center.angleTo(camera) < horizon + chunk.spread + 0.01;
}

const _sphere = new THREE.Sphere();
const _point = new THREE.Vector3();

/** In the frustum: the cell's bounding sphere (its chord of `spread`, plus a margin) meets it. */
export function cellInFrustum(cell: CellBounds, frustum: THREE.Frustum, radius: number): boolean {
  _sphere.center.copy(cell.center).multiplyScalar(radius);
  _sphere.radius = radius * (2 * Math.sin(Math.min(Math.PI / 2, cell.spread / 2)) + 0.01);
  return frustum.intersectsSphere(_sphere);
}

/**
 * The detail step for a cell: by the ground size of a CSS px at the cell's nearest point to the camera. Under the
 * camera that is its altitude; toward the limb it is farther, so coarser.
 */
export function cellLod(cell: CellBounds, camera: THREE.Vector3, radius: number, heightPx: number, fovDeg: number): number {
  const chord = 2 * radius * Math.sin(cell.spread / 2);
  const near = Math.max(camera.length() - radius, _point.copy(cell.center).multiplyScalar(radius).distanceTo(camera) - chord);
  return lodForScale(kmPerPx(near / radius, heightPx, fovDeg));
}

interface Cell extends CellBounds {
  pieces: BorderLine[];
  /** Segments per detail step, built the first time a step is drawn. */
  lods: (Float32Array | undefined)[];
}

/**
 * Country and state or province borders, drawn only when zoomed in. Pure WebGL lines added to the scene beside the
 * globe, so they never take pointer events or raycasts: the hold and the orbit controls see only the globe.
 */
export function globeBorders(opts: { radius: number }): GlobeBorders {
  const group = new THREE.Group();
  group.name = "borders";
  const radius = opts.radius;
  const lifted = radius * (1 + LIFT);
  let disposed = false;
  /** Camera matrices and canvas size at the last update. A change in any redoes the visibility. */
  const lastKey = new Float32Array(16 + 16 + 2);
  const key = new Float32Array(lastKey.length);
  let dirty = true;
  const frustum = new THREE.Frustum();
  const viewProjection = new THREE.Matrix4();
  const size = new THREE.Vector2();

  const levels = BORDER_LEVELS.map((level, i) => {
    // Each pixel is drawn once per material (stencil), so the joints of a see-through line do not show as beads.
    // Refs rise in draw order, so a later material always paints over an earlier one. Widths are CSS px:
    // LineSegments2 sets the material's resolution to the renderer's viewport, which is in CSS px, before each draw.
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
    // One geometry per level, refilled with the cells on screen. Grown when it is too small, never reallocated else.
    const geometry = new LineSegmentsGeometry();
    const lines = [casing, core].map((m, k) => {
      const line = new LineSegments2(geometry, m);
      // Transparent objects draw in render order: finest level first, each level's casing before its core.
      line.renderOrder = 10 + 2 * i + k;
      // Culled per cell below; the geometry's own bounds would be stale after a refill.
      line.frustumCulled = false;
      line.visible = false;
      return line;
    });
    group.add(...lines);
    return {
      level,
      casing,
      core,
      geometry,
      lines,
      buffer: null as THREE.InstancedInterleavedBuffer | null,
      state: "idle" as BorderState,
      opacity: 0,
      segments: 0,
      drawn: 0,
      cells: [] as Cell[],
      /** Per cell: 0 not drawn, else its detail step + 1. As last filled, and as wanted now. */
      shown: new Int8Array(0),
      want: new Int8Array(0),
    };
  });
  type Level = (typeof levels)[number];

  const fill = (l: Level) => {
    let total = 0;
    for (let c = 0; c < l.cells.length; c++) {
      const lod = l.want[c]! - 1;
      if (lod < 0) continue;
      const cell = l.cells[c]!;
      cell.lods[lod] ??= cellSegments(cell.pieces, lifted, LOD_TOLERANCES[lod]!, stepDeg(lod));
      total += cell.lods[lod]!.length / 6;
    }
    if (total > (l.buffer?.count ?? 0)) {
      // Frees the old buffers on the GPU before the new ones are attached.
      l.geometry.dispose();
      l.buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(Math.ceil(total * 1.5) * 6), 6, 1);
      l.buffer.setUsage(THREE.DynamicDrawUsage);
      l.geometry.setAttribute("instanceStart", new THREE.InterleavedBufferAttribute(l.buffer, 3, 0));
      l.geometry.setAttribute("instanceEnd", new THREE.InterleavedBufferAttribute(l.buffer, 3, 3));
    }
    let at = 0;
    for (let c = 0; c < l.cells.length; c++) {
      const lod = l.want[c]! - 1;
      if (lod < 0) continue;
      l.buffer!.array.set(l.cells[c]!.lods[lod]!, at);
      at += l.cells[c]!.lods[lod]!.length;
    }
    if (l.buffer) {
      l.buffer.clearUpdateRanges();
      l.buffer.addUpdateRange(0, at);
      l.buffer.needsUpdate = true;
    }
    l.geometry.instanceCount = total;
    l.drawn = total;
    l.shown.set(l.want);
  };

  const apply = (l: Level, camera: THREE.Vector3, altitude: number, heightPx: number, fovDeg: number) => {
    l.opacity = fade(altitude, l.level.fadeFrom, l.level.fadeTo);
    l.casing.opacity = l.opacity * l.level.casing.opacity;
    l.core.opacity = l.opacity * l.level.core.opacity;
    const show = l.state === "ready" && l.opacity >= MIN_OPACITY;
    l.want.fill(0);
    if (show) {
      for (let c = 0; c < l.cells.length; c++) {
        const cell = l.cells[c]!;
        if (chunkFacesCamera(cell, camera, radius) && cellInFrustum(cell, frustum, radius)) {
          l.want[c] = cellLod(cell, camera, radius, heightPx, fovDeg) + 1;
        }
      }
      let changed = false;
      for (let c = 0; c < l.want.length && !changed; c++) changed = l.want[c] !== l.shown[c];
      if (changed) fill(l);
    }
    for (const line of l.lines) line.visible = show && l.drawn > 0;
  };

  const load = async (l: Level) => {
    l.state = "loading";
    try {
      const res = await fetch(l.level.url);
      if (!res.ok) throw new Error(`${l.level.url}: HTTP ${res.status}`);
      const lines = decodeBorders(new Uint8Array(await res.arrayBuffer()));
      if (disposed) return;
      for (const pieces of clipToCells(lines).values()) {
        l.cells.push({ ...cellBounds(pieces), pieces, lods: [] });
        for (const piece of pieces) l.segments += piece.length / 2 - 1;
      }
      l.shown = new Int8Array(l.cells.length);
      l.want = new Int8Array(l.cells.length);
      l.state = "ready";
      dirty = true;
    } catch {
      // No borders is the globe as it was. Try again on a later zoom.
      l.state = "failed";
      setTimeout(() => l.state === "failed" && (l.state = "idle"), 30_000);
    }
  };

  return {
    object: group,
    update(renderer, camera) {
      renderer.getSize(size);
      key.set(camera.matrixWorld.elements, 0);
      key.set(camera.projectionMatrix.elements, 16);
      key[32] = size.x;
      key[33] = size.y;
      let same = !dirty;
      for (let i = 0; i < key.length && same; i++) same = key[i] === lastKey[i];
      if (same) return;
      lastKey.set(key);
      dirty = false;

      const position = camera.position;
      const altitude = position.length() / radius - 1;
      frustum.setFromProjectionMatrix(viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      for (const l of levels) {
        if (l.state === "idle" && altitude < l.level.loadBelow) void load(l);
        apply(l, position, altitude, size.y || 1, camera.fov);
      }
    },
    stats: () => ({
      levels: Object.fromEntries(
        levels.map((l) => [
          l.level.name,
          { state: l.state, opacity: l.state === "ready" ? l.opacity : 0, segments: l.segments, drawn: l.lines[0]!.visible ? l.drawn : 0 },
        ]),
      ) as BorderStats["levels"],
    }),
    dispose() {
      disposed = true;
      for (const l of levels) {
        l.geometry.dispose();
        l.casing.dispose();
        l.core.dispose();
      }
      group.clear();
    },
  };
}
