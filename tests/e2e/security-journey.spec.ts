import { expect, test } from "@playwright/test";

import {
  ACCOUNTS,
  signIn,
  signOut,
  submitApplication,
  waitForValidFrom,
} from "./fixtures";

/**
 * Gate journeys. A pass code is a 24-bit human identifier, so the verification
 * page must refuse it outside gate staff while still classifying the seeded
 * pass for the student's own QR link. The emergency chain routes straight to
 * the HOD, which keeps the full "approve → verify → exit → return → complete"
 * loop inside one test without weakening the real workflow.
 */
test("a pass code is only classifiable by gate staff, never by a student or a visitor", async ({
  page,
}) => {
  // Seeded pass MPGI-100F0A exists in the shared local database.
  const seededCode = "MPGI-100F0A";

  // Anonymous visitor: the code shape is refused before any lookup (D-018).
  await page.goto(`/verify?token=${seededCode}`);
  await expect(page.getByText("This pass is not recognised")).toBeVisible();
  await expect(page.getByRole("button", { name: "Record exit" })).toHaveCount(0);

  // A signed-in student is still not gate staff: same refusal, no leak.
  await signIn(page, ACCOUNTS.student.email);
  await page.goto(`/verify?token=${seededCode}`);
  await expect(page.getByText("This pass is not recognised")).toBeVisible();
  await expect(page.getByText("Only gate security or administrators can record gate events.")).toBeVisible();

  // Gate staff classify the same code normally.
  await signOut(page);
  await signIn(page, ACCOUNTS.security.email);
  await page.goto(`/verify?token=${seededCode}`);
  await expect(page.getByText("This pass is not recognised")).toHaveCount(0);
  await expect(page.getByText(seededCode)).toBeVisible();
  await expect(page.getByText("Holder")).toBeVisible();
});

test("an emergency pass completes the gate loop: exit, duplicate refusal, return, completion", async ({
  page,
}) => {
  test.setTimeout(300_000);

  // 1) Student files an emergency request (rules: HOD-only chain, no document).
  await signIn(page, ACCOUNTS.student.email);
  const application = await submitApplication(page, {
    reason: "emergency",
    explanation: `Gate journey ${Date.now()}: family emergency, leaving campus immediately.`,
    departureInSeconds: 90,
    windowHours: 4,
  });

  // 2) HOD approves the single step; the pass is issued automatically.
  await signOut(page);
  await signIn(page, ACCOUNTS.hod.email);
  await page.goto(`/approver/requests/${application.id}`);
  await page.getByRole("button", { name: "Approve this step" }).click();
  await expect(page.getByText("Approved", { exact: true }).first()).toBeVisible();

  // 3) The student reads the issued code from their own pass list.
  await signOut(page);
  await signIn(page, ACCOUNTS.student.email);
  await page.goto("/student/passes");
  const passLink = page.locator('a[href^="/student/passes/"]', { hasText: "Emergency" }).first();
  await expect(passLink).toContainText(/MPGI-[A-Z0-9]+/);
  const passCode = (await passLink.innerText()).match(/MPGI-[A-Z0-9]+/)?.[0];
  expect(passCode, "approved emergency request must issue a pass code").toBeTruthy();

  // 4) Security scans before the departure window opens: the pass is not valid.
  await signOut(page);
  await signIn(page, ACCOUNTS.security.email);
  await page.goto(`/verify?token=${encodeURIComponent(passCode!)}`);
  await expect(page.getByText("Pass not yet valid — do not allow exit")).toBeVisible();
  await expect(page.getByRole("button", { name: "Record exit" })).toHaveCount(0);

  // 5) Once the declared departure minute opens, the scan allows the exit.
  await waitForValidFrom(application.departure);
  await page.goto(`/verify?token=${encodeURIComponent(passCode!)}`);
  await expect(page.getByText("Valid pass — allow exit")).toBeVisible();
  await page.getByRole("button", { name: "Record exit" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Exit recorded." })).toBeVisible();
  await expect(page.getByText("Exited", { exact: true }).first()).toBeVisible();

  // 6) A second scan reports the recorded exit instead of offering another one.
  await page.goto(`/verify?token=${encodeURIComponent(passCode!)}`);
  await expect(page.getByText("Exit already recorded")).toBeVisible();
  await expect(page.getByRole("button", { name: "Record exit" })).toHaveCount(0);

  // 7) The student returns; security records the return and the trip completes.
  await page.getByRole("button", { name: "Record return" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Return recorded — the application is now complete." }),
  ).toBeVisible();

  await page.goto(`/verify?token=${encodeURIComponent(passCode!)}`);
  await expect(page.getByText("Trip already completed")).toBeVisible();
  await expect(page.getByText("No further gate action is available for this pass.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Record exit" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Record return" })).toHaveCount(0);

  // 8) The student's application and pass reflect the completed trip.
  await signOut(page);
  await signIn(page, ACCOUNTS.student.email);
  await page.goto(`/student/requests/${application.id}`);
  await expect(page.getByText("Completed").first()).toBeVisible();

  await page.goto("/student/passes");
  const completedPass = page.locator('a[href^="/student/passes/"]', { hasText: passCode! }).first();
  await expect(completedPass.locator("xpath=..")).toContainText("Completed");

  // 9) An unknown code records nothing and exposes no pass details.
  await signOut(page);
  await signIn(page, ACCOUNTS.security.email);
  await page.goto("/verify?token=MPGI-ZZZZZZ");
  await expect(page.getByText("This pass is not recognised")).toBeVisible();
  await expect(page.getByText("No pass matched that reference — nothing was recorded.")).toHaveCount(0);
});
