# Globe research

## Texture

NASA Blue Marble Next Generation, topography and bathymetry, July 2004 (`world.topo.bathy.200407.3x21600x10800.jpg`), by Reto Stöckli, NASA Earth Observatory. Downloaded from `assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-topography-bathymetry/july/`. The `eoimages.gsfc.nasa.gov` mirror timed out.

License: NASA imagery is not copyrighted and is free to use. NASA asks for credit. The app shows `Imagery: NASA Blue Marble, NASA GIBS` in the corner of every GlobeView. Full credit for an about page: "Blue Marble Next Generation imagery by Reto Stöckli, NASA Earth Observatory. We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS)."

Why this one: real cloud free imagery, no borders, no labels, no lights. The bathymetry variant shades continental shelves and ocean ridges, which looks far better than the flat ocean of the plain `world.topo` set. I compared both side by side.

Files in `apps/web/public/textures/`, made with ffmpeg lanczos downscale and `cwebp -m 6`:

- `earth-blue-marble-4k.webp`: 4096x2048, q85, 0.78 MB. Every globe starts with it, and touch devices and small GPUs keep it. 8K decodes to about 128 MB plus mipmaps, too risky for mobile Safari.
- `earth-blue-marble-8k.webp`: 8192x4096, q80, 1.9 MB. Swapped in once the 4K one shows, only off Welcome (`sharp` prop), on a fine pointer, when `maxTextureSize >= 8192`. three-globe keeps the 4K map on screen until the 8K one has loaded.

`index.html` preloads the 4K file with `crossorigin="anonymous"`, so the three.js loader reuses the preload. Measured (`.scratch/texture-check.mjs`): Welcome loads only the 4K file on desktop and phone. Play on desktop loads 4K, then 8K. Play on a phone loads 4K only.

No bump or specular map. The bathymetry already gives relief, and a specular highlight smeared over land, so the material is matte.

## Detail tiles at zoom

Zoomed in, the base texture is blurry: an 8K texel is 4.9 km tall, a 4K one 9.8 km. `detailTiles.ts` draws Web Mercator tiles over the base sphere once a base texel spans 2 CSS px or more. The base stays as first paint and as the fallback wherever a tile is missing or failed.

Source: NASA GIBS WMTS, layer `BlueMarble_ShadedRelief_Bathymetry`, matrix set `GoogleMapsCompatible_Level8`, so levels 0 to 8 (level 8 is 610 m per pixel at the equator, 305 m at Oslo). It is the base texture's own dataset with relief and bathymetry, so colors meet. No key, `access-control-allow-origin: *`. The KVP URL form answers `cache-control: public, max-age=259200`. The REST form answers `no-store`, so the app uses KVP. Terms: GIBS docs say "NASA promotes full and open sharing of data" and ask for the acknowledgment above. No rate limit or registration is stated.

Borders and labels: I fetched 3 x 3 tiles at levels 5, 6, 7 and 8 around the Alps, Central Europe, El Paso and Juárez, the Korean DMZ, Jerusalem and the Sognefjord, and looked at them, with the center tiles at 2x. No line, no name, no road, at any level. Rerun: `python3 -I .scratch/globe-tiles-check/scripts/sheets.py <dir> BlueMarble_ShadedRelief_Bathymetry`.

Why the others lost:

- EOxCloudless (Sentinel-2, 10 m): non-commercial use only (CC BY-NC-SA 4.0), commercial use needs the paid EOX license, and the license page now covers every year. A public game under a company name is not safely non-commercial.
- Esri World Imagery, Google, Mapbox, Bing: terms forbid this use without a license or key.
- GIBS daily layers (MODIS, VIIRS, HLS): clouds and swath gaps. GIBS Landsat WELD: partial coverage.

How the layer works (`detailTiles.ts`, about 300 lines, no tile library):

- Once the camera rests for 150 ms, it casts a ray every 24 CSS px across the screen onto the sphere. The tiles those rays land in, at one level, are the wanted set. So requests are what covers the screen, nothing behind the horizon or off screen.
- Level: the coarsest whose pixel spans at most 1.25 CSS px at the screen center (0.63 to 1.25 px), capped at 8.
- At most 6 requests at once, nearest the screen center first. A request for a tile that left the screen is aborted. Decoded tiles stay in an LRU cache of 96 (about 34 MB of GPU memory). A failed tile is not asked for again for 30 s.
- While a new set loads, the tiles shown before stay up, so a zoom step never flashes to the blurry base. Finer levels draw over coarser ones (polygon offset by level).
- Each tile is a sphere patch with a vertex every half degree, on the base sphere's radius, so pins and picks line up. Mercator is applied per vertex.

