import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Several members of one group, each in their own browser context, against a real api and web on their own ports
// (8851, 5251) and a throwaway sqlite file. Set MAPTAP_MU_DB to keep the file somewhere known (the restart check reuses it).
// The api needs a creation password, so the create form's creation password step is exercised too.
process.env.MAPTAP_MU_DB ??= join(mkdtempSync(join(tmpdir(), "maptap-mu-e2e-")), "mu.sqlite");

const root = fileURLToPath(new URL("..", import.meta.url));
export const MU_API_PORT = Number(process.env.MAPTAP_MU_API_PORT ?? 8851);
export const MU_WEB_PORT = Number(process.env.MAPTAP_MU_WEB_PORT ?? 5251);

export default defineConfig({
  testDir: ".",
  testMatch: "multi-user.spec.ts",
  // Software WebGL is CPU heavy, and hold timing suffers when several globes render at once.
  workers: 1,
  timeout: 2_400_000, // a test plays up to eight rounds through software WebGL, slower still when other Playwright runs share the CPU
  expect: { timeout: 20_000 },
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [["list"]],
  outputDir: join(root, "test-results/multi-user"),
  use: {
    baseURL: `http://localhost:${MU_WEB_PORT}`,
    trace: "retain-on-failure",
    launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] },
  },
  projects: [
    {
      name: "multi-user",
      metadata: { multiUser: true, apiPort: MU_API_PORT, db: process.env.MAPTAP_MU_DB },
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
  ],
  webServer: [
    {
      command: "node src/server.ts",
      cwd: join(root, "apps/api"),
      env: {
        PORT: String(MU_API_PORT),
        DATABASE_PATH: process.env.MAPTAP_MU_DB,
        GROUP_CREATION_PASSWORD: "mu-create",
        // One game a day (production) by default, so a revisit shows the played summary with the others' scores.
        // Game N of the day for N > 1 is checked by the restart step with GAMES_PER_DAY=3.
        GAMES_PER_DAY: process.env.MAPTAP_MU_GAMES_PER_DAY ?? "1",
      },
      url: `http://localhost:${MU_API_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "npx vite",
      cwd: join(root, "apps/web"),
      env: { MAPTAP_WEB_PORT: String(MU_WEB_PORT), MAPTAP_API_PORT: String(MU_API_PORT) },
      url: `http://localhost:${MU_WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
