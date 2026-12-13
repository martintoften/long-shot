import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// One game a day, in the browser: a real api with the default daily limit (GAMES_PER_DAY unset, so 1) and the web
// dev server, on their own ports (8821, 5221), against a throwaway sqlite file. Workers load this file too: the env
// var keeps one database for the whole run.
process.env.MAPTAP_DAILY_DB ??= join(mkdtempSync(join(tmpdir(), "maptap-daily-e2e-")), "daily.sqlite");

const root = fileURLToPath(new URL("..", import.meta.url));
const API_PORT = 8821;
const WEB_PORT = 5221;

export default defineConfig({
  testDir: ".",
  testMatch: "daily-*.spec.ts",
  // Software WebGL is CPU heavy, and hold timing suffers when several globes render at once.
  workers: 1,
  timeout: 240_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  outputDir: join(root, "test-results/daily"),
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: "retain-on-failure",
    launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] },
  },
  projects: [{ name: "daily-desktop", metadata: { daily: true }, use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } }],
  webServer: [
    {
      command: "node src/server.ts",
      cwd: join(root, "apps/api"),
      env: { PORT: String(API_PORT), DATABASE_PATH: process.env.MAPTAP_DAILY_DB, GROUP_CREATION_PASSWORD: "" },
      url: `http://localhost:${API_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "npx vite",
      cwd: join(root, "apps/web"),
      env: { MAPTAP_WEB_PORT: String(WEB_PORT), MAPTAP_API_PORT: String(API_PORT) },
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
