import { expect, type Page } from "@playwright/test";

import { psql } from "../helpers";

/**
 * Shared fixtures for the journey suite. Every account here is a seeded local
 * demo identity (supabase/seed.sql) — no production credential exists in this
 * file. The journeys deliberately switch roles through the real sign-in form
 * instead of crafting cookies, so the session boundary is exercised as a user
 * would hit it.
 */
export const DEMO_PASSWORD = "DemoPassw0rd!";

export const ACCOUNTS = {
  student: { email: "aarav.demo@pratappass.test", name: "Aarav Demo" },
  // A hosteller has the two-leg pass (exit then return); a day scholar's pass
  // completes on the exit alone (0050/0051).
  hosteller: { email: "hosteller.demo@pratappass.test", name: "Hostel Demo" },
  studentEce: { email: "isha.demo@pratappass.test", name: "Isha Test" },
  faculty: { email: "faculty.demo@pratappass.test", name: "Dr. Demo Faculty" },
  hod: { email: "hod.demo@pratappass.test", name: "Dr. Demo HOD" },
  security: { email: "security.demo@pratappass.test", name: "Security Demo" },
  admin: { email: "admin.demo@pratappass.test", name: "Admin Demo" },
} as const;

/** Short unique tag so repeated runs never collide on unique columns. */
export function uniqueSuffix(): string {
  return `${Date.now()}`.slice(-8);
}

/**
 * Clear the ephemeral sign-in counters before a journey. The limiter itself is
 * untouched and has dedicated coverage (`tests/rate-limit.integration.test.ts`);
 * this only stops a suite that legitimately signs in more than ten times per
 * account from tripping a counter left by an earlier run. `globalSetup` does
 * this once, but a long run can consume a fresh 5-minute window mid-suite.
 */
export function clearRateLimits() {
  psql("delete from public.rate_limit_buckets where bucket like 'auth:%'");
}

/**
 * Sign in through the form and wait for the redirect that proves the session
 * was set. The redirect — not the header's Sign out button — is the reliable
 * signal: the button only renders on pages whose header includes it, while the
 * server action always navigates away from /login once cookies land.
 *
 * When the browser is already on `/login?next=...` (a protected deep link just
 * bounced here) that URL is kept: navigating to a bare `/login` would discard
 * the very redirect target the bounce exists to preserve.
 */
export async function signIn(page: Page, email: string, password = DEMO_PASSWORD) {
  if (new URL(page.url()).pathname !== "/login") {
    await page.goto("/login");
  }
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 150_000 });
}

