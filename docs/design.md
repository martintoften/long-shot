# Finn Map Tap design

Goal: a MapTap.gg style game, better. Players are shown a city and place it on a borderless, label-free globe. Distance and the places the pin lands in (country, state or province, county or municipality) decide the score. Deployable to Vercel later, not now.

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
- No borders, no labels, no place names on the globe. The whole point is that you have to know where things are.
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

- A city is "taken" for a membership once it is assigned to one of its rounds. Assignment happens when the game is created, all five at once. The `rounds` table has a unique `(membership_id, city_id)`. A membership never sees the same city twice until the pool is exhausted. Abandoned games burn at most 4 cities, which is acceptable.
- Other members and the same person in other groups are independent. Taken is per membership.

## Smart picker

Pure function, seeded rng injectable, no I/O: `pickGameCities({ cities, takenCityIds, countrySeenCounts, rng, n }) => City[]`.

1. Choose a country, not a city. Weight = `1 / (1 + seenCount[country])^2`. Not weighted by number of cities, otherwise the US, India and China dominate. Countries with no untaken cities are excluded.
2. Within one game: all countries distinct, and no continent more than 2 times. If the constraints cannot be met (tiny pool), relax continent first, then distinctness.
3. Within the country, choose an untaken city weighted by `sqrt(pop)` so recognisable places come up more than villages but small ones still appear.
4. `countrySeenCounts` is derived from the user's past rounds. Rounds a user played badly are not special-cased. Variety only.

## Accounts, groups, memberships

- Account: anonymous, created implicitly on the first create or join. Its credential is a random token `mt_` + 32 bytes base64url. The server stores only the SHA-256 hash. One account has many memberships.
- Group: unique name (case-insensitive) and a password. The creator is its admin and chooses both. The password is stored as a salted PBKDF2-SHA256 hash via Web Crypto (`crypto.subtle`, so `createApp` stays Web-only). Compare in constant time. Admin can rename the group and change the password later (`PATCH /api/groups/:groupId`).
- Membership: (account, group) unique, display name unique per group case-insensitively, role `admin` or `member`. Games, taken cities, leaderboard rows and stats belong to the membership. Taken cities are per membership.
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
| GET /api/health | no | | `{ ok: true }` |

## Storage

`Store` interface in `apps/api/src/store.ts` is the only thing the app knows about persistence. Two methods groups: accounts and token hashes, groups and memberships, games and rounds, aggregates for leaderboard and stats. Implementation now: `node:sqlite` file at `DATABASE_PATH` (default `./data/maptap.sqlite`), `:memory:` in tests. Vercel later means a Postgres (Neon) implementation of the same interface. Do not build it now. Do not let `node:sqlite` types leak outside `sqlite-store.ts`.

The daily limit is enforced inside the store: `createGame` checks for a game in progress, counts the membership's games on the game day (`countGames`) and inserts in one transaction, and returns `"already_played_today"` as a value. Two simultaneous starts from two devices create one game.

The sqlite file carries `PRAGMA user_version` (now 3). A file at an older version, or from before versioning, is moved aside, one log line says so, and a fresh database is created. On purpose: its rounds were scored by other rules. The backup is named after the first version above the file's: `<path>.pre-daily.bak` for version 0 or 1 (0 to 1000 round scale), `<path>.pre-regions.bak` for version 2 (country bonus 100, no state or county). `.1.bak` and up when that name is taken, never overwritten. A file from a newer version is refused. Rounds store `state_bonus`, `county_bonus` and `areas` (JSON, parsed with `RoundAreasSchema` on read).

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

Globe: `globe.gl` with a borderless satellite style texture. Components: `GlobeView` (imperative handle: `flyTo`, `setPin`, `showResult`, `showHeat`), `useHoldToSelect` (pointer events, 450 ms hold, cancel past 8 px of movement or on a second pointer, progress ring at the pointer). Touch and mouse behave the same. Pinch and drag still navigate the globe.

Test seam: in non-production builds `window.__maptap` exposes `{ latLngToScreen(lat, lng), getPin() }` so Playwright can hold at a known coordinate.

## Verification bar

- `npm run typecheck` and `npm test` green.
- Vitest for pure logic (scoring, bonus rules, picker, country lookup, token hashing) and for API behavior with `createApp` and an in-memory store, no network.
- Playwright e2e on desktop and a mobile viewport: create a group, join it from a second account with wrong then right password, same name in two groups, admin renames and changes password, hold to select, confirm, see result, play out a game, leaderboard shows the score, stats show it, join link in a second browser context lands on the same account, reload keeps the session and resumes the game.
- chrome-devtools pass: no console errors, no failed requests, screenshots of globe, result, leaderboard, stats on desktop and mobile.
