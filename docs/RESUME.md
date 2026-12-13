# Resume note (second pause, 2026-12-12)

Goal: Finn Map Tap, a MapTap.gg style geography game in TypeScript. Borderless globe, hold to select, city picker with variety and no repeats per group (the whole group gets the same cities each day), groups with per-group names and an admin-set password, token account with a cross-device link, leaderboard, stats by region and over time. Built so it can move to Vercel later (not started).

Read first: `docs/design.md` (binding spec, already updated for daily play and the new scoring), `docs/ui-design.md` (visual plan), `docs/ui-notes.md` (deviations), `docs/research/regions.md` (state and county design), `docs/research/globe.md`, `docs/research/data.md`.

Run it: `npm run dev -w @maptap/api` (port 8787) and `npm run dev -w @maptap/web` (port 5173). Nothing is running now. To play more than one game a day while testing, start the API with `GAMES_PER_DAY=1000`.

No git repo exists (never initialised, nothing committed). The files on disk are the checkpoint.

## Rules as decided (the user's latest wording in brackets)

- Score per city: distance 0 to 100, plus country bonus. Game of 5 cities is 0 to 1000. ["score 0-100 per selection, 0-1000 per game, bonus point for correct country"]
- One game per member per day, game day counted in `GAME_TIMEZONE` (default Europe/Oslo), `GAMES_PER_DAY` default 1. An unfinished older game is returned first. ["one game per day"]
- Also points for the right state and the right county or municipality. ["country and county / municipality", "what about states"] Decided split, per city: 100 distance, 50 country, 30 state or province, 20 county or municipality, perfect city 200, perfect game 1000. A tier with no data counts as a hit whenever the tier above hits. A guess within 2 km of the city earns every tier. Data: Overture Maps divisions (ODbL) with Brazil's municipalities from geoBoundaries (CC BY 3.0 IGO), one file per country. Details and numbers in `docs/research/regions.md`.
- Globe: zoom must stay sharp at city level (tiled imagery over the base texture, no labels at any zoom). Borders: none zoomed out, clear country and state or province lines when zooming in (Natural Earth lines drawn by `apps/web/src/globe/borders.ts`, see `docs/research/globe.md`, "Borders"). ["when zooming in we need clearer border for country, state/country"] A pin must never drop while the globe is panning, coasting or zooming. ["globe zoom needs better resolution", "when panning, dont start the hold to select location"]

- Bonus round: Norway. ["I also want a bonus round which is Norway only, this should be a separate list of Norwegian locations."] Defaults we chose, each a constant and easy to change: ONE place a day (`BONUS_ROUNDS_PER_DAY = 1`), opened by finishing the day's regular game, shared per group per day like the cities, from `apps/api/data/norway-places.json` (766 places from GeoNames, CC BY 4.0, built by `apps/api/scripts/build-norway.ts`). Its own score 0 to 200 (distance 100 on a 130 km scale, county/fylke 60, municipality/kommune 40), kept APART from the 0 to 1000 game and its ranking; the board shows it on its own line. Details in `docs/design.md`, "Bonus round: Norway". Schema version 5 adds `group_bonus_deals` and `bonus_rounds` in place.

## State at the pause

Gates: `npm test` green (shared 9, api 103, web 56). `npm run typecheck` has 2 errors, both in `apps/api/src/geo/region-data.ts` (imports `data/regions/index.json` and `region-loaders.ts`, which the unfinished build script has not generated yet).

| Unit | State |
| --- | --- |
| API daily limit plus 0 to 100 and 100 scoring | Done, reviewed by me, 103 tests, curl proof on real data. `TodayResponse` lives in `packages/shared`. Config `GAMES_PER_DAY`, `GAME_TIMEZONE`. Migration moves an old sqlite file aside to `<path>.pre-daily.bak`. Your earlier dev games are in `apps/api/data/maptap.sqlite.pre-daily.bak`. |
| Small phone layout and web hardening (lazy globe, borders, robots, fs.deny) | Done and reviewed earlier. `e2e/app-layout.spec.ts` guards the button position. |
| Play screen daily states and new score display | UNFINISHED, UNREVIEWED. Agent stopped mid work. Files touched: `apps/web/src/app/{Play.tsx,Stats.tsx,AppShell.tsx,app.css,play-state.ts,countdown.ts,regions.ts?,format.ts,chart.ts}` with tests, `apps/web/src/api/client.ts`, `e2e/daily-today.spec.ts`, `e2e/playwright.daily.config.ts`, `e2e/playwright.app.config.ts` (GAMES_PER_DAY). Unit tests pass, the e2e and screenshots were not done. Check it against the `today` states: available, in progress, played with countdown. |
| Globe zoom sharpness and pan guard | UNFINISHED, UNREVIEWED. Agent stopped mid work. Files: `apps/web/src/globe/{detailTiles.ts,GlobeView.tsx,useHoldToSelect.ts}`, `e2e/globe-{pan,tiles}.spec.ts`, `e2e/globe-helpers.ts`, `e2e/globe.spec.ts`, `docs/research/globe.md`. Last finding: Alps at altitude 0.5 made 182 tile requests, about 3 times what the view needs, so the tile level choice was being tuned. The tile source it chose must still be checked for license and for no borders or labels at zoom 5 to 8. |
| Regions data and lookup (unit 1 of 2) | UNFINISHED. Files: `apps/api/scripts/build-regions.ts`, `apps/api/src/geo/region-{data,lookup}.ts`, `@duckdb/node-api` in `apps/api/package.json`. `apps/api/data/regions/` is empty, nothing generated yet. `.scratch/regions-*` holds about 1.4 GB of downloads and can be deleted once the build works from scratch. |
| Requirements verification | NOT DONE. The verifier was stopped. `e2e/requirements.spec.ts` and `e2e/playwright.requirements.config.ts` are drafts written against the OLD rules (1000 per round, unlimited games). Rewrite them for the new rules or start over. No report was produced. |

