import { expect, test } from "@playwright/test";

import { ACCOUNTS, signIn, submitApplication } from "./fixtures";

/**
 * Student journeys: a submitted application is visible on the dashboard, in the
 * list, and on its own page after a hard reload; an issued pass is reachable
 * from the list and survives a reload; and one student cannot open another
 * student's record by URL.
 */
test("a submitted application is consistent across dashboard, list, detail and reload", async ({
  page,
}) => {
  await signIn(page, ACCOUNTS.student.email);
  const application = await submitApplication(page, {
    reason: "personal",
    explanation: `Journey checklist ${Date.now()}: family visit in Kanpur, back by evening.`,
  });

  // Dashboard: confirmation plus the newest row linking to the detail page.
  await expect(
    page.getByRole("status").filter({ hasText: "Application received" }),
  ).toBeVisible();
  const dashboardLink = page.locator(`a[href="/student/requests/${application.id}"]`);
  await expect(dashboardLink).toBeVisible();
  await expect(dashboardLink.locator("xpath=..")).toContainText("Pending");

  // List page carries the same row and status.
  await page.getByRole("link", { name: "Applications" }).click();
  await expect(page).toHaveURL(/\/student\/requests$/);
  const listLink = page.locator(`a[href="/student/requests/${application.id}"]`);
  await expect(listLink).toContainText("Personal");
  await expect(listLink.locator("xpath=..")).toContainText("Pending");

  // Detail page shows the submitted values and the queued chain.
  await listLink.click();
  await expect(page).toHaveURL(new RegExp(`/student/requests/${application.id}$`));
  await expect(page.getByRole("heading", { name: "Personal gate pass" })).toBeVisible();
  await expect(page.getByText(application.explanation)).toBeVisible();
  await expect(page.getByText("Step 1")).toBeVisible();
  await expect(page.getByText("Faculty", { exact: true })).toBeVisible();
  await expect(page.getByText("Pending").first()).toBeVisible();

  // Persistence: the record is read back from Postgres, not from client state.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Personal gate pass" })).toBeVisible();
  await expect(page.getByText(application.explanation)).toBeVisible();
  await expect(page.getByText("Step 1")).toBeVisible();

  // The detail page links back to the list without losing the record.
  await page.getByRole("link", { name: "All applications" }).click();
  await expect(page.locator(`a[href="/student/requests/${application.id}"]`)).toBeVisible();
});

test("a completed seeded application and its pass are reachable and consistent", async ({ page }) => {
  await signIn(page, ACCOUNTS.student.email);

  await page.goto("/student/requests");
  const completed = page.locator('a[href="/student/requests/00000000-0000-0000-0000-000000002003"]');
  await expect(completed).toContainText("Emergency");
  await expect(completed.locator("xpath=..")).toContainText("Completed");

  await completed.click();
  await expect(page.getByRole("heading", { name: "Emergency gate pass" })).toBeVisible();
  await expect(page.getByText("Final decision:")).toBeVisible();
  await expect(page.getByText("Approved", { exact: true }).first()).toBeVisible();

  // Cross-page consistency: the pass list shows the pass this application issued.
  // Match the seeded code rather than "the first row" — other journeys issue
  // newer passes for this student, so list position is not a stable identity.
  await page.goto("/student/passes");
  const passLink = page
    .locator('a[href^="/student/passes/"]')
    .filter({ hasText: "MPGI-100F0A" })
    .first();
  await expect(passLink).toBeVisible();
  await passLink.click();

  await expect(page.getByRole("heading", { name: "MPGI-100F0A" })).toBeVisible();
  await expect(page.getByText("Completed").first()).toBeVisible();
  await expect(page.getByText(/Expired /)).toBeVisible();

  // A hard reload of the credential page keeps the same pass.
  await page.reload();
  await expect(page.getByRole("heading", { name: "MPGI-100F0A" })).toBeVisible();
});

test("a student cannot open another student's application by URL", async ({ page }) => {
  await signIn(page, ACCOUNTS.student.email);

  // Application 2002 belongs to the ECE student (seed). RLS must turn the
  // out-of-scope id into a plain 404 — not an existence leak.
  const response = await page.goto("/student/requests/00000000-0000-0000-0000-000000002002");
  expect(response?.status()).toBe(404);
  await expect(page.getByText("Home for a family function this evening.")).toHaveCount(0);
});
