import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Independent requirements verification (e2e/requirements.spec.ts) against real servers on their own ports.
//   Stack 1: api 8901 (GAMES_PER_DAY=1000, open group creation) + web 5301.
//   Stack 2: api 8902 (default GAMES_PER_DAY=1, GROUP_CREATION_PASSWORD=req-creation) + web 5302. Dev mode only.
// Each api has its own throwaway sqlite file under /tmp. The spec reads stack 1's file to know which city a round
// asks for, and rewrites the cities of a fresh game to set up the scoring scenarios.
// Stack 1's api runs under a restart loop, so the persistence test can kill the api process and get it back on the
// same database file. Playwright kills the whole process group at the end.
//
// Dev:  npx playwright test -c e2e/playwright.requirements.config.ts
// Prod: npm run build -w @maptap/web && REQ_PROD=1 npx playwright test -c e2e/playwright.requirements.config.ts
// Offline (no real GIBS screenshots): REQ_OFFLINE=1
process.env.MAPTAP_REQ_DB ??= join(mkdtempSync(join(tmpdir(), "maptap-req-")), "req.sqlite");
process.env.MAPTAP_REQ_RUN ??= Date.now().toString(36).slice(-5);
process.env.MAPTAP_REQ_DB2 ??= join(mkdtempSync(join(tmpdir(), "maptap-req2-")), "req2.sqlite");

const root = fileURLToPath(new URL("..", import.meta.url));
const prod = process.env.REQ_PROD === "1";
const webGl = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];

const api = (port: number, db: string, env: Record<string, string>) => ({
  command: port === 8901 ? "sh -c 'while true; do node src/server.ts; sleep 0.5; done'" : "node src/server.ts",
  cwd: join(root, "apps/api"),
  env: { PORT: String(port), DATABASE_PATH: db, ...env },
  url: `http://localhost:${port}/api/health`,
  reuseExistingServer: false,
  timeout: 60_000,
  stdout: "pipe" as const,
  stderr: "pipe" as const,
});
const web = (port: number, apiPort: number) => ({
  command: prod ? `npx vite preview --port ${port} --strictPort` : "npx vite",
  cwd: join(root, "apps/web"),
  env: { MAPTAP_WEB_PORT: String(port), MAPTAP_API_PORT: String(apiPort) },
  url: `http://localhost:${port}`,
  reuseExistingServer: false,
  timeout: 90_000,
});

export default defineConfig({
  testDir: ".",
  testMatch: "requirements.spec.ts",
  grep: prod ? /@prod/ : undefined,
  grepInvert: prod ? undefined : /@prod/,
  workers: 1,
  timeout: 600_000,
  expect: { timeout: 20_000 },
  retries: 0,
  reporter: [["list"]],
  outputDir: join(root, "test-results/requirements"),
  use: {
    baseURL: "http://localhost:5301",
    actionTimeout: 30_000,
    trace: "retain-on-failure",
    launchOptions: { args: webGl },
  },
  projects: [{ name: prod ? "req-prod" : "req-dev", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } }],
  webServer: [
    api(8901, process.env.MAPTAP_REQ_DB, { GROUP_CREATION_PASSWORD: "", GAMES_PER_DAY: "1000" }),
    web(5301, 8901),
    ...(prod ? [] : [api(8902, process.env.MAPTAP_REQ_DB2, { GROUP_CREATION_PASSWORD: "req-creation" }), web(5302, 8902)]),
  ],
});
