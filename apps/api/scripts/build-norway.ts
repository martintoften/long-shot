// Builds apps/api/data/norway-places.json, the Norway-only places of the daily bonus round, from GeoNames.
// Run: node scripts/build-norway.ts [--refresh] [--out=file]
// Downloads are cached in <repo>/.scratch/data-cache/<source>/ and treated as data only. Same cache, same bytes out.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { unzipSync } from "fflate";
import { haversineKm } from "@maptap/shared";
import { createCountryLookup, type CountryShapes } from "../src/geo/point-in-country.ts";
import { createRegionLookup, type RegionHit, type RegionShapes } from "../src/geo/region-lookup.ts";

const API_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE_DIR = resolve(API_DIR, "../../.scratch/data-cache");

const { values: args } = parseArgs({
  options: {
    refresh: { type: "boolean", default: false },
    out: { type: "string", default: join(API_DIR, "data", "norway-places.json") },
  },
});

// ---- policy ---------------------------------------------------------------------

/** Every municipality seat is in. Other populated places need at least this many people. */
const MIN_POP = 500;
/** A smaller village is in when it has an English Wikipedia article and at least this many people (Reine, Flåm, Nusfjord). */
const MIN_POP_NOTABLE = 100;
/** Two rows with the same name this close are one place (GeoNames often has a town twice). */
const SAME_PLACE_KM = 15;
/**
 * A name is ambiguous when another populated place of the same name farther than SAME_PLACE_KM is a seat or has at least
 * AMBIGUOUS_POP people, and is not tiny next to this one (a tenth of its population or less): Sandnes the city stays,
 * the two villages called Dale go.
 */
/** GeoNames has many seats without a population, some of them stale. For the rule above a seat counts as this many people. */
const SEAT_POP = 300;
const AMBIGUOUS_POP = 200;
/**
 * Point-like landmarks every Norwegian knows, by GeoNames id, with the word the prompt shows.
 * Left out on purpose: fjords, glaciers and plateaus (no single right point), and Snøhetta (two mountains of that name).
 */
const LANDMARKS: Record<number, { name: string; kind: string }> = {
  778460: { name: "Nordkapp", kind: "cape" },
  3147418: { name: "Lindesnes", kind: "cape" },
  9134707: { name: "Preikestolen", kind: "cliff" },
  7670620: { name: "Trolltunga", kind: "cliff" },
  3156206: { name: "Galdhøpiggen", kind: "mountain" },
  8436263: { name: "Gaustatoppen", kind: "mountain" },
  3150145: { name: "Kjerag", kind: "mountain" },
  9143628: { name: "Reinebringen", kind: "mountain" },
  3141414: { name: "Romsdalshornet", kind: "mountain" },
  3134281: { name: "Torghatten", kind: "mountain" },
  3151823: { name: "Hornelen", kind: "mountain" },
  3131345: { name: "Vøringsfossen", kind: "waterfall" },
  9062057: { name: "Låtefossen", kind: "waterfall" },
};
/** Names GeoNames writes with a qualifier the prompt must not show. Keyed by GeoNames id. */
const NAME_OVERRIDES: Record<number, string> = {
  3131150: "Å", // "Å, Moskenes", the village at the end of the Lofoten road
};
/** Populated places only. Not city sections (PPLX), abandoned or historical places (PPLQ, PPLH, PPLW) or farms. */
const PLACE_CODES = new Set(["PPL", "PPLA", "PPLA2", "PPLC", "PPLF", "PPLL", "PPLS"]);
const SEAT_CODES = new Set(["PPLA", "PPLA2", "PPLC"]);
const SAMI_LANGS = new Set(["se", "smj", "sma", "smn", "sms", "fkv"]);
const NORWEGIAN_LANGS = new Set(["no", "nb", "nn"]);
/** Letters only, with the spaces, hyphens and dots of names like "Indre Arna" or "Mo i Rana". No digits, no brackets. */
const NAME_PATTERN = /^\p{L}[\p{L} .'-]*\p{L}$|^\p{L}$/u;

// ---- sources ----------------------------------------------------------------------

interface Source {
  name: string;
  url: string;
  bytes: [number, number];
}

const GEONAMES = "https://download.geonames.org/export/dump";
const SOURCES = {
  places: { name: "geonames-no", url: `${GEONAMES}/NO.zip`, bytes: [5e6, 60e6] },
  alternates: { name: "geonames-no-alt", url: `${GEONAMES}/alternatenames/NO.zip`, bytes: [5e6, 80e6] },
} satisfies Record<string, Source>;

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
  if (buf.length < source.bytes[0] || buf.length > source.bytes[1]) {
    throw new Error(`${source.name}: ${buf.length} bytes, outside ${source.bytes.join("..")}`);
  }
}

