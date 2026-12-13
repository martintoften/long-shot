# UI notes

Decisions taken while building `docs/ui-design.md`, where the plan was silent or did not survive a real screen. Screenshots of every screen are in `.scratch/ui-shots/` (gitignored), `d-*` at 1440x900 and `m-*` at 390x844.

## Where things live

- `src/app/AppShell.tsx` owns the one `GlobeView`. Every screen draws over it. Play stays mounted (hidden) while another tab is open, so a placed pin or an open result survives a look at the board.
- `src/app/session.ts` is a pure reducer plus a localStorage mirror. `src/app/store.ts` holds the one store and the api client in module scope and reads them through `useSyncExternalStore`. No context provider: there is one session per tab and nothing to inject.
- `src/app/router.ts` is the hash router. Paths follow `docs/design.md`: `#/`, `#/leaderboard`, `#/stats`, `#/account`, `#/welcome`, `#/join/<token>`. `#/sandbox` is dev only and is not in the production bundle (checked in `dist`).
- Play is one pure reducer in `src/app/play-state.ts` (`loading`, `failed`, `available`, `guessing`, `result`, `summary`, `played`, plus a `conflict` flag), driven by `GET /today`. `Play.tsx` only runs the effects (fetch, timers, globe). Play is keyed by group in `AppShell`, so a group switch mounts a fresh Play that asks about its own day.
- `src/app/bonus-tiers.ts` is the one list of bonus tiers (country, state, county), each with a short label, a full name, its `SCORING` size and where its points and places sit in the round result. The result bar, its legend, the place list, the result sentence and the summary marks map over it.

## Choices the plan left open

- **Active group on Play.** A 13 px Dusk line under the running score, top right. It is the least busy corner and sits with the other "where am I" facts.
- **Starting a game.** Play asks `GET /today` and starts nothing on its own. `available` shows the start state and its button calls `POST /games`. A 409 `already_played_today` (the other device used the day first) refetches today, which says played. `in_progress` resumes on both devices at the server's round.
- **Summary and played** are one sheet. Right after the fifth round it is the summary (focus moves to "See the board"), and from the next visit to Play, a reload or another device it is the played state. The summary stays on screen even if the server already says the next game is open, until the player leaves Play.
- **Countdown.** Minutes round up, so it reads "1 min" until the moment the next game opens, and the timer wakes exactly when the shown minute changes. The polite live region says "Next game opens in under 8 hours." and changes once an hour, not every minute. The line under it is "Tomorrow at 00:00" in the device's clock ("Today at 18:00" in New York). Two seconds after `nextAt` the screen asks the server again; if the device clock runs ahead and the server still says played, it waits longer each time, up to a minute.
- **Two devices.** A guess answered 409 `stale_round` or `game_finished` refetches today and shows the line "This round was already answered on another device." above the next round, or at the top of the played sheet. It goes away at the next action.
- **Summary rows** show the round total in Reef or Coral, after the distance and one bonus mark per tier, so the five numbers add up to the total above them.
- **Close or far.** A round is Reef (close) at half the distance points or more (`SCORING.distanceMax / 2`, about 1,400 km), else Coral. Distance alone decides it: a pin just over a border is still close. It sets the round markers and the score color in the summary.
- **Result bar color.** The distance fill uses the same Coral to Signal yellow to Reef ramp as the stats globe, by share of the distance points (`SCORING.distanceMax`). The plan said "Reef to Signal yellow". A far guess in yellow would read as the primary action color and break the meaning of Coral.
- **Reveal timing.** The camera swing (1200 ms) and the arc draw (700 ms) start together, then the distance counts up from 700 ms for 900 ms. Swinging after the arc would draw half the arc off screen when the truth is on the far side.
- **Mobile result.** While the result sheet is open the globe area shrinks to the space above it, and the reveal frames both points there. Without this the guess often sat under the sheet.
- **Between rounds** the camera pulls back to the whole globe, so the last close up does not hint at the next city.
- **Welcome on phones** is a bottom sheet, not a centered one, to keep the actions in the thumb zone. On wide screens it is centered as planned.
- **Desktop panel** floats 12 px from the edges with the 14 px sheet radius, and the globe area shrinks to what is left, so the globe stays centered.
- **Board rows.** The two values not sorted by sit in the sub line with the game count. With the period set to This week and nothing played, the empty line says so.
- **Summary rank** is the player's place on the all time board by best game, with the group name.
- **Sign out** asks once more, because the device link is the only way back to the same name.
- **Truth marker** is a white ring with a thin Deep water edge, so it reads on ice and desert. The repeating pulse rings the globe had at the truth are gone: the plan wants the reveal to be the only motion.
- **Space** is a transparent canvas over a radial Deep water background that falls off a shade toward the corners. A flat `#0A1530` clear color would fail the globe spec's dark space check: its channel mean is 26.3 against a limit of 25 (computed, not run).

