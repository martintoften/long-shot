# Requirements verification (independent)

Date 2026-12-13. Goal: check Finn Map Tap against every requirement the user stated, in real Chromium against real servers, without trusting the builders' tests. Evidence lives in `.scratch/verify-req/` (written `V/` below): screenshots, `facts.json` (numbers each test recorded), `problems-<run>.jsonl` (every console error, page error, failed request and 4xx/5xx), run logs.

How to rerun (deterministic except `1b`, which loads real NASA GIBS tiles; skip it with `REQ_OFFLINE=1`):

```
node .scratch/verify-req/pick-points.ts > .scratch/verify-req/scenarios.json   # run from apps/api; scenario points for item 3
npx playwright test -c e2e/playwright.requirements.config.ts                    # dev, stacks 5301/8901 and 5302/8902
npm run build -w @maptap/web && REQ_PROD=1 npx playwright test -c e2e/playwright.requirements.config.ts   # item 10
```

Stack 1 (5301/8901) runs with `GAMES_PER_DAY=1000`, stack 2 (5302/8902) with the default limit and `GROUP_CREATION_PASSWORD=req-creation`. Each api gets a fresh sqlite file under the system temp dir. The spec reads stack 1's file to learn which city a round asks, and for items 3 and 12 rewrites the five city ids of a fresh, unplayed game to chosen cities (Bergen, Denver, Kansas City, Ciudad Juárez, Lisbon, Tokyo, long names). The server, the UI and the scoring are untouched by that; only the picker is bypassed. Item 8 moves two finished games 10 days back in the same file to make This week differ from All time. All numbers are recomputed in the spec from `apps/api/data/*.json`, `city-units.json` and the API's own responses, never from server aggregate code.

## Results

RESULTS_TABLE

## Failures and findings by severity

FINDINGS

## What I could not run

- Changing the system clock across Oslo midnight. Covered by reading `nextAt` (item 5) and by the api unit tests in `apps/api/src/domain/game-day.test.ts`, which I read and whose values I checked by hand: Oslo days of 2027-03-28 (23 h) and 2027-10-31 (25 h) start at 2027-03-27T23:00Z, 2027-03-28T22:00Z, 2027-10-30T22:00Z and 2027-10-31T23:00Z, all local midnight. `npm test` green: shared 10, api 165, web 72 (`V/npm-test.log`), `npm run typecheck` green.
- A real phone or a real GPU. Touch is Chromium touch emulation through CDP, rendering is SwiftShader.
- A pinch that zooms the camera during a hold: CDP's second synthetic finger is emulated, and the hook cancels on the second pointer before the camera can move, so "pinch during a hold" is evidence of the cancel, not of a real two finger zoom.
