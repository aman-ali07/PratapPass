import { expect, test, type Page } from "@playwright/test";

/** Seeded local accounts (supabase/seed.sql — local demo data only). */
const STUDENT = { email: "aarav.demo@pratappass.test", password: "DemoPassw0rd!" };
const ADMIN = { email: "admin.demo@pratappass.test", password: "DemoPassw0rd!" };

/** Submit the form and wait until the session is live (header shows Sign out). */
async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

test("anonymous visitors are sent to sign-in with a return path", async ({ page }) => {
  await page.goto("/admin");

  await expect(page).toHaveURL(/\/login\?next=%2Fadmin$/);
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("a student lands on the student dashboard", async ({ page }) => {
  await signIn(page, STUDENT.email, STUDENT.password);

  await expect(page).toHaveURL(/\/student$/);
  await expect(page.getByRole("heading", { name: "My dashboard" })).toBeVisible();
});

test("an admin lands on the admin console, not the student portal", async ({ page }) => {
  await signIn(page, ADMIN.email, ADMIN.password);

  await expect(page).toHaveURL(/\/admin(\/departments)?$/);
  // `/admin` is the setup checklist (S-14); the console sections live under it.
  await expect(page.getByRole("heading", { name: "Setup" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeVisible();
});

test("bad credentials produce one generic error", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(STUDENT.email);
  await page.getByLabel("Password", { exact: true }).fill("definitely-not-the-password");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page.getByText("Email or password is incorrect.")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
  // KI-032: a failed submit keeps the typed email but never re-fills the
  // password, which the action deliberately drops from the snapshot.
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue(STUDENT.email);
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
});