## Type

- Tabular figures only on number columns and counters. Schibsted Grotesk's `tnum` also gives the comma and period tabular widths, which put a visible gap into running text ("game ."). Number columns use Bricolage Grotesque, the plan's numeral face, whose tabular comma stays narrow.

## Color checks (measured)

- Dusk on Chart blue: 5.6:1. Ice on Chart blue: 12.6:1. Deep water on Signal yellow: 12.5:1. All pass 4.5:1.
- Heat ramp, with the dataviz validator, dark mode on `#0A1530`, all pairs: CVD worst pair Reef against Coral 11.1 (deutan), above the target of 8. Normal vision worst pair 22.2. Contrast against the surface passes 3:1 for all three. The lightness band check fails on purpose: the dots sit on satellite imagery and the ramp's ends are the plan's semantic colors, which are lighter than the band. Each dot carries a 2 px Deep water ring, and the same values are listed as text in the stats sheet with the same color dot, so color is never the only channel.

## Short screens (unit 1 of the small-phone fix)

Checked at 320x568, 360x640, 390x844, 844x390 and 1440x900, and with the keyboard emulated as 360x400. Rerun `node .scratch/ui-shots/fix3-shots.mjs <seed.json> fix3` for the screenshots and the reach numbers. `e2e/app-layout.spec.ts` guards the result and summary buttons at 360x640, 320x568 and 844x390. It failed when the sheets were moved under the tab bar, and when the sticky footer and the compact rules were removed.

- **Pinned action.** The result and summary sheets scroll inside themselves. Their buttons sit in a sticky footer at the sheet's bottom edge, above the tab bar. On phones both summary buttons share one row, so the footer stays one button tall at 320.
- **Compact result** below 760 px of height: a 56 px distance, a thinner bar and tighter spacing. In portrait the sheet fills its whole 45 percent slot, so the globe meets it with no empty band and the button stays at the same spot every round.
- **The sentence gives way** below 700 px of height in portrait. It repeats the distance and the legend's country line, and the live region still reads it out. Showing it there cut it mid-line or pushed the button down.
- **Landscape phones** dock the sheets on the right above the tab bar, as on wide screens.
- **Narrow phones** (under 360 px) set the city in 24 px. At 34 px, short names broke inside the word beside the round markers.
- **Keyboard.** Docked sheets have 16 px of scroll padding, so a field the keyboard scrolls into view keeps its focus ring clear of the tab bar.

## Load and contrast (unit 2)

Numbers from `node .scratch/measure-load.mjs <dist>` on the production build, one run each, gzip, kB = 1000 bytes.

