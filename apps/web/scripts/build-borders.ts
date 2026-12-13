// Builds apps/web/public/borders/{admin0,admin1-major,admin1-minor,admin1-fine}.bin, the globe's country and state or province lines, from
// Natural Earth 10m (public domain), pinned to v5.1.2. For Norway and the other countries in REPLACED, whose first level was reformed
// after Natural Earth's data, the state lines come instead from the Overture divisions the scoring uses (apps/api/data/regions/<CC>.json):
// Natural Earth still has Norway's 19 counties from before the 2020 and 2024 reforms, the scoring the 15 current ones.
// Run from the repo root: node apps/web/scripts/build-borders.ts [--refresh] [--tolerance0=deg] [--tolerance1=deg]
// Downloads are cached in <repo>/.scratch/data-cache/ and treated as data only.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { encodeBorders, type BorderLine } from "../src/globe/borderCodec.ts";
import { simplifyLine } from "../src/globe/simplify.ts";

const WEB_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_CACHE = resolve(WEB_DIR, "../../.scratch/data-cache");
const CACHE_DIR = join(DATA_CACHE, "ne-10m-borders");
const OUT_DIR = join(WEB_DIR, "public/borders");
/** The scoring's region files, written by apps/api/scripts/build-regions.ts from the same Overture release. */
const REGIONS_DIR = resolve(WEB_DIR, "../api/data/regions");

const { values: args } = parseArgs({
  options: {
    refresh: { type: "boolean", default: false },
    // About 220 m and 330 m: under one CSS px at the closest zoom (about 400 m per CSS px on desktop and phone), so
    // the simplified line stays on the drawn one. Halving them adds about 15 percent to the files.
    tolerance0: { type: "string", default: "0.002" },
    tolerance1: { type: "string", default: "0.003" },
  },
});
/** 1/2000 degree, about 55 m. */
const UNITS_PER_DEGREE = 2000;

const NE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson";
const SOURCES = {
  admin0: {
    url: `${NE}/ne_10m_admin_0_boundary_lines_land.geojson`,
    sha256: "74d9c16229c095fde65943a9919e337682f044bcebccb120764f38edf3b70f4a",
  },
  admin1: {
    url: `${NE}/ne_10m_admin_1_states_provinces_lines.geojson`,
    sha256: "1a1f30ccaaf4cc9c4bde34266f0b8cbb955d3a4cf254b756912255f2ec7c75b6",
  },
};

/**
 * Countries whose state lines come from Overture's `region` tier (the scoring's state tier) instead of Natural Earth,
 * because their first level was reformed after Natural Earth's data. Natural Earth code, then the reform.
 */
const REPLACED: Record<string, { a3: string; reform: string }> = {
  NO: { a3: "NOR", reform: "19 counties to 15 (2020 and 2024)" },
  AO: { a3: "AGO", reform: "18 provinces to 21 (2024)" },
  CD: { a3: "COD", reform: "11 provinces to 26 (2015)" },
  CI: { a3: "CIV", reform: "19 regions to 14 districts (2011)" },
  ET: { a3: "ETH", reform: "Sidama, South West, South and Central Ethiopia regions (2020 to 2023)" },
  GH: { a3: "GHA", reform: "10 regions to 16 (2018)" },
  ID: { a3: "IDN", reform: "North Kalimantan (2012) and the Papua split (2022), 33 provinces to 38" },
  KE: { a3: "KEN", reform: "8 provinces to 47 counties (2013)" },
  KZ: { a3: "KAZ", reform: "Shymkent (2018), Abai, Jetisu and Ulytau (2022)" },
  LU: { a3: "LUX", reform: "3 districts abolished, 12 cantons (2015)" },
  LV: { a3: "LVA", reform: "119 municipalities to 43 (2021)" },
  ML: { a3: "MLI", reform: "9 regions to 20 (2016 to 2023)" },
  NP: { a3: "NPL", reform: "14 zones to 7 provinces (2015)" },
  VN: { a3: "VNM", reform: "63 provinces to 34 (2025)" },
};
/**
 * Their regions from Overture divisions, the release build-regions.ts pins. Unsimplified, so neighbouring regions
 * share their boundary vertex for vertex (both come from the same OpenStreetMap ways), which lets the build find each
 * shared edge exactly. A release never changes; the build checks the ids against the scoring's files.
 */
