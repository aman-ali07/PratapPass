import { defineConfig, devices } from "@playwright/test";

/**
 * UI coverage for the five critical flows (QA §24.3). The suite drives the
 * real app against the local Supabase stack, so `supabase start` must have run
 * and `.env.local` must point at it. `webServer` starts Next when nothing is
 * already listening, which makes `npm run test:e2e` the only command needed.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  // Clears the ephemeral rate-limit counters so repeated local runs are not
  // throttled at sign-in (the limiter itself stays enforced).
  globalSetup: "./tests/e2e/global-setup.ts",
  // The flows share seeded accounts and the database they mutate; parallel
  // workers would race on the same demo application rows.
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  // A cold Turbopack compile can exceed 30s per route on this filesystem, and a
  // sign-in Server Action also waits for the landing route's first render, so
  // the assertion budget is sized for a real cold dev server, not a warm one.
  timeout: 240_000,
  expect: { timeout: 60_000 },
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    actionTimeout: 30_000,
    // A cold Turbopack route compile on this filesystem has been measured at
    // 30–110s; 90s cut off the first visit to an uncompiled route.
    navigationTimeout: 150_000,
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      // The HTTP contract suite needs no browser; it runs in its own project
      // so a UI flow failure does not mask an API contract failure.
      testIgnore: /api-contract\.spec\.ts/,
    },
    { name: "api", testMatch: /api-contract\.spec\.ts/ },
  ],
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