## Next steps in order

1. Review the two stopped web units (Play screen, globe). For each: read the diff, run `npm run typecheck`, `npm test`, `npm run build -w @maptap/web`, `npx playwright test -c e2e/playwright.app.config.ts`, the daily config, and the globe specs on a free port (copy `.scratch/playwright.5411.config.ts`). Finish what is missing from each brief (screenshots at 1440x900, 390x844, 360x640, and for the globe a before and after of the zoom at Oslo). Fresh agents, each with the original brief plus this note.
2. Finish regions unit 1: build script, generated `data/regions/**` and `region-loaders.ts`, `region-lookup.ts` with tests and the invariant over all 30,793 cities. The brief is in the task history, in short: build per country files from the pinned Overture release, simplify to about 1 km, Latin names, lookup interface `lookup(point, country, level)` and `hasLevel(country, level)`, no node-only APIs in the lookup, static dynamic imports so Vercel can trace the files, report sizes and speeds.
3. Regions unit 2 (integration): `packages/shared` scoring constants (distance 100, country 50, state 30, county 20) and `RoundResult` fields for the state and county bonuses plus the names of the true and guessed areas; API scoring with the no-data rule and the 2 km grace, tests; result sheet that shows each tier earned and the area names ("Bergen is in Vestland, your pin was in Bjørnafjorden"); stats may group by country only, keep as is; the attribution lines for ODbL and geoBoundaries in the You screen; update `docs/design.md` and `docs/ui-design.md`.
4. Full requirements verification by a fresh agent against the new rules, real browser, desktop and mobile emulation, leaving a rerunnable spec and `docs/verification/requirements.md`. Items: globe sharp, label-free, borderless zoomed out and with country and state lines zoomed in, hold to select (also not while panning), scoring numbers equal API and formula, daily limit and countdown, groups and admin, join link across devices, localStorage session, no city repeats, variety, leaderboard and stats, persistence across API restart, production build without the test seam, console errors.
5. Final report to the user. Decided since: cities are shared per group per day (every member gets the same five, game N of the day the same for all, no repeats per group), see `docs/design.md`, "Cities and taken". Open choices to list (all reversible): county tier is luck-heavy by country size; day boundary in Europe/Oslo.

## Not built, on purpose

- Keyboard way to drop a pin (arrow keys plus Enter, about 80 lines plus a test).
- Rate limit on group create and join (each costs about 66 ms of hashing). Use a platform rule on Vercel.
- The Vercel move, about 1.5 to 2 days: Postgres `Store`, `api/[[...route]].ts`, `vercel.json`. Region files add about 28 MB to the bundle, fine under Vercel's limit.

## Gotchas

- Concurrent npm: use `scripts/npm-locked.sh`, never bare `npm install` while agents run.
- Ports: user dev 5173 and 8787. Agents get their own. All project servers were stopped at this pause, confirm with `lsof -nP -iTCP -sTCP:LISTEN | grep node`. Other node listeners on 52xx ports belong to the realestate project, leave them.
- Headless WebGL needs `--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist` (already in the configs).
- A silent no-op edit cost me once: I added `TodayResponse` to shared with a string replace whose anchor did not match. After scripted edits, grep for the result.
- `npm audit` still flags `@hono/node-server` `serveStatic`, which nothing calls.
- Attribution the app must show: GeoNames (CC BY 4.0), Natural Earth, NASA Blue Marble, the tile source chosen by the globe agent, and after regions land: Overture and OpenStreetMap contributors (ODbL 1.0) plus geoBoundaries and IBGE lines.
- Models per `~/.claude/rules/pstack-models.md`: implementers opus high, verifiers and research opus medium.
