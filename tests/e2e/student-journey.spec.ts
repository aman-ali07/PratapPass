import { expect, test } from "@playwright/test";

import { ACCOUNTS, clearRateLimits, signIn, submitApplication } from "./fixtures";

// Sign-ins are limited to 10 / 5 min per account; a full-suite run legitimately
// exceeds that, so reset the ephemeral counters (the limiter itself is covered by
// tests/rate-limit.integration.test.ts).
test.beforeEach(() => {
  clearRateLimits();
});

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
  // The notifications panel links the same record, so match on the row copy
  // ("Personal") instead of the bare href to stay unambiguous.
  const dashboardLink = page
    .locator(`a[href="/student/requests/${application.id}"]`)
    .filter({ hasText: "Personal" });
  await expect(dashboardLink).toBeVisible();
  await expect(dashboardLink.locator("xpath=..")).toContainText("Awaiting review");

  // List page carries the same row and status.
  // The applicant nav labels this section "Gate passes" and carries the request
  // kind in the query string, so match the link text and the path only.
  await page.getByRole("link", { name: "Gate passes", exact: true }).click();
  await expect(page).toHaveURL(/\/student\/requests(\?|$)/);
  const listLink = page
    .locator(`a[href="/student/requests/${application.id}"]`)
    .filter({ hasText: "Personal" });
  await expect(listLink).toContainText("Personal");
  await expect(listLink.locator("xpath=..")).toContainText("Awaiting review");

  // Detail page shows the submitted values and the queued chain.
  await listLink.click();
  await expect(page).toHaveURL(new RegExp(`/student/requests/${application.id}$`));
  await expect(page.getByRole("heading", { name: "Personal gate pass" })).toBeVisible();
  await expect(page.getByText(application.explanation)).toBeVisible();
  // S-04 adds a one-line summary ("... step 1 of 2 ..."), so the timeline label
  // must be matched exactly or it collides with the status sentence.
  await expect(page.getByText("Step 1", { exact: true })).toBeVisible();
  await expect(page.getByText("Faculty review")).toBeVisible();
  await expect(page.getByText("Awaiting review").first()).toBeVisible();

  // Persistence: the record is read back from Postgres, not from client state.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Personal gate pass" })).toBeVisible();
  await expect(page.getByText(application.explanation)).toBeVisible();
  await expect(page.getByText("Step 1", { exact: true })).toBeVisible();

  // The persistent nav (S-03) reaches the list from any page without losing the record.
  // The applicant nav labels this section "Gate passes" and carries the request
  // kind in the query string, so match the link text and the path only.
  await page.getByRole("link", { name: "Gate passes", exact: true }).click();
  await expect(page).toHaveURL(/\/student\/requests(\?|$)/);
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

  // Application 2002 belongs to the ECE student (seed). RLS must render the
  // not-found boundary — no title, reason or history from the foreign row.
  // The HTTP status is 200 here because `app/loading.tsx` streams the shell
  // before the RLS read resolves (soft 404, reported in QA_REPORT.md); the
  // assertion below proves the boundary, not the transport code.
  await page.goto("/student/requests/00000000-0000-0000-0000-000000002002");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page.getByText("Home for a family function this evening.")).toHaveCount(0);
});
