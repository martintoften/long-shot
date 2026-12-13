// Builds apps/api/data/regions/<CC>.json, index.json, city-units.json and src/geo/region-loaders.{js,d.ts} from Overture Maps
// divisions (state and county tiers) and geoBoundaries (Brazil's municipalities). See docs/research/regions.md.
// Run: node scripts/build-regions.ts [--refresh] [--names] [--bench]
// --names lists every display name that is not the source's primary or English name. --bench measures the committed files.
// DuckDB is used only here, to pull two subtypes out of the Overture parquet files on S3. Downloads and the
// extract are cached in <repo>/.scratch/regions-build-<source>/ and read as data only.
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { CountryCode, LatLng } from "@maptap/shared";
import type { City, Country } from "../src/domain/types.ts";
import { createCountryLookup, type CountryShapes } from "../src/geo/point-in-country.ts";
import {
  createRegionLookup,
  findUnit,
  indexRegionShapes,
  regionsAt,
  type RegionLevel,
  type RegionLookup,
  type RegionShapes,
  type RegionTiers,
  type RegionUnit,
} from "../src/geo/region-lookup.ts";

const API_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRATCH = resolve(API_DIR, "../../.scratch");
const DATA_DIR = join(API_DIR, "data");
const OUT_DIR = join(DATA_DIR, "regions");
const LOADERS_FILE = join(API_DIR, "src/geo/region-loaders.js");
const CITY_UNITS_FILE = join(OUT_DIR, "city-units.json");

const { values: args } = parseArgs({
  options: {
    refresh: { type: "boolean", default: false },
    bench: { type: "boolean", default: false },
    names: { type: "boolean", default: false },
  },
});
const SCALE = 1e4; // 4 decimals, about 11 m, as for the country shapes
const TOLERANCE_DEG = 0.01; // Douglas-Peucker, at most about 1.1 km
/** Cities' own units come from the unsimplified geometry, quantized to about 1 m. See writeCityUnits. */
const FULL_SCALE = 1e5;

// ---- sources ----------------------------------------------------------------------

const OVERTURE_RELEASE = "2026-11-18.0";
/** The text the app must show for these files. The region files are a database under ODbL 1.0. */
const ATTRIBUTION =
  "Regions © OpenStreetMap contributors and Overture Maps Foundation, ODbL 1.0, with data from geoBoundaries, Esri Community Maps contributors and LINZ (CC BY 4.0). " +
  "Brazil's municipalities from geoBoundaries (CC BY 3.0 IGO), source IBGE.";
const OVERTURE_GLOB = `s3://overturemaps-us-west-2/release/${OVERTURE_RELEASE}/theme=divisions/type=division_area/*.parquet`;
/** Rows of the pinned release with class land. A release never changes, so any other count is a broken pull. */
const OVERTURE_ROWS: Record<RegionLevel, number> = { region: 3931, county: 38932 };
const OVERTURE_EXTRACT = join(SCRATCH, "regions-build-overture", `division_area-${OVERTURE_RELEASE}.jsonl`);

/** geoBoundaries gbOpen BRA ADM2 (IBGE 2020, CC BY 3.0 IGO), from a content-addressed snapshot. */
const GB_BRA = {
  url: "https://www.geoboundaries.org/data/snapshots/1c423398df24ddf6e730b116567d2181c9782778d0459c3f3b76ca2f9f12b6bc/gbOpen/BRA/ADM2/geoBoundaries-BRA-ADM2_simplified.geojson",
  sha256: "b07128fc50c635a60b2c6bef90be3d4604e846990f0b4863ebb7c337fc2478cf",
  file: join(SCRATCH, "regions-build-geoboundaries", "geoBoundaries-BRA-ADM2_simplified.geojson"),
  features: 5570,
};

/**
 * Overture country codes we leave out: disputed slivers (Gaza and Hebron governorates, Paracel and
 * Spratly districts, the southern Kurils) and units with no country. Kosovo (XK) is a country here.
 */
const DROP_OVERTURE_COUNTRY = (code: string | null) => code === null || (code.startsWith("X") && code !== "XK");

/** Display names for the few units the naming rules below cannot name well. Keyed by Overture division id. */
const NAME_OVERRIDES: Record<string, string> = {
  "f1a9eceb-86fd-434f-aa7d-dde9d755d27a": "Central Tzoumerka", // GR, the English name has a Greek "Μ"
  "4341c7f1-fcc6-4aeb-b695-a60349ab91bf": "Martuni", // AM, Մարտունի համայնք
  "4fbbd88e-7672-422b-890a-ca57e2cc12b7": "Arevut", // AM, Արևուտ համայնք
  "abbecc14-5978-4a93-b152-a3dadf62f97a": "Geomdan-gu", // KR, 검단구
};

