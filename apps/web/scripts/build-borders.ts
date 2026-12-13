// Builds apps/web/public/borders/{admin0,admin1-major,admin1-minor,admin1-fine}.bin, the globe's country and state or province lines, from
// Natural Earth 10m (public domain), pinned to v5.1.2.
// Run from the repo root: node apps/web/scripts/build-borders.ts [--refresh] [--tolerance0=deg] [--tolerance1=deg]
// Downloads are cached in <repo>/.scratch/data-cache/ne-10m-borders/ and treated as data only.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { encodeBorders, type BorderLine } from "../src/globe/borderCodec.ts";
import { simplifyLine } from "../src/globe/simplify.ts";

const WEB_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE_DIR = resolve(WEB_DIR, "../../.scratch/data-cache/ne-10m-borders");
const OUT_DIR = join(WEB_DIR, "public/borders");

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

function build(name: string, lines: number[][][], tolerance: number): void {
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
}

const admin0 = await fetchCached(SOURCES.admin0);
const admin1 = await fetchCached(SOURCES.admin1);
// Land boundaries of every kind, disputed and lines of control included. Not the markers drawn over lakes and rivers,
// and not lease limits (Guantanamo, Baikonur) or overlay limits (the Korean DMZ's edges, UN buffer zones).
const isCountryEdge = (f: Feature) =>
  f.properties.TYPE !== "Water Indicator" && !/^(Lease|Overlay) limit/.test(String(f.properties.FEATURECLA));
build("admin0", linesOf(admin0.filter(isCountryEdge)), Number(args.tolerance0));
// Every class is a real state or province edge, except the short indicator ticks drawn over water. Natural Earth's
// MIN_ZOOM (the web map zoom a line is meant to show from) splits them in three, so the globe can bring in the big
// units first and keep a continent view readable: US states, Canadian provinces, Russian and Chinese regions, French,
// Italian and Spanish regions, German Länder (2 to 7); Swiss cantons, Austrian Länder, French départements, Italian
// and Spanish provinces (7.7 to 9); British councils, Latvian and Slovenian municipalities (10 and 11).
const stateEdges = admin1.filter((f) => f.properties.FEATURECLA !== "Admin-1 boundary indicator");
const minZoom = (f: Feature) => Number(f.properties.MIN_ZOOM);
const tolerance1 = Number(args.tolerance1);
build("admin1-major", linesOf(stateEdges.filter((f) => minZoom(f) <= 7)), tolerance1);
build("admin1-minor", linesOf(stateEdges.filter((f) => minZoom(f) > 7 && minZoom(f) <= 9)), tolerance1);
build("admin1-fine", linesOf(stateEdges.filter((f) => minZoom(f) > 9)), tolerance1);
