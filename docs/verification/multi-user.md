# Multi-user verification: shared group deal and others' scores per city

Date: 2026-12-13. Verifier: agent, real Chromium (Playwright, SwiftShader WebGL), one browser context per user (own localStorage, own account). No application code was changed.

## How to rerun

```sh
MAPTAP_MU_DB=/tmp/mu/mu.sqlite npx playwright test -c e2e/playwright.multi-user.config.ts   # scenarios 1-6, 8, 9 (about 3.5 min)
node e2e/multi-user-restart.mts                                                               # scenario 7, reuses that database
```

- `e2e/playwright.multi-user.config.ts`: its own api (8851) and web (5251), throwaway sqlite, `GROUP_CREATION_PASSWORD=mu-create`, `GAMES_PER_DAY=1` (override with `MAPTAP_MU_GAMES_PER_DAY`). One game a day is used so that a revisit shows the played summary; game N > 1 is covered by the restart step.
- `e2e/multi-user.spec.ts`: the scenarios, serial. Writes `.scratch/multi-user/evidence-<run>.json` (and `evidence-latest.json`) plus screenshots.
- `e2e/multi-user-restart.mts`: starts and stops its own api on 8852 (by pid) on the spec's database with `GAMES_PER_DAY=3`, twice. Writes `.scratch/multi-user/restart-latest.json`.
- `.scratch/multi-user/layout-check.mts`: one-off phone check with four or five others on the result sheet (api 8852 / web 5252, started and stopped by me).

Guesses are placed in the browser by hold-to-select at a point offset from the true city (per player and round), so the scores differ and the best-first order changes between cities.

Only one player's page is open at a time. The other players' contexts stay alive, and their pages are reopened when it is their turn (the same person coming back to the app). See "Test harness notes".

## Result

| # | Scenario | Result |
| --- | --- | --- |
| 1 | Same five cities, same order, late joiner included | PASS |
| 2 | First guesser sees the empty state; api returns only round 1 with no scores | PASS |
| 3 | Later guessers see the others' scores best first; numbers equal the api and each player's own result | PASS |
| 4 | No leak before your own guess; 401 / 403 / 404 | PASS |
| 5 | Summaries list every city with the others' scores; leaderboard totals add up | PASS |
| 6 | Second group gets its own deal and sees nothing of the first | PASS |
| 7 | Deal and peers survive an api restart; game N of the day shared (GAMES_PER_DAY=3) | PASS |
| 8 | Layouts at 390x844, 360x640, 1440x900 | PASS on desktop. Phones: works, but the others' scores are hidden on the result sheet until you scroll (finding F1) |
| 9 | Console errors and failed requests | PASS (only the expected 401 from the creation password step) |

No functional bugs found in feature A (shared deal) or feature B (peers).

## Evidence (full run `sliea`, database `/tmp/maptap-mu-run5/mu.sqlite`, file `.scratch/multi-user/evidence-sliea.json`)

The numbers below are from run `sliea`, which the restart and phone checks reused. After a one-line spec fix (how the phone sheet is scrolled for the screenshot), a last full run `stwdh` passed 7/7 on a fresh database (Kingston, Nuuk, Thimphu, Wiener Neustadt, Bimbo, the same for all three players; `evidence-stwdh.json`). The `s1`-`s6` and `s8-result-*`/`s8-summary-*` screenshots in `.scratch/multi-user/` are from that last run, so they show those cities. The `*-4peers*` screenshots are from `sliea`.

### 1. Shared deal

Ada created "Atlas sliea" in the UI. The server asked for the creation password, the form showed the field, and the second submit created the group. Bob joined in the UI, Ada and Bob started their games, then Cara joined in the UI and started. There were three different game ids.

| Round | Ada | Bob | Cara |
| --- | --- | --- | --- |
| 1 | Encarnación, Paraguay | Encarnación, Paraguay | Encarnación, Paraguay |
| 2 | Aschersleben, Germany | same | same |
| 3 | Mandalay, Myanmar | same | same |
| 4 | Alofi, Niue | same | same |
| 5 | Mindelo, Cabo Verde | same | same |

These are the city prompts the UI showed. They are cross-checked against `GET /today` (`current.city`, index 0) with each token at the start, and against `completed[]` of each finished game at the end. Before anyone guessed, `GET .../peers` returned `rounds: []` for all three. Screenshots: `.scratch/multi-user/s1-{ada,bob,cara}-city1.png`.