async function extractOverture(): Promise<void> {
  if (!args.refresh && existsSync(OVERTURE_EXTRACT)) return;
  const { DuckDBInstance } = await import("@duckdb/node-api");
  mkdirSync(dirname(OVERTURE_EXTRACT), { recursive: true });
  const tmp = `${OVERTURE_EXTRACT}.tmp`;
  console.log(`extract ${OVERTURE_GLOB} (region and county, class land) with DuckDB`);
  const t0 = performance.now();
  const db = await DuckDBInstance.create(":memory:");
  const con = await db.connect();
  for (const sql of ["INSTALL httpfs", "LOAD httpfs", "INSTALL spatial", "LOAD spatial", "SET s3_region = 'us-west-2'"]) await con.run(sql);
  // A light pre-simplification (0.001°, about 100 m) keeps the extract near 300 MB instead of several GB.
  await con.run(`COPY (
    SELECT division_id, country, region, subtype, names.primary AS name, names.common AS common,
           ST_AsGeoJSON(ST_SimplifyPreserveTopology(geometry, 0.001)) AS geometry
    FROM read_parquet('${OVERTURE_GLOB}')
    WHERE subtype IN ('region', 'county') AND class = 'land'
    ORDER BY division_id
  ) TO '${tmp}' (FORMAT json)`);
  con.closeSync();
  renameSync(tmp, OVERTURE_EXTRACT);
  console.log(`extracted in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
}

async function fetchGeoBoundaries(): Promise<Uint8Array> {
  if (args.refresh || !existsSync(GB_BRA.file)) {
    console.log(`download ${GB_BRA.url}`);
    const res = await fetch(GB_BRA.url);
    if (!res.ok) throw new Error(`${GB_BRA.url}: HTTP ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    verifySha(buf);
    mkdirSync(dirname(GB_BRA.file), { recursive: true });
    writeFileSync(`${GB_BRA.file}.tmp`, buf);
    renameSync(`${GB_BRA.file}.tmp`, GB_BRA.file);
  }
  const buf = new Uint8Array(readFileSync(GB_BRA.file));
  verifySha(buf);
  return buf;
}

function verifySha(buf: Uint8Array): void {
  const sum = createHash("sha256").update(buf).digest("hex");
  if (sum !== GB_BRA.sha256) throw new Error(`geoBoundaries BRA: sha256 ${sum}, expected ${GB_BRA.sha256}`);
}

// ---- parsing (untrusted input) -----------------------------------------------------

type Ring = number[][];
type Polygon = Ring[];

interface Unit {
  id: string;
  level: RegionLevel;
  /** Country as the source gives it. */
  sourceCountry: string;
  /** ISO 3166-2 code from Overture, used only to cross-check the geometric parent. */
  isoCode: string | null;
  /** Source names: Overture primary plus its common names by language, or the geoBoundaries name. */
  names: { primary: string | null; common: Record<string, string> };
  /** Display name, set once the unit is placed in a country. */
  name: string;
  /** Simplified, quantized, delta-encoded polygons. */
  polygons: number[][][];
  /** The source polygons unsimplified, at FULL_SCALE, for cities' own units only. */
  fullPolygons: number[][][];
  country: CountryCode;
  parent: Unit | null;
}

const GERS_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Polygons of a GeoJSON geometry. Throws on anything that is not finite lng/lat pairs in range. */
function polygonsOf(geometry: unknown, where: string): Polygon[] {
  const g = geometry as { type?: unknown; coordinates?: unknown; geometries?: unknown };
  const list =
    g?.type === "Polygon" ? [g.coordinates]
    : g?.type === "MultiPolygon" ? (g.coordinates as unknown[])
    : g?.type === "GeometryCollection" && Array.isArray(g.geometries) ? g.geometries.flatMap((m) => polygonsOf(m, where))
    : null;
  if (!Array.isArray(list)) {
    if (g?.type === "LineString" || g?.type === "MultiLineString" || g?.type === "Point" || g?.type === "MultiPoint") return [];
    throw new Error(`${where}: unexpected geometry ${String(g?.type)}`);
  }
  for (const polygon of list) {
    if (!Array.isArray(polygon)) throw new Error(`${where}: bad polygon`);
    for (const ring of polygon) {
      if (!Array.isArray(ring)) throw new Error(`${where}: bad ring`);
      for (const p of ring) {
        const [x, y] = p as number[];
        if (!Array.isArray(p) || typeof x !== "number" || typeof y !== "number" || !(Math.abs(x) <= 180) || !(Math.abs(y) <= 90)) {
          throw new Error(`${where}: bad coordinate ${JSON.stringify(p)}`);
        }
      }
    }
  }
  return list as Polygon[];
}

function stringMap(v: unknown, where: string): Record<string, string> {
  if (v === null || v === undefined) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw new Error(`${where}: expected a map, got ${JSON.stringify(v)}`);
  const out: Record<string, string> = {};
  for (const [k, s] of Object.entries(v)) {
    const value = optionalString(s, `${where}.${k}`);
    if (value !== null) out[k] = value;
  }
  return out;
}

function optionalString(v: unknown, where: string): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") throw new Error(`${where}: expected a string, got ${JSON.stringify(v)}`);
  return v;
}

