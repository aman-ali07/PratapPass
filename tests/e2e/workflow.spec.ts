import { expect, test, type Page } from "@playwright/test";

const DEMO_PASSWORD = "DemoPassw0rd!";
const STUDENT = { email: "aarav.demo@pratappass.test" };
const FACULTY = { email: "faculty.demo@pratappass.test" };
const HOD = { email: "hod.demo@pratappass.test" };
const SECURITY = { email: "security.demo@pratappass.test" };

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  // A live session renders the header's Sign out form; without this wait the
  // next navigation can race the sign-in redirect.
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page).not.toHaveURL(/\/login/);
}

async function signOut(page: Page) {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
}

/** `datetime-local` wants `YYYY-MM-DDTHH:mm` in the browser's zone. */
function localInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/**
 * The next whole minute at least `secondsAhead` from now. The apply form
 * rejects past departures, and `datetime-local` has minute precision, so this
 * yields a legally future departure the test can wait for precisely.
 */
function nextWholeMinute(secondsAhead: number): Date {
  return new Date(Math.ceil((Date.now() + secondsAhead * 1000) / 60_000) * 60_000);
}

/**
 * The full happy path across every role: the student applies, faculty and HOD
 * approve in chain order, the resulting pass is verified by its code, and gate
 * security records the exit.
 *
 * The application is created through the UI and its id is read from the
 * confirmation redirect, so the reviewers open exactly this row — the shared
 * local database may already hold seeded and earlier E2E applications.
 */
test("application is approved by faculty and HOD, then verified and recorded at the gate", async ({
  page,
}) => {
  // Five role switches plus the wait for the pass window; keep headroom over
  // the default 60s.
  test.setTimeout(240_000);
  const suffix = `${Date.now()}`.slice(-8);
  const explanation = `E2E workflow ${suffix}: visiting family in Kanpur and returning the same evening.`;

  // 1) Seeded student submits a personal application. The seeded CSE override
  //    routes `personal` through faculty → HOD (the two-step chain). The pass
  //    window opens at the declared departure, so the gate scan waits for it.
  await signIn(page, STUDENT.email);
  await page.goto("/student/apply");
  // Compute the departure only once the form is rendered: a cold Turbopack
  // compile can take ~35s, and the server rejects a departure that has already
  // passed by submit time. 60s of headroom covers the fill-and-submit window.
  const departure = nextWholeMinute(60);
  await page.getByLabel("Reason", { exact: true }).click();
  await page.getByRole("option", { name: "Personal" }).click();
  await page.getByLabel("Departure at").fill(localInputValue(departure));
  await page
    .getByLabel("Expected return")
    .fill(localInputValue(new Date(departure.getTime() + 5 * 60 * 60 * 1000)));
  await page.getByLabel("Explanation").fill(explanation);
  await page.getByRole("button", { name: "Submit application" }).click();
  await expect(page).toHaveURL(/\/student\?submitted=/);

  const applicationId = new URL(page.url()).searchParams.get("submitted");
  expect(applicationId).toBeTruthy();

  // 2) Faculty approves the first step.
  await signOut(page);
  await signIn(page, FACULTY.email);
  await page.goto(`/approver/requests/${applicationId}`);
  await expect(page.getByRole("heading", { name: "Personal gate pass" })).toBeVisible();
  await page.getByRole("button", { name: "Approve this step" }).click();
  // The step is now the HOD's — the faculty no longer sees a decision panel.
  // `CardTitle` renders a div (shadcn), so match the text, not a heading role.
  await expect(page.getByText("Approval chain", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve this step" })).toHaveCount(0);

  // 3) HOD approves the final step, which issues the gate pass.
  await signOut(page);
  await signIn(page, HOD.email);
  await page.goto(`/approver/requests/${applicationId}`);
  await page.getByRole("button", { name: "Approve this step" }).click();
  await expect(page.getByText("Approved", { exact: true }).first()).toBeVisible();

  // 4) The student's newest pass carries the code the gate will verify.
  await signOut(page);
  await signIn(page, STUDENT.email);
  await page.goto("/student/passes");
  const passLink = page.locator('a[href^="/student/passes/"]').first();
  await expect(passLink).toContainText(/MPGI-[A-Z0-9]+/);
  const passCode = (await passLink.innerText()).match(/MPGI-[A-Z0-9]+/)?.[0];
  expect(passCode).toBeTruthy();

  // 5) Security verifies the code, records the exit, and sees it acknowledged.
  //    The pass is only valid from the declared departure, so wait for that
  //    minute to pass — an earlier scan is correctly refused.
  const waitMs = departure.getTime() + 2_000 - Date.now();
  if (waitMs > 0) {
    await page.waitForTimeout(waitMs);
  }
  await signOut(page);
  await signIn(page, SECURITY.email);
  await page.goto(`/verify?token=${encodeURIComponent(passCode!)}`);
  await expect(page.getByText("Valid pass — allow exit")).toBeVisible();
  await expect(page.getByText(passCode!)).toBeVisible();
  await page.getByRole("button", { name: "Record exit" }).click();
  // The verdict header is also a live region (KI-034), so target the
  // acknowledgement by its text instead of matching every role="status".
  await expect(page.getByRole("status").filter({ hasText: "Exit recorded." })).toBeVisible();
  await expect(page.getByText("Exited", { exact: true }).first()).toBeVisible();
});