/** Portal homes that render the header's sign-out control. */
const PORTAL_HOME: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/student\//, "/student"],
  [/^\/approver\//, "/approver/requests"],
  [/^\/admin/, "/admin"],
  [/^\/verify\//, "/verify"],
];

export async function signOut(page: Page) {
  const button = page.getByRole("button", { name: "Sign out" });
  // Two different reasons can hide the control: the record-detail headers trade
  // it for a back link, and a just-redirected page is still streaming its shell
  // (the URL settles before the body does). Give the header a moment before
  // deciding it is the first case, then go to the portal home, which always
  // renders it.
  await button.waitFor({ state: "visible", timeout: 3_000 }).catch(() => undefined);
  if (!(await button.isVisible())) {
    const path = new URL(page.url()).pathname;
    const home = PORTAL_HOME.find(([pattern]) => pattern.test(path))?.[1];
    if (!home) {
      throw new Error(`No sign-out control on ${path} and no known portal home`);
    }
    await page.goto(home);
    await expect(button).toBeVisible();
  }
  await button.click();
  try {
    await page.waitForURL(/\/login/, { timeout: 30_000 });
  } catch {
    // The header's sign-out is a server-action form. On a cold dev route the
    // first click can arrive before the action is hydrated and do nothing
    // (observed once on /verify). The session is still live and the control is
    // still there, so click it again — now hydrated — instead of failing.
    await button.click();
    await expect(page).toHaveURL(/\/login/);
  }
}

/** `datetime-local` wants `YYYY-MM-DDTHH:mm` in the browser's zone. */
export function localInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/**
 * The next whole minute at least `secondsAhead` from now. The apply form
 * rejects past departures and the pass only verifies from the declared minute,
 * so tests wait for exactly this timestamp instead of guessing.
 */
export function nextWholeMinute(secondsAhead: number): Date {
  return new Date(Math.ceil((Date.now() + secondsAhead * 1000) / 60_000) * 60_000);
}

export type ApplicationReason = "medical" | "personal" | "emergency";

export type SubmittedApplication = {
  id: string;
  explanation: string;
  departure: Date;
  expectedReturn: Date;
};

/**
 * Fill the leaving/back window. Since `0050` a day scholar's pass is a fixed
 * 24-hour window with a single scan, so the form renders no return input for
 * them; a hosteller still states a return. Fill it only when it exists.
 */
export async function fillApplicationWindow(
  page: Page,
  departure: Date,
  expectedReturn?: Date,
): Promise<void> {
  await page.getByLabel("Leaving at").fill(localInputValue(departure));
  const returnInput = page.locator("#expectedReturn");
  if (expectedReturn && (await returnInput.count()) > 0) {
    await returnInput.fill(localInputValue(expectedReturn));
  }
}

/**
 * UX S-10 makes the decision deliberate: nothing is preselected, so a reviewer
 * must choose an action before the submit button exists in an operable state.
 * Select it the way a reviewer does — by clicking the option label.
 */
export async function chooseDecision(
  page: Page,
  action: "Approve" | "Reject" | "Request info",
): Promise<void> {
  await page.getByText(action, { exact: true }).click();
}

/**
 * Submit a gate-pass application through the real form as the signed-in
 * student and return the new row's id (the dashboard confirmation redirect
 * carries it). `medical` needs a file, so the journeys default to `personal`
 * or `emergency`, which the seeded rules route without a document.
 */
export async function submitApplication(
  page: Page,
  options: {
    reason?: ApplicationReason;
    explanation?: string;
    /** Seconds of headroom before the declared departure. */
    departureInSeconds?: number;
    windowHours?: number;
  } = {},
): Promise<SubmittedApplication> {
  const {
    reason = "personal",
    explanation = `E2E journey ${uniqueSuffix()}: visiting family in Kanpur and returning the same evening.`,
    departureInSeconds = 90,
    windowHours = 5,
  } = options;

  await page.goto("/student/apply");
  // Compute after the form renders: a cold compile can take a while and the
  // server rejects a departure that is already in the past at submit time.
  const departure = nextWholeMinute(departureInSeconds);
  const expectedReturn = new Date(departure.getTime() + windowHours * 60 * 60 * 1000);

  await page.getByLabel("Reason", { exact: true }).click();
  const label = reason.charAt(0).toUpperCase() + reason.slice(1);
  await page.getByRole("option", { name: label }).click();
  await fillApplicationWindow(page, departure, expectedReturn);
  await page.getByLabel("Explanation").fill(explanation);
  await page.getByRole("button", { name: "Submit application" }).click();

  await expect(page).toHaveURL(/\/student\?submitted=/);
  await expect(
    page.getByRole("status").filter({ hasText: "Application received" }),
  ).toBeVisible();

  const id = new URL(page.url()).searchParams.get("submitted");
  expect(id, "confirmation redirect must carry the new application id").toBeTruthy();

  return { id: id as string, explanation, departure, expectedReturn };
}

/** Read the newest pass code from the student's passes list. */
export async function newestPassCode(page: Page): Promise<string> {
  await page.goto("/student/passes");
  const passLink = page.locator('a[href^="/student/passes/"]').first();
  await expect(passLink).toContainText(/MPGI-[A-Z0-9]+/);
  const code = (await passLink.innerText()).match(/MPGI-[A-Z0-9]+/)?.[0];
  expect(code, "passes list must show the issued pass code").toBeTruthy();
  return code as string;
}

/** Wait until the gate will accept a pass that becomes valid at `instant`. */
export async function waitForValidFrom(instant: Date) {
  const waitMs = instant.getTime() + 2_000 - Date.now();
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}
