import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The app specs run a real api and web of their own, on their own ports, against a throwaway sqlite file,
// so they never touch a dev database and can run beside the globe specs' dev server on 5173.
// Workers load this file too: the env var keeps one database for the whole run.
process.env.MAPTAP_E2E_DB ??= join(mkdtempSync(join(tmpdir(), "maptap-app-e2e-")), "e2e.sqlite");

const root = fileURLToPath(new URL("..", import.meta.url));
const API_PORT = 8797;
const WEB_PORT = 5197;

export default defineConfig({
  testDir: ".",
  testMatch: "app-*.spec.ts",
  // Software WebGL is CPU heavy, and hold timing suffers when several globes render at once.
  workers: 1,
  timeout: 180_000,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  // Its own folder: the default test-results/ is wiped at the start of a run, and would take the daily run's traces with it.
  outputDir: join(root, "test-results/app"),
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: "retain-on-failure",
    launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] },
  },
  projects: [
    { name: "app-desktop", metadata: { app: true }, use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
    { name: "app-mobile", metadata: { app: true }, use: { ...devices["Pixel 7"] } },
  ],
  webServer: [
    {
      command: "node src/server.ts",
      cwd: join(root, "apps/api"),
      // The app specs play many games per member. The one-game-a-day rule has its own config: playwright.daily.config.ts.
      env: { PORT: String(API_PORT), DATABASE_PATH: process.env.MAPTAP_E2E_DB, GROUP_CREATION_PASSWORD: "", GAMES_PER_DAY: "1000" },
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
