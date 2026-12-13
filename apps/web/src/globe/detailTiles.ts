import * as THREE from "three";

/**
 * NASA GIBS, Blue Marble shaded relief and bathymetry: the base texture's own dataset, so the colors match, in Web
 * Mercator tiles down to level 8 (about 610 m per pixel at the equator, 305 m at Oslo). NASA imagery, no copyright,
 * no key, CORS open, no borders or labels at any level. The KVP form of the URL is the one GIBS serves with
 * `cache-control: public, max-age=259200`. The REST form answers `no-store`.
 */
export const TILE_HOST = "https://gibs.earthdata.nasa.gov";
export const MAX_LEVEL = 8;
const tileUrl = ({ z, x, y }: TileId) =>
  `${TILE_HOST}/wmts/epsg3857/best/wmts.cgi?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0` +
  `&LAYER=BlueMarble_ShadedRelief_Bathymetry&STYLE=default&TILEMATRIXSET=GoogleMapsCompatible_Level8` +
  `&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}&FORMAT=image%2Fjpeg`;

const TILE_PX = 256;
const MAX_MERCATOR_LAT = 85.0511287798;
/** globe.gl's camera has a 50 degree vertical field of view. Ground degrees per CSS px is this times altitude over height. */
const DEG_PER_PX_PER_ALTITUDE = 2 * Math.tan((25 * Math.PI) / 180) * (180 / Math.PI);
/** Wait for the camera to rest before fetching, so a zoom through several levels only fetches the one it stops at. */
const SETTLE_MS = 150;
/** Tiles start once a base texel spans this many CSS px. Below it the base texture is as sharp as the screen. */
const BASE_MAGNIFICATION = 2;
/** The level chosen is the coarsest whose pixel spans at most this many CSS px at the screen center. */
const TILE_MAGNIFICATION = 1.25;
const MAX_IN_FLIGHT = 6;
/** Decoded tiles kept on the GPU: 256 x 256 RGBA plus mipmaps is about 350 kB each, so about 34 MB. */
const CACHE_TILES = 96;
/** Screen sampling step when finding the tiles on screen. A tile thinner than this on screen is left to the base. */
const SAMPLE_PX = 24;
const RETRY_FAILED_MS = 30_000;
/** A vertex every half degree keeps each tile within 60 m of the true sphere. */
const SEGMENT_DEG = 0.5;

interface TileId {
  z: number;
  x: number;
  y: number;
}

type TileState = "queued" | "loading" | "ready" | "failed";

interface Tile extends TileId {
  key: string;
  state: TileState;
  /** Screen distance from the center, in CSS px. Nearer tiles load first. */
  priority: number;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial> | null;
  abort: AbortController | null;
  failedAt: number;
}

export interface TileStats {
  /** Zoom level the view wants, or null while the base texture is enough. */
  level: number | null;
  /** Tiles that cover the screen at that level. */
  wanted: number;
  /** Wanted tiles not loaded or failed yet. */
  pending: number;
  /** Times the layer has looked at a resting camera. */
  updates: number;
  inFlight: number;
  /** Decoded tiles held, shown or not. */
  cached: number;
  /** Tile requests started since the globe mounted. */
  requested: number;
  /** Tile bytes received since the globe mounted. */
  bytes: number;
}

export interface DetailTiles {
  object: THREE.Object3D;
  /** Call on every camera move and resize. Once the camera rests, fetches the tiles on screen or hides them. */
  cameraMoved(): void;
  stats(): TileStats;
  dispose(): void;
}

/**
 * Sharper imagery over the base texture, only where the base is too coarse for the screen.
 *
 * Once the camera rests, the screen is sampled every few px, each sample is cast onto the sphere, and the tiles it
 * lands in at the chosen level are the wanted set: what covers the screen and nothing else. At most a few requests
 * run at once, nearest the screen center first, and a request for a tile that left the screen is aborted. Decoded
 * tiles stay in a small LRU cache. The tiles sit on the base sphere's radius, so pins and picks line up with them.
 * When the base texture is enough again, or a tile fails, the base texture shows through.
 */
