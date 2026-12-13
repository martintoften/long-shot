# Regions: state and county or municipality bonus

Goal: a guess also earns points for landing in the city's state or province and in its county or municipality, a perfect game stays 1000, and the result screen can say "Bergen is in Vestland, your pin was in Bjørnafjorden". Measured 2026-12-12 on the 30,793 cities in `apps/api/data/cities.json`. Downloads and scripts are in `.scratch/regions-*/` (`regions-scripts/lib.mjs`, `analyze.mjs`, `overture-analyze.mjs`, `percountry.mjs`, `bench.mjs`). Every size below uses the build's own format: Douglas-Peucker 0.01°, 1e-4 integer deltas, JSON.

## Datasets

| Dataset | License, may we ship a simplified copy | Levels | Units | Raw | Shipped (gzip) |
| --- | --- | --- | --- | --- | --- |
| Natural Earth 10m admin-1 v5.1.2 | Public domain, yes | 1st level, 214 countries with 2+ units. Not one level: France gives 101 departments, UK 232 counties. Norway is pre-2020 (Bergen is in "Hordaland") | 4,596 | 40.7 MB | 3.74 MB (1.53) |
| Natural Earth 10m admin-2 counties | Public domain, yes | US counties only | 3,224 | 8.0 MB | 0.76 MB (0.28) |
| geoBoundaries gbOpen ADM2, ADM1 | One license per country. ADM2 has 180 countries: 32 ODbL, 12 CC BY-SA, 2 "direct permission" (LSO, OMN), the rest PD, CC0 or CC BY-like. Those 46 hold 9,270 of our cities. CC BY-SA and ODbL cannot be merged into one file, so no single clean file | ADM2 means different things: Norway 363 kommuner (2021), US counties, India 735 districts, Brazil 5,570 municipalities, Germany only 38 Regierungsbezirke | 49,152 (ADM1 3,243) | 356 MB (143) | 20.3 MB (7.7) |
| Overture Maps divisions 2026-11-18.0, `division_area` | ODbL for the theme, "© OpenStreetMap contributors, Overture Maps Foundation", with geoBoundaries, Esri and LINZ data under CC BY 4.0. Yes, if the shipped file is itself under ODbL | `region` (state, current: Norway 15 counties, Bergen is in Vestland) in 223 countries, `county` (kommune, US county, Indian district) in 167. No county for Brazil, Vietnam, Ireland, Taiwan, Hong Kong; China partial | region 3,931, county 38,932 | 4.6 GB parquet (WKB 0.48 + 1.32 GB) | region 8.92 MB (3.62), county 19.13 MB (7.87) |
| OpenStreetMap derived (osm-boundaries.com, Geofabrik) | ODbL. osm-boundaries.com needs an account. Overture is the same OSM data with stable ids, English names and a parent code, so it covers this row | admin_level 4 and 6 to 8 | | | not measured separately |
| GADM 4.1 | "Free for academic and other non-commercial use. Redistribution or commercial use is not allowed without prior permission" (gadm.org/license.html). Rejected | | | | |