function unzipText(zip: Uint8Array, entry: string): string {
  const file = unzipSync(zip, { filter: (f) => f.name === entry })[entry];
  if (!file) throw new Error(`zip entry ${entry} missing`);
  return new TextDecoder().decode(file);
}

// ---- GeoNames ---------------------------------------------------------------------

interface Row {
  id: number;
  name: string;
  featureClass: string;
  featureCode: string;
  lat: number;
  lng: number;
  pop: number;
}

function parsePlaces(text: string): Row[] {
  const out: Row[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    const f = line.split("\t");
    if (f[8] !== "NO") throw new Error(`NO.txt: row outside NO: ${line.slice(0, 80)}`);
    out.push({
      id: Number(f[0]),
      name: f[1]!.normalize("NFC").trim(),
      featureClass: f[6]!,
      featureCode: f[7]!,
      lat: round4(Number(f[4])),
      lng: round4(Number(f[5])),
      pop: Number(f[14]) || 0,
    });
  }
  if (out.length < 400_000) throw new Error(`NO.txt: only ${out.length} rows`);
  return out;
}

interface Alternates {
  norwegian: string[];
  preferredNorwegian: string | null;
  sami: Set<string>;
  enWiki: boolean;
}

function parseAlternates(text: string, wanted: Set<number>): Map<number, Alternates> {
  const out = new Map<number, Alternates>();
  let rows = 0;
  for (const line of text.split("\n")) {
    if (!line) continue;
    rows++;
    const f = line.split("\t");
    const id = Number(f[1]);
    if (!wanted.has(id)) continue;
    const [lang, name, preferred, , colloquial, historic] = [f[2]!, f[3]!.normalize("NFC").trim(), f[4], f[5], f[6], f[7]];
    if (colloquial === "1" || historic === "1") continue;
    let a = out.get(id);
    if (!a) out.set(id, (a = { norwegian: [], preferredNorwegian: null, sami: new Set(), enWiki: false }));
    if (NORWEGIAN_LANGS.has(lang)) {
      a.norwegian.push(name);
      if (preferred === "1") a.preferredNorwegian ??= name;
    } else if (SAMI_LANGS.has(lang)) a.sami.add(name);
    else if (lang === "link" && name.startsWith("https://en.wikipedia.org/")) a.enWiki = true;
  }
  if (rows < 500_000) throw new Error(`alternate names: only ${rows} rows`);
  return out;
}

/** GeoNames keeps a few Norwegian places under their Sami name (Kárášjohka). The prompt uses the Norwegian one. */
function displayName(row: Row, alt: Alternates | undefined): string {
  const override = NAME_OVERRIDES[row.id];
  if (override) return override;
  if (!alt || !alt.sami.has(row.name)) return row.name;
  return alt.preferredNorwegian ?? alt.norwegian.find((n) => !alt.sami.has(n)) ?? row.name;
}

// ---- build ------------------------------------------------------------------------

interface Candidate {
  id: number;
  name: string;
  lat: number;
  lng: number;
  pop: number;
  seat: boolean;
  kind: string | null;
}

const key = (name: string) => name.normalize("NFC").toLocaleLowerCase("nb");
const round4 = (x: number) => Math.round(x * 1e4) / 1e4;
/** Seats first, then by population, then by id, so every choice below is deterministic. */
const priority = (a: Candidate, b: Candidate) => Number(b.seat) - Number(a.seat) || b.pop - a.pop || a.id - b.id;

