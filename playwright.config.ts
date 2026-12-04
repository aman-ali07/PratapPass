import { defineConfig, devices } from "@playwright/test";

/**
 * UI coverage for the five critical flows (QA §24.3). The suite drives the
 * real app against the local Supabase stack, so `supabase start` must have run
 * and `.env.local` must point at it. `webServer` starts Next when nothing is
 * already listening, which makes `npm run test:e2e` the only command needed.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  // The flows share seeded accounts and the database they mutate; parallel
  // workers would race on the same demo application rows.
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: "npm run dev",
        url: "http://localhost:3000/login",
        reuseExistingServer: true,
        // A cold Turbopack compile on this repo's filesystem can take minutes;
        // the default 60s (and 120s) trips before the first route renders.
        timeout: 300_000,
      },
});
