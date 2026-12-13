# Finn Map Tap UI design

Product: a geography game for friend groups. Five cities per game, placed by hand on a globe with no labels. The whole globe shows no borders; zoomed in, country and then state lines fade in. Played on a phone as often as on a desktop. The job of the UI is to get out of the way of the globe and make the moment of the reveal feel good.

The globe is always on screen, full bleed. Every other screen is a sheet or a bar over it. There are no page-sized cards.

## Plan

### Color (dark only, the globe sits in deep water)

| Name | Hex | Use |
| --- | --- | --- |
| Deep water | #0A1530 | page and space behind the globe |
| Chart blue | #15264D | sheets, inputs, bars |
| Ice | #E7EDF6 | text on dark |
| Dusk | #8EA0C2 | secondary text, ruled lines at 20% |
| Signal yellow | #FFD23F | the guess pin, the one primary action per screen, the hold ring |
| Reef | #2FC4B2 | close guesses, correct country, strong regions |
| Coral | #FF7A66 | far guesses, weak regions |

Text on Signal yellow is Deep water. Check contrast of Dusk on Chart blue (needs 4.5:1 for body text, darken the background or lighten Dusk if it fails). The heat scale for the stats globe runs Coral, Signal yellow, Reef and must stay readable for red-green colorblind players (verify with the `dataviz` skill's validator, adjust the ramp if it fails).

Borders on the globe (`apps/web/src/globe/borders.ts`), widths in CSS px that stay the same at every zoom:

- Country: an Ice line 2 px at 95% over a Deep water casing 5 px at 60%. The heaviest mark on the globe after the pin. Fades in from altitude 1.5 to 1.0.
- State or province: an Ice line 1 px at 75% over a Deep water casing 2.5 px at 35%, so it never competes with a country line. The big units (US states, Canadian provinces, French and Italian regions, German Länder) fade in from 0.9 to 0.6, cantons, départements and provinces from 0.5 to 0.28 (so a whole continent at 0.5 shows only the big units; cantons read from about 0.3).
- The small first-level units of a few countries (British councils, Latvian and Slovenian municipalities): 0.75 px at 60%, from 0.3 to 0.15.
- No Signal yellow, Reef or Coral in borders: those mean the pin and the score. No labels.

### Type

- Display and numerals: Bricolage Grotesque (variable, self-hosted through `@fontsource-variable/bricolage-grotesque`). Used for the city being asked, the distance, the score, group names. Weight 700 to 800, tight tracking, optical size axis on.
- Interface: Schibsted Grotesk (variable, `@fontsource-variable/schibsted-grotesk`). Used for everything else. Tabular figures on any column of numbers.
- Scale: 13, 15 (body), 18, 24, 34, 56, 88 px. Mobile uses the same steps. The 88 is only for the distance on the result sheet, on wide screens and portrait tablets; phones show it at 56, and at 34 below 700 px tall.
- Sentence case everywhere. No all caps labels. No eyebrows above headings.
- Self host the fonts. No external requests.

### Layout

Mobile first, one thumb zone at the bottom.

```
Playing (mobile)                      Result sheet
+----------------------------+        +----------------------------+
| Tromsø                  ●●○○○ |      |        (globe, arc drawn)  |
| Norway                  1,420 |      |                            |
|                            |        |  ________________________  |
|        (globe, full)       |        | | 412 km away              |
|            ( o ) hold ring |        | | [====distance===|+50|+30|  ]|
|                            |        | | Country  Norway        v |
|  Hold on the globe to      |        | | State    Vestland      v |
|  place your guess          |        | | County   Bergen        x |
|                            |        | |   Your pin: Askøy        |
|                            |        | | [ Next city ]            |
| [Play][Board][Stats][You]  |        | |__________________________|
+----------------------------+        +----------------------------+
```

- Top left: the city as Bricolage 34 px, the country under it in Schibsted 15 px Dusk. Left aligned. No box around it, a soft gradient from Deep water at 70% to transparent keeps it readable over any imagery.
- Top right: five round markers for the rounds (filled yellow for the current, Reef or Coral fill by result, hollow for upcoming) and the running score. This is a real sequence, so the markers are numbered by position, not by label.
- Bottom: the hint line "Hold on the globe to place your guess" until a pin exists. With a pin the line becomes the primary button "Lock in guess". Holding elsewhere moves the pin. The tab bar sits below it.
- Result sheet: slides up from the bottom, never covers more than 45% of the height on mobile so the arc stays visible. Distance in Bricolage 88 px, counting up over 900 ms. Under it a single horizontal bar split into segments, each as wide as the points it can give: distance points first (filled by share of 100), then one segment per bonus tier (country 50, state or province 30, county or municipality 20). An earned tier is filled Reef with its points ("+50"). A tier not earned is an empty dashed slot with no number, so nothing on screen claims points that were not given. Every width and label comes from `SCORING` through the tier list in `src/app/bonus-tiers.ts`, never from literals. Under the bar a legend names what each part gave with the full tier names ("180 points: 100 of 100 for distance, 50 for the right country, 30 for the right state or province, no county or municipality bonus."). Then a ruled place list, one row per tier with the short label ("Country", "State", "County"), where the city is, and a Reef check or a Coral cross. A missed tier also names where the pin was ("Your pin: Rogaland", "Your pin: the sea"); a found tier names the place once. A tier the country has no data for reads "No county data, the state decides". Between the bar and the place list, what the others in the group scored on the city (only after the player's own guess): "You are 2nd of 3 in Fjell on Bergen.", then each name with its points, best first. When nobody else has played it, "Nobody else in Fjell has played Bergen yet." sits under the place list instead, as it matters less than the places. Under the list one sentence: the distance, then the first tier the pin missed, named on both sides ("Bergen is 40 km from your pin. It is in Vestland. Your pin was in Rogaland."), or "You found the right country, state or province, and county or municipality." A city that is its own unit reads "It is its own county or municipality." The button is "Next city", on the fifth "See your game".
- On phones the legend gives way to the place list (the live region still reads it), each place row is one line with "Pin: Rogaland" beside the city's place, cut with an ellipsis when long, and the distance shrinks (56 px, 34 px below 700 px tall), so the others' scores and the three rows sit above the pinned button at 360x640, 390x844 and in landscape, without scrolling. At 320x568 the county row scrolls up from under the button. The others' scores never wrap: the line above them is cut with an ellipsis, and the names stay on one line that scrolls sideways, faded at the edge where more names are hidden, a long name cut short. Below 700 px tall the two share one line, "You are 2nd of 5" then the names (the HUD already names the city and the group). Only the sentence may scroll, under the place rows.
- Game summary after round five: total score large, when the next game opens, the five rounds as ruled rows (city, distance, one slot per bonus tier, round points). An earned tier is a filled Reef mark with its points ("+30"); a tier not earned leaves its slot empty, and the row's screen reader text says what was earned ("Earned 50 for the country." or "No bonus."). On phones the distance moves under the city ("Norway, 412 km") so the three slots fit. the group rank if the leaderboard is available, buttons "See the board" and "See your stats". There is no "Play again": one game a day.
- One game a day. Play opens on what `GET /today` says, never by starting a game on mount:
  - Available: a calm start state over the globe. Top left the group name and "Today's cities are ready". At the bottom one line of rules built from the constants ("Five cities, one game a day. Up to 200 points a city: 100 for distance, 100 for country, state and county. 1,000 a game.") and the one primary action "Play today's five cities".
  - In progress: straight into the current round, no start state.
  - Played: today's result is the screen, in the summary sheet: the total out of the game maximum, "Next game opens in 7 h 12 min" with "Tomorrow at 00:00" under it in the player's own clock, the five rows, "See the board" and "See your stats". No way to start another game. The countdown updates each minute; a polite live region speaks once an hour. At zero it reads "The next game is open.", asks the server again and shows the start state.
  - A guess the other device already answered shows the current state with one line: "This round was already answered on another device."
- Bonus round: Norway (one place a day, its own 0 to 200 score, never added to the game's 1,000; rules in `docs/design.md`, "Bonus round: Norway"):
  - Available state: the rules line ends "Then a bonus round: one place in Norway."
  - The day sheet (summary and played) gets a ruled block under the countdown, "Bonus round: Norway" in Bricolage 18 px, then one line: the rules from `BONUS_SCORING` while it can be played ("One place in Norway a day, up to 200 points: 100 for distance, 60 for the county and 40 for the municipality. Kept apart from the game score."), the waiting place while in progress, or "Reine: 147 of 200 bonus points. The next bonus round opens with the next game." once played. Nothing while locked or loading.
  - While it can be played, "Play bonus round" (or "Finish bonus round") is the one Signal yellow action, pinned in the sheet's actions where "See the board" was; "See the board" turns secondary and "See your stats" steps aside (the Stats tab is one tap away). Two buttons, so both fit side by side at 360 px.
  - Playing it reuses the globe and the hold to place. The camera flies to all of mainland Norway (altitude 0.47 in portrait, 0.36 wide; the player can still pan and zoom). Top left the place's name, under it "Norway" or, for a landmark, "Mountain in Norway". Top right a Dusk outlined "Bonus" pill where the round markers would be, and the group name. No running score.
  - Result: the same sheet as a city's, with the bonus points at the far end of the distance line ("135 of 200 bonus"), the bar split 100 / 60 / 40, the group's scores on the place right under the bar (only after the player's own guess, laid out as for cities), two place rows ("County", "Municipality", the label column a little wider), the sentence ("Fauske is 40 km from your pin. It is in Nordland. Your pin was in Sørfold."; a pin abroad reads "outside Norway"), and "Back to today", which returns to the day sheet and pulls the camera back.
  - Board: a third line under a member's numbers, "Bonus 335 in 2 rounds", only for members who have played one. It never changes a rank.
- Tabs: Play, Board, Stats, You. Bottom bar on mobile. On wide screens (min 900 px) the same four items go to a slim vertical rail on the left, and sheets become a 420 px panel on the right so the globe stays centered.
- Board: ruled rows, rank number, name, the sort value large, the other two small. Your row is marked with a Signal yellow bar on its left edge, not with a card. Toggle for period (All time, This week) and sort (Best game, Average, Total) as two segmented controls. Empty: "No finished games yet. Play five cities to get on the board."
- Stats: the globe is the hero. It shows the heat dots (`showHeat`) and the sheet below lists "Strongest regions" and "Needs work" (continents first, then countries with at least 3 rounds), then a score-over-time line chart drawn in SVG (Signal yellow line, the average as a dashed Dusk line, no gridline clutter, labeled endpoints), then headline numbers (games played, best game, average distance, how often you land in the right country) as plain lines of text, not tiles. Empty: "Finish a game to see how you do around the world."
- You: the footer lists the data credits: GeoNames (cities and the bonus round's places in Norway), Natural Earth, NASA Blue Marble and GIBS, the region data (OpenStreetMap contributors and Overture Maps Foundation, ODbL 1.0, with geoBoundaries, Esri Community Maps contributors and LINZ under CC BY 4.0) and Brazil's municipalities (geoBoundaries, CC BY 3.0 IGO, source IBGE).
- You: the group switcher (list of groups with your name in each and a check on the active one), "Create or join another group", the device link block ("Open this link on your other devices to play as the same person" with a Copy link button and a note that the link is a key, do not share it), admin only block for the active group (rename, change password), "Sign out on this device".
- Welcome (no token): the globe turns slowly behind a centered sheet. Headline "Find cities on a globe with no borders." (true of the turning globe behind it: borders only fade in when a player zooms in) Two actions, "Create a group" (primary) and "Join a group". Forms: Group name, Group password, Your name in this group, plus the creation password field only if the server answered that it is needed (a 401 `bad_password` on create reveals it, show the field then with the line "This server asks for a creation password."). Errors in line under the field, in plain words: "That password does not match this group." (also for an unknown group), "Someone in this group already uses that name.", "A group with that name already exists." Never apologise, always say what to do next.
- Header group switcher: on Play, a small control under the tab bar title area is not needed. The active group name shows in the Board and You sheets.

### Hold ring and the reveal (the one bold moment)

The hold ring is a compass: 24 tick marks around the pointer that light up clockwise in Signal yellow over 450 ms, ending with a short pulse and a 15 ms vibration. The pin is a Signal yellow drop with a Deep water center. On result: the truth marker is a white ring, the arc draws from guess to truth over 700 ms, the camera swings to fit both, then the distance counts up. Reduced motion: no counting, no draw, the final state appears at once, and the hold ring is a static filled ring.

Everything else is quiet: no hover lifts, no entrance animations, no gradients except the text legibility fade, no shadows heavier than a 1 px Dusk line at 20%.

### Principles

1. The globe is the product. Never put UI in the middle of it.
2. One primary action per screen, always Signal yellow, always the verb the user is doing.
3. Rows and rules, not cards. One corner radius family: 14 px for sheets, pills for buttons and segmented controls, 8 px for inputs.
4. Words describe what happens: "Lock in guess" produces "Locked in". "Create a group" produces a group.
5. Quality floor: keyboard focus ring (2 px Signal yellow, 2 px offset), 44 px touch targets, `prefers-reduced-motion`, aria labels on the tab bar and the live score, the result announced in an `aria-live` region, safe-area insets on iOS, `100dvh`.

## Review against the first draft (what changed and why)

1. First instinct was near black with a single acid accent. That is a default, so the base became deep ultramarine water, with three semantic colors that carry meaning (close, far, the player's own action) instead of one decorative accent.
2. First instinct for data labels was a monospace face and all caps captions. Replaced by tabular figures in the interface face and sentence case.
3. First instinct for stats was a grid of four stat tiles. Replaced by lines of text and the globe heat view, which shows what the numbers mean.
4. First instinct for leaderboard and groups was cards. Replaced by ruled rows with one yellow edge mark for the current player.
5. The memorable thing is limited to the hold ring and the reveal. The rest does not animate on its own.

## Copy rules

Sentence case, active voice, plain verbs, no apologies, no exclamation marks. Errors say what to do. The same action keeps the same name across the flow ("Lock in guess" then "Locked in").
