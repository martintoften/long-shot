# Finn Map Tap design

Goal: a MapTap.gg style game, better. Players are shown a city and place it on a label-free globe that shows country and state borders only once zoomed in. Distance and the places the pin lands in (country, state or province, county or municipality) decide the score. Deployable to Vercel later, not now.

## Layout

```
packages/shared   wire contract (zod schemas + inferred types), scoring constants, haversine. Pure.
apps/api          Hono app. Pure `createApp({ store, cities, countries, lookupCountry, regions, cityUnits, config })` + thin node server. Data + domain.
apps/web          Vite + React + globe.gl. Talks to /api only through a typed client parsed with the shared schemas.
e2e               Playwright. Runs against real api + web.
docs/research     Findings per research agent.
```

Node 24+ strips types, so `.ts` files run directly (`node src/server.ts`). Import with explicit `.ts` extensions. No enums or parameter properties (`erasableSyntaxOnly`).

Concurrent npm use: `scripts/npm-locked.sh install -w @maptap/api <pkg>`. Never run bare `npm install` while another agent may be working.

## Rules of the game

- A game is 5 rounds. Each round shows "City, Country". The player holds on the globe to drop a pin, adjusts it by holding elsewhere, then confirms.
- No labels and no place names on the globe, at any zoom. The whole point is that you have to know where things are. Borders are drawn only when zoomed in: none on the whole globe, country lines from about altitude 1.5 down, state and province lines from about 0.9 (the user asked for clear country and state borders when zooming in). Lines only, from Natural Earth, so they name nothing. Details in `docs/research/globe.md`, "Borders".
- Each city is worth 0 to 100 points on distance, `round(100 * exp(-(d - 25km) / 2000km))` with anything within 25 km counting as exact, plus three nested bonuses. A round is 0 to 200, a game of five cities 0 to 1000. The numbers live in `packages/shared/src/scoring.ts` (`SCORING`, `MAX_ROUND_SCORE`, `MAX_GAME_SCORE`, `scoreRound(distanceKm, hits)`). Do not duplicate them, derive from them.

| Tier | Points | Earned when |
| --- | --- | --- |
| Distance | 0 to 100 | always, by the formula above |
| Country | 50 | the pin lies in the city's country (country lookup with the coast snap) |
| State or province | 30 | the country is earned, and the pin's region is the city's region. Pays with the country when the city's country has no region tier or the city lies in no region |
| County or municipality | 20 | the state is earned, and the pin's county is the city's county. Pays with the state when the country has no county tier or the city lies in no county |
| Grace | all three | the pin is within `graceKm` (2 km) of the city, whatever units it falls in |