Earlier runs on fresh databases gave other deals (Cầu Giấy; Sanaa; Dalap-Uliga-Dorrit), each identical across the three players.

### 2. Ada first

Result sheet: "Nobody else in Atlas sliea has played Encarnación yet.", with no peer rows. Ada's peers response: `{"rounds":[{"index":0,"city":"Encarnación","scores":[]}]}`. At that moment Bob, who had not guessed, got `rounds: []`. Screenshot: `s2-ada-result-city1-empty.png`.

### 3. Bob and Cara on city 1

Each player's own result: Ada 200 (2.2 km, all tiers), Bob 145 (133 km, country), Cara 131 (445 km, country).

- Bob's sheet: "You are 2nd of 2 in Atlas sliea on Encarnación.", then "Ada 200" (`s3-bob-result-city1.png`).
- Cara's sheet: "You are 3rd of 3 ...", then "Ada 200, Bob 145" (`s3-cara-result-city1.png`).
- Ada's api: Bob 145, then Cara 131. Bob's api: Ada 200, then Cara 131. Every part of each peer row (distanceScore, country, state and county bonus, score, km) equals that player's own guess response.
- Ada had already moved past her sheet, so she sees Bob and Cara on city 1 in the played summary after a reload (scenario 5). The result sheet loads the scores once, when it opens. It does not update while open (by design, see Observations).

### 4. Leak check and access

Ada and Bob guessed city 3 (Mandalay). Cara, who had not, got rounds `[0, 1]` from peers, and the response body did not contain "Mandalay". Cara then guessed it: rounds became `[0, 1, 2]`, round 2 = Ada 180, Bob 138, and her sheet showed the same.

| Call | Status |
| --- | --- |
| peers, no token | 401 |
| peers, malformed or unknown token | 401 |
| peers, Bob's token on Ada's game id | 404 |
| peers, Cara's token on Ada's game id | 404 |
| peers, unknown game id | 404 |
| peers, Dan (other group) on Ada's group and game | 403 |
| peers, Dan's own group with Ada's game id | 404 |
| today / leaderboard / start game, Dan on Ada's group | 403 / 403 / 403 |

### 5. Everyone finished

Each page was reopened, giving the played summary ("Today's game"). Every row lists the others best first, equal to the api and to their own results:

| City | Ada | Bob | Cara |
| --- | --- | --- | --- |
| Encarnación | 200 | 145 | 131 |
| Aschersleben | 86 | 200 | 176 |
| Mandalay | 180 | 138 | 180 |
| Alofi | 96 | 200 | 77 |
| Mindelo | 73 | 148 | 200 |
| Total | 635 | 831 | 764 |

On Mandalay, Ada and Cara tie at 180. Both lists order the tie by distance (Ada 2 km before Cara), and Bob's list shows "Ada 180, Cara 180". In the leaderboard (`sort=total`), Bob 831, Cara 764 and Ada 635 each have games 1, with best, total and avg equal to the sum of their five city scores. Screenshots: `s5-{ada,bob,cara}-summary.png`, `s5-ada-board.png`.

### 6. Second group

Dan created "other group sliea" in the UI and got Gagnoa (Ivory Coast), Bushekeri (Rwanda), Male (Maldives), Saint Peter Port (Guernsey), Basseterre (Saint Kitts and Nevis). That is no overlap with Ada's group. Dan's peers: 5 rounds, all empty. Dan's board lists only Dan, and Ada's board does not list Dan. Dan's summary says "Nobody else in other group sliea has played these cities yet." (`s6-dan-summary.png`). Dan gets 403 or 404 on everything of Ada's group (table above).

### 7. Restart (`restart-latest.json`)

- Before the restart, `group_deals` held one 5-row deal (seq 0) per group.
- After the restart (GAMES_PER_DAY=3), Ada's peers were unchanged: 5 rounds with Bob and Cara on each, in the order Ada was shown. The leaderboard persisted.
- Eve joined after the restart. Her game 1 = Encarnación, Aschersleben, Mandalay, Alofi, Mindelo, in the same order.
- Game 2: Ada and Bob both got Ali Sabih, Larnaca, Hayang, Kaohsiung, Amatitlán, which shares no city with game 1. Bob's game 2 peers show only Ada.
- Second restart: Bob's game 2 peers were unchanged. Cara's game 2 = the same five. Her peers show Ada and Bob, not Eve (Eve played game 1 only).
- Game 3 was shared (Nassau, ‘Anjarah, Gokwe, Mariehamn, Janakpur). Ada's fourth start returned 409 `already_played_today`, and `/today` = played with `nextAt`.
- After this, `group_deals` holds seq 0, 1, 2 for Ada's group and seq 0 for Dan's.

