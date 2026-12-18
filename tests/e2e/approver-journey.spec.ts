import { expect, test, type Page } from "@playwright/test";

import { psql } from "../helpers";
import {
  ACCOUNTS,
  chooseDecision,
  clearRateLimits,
  signIn,
  signOut,
  submitApplication,
} from "./fixtures";

// Sign-ins are limited to 10 / 5 min per account; a full-suite run legitimately
// exceeds that, so reset the ephemeral counters (the limiter itself is covered by
// tests/rate-limit.integration.test.ts).
test.beforeEach(() => {
  clearRateLimits();
});

/**
 * Approver journeys. The seeded CSE override routes a `personal` request
 * through Faculty → HOD, so the two-step chain is real, not mocked. Each role
 * switch goes through the sign-in form; the application id comes from the
 * student's own confirmation redirect so the reviewers open exactly this row
 * in a shared local database.
 */
async function decideAs(
  page: Page,
  account: { email: string },
  applicationId: string,
  decision: { action: "approve" | "reject" | "request_info"; remarks?: string },
) {
  await signOut(page);
  await signIn(page, account.email);
  await page.goto(`/approver/requests/${applicationId}`);
  await expect(page.getByRole("heading", { name: "Personal gate pass" })).toBeVisible();

  if (decision.action === "request_info") {
    await chooseDecision(page, "Request info");
    await page.getByLabel("Remarks (required)").fill(decision.remarks ?? "");
    await page.getByRole("button", { name: "Send information request" }).click();
    await expect(page.getByText("Information requested").first()).toBeVisible();
    return;
  }

  if (decision.action === "reject") {
    await chooseDecision(page, "Reject");
    await page.getByLabel("Remarks (required)").fill(decision.remarks ?? "");
    // S-10 confirms the irreversible branch: Reject stays disabled until this
    // explicit acknowledgement is ticked.
    await page.getByRole("checkbox", { name: "Yes, reject this request" }).check();
    await page.getByRole("button", { name: "Reject application" }).click();
    await expect(page.getByText("Rejected").first()).toBeVisible();
    return;
  }

  await chooseDecision(page, "Approve");
  await page.getByRole("button", { name: "Approve this step" }).click();
}