- The rules are one pure function, `judgeHits` in `apps/api/src/domain/judge.ts`, table tested. The city's units come from `cityUnits(city.id)` (unsimplified polygons), the pin's from `regionLookup` (simplified to about 1 km) in the pin's own country, so a pin within about 1 km of a boundary can be off by one unit. The 2 km grace covers that near the city. Comparing ids works where a region stands in for a missing county. Data and coverage: `docs/research/regions.md`.
- Every round result carries `areas`: per tier the city's place and the pin's place as `{ id, name }` or null (the pin's looked up in its own country, so a pin abroad is still named), so the result screen can say "Bergen is in Vestland. Your pin was in Rogaland."
- One game per day. A membership may start at most `GAMES_PER_DAY` games (default 1) per game day. The game day is the calendar date, in `GAME_TIMEZONE` (default Europe/Oslo), of the moment the game started. It is stored on the game once, at creation. A game in progress is always returned first and can be finished on a later day without counting against that day. Players in two groups have a limit in each.
- Guess country is found server-side by point in polygon against Natural Earth country shapes. A guess in water within a small snap distance of a coast counts as that coast's country. Beyond it the guess has no country.
- Coordinates of the target never leave the server before the guess is scored.

## Cities and "taken"

- Dataset is built by `apps/api/scripts/build-data.ts` into `apps/api/data/`. Types live in `apps/api/src/domain/types.ts`:

```ts
interface City { id: number; name: string; country: CountryCode; lat: number; lng: number; pop: number }
interface Country { code: CountryCode; name: string; continent: Continent }
```

- Cities are shared per group per day. Every member of a group gets the same five cities, in the same order, for the same game of the same game day, so leaderboard scores are comparable. Game N of a member's day (counted from 0, as many as `GAMES_PER_DAY` allows) is the group's game N of that day. A member who joins or starts later in the day gets what the earlier members got.
- The first member to start game N of a day deals it: the picker draws five cities from the group's history and the store keeps them in `group_deals`, keyed `(group_id, game_day, seq, idx)`. Later starts read the stored deal. The store's `claimDeal` is insert or read in one transaction, so two members starting at the same moment, on one server or two, both get the deal written first. A game already in progress is returned before anything is dealt.
- A city is "taken" for a group once it is dealt. `group_deals` has a unique `(group_id, lap, city_id)`, so a group never sees the same city twice until the pool is exhausted, whichever members played on which days. Then a new lap starts. Abandoned games burn their cities, which is acceptable.
- Two groups are independent, also when one person is in both. Each membership's `rounds` keep a unique `(membership_id, lap, city_id)` with the membership's own lap, which moves on when a deal holds a city already in its current lap (only possible after the group's lap turns, or for games from before group deals).

## Smart picker

Pure function, seeded rng injectable, no I/O: `pickGameCities({ cities, takenCityIds, countrySeenCounts, rng, n }) => City[]`.

1. Choose a country, not a city. Weight = `1 / (1 + seenCount[country])^2`. Not weighted by number of cities, otherwise the US, India and China dominate. Countries with no untaken cities are excluded.
2. Within one game: all countries distinct, and no continent more than 2 times. If the constraints cannot be met (tiny pool), relax continent first, then distinctness.
3. Within the country, choose an untaken city weighted by `sqrt(pop)` so recognisable places come up more than villages but small ones still appear.
4. `countrySeenCounts` is derived from the group's past deals. Rounds a player played badly are not special-cased. Variety only.

## Bonus round: Norway

The user asked for "a bonus round which is Norway only, a separate list of Norwegian locations". Everything below the first two points was decided by us, not the user, and each number is one constant.

- One bonus round a day (`BONUS_ROUNDS_PER_DAY = 1` in `packages/shared/src/bonus-scoring.ts`): one place in Norway, opened once the member has finished a regular game started on the same game day. A game in progress does not open it. More regular games the same day (`GAMES_PER_DAY` above 1) do not open more bonus rounds. A bonus round in progress is returned first, whatever day it began, like a game.
- Its own score, kept apart: 0 to 200 (`MAX_BONUS_SCORE`). It never changes a game's score, the 0 to 1000 game scale, the leaderboard ranking or the stats. The leaderboard carries it in two extra fields per member (`bonusRounds`, `bonusTotal`, guessed in the period), shown as a separate "Bonus" line.
- Places come from a separate list, `apps/api/data/norway-places.json` (766 places, see "Bonus places" below), never from the world cities.
- Shared per group per game day exactly like the regular cities: the first member to start bonus round N of a day deals it into `group_bonus_deals` (`claimBonusDeal`, insert or read in one transaction), later members and late joiners read it. `(group_id, lap, place_id)` is unique, so a group gets no place twice until it has had all 766, then a new lap starts.
- Picker (`drawBonusPlace` in `apps/api/src/domain/bonus.ts`): a county (fylke) first, weighted `1 / (1 + times the group has had it)^2`, so the places spread over all of Norway rather than piling up in the populous south, then an untaken place in it weighted by `sqrt(population)` with a floor of 300 (seats GeoNames has no population for) and landmarks counted as 5,000. Big towns come up first in each county, villages later.
- Scoring (`scoreBonusRound`, `BONUS_SCORING`, shared so the web explains the same numbers):

| Part | Points | Earned when |
| --- | --- | --- |
| Distance | 0 to 100 | `round(100 * exp(-(d - 2 km) / 130 km))`: 94 at 10 km, 69 at 50 km, 47 at 100 km, 10 at 300 km (Oslo to Bergen), 2 at 500 km, 0 from about 690 km |
| County (fylke) | 60 | the pin is in Norway and in the place's county (15 counties, the 2024 ones) |
| Municipality (kommune) | 40 | the county is earned, and the pin is in the place's municipality (357) |
| Grace | both | the pin is within 2 km of the place |

- Why 130 km: Norway is about 1,750 km long, so the world game's 2,000 km scale would still give 45 points for a pin at the wrong end of the country. 130 km puts zero near 700 km, half points near 90 km, and keeps a right-region guess (25 to 50 km) at 70 to 85. There is no country tier: every place is in Norway, so it would always pay. A pin outside Norway (beyond the 30 km coast snap) earns no county or municipality. County 60 and municipality 40 rather than 50 and 50, because the municipality is a bullseye bonus (realistic within about 10 km), the county measures knowledge.
- The units are the region data's `region` (fylke) and `county` (kommune) tiers for NO. A place's units are stored in the list, from the same simplified lookup a pin goes through, so a pin on the place always matches (the data test checks every place). The 2 km grace covers the about 1 km simplification near a boundary.
- Visibility, enforced in the API like the regular peers: `GET .../bonus/:roundId/peers` answers only for the caller's own round, and lists nothing until the caller has guessed it. The store query joins only from a guessed round of the caller's, and `bonusPeerScores` drops everything again for an unguessed one. Matching is by group, game day and place.

### Bonus places

- Built by `node apps/api/scripts/build-norway.ts` (`--refresh` downloads again) from GeoNames `NO.zip` and `alternatenames/NO.zip` (https://download.geonames.org/export/dump/, fetched 2026-12-13, CC BY 4.0, the same source and license as the world cities). Cached in `.scratch/data-cache/geonames-no*/`. Same cache, same bytes.
- Candidates: every municipality seat (GeoNames PPLA, PPLA2, PPLC), every populated place with 500 people or more, villages with 100 or more and an English Wikipedia article (Reine, Flåm, Henningsvær), and 13 point-like landmarks by hand (Nordkapp, Lindesnes, Preikestolen, Trolltunga, Galdhøpiggen, Gaustatoppen, Kjerag, Reinebringen, Romsdalshornet, Torghatten, Hornelen, Vøringsfossen, Låtefossen; the prompt says "Mountain in Norway"). Fjords, glaciers and plateaus are left out (no single right point), and Snøhetta (two mountains of that name).
- Names: GeoNames' Norwegian name, with æ, ø and å. A place GeoNames lists under its Sami name gets its Norwegian one from the alternate names (Kárášjohka is Karasjok, Ávanuorri Havøysund). "Å, Moskenes" is "Å".
- Removed: rows of the same name within 15 km (one town listed twice), names shared with another populated place farther away that is a seat or has 200 or more people, unless that one is a tenth of the size or less (Sandnes the city stays, the villages called Dale, Vik, Myre or Sandvika go: 39), places named like a municipality they are not in or like two municipalities (Bø, Våler, Hemnes), names with digits or brackets, places outside Norway by the country lookup (Røst, Husøya, Sponvika: the Natural Earth coast is too coarse) and places with no county or municipality. Svalbard and Jan Mayen are not in the list: GeoNames files them under SJ, the region data has no units there, and its places are few and far apart.
- Output (measured): 766 places, 58,337 bytes. By county: Vestland 122, Trøndelag 79, Innlandet 78, Nordland 70, Møre og Romsdal 66, Akershus 65, Rogaland 56, Agder 49, Troms 39, Buskerud 35, Finnmark 30, Østfold 30, Telemark 26, Vestfold 20, Oslo 1. 343 of 357 municipalities have a place. By population: 69 with 10,000 or more, 170 with 2,000 to 10,000, 232 with 500 to 2,000, 187 smaller, 108 with none known (95 seats, 13 landmarks).
- Format: `counties` and `municipalities` as `[id, name]` with the region data's ids, `places` as `[GeoNames id, name, lat, lng, population, municipality index, landmark kind or null]`. Parsed at startup by `parseNorwayPlaces`.
- `apps/api/src/geo/norway-places.test.ts` checks the count (300 to 1000), the size (under 200 KB), unique ids and names, every place inside Norway by the country lookup, its stored county and municipality equal to the lookup of its point, all 15 counties present, and the landmark kinds.
- Attribution: the GeoNames line in the You screen now names the bonus places too ("City and place data, including the bonus round's places in Norway, © GeoNames (geonames.org), CC BY 4.0, modified."); the county and municipality names are the region data's (ODbL, already credited).

## Accounts, groups, memberships

- Account: anonymous, created implicitly on the first create or join. Its credential is a random token `mt_` + 32 bytes base64url. The server stores only the SHA-256 hash. One account has many memberships.
- Group: unique name (case-insensitive) and a password. The creator is its admin and chooses both. The password is stored as a salted PBKDF2-SHA256 hash via Web Crypto (`crypto.subtle`, so `createApp` stays Web-only). Compare in constant time. Admin can rename the group and change the password later (`PATCH /api/groups/:groupId`).
- Membership: (account, group) unique, display name unique per group case-insensitively, role `admin` or `member`. Games, leaderboard rows and stats belong to the membership. Dealt cities belong to the group.
- Join: by group name + group password + chosen display name. Unknown group and wrong password return the same 401 `bad_password`.
- Create: open by default. If the server sets `GROUP_CREATION_PASSWORD`, `creationPassword` must match, so a public deploy cannot be spammed with groups. This is the original "password to get in", kept optional.
- Create and join take an optional bearer. With a bearer the new membership joins that account. Without, a new account is made and its token returned once in the response. Already a member of that group: 409 `already_member`.
- Join link for another device: `<origin>/#/join/<token>`. The token is in the URL fragment so it is never sent to a server or logged. The web app reads it, stores it in localStorage, validates it with `GET /api/me`, clears the fragment. The link carries every group the account is in.
- Browser session: token in localStorage under `maptap.token`, selected group id under `maptap.group`. Sign out removes both. No password is ever shipped in the web bundle.

## HTTP API

All JSON. All request bodies and query strings are parsed with the shared zod schemas at the edge. Errors are `ApiError`. Routes under `/api/groups/:groupId/` require a bearer whose account has a membership in that group, else 403 `forbidden`.

| Method + path | Auth | Request | Response |
| --- | --- | --- | --- |
| POST /api/groups | optional | CreateGroupRequest | 201 EnterGroupResponse (token when a new account was made) |
| POST /api/groups/join | optional | JoinGroupRequest | 200 EnterGroupResponse |
| GET /api/me | yes | | MeResponse |
| PATCH /api/groups/:groupId | admin | UpdateGroupRequest | Group |
| POST /api/groups/:groupId/games | member | | 201 Game (new) or 200 Game (existing in progress, idempotent, whatever day it started). 409 already_played_today when none is in progress and today's limit is used |
| GET /api/groups/:groupId/games/current | member | | Game or 404 not_found |
| GET /api/groups/:groupId/today | member | | TodayResponse: `{ status: "available" }`, `{ status: "in_progress", game }`, or `{ status: "played", game, nextAt }` with the last finished game started today and the ISO instant the next game day starts in GAME_TIMEZONE (DST aware) |
| POST /api/groups/:groupId/games/:gameId/guesses | member | GuessRequest | GuessResponse. 409 stale_round if `roundIndex` is not the current round |
| GET /api/groups/:groupId/leaderboard | member | LeaderboardQuery | LeaderboardResponse (finished games of that group only) |
| GET /api/groups/:groupId/stats/me | member | | StatsResponse (this membership only) |
| GET /api/groups/:groupId/games/:gameId/peers | member | | PeerScoresResponse: per round of the caller's own game that the caller has guessed, the other members' scores on that city, best first. 404 not_found when the game is not the caller's |
| GET /api/groups/:groupId/bonus | member | | BonusTodayResponse: `{ status: "locked" }` (no regular game finished today), `{ status: "available", index, played }`, `{ status: "in_progress", round, played }` (whatever day it began), or `{ status: "played", played, nextAt }` once BONUS_ROUNDS_PER_DAY are guessed today |
| POST /api/groups/:groupId/bonus | member | | 201 BonusRound (new) or 200 (the one in progress). 409 bonus_locked before a regular game is finished today, 409 already_played_today when today's bonus rounds are used. Only the place's name and landmark kind, never coordinates or units |
| POST /api/groups/:groupId/bonus/:roundId/guesses | member | BonusGuessRequest `{ guess }` | BonusGuessResponse `{ result: BonusResult }`. 404 when the round is not the caller's, 409 game_finished when it is already guessed |
| GET /api/groups/:groupId/bonus/:roundId/peers | member | | BonusPeerScoresResponse: the others' bonus scores on the same place and game day, best first, only once the caller has guessed; before that `rounds` is empty. 404 when the round is not the caller's |
| GET /api/health | no | | `{ ok: true }` |

## The group's scores per city

After placing a pin, a player sees what the others in the group scored on that city: on the result sheet, right under the score bar so it shows without scrolling on phones ("You are 2nd of 3 in Fjell on Bergen." and each name with its points), and under each row of the game summary. Each entry carries the display name, distance, distance points and the three tier bonuses, never the other pin's coordinates. Order: score, then distance, then name.

- Visibility rule, enforced in the API: `GET .../games/:gameId/peers` answers only for the caller's own game, and only for rounds of it the caller has already guessed. A round still to play is absent from the response, so others' closeness can never hint at the answer. The store query (`peerRounds`) also joins only on the caller's guessed rounds; `peerScores` in `apps/api/src/domain/peers.ts` drops anything else again.
- Matching is by game day and city: another member counts on a city when a game of theirs started on the same game day has a guessed round on the same city. It does not depend on how the day's cities are dealt. Rounds count as soon as they are guessed; the other member need not have finished the game. A member who met the city twice that day counts once, with their first guess.
- Only members of the group can read it (`requireAccount`, `requireMember`). Nobody else having played a city reads "Nobody else in Fjell has played Bergen yet."

## Storage

`Store` interface in `apps/api/src/store.ts` is the only thing the app knows about persistence. Two methods groups: accounts and token hashes, groups and memberships, games and rounds, aggregates for leaderboard and stats. Implementation now: `node:sqlite` file at `DATABASE_PATH` (default `./data/maptap.sqlite`), `:memory:` in tests. Vercel later means a Postgres (Neon) implementation of the same interface. Do not build it now. Do not let `node:sqlite` types leak outside `sqlite-store.ts`.

The daily limit is enforced inside the store: `createGame` checks for a game in progress, counts the membership's games on the game day (`countGames`) and inserts in one transaction, and returns `"already_played_today"` as a value. Two simultaneous starts from two devices create one game. The caller passes `seq`, the count it saw when choosing the deal; when another game was started since, `createGame` returns `"stale"`, writes nothing, and the app starts over.

The sqlite file carries `PRAGMA user_version` (now 5). A file at version 3 or 4 is upgraded in place (`UPGRADES` in `sqlite-store.ts`), one log line says so: version 4 adds `group_deals` (the group's first deal after it starts from an empty group history), version 5 adds the bonus round's `group_bonus_deals` and `bonus_rounds`. Games, rounds and deals stay. A file at an older version, or from before versioning, is moved aside, one log line says so, and a fresh database is created. On purpose: its rounds were scored by other rules. The backup is named after the first version above the file's: `<path>.pre-daily.bak` for version 0 or 1 (0 to 1000 round scale), `<path>.pre-regions.bak` for version 2 (country bonus 100, no state or county). `.1.bak` and up when that name is taken, never overwritten. A file from a newer version is refused. Rounds store `state_bonus`, `county_bonus` and `areas` (JSON, parsed with `RoundAreasSchema` on read).

Bonus rounds live in their own tables, so no game query, leaderboard total or stat can pick them up. `bonus_rounds` has one row per membership round, `(membership_id, game_day, idx)` unique and at most one unguessed row per membership (a partial unique index), the outcome columns all null or all set (`county_bonus`, `municipality_bonus`, `areas` as BonusAreas JSON). `createBonusRound` checks for a round in progress, counts the day's rounds and inserts in one transaction, and returns "limit" or "stale" as values, like `createGame`. `recordBonusGuess` is a compare-and-set on `guessed_at IS NULL`.

## Vercel readiness (keep in mind, do not build)

- `createApp()` returns a Hono app using only Web `Request`/`Response`. No `fs`, no `process` reads inside it. Config comes in as an argument.
- Data files are imported (`import cities from "../data/cities.json"`) so a bundler includes them in the function.
- No in-process state that matters between requests. No in-memory rate limiting or caches that change behavior.
- Frontend uses relative `/api` URLs. Vite dev proxies `/api` to `http://localhost:8787`.
- Later: `api/[[...route]].ts` re-exporting `handle(app)` from `hono/vercel`, a `vercel.json`, a Postgres store.

## Environment

`GROUP_CREATION_PASSWORD` (optional, gates group creation), `DATABASE_PATH`, `PORT` (default 8787), `GAMES_PER_DAY` (integer 1 to 1000, default 1; tests, e2e and seed runs that play many games set it high, there is no other bypass), `GAME_TIMEZONE` (IANA name, default `Europe/Oslo`, validated through Intl at startup). `apps/api/.env.example` documents them. `.env` is gitignored.

## Frontend

React 19, Vite, TypeScript. No router library, no state library, no CSS framework. Hash based views: `#/` game, `#/leaderboard`, `#/stats`, `#/account` (link, groups, admin settings), `#/welcome` (create or join a group), `#/join/<token>`. A header group switcher changes the active group.

Globe: `globe.gl` with a borderless, label-free satellite style texture, plus border lines drawn by the app when zoomed in (`borders.ts`). Components: `GlobeView` (imperative handle: `flyTo`, `setPin`, `showResult`, `showHeat`), `useHoldToSelect` (pointer events, 450 ms hold, cancel past 8 px of movement or on a second pointer, progress ring at the pointer). Touch and mouse behave the same. Pinch and drag still navigate the globe.

Test seam: in non-production builds `window.__maptap` exposes `{ latLngToScreen(lat, lng), getPin() }` so Playwright can hold at a known coordinate.

## Verification bar

- `npm run typecheck` and `npm test` green.
- Vitest for pure logic (scoring, bonus rules, picker, country lookup, token hashing) and for API behavior with `createApp` and an in-memory store, no network.
- Playwright e2e on desktop and a mobile viewport: create a group, join it from a second account with wrong then right password, same name in two groups, admin renames and changes password, hold to select, confirm, see result, play out a game, leaderboard shows the score, stats show it, join link in a second browser context lands on the same account, reload keeps the session and resumes the game.
- chrome-devtools pass: no console errors, no failed requests, screenshots of globe, result, leaderboard, stats on desktop and mobile.