- **Lazy globe.** `GlobeView` (three.js and globe.gl) loads through `React.lazy`. The Welcome text and forms paint over a placeholder in the globe's own space gradient, and the globe fades in over it. Entry chunk 663.2 kB before, 107.3 kB after. JS and CSS on first load are about the same (668.5 and 669.0 kB), because the globe chunk still loads on Welcome, after the first paint. On a phone with Slow 4G and 4x CPU the h1 painted at 7.1 s before and 1.5 s after. The globe was ready at 7.6 s before and 8.4 s after: its chunk now starts only once the entry has run. No `manualChunks`: the globe chunk is one cacheable unit and splitting it would not change what Welcome loads.
- **Texture.** Every globe starts on the 4K texture, and `index.html` preloads only that file. Play on a desktop with a GPU that takes 8K swaps it in once the 4K one shows. First load of Welcome on desktop: 2,708.9 kB before (8K texture 1,912.7 kB), 1,575.0 kB after. Phone unchanged at about 1,575 kB.
- **Control borders.** Inputs and outlined buttons use `--control-line`, Dusk at 0.7. `node .scratch/contrast-borders.mjs`: input border against the sheet 3.26:1, against its own fill 3.97:1, outlined button on a sheet 3.50:1. The verifier's 0.6 reaches 3:1 only against the input's own fill (3.25:1). Against the sheet around the field it gives 2.67:1.
- **Dev server.** `server.fs.deny` adds `**/apps/api/data/**` to Vite's defaults. `/@fs/<repo>/apps/api/data/cities.json` answered 200 with 2.8 MB before and answers 403 now. `./`, `../`, percent-encoded and upper-case variants also answer 403.
- **SEO.** `index.html` has a meta description (theme color was already there). `public/robots.txt` allows all, so `/robots.txt` is text, not the app HTML.

## Bonus tiers (state and county)

Screenshots `tiers-*` in `.scratch/ui-shots/`, from `node .scratch/tiers-shots.mjs play` and `played` (see the script head). They rewrite the page's guess to a chosen point: exact, 30 km in the same state, the neighbouring state, another country, the sea.

- **Marks that were not earned.** Summary rows used to draw every tier as an outlined "+100", earned or not, so a 33 point game showed five "+100". Now an earned tier is a filled mark with the points it gave and a missed one is an empty slot, on the rows and on the bar alike. Empty, not a dim "none": three "none" per row was louder than the marks.
- **Place list on phones.** One line per tier, "Pin: X" instead of "Your pin: X", the legend hidden (it repeats the list, the live region still reads it). Below 700 px of height the distance drops to 44 px. `e2e/app-layout.spec.ts` checks that all three rows show above the button at 360x640 and 844x390, and two at 320x568, where the county row scrolls up from under the button. It failed at 360x640 before the compaction.
- **"It is in".** The sentence names the city once: "Cotuí is 60 km from your pin. It is in Sánchez Ramírez. Your pin was in Espaillat." Repeating the city name read like a list.
- **Own unit.** Many cities are their own county or municipality (Bergen, Graz). "Bergen is in Bergen" read like a bug, so it says "It is its own county or municipality."
- **Grace.** A pin within 2 km earns every tier even in a neighbouring unit. The list then names the city's places once with checks, like any found tier, and does not show the pin's unit.

## Known gaps

- Placing a pin needs a pointer. There is no keyboard way to drop a pin.
- Heat labels on the globe are hover only (from the globe component). On phones the lists carry the numbers.
- Expected 4xx answers (wrong password, taken name) still show up as console errors, because Chrome logs every failed fetch.

## Globe zoom and the pan guard

- **Credit line.** The globe corner now reads `Imagery: NASA Blue Marble, NASA GIBS`, because zoomed in the imagery comes from GIBS tiles. The You screen's credit line (`src/app/You.tsx`, not mine) still names only Blue Marble. It should add: "We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services (GIBS)." The draft `e2e/requirements.spec.ts` asserts the old corner text and needs the new one.
- **Closest zoom** stays at altitude 0.06: about 400 m per CSS px, where the level 8 tiles (305 m at Oslo) are not yet magnified. Details and numbers in `docs/research/globe.md`.
- **A pin never drops on a moving globe.** A press on a globe that is still coasting does not start the ring. The player lifts and holds again once it stops. Inside 4 px the globe does not turn under a holding finger.
