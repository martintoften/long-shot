# Security, performance, accessibility and Vercel readiness check

Date 2026-12-12. Run against a real api (`node src/server.ts`, :8901, `DATABASE_PATH=/tmp/vsec.sqlite`) and a production build (`vite build --outDir /tmp/vsec-dist`, then `vite preview` on :5301 using the `/api` proxy). The build went to /tmp so that `apps/web/dist` was not overwritten while another agent was editing. Evidence lives in `.scratch/verify-sec/` (abbreviated `S/` below). Browser numbers returned inline by the MCP tools are collected in `S/browser-results.json`.

## Checks

| # | Check | Result | Evidence |
| --- | --- | --- | --- |
| A1 | No target coords in POST /games, repeated POST, GET current after reload, 5 error responses, stats, board, me | PASS | `S/api-checks.mjs` → `S/api-checks.out` |
| A1 | Web bundle has no city names, no coords, no `__maptap`, no `.map`. Preview serves index.html for `/cities.json` and `/data/country-shapes.json` (SPA fallback, never data) | PASS | grep of /tmp/vsec-dist, curl probes (`S/build.out`) |
| A1 | Dev server (`vite`, not prod) serves `/@fs/<repo>/apps/api/data/cities.json` 200, 2.8 MB | FAIL (low, dev only) | `S/devserver-fs.out` |
| A2 | Future round 409 stale_round. Same round twice 409 stale_round. Finished game 409 game_finished. Token from another group 403 forbidden. Other member's game 404. No or unknown token 401 | PASS | `S/api-checks.out` |
| A2 | Race: 2× and 5× concurrent guesses per round, exactly one 200 each time, stats show 10 rounds and 2 games. Also 8× create with one name, 8× join with one display name, 8× POST /games: one winner, one game id | PASS | `S/api-checks.out`, `S/races-more.out` |
| A3 | 0 of 11 tokens and passwords appear in 450 log lines. The log holds only `METHOD path status ms` | PASS | `S/secrets-in-log-and-db.mjs` → `S/secrets-check.out` |
| A3 | DB stores `token_hash` (SHA-256 hex) and `pbkdf2-sha256$600000$salt$hash`. 0 plaintext secrets in any row | PASS | `S/secrets-check.out` |
| A3 | Join link fragment is never sent. A raw TCP logger on :5301 got `GET / HTTP/1.1` and `Referer: http://localhost:5301/`, with 0 token hits. CDP shows the same referer on /api/me. The app clears the hash to `#/` | PASS | `S/raw-logger.mjs`, `S/raw-requests.log` |
| A4 | Wrong password and unknown group give the same 401 body | PASS | `S/api-checks.out` |
| A4 | Timing over 50+50 interleaved samples: 66.3 vs 66.2 ms means, Welch t = 1.67 (2.77 on the first run). The 0.1 to 0.2 ms gap is far below network jitter | PASS | `S/api-checks.out` |
| A4 | 10k strings, unicode, case, leading/trailing spaces, NFD vs NFC duplicates, empty, whitespace-only, extra fields, malformed, null, array, wrong types, 100k-deep nesting, 5 MB: all give ApiError JSON with no 500 and no stack | PASS | `S/api-checks.out` |
| A4 | No request body limit. A 100 MB body is fully buffered and api RSS grows 136 → 563 MB | FAIL (medium) | `S/big-body.mjs` (run inline, 5 and 100 MB) |
| A5 | `npm audit --omit=dev`: 1 moderate, @hono/node-server 1.19.19, GHSA-rmxm-3fg6-px4f in `serveStatic`. `serveStatic` is not used anywhere in apps/ or packages/ | PASS (not reachable) | `S/npm-audit.out` |
| B6 | Prod: `window.__maptap` undefined, `#/sandbox` shows Welcome, 0 console messages, 6 requests all 200, no source map requests | PASS | `S/browser-results.json` |
| B6 | First load: desktop 2.71 MB (8k texture 1.91 MB, JS 666 KB gzip / 2.33 MB raw). Mobile, Slow 4G + 4x CPU: 1.57 MB (4k texture 778 KB), FCP 9.0 s, LCP 12.0 s (the h1 waits for the single JS chunk) | FAIL (medium, perf) | `S/browser-results.json`, `S/trace-load-welcome-mobile.json.gz` |
| C7 | Drag 3 s, desktop: 60 fps, p95 frame 18.4 ms, no long tasks, main thread 306 ms busy of 3.7 s. Mobile, 4x CPU: 61 fps, no long tasks on rerun. The first run had one 598 ms task right after the viewport switch (canvas resize) | PASS | `S/drag-globe.js`, `S/trace-*.json.gz`, `S/trace-summary.out` |
| C7 | 9 rounds played: heap 51.6 → 52.9 MB post-GC, 1 canvas throughout, 0 new WebGL contexts, 73 listeners added and 73 removed, 1 WebGLRenderer | PASS | `S/play-rounds.js`, `S/play-rounds-*.json`, `S/heap-summary.out` |
| C7 | Lighthouse a11y 100, best practices 100, SEO 82 (Welcome) and 60 (Play), mobile and desktop. Failing: `meta-description`, `robots-txt` (SPA serves HTML) | FAIL (low) | `S/lh-*/report.json` |
| C7 | Lighthouse performance score | UNABLE | The MCP Lighthouse excludes performance and no Lighthouse CLI is installed. Trace metrics in B6 stand in |
| D8 | Real Tab walk on Welcome, Join form, Play, Board, Stats, You: every stop named, 2px Signal outline on every stop, focus wraps, no trap | PASS | `S/keyboard-a11y.pw.js` (inline result in `S/browser-results.json`) |
| D8 | Tab bar `nav aria-label="Main"`, `aria-current="page"`. Result in an `aria-live=polite` sentence. Focus moves to "Next city" | PASS | same |
| D8 | Form error: `aria-invalid` plus `aria-describedby` pointing at the note, and `role=alert`. Focus does not move to the bad field | PASS | same |
| D8 | Reduced motion: count-up shows 55 values normally and 1 value with `reduce`. The arc honors `reducedMotion()` in code (read, not measured) | PASS | `S/reduced-motion.pw.js` |
| D8 | No keyboard way to drop a pin (known) | FAIL (known) | Play stops are tab links only |
| D9 | Ice, Dusk, Signal, Reef, Coral on Deep water, Chart blue and raised: 4.85 to 15.34:1. Deep water on Signal 12.51:1 | PASS | `S/contrast.mjs` → `S/contrast.out` |
| D9 | Input border (dusk at 0.35) 1.91:1 and `--rule` hairline 1.39:1. The input fill against the sheet is 1.22:1, so the field boundary is under 3:1 | FAIL (low) | `S/contrast.out` |
| E10 | createApp graph (app, auth, config, wire, store, domain/*, geo/*) has no `node:`, `process`, `__dirname`, `fs` or `import.meta`, and no mutable module state. `world` and the shape index are read-only. Cold start ~92 ms | PASS | grep (inline), `S/coldstart.ts` → `S/coldstart.out` |

## Failures by severity, smallest fix

1. **Medium: no body limit** (`apps/api/src/app.ts`). Add `app.use("/api/*", bodyLimit({ maxSize: 64 * 1024, onError: (c) => fail(c, "invalid_request", "body too large") }))` from `hono/body-limit`. It uses Web APIs only, so it is Vercel-safe.
2. **Medium: unauthenticated CPU cost.** Measured: each join or create costs 66 ms of PBKDF2 (600k iterations) with no limit. Inferred: about 15 req/s saturates one core. The design forbids in-memory limiters, so add a platform rate limit (Vercel WAF rule on POST `/api/groups*`) when deploying, and note it in design.md.
3. **Medium: mobile first paint 9.0 s / LCP 12.0 s** (Slow 4G, 4x CPU). The single 666 KB gzip chunk holds three.js and globe.gl, and the Welcome text waits for it. Lazy-load `GlobeView` (`React.lazy` around globe.gl/three) so the h1 and buttons paint first. Desktop also pulls the 1.9 MB 8k texture on Welcome; serve 4k until the globe is used.
4. **Low: field and hairline contrast.** Raise the input border to dusk at 0.6 alpha or more (0.65 on Chart blue) to reach 3:1. `--rule` is decorative and can stay.
5. **Low: dev server exposes the dataset.** In vite.config.ts set `server.fs.deny: [".env", ".env.*", "**/apps/api/data/**"]`. Dev only.
6. **Low: SEO.** Add `<meta name="description">` to index.html and `public/robots.txt`.
7. **Low: npm audit.** Bump @hono/node-server past the advisory range. `serveStatic` is not used, so this is hygiene.
8. **Known: no keyboard pin.** Smallest accessible alternative is to make the globe wrapper `tabIndex=0`, `role="application"`, `aria-label="Globe. Arrow keys move the pin, Enter locks in"`. Arrows call `setPin` 1° (Shift 10°) from the view center or the current pin and `flyTo` to follow. Enter triggers Lock in. A polite live line names the pin's lat/lng. Estimate: about 80 lines in GlobeView and Play plus one e2e, half a day to a day.
9. Info: a `text/plain` body is parsed as JSON. Auth is a bearer header, so there is no CSRF impact.

## Vercel move

A Postgres Store must implement all 14 methods of `apps/api/src/store.ts`: accountByTokenHash, memberships, membership, groupPasswordHash, createGroup, joinGroup, updateGroup, currentGame, game, roundHistory, createGame, recordGuess, leaderboard, playerHistory. The current code assumes SQLite semantics in these places:

- Check-then-insert inside `BEGIN IMMEDIATE` (createGroup, joinGroup, updateGroup, createGame) relies on SQLite's single writer. Under Postgres READ COMMITTED, racers hit unique violations that throw, which breaks "conflicts come back as values". Use `INSERT … ON CONFLICT DO NOTHING RETURNING`, or map SQLSTATE 23505 to the result values. createGame must reload the existing game on a `games_one_in_progress` conflict.
- Interactive transactions. The Neon HTTP driver only batches. Use the Neon `Pool` (WebSocket) or rewrite each method as single statements or CTEs.
- `COUNT`/`SUM` come back as bigint strings in pg, so the zod row parsers (`z.number()`) reject them. Cast to `::int`.
- Times are ISO TEXT compared as strings (`finished_at >= ?`). Keep them as text or move to timestamptz consistently.
- The `recordGuess` compare-and-set (`… AND guessed_at IS NULL`, `changes`) ports directly (`rowCount`).

Ordered steps, about 1.5 to 2 days:
1. PostgresStore (~350 lines, like sqlite-store.ts) plus a schema migration. Run sqlite-store.test.ts as a contract test against both stores.
2. `api/[[...route]].ts`: server.ts wiring minus fs and sqlite, with `handle(app)` from `hono/vercel` on the Node runtime. 4.5 MB of JSON goes into the function. Cold start measured at ~92 ms locally.
3. `vercel.json`: build apps/web, rewrite `/api/*` to the function, and set env `DATABASE_URL` and `GROUP_CREATION_PASSWORD`.
4. A WAF rate limit on join and create (failure 2), and the body limit (failure 1) before launch.