Measured on the sandbox, real GIBS, one fresh page per view (`node .scratch/globe-shots/measure.mjs`). Desktop 1440x900 @1x with the 8K base, phone 390x844 @3x touch with the 4K base. "Wanted" is the tiles that cover the screen. Requests equaled it in every case.

| View | Screen | Level | Tiles wanted = requested | Bytes | Tile coverage of the screen |
| --- | --- | --- | --- | --- | --- |
| Oslo, closest (altitude 0.06) | desktop | 8 | 44 | 362 kB | 99% (rest is UI) |
| Oslo, closest | phone | 8 | 15 | 110 kB | 96% (rest is UI) |
| Oslo, mid (0.3) | desktop | 5 | 29 | 239 kB | 99% |
| Oslo, mid (0.3) | phone | 5 | 8 | 77 kB | 96% |
| Alps, 0.5, sandbox (4K base) | desktop | 5 | 48 | 439 kB | |

The earlier attempt with `three-slippy-map-globe` made 182 requests over the Alps at 0.5. That library selects tiles by distance from the camera plus a 5 point frustum test, and has no in-flight limit, no abort and no cache bound: tiles at one level piled up for as long as the player panned.

Ground resolution at the closest zoom (Oslo, measured from the projection): desktop 396 m per CSS px, phone 422 m per CSS px (141 m per device px). Before, the base texel there was 4.9 km (desktop) and 9.8 km (phone), so 12 and 23 CSS px per texel tall. After, a level 8 pixel at Oslo is 305 m, 0.8 and 0.7 CSS px. The closest zoom stays at altitude 0.06 (the earlier agent lowered it from 0.12): a thumb's 40 px spans about 17 km, enough to place a pin on a city, and closer would only magnify the level 8 pixels. Before and after shots: `.scratch/globe-shots/{before,after}-{desktop,mobile}.png`.

Poles: Web Mercator stops at 85.05 degrees, so above it the base texture shows and still pinches toward the pole (`.scratch/globe-shots/pole-desktop.png`). The tiles remove the blur up to 85 degrees, not the pinch at the pole itself.

## Borders

The globe used to be borderless at every zoom. The user reversed that ("when zooming in we need clearer border for country, state/country"): no borders on the whole globe, clear country and state or province lines once zoomed in. Lines only, never names. The imagery stays the borderless, label-free GIBS layer above.

Data: Natural Earth 10m, v5.1.2 (the release `apps/api/scripts/build-data.ts` already pins), `ne_10m_admin_0_boundary_lines_land` and `ne_10m_admin_1_states_provinces_lines`, sha256 pinned in the build script. Public domain: "No permission is needed to use Natural Earth. Crediting the authors is unnecessary." The You screen already credits Natural Earth; its line now says country and state borders. Exception: 14 countries whose first level was reformed after Natural Earth's data take their state lines from the same Overture divisions as the scoring (below).

