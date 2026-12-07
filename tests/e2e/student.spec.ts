import { expect, test, type Page } from "@playwright/test";

const STUDENT = { email: "aarav.demo@pratappass.test", password: "DemoPassw0rd!" };
const HOSTELLER = { email: "hosteller.demo@pratappass.test", password: "DemoPassw0rd!" };

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  // A live session renders the header's Sign out form; without this wait the
  // next goto can race the sign-in redirect and bounce back to /login.
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

/** `datetime-local` wants `YYYY-MM-DDTHH:mm` in the browser's zone. */
function localInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

test("a student can submit a gate-pass application", async ({ page }) => {
  await signIn(page, STUDENT.email, STUDENT.password);
  await page.goto("/student/apply");

  // "personal" is the no-document reason in the seeded rules; the default
  // ("medical") would require a file upload.
  await page.getByLabel("Reason", { exact: true }).click();
  await page.getByRole("option", { name: "Personal" }).click();

  const departure = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const expectedReturn = new Date(Date.now() + 30 * 60 * 60 * 1000);
  await page.getByLabel("Departure at").fill(localInputValue(departure));
  await page.getByLabel("Expected return").fill(localInputValue(expectedReturn));
  await page
    .getByLabel("Explanation")
    .fill("E2E flow: visiting family in Kanpur for a day and returning by evening.");

  await page.getByRole("button", { name: "Submit application" }).click();

  await expect(page).toHaveURL(/\/student\?submitted=/);
  // The dashboard has two live regions (the poll status and this banner), so
  // scope the assertion to the confirmation copy instead of bare role=status.
  await expect(page.getByRole("status").filter({ hasText: "Application received" })).toBeVisible();
});

test("a failed application keeps what the student typed", async ({ page }) => {
  // KI-032: React resets uncontrolled fields when the action resolves, so the
  // action must return the submitted values for each field's defaultValue.
  await signIn(page, STUDENT.email, STUDENT.password);
  await page.goto("/student/apply");

  await page.getByLabel("Reason", { exact: true }).click();
  await page.getByRole("option", { name: "Personal" }).click();

  const departure = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const expectedReturn = new Date(Date.now() + 30 * 60 * 60 * 1000);
  const departureValue = localInputValue(departure);
  const returnValue = localInputValue(expectedReturn);
  await page.getByLabel("Departure at").fill(departureValue);
  await page.getByLabel("Expected return").fill(returnValue);
  // Two characters is below the schema's three-character minimum, so the server
  // rejects the submission without needing a database fixture.
  await page.getByLabel("Explanation").fill("ok");

  await page.getByRole("button", { name: "Submit application" }).click();

  await expect(
    page.getByRole("alert").filter({ hasText: "Please fix the highlighted fields." }),
  ).toBeVisible();
  await expect(page.getByLabel("Explanation")).toHaveValue("ok");
  await expect(page.getByLabel("Departure at")).toHaveValue(departureValue);
  await expect(page.getByLabel("Expected return")).toHaveValue(returnValue);
});

test("a new student can register and lands on their dashboard", async ({ page }) => {
  // Unique per run: roll numbers and emails are unique across profiles.
  const suffix = `${Date.now()}`.slice(-8);
  const email = `e2e.${suffix}@pratappass.test`;
  const rollNumber = `E2E${suffix}`;

  await page.goto("/register");
  await page.getByLabel("Full name").fill("E2E Student");
  await page.getByLabel("Roll number").fill(rollNumber);
  await page.getByLabel("Residency").selectOption("day_scholar");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill("E2EPassw0rd!");
  await page.getByRole("button", { name: "Create student account" }).click();

  // Local auth has confirmations disabled, so registration yields a session.
  await expect(page).toHaveURL(/\/student$/);
  await expect(page.getByRole("heading", { name: "My dashboard" })).toBeVisible();
});

test("a hosteller cannot request a gate pass", async ({ page }) => {
  await signIn(page, HOSTELLER.email, HOSTELLER.password);

  await expect(page).toHaveURL(/\/student$/);
  await expect(
    page.getByText("Hosteller students cannot request gate passes"),
  ).toBeVisible();
  // The dashboard does not offer an application button the server would refuse.
  await expect(page.getByRole("link", { name: "New application" })).toHaveCount(0);

  await page.goto("/student/apply");
  await expect(
    page.getByText("Gate passes are not available for your account."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Submit application" })).toHaveCount(0);
});

test("a teacher can request a gate pass from the approver portal", async ({ page }) => {
  await signIn(page, "faculty.demo@pratappass.test", "DemoPassw0rd!");

  await expect(page).toHaveURL(/\/approver\/requests$/);
  await page.getByRole("link", { name: "Request a gate pass" }).click();
  await expect(page).toHaveURL(/\/student\/apply$/);
  await expect(page.getByRole("button", { name: "Submit application" })).toBeVisible();
});
