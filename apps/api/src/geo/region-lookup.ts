import type { CountryCode, LatLng } from "@maptap/shared";

/** "region" is the state or province tier, "county" the county or municipality tier. */
export type RegionLevel = "region" | "county";

export interface RegionHit {
  id: string;
  name: string;
}

/**
 * One administrative unit in a country file, written by scripts/build-regions.ts.
 * `parent` is the index in `units` of the region a county lies in, null for regions and for
 * counties that lie in no region. Polygons are encoded like the country shapes: each ring is a
 * flat list of integers (degrees times `scale`), the first pair [lng, lat] absolute and every
 * later pair a delta. Rings are implicitly closed. The first ring of a polygon is its outline.
 */
export interface RegionUnit {
  id: string;
  level: RegionLevel;
  parent: number | null;
  name: string;
  polygons: number[][][];
}

export interface RegionShapes {
  scale: number;
  country: CountryCode;
  units: RegionUnit[];
}

/** Units per level for each country that has region data. A country left out has none. */
export type RegionTiers = Record<CountryCode, { region: number; county: number }>;

export interface RegionLookup {
  /** The unit of this level under the point, within the given country, or null (no data for this level or country, or the point is outside every unit of the country). */
  lookup(point: LatLng, country: CountryCode, level: RegionLevel): Promise<RegionHit | null>;
  /** Whether this country has polygons for this level at all, so callers can apply the no-data rule. */
  hasLevel(country: CountryCode, level: RegionLevel): boolean;
}

/** A point outside every unit takes the unit with the nearest edge within this distance, as for countries. */
export const REGION_SNAP_KM = 30;

/**
 * Lookup over per-country files, each loaded on first use and kept in memory.
 * The country argument is the country the guess already scored, so a unit always nests in it.
 * A county is searched only among the counties of the region found at the same point, so the
 * county a point gets always belongs to the region it gets, or is that region itself where the
 * region has no county under the point (city-regions such as Prague or Washington DC). So in a
 * country with both tiers, the county is null only where the region is. "Outside every unit"
 * means farther than REGION_SNAP_KM from all of them.
 */
export function createRegionLookup(
  loadCountry: (country: CountryCode) => Promise<RegionShapes | null>,
  tiers: RegionTiers,
): RegionLookup {
  const cache = new Map<CountryCode, Promise<RegionIndex | null>>();
  const hasLevel = (country: CountryCode, level: RegionLevel) => (tiers[country]?.[level] ?? 0) > 0;
  const indexOf = (country: CountryCode) => {
    let entry = cache.get(country);
    if (!entry) {
      entry = loadCountry(country).then((shapes) => (shapes ? indexRegionShapes(shapes) : null));
      entry.catch(() => cache.delete(country));
      cache.set(country, entry);
    }
    return entry;
  };
  return {
    hasLevel,
    async lookup(point, country, level) {
      if (!hasLevel(country, level)) return null;
      const index = await indexOf(country);
      const unit = index ? findUnit(index, point, level) : null;
      if (unit === null) return null;
      const { id, name } = index!.units[unit]!;
      return { id, name };
    },
  };
}

/** Both tiers at one point, for example a city's own coordinates. */
export async function regionsAt(
  regions: RegionLookup,
  point: LatLng,
  country: CountryCode,
): Promise<{ region: RegionHit | null; county: RegionHit | null }> {
  const [region, county] = await Promise.all([
    regions.lookup(point, country, "region"),
    regions.lookup(point, country, "county"),
  ]);
  return { region, county };
}

// ---- index ----------------------------------------------------------------------

const EARTH_RADIUS_KM = 6371.0088;
const KM_PER_DEG = (Math.PI / 180) * EARTH_RADIUS_KM;
const GRID_COLUMNS = 360;

interface IndexedPolygon {
  unit: number;
  /** Bounding box of the outline in scaled integer degrees. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** The delta-encoded rings straight from the file. Decoded while testing, so a loaded country costs no second copy. */
  rings: number[][];
}

export interface RegionIndex {
  scale: number;
  units: RegionUnit[];
  /** Polygons sorted by outline area, smallest first, so an enclave wins over a neighbour that overlaps it after simplification. */
  polygons: IndexedPolygon[];
  /** 1° cell to the polygons whose bounding box touches it, in `polygons` order. */
  grid: Map<number, number[]>;
  /** Per unit: whether some county names it as parent. */
  hasChildren: boolean[];
  hasRegions: boolean;
}