async function readOverture(): Promise<{ units: Unit[]; skipped: string[] }> {
  const units: Unit[] = [];
  const skipped: string[] = [];
  const counts: Record<RegionLevel, number> = { region: 0, county: 0 };
  const lines = createInterface({ input: createReadStream(OVERTURE_EXTRACT, "utf8"), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line) continue;
    const row = JSON.parse(line) as Record<string, unknown>;
    const id = row.division_id;
    const level = row.subtype;
    if (typeof id !== "string" || !GERS_ID.test(id)) throw new Error(`overture: bad division_id ${JSON.stringify(id)}`);
    if (level !== "region" && level !== "county") throw new Error(`overture ${id}: bad subtype ${JSON.stringify(level)}`);
    counts[level]++;
    const country = optionalString(row.country, `overture ${id} country`);
    const geometry = typeof row.geometry === "string" ? JSON.parse(row.geometry) : row.geometry;
    const source = polygonsOf(geometry, `overture ${id}`);
    const polygons = encodePolygons(source, TOLERANCE_DEG, SCALE);
    const names = { primary: optionalString(row.name, `overture ${id} name`), common: stringMap(row.common, `overture ${id} common`) };
    if (DROP_OVERTURE_COUNTRY(country)) {
      skipped.push(`${country ?? "null"} ${level} ${names.common.en ?? names.primary}`);
      continue;
    }
    if (polygons.length === 0) {
      skipped.push(`${country} ${level} ${names.common.en ?? names.primary}: no polygon after simplification`);
      continue;
    }
    if (!/^[A-Z]{2}$/.test(country!)) throw new Error(`overture ${id}: bad country ${country}`);
    units.push({
      id,
      level,
      sourceCountry: country!,
      isoCode: optionalString(row.region, `overture ${id} region`),
      names,
      name: "",
      polygons,
      fullPolygons: encodePolygons(source, 0, FULL_SCALE),
      country: country!,
      parent: null,
    });
  }
  for (const level of ["region", "county"] as const) {
    if (counts[level] !== OVERTURE_ROWS[level]) throw new Error(`overture: ${counts[level]} ${level} rows, expected ${OVERTURE_ROWS[level]}`);
  }
  return { units, skipped };
}

function readGeoBoundaries(bytes: Uint8Array): Unit[] {
  const geo = JSON.parse(new TextDecoder().decode(bytes)) as { features?: unknown };
  if (!Array.isArray(geo.features) || geo.features.length !== GB_BRA.features) throw new Error(`geoBoundaries BRA: expected ${GB_BRA.features} features`);
  const units: Unit[] = [];
  for (const f of geo.features as { properties?: Record<string, unknown>; geometry?: unknown }[]) {
    const shapeId = f.properties?.shapeID, name = f.properties?.shapeName;
    if (typeof shapeId !== "string" || !/^[0-9A-Z]+$/.test(shapeId)) throw new Error(`geoBoundaries BRA: bad shapeID ${JSON.stringify(shapeId)}`);
    if (typeof name !== "string") throw new Error(`geoBoundaries BRA ${shapeId}: bad shapeName`);
    const source = polygonsOf(f.geometry, `geoBoundaries ${shapeId}`);
    const polygons = encodePolygons(source, TOLERANCE_DEG, SCALE);
    if (polygons.length === 0) throw new Error(`geoBoundaries BRA ${shapeId}: no polygon after simplification`);
    units.push({ id: `gb-BRA-${shapeId}`, level: "county", sourceCountry: "BR", isoCode: null, names: { primary: name, common: {} }, name: "", polygons, fullPolygons: encodePolygons(source, 0, FULL_SCALE), country: "BR", parent: null });
  }
  return units;
}

// ---- geometry ------------------------------------------------------------------------

