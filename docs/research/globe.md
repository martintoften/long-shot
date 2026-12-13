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