URLs, no account: `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_10m_admin_1_states_provinces.geojson` (and `ne_10m_admin_2_counties.geojson`), `https://www.geoboundaries.org/api/current/gbOpen/ALL/ADM2/` (each country's file URL and license), `s3://overturemaps-us-west-2/release/2026-11-18.0/theme=divisions/type=division_area/*.parquet` (anonymous, also over HTTPS). Pulling only `region` and `county` with DuckDB took 170 s.

## Coverage of our cities

A city "resolves" when its own point lies inside a unit of its country, or within 30 km of one (the same snap as for countries).

| Tier | Resolves | Snapped | In a country with 0 or 1 units | Within 1 km of another unit |
| --- | --- | --- | --- | --- |
| NE admin-1 | 30,719 | 572 | 109 | 766 |
| gb ADM2 | 30,378 | 310 | 413 (66 countries) | 2,309 |
| Overture region | 30,726 | 173 | 68 (24 countries: PS 38, EH, AW, microstates) | 500 |
| Overture county | 27,265 | 753 | 3,339 (84 countries) | 1,949 |

Overture county by continent: AS 92%, EU 98%, AF 97%, NA 98%, OC 89%, SA 36% (Brazil). Worst 15: BR 2203, VN 305, CN 144 of 1911, HK 135, KP 94, TW 67, AZ 65, LY 59, IE 40, PS 38, AE 30, YE 25, MD 22, PR 21, MK 18. Overture region is missing only PS (38), EH (4), AW (4) and single-city territories. Its county `region` code matches the city's region for 26,742 of 27,263 cities.

## Lookup cost (bench.mjs, Node 26, warm, 3 rounds of 30,793 points)

Hand-written 1° grid over bounding boxes, Float32 coordinates, filtered by the country the existing lookup returns. No library needed.

| File | Bytes | Parse and index | Heap | µs per lookup |
| --- | --- | --- | --- | --- |
| Overture region | 8,921,000 | 152 ms | +41 MB plus 7 MB buffers | 2.6 |
| Overture county | 19,130,000 | 253 ms | +51 MB plus 14 MB buffers | 1.0 |
| NE admin-1 | 3,739,469 | 30 ms | +10 MB | 0.8 |

Per-country files cut the cold cost to the country that was asked: median 37 KB, largest RU 2.9 MB, CA 2.2, US 1.8. A tolerance of 0.02° saves about 25% (gb ADM2 20.3 to 15.4 MB, measured).

## Fairness

Unit area, km² (p10 / median / p90): Overture region 21 / 3,308 / 62,873, county 23 / 406 / 4,331. County by country: NO 10 / 55 / 507, US 585 / 1,209 / 3,076, IN 935 / 2,873 / 7,004, DE 42 / 380 / 769, CH 30 / 92 / 301, BR none (gb: 105 / 394 / 2,651). Region: NO 273 / 1,272 / 15,463, US 13,935 / 100,665 / 212,068, IN 549 / 45,774 / 212,576, BR 27,585 / 224,296 / 882,779, DE 275 / 8,574 / 18,701.

Share of guesses that earn each nested bonus, 8 bearings per city, Overture (country / state / county). A missing tier counts as hit when the tier above hits.

| Off by | All cities | NO | US | IN | DE | CH | CN |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 10 km | 99 / 93 / 69 | 99 / 93 / 54 | 100 / 96 / 75 | 100 / 96 / 82 | 98 / 92 / 55 | 89 / 65 / 21 | 99 / 97 / 90 |
| 25 km | 97 / 82 / 43 | 99 / 83 / 16 | 99 / 91 / 42 | 99 / 90 / 53 | 95 / 81 / 16 | 77 / 31 / 0 | 99 / 92 / 74 |
| 100 km | 81 / 42 / 9 | 69 / 29 / 0 | 90 / 62 / 2 | 88 / 60 / 2 | 81 / 36 / 0 | 40 / 0 / 0 | 95 / 66 / 21 |
| 500 km | 38 / 3 / 1 | 10 / 0 / 0 | 61 / 7 / 0 | 55 / 4 / 0 | 17 / 0 / 0 | 0 / 0 / 0 | 78 / 8 / 0 |

The state tier measures knowledge: it separates a 25 km guess (82%) from a 100 km guess (42%). The county tier is a bullseye bonus: realistic only within about 10 km, and luck of country: at 25 km a Chinese city pays 74%, a Norwegian 16%, a Swiss 0%. It does fill the flat top of the distance curve inside 25 km.

## Points

- (a) Two bonuses: 100 distance, 50 country, 50 area. Area is county where the country has counties, else region. A 50 point bullseye that pays 43% at 25 km and 9% at 100 km is mostly country size luck.
- (b) Three bonuses, recommended: 100 distance, 50 country, 30 state, 20 county. Nesting: state pays only with the right country, county only with the right state. A missing tier collapses into the one above: no state data (Monaco, Gibraltar, PS) means the right country also pays state, no county data means the right state also pays county. So 1000 stays reachable everywhere. Collapse affects 68 cities for state and 3,339 for county (2,203 of them Brazil, unless filled, see decisions). Why 30/20 rather than 30/30: the county tier spreads 0% to 74% between countries at 25 km, so it gets the smallest weight. Country keeps 50 because 97% of 25 km guesses earn it and a right country is the headline.
- UI words: "region" for the state tier and "area" for the county tier, always next to the real name. The name tells the kind ("Vestland", "Bjørnafjorden", "Travis County").

## Names

Overture `names.primary` is local script for 1,158 regions and 7,327 counties (RU, IR, AF, MM, CN, GR). `names.common.en` fills all but 4, and it has vandalism (US "Brooks County" has a Greek `en`, Chile's Tarapacá has a Cyrillic "а"). Rule: primary if all Latin, else `en` if all Latin, else no name ("another area"). Trim whitespace. No blanks. 3,797 counties share a name inside their country (Washington County): when two units of a country share a name, append the region name ("Washington County, Ohio").

## Recommendation

- Dataset: Overture divisions, `region` and `county`, `class = land`, pinned release 2026-11-18.0. Ship as `apps/api/data/regions/<CC>.json` under ODbL, one file per country with both tiers. Total 28 MB text, 11.5 MB gzip at 0.01°.
- Build (`build-data.ts`): a cached DuckDB pull of the two subtypes, simplify and encode like the country shapes, set each unit's `cc` from the existing country lookup of its cities (fixes territories), write `{ scale, regions: [{ id, level: "state" | "county", parent, name, polygons }] }` and add `state` and `county` ids (or null for collapse) to each city in `cities.json`.
- Lookup: `lookupRegion(point, country, level) => RegionId | null`, RegionId the Overture GERS id (stable across releases), plus `regionName(id)`. The country argument is the result the country lookup already gave, so a region always nests in the scored country and costs one country's polygons. Snap 30 km as for countries.
- Border towns: 500 cities lie within 1 km of another region and 1,949 within 1 km of another county. Dropping them is too costly, so a guess within 2 km of the city earns every tier.
- Invariant test: every city's stored `state` and `county` equal `lookupRegion` of its own point. Measured: 1 city with no region and 191 with no county in countries that have them (CN mostly). They get null (collapse), so nothing is dropped.
- Estimate: build step about 250 lines plus a DuckDB dev dependency, lookup about 80 lines (reuses `point-in-country.ts`), scoring and result screen changes. 1.5 to 2 days.
- Attribution to add: "Regions © OpenStreetMap contributors and Overture Maps Foundation, ODbL 1.0, with data from geoBoundaries (CC BY 4.0)."

## Decisions for a human (my default)

1. Three tiers (b) or two (a) (b, 100 / 50 / 30 / 20).
2. Accept ODbL for the region files, which must stay open under ODbL if the repo or data is shared (yes, it is a separate database file).
3. Fill Brazil's counties from gbOpen BRA ADM2, IBGE, CC BY 3.0 IGO, one more attribution line (yes, Brazil holds 2,203 cities).
4. DuckDB as a build-only dependency, or a committed extract (DuckDB, the extract is 166 MB).
5. One file per country loaded lazily, or one 28 MB file (per country).
6. The 2 km perfect-guess grace (yes).

## Implementation notes (measured 2026-12-13)

- Rebuild: `node apps/api/scripts/build-regions.ts` (`--refresh` pulls again, `--names` lists derived names, `--bench` measures). From an empty cache it pulls Overture 2026-11-18.0 with DuckDB in about 165 s (a 321 MB extract, row counts checked exactly) and the geoBoundaries BRA ADM2 file (SHA-256 pinned), both under `.scratch/regions-build-*/`. A cached run takes 19 s. Two runs, one from an empty cache, gave byte identical output (SHA-256 of all 228 files).
- Output: 225 files in `apps/api/data/regions/`, 30.79 MB in total (research 28.05 MB without Brazil; the Brazil fill is 2.09 MB of it). Largest RU 2.94, CA 2.26, BR 2.09, US 1.86, MX 0.99 MB. Median 41 KB. `index.json` has per country unit counts per tier, polygons, bytes and the invariant counts. `src/geo/region-loaders.js` (generated) holds one literal `import()` per country.
- Tiers: region in 224 countries (3,928 units), county in 164 (44,483 units, 5,570 of them Brazil from geoBoundaries). 22 countries with cities have no file (PS, SJ, GI, MC, VA and other single-unit territories), 61 have no county tier (VN, HK, TW, IE, KP, AZ, LY and others: 1,132 cities).
- Invariant over all 30,793 cities: 1 city has no region and 1 no county (Abyei, SD) where its country has the tier (research: 1 and 191).
- Speed and memory (`--bench`, Node 26, warm): cold load of RU 40 to 43 ms, of a median country (TJ, 41 KB) 1 ms. 3.2 to 3.3 µs per region lookup, 4.2 to 4.3 µs per county lookup (two runs), through the async API. Loading every country adds 108 MB of heap. The lookup tests the file's delta-encoded arrays directly, so a loaded country is held once, as the imported JSON.
- Attribution: "Regions © OpenStreetMap contributors and Overture Maps Foundation, ODbL 1.0, with data from geoBoundaries, Esri Community Maps contributors and LINZ (CC BY 4.0). Brazil's municipalities from geoBoundaries (CC BY 3.0 IGO), source IBGE." The same text is in `index.json`.

Differences from the research:

- Nesting is by geometry. A county's region is the region under a point inside the county (agrees with Overture's ISO 3166-2 code for 38,297 of 38,332). The county lookup searches only the counties of the region found at the same point, so they always nest.
- A region with no county under the point is its own county: city-regions with no counties (Chongqing, Prague, Washington DC, Brussels, Metro Manila, Berlin) and gaps in partial data (Hainan, Uruguay, Paraguay). 673 cities get their region as county. The research counted these as resolving through the 30 km snap into a neighbouring county, or as missing, which is where its 191 came from. North Macedonia's region tier is its 71 municipalities, and its county tier only Skopje's 10.
- Names: `names.common.en` is missing far more often than measured (973 units, not 4: 602 Russian, 259 Tunisian, 79 Qatari). Order now: hand override (4), primary if Latin, English if Latin, the Latin words of a mixed-script primary, a transliteration of Cyrillic (Russian, Ukrainian and Kazakh letters, with "District" for a trailing district word, "Zapadnodvinsky District"), French and other languages' Latin names (Tunisia, "Délégation Nasrallah"), "Zone N" for Qatar's numbered zones. No unit is left without a name.
- Shared names get their region appended only when that tells them apart (4,271 units). 147 keep a shared name because they share the region too (Kupang city and Kupang regency).
- Territories: only the two Western Sahara regions moved, MA to EH. Gaza, the West Bank areas and the disputed islands (X* codes other than XK) are left out.
- The loader file is plain JavaScript with a declaration beside it. With a `.ts` loader, tsc parsed all 30 MB of JSON and typecheck took 29 s, now 5 s.

Cities' own units (measured 2026-12-13):

- The 1 km simplification moves some cities' own points into the neighbouring unit. Against the unsimplified polygons (the cached Overture extract, itself pre-simplified at 0.001°, about 100 m, and the geoBoundaries BRA file), the simplified lookup of the city's point is wrong for 30 of 30,729 cities in the region tier and 125 of 29,661 in the county tier, 133 cities in either (0.4%). By continent (region / county): AF 3 / 30, AS 14 / 51, EU 1 / 11, NA 3 / 11, OC 0 / 1, SA 9 / 21. Worst: BR 7 / 14, JP 3 / 15, IN 1 / 9, KE 1 / 7, MY 4 / 4, ID 0 / 6.
- They include famous cities: Tokyo (Shibuya, truly Shinjuku), Singapore (Museum, Downtown Core), Nairobi (Westlands, Starehe), Busan (Seo-gu, Jung-gu), Caracas (Distrito Capital, Miranda), Giza, Ibadan, Konya, Antananarivo.
- So the build writes `data/regions/city-units.json`: every city's region and county from the unsimplified polygons, with the lookup's own rules (`findUnit`, gated by the tiers) and the same unit ids and names. 18,654 units and 30,793 rows, 1.73 MB (0.74 MB gzip). The names cost 0.24 MB; they let the result screen name the true unit without loading the country file. Byte identical on rerun. Cities with no region 1 and no county 1 (Abyei), as for the lookup.
- Read it with `cityUnits(cityId)` from `src/geo/city-units.ts`, a sync accessor that returns `{ region, county }`, each `{ id, name }` or null. The city side of scoring uses it. Guesses keep the simplified lookup, so a pin within about 1 km of a boundary can be off by one unit. That is the known limit. The 2 km grace covers it near the city itself.
- The build needs about 1.1 GB of memory now (it keeps the unsimplified polygons) and still takes about 19 s.