Build: `node apps/web/scripts/build-borders.ts` writes `apps/web/public/borders/*.bin`, in about half a second. It drops lake and river markers, lease limits (Guantanamo, Baikonur) and overlay limits (the DMZ's edges, UN buffer zones), joins lines end to end, simplifies (Douglas-Peucker, 0.002 degrees for countries, 0.003 for states, under one CSS px at the closest zoom), and writes delta-coded varints at 1/2000 degree (`borderCodec.ts`). Natural Earth's `MIN_ZOOM` splits the state lines in three files, so the big units load first:

| File | Lines | Raw | Gzip | Loads below altitude |
| --- | --- | --- | --- | --- |
| `admin0.bin`, countries | 46,910 points | 118 kB | 107 kB | 1.8 |
| `admin1-major.bin`, MIN_ZOOM up to 7: US states, Canadian provinces, Russian, Chinese, Indian, Brazilian units, French, Italian, Spanish regions, German Länder, Norwegian fylker | 134,825 | 352 kB | 314 kB | 1.1 |
| `admin1-minor.bin`, 7 to 9: Swiss cantons, Austrian Länder, French départements, Italian and Spanish provinces, Latvian municipalities | 55,099 | 143 kB | 128 kB | 0.8 |
| `admin1-fine.bin`, 10 and 11: British councils, Slovenian municipalities | 11,950 | 31 kB | 29 kB | 0.4 |

All four: 645 kB raw, 578 kB gzip (588 and 529 before the Overture countries), fetched once each and only when zoomed in that far. The JS (`borders.ts`, `borderCodec.ts`, `simplify.ts`) adds 5.0 kB (2.4 kB gzip) to the lazy GlobeView chunk; the initial chunk does not change. Three's `LineSegments2` and `LineMaterial` were already in it, through three-globe, so nothing new is installed. globe.gl's own `pathsData` layer was not used: it makes one `Line2` object per path, with no culling, and these files hold about 4,500 lines.

Drawing (`borders.ts`): at load each level's lines are cut at the edges of 5 degree cells (the cut point is kept by both cells). Before each render (the scene's `onBeforeRender`, when the camera's matrices are final; it returns at once if the camera and canvas size have not changed) each cell is tested against the camera frustum and the horizon: the frustum alone kept the far side of the globe, which the depth test hides only after it is drawn, and in SwiftShader that took a frame at the closest zoom over the ocean from 0.08 s to 4 s. Each visible cell then picks a detail step by the ground size of a CSS px at its nearest point to the camera: Douglas-Peucker tolerances of 0, 0.007, 0.014, 0.028, 0.056 and 0.112 degrees, the coarsest under one CSS px there, so cells toward the limb are coarser than the one under the camera. A step is simplified the first time a cell needs it and kept (`simplify.ts`, shared with the build script); simplification keeps a piece's ends, so neighbouring cells at different steps still meet. All of a level's visible cells are copied into one `LineSegments2` geometry, which is grown when too small and otherwise reused, and refilled only when the set of cells or their steps change. So a level is two draws (casing, core) whatever it shows: at most 8 border draws per frame, where the old 10 degree cells (one object per cell, level, detail and pass) made up to about 300. A level whose fade is under 2 percent is not drawn. Each segment is cut into pieces of at most 0.25 degrees (0.5 in the coarser steps), interpolated in longitude and latitude, so no chord dips under the sphere. Lines sit 2e-5 radii (about 130 m) above the surface, with a polygon offset past the detail tiles' own. `LineMaterial` with `worldUnits: false`, so widths are CSS px and do not grow with zoom. Each level is a light core over a dark casing (styles in `docs/ui-design.md`); a stencil lets each material paint a pixel once, so the joints of see-through lines do not show as beads (the renderer is created with `stencil: true`). Each level fades in with altitude (smoothstep): countries from 1.5 to 1.0, big states from 0.9 to 0.6, cantons and départements from 0.5 to 0.28 (it was 0.65 to 0.35; at 0.5 over Europe the half faded départements and provinces only made the map busy, and cantons only read from about 0.3, where they are now nearly full), the fine units from 0.3 to 0.15. The fit altitude is about 1.86 on a landscape screen and about 4 on a portrait phone, so the opening globe and Welcome are borderless, and nothing is fetched until the player zooms in.

Cost: `node e2e/bench-borders.mts --url <dev server> [--gpu]` sets five views through the test seam and counts every WebGL draw by wrapping the context (the border lines are the only instanced draws, so their segment and draw counts do not depend on the hardware). Frame time is each frame's work with a 1 px `readPixels` after it, which waits for the GPU. `--gpu` runs the installed Chrome on the Metal GPU (it prints the WebGL renderer). Per frame, before the cells and steps above (10 degree cells, one object each, three fixed details) and after, 1440x900:

| View | Border segments | Border draws | Apple M4 Pro, 2x, ms (no borders) | SwiftShader, 1x, ms (no borders) |
| --- | --- | --- | --- | --- |
| Europe, 0.9 | 18,757 to 3,798 | 310 to 2 | 9.1 to 5.4 (3.8) | 490 to 152 (62) |
| Europe, 0.5 | 33,788 to 11,408 | 212 to 4 | 9.7 to 6.7 (3.9) | 735 to 339 (77) |
| Europe (Alps), 0.25 | 21,814 to 17,561 | 86 to 8 | 8.1 to 7.3 (3.6) | 497 to 442 (63) |
| US Midwest, 0.5 | 4,212 to 2,452 | 80 to 4 | 6.1 to 5.3 (3.8) | 147 to 123 (75) |
| Oslo, 0.06 | 13,273 to 3,285 | 22 to 6 | 6.4 to 5.3 (3.7) | 220 to 114 (61) |

Before and after ran back to back on the same border files, on a busy machine, so the milliseconds wander by about 1 ms on the GPU; the segment and draw counts are exact. At 0.25 most of what is left is the minor step's own detail at one pixel; a coarser tolerance would show.

A dark line with a light halo was tried first, as the brief suggested. Over the Norwegian forest at the closest zoom the dark core vanished and the halo read as two thin light lines. A light core with a dark casing reads as one clear line over forest, sea, prairie and desert, and over the Alps' snow the casing carries it.

Pointer safety: the lines are added to the scene, not to globe.gl's object list, so globe.gl's raycast for `toGlobeCoords` never sees them and a hold on a line picks the ground below. They are WebGL only, no DOM, so they take no pointer events. `e2e/globe-borders.spec.ts` checks it: a hold on the US and Canada border at the closest zoom lands within 2 km, and a drag that starts on the line turns the globe and moves no pin.

Known limits:

- Natural Earth 5.1.2 has Norway's 19 counties from before the 2020 and 2024 reforms. Fixed for Norway and 13 other reformed countries (AO, CD, CI, ET, GH, ID, KE, KZ, LU, LV, ML, NP, VN): their state lines are built from Overture's `region` polygons, the scoring's state tier, see below. Other countries keep Natural Earth's units, which differ from the scoring's in level for some (GB, FR, IT, ES, PH, UG, BE: Natural Earth's lines are finer or coarser than the scored tier) and in age for Algeria (Overture's 69 wilayas overlap, so it was left on Natural Earth's 48).
- At altitude 0.5 over Europe Turkey's provinces and some of Ireland's counties still look busy: Natural Earth puts them in the major step with US states and German Länder, and the files carry no country or unit size per line, so the client cannot fade them separately. A per-line country code or unit area in the format would let it fade units that are small on screen.
- The UK's nations show only with the fine level (Natural Earth puts every British line at MIN_ZOOM 10).
- A few state lines run out over water (Natural Earth draws some maritime state limits, for example in the Gulf of Finland and the Aegean).
- The `.bin` files are served as `application/octet-stream`, which hosts may not compress. Gzip only saves 10 percent on them.