test("information request round trip, then faculty and HOD approval, all visible in history", async ({
  page,
}) => {
  test.setTimeout(600_000);

  // 1) Student submits.
  await signIn(page, ACCOUNTS.student.email);
  const application = await submitApplication(page, {
    reason: "personal",
    explanation: `Approver journey ${Date.now()}: need to visit the bank in Kanpur.`,
  });

  // 2) Faculty requests more information.
  await decideAs(page, ACCOUNTS.faculty, application.id, {
    action: "request_info",
    remarks: "Please name the bank branch and the person accompanying you.",
  });

  // 3) Student sees the request, answers it and the state returns to review.
  await signOut(page);
  await signIn(page, ACCOUNTS.student.email);
  await page.goto(`/student/requests/${application.id}`);
  await expect(
    page.getByText("A reviewer asked for more information", { exact: true }),
  ).toBeVisible();
  // The request copy shows twice on purpose (the amber "needs your input"
  // panel and the decision history); either one proves it reached the student.
  await expect(
    page.getByText("Please name the bank branch and the person accompanying you.").first(),
  ).toBeVisible();
  await page
    .getByLabel("Your answer")
    .fill("State Bank main branch, Civil Lines; travelling with my father.");
  await page.getByRole("button", { name: "Send answer" }).click();

  await expect(page.getByText("A reviewer asked for more information")).toHaveCount(0);
  await expect(page.getByText("Your answer:")).toBeVisible();
  // Same copy in the timeline and the detail block after the student answers.
  await expect(
    page
      .getByText("State Bank main branch, Civil Lines; travelling with my father.")
      .first(),
  ).toBeVisible();
  // Answering moves `submitted` to `under_review`; the student sees that state.
  await expect(page.getByText("Under review").first()).toBeVisible();

  // 4) Faculty approves step 1 with the student's answer in view.
  await signOut(page);
  await signIn(page, ACCOUNTS.faculty.email);
  await page.goto(`/approver/requests/${application.id}`);
  // Same copy in the timeline and the detail block after the student answers.
  await expect(
    page
      .getByText("State Bank main branch, Civil Lines; travelling with my father.")
      .first(),
  ).toBeVisible();
  await chooseDecision(page, "Approve");
  await page.getByRole("button", { name: "Approve this step" }).click();
  await expect(page.getByRole("button", { name: "Approve this step" })).toHaveCount(0);

  // 5) HOD completes the chain; a pass is issued automatically.
  await signOut(page);
  await signIn(page, ACCOUNTS.hod.email);
  await page.goto(`/approver/requests/${application.id}`);
  await chooseDecision(page, "Approve");
  await page.getByRole("button", { name: "Approve this step" }).click();
  await expect(page.getByText("Approved", { exact: true }).first()).toBeVisible();

  // 6) Faculty history holds both decisions for this application, with remarks.
  await signOut(page);
  await signIn(page, ACCOUNTS.faculty.email);
  await page.goto("/approver/history");
  const historyLink = page.locator(`a[href="/approver/requests/${application.id}"]`);
  await expect(historyLink).toHaveCount(2);
  const historyText = await page
    .locator("li", { has: historyLink })
    .allInnerTexts();
  const joined = historyText.join("\n");
  expect(joined).toContain("Requested information");
  expect(joined).toContain("Approved");
  expect(joined).toContain("Please name the bank branch");

  // 7) Student sees the final approved state and the new pass.
  await signOut(page);
  await signIn(page, ACCOUNTS.student.email);
  await page.goto(`/student/requests/${application.id}`);
  await expect(page.getByText("Approved", { exact: true }).first()).toBeVisible();
  await page.goto("/student/passes");
  // Other journeys add passes to this shared local DB, so match the row this
  // application actually produced instead of "the first one in the list".
  const issuedCode = psql(
    `select p.pass_code from public.gate_passes p where p.application_id = '${application.id}'`,
  ).trim();
  expect(issuedCode, "final approval must issue exactly one pass").toMatch(/^MPGI-[A-Z0-9]+$/);
  await expect(
    page.locator('a[href^="/student/passes/"]', { hasText: issuedCode }),
  ).toHaveCount(1);
});

test("a rejected application tells the student why and disappears from the faculty queue", async ({
  page,
}) => {
  test.setTimeout(240_000);

  await signIn(page, ACCOUNTS.student.email);
  const application = await submitApplication(page, {
    reason: "personal",
    explanation: `Reject journey ${Date.now()}: leaving early for a personal errand.`,
  });

  await decideAs(page, ACCOUNTS.faculty, application.id, {
    action: "reject",
    remarks: "Departure overlaps the mid-semester exam; reschedule.",
  });

  // The queue must no longer offer this application to the same reviewer.
  await page.goto("/approver/requests");
  await expect(page.locator(`a[href="/approver/requests/${application.id}"]`)).toHaveCount(0);

  // The student's side shows the terminal state and the reasoning.
  await signOut(page);
  await signIn(page, ACCOUNTS.student.email);
  await page.goto(`/student/requests/${application.id}`);
  await expect(page.getByText("Rejected").first()).toBeVisible();
  await expect(
    page.getByText("Departure overlaps the mid-semester exam; reschedule."),
  ).toBeVisible();

  // A rejected request must never have issued a pass (the DB is the authority;
  // the UI cannot show a pass that no row exists for).
  const passCount = psql(
    `select count(*) from public.gate_passes where application_id = '${application.id}'`,
  );
  expect(passCount, "rejected application must not issue a gate pass").toBe("0");
});