export function detailTiles(opts: {
  radius: number;
  camera: THREE.PerspectiveCamera;
  /** CSS px size of the globe's canvas. */
  size: () => { width: number; height: number };
  /** Width in texels of the equirectangular base texture on screen now. */
  baseWidth: () => number;
}): DetailTiles {
  const group = new THREE.Group();
  /** Insertion order is use order: the first entry is the least recently wanted. */
  const cache = new Map<string, Tile>();
  let wanted = new Set<Tile>();
  let queue: Tile[] = [];
  let level: number | null = null;
  let inFlight = 0;
  let requested = 0;
  let bytes = 0;
  let timer = 0;
  let updates = 0;
  let disposed = false;

  const drop = (t: Tile) => {
    t.abort?.abort();
    if (t.mesh) {
      group.remove(t.mesh);
      t.mesh.geometry.dispose();
      t.mesh.material.map?.dispose();
      (t.mesh.material.map?.image as ImageBitmap | undefined)?.close();
      t.mesh.material.dispose();
    }
    cache.delete(t.key);
  };

  const pendingCount = () => [...wanted].filter((t) => t.state === "queued" || t.state === "loading").length;

  /** Shows the wanted tiles. While some are still loading, the tiles shown before stay up, so nothing goes blurry. */
  const sync = () => {
    const pending = pendingCount() > 0;
    for (const t of cache.values()) if (t.mesh) t.mesh.visible = wanted.has(t) || (pending && t.mesh.visible);
    let held = [...cache.values()].filter((t) => t.mesh).length;
    for (const t of cache.values()) {
      if (held <= CACHE_TILES) break;
      if (!t.mesh || t.mesh.visible || wanted.has(t)) continue;
      drop(t);
      held--;
    }
  };

  const load = async (t: Tile) => {
    t.state = "loading";
    t.abort = new AbortController();
    inFlight++;
    requested++;
    try {
      const res = await fetch(tileUrl(t), { signal: t.abort.signal, credentials: "omit" });
      if (!res.ok) throw new Error(`tile ${t.key}: HTTP ${res.status}`);
      const blob = await res.blob();
      bytes += blob.size;
      const bitmap = await createImageBitmap(blob);
      if (disposed || t.abort.signal.aborted) {
        bitmap.close();
        return;
      }
      t.mesh = tileMesh(t, bitmap, opts.radius);
      t.mesh.visible = false;
      group.add(t.mesh);
      t.state = "ready";
    } catch {
      if (t.abort.signal.aborted) return;
      // A failed tile is never drawn, so the base texture shows there. Try again later, not on every camera rest.
      t.state = "failed";
      t.failedAt = performance.now();
    } finally {
      t.abort = null;
      inFlight--;
      if (!disposed) {
        pump();
        sync();
      }
    }
  };

  const pump = () => {
    while (inFlight < MAX_IN_FLIGHT && queue.length) {
      const t = queue.shift()!;
      if (t.state === "queued") void load(t);
    }
  };

  const update = () => {
    updates++;
    const { width, height } = opts.size();
    if (!width || !height) return;
    const { camera, radius } = opts;
    const altitude = camera.position.length() / radius - 1;
    const screenDegPerPx = (DEG_PER_PX_PER_ALTITUDE * altitude) / height;
    const centerLat = Math.asin(camera.position.y / camera.position.length());
    level = chooseLevel(screenDegPerPx, centerLat, opts.baseWidth());

    const next = new Map<string, Tile>();
    if (level !== null) {
      for (const [key, s] of tilesOnScreen(camera, radius, width, height, level)) {
        let t = cache.get(key);
        if (t?.state === "failed" && performance.now() - t.failedAt > RETRY_FAILED_MS) t.state = "queued";
        t ??= { key, ...s.id, state: "queued", priority: 0, mesh: null, abort: null, failedAt: 0 };
        t.priority = s.priority;
        // Re-insert, so the cache's first entries are the ones wanted longest ago.
        cache.delete(key);
        cache.set(key, t);
        next.set(key, t);
      }
    }
    // A request for a tile that left the screen only costs bytes now. Forget it, so it can be asked for again later.
    for (const t of cache.values()) if (t.state === "loading" && !next.has(t.key)) drop(t);
    for (const t of cache.values()) if (t.state === "queued" && !next.has(t.key)) cache.delete(t.key);
    for (const t of cache.values()) {
      if (t.state === "failed" && !next.has(t.key) && performance.now() - t.failedAt > RETRY_FAILED_MS) cache.delete(t.key);
    }
    wanted = new Set(next.values());
    queue = [...wanted].filter((t) => t.state === "queued").sort((a, b) => a.priority - b.priority);
    pump();
    sync();
  };

  return {
    object: group,
    cameraMoved() {
      clearTimeout(timer);
      timer = window.setTimeout(update, SETTLE_MS);
    },
    stats: () => ({
      level,
      wanted: wanted.size,
      pending: pendingCount(),
      updates,
      inFlight,
      cached: [...cache.values()].filter((t) => t.mesh).length,
      requested,
      bytes,
    }),
    dispose() {
      disposed = true;
      clearTimeout(timer);
      for (const t of [...cache.values()]) drop(t);
    },
  };
}

/**
 * The coarsest level whose pixel spans at most TILE_MAGNIFICATION CSS px at the screen center, so between 0.63 and
 * 1.25 px, or null while a base texel spans under BASE_MAGNIFICATION CSS px. Mercator pixels shrink with
 * cos(latitude) on the ground.
 */
export function chooseLevel(screenDegPerPx: number, centerLatRad: number, baseWidth: number): number | null {
  if (360 / baseWidth < BASE_MAGNIFICATION * screenDegPerPx) return null;
  const z = Math.ceil(Math.log2((360 * Math.cos(centerLatRad)) / (TILE_PX * TILE_MAGNIFICATION * screenDegPerPx)));
  return Math.max(0, Math.min(MAX_LEVEL, z));
}