/** Douglas-Peucker on one ring, in degrees. Keeps the ring as is when simplifying would collapse it. */
function simplifyRing(ring: Ring, tolerance: number): Ring {
  if (ring.length <= 4) return ring;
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

/** Simplify (tolerance 0 keeps every vertex), quantize and delta-encode, as for the country shapes. Rings that collapse below a triangle are dropped. */
function encodePolygons(polygons: Polygon[], tolerance: number, scale: number): number[][][] {
  const out: number[][][] = [];
  for (const polygon of polygons) {
    const rings: number[][] = [];
    for (const [ri, ring] of polygon.entries()) {
      const encoded: number[] = [];
      let px = NaN, py = NaN, n = 0;
      const pts = tolerance > 0 ? simplifyRing(ring, tolerance) : ring;
      for (let i = 0; i < pts.length - 1; i++) {
        const x = Math.round(pts[i]![0]! * scale), y = Math.round(pts[i]![1]! * scale);
        if (x === px && y === py) continue;
        encoded.push(n === 0 ? x : x - px, n === 0 ? y : y - py);
        [px, py] = [x, y];
        n++;
      }
      if (n >= 3) rings.push(encoded);
      else if (ri === 0) break; // outline collapsed, drop the polygon
    }
    if (rings.length > 0) out.push(rings);
  }
  return out;
}

function decode(encoded: number[]): number[] {
  const out: number[] = [];
  let x = 0, y = 0;
  for (let i = 0; i < encoded.length; i += 2) out.push((x += encoded[i]!) / SCALE, (y += encoded[i + 1]!) / SCALE);
  return out;
}

function ringAreaDeg2(ring: number[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) a += ring[j]! * ring[i + 1]! - ring[i]! * ring[j + 1]!;
  return Math.abs(a / 2);
}

/**
 * A point inside the unit's largest polygon: the midpoint of the widest inside stretch along a few
 * parallels. Used to place a unit in a country and a county in a region.
 */
function pointOnSurface(unit: Unit): LatLng {
  const polygons = unit.polygons.map((p) => p.map(decode));
  const largest = polygons.reduce((a, b) => (ringAreaDeg2(b[0]!) > ringAreaDeg2(a[0]!) ? b : a));
  let minY = Infinity, maxY = -Infinity;
  for (let i = 1; i < largest[0]!.length; i += 2) [minY, maxY] = [Math.min(minY, largest[0]![i]!), Math.max(maxY, largest[0]![i]!)];
  let best = { lat: (minY + maxY) / 2, lng: largest[0]![0]!, width: -1 };
  for (const f of [0.5, 0.3, 0.7, 0.15, 0.85]) {
    const y = minY + f * (maxY - minY) + 1e-7; // off the quantization grid, so no vertex lies on the line
    const xs: number[] = [];
    for (const ring of largest) {
      for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
        const [xi, yi, xj, yj] = [ring[i]!, ring[i + 1]!, ring[j]!, ring[j + 1]!];
        if (yi > y !== yj > y) xs.push(xi + ((y - yi) * (xj - xi)) / (yj - yi));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const width = xs[k + 1]! - xs[k]!;
      if (width > best.width) best = { lat: y, lng: (xs[k]! + xs[k + 1]!) / 2, width };
    }
  }
  return { lat: best.lat, lng: best.lng };
}

// ---- assembly ------------------------------------------------------------------------

function shapesOf(country: string, units: Unit[], parentIndex?: Map<Unit, number>, full = false): RegionShapes {
  return {
    scale: full ? FULL_SCALE : SCALE,
    country,
    units: units.map((u) => ({
      id: u.id,
      level: u.level,
      parent: u.parent && parentIndex ? (parentIndex.get(u.parent) ?? null) : null,
      name: u.name,
      polygons: full ? u.fullPolygons : u.polygons,
    })),
  };
}

function groupBy<T, K>(items: T[], key: (t: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>();
  for (const t of items) {
    const k = key(t);
    const list = m.get(k);
    if (list) list.push(t);
    else m.set(k, [t]);
  }
  return m;
}

const LATIN = /^[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]+$/u;
const isLatin = (s: string) => LATIN.test(s) && /\p{Script=Latin}/u.test(s);
const clean = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();
/** Languages tried, in order, when neither the primary nor the English name is in Latin script. */
const FALLBACK_LANGUAGES = ["fr", "es", "de", "pt", "it", "nl"];

/**
 * Display name in Latin script. In order: a hand override, the primary name, the English name, the
 * Latin words of a mixed-script primary ("嘉模堂區 Nossa Senhora do Carmo"), a transliteration of a
 * Cyrillic primary, another language's Latin name (Tunisia has French), "Zone N" for a bare number
 * (Qatar's zones). A name with letters of two scripts, such as an English name with a Cyrillic "а",
 * is not Latin and is skipped.
 */
function displayName(unit: Unit, country: CountryCode): string | null {
  const primary = clean(unit.names.primary ?? "");
  const common = Object.fromEntries(Object.entries(unit.names.common).map(([k, v]) => [k, clean(v)]));
  const others = Object.keys(common).filter((k) => !FALLBACK_LANGUAGES.includes(k)).sort();
  const candidates = [
    NAME_OVERRIDES[unit.id],
    primary,
    common.en,
    latinPart(primary),
    /\p{Script=Cyrillic}/u.test(primary) ? transliterate(primary, country) : undefined,
    ...[...FALLBACK_LANGUAGES, ...others].map((k) => common[k]),
    /^[\d-]+$/.test(primary) ? `Zone ${primary}` : undefined,
  ];
  return candidates.find((n): n is string => n !== undefined && isLatin(n)) ?? null;
}

/** The longest run of Latin words inside a name that also has other scripts. */
function latinPart(name: string): string | undefined {
  let best: string | undefined;
  for (const part of name.split("/")) {
    let run: string[] = [];
    for (const word of [...part.split(" "), ""]) {
      if (word && LATIN.test(word)) {
        run.push(word);
        continue;
      }
      const text = run.join(" ").trim();
      if (isLatin(text) && text.length > (best?.length ?? 0)) best = text;
      run = [];
    }
  }
  return best;
}

const CYRILLIC: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l",
  м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh",
  щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
  і: "i", ї: "yi", є: "ye", ґ: "g", // Ukrainian
  ә: "a", ғ: "gh", қ: "q", ң: "ng", ө: "o", ұ: "u", ү: "u", һ: "h", // Kazakh
};
/** Ukrainian national transliteration differs from Russian for these letters. */
const CYRILLIC_UA: Record<string, string> = { г: "h", и: "y", й: "i" };
/**
 * Unit-type words in Cyrillic names, dropped from the display name. A district word after the name
 * ("Целинский район", "Тұран ауданы") becomes "District", as in Overture's English names. One before
 * the name ("городской округ Бийск") and city administration words are only dropped.
 */
const CYRILLIC_DISTRICT_WORDS = "муниципальный округ|муниципальный район|городской округ|міський округ|управленческий округ|район|ауданы";
const CYRILLIC_TYPE_WORDS = new RegExp(`(^|\\s)(${CYRILLIC_DISTRICT_WORDS}|зато|қалалық әкімдігі|қ\\.ә\\.)(?=\\s|$)`, "giu");
const CYRILLIC_DISTRICT_LAST = new RegExp(`\\s(${CYRILLIC_DISTRICT_WORDS})$`, "iu");

/** Readable Latin form of a Cyrillic unit name, in the style of Overture's English names ("Zapadnodvinsky District"). */
function transliterate(name: string, country: CountryCode): string {
  const district = CYRILLIC_DISTRICT_LAST.test(name);
  const rest = name.replace(CYRILLIC_TYPE_WORDS, " ").replace(/\s+/g, " ").trim();
  const table = country === "UA" ? { ...CYRILLIC, ...CYRILLIC_UA } : CYRILLIC;
  let out = "";
  for (const ch of rest) {
    const lower = ch.toLowerCase();
    const latin = table[lower];
    if (latin === undefined) out += ch;
    else out += ch === lower ? latin : latin.charAt(0).toUpperCase() + latin.slice(1);
  }
  if (country !== "UA") out = out.replace(/(iy|yy)\b/g, "y");
  return district ? `${out} District` : out;
}

const label = (u: Unit) => u.names.common.en ?? u.names.primary ?? u.id;

const byId = (a: Unit, b: Unit) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

async function build(): Promise<void> {
  await extractOverture();
  const gbBytes = await fetchGeoBoundaries();
  const cities = JSON.parse(readFileSync(join(DATA_DIR, "cities.json"), "utf8")) as City[];
  const countries = JSON.parse(readFileSync(join(DATA_DIR, "countries.json"), "utf8")) as Country[];
  const lookupCountry = createCountryLookup(JSON.parse(readFileSync(join(DATA_DIR, "country-shapes.json"), "utf8")) as CountryShapes);
  const knownCountries = new Set(countries.map((c) => c.code));

  const { units: overture, skipped } = await readOverture();
  console.log(`overture: ${overture.length} units kept, ${skipped.length} left out (${skipped.join("; ")})`);
  const overtureBrCounties = overture.filter((u) => u.sourceCountry === "BR" && u.level === "county");
  if (overtureBrCounties.length > 0) throw new Error(`overture has ${overtureBrCounties.length} BR counties now, revisit the geoBoundaries fill`);
  const brazil = readGeoBoundaries(gbBytes);
  const regions = overture.filter((u) => u.level === "region").sort(byId);
  const counties = [...overture.filter((u) => u.level === "county"), ...brazil].sort(byId);
  const pos = new Map<Unit, LatLng>([...regions, ...counties].map((u) => [u, pointOnSurface(u)]));

  // Territories: Overture files some under their sovereign (Svalbard under Norway). A region whose cities
  // all carry one other code, and whose inside point the country lookup also gives to that code, moves to it.
  const moved: string[] = [];
  const vote = (units: Unit[]) => {
    const index = indexRegionShapes(shapesOf("ZZ", units));
    const voters = units.map(() => new Set<CountryCode>());
    for (const c of cities) {
      const u = findUnit(index, c, units[0]!.level);
      if (u !== null) voters[u]!.add(c.country);
    }
    units.forEach((unit, i) => {
      const [only, ...others] = voters[i]!;
      if (only === undefined || others.length > 0 || only === unit.country) return;
      if (lookupCountry(pos.get(unit)!) !== only) return;
      moved.push(`${unit.level} ${label(unit)} ${unit.country} -> ${only}`);
      unit.country = only;
    });
  };
  vote(regions);

  // Nesting: a county's region is the region of its source country under the county's inside point.
  // The county then follows its region's (possibly moved) country.
  const regionsBySource = groupBy(regions, (u) => u.sourceCountry);
  const regionIndexBySource = new Map([...regionsBySource].map(([cc, list]) => [cc, { list, index: indexRegionShapes(shapesOf(cc, list)) }]));
  const orphans: Unit[] = [];
  let isoChecked = 0, isoDisagree = 0;
  for (const county of counties) {
    const entry = regionIndexBySource.get(county.sourceCountry);
    const r = entry ? findUnit(entry.index, pos.get(county)!, "region") : null;
    if (r === null) {
      orphans.push(county);
      continue;
    }
    county.parent = entry!.list[r]!;
    county.country = county.parent.country;
    if (county.isoCode && county.parent.isoCode) {
      isoChecked++;
      if (county.isoCode !== county.parent.isoCode) isoDisagree++;
    }
  }
  if (orphans.length > 0) vote(orphans);
  console.log(`nesting: ${counties.length - orphans.length} counties placed in a region, ${orphans.length} without one; ISO 3166-2 code agrees for ${isoChecked - isoDisagree} of ${isoChecked}`);
  for (const line of moved) console.log(`moved ${line}`);

  // Group by country, keep known countries, and drop a tier with fewer than 2 units (it says nothing).
  const all = [...regions, ...counties].filter((u) => {
    if (knownCountries.has(u.country)) return true;
    console.log(`left out ${u.level} ${label(u)}: country ${u.country} is not in countries.json`);
    return false;
  });
  const files = new Map<CountryCode, Unit[]>();
  for (const [cc, units] of [...groupBy(all, (u) => u.country)].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const tier = groupBy(units, (u) => u.level);
    const keep = (level: RegionLevel) => ((tier.get(level)?.length ?? 0) >= 2 ? (tier.get(level) ?? []) : []);
    const kept = [...keep("region"), ...keep("county")];
    const keptSet = new Set(kept);
    for (const u of kept) if (u.parent && !keptSet.has(u.parent)) u.parent = null;
    if (kept.length > 0) files.set(cc, kept);
  }

  // Names: Latin script only. A name two units of one tier share in a country gets its region's name.
  const unnamed: string[] = [];
  const derived: string[] = [];
  for (const units of files.values()) {
    for (const u of units) {
      const name = displayName(u, u.country);
      if (name === null) unnamed.push(`${u.id} ${u.country} ${u.level} ${JSON.stringify(u.names)}`);
      else if (name !== clean(u.names.primary ?? "") && name !== clean(u.names.common.en ?? "")) derived.push(`${u.id} ${u.country} ${u.names.primary} -> ${name}`);
      u.name = name ?? "";
    }
  }
  if (unnamed.length > 0) throw new Error(`no Latin name, add to NAME_OVERRIDES:\n${unnamed.join("\n")}`);
  console.log(`names: ${derived.length} not the primary or English name (list them with --names)`);
  if (args.names) for (const line of derived) console.log(`  ${line}`);
  // A region name that every unit of the group shares tells them no further apart, so such a group keeps its name
  // (Kupang city and Kupang regency, both in Nusa Tenggara Timur; a First Nation reserve in several parcels).
  let qualified = 0, sameRegion = 0;
  for (const units of files.values()) {
    for (const group of groupBy(units, (u) => `${u.level}|${u.name.toLowerCase()}`).values()) {
      if (group.length < 2) continue;
      if (new Set(group.map((u) => u.parent)).size === 1) {
        sameRegion += group.length;
        continue;
      }
      for (const u of group) {
        if (u.parent) {
          u.name = `${u.name}, ${u.parent.name}`;
          qualified++;
        }
      }
    }
  }
  console.log(`names: ${qualified} shared names qualified with their region, ${sameRegion} kept as they share the region too`);

  // Write.
  mkdirSync(OUT_DIR, { recursive: true });
  const shapesByCountry = new Map<CountryCode, RegionShapes>();
  const tiers: RegionTiers = {};
  const bytes = new Map<CountryCode, number>();
  const polygons = new Map<CountryCode, number>();
  for (const [cc, units] of files) {
    units.sort((a, b) => (a.level === b.level ? byId(a, b) : a.level === "region" ? -1 : 1));
    const shapes = shapesOf(cc, units, new Map(units.map((u, i) => [u, i])));
    const text = `{"scale":${shapes.scale},"country":"${cc}","units":[\n${shapes.units.map((u) => JSON.stringify(u)).join(",\n")}\n]}\n`;
    writeFileSync(join(OUT_DIR, `${cc}.json`), text);
    shapesByCountry.set(cc, shapes);
    bytes.set(cc, Buffer.byteLength(text));
    tiers[cc] = { region: units.filter((u) => u.level === "region").length, county: units.filter((u) => u.level === "county").length };
    polygons.set(cc, units.reduce((n, u) => n + u.polygons.length, 0));
  }
  for (const f of readdirSync(OUT_DIR)) {
    if (f !== "index.json" && f !== "city-units.json" && f.endsWith(".json") && !files.has(f.slice(0, -5))) rmSync(join(OUT_DIR, f));
  }

  // Invariant: a city's own point resolves in every tier its country has. Count the ones that do not.
  const regionLookup = createRegionLookup(async (cc) => shapesByCountry.get(cc) ?? null, tiers);
  const stats = await cityStats(regionLookup, cities);
  const index = {
    source: `Overture Maps divisions ${OVERTURE_RELEASE} (region, county; class land), Brazil counties from geoBoundaries gbOpen BRA ADM2`,
    license: ATTRIBUTION,
    simplify: `Douglas-Peucker ${TOLERANCE_DEG} deg, coordinates times ${SCALE}`,
    /** Per country: units per tier, polygons, file bytes, and its cities whose own point gets no region or no county. */
    countries: Object.fromEntries(
      [...files.keys()].map((cc) => [cc, { ...tiers[cc]!, polygons: polygons.get(cc)!, bytes: bytes.get(cc)!, ...(stats.get(cc) ?? { cities: 0, noRegion: 0, noCounty: 0 }) }]),
    ),
  };
  writeFileSync(join(OUT_DIR, "index.json"), `${JSON.stringify(index, null, 1)}\n`);
  // Plain JavaScript with a declaration beside it: tsc reads only the declaration, so it never parses
  // 30 MB of JSON to infer types (that took typecheck from about 5 to 30 s).
  const header = "// Generated by scripts/build-regions.ts. Do not edit.\n";
  writeFileSync(
    LOADERS_FILE,
    [
      header + "// One import per country, each a literal path, so a bundler can trace and ship every file.",
      "export const REGION_LOADERS = {",
      ...[...files.keys()].map((cc) => `  ${cc}: () => import("../../data/regions/${cc}.json", { with: { type: "json" } }),`),
      "};",
      "",
    ].join("\n"),
  );
  writeFileSync(
    LOADERS_FILE.replace(/\.js$/, ".d.ts"),
    [
      header + 'import type { CountryCode } from "@maptap/shared";',
      'import type { RegionShapes } from "./region-lookup.ts";',
      "",
      "export declare const REGION_LOADERS: Partial<Record<CountryCode, () => Promise<{ default: RegionShapes }>>>;",
      "",
    ].join("\n"),
  );

  // Report.
  const total = [...bytes.values()].reduce((a, b) => a + b, 0);
  const largest = [...bytes].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const sorted = [...bytes.values()].sort((a, b) => a - b);
  console.log(`wrote ${files.size} country files, ${(total / 1e6).toFixed(2)} MB, median ${(sorted[sorted.length >> 1]! / 1e3).toFixed(0)} KB, largest ${largest.map(([cc, b]) => `${cc} ${(b / 1e6).toFixed(2)} MB`).join(", ")}`);
  const ccs = Object.keys(tiers);
  console.log(`tiers: region in ${ccs.filter((cc) => tiers[cc]!.region > 0).length} countries (${ccs.reduce((s, cc) => s + tiers[cc]!.region, 0)} units), county in ${ccs.filter((cc) => tiers[cc]!.county > 0).length} (${ccs.reduce((s, cc) => s + tiers[cc]!.county, 0)} units)`);
  const sum = (k: "noRegion" | "noCounty") => [...stats.values()].reduce((s, v) => s + v[k], 0);
  console.log(`cities with no region, in a country with regions: ${sum("noRegion")} (research: 1)`);
  console.log(`cities with no county, in a country with counties: ${sum("noCounty")} (research: 191)`);
  for (const [cc, s] of [...stats].filter(([, s]) => s.noRegion + s.noCounty > 0).sort((a, b) => b[1].noRegion + b[1].noCounty - a[1].noRegion - a[1].noCounty)) {
    console.log(`  ${cc}: ${s.noRegion} no region, ${s.noCounty} no county, of ${s.cities}`);
  }
  const noData = (level: RegionLevel) => cities.filter((c) => !regionLookup.hasLevel(c.country, level)).length;
  console.log(`cities in a country with no region tier: ${noData("region")}, with no county tier: ${noData("county")}`);
  await writeCityUnits(files, tiers, regionLookup, cities, countries);
}

async function cityStats(regions: RegionLookup, cities: City[]): Promise<Map<CountryCode, { cities: number; noRegion: number; noCounty: number }>> {
  const out = new Map<CountryCode, { cities: number; noRegion: number; noCounty: number }>();
  for (const c of cities) {
    const s = out.get(c.country) ?? { cities: 0, noRegion: 0, noCounty: 0 };
    const { region, county } = await regionsAt(regions, c, c.country);
    s.cities++;
    if (region === null && regions.hasLevel(c.country, "region")) s.noRegion++;
    if (county === null && regions.hasLevel(c.country, "county")) s.noCounty++;
    out.set(c.country, s);
  }
  return out;
}

// ---- cities' own units ------------------------------------------------------------

type CityTruth = Record<RegionLevel, Unit | null>;

/**
 * Writes data/regions/city-units.json: the region and county under every city's own point, from the unsimplified
 * polygons. The shipped files are simplified to about 1 km, so a city near a boundary can fall in the
 * neighbour there (Tokyo's point, in Shinjuku, falls in Shibuya). Same units, ids, nesting and rules as
 * the lookup (findUnit, gated by the tiers), only the polygons differ. "Unsimplified" is the cached source:
 * the Overture extract (pre-simplified at 0.001°, about 100 m) and geoBoundaries' BRA file.
 */
async function writeCityUnits(files: Map<CountryCode, Unit[]>, tiers: RegionTiers, simplified: RegionLookup, cities: City[], countries: Country[]): Promise<void> {
  const hasLevel = (cc: CountryCode, level: RegionLevel) => (tiers[cc]?.[level] ?? 0) > 0;
  const truth = new Map<number, CityTruth>();
  for (const [cc, list] of groupBy(cities, (c) => c.country)) {
    const units = files.get(cc) ?? [];
    const index = indexRegionShapes(shapesOf(cc, units, new Map(units.map((u, i) => [u, i])), true));
    const at = (c: City, level: RegionLevel) => {
      const i = hasLevel(cc, level) ? findUnit(index, c, level) : null;
      return i === null ? null : units[i]!;
    };
    for (const c of list) truth.set(c.id, { region: at(c, "region"), county: at(c, "county") });
  }

  // How far the simplified lookup is off for the cities' own points.
  const continentOf = new Map(countries.map((c) => [c.code, c.continent]));
  type Tally = { cities: number; region: number; county: number };
  const tally = (m: Map<string, Tally>, key: string) => m.get(key) ?? m.set(key, { cities: 0, region: 0, county: 0 }).get(key)!;
  const byContinent = new Map<string, Tally>(), byCountry = new Map<string, Tally>();
  const total: Tally = { cities: 0, region: 0, county: 0 };
  const differ: { city: City; level: RegionLevel; was: string; now: string }[] = [];
  const missing = { region: 0, county: 0 };
  let either = 0;
  for (const city of cities) {
    const t = truth.get(city.id)!;
    const s = await regionsAt(simplified, city, city.country);
    const rows = [total, tally(byContinent, continentOf.get(city.country)!), tally(byCountry, city.country)];
    for (const row of rows) row.cities++;
    let any = false;
    for (const level of ["region", "county"] as const) {
      if (t[level] === null && hasLevel(city.country, level)) missing[level]++;
      if ((t[level]?.id ?? null) === (s[level]?.id ?? null)) continue;
      any = true;
      for (const row of rows) row[level]++;
      differ.push({ city, level, was: s[level]?.name ?? "none", now: t[level]?.name ?? "none" });
    }
    if (any) either++;
  }
  const inTier = (level: RegionLevel) => cities.filter((c) => hasLevel(c.country, level)).length;
  const line = (k: string, t: Tally) => `  ${k}: region ${t.region}, county ${t.county}, of ${t.cities}`;
  console.log(`city units: the simplified lookup of a city's own point differs from the unsimplified polygons for ${total.region} of ${inTier("region")} cities in the region tier, ${total.county} of ${inTier("county")} in the county tier, ${either} cities in either`);
  for (const [k, t] of [...byContinent].sort(([a], [b]) => (a < b ? -1 : 1))) console.log(line(k, t));
  console.log("  worst 15 countries:");
  for (const [k, t] of [...byCountry].sort((a, b) => b[1].region + b[1].county - a[1].region - a[1].county || (a[0] < b[0] ? -1 : 1)).slice(0, 15)) console.log(line(k, t));
  console.log("  largest cities that differ:");
  for (const d of differ.sort((a, b) => b.city.pop - a.city.pop || a.city.id - b.city.id).slice(0, 10)) {
    console.log(`    ${d.city.name}, ${d.city.country} (${d.city.lat}, ${d.city.lng}), ${d.level}: simplified ${d.was}, unsimplified ${d.now}`);
  }
  console.log(`city units: ${missing.region} cities with no region, ${missing.county} with no county, where their country has the tier`);

  // Write: the units cities fall in, sorted by id, then one [city id, region, county] row per city, by id, indexing into them.
  const used = [...new Set([...truth.values()].flatMap((t) => [t.region, t.county]))].filter((u): u is Unit => u !== null).sort(byId);
  const slot = new Map(used.map((u, i) => [u, i]));
  const rows = [...truth].sort(([a], [b]) => a - b).map(([id, t]) => JSON.stringify([id, t.region && slot.get(t.region)!, t.county && slot.get(t.county)!]));
  const text = [
    "{",
    `"source":${JSON.stringify("scripts/build-regions.ts: the region and county under each city's own point, from the unsimplified polygons. units: [id, name] as in data/regions/<CC>.json. cities: [city id, region, county], each an index into units or null.")},`,
    `"units":[\n${used.map((u) => JSON.stringify([u.id, u.name])).join(",\n")}\n],`,
    `"cities":[\n${rows.join(",\n")}\n]`,
    "}",
    "",
  ].join("\n");
  writeFileSync(CITY_UNITS_FILE, text);
  console.log(`wrote ${CITY_UNITS_FILE.slice(API_DIR.length + 1)}: ${used.length} units, ${rows.length} cities, ${(Buffer.byteLength(text) / 1e6).toFixed(2)} MB`);
}

// ---- bench ---------------------------------------------------------------------------

/** Cold load, lookup speed and heap of the committed files through the default lookup, the way a server sees them. */
async function bench(): Promise<void> {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const index = JSON.parse(readFileSync(join(OUT_DIR, "index.json"), "utf8")) as { countries: Record<CountryCode, { bytes: number }> };
  const cities = JSON.parse(readFileSync(join(DATA_DIR, "cities.json"), "utf8")) as City[];
  const bySize = Object.entries(index.countries).sort((a, b) => a[1].bytes - b[1].bytes);
  const median = bySize[bySize.length >> 1]![0];
  gc();
  const before = process.memoryUsage();
  const { regionLookup } = await import("../src/geo/region-data.ts");
  const first = (cc: CountryCode) => cities.find((c) => c.country === cc)!;
  for (const cc of ["RU", median]) {
    const t0 = performance.now();
    await regionLookup.lookup(first(cc), cc, "region");
    console.log(`cold ${cc} (${(index.countries[cc]!.bytes / 1e6).toFixed(2)} MB): ${(performance.now() - t0).toFixed(0)} ms import, parse and index`);
  }
  const t0 = performance.now();
  for (const c of cities) await regionsAt(regionLookup, c, c.country);
  console.log(`first pass over all ${cities.length} cities, loading every country: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  gc();
  const after = process.memoryUsage();
  console.log(`heap +${((after.heapUsed - before.heapUsed) / 1e6).toFixed(0)} MB, array buffers +${((after.arrayBuffers - before.arrayBuffers) / 1e6).toFixed(0)} MB after loading all countries`);
  for (const level of ["region", "county"] as const) {
    let n = 0;
    const t1 = performance.now();
    for (let round = 0; round < 3; round++) for (const c of cities) if (await regionLookup.lookup(c, c.country, level)) n++;
    console.log(`${level}: ${(((performance.now() - t1) / (3 * cities.length)) * 1000).toFixed(1)} us per lookup, warm, 3 rounds (${n / 3} hits)`);
  }
}

await (args.bench ? bench() : build());
