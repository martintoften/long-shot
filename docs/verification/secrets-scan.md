BLOCKED

# Pre-publish secrets and personal data scan

Goal: publish Finn Map Tap to https://github.com/martintoften/long-shot with no password, token, key, credential or personal data in it.

Scanned 2026-12-13. The files are clean. The block is the commit identity: a commit made here today would publish an employer email address in a public repo. The block lifts when the owner picks the identity (see "Owner decisions"). Nothing was committed, pushed or configured.

Rerun after the tree changes: `node scripts/scan-secrets.mjs` from the repo root (`--verbose` lists every file and every hit). It scans `git ls-files --others --exclude-standard` plus tracked files. It exits 0 when it finds no unreviewed hit, no forbidden file type and no file over 25 MB. Hits print as file:line, type and the first 4 characters.

## Checks

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Staged set and .gitignore | PASS after fix | 354 files, 38.70 MB, none over 25 MB. Largest: `apps/api/data/regions/RU.json` 2.80 MB, `cities.json` 2.66 MB, `regions/CA.json` 2.16 MB, `regions/BR.json` 1.99 MB, `earth-blue-marble-8k.webp` 1.82 MB. 227 files under `apps/api/data/regions`. Before the fix `apps/api/data/maptap.sqlite.pre-daily.bak` (72 KB, holds token and group password hashes) was in the set. Now it is ignored (`*.bak`), as are `maptap.sqlite.pre-regions.bak`, `*-wal`, `*-shm` and `.env.production`. `apps/api/.env.example` stays in the set. Ignored today: `.playwright-mcp/`, `.scratch/`, `apps/api/data/maptap.sqlite`, `apps/web/dist/`, `test-results/`, every `node_modules/`. |
| 2 | Secret patterns, all files | PASS | 0 unreviewed hits for account tokens (`mt_` + 43), private keys, JWTs, AWS, GCP, GitHub, Slack, OpenAI or Anthropic and Stripe keys, bearer values, credentials in URLs, `.env` lines, secret assignments and high-entropy blobs. Planted fakes of each main type were all caught, then removed. Forbidden types (sqlite, db, bak, wal, shm, pem, key, p12, har, trace.zip, .env, .log): none. |
| 2a | Reviewed hits (expected, allowlisted) | PASS | Fake fixture passwords `secret-pass`, `wrong-pass`, `new-secret` (apps/api/src/app.test.ts), `fjor…`, `delt…`, `gate…`, `prod…` (`*-pass`, e2e/requirements.spec.ts:742-1094). `new-password`/`current-password` are autocomplete attributes (Welcome.tsx:139). `maptap.token` is a localStorage key name (session.ts:3). A 64-hex value in build-regions.ts:63-64 is the sha256 of a public geoBoundaries snapshot. |
| 2b | Binaries | PASS | Only `earth-blue-marble-4k.webp` and `-8k.webp` (NASA imagery). Plain VP8 with no EXIF or XMP chunk. No screenshots, PNGs or sqlite files in the set. |
| 3 | Personal and internal data | PASS, 1 FLAG | 0 absolute user paths, 0 email addresses, 0 IPs other than localhost, 0 Slack or Jira links, 0 internal hostnames in the set. The employer group's name appears only as the public OFL font `@fontsource-variable/schibsted-grotesk`. The data license attributions (GeoNames, Natural Earth, NASA GIBS, Overture, OSM, geoBoundaries, IBGE) are expected. FLAG: the product name "Finn Map Tap" uses "Finn". |
| 4 | Server-side secrets by design | PASS | `apps/api/src/config.ts` reads `GROUP_CREATION_PASSWORD` from env with no default (unset or empty means null). `DATABASE_PATH`, `PORT`, `GAMES_PER_DAY` and `GAME_TIMEZONE` have harmless defaults. `.env.example` leaves `GROUP_CREATION_PASSWORD=` empty. apps/web/src reads only `import.meta.env.DEV/PROD`. vite.config.ts reads only port numbers. `apps/web/dist` has no `GROUP_CREATION_PASSWORD`, `process.env` or token match. Logs print method, pathname, status and time (server.ts:41), the DB path (server.ts:45, sqlite-store.ts:184) and error messages (app.ts:286). No route puts a token in the path, so no token or password reaches a log. |
| 5 | Remote state (read only) | PASS, 1 FLAG | `martintoften/long-shot` exists, is PUBLIC, `isEmpty: true`, has no default branch, and `git ls-remote` returns no refs, so a plain push is safe. FLAG: `gh` on github.com is logged in as the owner's work-managed account (suffix `_sch`), not `martintoften`. The login to the employer GitHub Enterprise host has expired. |
| 6 | Git identity (read only) | FAIL | `user.name` (the owner's full name) and `user.email` come from the global `~/.gitconfig` with no repo override. The email is on the employer's domain, and it would be public in every commit. The values are left out of this file on purpose. |
| 7 | Licensing | FLAG | No LICENSE, NOTICE or README exists. The in-app attribution is in place (`apps/web/src/app/You.tsx:56-62`: GeoNames CC BY 4.0, Natural Earth PD, OSM and Overture ODbL 1.0, geoBoundaries CC BY 4.0). `docs/research/regions.md:70` already says the region files ship under ODbL. |

ODbL note (not legal advice). `apps/api/data/regions/*.json` and `city-units.json` derive from Overture and OpenStreetMap data under ODbL 1.0. Publishing them makes them a public "derivative database", which must stay under ODbL with attribution, whatever license the code gets. The usual pattern is a code license of the owner's choice plus a NOTICE or a data README. The README states that `apps/api/data/regions/` is ODbL 1.0 (© OpenStreetMap contributors, Overture Maps Foundation) and that `cities.json` is CC BY 4.0 (GeoNames, modified).

## Files edited

- `.gitignore`: added `*.sqlite.*`, `*.sqlite3`, `*.db`, `*.db-*`, `*.bak`, `*-wal`, `*-shm`, `.env.*`, `!.env.example`, `.playwright-mcp`, `*.log`, `*.har`, `trace.zip`, `*.pem`, `*.key`, `*.p12`, `.idea`, `.vscode`, `*.swp`, `*~`, `.DS_Store`, `Thumbs.db`. Removed `.env.local`, which `.env.*` now covers.
- `scripts/scan-secrets.mjs`: new rerunnable scanner, with the reviewed allowlist in its `ALLOW` table.
- `docs/verification/secrets-scan.md`: this report.
- No path scrub was needed. The set contains no absolute path.

## Files seen in e2e/ and docs/verification/ at scan time

e2e: app-layout, app-smoke, daily-today, globe, globe-pan, globe-tiles, requirements (`.spec.ts`), globe-helpers.ts, playwright.config.ts, playwright.app.config.ts, playwright.daily.config.ts, playwright.requirements.config.ts. docs/verification: security-perf-a11y.md and this file. `.scratch/` is ignored. Rerun the script after the verifier finishes.

## Owner decisions

1. Commit identity (blocks publishing). Set a repo-local name and email, for example the GitHub noreply address of `martintoften`. Or confirm that the employer email may be public.
2. Push account. The active `gh` account is the work-managed one. Pushing to `martintoften/long-shot` needs the `martintoften` account or SSH key, or collaborator access for the work account.
3. Public or private. The repo is PUBLIC today. Keep it or switch it before the first push.
4. License. Pick a code license, and add a README or NOTICE that keeps the ODbL and CC BY data terms above.
5. Name. "Finn Map Tap" uses "Finn". If that brand needs clearing, decide before going public.