export function indexRegionShapes(shapes: RegionShapes): RegionIndex {
  const { scale, units } = shapes;
  const sized: { polygon: IndexedPolygon; area: number }[] = [];
  units.forEach((unit, u) => {
    for (const rings of unit.polygons) {
      const outline = rings[0]!;
      let x = 0, y = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, area = 0;
      let x0 = 0, y0 = 0;
      for (let i = 0; i < outline.length; i += 2) {
        const px = x, py = y;
        x += outline[i]!;
        y += outline[i + 1]!;
        if (i === 0) [x0, y0] = [x, y];
        else area += px * y - x * py;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      area += x * y0 - x0 * y;
      sized.push({ polygon: { unit: u, minX, minY, maxX, maxY, rings }, area: Math.abs(area) });
    }
  });
  sized.sort((a, b) => a.area - b.area || a.polygon.unit - b.polygon.unit);
  const polygons = sized.map((s) => s.polygon);
  const grid = new Map<number, number[]>();
  polygons.forEach((p, i) => {
    for (let row = cellOf(p.minY, scale); row <= cellOf(p.maxY, scale); row++) {
      for (let col = cellOf(p.minX, scale); col <= cellOf(p.maxX, scale); col++) {
        const key = cellKey(row, col);
        const list = grid.get(key);
        if (list) list.push(i);
        else grid.set(key, [i]);
      }
    }
  });
  const hasChildren = units.map(() => false);
  for (const unit of units) if (unit.parent !== null) hasChildren[unit.parent] = true;
  return { scale, units, polygons, grid, hasChildren, hasRegions: units.some((u) => u.level === "region") };
}

/**
 * Index of the unit of `level` under the point, or null. A county is searched among the
 * children of the region at the point; with no region there, among all counties. Where the
 * region has no county under the point, the region is its own county: city-regions with no
 * counties at all (Prague, Brussels, Washington DC, Beijing) and the gaps in partial county
 * data (Hainan's county-level cities, Uruguay's department capitals).
 */
export function findUnit(index: RegionIndex, point: LatLng, level: RegionLevel): number | null {
  if (level === "region") return find(index, point, (u) => u.level === "region");
  const region = index.hasRegions ? find(index, point, (u) => u.level === "region") : null;
  if (region === null) return find(index, point, (u) => u.level === "county");
  if (!index.hasChildren[region]) return region;
  return find(index, point, (u) => u.parent === region) ?? region;
}

/** Smallest accepted polygon containing the point, else the accepted unit with the nearest edge within REGION_SNAP_KM. */
function find(index: RegionIndex, { lat, lng }: LatLng, accept: (unit: RegionUnit) => boolean): number | null {
  const { scale, polygons, grid, units } = index;
  const x = lng * scale, y = lat * scale;
  for (const i of grid.get(cellKey(cellOf(y, scale), cellOf(x, scale))) ?? []) {
    const p = polygons[i]!;
    if (x < p.minX || x > p.maxX || y < p.minY || y > p.maxY || !accept(units[p.unit]!)) continue;
    if (contains(p.rings, x, y)) return p.unit;
  }
  return nearestEdge(index, lng, lat, accept);
}

/** Even-odd ray casting over every ring, so holes subtract. */
function contains(rings: number[][], x: number, y: number): boolean {
  let inside = false;
  for (const ring of rings) {
    const x0 = ring[0]!, y0 = ring[1]!;
    let xj = x0, yj = y0;
    for (let i = 2; i <= ring.length; i += 2) {
      const last = i === ring.length;
      const xi = last ? x0 : xj + ring[i]!, yi = last ? y0 : yj + ring[i + 1]!;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      xj = xi;
      yj = yi;
    }
  }
  return inside;
}

function nearestEdge(index: RegionIndex, lng: number, lat: number, accept: (unit: RegionUnit) => boolean): number | null {
  const { scale, polygons, grid, units } = index;
  const ky = KM_PER_DEG / scale;
  const kx = (KM_PER_DEG * Math.cos((lat * Math.PI) / 180)) / scale;
  const padLat = REGION_SNAP_KM / KM_PER_DEG;
  const padLng = kx * scale > REGION_SNAP_KM / 180 ? REGION_SNAP_KM / (kx * scale) : 180;
  const x = lng * scale, y = lat * scale, half = 180 * scale;
  const wrap = (d: number) => (d > half ? d - 2 * half : d < -half ? d + 2 * half : d);
  const seen = new Set<number>();
  let best: number | null = null;
  let bestKm = REGION_SNAP_KM;
  const rowLo = Math.max(-90, Math.floor(lat - padLat)), rowHi = Math.min(89, Math.floor(lat + padLat));
  const colLo = Math.floor(lng - padLng), colHi = Math.min(colLo + GRID_COLUMNS - 1, Math.floor(lng + padLng));
  for (let row = rowLo; row <= rowHi; row++) {
    for (let col = colLo; col <= colHi; col++) {
      for (const i of grid.get(cellKey(row, col)) ?? []) {
        if (seen.has(i)) continue;
        seen.add(i);
        const p = polygons[i]!;
        if (!accept(units[p.unit]!)) continue;
        for (const ring of p.rings) {
          const ax0 = wrap(ring[0]! - x) * kx, ay0 = (ring[1]! - y) * ky;
          let rx = ring[0]!, ry = ring[1]!, ax = ax0, ay = ay0;
          for (let a = 2; a <= ring.length; a += 2) {
            const last = a === ring.length;
            let bx = ax0, by = ay0;
            if (!last) {
              rx += ring[a]!;
              ry += ring[a + 1]!;
              bx = wrap(rx - x) * kx;
              by = (ry - y) * ky;
            }
            const km = segmentDistanceKm(ax, ay, bx, by);
            if (km < bestKm) {
              bestKm = km;
              best = p.unit;
            }
            ax = bx;
            ay = by;
          }
        }
      }
    }
  }
  return best;
}

function cellOf(scaled: number, scale: number): number {
  return Math.floor(scaled / scale);
}

/** Columns wrap around the antimeridian, so a snap search across it finds the far side. */
function cellKey(row: number, col: number): number {
  return (row + 90) * GRID_COLUMNS + ((((col + 180) % GRID_COLUMNS) + GRID_COLUMNS) % GRID_COLUMNS);
}

/** Distance from the origin to segment a-b, all in km. */
function segmentDistanceKm(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
  return Math.hypot(ax + t * dx, ay + t * dy);
}