/**
 * The tiles at `z` that the screen shows, keyed `z/x/y`, each with its nearest sample's distance from the screen
 * center. Casts a ray every SAMPLE_PX across the screen (edges included) onto the sphere around the origin.
 */
function tilesOnScreen(camera: THREE.PerspectiveCamera, radius: number, width: number, height: number, z: number) {
  camera.updateMatrixWorld();
  const found = new Map<string, { id: TileId; priority: number }>();
  const origin = camera.position;
  const dir = new THREE.Vector3();
  const n = 2 ** z;
  const steps = (len: number) => Array.from({ length: Math.ceil(len / SAMPLE_PX) + 1 }, (_, i) => Math.min(len, i * SAMPLE_PX));
  for (const sy of steps(height)) {
    for (const sx of steps(width)) {
      dir.set((sx / width) * 2 - 1, 1 - (sy / height) * 2, 0.5).unproject(camera).sub(origin).normalize();
      // Nearest hit of the ray on the sphere: t^2 + 2bt + c = 0.
      const b = origin.dot(dir);
      const disc = b * b - (origin.lengthSq() - radius * radius);
      if (disc < 0) continue;
      const t = -b - Math.sqrt(disc);
      if (t < 0) continue;
      const px = origin.x + dir.x * t;
      const py = origin.y + dir.y * t;
      const pz = origin.z + dir.z * t;
      // globe.gl's frame: y is north, longitude 0 faces +z, east is +x.
      const lat = (Math.asin(Math.max(-1, Math.min(1, py / radius))) * 180) / Math.PI;
      if (Math.abs(lat) > MAX_MERCATOR_LAT) continue;
      const lng = (Math.atan2(px, pz) * 180) / Math.PI;
      const id = tileAt(lat, lng, z, n);
      const key = `${z}/${id.x}/${id.y}`;
      const priority = Math.hypot(sx - width / 2, sy - height / 2);
      const prev = found.get(key);
      if (!prev || priority < prev.priority) found.set(key, { id, priority });
    }
  }
  return found;
}

function tileAt(lat: number, lng: number, z: number, n: number): TileId {
  const phi = (lat * Math.PI) / 180;
  const clamp = (v: number) => Math.max(0, Math.min(n - 1, Math.floor(v)));
  return { z, x: clamp(((lng + 180) / 360) * n), y: clamp(((1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2) * n) };
}

const mercatorLat = (yFraction: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * yFraction))) * 180) / Math.PI;

/** A patch of the sphere covering one tile, with each vertex's texture coordinate placed by the Mercator projection. */
function tileMesh(t: Tile, bitmap: ImageBitmap, radius: number) {
  const n = 2 ** t.z;
  const lng0 = (t.x / n) * 360 - 180;
  const lng1 = ((t.x + 1) / n) * 360 - 180;
  const latN = mercatorLat(t.y / n);
  const latS = mercatorLat((t.y + 1) / n);
  const yN = Math.asinh(Math.tan((latN * Math.PI) / 180));
  const yS = Math.asinh(Math.tan((latS * Math.PI) / 180));
  const cols = Math.max(1, Math.ceil((lng1 - lng0) / SEGMENT_DEG));
  const rows = Math.max(1, Math.ceil((latN - latS) / SEGMENT_DEG));

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  for (let r = 0; r <= rows; r++) {
    const lat = latN + ((latS - latN) * r) / rows;
    const phi = (lat * Math.PI) / 180;
    const v = (yN - Math.asinh(Math.tan(phi))) / (yN - yS);
    for (let c = 0; c <= cols; c++) {
      const lambda = ((lng0 + ((lng1 - lng0) * c) / cols) * Math.PI) / 180;
      const nx = Math.cos(phi) * Math.sin(lambda);
      const ny = Math.sin(phi);
      const nz = Math.cos(phi) * Math.cos(lambda);
      positions.push(nx * radius, ny * radius, nz * radius);
      normals.push(nx, ny, nz);
      // The bitmap is uploaded top row first (flipY off), so v runs from 0 at the north edge.
      uvs.push(c / cols, v);
    }
  }
  const index: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const below = a + cols + 1;
      // Counter-clockwise seen from outside the sphere (north up, east right).
      index.push(a, below, a + 1, a + 1, below, below + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);

  const texture = new THREE.Texture(bitmap);
  texture.flipY = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  // Lit like the base sphere (Phong with no specular), so the colors meet without a seam.
  const material = new THREE.MeshLambertMaterial({ map: texture });
  // Same radius as the base sphere, whose 1 degree facets reach up to 0.004 units past a tile's: at the closest zoom
  // about 100 depth buffer steps. Pull tiles forward by more than that, finer levels furthest, so a finer tile wins
  // over a coarser one still shown while it loads. Nothing else is drawn that close to the surface: markers are HTML.
  material.polygonOffset = true;
  material.polygonOffsetFactor = -1;
  material.polygonOffsetUnits = -(256 + 32 * t.z);
  return new THREE.Mesh(geometry, material);
}