State lines from Overture (measured 2026-12-13): for the countries in `REPLACED` in the build script, the build drops Natural Earth's state lines and pulls the countries' `region` polygons (class land) from Overture 2026-11-18.0 with DuckDB, unsimplified, once (about 2 min, cached under `.scratch/data-cache/overture-regions/`). It checks the ids equal the state units of `apps/api/data/regions/<CC>.json`. Neighbouring regions share their boundary vertex for vertex (both from the same OpenStreetMap ways: in Norway 58,187 shared edges, none in three units, and of the 45,773 km of single-owner edges only 16 km run within 200 m of another unit), so each line is the run of edges two regions share, drawn once; edges only one region has (coast, national border) are left out. A line that ends on the outline within 5 km of a drawn country line is cut at its first crossing or stretched onto it, so county lines meet Natural Earth's national border with no gap and no stub (Norway: 1 end cut by 559 m, 5 stretched by up to 1.8 km, at the Swedish and Finnish borders). Each country goes into the file where Natural Earth first showed its lines. Norway: 15 counties, 23 neighbouring pairs, in the major file as before, +0.8 kB. The 13 others add 56 kB raw (50 kB gzip) and about 24,000 points to the major file, mostly Kenya's 47 counties and the finer Overture outlines. A few border ends stay 5 to 15 km from Natural Earth's line, where it is far off (KE: Ilemi, ET, ML, VN), and keep a gap at the closest zoom. `src/globe/norwayBorders.test.ts` checks the shipped file against NO.json: every Norwegian line has a different county on each side (93 percent of 1,212 side samples, every line over 80 percent; the Natural Earth file scored 59 percent) and the lines separate exactly NO.json's 15 counties.

## Versions

globe.gl 2.46.2, three-globe 2.45.7, three 0.187.0, React 19.3, Vite 7.3.8, Playwright 1.66 with Chrome Headless Shell 160.

three was pinned at 0.170 in `apps/web/package.json`, but globe.gl 2.46 needs three >= 0.179 and pulled its own 0.187. Two three copies crashed every frame (`intersectsFrustum is not a function`). Fixed by moving `apps/web` to three ^0.187 and @types/three ^0.187, so one copy is installed. Vite moved from 6 to 7 for the same reason: the root vitest pulls Vite 7, and @vitejs/plugin-react typed against it broke `vite.config.ts` under Vite 6.

## Look and camera