async function main(): Promise<void> {
  const [placesZip, altZip] = await Promise.all([fetchCached(SOURCES.places), fetchCached(SOURCES.alternates)]);
  const rows = parsePlaces(unzipText(placesZip, "NO.txt"));
  const rowById = new Map(rows.map((r) => [r.id, r]));

  const populated = rows.filter((r) => r.featureClass === "P" && PLACE_CODES.has(r.featureCode));
  const alternates = parseAlternates(unzipText(altZip, "NO.txt"), new Set([...populated.map((r) => r.id), ...Object.keys(LANDMARKS).map(Number)]));
  const named = populated.map((r) => ({ row: r, name: displayName(r, alternates.get(r.id)), seat: SEAT_CODES.has(r.featureCode) }));

  const shapes = JSON.parse(readFileSync(join(API_DIR, "data/country-shapes.json"), "utf8")) as CountryShapes;
  const lookupCountry = createCountryLookup(shapes);
  const no = JSON.parse(readFileSync(join(API_DIR, "data/regions/NO.json"), "utf8")) as RegionShapes;
  const index = JSON.parse(readFileSync(join(API_DIR, "data/regions/index.json"), "utf8")) as { countries: Record<string, { region: number; county: number }> };
  const regions = createRegionLookup(async (cc) => (cc === "NO" ? no : null), { NO: index.countries.NO! });

  const dropped: Record<string, string[]> = {};
  const drop = (reason: string, c: { name: string }) => (dropped[reason] ??= []).push(c.name);

  // 1. Candidates: seats, places with MIN_POP people, notable villages, the landmarks.
  const candidates: Candidate[] = [];
  for (const { row, name, seat } of named) {
    const notable = alternates.get(row.id)?.enWiki === true && row.pop >= MIN_POP_NOTABLE;
    if (seat || row.pop >= MIN_POP || notable) candidates.push({ id: row.id, name, lat: row.lat, lng: row.lng, pop: row.pop, seat, kind: null });
  }
  for (const [id, landmark] of Object.entries(LANDMARKS)) {
    const row = rowById.get(Number(id));
    if (!row || row.name !== landmark.name) throw new Error(`landmark ${id} is not ${landmark.name} in GeoNames (${row?.name})`);
    candidates.push({ id: row.id, name: landmark.name, lat: row.lat, lng: row.lng, pop: 0, seat: false, kind: landmark.kind });
  }
  candidates.sort(priority);
  console.log(`candidates ${candidates.length} (seats ${candidates.filter((c) => c.seat).length}, landmarks ${Object.keys(LANDMARKS).length})`);

  // 2. One row per place: the same name within SAME_PLACE_KM is the same town.
  const kept: Candidate[] = [];
  for (const c of candidates) {
    if (!NAME_PATTERN.test(c.name)) {
      drop("name with digits or brackets", c);
      continue;
    }
    if (kept.some((k) => key(k.name) === key(c.name) && haversineKm(k, c) <= SAME_PLACE_KM)) continue;
    kept.push(c);
  }

  // 3. Ambiguous names: another populated place (or a landmark's namesake hill) of that name elsewhere that people would know.
  const references = named.filter((n) => n.seat || n.row.pop >= AMBIGUOUS_POP);
  const municipalities = no.units.filter((u) => u.level === "county");
  const counties = no.units.filter((u) => u.level === "region");
  const muniBase = (name: string) => key(name.split(",")[0]!);
  const muniNameCount = new Map<string, number>();
  for (const m of municipalities) muniNameCount.set(muniBase(m.name), (muniNameCount.get(muniBase(m.name)) ?? 0) + 1);
  const countyNames = new Set(counties.map((c) => key(c.name)));

  const places: (Candidate & { county: RegionHit; municipality: RegionHit })[] = [];
  for (const c of kept) {
    const point = { lat: c.lat, lng: c.lng };
    if (lookupCountry(point) !== "NO") {
      drop("outside Norway", c);
      continue;
    }
    const [county, municipality] = await Promise.all([regions.lookup(point, "NO", "region"), regions.lookup(point, "NO", "county")]);
    if (!county || !municipality) {
      drop("no county or municipality", c);
      continue;
    }
    const namesake = references.find(
      (r) => key(r.name) === key(c.name) && haversineKm(r.row, c) > SAME_PLACE_KM && 10 * Math.max(r.row.pop, r.seat ? SEAT_POP : 0) > c.pop,
    );
    if (namesake && c.kind === null) {
      drop("same name as another place", c);
      continue;
    }
    // A place named like a municipality it is not in, or like two municipalities, reads as the wrong one.
    const muniCount = muniNameCount.get(key(c.name)) ?? 0;
    if (muniCount > 1 || (muniCount === 1 && muniBase(municipality.name) !== key(c.name))) {
      drop("named like another municipality", c);
      continue;
    }
    if (countyNames.has(key(c.name)) && c.name !== county.name) {
      drop("named like a county", c);
      continue;
    }
    places.push({ ...c, county, municipality });
  }

  // 4. Output: small tables for the units, one line per place, sorted by id.
  const countyList = counties.map((u) => [u.id, u.name] as const).sort((a, b) => a[1].localeCompare(b[1], "nb"));
  const countyIndex = new Map(countyList.map(([id], i) => [id, i]));
  const usedMunis = [...new Map(places.map((p) => [p.municipality.id, p])).values()]
    .map((p) => [p.municipality.id, p.municipality.name, countyIndex.get(p.county.id)!] as const)
    .sort((a, b) => a[1].localeCompare(b[1], "nb"));
  const muniIndex = new Map(usedMunis.map(([id], i) => [id, i]));
  places.sort((a, b) => a.id - b.id);

  const header = {
    source: "scripts/build-norway.ts from GeoNames NO.zip and alternatenames/NO.zip. counties and municipalities: [id, name] with ids and names of data/regions/NO.json (municipalities also carry their county's index). places: [GeoNames id, name, lat, lng, population (0 for landmarks), municipality index, landmark kind or null].",
    license: "Place names and coordinates © GeoNames (https://www.geonames.org), CC BY 4.0, modified. County and municipality names © OpenStreetMap contributors and Overture Maps Foundation, ODbL 1.0.",
  };
  const lines = [
    "{",
    `"source":${JSON.stringify(header.source)},`,
    `"license":${JSON.stringify(header.license)},`,
    `"counties":[\n${countyList.map((c) => JSON.stringify(c)).join(",\n")}\n],`,
    `"municipalities":[\n${usedMunis.map((m) => JSON.stringify(m)).join(",\n")}\n],`,
    `"places":[\n${places.map((p) => JSON.stringify([p.id, p.name, p.lat, p.lng, p.pop, muniIndex.get(p.municipality.id)!, p.kind])).join(",\n")}\n]`,
    "}",
  ];
  const text = `${lines.join("\n")}\n`;
  writeFileSync(args.out, text);

  for (const [reason, names] of Object.entries(dropped)) console.log(`dropped ${names.length} ${reason}: ${names.slice(0, 40).join(", ")}${names.length > 40 ? ", ..." : ""}`);
  const perCounty = new Map<string, number>();
  for (const p of places) perCounty.set(p.county.name, (perCounty.get(p.county.name) ?? 0) + 1);
  console.log(`per county: ${[...perCounty].sort((a, b) => b[1] - a[1]).map(([n, k]) => `${n} ${k}`).join(", ")}`);
  const bands = [[10_000, Infinity], [2_000, 10_000], [500, 2_000], [1, 500], [0, 1]] as const;
  console.log(`by population: ${bands.map(([lo, hi]) => `${lo}+ ${places.filter((p) => p.pop >= lo && p.pop < hi).length}`).join(", ")}`);
  console.log(`municipalities with a place ${usedMunis.length} of ${municipalities.length}`);
  console.log(`wrote ${args.out}: ${places.length} places, ${Buffer.byteLength(text)} bytes`);
}

await main();