### 8. Layouts

Desktop 1440x900 (`s8-result-1440x900.png`, `s8-summary-1440x900*.png`): the peers line and the scores sit fully in the right panel, above the button.

Phones (`s8-result-390x844-4peers{,-scrolled}.png`, `s8-result-360x640-4peers{,-scrolled}.png`, `s8-summary-{390x844,360x640}*.png`; numbers in `layout-check.json` and `evidence-sliea.json` `s8result`):

| Viewport | Sheet content / visible | Peers headline top | Pinned button top | Scroll needed to see the scores |
| --- | --- | --- | --- | --- |
| 390x844 | 459 / 323 px | 720 | 710 | 136 px |
| 360x640 | 271-296 / 231 px | 471-511 | 514 | the scores row ends at or below the button top; up to 65 px with 4-5 others |

The summary on phones lists the others under each row. It scrolls like the rest of the summary and is fine.

## Findings

F1 (UX, medium, not a functional bug). On phones the others' scores are hidden on the result sheet. The peers block sits below the places list, and the sheet's 45% height cap puts it under the pinned "Next city" / "See your game" button. That is true at 390x844 as well as at 360x640: the previous agent's note mentioned only 360x640. Nothing shows that more is below; the sheet just looks complete.

Repro: play a city someone else has already guessed, at 390x844. The sheet shows distance, bar and places, then the button. The "You are 2nd of 3 ..." line and the names appear only after scrolling the sheet.

Judgement: not acceptable for the feature's main moment on the most common phone size. Suggested fixes, not made: move the peers block above the places list on narrow screens, or show only the headline line ("You are 2nd of 5") above the fold with the names after. The summary covers the same data, so nothing is lost; the feature is just hard to discover.

Status: fixed later the same day. The others' scores now sit right under the score bar on the city and the bonus result, on one line of names that scrolls sideways with a fade where more are hidden (one shared line with "You are 2nd of 5" below 700 px tall), and phones show the distance at 56 px (34 below 700 px tall). Guarded by the "with N others" tests in `e2e/app-layout.spec.ts` (360x640, 390x844, 1440x900; 0, 1, 3, 4 and 6 others).

## Observations (by design, for the record)

- The result sheet loads the others' scores once, when it opens. Scores from members who guess later appear in the summary or on a later visit, not live.
- With GAMES_PER_DAY > 1, a member who finished and comes back sees "available" (start another game), not the summary. The others' scores for a finished game are then visible only in the summary right after the fifth city. With the production default of 1, the played summary shows them on every visit.
- Matching is by game day and city. A member who joins later and plays game 1 shows up in earlier players' peers for game 1. Eve did, after the restart.

## Test harness notes (not app bugs)

- With three or four globe pages open at once, SwiftShader made holds and camera moves unreliable. Two runs timed out because of that. Freezing idle pages through CDP made later clicks hang. Only one page is now open at a time, and a full run takes about 3.5 minutes.
- A hold sometimes did not drop a pin on the first try. In the final run that happened six times, recorded in `pinRetries`, and each second hold worked. Once, in an earlier run, the pin landed 52 degrees from the hold point right after a programmatic `setView`, probably a camera still settling. The spec now holds again until the pin is near the target. Globe input is out of scope here. Another agent was editing the globe and borders at the same time: borders showed in some runs and not in others. Screenshots also show the country borders in some runs.
- The working tree changed under the run. Another agent added a Norway "bonus round" (`apps/api/src/domain/bonus.ts`, Play.tsx summary "Play bonus round", leaderboard `bonusRounds` / `bonusTotal`). It did not affect these checks, but the summary screenshots include it.
- On phone sizes the summary screenshots show no globe above the sheet, just the starfield. This is a globe visual, out of scope, and possibly the concurrent globe work.

## Gates

- `npm test`: shared 17, api 212, web 100. All pass.
- `npm run typecheck`: clean (0 errors).
- The new spec files typecheck standalone. The repo typecheck does not cover `e2e/`.