Dark background `#02040a`, 2500 procedural stars as one `THREE.Points`, atmosphere `#7cc0ff` at 0.2 radius. A key light rides with the camera, up and left, so the visible side is always lit. The default fixed light washed out the north. Opening altitude fits the whole globe to the screen. On a portrait screen it spans 96 percent of the width (`PORTRAIT_FILL`), because the width limits how precisely a thumb places a pin. Otherwise it spans 82 percent of the shorter side. Zoom is limited to altitude 0.12 at the closest and max(4, 1.2 x fit) at the farthest. globe.gl already damps OrbitControls, disables pan, and scales rotate speed with altitude (0.3 x altitude). That gives slow, precise rotation when zoomed in. No auto rotate. Pixel ratio is clamped to 2 by globe.gl. Hover raycasting is off, since nothing uses it.

Pins, the truth marker and heat dots are HTML elements in globe.gl's CSS2D layer, so they keep a constant screen size and hide on the far side. Heat points use `title` for the label. `showResult` frames both points from their great circle midpoint, with at least 10 degrees of context, clamped to the fit altitude.

## Gesture

`useHoldToSelect` listens in the capture phase on the globe root, next to OrbitControls rather than instead of it. Pointer down on the globe (checked with `toGlobeCoords`) starts a timer and a progress ring. When the timer fires it picks again at the current pointer spot, vibrates 15 ms and calls `onHold`. GlobeView sets the pin and then calls `onSelect`. The root has `touch-action: none`, `user-select: none`, `-webkit-touch-callout: none` and blocks `contextmenu`.

A pin must never drop while the globe moves. The old hook had two faults. It passed every pointer move to OrbitControls while it counted, so a drift inside its 8 px slop turned the globe and the pin still dropped. And it never looked at the camera, so a press on a globe still coasting after a flick (OrbitControls damping), or a camera move during the hold, dropped the pin on moving ground. Now:

- A hold arms only if the camera has not moved for 100 ms. A press on a coasting globe never arms, even once the globe stops. The player lifts and holds again.
- Any camera step of 0.1 px or more on screen during the hold (drag, zoom, coasting, fly-to) cancels it. GlobeView's `onCameraMove` reports each OrbitControls `change` as a screen shift.
- Inside a 4 px slop the hook stops the pointer moves from reaching OrbitControls, so finger jitter neither turns the globe nor cancels the hold. Past 4 px the hold ends and the drag goes to the controls.
- A second pointer cancels. OrbitControls ignores the wheel while a button is down, so a wheel cannot zoom under a mouse hold.

## Headless WebGL and tests

Chrome Headless Shell on this Mac uses SwiftShader through ANGLE with no flags. The config passes `--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist` so CI without a GPU behaves the same. Max texture size there is 8192, so the 8K swap runs on desktop Play.

Input goes through CDP `Input.dispatchMouseEvent` and `Input.dispatchTouchEvent`, which Chromium turns into real pointer events. Under SwiftShader each input command waits for a slow frame, and with other agents loading the machine (load average 40) moves arrived 1 to 1.5 s late, after the 450 ms hold had fired. So every hold test runs on Playwright's fake clock (`openGlobe(page, { clock: true })`, then `freezeTime` and `tick` in `e2e/globe-helpers.ts`): timers, animation frames, the orbit controls' damping and `performance.now` advance only when the test says, so a hold, a flick's coast and the 100 ms still window are exact whatever the load. Input still arrives in real time between ticks. A screenshot taken in the middle of a hold also rotated the globe in the MCP browser, so screenshots are never taken during a hold.

The pan spec (`e2e/globe-pan.spec.ts`) was run against the original hook (recovered from the earlier session transcript, kept at `.scratch/globe-old/useHoldToSelect.orig.ts`): 12 of its 16 runs failed there, on both projects, for the slow drift, the coast, the pan released and pressed again, and the camera zoom or turn under a hold. The 4 that pass on the old hook are cases it already handled: a pan that stops without lifting, a second finger, and the wheel.

Tile tests (`e2e/globe-tiles.spec.ts`) intercept the GIBS host with `page.route` and answer with a magenta fixture tile, so they run offline.

The pixel check decodes a real screenshot inside the page with a 2D canvas, so no PNG library is needed. Mutation check: with an 80 px slop, the move cancel test fails on both projects.

## Known limits

- Above 85 degrees the base texture still pinches toward the pole. Tiles stop at Web Mercator's limit.
- Offline or with GIBS down, the closest zoom falls back to the blurry base (4.9 km texels on desktop, 9.8 km on phones).
- The tile layer depends on GIBS staying up and keeping its KVP caching. There is no second tile host.
- Heat labels are hover only. A tap to show label for the stats view is not built.
- Heat dots take pointer events, so a drag that starts exactly on a dot does not rotate the globe.
- The window seam assumes one mounted GlobeView at a time.
