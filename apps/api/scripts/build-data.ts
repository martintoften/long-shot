// Builds apps/api/data/{cities,countries,country-shapes}.json from GeoNames and Natural Earth.
// Run: node scripts/build-data.ts [--refresh] [--shapes=10m|50m|110m] [--tolerance=deg] [--snap-km=km] [--out=dir]
// Downloads are cached in <repo>/.scratch/data-cache/<source>/ and treated as data only.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { unzipSync } from "fflate";
import { CONTINENTS, type Continent, type CountryCode } from "@maptap/shared";
import type { City, Country } from "../src/domain/types.ts";
import { createCountryLookup, SNAP_KM, type CountryShapes } from "../src/geo/point-in-country.ts";

const API_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE_DIR = resolve(API_DIR, "../../.scratch/data-cache");

const { values: args } = parseArgs({
  options: {
    refresh: { type: "boolean", default: false },
    shapes: { type: "string", default: "10m" },
    tolerance: { type: "string", default: "0.01" },
    "snap-km": { type: "string", default: String(SNAP_KM) },
    out: { type: "string", default: join(API_DIR, "data") },
  },
});
const SCALE = 1e4; // 4 decimals, about 11 m
const TOLERANCE_DEG = Number(args.tolerance);
const SNAP = Number(args["snap-km"]);

// ---- sources ----------------------------------------------------------------

interface Source {
  name: string;
  url: string;
  /** Exact checksum for pinned files, else a size window for files that change daily. */
  sha256?: string;
  bytes?: [number, number];
}

const GEONAMES = "https://download.geonames.org/export/dump";
const NE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson";
const SOURCES = {
  cities15000: { name: "geonames-cities15000", url: `${GEONAMES}/cities15000.zip`, bytes: [2e6, 10e6] },
  cities500: { name: "geonames-cities500", url: `${GEONAMES}/cities500.zip`, bytes: [8e6, 40e6] },
  countryInfo: { name: "geonames-countryinfo", url: `${GEONAMES}/countryInfo.txt`, bytes: [20e3, 100e3] },
} satisfies Record<string, Source>;
const NE_SOURCES: Record<string, Source> = {
  "110m": { name: "ne-110m", url: `${NE}/ne_110m_admin_0_countries.geojson`, sha256: "6866c877d39cba9c357620878839b336d569f8c662d3cfab4cb1dbe2d39c977f" },
  "50m": { name: "ne-50m", url: `${NE}/ne_50m_admin_0_countries.geojson`, sha256: "3e458fc036ad0a66411f2c1e6cac49c5d7bfb81cb1123bc513b22511a2b7fdeb" },
  "10m": { name: "ne-10m", url: `${NE}/ne_10m_admin_0_countries.geojson`, sha256: "239eec57ac17f100a11e2536cffc56752c318b50ae765b0918ff7aab4ce8f255" },
};

