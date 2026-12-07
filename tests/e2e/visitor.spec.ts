import { expect, test } from "@playwright/test";

import { ACCOUNTS, signIn, signOut, uniqueSuffix } from "./fixtures";

/**
 * Visitor and account journeys: a first-time visitor can find the door, a
 * protected deep link survives authentication, registration produces a working
 * session, and the recovery flows fail safely when the link is unusable.
 * Sign-in/sign-out/re-login is exercised end to end here so the session
 * boundary is proven with the real form rather than a pre-baked cookie.
 */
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