const OVERTURE_RELEASE = "2026-11-18.0";
const OVERTURE = {
  glob: `s3://overturemaps-us-west-2/release/${OVERTURE_RELEASE}/theme=divisions/type=division_area/*.parquet`,
  file: join(DATA_CACHE, "overture-regions", `division_area-region-${OVERTURE_RELEASE}-${Object.keys(REPLACED).sort().join("-")}.jsonl`),
};
/** Natural Earth's names for Norway's old counties that no longer exist. None may reach the build output. */
const OLD_NORWAY_COUNTIES = ["Hedmark", "Oppland", "Sør-Trøndelag", "Nord-Trøndelag", "Aust-Agder", "Vest-Agder", "Hordaland", "Sogn og Fjordane"];
/**
 * A state line that ends on the country's outline within this distance of a drawn country line is a line that meets
 * the national border: Overture's border and Natural Earth's differ by a few hundred metres in Norway and up to a few
 * km elsewhere, so the end is cut or stretched onto the drawn country line. Farther ends are on the coast and stay.
 * Ends at junctions of three regions are never moved.
 */
const BORDER_SNAP_KM = 5;

interface Feature {
  properties: Record<string, unknown>;
  geometry: { type: "LineString"; coordinates: number[][] } | { type: "MultiLineString"; coordinates: number[][][] } | null;
}

