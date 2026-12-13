# Data: cities, countries, country shapes

Goal: every city a player is asked about is recognisable, every country and inhabited territory appears, and a perfect guess always earns the country bonus. Built by `node apps/api/scripts/build-data.ts` (add `--refresh` to download again). Downloads are cached in `.scratch/data-cache/`. With the same cache the output is byte for byte the same.

## Sources and licenses

- GeoNames `cities15000.zip`, `cities500.zip` and `countryInfo.txt` from https://download.geonames.org/export/dump/ (fetched 2026-12-12). License CC BY 4.0. GeoNames changes daily, so the build checks file size windows and row counts, not a checksum.
- Natural Earth 1:10m Admin 0 Countries v5.1.2, the GeoJSON in https://github.com/nvkelso/natural-earth-vector at tag v5.1.2 (same data as https://www.naturalearthdata.com/). Public domain. The build pins its SHA-256.

The app must show this text, for example in the footer or on the about page:

> City data © GeoNames (https://www.geonames.org), CC BY 4.0, modified. Country borders from Natural Earth (public domain).

## Output (measured)

- `cities.json` 2,785,364 bytes, 30,793 cities. `countries.json` 12,915 bytes, 249 countries. `country-shapes.json` 1,732,004 bytes, 249 codes, 188,268 vertices. Total 4.53 MB.
- Cities per continent: AS 11,863, EU 7,086, NA 4,201, AF 3,964, SA 3,477, OC 200, AN 2.
- Top 15 countries: IN 3,662, US 2,702, BR 2,203, CN 1,911, JP 1,173, RU 968, DE 954, GB 798, FR 656, MX 606, IT 597, ES 543, PH 495, ID 444, IR 418.
- 246 countries have cities. Only AQ, BV, HM and UM (uninhabited) have none. GeoNames also lists the retired codes CS and AN. They are left out.
- Lookup speed: 58 ms to import, parse and index the shapes at cold start. Then about 31 µs for a point on land and 50 to 60 µs for a random point (mostly ocean, so it pays for the coast snap). Measured warm, three rounds of 10,000 points, Node 26 on a laptop.

## City policy

- Threshold: cities15000 (34,275 rows). Kept only populated places: 2,438 city sections (PPLX, such as Kowloon or Pest), 24 historical, abandoned, destroyed or settlement rows, and 3 rows with population 0 were removed, leaving 31,810. Population 0 matters because the picker weights by sqrt(pop).
- A country with no city left gets its capital from cities500, or else its most populous place there. That added Diego Garcia (IO), Koror (PW) and Nukunonu (TK).
- Display name: the GeoNames `name` field. It is already English for most big cities (Vienna, Munich, Prague). I checked the 205 MB alternate names file. Only 290 cities have a preferred English name that differs, and about half of those are worse ("Dubai City", "Kaohsiung City", Puyang renamed to Pujiang). So the build uses `name` plus a short override table: Cologne, Mecca, Seville, Hanover, Nizhny Novgorod, Diego Garcia.
- Same name in the same country (Springfield, US): only the most populous stays. 947 were dropped. Ids are unique.
- Invariant: after the shapes are built, every city is looked up with its own rounded point. 73 cities that look up to another country are dropped, none of them in open water. Most are border towns where Natural Earth is about 1 km off, such as El Paso, Konstanz, Görlitz, Niagara Falls (US), Narva, Goma, Gorizia and Irun. The unsimplified 10m shapes drop 71, so simplification is not the cause. Four of the 73 are new Macau parishes that GeoNames files under CN.

## Shape policy

- Scale comparison, with the same rules and the 30 km snap:

| Shapes | Size | Cities dropped | Countries needing a disc | µs per city point |
| --- | --- | --- | --- | --- |
| 110m | 0.13 MB | 677 | 70 | 1.4 |
| 50m | 0.93 MB | 103 | 5 | 13 |
| 10m, unsimplified | 4.41 MB | 71 | 3 | 39 |
| 10m, Douglas-Peucker 0.005° | 2.46 MB | 68 | 3 | 34 |
| 10m, Douglas-Peucker 0.01° (chosen) | 1.73 MB | 73 | 3 | 32 |

- 10m is the only scale that has the small islands and microstates. A tolerance of 0.01° (at most about 1.1 km) keeps the total under 6 MB with room to spare. Coordinates are stored as integers of 1e-4 degrees, delta encoded.
- Codes come from `ISO_A2_EH`, which fixes France and Norway. Units with -99 are mapped by hand: Somaliland to SO, Northern Cyprus, the UN buffer zone, Akrotiri and Dhekelia to CY, Guantanamo to CU. Siachen, Bir Tawil, the Southern Patagonian Ice Field, the Spratlys and three reefs are left out, so a guess there gets no country. An unmapped -99 unit fails the build.
- Natural Earth folds territories into their sovereign. A polygon part takes another code when every city inside it or snapped to it has that code. That moved 12 parts: French Guiana, Martinique, Guadeloupe (2), Reunion, Mayotte (2), Svalbard, Bonaire, Cocos, Christmas Island, and Crimea from RU to UA. Puerto Rico, Greenland, Hong Kong, Macao and Kosovo are their own Natural Earth units already.
- Western Sahara: Natural Earth includes most of it in Morocco. GeoNames files Laayoune and Dakhla under EH. The build cuts Morocco at 27°40'N, the border parallel, and gives the south to EH. Smara, which GeoNames files under MA, is dropped.
- Vatican City, Gibraltar and Tokelau would lose their only city, because Natural Earth draws the first two a few hundred meters from the town and leaves Tokelau out. Each gets a 500 m disc around that city, added to its shape.
- Lookup: ray casting with even-odd over all rings, bounding box prefilter, smallest polygon first so enclaves win. No library was needed.
- Water: a point outside every polygon takes the country of the nearest edge within 30 km, else null. With no snap, 505 city points fall in coastal water. A 5 km snap still leaves 4 of them, 20 km leaves 1, and 30 km leaves none. 30 km also covers a guess 10 km off Lisbon. Above 30 km nothing more is gained.
- Continents follow GeoNames: Turkey AS, all of Russia EU, Egypt AF, Cyprus EU, Armenia, Azerbaijan, Georgia and Kazakhstan AS, Panama NA, Timor Leste OC, and the French Southern Territories and South Georgia AN.

## What a human should know

- Disputed areas follow GeoNames, not Natural Earth: Crimea is Ukraine, Western Sahara is EH, Northern Cyprus is Cyprus, Somaliland is Somalia, Kosovo and Taiwan are their own countries. East Jerusalem neighbourhoods and West Bank settlements where the two sources disagree are dropped.
- Country names are GeoNames names as they are: "Palestinian Territory", "Timor Leste", "Turkey", "Ivory Coast", and "Bonaire, Saint Eustatius and Saba", which puts a comma inside the "City, Country" prompt.
- Russia counts as Europe for the picker's two-per-continent rule, even for Vladivostok.
- 51 countries have exactly one city, mostly microstates and territories. Once a player has seen it, that country stops coming up for that player.
- A guess within 30 km of a coast scores that coast's country. In narrow straits the nearest coast wins.
- Antarctica has a shape, so a guess there is AQ, but no city ever asks for it.
- A rebuild with `--refresh` pulls the new GeoNames dump. Ids are stable, but a few cities can come or go.
