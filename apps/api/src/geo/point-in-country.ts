import type { CountryCode, LatLng } from "@maptap/shared";
import type { CountryLookup } from "../domain/types.ts";

/**
 * Compact country shapes, written by scripts/build-data.ts.
 * Each ring is a flat list of integers (degrees times `scale`): the first pair is
 * [lng, lat], every later pair is the delta from the previous point. Rings are
 * implicitly closed. In a polygon the first ring is the outline, the rest are holes.
 */
export interface CountryShapes {
  scale: number;
  countries: { code: CountryCode; polygons: number[][][] }[];
}

/** A guess in water this close to a coast counts as that coast's country. */
export const SNAP_KM = 30;

const EARTH_RADIUS_KM = 6371.0088;
const KM_PER_DEG = (Math.PI / 180) * EARTH_RADIUS_KM;

interface IndexedPolygon {
  code: CountryCode;
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
  /** Absolute [lng, lat, lng, lat, ...] per ring. */
  rings: Float64Array[];
}

export function createCountryLookup(shapes: CountryShapes, snapKm: number = SNAP_KM): CountryLookup {
  const polygons = indexPolygons(shapes);
  return ({ lat, lng }: LatLng) => {
    for (const p of polygons) {
      if (lat >= p.minLat && lat <= p.maxLat && lng >= p.minLng && lng <= p.maxLng && contains(p, lng, lat)) {
        return p.code;
      }
    }
    return snapKm > 0 ? nearestCoast(polygons, lng, lat, snapKm) : null;
  };
}

function indexPolygons(shapes: CountryShapes): IndexedPolygon[] {
  const out: IndexedPolygon[] = [];
  for (const { code, polygons } of shapes.countries) {
    for (const encodedRings of polygons) {
      const rings = encodedRings.map((ring) => decodeRing(ring, shapes.scale));
      let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
      for (const ring of rings) {
        for (let i = 0; i < ring.length; i += 2) {
          const x = ring[i]!, y = ring[i + 1]!;
          if (x < minLng) minLng = x;
          if (x > maxLng) maxLng = x;
          if (y < minLat) minLat = y;
          if (y > maxLat) maxLat = y;
        }
      }
      out.push({ code, minLng, minLat, maxLng, maxLat, rings });
    }
  }
  // Smallest first, so an enclave wins over a neighbour that overlaps it after simplification.
  const area = (p: IndexedPolygon) => (p.maxLng - p.minLng) * (p.maxLat - p.minLat);
  return out.sort((a, b) => area(a) - area(b));
}

function decodeRing(encoded: number[], scale: number): Float64Array {
  const ring = new Float64Array(encoded.length);
  let x = 0, y = 0;
  for (let i = 0; i < encoded.length; i += 2) {
    x += encoded[i]!;
    y += encoded[i + 1]!;
    ring[i] = x / scale;
    ring[i + 1] = y / scale;
  }
  return ring;
}

/** Even-odd ray casting over every ring, so holes subtract. */
function contains(p: IndexedPolygon, lng: number, lat: number): boolean {
  let inside = false;
  for (const ring of p.rings) {
    const n = ring.length;
    for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
      const xi = ring[i]!, yi = ring[i + 1]!, xj = ring[j]!, yj = ring[j + 1]!;
      if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/** Country of the closest polygon edge within `snapKm`, measured in a local equirectangular projection. */
function nearestCoast(polygons: IndexedPolygon[], lng: number, lat: number, snapKm: number): CountryCode | null {
  const ky = KM_PER_DEG;
  const kx = KM_PER_DEG * Math.cos((lat * Math.PI) / 180);
  const padLat = snapKm / ky;
  const padLng = kx > snapKm / 180 ? snapKm / kx : 360;
  let best: CountryCode | null = null;
  let bestKm = snapKm;
  for (const p of polygons) {
    if (lat < p.minLat - padLat || lat > p.maxLat + padLat) continue;
    if (!nearLngRange(lng, p.minLng - padLng, p.maxLng + padLng)) continue;
    for (const ring of p.rings) {
      const n = ring.length;
      for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
        const km = segmentDistanceKm(
          wrapLng(ring[j]! - lng) * kx,
          (ring[j + 1]! - lat) * ky,
          wrapLng(ring[i]! - lng) * kx,
          (ring[i + 1]! - lat) * ky,
        );
        if (km < bestKm) {
          bestKm = km;
          best = p.code;
        }
      }
    }
  }
  return best;
}

function nearLngRange(lng: number, lo: number, hi: number): boolean {
  return (lng >= lo && lng <= hi) || (lng + 360 >= lo && lng + 360 <= hi) || (lng - 360 >= lo && lng - 360 <= hi);
}

function wrapLng(d: number): number {
  return d > 180 ? d - 360 : d < -180 ? d + 360 : d;
}

/** Distance from the origin to segment a-b, all in km. */
function segmentDistanceKm(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
  return Math.hypot(ax + t * dx, ay + t * dy);
}
