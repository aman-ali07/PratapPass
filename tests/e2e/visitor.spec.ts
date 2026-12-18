import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { ACCOUNTS, clearRateLimits, signIn, signOut, uniqueSuffix } from "./fixtures";

/**
 * Visitor and account journeys: a first-time visitor can find the door, a
 * protected deep link survives authentication, registration produces a working
 * session, and the recovery flows fail safely when the link is unusable.
 * Sign-in/sign-out/re-login is exercised end to end here so the session
 * boundary is proven with the real form rather than a pre-baked cookie.
 */
// This spec legitimately makes three reset requests, which is exactly the
// hourly per-address/burst allowance. Clearing the ephemeral counters per test
// keeps a repeat run from being throttled; the limiter stays enforced and has
// its own coverage in `tests/rate-limit.integration.test.ts`.
test.beforeEach(() => {
  clearRateLimits();
});

test("a visitor can reach sign-in and registration from the landing page", async ({ page }) => {
  await page.goto("/");

  await expect(
    page.getByRole("heading", { name: "Gate passes and medical approvals, without the paper." }),
  ).toBeVisible();

  await page.getByRole("link", { name: "Create a student account" }).click();
  await expect(page).toHaveURL(/\/register$/);
  await expect(page.getByRole("button", { name: "Create student account" })).toBeVisible();

  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("a protected deep link returns the visitor to the page they asked for", async ({ page }) => {
  await page.goto("/student/requests");

  // Middleware keeps the requested path in `next` so the form can bounce back.
  await expect(page).toHaveURL(/\/login\?next=%2Fstudent%2Frequests$/);

  await signIn(page, ACCOUNTS.student.email);

  await expect(page).toHaveURL(/\/student\/requests$/);
  await expect(page.getByRole("heading", { name: "My applications" })).toBeVisible();
});

test("a new student registers, keeps their session across a refresh, signs out and back in", async ({
  page,
}) => {
  const suffix = uniqueSuffix();
  const email = `e2e.${suffix}@pratappass.test`;
  const rollNumber = `E2E${suffix}`;

  await page.goto("/register");
  await page.getByLabel("Full name").fill("Journey Student");
  await page.getByLabel("Roll number").fill(rollNumber);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill("JourneyPassw0rd!");
  await page.getByLabel("Department").selectOption("00000000-0000-0000-0000-000000000101");
  await page.getByLabel("Residency").selectOption("day_scholar");
  await page.getByRole("button", { name: "Create student account" }).click();

  // Local auth has confirmations disabled, so registration yields a session and
  // lands on the role's home.
  await expect(page).toHaveURL(/\/student$/);
  await expect(page.getByRole("heading", { name: "My dashboard" })).toBeVisible();
  await expect(page.getByText("Journey Student")).toBeVisible();

  // The session must survive a full page load, not just client navigation.
  await page.reload();
  await expect(page.getByRole("heading", { name: "My dashboard" })).toBeVisible();
  await expect(page.getByText("Journey Student")).toBeVisible();

  await signOut(page);

  // Re-login with the password chosen at registration.
  await signIn(page, email, "JourneyPassw0rd!");
  await expect(page).toHaveURL(/\/student$/);
  await expect(page.getByText("Journey Student")).toBeVisible();
});

test("an unusable reset link explains itself instead of showing a dead form", async ({ page }) => {
  await page.goto("/reset-password");

  await expect(page.getByRole("heading", { name: "Link expired" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Set new password" })).toHaveCount(0);
  await page.getByRole("link", { name: "Request a new reset link" }).click();
  await expect(page).toHaveURL(/\/forgot-password$/);
});

test("a password-reset request answers generically for a real address", async ({ page }) => {
  await page.goto("/forgot-password");
  await page.getByLabel("Email", { exact: true }).fill(ACCOUNTS.student.email);
  await page.getByRole("button", { name: "Send reset link" }).click();

  // The response must not disclose whether the address exists.
  await expect(
    page.getByRole("status").filter({ hasText: "If an account exists for that address" }),
  ).toBeVisible();
});

/** Local Supabase captures outbound mail in Mailpit (supabase/config.toml). */
const MAILPIT = "http://127.0.0.1:54324";

type MailpitSummary = {
  messages?: Array<{ ID: string; To?: Array<{ Address: string }> }>;
};

/** Register a throwaway student and leave the browser signed out. */
async function registerStudent(
  page: Page,
  input: { email: string; rollNumber: string; fullName: string; password: string },
) {
  await page.goto("/register");
  await page.getByLabel("Full name").fill(input.fullName);
  await page.getByLabel("Roll number").fill(input.rollNumber);
  await page.getByLabel("Email", { exact: true }).fill(input.email);
  await page.getByLabel("Password", { exact: true }).fill(input.password);
  // Required since residency gates pass eligibility (day scholars only), and
  // the server schema rejects a sign-up that omits it.
  await page.getByLabel("Department").selectOption("00000000-0000-0000-0000-000000000101");
  await page.getByLabel("Residency").selectOption("day_scholar");
  await page.getByRole("button", { name: "Create student account" }).click();
  await expect(page).toHaveURL(/\/student$/);
  await signOut(page);
}

/**
 * Request a reset and return the callback link the server actually emailed.
 * Polling Mailpit keeps the test honest: a wrong `redirectTo`, a template
 * without the token, or a silent delivery failure all fail here instead of
 * being papered over with a fabricated token.
 */
async function emailResetLink(
  page: Page,
  request: APIRequestContext,
  email: string,
): Promise<string> {
  await page.goto("/forgot-password");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "If an account exists for that address" }),
  ).toBeVisible();

  let html = "";
  const deadline = Date.now() + 60_000;
  while (!html && Date.now() < deadline) {
    const inbox = (await (await request.get(`${MAILPIT}/api/v1/messages?limit=50`)).json()) as
      | MailpitSummary
      | undefined;
    const message = inbox?.messages?.find((candidate) =>
      candidate.To?.some((to) => to.Address.toLowerCase() === email),
    );
    if (message) {
      const detail = (await (
        await request.get(`${MAILPIT}/api/v1/message/${message.ID}`)
      ).json()) as { HTML?: string };
      html = detail.HTML ?? "";
    } else {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  const href = [...html.matchAll(/href="([^"]+)"/g)]
    .map((match) => match[1].replaceAll("&amp;", "&"))
    .find(
      (candidate) =>
        candidate.includes("/auth/callback") || candidate.includes("%2Fauth%2Fcallback"),
    );
  expect(href, "the reset email must carry an absolute callback link").toBeTruthy();
  return href as string;
}

/**
 * The complete recovery loop: request a link, open the message the server
 * sent, choose a new password, and prove the old credential is dead.
 */
test("a student recovers a forgotten password through the emailed link", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);

  const suffix = uniqueSuffix();
  const email = `e2e.reset.${suffix}@pratappass.test`;
  const oldPassword = "JourneyPassw0rd!";
  const newPassword = "RotatedPassw0rd!";

  await registerStudent(page, {
    email,
    rollNumber: `RST${suffix}`,
    fullName: "Recovery Student",
    password: oldPassword,
  });

  const link = await emailResetLink(page, request, email);
  await page.goto(link);
  await expect(page).toHaveURL(/\/reset-password$/);
  await expect(page.getByRole("heading", { name: "Set a new password" })).toBeVisible();

  await page.getByLabel("New password", { exact: true }).fill(newPassword);
  await page.getByLabel("Repeat new password", { exact: true }).fill(newPassword);
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page).toHaveURL(/\/student$/);
  await expect(page.getByRole("heading", { name: "My dashboard" })).toBeVisible();

  // The old credential must be refused and the new one accepted.
  await signOut(page);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(oldPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Email or password is incorrect.")).toBeVisible();

  await signIn(page, email, newPassword);
  await expect(page).toHaveURL(/\/student$/);
});

test("a used reset link is refused after the password changes", async ({ page, request }) => {
  test.setTimeout(300_000);

  const suffix = uniqueSuffix();
  const email = `e2e.replay.${suffix}@pratappass.test`;
  const password = "RotatedPassw0rd!";

  await registerStudent(page, {
    email,
    rollNumber: `RPY${suffix}`,
    fullName: "Replay Student",
    password: "JourneyPassw0rd!",
  });

  const link = await emailResetLink(page, request, email);
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Set a new password" })).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Repeat new password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page).toHaveURL(/\/student$/);

  // The recovery credential is single-use: replaying it lands on the
  // explanation instead of minting another session.
  await signOut(page);
  await page.goto(link);
  // GoTrue appends its failure details as a URL fragment on the way back, and
  // a fragment survives the app's redirect; the query string is the contract.
  await expect(page).toHaveURL(/\/forgot-password\?error=link/);
  await expect(
    page.getByRole("alert").filter({ hasText: "That reset link is invalid or has expired" }),
  ).toBeVisible();
});