async function fetchCached(source: { url: string; sha256: string }): Promise<Feature[]> {
  const file = join(CACHE_DIR, basename(new URL(source.url).pathname));
  if (args.refresh || !existsSync(file)) {
    console.log(`download ${source.url}`);
    const res = await fetch(source.url);
    if (!res.ok) throw new Error(`${source.url}: HTTP ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    verify(file, buf, source.sha256);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, buf);
    renameSync(`${file}.tmp`, file);
  }
  const buf = new Uint8Array(readFileSync(file));
  verify(file, buf, source.sha256);
  return (JSON.parse(new TextDecoder().decode(buf)) as { features: Feature[] }).features;
}

function verify(file: string, buf: Uint8Array, sha256: string): void {
  const sum = createHash("sha256").update(buf).digest("hex");
  if (sum !== sha256) throw new Error(`${file}: sha256 ${sum}, expected ${sha256}`);
}

function linesOf(features: Feature[]): number[][][] {
  return features.flatMap((f) => {
    if (!f.geometry) return [];
    return f.geometry.type === "LineString" ? [f.geometry.coordinates] : f.geometry.coordinates;
  });
}

/** Joins lines that meet end to end, so simplification sees long runs and each line costs its header once. */
function join_(lines: number[][][]): number[][][] {
  const key = (p: number[]) => `${Math.round(p[0]! * UNITS_PER_DEGREE)},${Math.round(p[1]! * UNITS_PER_DEGREE)}`;
  const pending = new Set(lines.filter((l) => l.length >= 2));
  const byEnd = new Map<string, Set<number[][]>>();
  const index = (l: number[][]) => {
    for (const p of [l[0]!, l[l.length - 1]!]) {
      const k = key(p);
      if (!byEnd.has(k)) byEnd.set(k, new Set());
      byEnd.get(k)!.add(l);
    }
  };
  const unindex = (l: number[][]) => {
    for (const p of [l[0]!, l[l.length - 1]!]) byEnd.get(key(p))?.delete(l);
  };
  for (const l of pending) index(l);
  const out: number[][][] = [];
  for (const start of pending) {
    pending.delete(start);
    unindex(start);
    let chain = start.slice();
    for (const atEnd of [true, false]) {
      for (;;) {
        const tip = atEnd ? chain[chain.length - 1]! : chain[0]!;
        const next = [...(byEnd.get(key(tip)) ?? [])][0];
        if (!next) break;
        pending.delete(next);
        unindex(next);
        const forward = key(next[0]!) === key(tip);
        const seg = atEnd ? (forward ? next : next.slice().reverse()) : forward ? next.slice().reverse() : next;
        chain = atEnd ? chain.concat(seg.slice(1)) : seg.slice(0, -1).concat(chain);
      }
    }
    out.push(chain);
  }
  return out;
}

/** Joins, simplifies and writes one file. Returns the lines as written, before quantizing. */
function build(name: string, lines: number[][][], tolerance: number): BorderLine[] {
  const joined = join_(lines);
  const simplified: BorderLine[] = joined.map((l) => simplifyLine(l.flat(), tolerance)).filter((l) => l.length >= 4);
  const bytes = encodeBorders(simplified, UNITS_PER_DEGREE);
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, `${name}.bin`), bytes);
  const before = lines.reduce((n, l) => n + l.length, 0);
  const after = simplified.reduce((n, l) => n + l.length / 2, 0);
  console.log(
    `${name}.bin: ${lines.length} lines joined to ${joined.length}, ${before} points simplified to ${after}, ` +
      `${bytes.length} bytes, ${gzipSync(bytes, { level: 9 }).length} gzipped`,
  );
  return simplified;
}

// ---- Overture regions ----------------------------------------------------------------------------------------------

interface Region {
  id: string;
  country: string;
  name: string;
  /** Polygons, each a list of rings, each a list of [lng, lat]. */
  polygons: number[][][][];
}

/** Pulls the REPLACED countries' region polygons from the pinned Overture release with DuckDB (about 2 min), once, into the cache. */
async function fetchRegions(): Promise<Region[]> {
  const { file, glob } = OVERTURE;
  if (args.refresh || !existsSync(file)) {
    // The API workspace's build-only dependency, as in apps/api/scripts/build-regions.ts.
    const { DuckDBInstance } = await import("@duckdb/node-api");
    console.log(`extract the regions of ${Object.keys(REPLACED).join(", ")} from ${glob} with DuckDB`);
    mkdirSync(dirname(file), { recursive: true });
    const con = await (await DuckDBInstance.create(":memory:")).connect();
    for (const sql of ["INSTALL httpfs", "LOAD httpfs", "INSTALL spatial", "LOAD spatial", "SET s3_region = 'us-west-2'"]) await con.run(sql);
    const countries = Object.keys(REPLACED).map((cc) => `'${cc}'`).join(", ");
    await con.run(`COPY (
      SELECT division_id, country, names.primary AS name, ST_AsGeoJSON(geometry) AS geometry
      FROM read_parquet('${glob}')
      WHERE subtype = 'region' AND class = 'land' AND country IN (${countries})
      ORDER BY country, division_id
    ) TO '${file}.tmp' (FORMAT json)`);
    con.closeSync();
    renameSync(`${file}.tmp`, file);
  }
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const row = JSON.parse(line) as { division_id?: unknown; country?: unknown; name?: unknown; geometry?: { type?: unknown; coordinates?: unknown } };
      const g = row.geometry;
      if (typeof row.division_id !== "string" || typeof row.country !== "string" || typeof row.name !== "string" || !g || !Array.isArray(g.coordinates)) {
        throw new Error(`${file}: unexpected row ${line.slice(0, 120)}`);
      }
      const polygons = (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : null) as number[][][][] | null;
      if (!polygons) throw new Error(`${file}: ${row.name} is a ${String(g.type)}`);
      for (const ring of polygons.flat()) {
        if (!ring.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))) throw new Error(`${file}: ${row.name} has a bad point`);
      }
      return { id: row.division_id, country: row.country, name: row.name, polygons };
    });
}

/** The ids and display names of a country's first-level units in the scoring's file (its state tier). */
function scoredRegions(cc: string): Map<string, string> {
  const file = JSON.parse(readFileSync(join(REGIONS_DIR, `${cc}.json`), "utf8")) as { units: { id: string; level: string; name: string }[] };
  return new Map(file.units.filter((u) => u.level === "region").map((u) => [u.id, u.name]));
}

/**
 * The boundaries between neighbouring regions of one country, each drawn once: every polygon edge that two regions
 * share, chained into lines that break where three regions meet. Edges only one region has (the coast and the
 * national border) are left out; the coast is not drawn and the national border comes from admin0.
 */
interface SharedLine {
  line: number[][];
  pair: [string, string];
  /** Whether the line's start and end are where it meets the outline (the coast or the national border), not a junction. */
  open: [boolean, boolean];
}

function sharedBoundaries(counties: Region[]): SharedLine[] {
  const key = (p: number[]) => `${p[0]},${p[1]}`;
  const point = new Map<string, number[]>();
  const owners = new Map<string, Set<number>>();
  counties.forEach((county, c) => {
    for (const ring of county.polygons.flat()) {
      for (let i = 1; i < ring.length; i++) {
        const a = key(ring[i - 1]!), b = key(ring[i]!);
        if (a === b) continue;
        point.set(a, ring[i - 1]!);
        point.set(b, ring[i]!);
        const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
        if (!owners.has(edge)) owners.set(edge, new Set());
        owners.get(edge)!.add(c);
      }
    }
  });
  // Graph of the shared edges, each labelled with its pair of counties.
  const next = new Map<string, Map<string, string>>(); // node -> neighbour -> pair label
  for (const [edge, set] of owners) {
    if (set.size > 2) throw new Error(`${counties[0]!.country}: an edge belongs to ${set.size} regions, so they overlap`);
    if (set.size !== 2) continue;
    const pair = [...set].sort((x, y) => x - y).join(",");
    const [a, b] = edge.split("|") as [string, string];
    if (!next.has(a)) next.set(a, new Map());
    if (!next.has(b)) next.set(b, new Map());
    next.get(a)!.set(b, pair);
    next.get(b)!.set(a, pair);
  }
  const used = new Set<string>();
  const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const out: SharedLine[] = [];
  const walk = (start: string, first: string) => {
    const pair = next.get(start)!.get(first)!;
    const nodes = [start];
    let prev = start;
    let cur = first;
    used.add(edgeKey(start, first));
    for (;;) {
      nodes.push(cur);
      const ways = next.get(cur)!;
      // Stop at a junction, at an end, or where the pair of counties changes.
      if (ways.size !== 2) break;
      const onward = [...ways].find(([n]) => n !== prev);
      if (!onward || onward[1] !== pair || used.has(edgeKey(cur, onward[0]))) break;
      used.add(edgeKey(cur, onward[0]));
      prev = cur;
      cur = onward[0];
    }
    const [i, j] = pair.split(",").map(Number) as [number, number];
    // A node on only one shared edge is where two regions' boundary meets the outline.
    const open = (n: string) => next.get(n)!.size === 1;
    out.push({ line: nodes.map((n) => point.get(n)!), pair: [counties[i]!.name, counties[j]!.name], open: [open(start), open(cur)] });
  };
  const sorted = [...next.keys()].sort();
  // Lines from every node that is not the inside of a run first, then whatever is left (closed loops: enclaves).
  const isRunInside = (n: string) => {
    const ways = [...next.get(n)!.values()];
    return ways.length === 2 && ways[0] === ways[1];
  };
  for (const pass of [false, true]) {
    for (const n of sorted) {
      if (!pass && isRunInside(n)) continue;
      for (const m of next.get(n)!.keys()) if (!used.has(edgeKey(n, m))) walk(n, m);
    }
  }
  return out;
}

/** Equirectangular km around a reference latitude: fine over the few km a snap looks at. */
const kmX = (lng: number, lat: number) => lng * 111.32 * Math.cos((lat * Math.PI) / 180);
const KM_Y = 110.57;

/** Crossing of segments ab and cd, as the fraction along ab, or null. */
function crossing(a: number[], b: number[], c: number[], d: number[]): number | null {
  const rx = b[0]! - a[0]!, ry = b[1]! - a[1]!, sx = d[0]! - c[0]!, sy = d[1]! - c[1]!;
  const den = rx * sy - ry * sx;
  if (den === 0) return null;
  const t = ((c[0]! - a[0]!) * sy - (c[1]! - a[1]!) * sx) / den;
  const u = ((c[0]! - a[0]!) * ry - (c[1]! - a[1]!) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

/**
 * Makes a state line that ends at the national border end exactly on the drawn country line, so there is neither
 * a gap nor a stub across it. Overture's border and Natural Earth's differ by up to a few hundred metres. If the
 * line's last few km cross the country line, it is cut at the first crossing; otherwise it is stretched to the
 * nearest point of the country line. Ends farther than BORDER_SNAP_KM from any country line are on the coast.
 * Returns how far each end moved (negative when cut), and how far the ends left alone between BORDER_SNAP_KM and three
 * times that are from a country line (likely a border end Natural Earth draws far off), in km, for the log.
 */
function snapToCountryLines({ line, open }: SharedLine, country: BorderLine[]): { line: number[][]; moved: number[]; short: number[] } {
  const near: number[][][] = [];
  const lng0 = Math.min(...line.map((p) => p[0]!)) - 0.2, lng1 = Math.max(...line.map((p) => p[0]!)) + 0.2;
  const lat0 = Math.min(...line.map((p) => p[1]!)) - 0.1, lat1 = Math.max(...line.map((p) => p[1]!)) + 0.1;
  for (const c of country) {
    for (let i = 2; i < c.length; i += 2) {
      const a = [c[i - 2]!, c[i - 1]!], b = [c[i]!, c[i + 1]!];
      if (Math.max(a[0]!, b[0]!) < lng0 || Math.min(a[0]!, b[0]!) > lng1 || Math.max(a[1]!, b[1]!) < lat0 || Math.min(a[1]!, b[1]!) > lat1) continue;
      near.push([a, b]);
    }
  }
  const moved: number[] = [];
  const short: number[] = [];
  let out = line;
  for (const atEnd of [true, false]) {
    if (!open[atEnd ? 1 : 0]) continue;
    const pts = atEnd ? out : out.slice().reverse();
    const end = pts[pts.length - 1]!;
    const lat = end[1]!;
    const dist = (p: number[], q: number[]) => Math.hypot(kmX(p[0]! - q[0]!, lat), (p[1]! - q[1]!) * KM_Y);
    // Nearest point of a country line to the end.
    let best: number[] | null = null;
    let bestKm = Infinity;
    for (const [a, b] of near) {
      const ax = kmX(a![0]!, lat), ay = a![1]! * KM_Y, bx = kmX(b![0]!, lat), by = b![1]! * KM_Y;
      const px = kmX(end[0]!, lat), py = end[1]! * KM_Y;
      const dx = bx - ax, dy = by - ay;
      const len = dx * dx + dy * dy;
      const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
      const km = Math.hypot(px - ax - t * dx, py - ay - t * dy);
      if (km < bestKm) {
        bestKm = km;
        best = [a![0]! + t * (b![0]! - a![0]!), a![1]! + t * (b![1]! - a![1]!)];
      }
    }
    if (!best || bestKm > BORDER_SNAP_KM) {
      if (bestKm < 3 * BORDER_SNAP_KM) short.push(bestKm);
      continue;
    }
    // The tail: the last segments, back to BORDER_SNAP_KM along the line. Cut at its first crossing, from inland.
    let start = pts.length - 1;
    for (let along = 0; start > 0 && along < BORDER_SNAP_KM; start--) along += dist(pts[start]!, pts[start - 1]!);
    let cut: { i: number; p: number[] } | null = null;
    for (let i = start + 1; i < pts.length && !cut; i++) {
      let first: number | null = null;
      for (const [c, d] of near) {
        const t = crossing(pts[i - 1]!, pts[i]!, c!, d!);
        if (t !== null && (first === null || t < first)) first = t;
      }
      if (first !== null) {
        const a = pts[i - 1]!, b = pts[i]!;
        cut = { i, p: [a[0]! + first * (b[0]! - a[0]!), a[1]! + first * (b[1]! - a[1]!)] };
      }
    }
    const snapped = cut ? [...pts.slice(0, cut.i), cut.p] : [...pts, best];
    moved.push(cut ? -dist(end, cut.p) : bestKm);
    out = atEnd ? snapped : snapped.reverse();
  }
  return { line: out, moved, short };
}

/** One country's state lines, from Overture and checked against the scoring's file, snapped to the country lines. */
function regionLines(cc: string, regions: Region[], country: BorderLine[]): number[][][] {
  const scored = scoredRegions(cc);
  if (regions.map((r) => r.id).sort().join() !== [...scored.keys()].sort().join()) {
    throw new Error(`${cc}: the Overture regions (${regions.map((r) => r.name).join(", ")}) are not the scoring's (${[...scored.values()].join(", ")})`);
  }
  // Name lines by the scoring's display names, so the log and the checks speak its words.
  for (const r of regions) r.name = scored.get(r.id)!;
  const shared = sharedBoundaries(regions);
  const named = new Set(shared.flatMap((s) => s.pair));
  const alone = regions.filter((r) => !named.has(r.name)).map((r) => r.name);
  if (cc === "NO") {
    if (alone.length) throw new Error(`NO: no shared boundary for ${alone.join(", ")}`);
    const old = OLD_NORWAY_COUNTIES.filter((n) => named.has(n));
    if (old.length) throw new Error(`NO: old county names in the lines: ${old.join(", ")}`);
  }
  const moves: number[] = [];
  const shorts: number[] = [];
  const lines = shared.map((s) => {
    const { line, moved, short } = snapToCountryLines(s, country);
    moves.push(...moved);
    shorts.push(...short);
    return line;
  });
  const pairs = new Set(shared.map((s) => s.pair.join(" / ")));
  const fmt = (km: number) => `${Math.round(km * 1000)} m`;
  const cuts = moves.filter((m) => m < 0), stretches = moves.filter((m) => m >= 0);
  console.log(
    `  ${cc}: ${regions.length} regions, ${pairs.size} neighbouring pairs, ${shared.length} lines, ${lines.reduce((n, l) => n + l.length, 0)} points` +
      (alone.length ? `, ${alone.length} with no land neighbour (islands)` : "") +
      `. At the national border ${cuts.length} ends cut back (up to ${fmt(-Math.min(0, ...cuts))}) and ${stretches.length} stretched (up to ${fmt(Math.max(0, ...stretches))})` +
      (shorts.length ? `, ${shorts.length} ends left ${shorts.map((km) => km.toFixed(1)).join(", ")} km from a country line` : ""),
  );
  return lines;
}

// ---- build --------------------------------------------------------------------------------------------------------

const admin0 = await fetchCached(SOURCES.admin0);
const admin1 = await fetchCached(SOURCES.admin1);
// Land boundaries of every kind, disputed and lines of control included. Not the markers drawn over lakes and rivers,
// and not lease limits (Guantanamo, Baikonur) or overlay limits (the Korean DMZ's edges, UN buffer zones).
const isCountryEdge = (f: Feature) =>
  f.properties.TYPE !== "Water Indicator" && !/^(Lease|Overlay) limit/.test(String(f.properties.FEATURECLA));
const countryLines = build("admin0", linesOf(admin0.filter(isCountryEdge)), Number(args.tolerance0));
// Every class is a real state or province edge, except the short indicator ticks drawn over water. Natural Earth's
// MIN_ZOOM (the web map zoom a line is meant to show from) splits them in three, so the globe can bring in the big
// units first and keep a continent view readable: US states, Canadian provinces, Russian and Chinese regions, French,
// Italian and Spanish regions, German Länder (2 to 7); Swiss cantons, Austrian Länder, French départements, Italian
// and Spanish provinces (7.7 to 9); British councils and Slovenian municipalities (10 and 11).
// The REPLACED countries' lines come from Overture instead (Norway: Natural Earth's 19 old counties, the scoring's 15
// current ones). Each goes into the file where Natural Earth first showed that country's lines (its lowest MIN_ZOOM):
// Norway stays in the major file (6.7), Latvia's 43 municipalities move up from fine to minor (Natural Earth's
// statistical regions, 9). Svalbard has no county lines in either source.
const fileOf = (zoom: number) => (zoom <= 7 ? 0 : zoom <= 9 ? 1 : 2);
const replacedA3 = new Set(Object.values(REPLACED).map((r) => r.a3));
const isReplaced = (f: Feature) => replacedA3.has(String(f.properties.ADM0_A3));
const minZoom = (f: Feature) => Number(f.properties.MIN_ZOOM);
const tolerance1 = Number(args.tolerance1);
const stateEdges = admin1.filter((f) => f.properties.FEATURECLA !== "Admin-1 boundary indicator");
const files: number[][][][] = [[], [], []];
for (const f of stateEdges) if (!isReplaced(f)) files[fileOf(minZoom(f))]!.push(...linesOf([f]));
const regions = Map.groupBy(await fetchRegions(), (r) => r.country);
console.log(`Overture ${OVERTURE_RELEASE} state lines instead of Natural Earth's:`);
for (const [cc, { a3, reform }] of Object.entries(REPLACED)) {
  const dropped = stateEdges.filter((f) => f.properties.ADM0_A3 === a3);
  if (dropped.length === 0) throw new Error(`${cc}: Natural Earth has no state lines for ${a3}`);
  const level = fileOf(Math.min(...dropped.map(minZoom)));
  const oldNames = new Set(dropped.flatMap((f) => [f.properties.NAME_L, f.properties.NAME_R]).filter(Boolean));
  console.log(`  ${cc}: ${reform}. Natural Earth: ${dropped.length} lines between ${oldNames.size} units dropped, into ${["major", "minor", "fine"][level]}`);
  files[level]!.push(...regionLines(cc, regions.get(cc) ?? [], countryLines));
}
build("admin1-major", files[0]!, tolerance1);
build("admin1-minor", files[1]!, tolerance1);
build("admin1-fine", files[2]!, tolerance1);