async function fetchCached(source: Source): Promise<Uint8Array> {
  const file = join(CACHE_DIR, source.name, basename(new URL(source.url).pathname));
  if (args.refresh || !existsSync(file)) {
    console.log(`download ${source.url}`);
    const res = await fetch(source.url);
    if (!res.ok) throw new Error(`${source.url}: HTTP ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    verify(source, buf);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, buf);
    renameSync(`${file}.tmp`, file);
  }
  const buf = new Uint8Array(readFileSync(file));
  verify(source, buf);
  return buf;
}

function verify(source: Source, buf: Uint8Array): void {
  if (source.sha256) {
    const sum = createHash("sha256").update(buf).digest("hex");
    if (sum !== source.sha256) throw new Error(`${source.name}: sha256 ${sum}, expected ${source.sha256}`);
  } else if (source.bytes && (buf.length < source.bytes[0] || buf.length > source.bytes[1])) {
    throw new Error(`${source.name}: ${buf.length} bytes, outside ${source.bytes.join("..")}`);
  }
}

function unzipText(zip: Uint8Array, entry: string): string {
  const file = unzipSync(zip, { filter: (f) => f.name === entry })[entry];
  if (!file) throw new Error(`zip entry ${entry} missing`);
  return new TextDecoder().decode(file);
}

// ---- GeoNames -----------------------------------------------------------------

interface CountryInfo extends Country {
  capital: string;
}

function parseCountryInfo(text: string): Map<CountryCode, CountryInfo> {
  const out = new Map<CountryCode, CountryInfo>();
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const f = line.split("\t");
    const [code, name, capital, continent] = [f[0]!, f[4]!.trim(), f[5]!.trim(), f[8]!];
    if (!/^[A-Z]{2}$/.test(code) || !CONTINENTS.includes(continent as Continent)) throw new Error(`countryInfo: bad row ${line}`);
    out.set(code, { code, name, continent: continent as Continent, capital });
  }
  if (out.size < 245) throw new Error(`countryInfo: only ${out.size} rows`);
  return out;
}

/** Populated places a player can be asked about. Leaves out city sections (PPLX), historical, abandoned and destroyed places, settlements (STLMT), and rows with population 0 (the picker weights by population). */
const KEEP_FEATURE_CODES = new Set(["PPL", "PPLA", "PPLA2", "PPLA3", "PPLA4", "PPLA5", "PPLC", "PPLG", "PPLS", "PPLL", "PPLF", "PPLR"]);

interface RawCity extends City {
  featureCode: string;
}

function parseCities(text: string, minRows: number): RawCity[] {
  const out: RawCity[] = [];
  let rows = 0;
  for (const line of text.split("\n")) {
    if (!line) continue;
    rows++;
    const f = line.split("\t");
    if (f[6] !== "P" || !KEEP_FEATURE_CODES.has(f[7]!) || !(Number(f[14]) > 0)) continue;
    out.push({
      id: Number(f[0]),
      name: f[1]!,
      country: f[8]!,
      lat: round4(Number(f[4])),
      lng: round4(Number(f[5])),
      pop: Number(f[14]),
      featureCode: f[7]!,
    });
  }
  if (rows < minRows) throw new Error(`cities: only ${rows} rows`);
  return out;
}

/** English exonyms GeoNames keeps in the local form. Keyed by GeoNames id. */
const NAME_OVERRIDES: Record<number, string> = {
  2886242: "Cologne", // Köln
  104515: "Mecca", // Makkah
  2510911: "Seville", // Sevilla
  2910831: "Hanover", // Hannover
  520555: "Nizhny Novgorod", // Nizhniy Novgorod
  7503195: "Diego Garcia", // "Downtown", the only town of the British Indian Ocean Territory
};

// ---- Natural Earth --------------------------------------------------------------

/** Natural Earth units whose ISO_A2_EH is -99, mapped to the GeoNames code that holds their towns. null drops the unit (no country there). */
const NE_A3_TO_CODE: Record<string, CountryCode | null> = {
  SOL: "SO", // Somaliland
  CYN: "CY", // Northern Cyprus
  CNM: "CY", // Cyprus UN buffer zone
  ESB: "CY", // Dhekelia, GeoNames files it under Cyprus
  WSB: "CY", // Akrotiri
  USG: "CU", // Guantanamo Bay
  KAS: null, // Siachen Glacier
  BRT: null, // Bir Tawil
  SPI: null, // Southern Patagonian Ice Field
  PGA: null, // Spratly Islands
  BJN: null, // Bajo Nuevo Bank
  SER: null, // Serranilla Bank
  SCR: null, // Scarborough Reef
};

type Ring = number[][];
type Polygon = Ring[];
interface Part {
  code: CountryCode;
  feature: string;
  polygon: Polygon;
}

function parseNaturalEarth(text: string, countries: Map<CountryCode, CountryInfo>): Part[] {
  const geo = JSON.parse(text) as {
    features: { properties: Record<string, string>; geometry: { type: string; coordinates: unknown } }[];
  };
  const parts: Part[] = [];
  for (const { properties: p, geometry } of geo.features) {
    const a3 = p.ADM0_A3!;
    const code = p.ISO_A2_EH !== "-99" ? p.ISO_A2_EH! : NE_A3_TO_CODE[a3];
    if (code === undefined) throw new Error(`Natural Earth ${a3} (${p.NAME}) has no ISO code and no mapping`);
    if (code === null) continue;
    if (!countries.has(code)) throw new Error(`Natural Earth ${a3} maps to ${code}, not in countryInfo`);
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates as Polygon] : (geometry.coordinates as Polygon[]);
    const split = SPLIT_AT_PARALLEL[a3];
    for (const polygon of polygons) {
      const feature = `${a3} ${p.NAME}`;
      if (!split) {
        parts.push({ code, feature, polygon });
        continue;
      }
      const clip = (north: boolean) => polygon.map((ring) => clipRing(ring, split.lat, north)).filter((r) => r.length >= 4);
      const [north, south] = [clip(true), clip(false)];
      if (north.length) parts.push({ code, feature, polygon: north });
      if (south.length) parts.push({ code: split.south, feature: `${feature} south of ${split.lat}`, polygon: south });
    }
  }
  return parts;
}

/**
 * Natural Earth draws Morocco de facto, including Western Sahara west of the berm. GeoNames files those
 * towns under EH. Western Sahara's northern border is the parallel 27°40'N, so the part south of it is EH.
 */
const SPLIT_AT_PARALLEL: Record<string, { lat: number; south: CountryCode }> = {
  MAR: { lat: 27 + 40 / 60, south: "EH" },
};

/** Sutherland-Hodgman clip of a closed ring to one side of a parallel. */
function clipRing(ring: Ring, lat: number, north: boolean): Ring {
  const inside = (p: number[]) => (north ? p[1]! >= lat : p[1]! <= lat);
  const out: Ring = [];
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i]!, b = ring[i + 1]!;
    if (inside(a)) out.push(a);
    if (inside(a) !== inside(b)) out.push([a[0]! + ((lat - a[1]!) / (b[1]! - a[1]!)) * (b[0]! - a[0]!), lat]);
  }
  if (out.length > 0) out.push(out[0]!);
  return out;
}

/**
 * Natural Earth folds some territories into their sovereign (Svalbard into Norway, Reunion into France).
 * GeoNames gives them their own code. A polygon part whose cities (inside or snapped to it) all carry
 * one other code takes that code. Unanimity keeps a few mislabelled GeoNames rows from moving a part.
 */
function reassignParts(parts: Part[], cities: RawCity[]): string[] {
  const lookup = createCountryLookup(encodeShapes(parts.map((p, i) => ({ ...p, code: String(i) })), 0), SNAP);
  const voters = parts.map(() => new Set<CountryCode>());
  const votes = parts.map(() => 0);
  for (const c of cities) {
    const i = lookup(c);
    if (i === null) continue;
    voters[Number(i)]!.add(c.country);
    votes[Number(i)]!++;
  }
  const log: string[] = [];
  parts.forEach((part, i) => {
    const [only, ...others] = voters[i]!;
    if (only !== undefined && others.length === 0 && only !== part.code) {
      log.push(`${part.feature}: part ${i} ${part.code} -> ${only} (${votes[i]} cities)`);
      part.code = only;
    }
  });
  return log;
}

/** A 500 m disc around a city, for countries whose Natural Earth shape misses their only towns. */
function discPart(city: RawCity): Part {
  const r = 0.5 / 111.195;
  const ring = Array.from({ length: 25 }, (_, i) => {
    const a = (2 * Math.PI * (i % 24)) / 24;
    return [city.lng + (r * Math.cos(a)) / Math.cos((city.lat * Math.PI) / 180), city.lat + r * Math.sin(a)];
  });
  return { code: city.country, feature: `disc ${city.name}`, polygon: [ring] };
}

/** Douglas-Peucker on one ring, in degrees. Keeps the ring as is when simplifying would collapse it. */
function simplifyRing(ring: Ring, tolerance: number): Ring {
  if (tolerance <= 0 || ring.length <= 4) return ring;
  const keep = new Uint8Array(ring.length);
  keep[0] = keep[ring.length - 1] = 1;
  const stack: [number, number][] = [[0, ring.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let maxD = 0, maxI = -1;
    for (let i = a + 1; i < b; i++) {
      const d = pointSegmentDistance(ring[i]!, ring[a]!, ring[b]!);
      if (d > maxD) [maxD, maxI] = [d, i];
    }
    if (maxD > tolerance) {
      keep[maxI] = 1;
      stack.push([a, maxI], [maxI, b]);
    }
  }
  const out = ring.filter((_, i) => keep[i]);
  return out.length >= 4 ? out : ring;
}

function pointSegmentDistance([px, py]: number[], [ax, ay]: number[], [bx, by]: number[]): number {
  const dx = bx! - ax!, dy = by! - ay!;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px! - ax!) * dx + (py! - ay!) * dy) / len2));
  return Math.hypot(px! - (ax! + t * dx), py! - (ay! + t * dy));
}

/** Quantize, delta-encode and group by code. Rings that collapse below a triangle are dropped. */
function encodeShapes(parts: Part[], tolerance: number): CountryShapes {
  const byCode = new Map<CountryCode, number[][][]>();
  for (const part of parts) {
    const rings: number[][] = [];
    for (const [ri, ring] of part.polygon.entries()) {
      const encoded: number[] = [];
      let px = NaN, py = NaN, n = 0;
      const pts = simplifyRing(ring, tolerance);
      for (let i = 0; i < pts.length - 1; i++) {
        const x = Math.round(pts[i]![0]! * SCALE), y = Math.round(pts[i]![1]! * SCALE);
        if (x === px && y === py) continue;
        encoded.push(n === 0 ? x : x - px, n === 0 ? y : y - py);
        [px, py] = [x, y];
        n++;
      }
      if (n >= 3) rings.push(encoded);
      else if (ri === 0) break; // outline collapsed, drop the polygon
    }
    if (rings.length === 0) continue;
    const list = byCode.get(part.code) ?? [];
    list.push(rings);
    byCode.set(part.code, list);
  }
  const countries = [...byCode].sort(([a], [b]) => (a < b ? -1 : 1)).map(([code, polygons]) => ({ code, polygons }));
  return { scale: SCALE, countries };
}

// ---- build ------------------------------------------------------------------------

function round4(x: number): number {
  return Math.round(x * 1e4) / 1e4;
}

function countBy<T>(items: T[], key: (t: T) => string): [string, number][] {
  const m = new Map<string, number>();
  for (const t of items) m.set(key(t), (m.get(key(t)) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

function writeJsonLines(file: string, rows: unknown[]): number {
  const text = `[\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]\n`;
  writeFileSync(file, text);
  return Buffer.byteLength(text);
}

async function main(): Promise<void> {
  const neSource = NE_SOURCES[args.shapes];
  if (!neSource) throw new Error(`--shapes must be one of ${Object.keys(NE_SOURCES).join(", ")}`);
  const [zip15000, zip500, infoBytes, neBytes] = await Promise.all([
    fetchCached(SOURCES.cities15000),
    fetchCached(SOURCES.cities500),
    fetchCached(SOURCES.countryInfo),
    fetchCached(neSource),
  ]);

  const countries = parseCountryInfo(new TextDecoder().decode(infoBytes));
  const big = parseCities(unzipText(zip15000, "cities15000.txt"), 25_000);
  const small = parseCities(unzipText(zip500, "cities500.txt"), 150_000);
  console.log(`cities15000: ${big.length} populated places kept`);

  // Every country with no city at 15000 gets its capital from cities500, else its most populous place.
  const haveCities = new Set(big.map((c) => c.country));
  const fallback: RawCity[] = [];
  for (const code of countries.keys()) {
    if (haveCities.has(code)) continue;
    const options = small.filter((c) => c.country === code).sort((a, b) => b.pop - a.pop || a.id - b.id);
    const pick = options.find((c) => c.featureCode === "PPLC") ?? options[0];
    if (pick) fallback.push(pick);
  }
  console.log(`fallback capitals: ${fallback.length} (${fallback.map((c) => `${c.name}, ${c.country}`).join("; ")})`);

  // One entry per id, then one entry per (name, country): the most populous wins.
  for (const c of [...big, ...fallback]) c.name = NAME_OVERRIDES[c.id] ?? c.name;
  for (const id of Object.keys(NAME_OVERRIDES)) {
    if (![...big, ...fallback].some((c) => c.id === Number(id))) throw new Error(`NAME_OVERRIDES id ${id} not in the city list`);
  }
  const byId = new Map<number, RawCity>();
  for (const c of [...big, ...fallback]) if (!byId.has(c.id)) byId.set(c.id, c);
  const byName = new Map<string, RawCity>();
  for (const c of [...byId.values()].sort((a, b) => b.pop - a.pop || a.id - b.id)) {
    const key = `${c.country}|${c.name.normalize("NFC").toLowerCase()}`;
    if (!byName.has(key)) byName.set(key, c);
  }
  const candidates = [...byName.values()];
  console.log(`name collisions dropped: ${byId.size - candidates.length}`);

  // Shapes: map codes, move territory parts to their GeoNames code, simplify, encode.
  const parts = parseNaturalEarth(new TextDecoder().decode(neBytes), countries);
  for (const line of reassignParts(parts, candidates)) console.log(`reassign ${line}`);

  // Invariant: a perfect guess earns the country bonus. A city whose own point looks up to another
  // country is dropped. A country that would lose every city gets a disc around its best one instead.
  const check = (shapes: CountryShapes) => {
    const lookup = createCountryLookup(shapes, SNAP);
    const got = candidates.map((c) => lookup(c));
    const passed = candidates.filter((c, i) => got[i] === c.country);
    const failed = candidates.flatMap((city, i) => (got[i] === city.country ? [] : [{ city, got: got[i]! }]));
    return { lookup, passed, failed };
  };
  let shapes = encodeShapes(parts, TOLERANCE_DEG);
  let result = check(shapes);
  const passedCodes = new Set(result.passed.map((c) => c.country));
  const isCapital = (c: RawCity) => Number(c.featureCode === "PPLC");
  const orphans = new Map<CountryCode, { city: RawCity; got: CountryCode | null }>();
  for (const f of result.failed.sort((a, b) => isCapital(b.city) - isCapital(a.city) || b.city.pop - a.city.pop || a.city.id - b.city.id)) {
    if (!passedCodes.has(f.city.country) && !orphans.has(f.city.country)) orphans.set(f.city.country, f);
  }
  for (const [code, { city, got }] of orphans) {
    console.log(`disc ${code}: ${city.name} was ${got ?? "null"}`);
    parts.push(discPart(city));
  }
  if (orphans.size > 0) {
    shapes = encodeShapes(parts, TOLERANCE_DEG);
    result = check(shapes);
  }
  const { lookup, failed } = result;
  const cities: City[] = result.passed
    .map(({ id, name, country, lat, lng, pop }) => ({ id, name, country, lat, lng, pop }))
    .sort((a, b) => a.id - b.id);
  console.log(`invariant drops: ${failed.length} (${failed.filter((f) => f.got === null).length} in open water)`);
  for (const [k, n] of countBy(failed, (f) => `${f.city.country}->${f.got ?? "null"}`)) {
    const names = failed.filter((f) => `${f.city.country}->${f.got ?? "null"}` === k).map((f) => f.city.name);
    console.log(`  ${k}: ${n} (${names.join(", ")})`);
  }

  const shapeCodes = new Set(shapes.countries.map((c) => c.code));
  const cityCodes = new Set(cities.map((c) => c.country));
  const countryList: Country[] = [...countries.values()]
    .filter((c) => shapeCodes.has(c.code) || cityCodes.has(c.code))
    .map(({ code, name, continent }) => ({ code, name, continent }))
    .sort((a, b) => (a.code < b.code ? -1 : 1));

  // Report.
  const missing = [...countries.values()].filter((c) => !cityCodes.has(c.code));
  console.log(`countries with no city: ${missing.length} (${missing.map((c) => `${c.code} ${c.name}`).join("; ")})`);
  console.log(`countries with cities: ${cityCodes.size}, shape codes: ${shapeCodes.size}, countries.json: ${countryList.length}`);
  const continentOf = new Map(countryList.map((c) => [c.code, c.continent]));
  console.log(`cities: ${cities.length}`);
  console.log(`per continent: ${countBy(cities, (c) => continentOf.get(c.country)!).map(([k, n]) => `${k} ${n}`).join(", ")}`);
  console.log(`top 15: ${countBy(cities, (c) => c.country).slice(0, 15).map(([k, n]) => `${k} ${n}`).join(", ")}`);
  const vertices = shapes.countries.reduce((s, c) => s + c.polygons.flat().reduce((t, r) => t + r.length / 2, 0), 0);
  console.log(`shapes: ${shapes.countries.length} codes, ${vertices} vertices`);

  const t0 = performance.now();
  for (const c of cities) lookup(c);
  const t1 = performance.now();
  let seed = 1;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const random = Array.from({ length: 20_000 }, () => ({ lat: (Math.asin(2 * rand() - 1) * 180) / Math.PI, lng: rand() * 360 - 180 }));
  const t2 = performance.now();
  for (const p of random) lookup(p);
  const t3 = performance.now();
  console.log(`lookup: ${(((t1 - t0) / cities.length) * 1000).toFixed(1)} us per city point, ${(((t3 - t2) / random.length) * 1000).toFixed(1)} us per uniform random point`);

  mkdirSync(args.out, { recursive: true });
  const sizes = {
    "cities.json": writeJsonLines(join(args.out, "cities.json"), cities),
    "countries.json": writeJsonLines(join(args.out, "countries.json"), countryList),
    "country-shapes.json": (() => {
      const text = `{"scale":${shapes.scale},"countries":[\n${shapes.countries.map((c) => JSON.stringify(c)).join(",\n")}\n]}\n`;
      writeFileSync(join(args.out, "country-shapes.json"), text);
      return Buffer.byteLength(text);
    })(),
  };
  const total = Object.values(sizes).reduce((a, b) => a + b, 0);
  console.log(`wrote ${args.out}: ${Object.entries(sizes).map(([f, b]) => `${f} ${(b / 1e6).toFixed(2)} MB`).join(", ")}, total ${(total / 1e6).toFixed(2)} MB`);
}

await main();
