import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  ACCOUNTS,
  clearRateLimits,
  signIn,
  signOut,
  uniqueSuffix,
} from "./fixtures";

/**
 * Administrator journeys. The admin console is the only place where
 * configuration (departments, rules, accounts) is written, so these flows are
 * deliberately stateful: they create a department/rule/account, prove the
 * change survives a reload, and (where the domain allows) remove it again.
 * Accounts are never deleted (KI-015), so the provisioned officer stays behind
 * with a unique email; departments and rules are cleaned up.
 */
test.beforeEach(() => {
  clearRateLimits();
});

/** Submit the sign-in form and wait for the refusal instead of a session. */
async function signInExpectingError(
  page: Page,
  email: string,
  password: string,
  message: string,
) {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
}

/**
 * Activate a destructive control from the keyboard. The Next.js dev-tools badge
 * floats over the bottom-left corner in development and swallows pointer events
 * aimed at buttons there; keyboard activation is the same user path React
 * listens for and is not affected by the overlay.
 */
async function activateButton(button: Locator) {
  await button.scrollIntoViewIfNeeded();
  await button.focus();
  await button.press("Enter");
}

/** An IST-ish calendar date `days` from today, as the audit form expects. */
function dateFromToday(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

test("a department is created, renamed, blocked from deletion while a rule references it, then deleted", async ({
  page,
}) => {
  test.setTimeout(420_000);

  const suffix = uniqueSuffix();
  const name = `E2E Robotics ${suffix}`;
  const renamed = `E2E Robotics ${suffix} (renamed)`;
  const code = `R${suffix}`;

  await signIn(page, ACCOUNTS.admin.email);
  await page.goto("/admin/departments");
  await expect(page.getByRole("heading", { name: "Departments" })).toBeVisible();

  // 1) Create. The success banner stays on the page and the row appears.
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Code").fill(code);
  await page.getByRole("button", { name: "Add department" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Department added." })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: name })).toContainText(code);

  // 2) Persistence: a hard reload reads the row back from Postgres.
  await page.reload();
  await expect(page.getByRole("row").filter({ hasText: name })).toContainText(code);

  // 3) Rename on the detail page. The id comes from the link itself: reading
  //    `page.url()` right after the click races the client-side navigation and
  //    can capture the list URL instead of the detail URL.
  const editLink = page
    .getByRole("row")
    .filter({ hasText: name })
    .getByRole("link", { name: "Edit" });
  const departmentId = (await editLink.getAttribute("href"))?.split("/").pop();
  expect(departmentId, "edit link must carry the department id").toBeTruthy();
  await editLink.click();
  await expect(page).toHaveURL(new RegExp(`/admin/departments/${departmentId}$`));
  await expect(page.getByRole("heading", { name })).toBeVisible();

  await page.getByLabel("Name").fill(renamed);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Department updated." })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: renamed })).toBeVisible();

  // 4) A department override makes the department referenceable, so the delete
  //    guard must refuse with the exact reference counts.
  await page.goto("/admin/rules");
  await page.getByLabel("Department").click();
  await page.getByRole("option", { name: `${renamed} (${code})` }).click();
  await page.getByLabel("Request type").click();
  await page.getByRole("option", { name: "Personal", exact: true }).click();
  await page.getByLabel("Pass validity (hours)").fill("10");
  await page.getByRole("button", { name: "Add rule" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Rule added." })).toBeVisible();
  const overrideRow = page
    .getByRole("row")
    .filter({ hasText: code })
    .filter({ hasText: "Personal" });
  await expect(overrideRow).toContainText("Faculty → HOD");

  await page.goto(`/admin/departments/${departmentId}`);
  await activateButton(page.getByRole("button", { name: `Delete ${renamed}` }));
  await activateButton(page.getByRole("button", { name: `Yes, delete ${renamed}` }));
  // The refusal is raised by `fn_admin_delete_department` in ~25ms; the wait is
  // for the local dev server to finish re-rendering after the action, which can
  // stall for over a minute on a cold Turbopack compile.
  await expect(
    page.getByRole("alert").filter({ hasText: "Department is still referenced" }),
  ).toBeVisible({ timeout: 240_000 });

  // 5) Remove the override (two-step confirm) so the department is free.
  await page.goto("/admin/rules");
  await page
    .getByRole("row")
    .filter({ hasText: code })
    .filter({ hasText: "Personal" })
    .getByRole("link", { name: "Edit" })
    .click();
  // The override detail route is cold on the first hit; let it render before
  // looking for its delete control.
  await expect(page.getByRole("heading", { name: `Personal · ${renamed}` })).toBeVisible({
    timeout: 240_000,
  });
  await activateButton(page.getByRole("button", { name: `Delete Personal (${code})` }));
  await activateButton(page.getByRole("button", { name: `Yes, delete Personal (${code})` }));
  await expect(page).toHaveURL(/\/admin\/rules\?notice=deleted$/, { timeout: 240_000 });
  await expect(
    page.getByRole("status").filter({ hasText: "Department override deleted" }),
  ).toBeVisible();

  // 6) Delete the department and prove the removal persisted.
  await page.goto(`/admin/departments/${departmentId}`);
  await activateButton(page.getByRole("button", { name: `Delete ${renamed}` }));
  await activateButton(page.getByRole("button", { name: `Yes, delete ${renamed}` }));
  await expect(page).toHaveURL(/\/admin\/departments\?notice=deleted$/, { timeout: 240_000 });
  await expect(page.getByRole("status").filter({ hasText: "Department deleted." })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: renamed })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("row").filter({ hasText: renamed })).toHaveCount(0);
});

test("an admin provisioned account signs in; reset revokes the old password and deactivation blocks sign-in", async ({
  page,
}) => {
  test.setTimeout(420_000);

  const suffix = uniqueSuffix();
  const email = `e2e.staff.${suffix}@pratappass.test`;
  const fullName = `E2E Gate Officer ${suffix}`;

  await signIn(page, ACCOUNTS.admin.email);
  await page.goto("/admin/users");
  await expect(page.getByRole("heading", { name: "Users" })).toBeVisible();

  // 1) Search reaches a seeded account, a miss is explained, and Clear resets.
  await page.getByLabel("Search users").fill("faculty.demo@pratappass.test");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/\/admin\/users\?q=faculty\.demo/);
  await expect(
    page.getByRole("row").filter({ hasText: "faculty.demo@pratappass.test" }),
  ).toBeVisible();

  await page.getByLabel("Search users").fill(`nobody-${suffix}`);
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText("No users match this search.")).toBeVisible();

  await page.getByRole("link", { name: "Clear" }).click();
  await expect(page).toHaveURL(/\/admin\/users$/);

  // 2) The role filter is server-side and reflected in the tab state.
  await page.getByRole("link", { name: "Security", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/users\?role=security$/);
  await expect(page.getByRole("link", { name: "Security", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  const securityRows = page.locator("tbody tr");
  await expect(securityRows.first()).toBeVisible();
  for (const text of await securityRows.allInnerTexts()) {
    expect(text).toContain("Security");
  }
  await page.getByRole("link", { name: "Clear" }).click();

  // 3) Provision a security officer; the one-time password is shown once.
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Full name").fill(fullName);
  await page.getByLabel("Role").click();
  await page.getByRole("option", { name: "Security", exact: true }).click();
  await page.getByLabel("Designation").fill("E2E Gate Officer");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: `Account created for ${email}` }),
  ).toBeVisible();
  await expect(page.getByText(`One-time password for ${email}`)).toBeVisible();
  // The panel prints the secret in a <code> right after its heading.
  const initialPassword = (
    await page.getByText(`One-time password for ${email}`).locator("xpath=following::code[1]").innerText()
  ).trim();
  expect(initialPassword.length, "a generated password must be displayed").toBeGreaterThan(8);

  // The new account is searchable by its own address.
  await page.getByLabel("Search users").fill(email);
  await page.getByRole("button", { name: "Search" }).click();
  const userRow = page.getByRole("row").filter({ hasText: email });
  await expect(userRow).toContainText(fullName);
  const userHref = await userRow.getByRole("link", { name: "Edit" }).getAttribute("href");
  expect(userHref, "the new account must be editable by id").toBeTruthy();

  // 4) The generated credential really works and lands on the staff portal.
  await signOut(page);
  await signIn(page, email, initialPassword);
  await expect(page).toHaveURL(/\/verify$/);
  await expect(page.getByRole("heading", { name: "Verify gate pass" })).toBeVisible();

  // 4b) The admin edits the staff profile. There is no self-service profile
  // page: a staff member's name/designation/department is an admin-managed
  // record, so "update my profile" means this form, and it must persist.
  await signOut(page);
  await signIn(page, ACCOUNTS.admin.email);
  await page.goto(userHref as string);
  await page.getByLabel("Full name").fill(`${fullName} (updated)`);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "User updated." })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Full name")).toHaveValue(`${fullName} (updated)`);

  // 5) Reset the password; the old one must be refused, the new one accepted.
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: `Password reset for ${email}` }),
  ).toBeVisible();
  const rotatedPassword = (
    await page.getByText(`One-time password for ${email}`).locator("xpath=following::code[1]").innerText()
  ).trim();
  expect(rotatedPassword.length).toBeGreaterThan(8);
  expect(rotatedPassword).not.toBe(initialPassword);

  await signOut(page);
  await signInExpectingError(page, email, initialPassword, "Email or password is incorrect.");
  await signIn(page, email, rotatedPassword);
  await expect(page).toHaveURL(/\/verify$/);

  // 6) Deactivation blocks sign-in without deleting the account.
  await signOut(page);
  await signIn(page, ACCOUNTS.admin.email);
  await page.goto(userHref as string);
  await page.getByRole("button", { name: "Deactivate account" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Account deactivated" }),
  ).toBeVisible();

  await signOut(page);
  await signInExpectingError(
    page,
    email,
    rotatedPassword,
    "This account has been deactivated",
  );

  // 7) Reactivation restores the same credential.
  await signIn(page, ACCOUNTS.admin.email);
  await page.goto(userHref as string);
  await page.getByRole("button", { name: "Activate account" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Account activated" }),
  ).toBeVisible();

  await signOut(page);
  await signIn(page, email, rotatedPassword);
  await expect(page).toHaveURL(/\/verify$/);
});

test("a rule edit round-trips, is audited, and the analytics/document consoles render real data", async ({
  page,
}) => {
  test.setTimeout(480_000);

  await signIn(page, ACCOUNTS.admin.email);
  await page.goto("/admin/rules");
  await expect(page.getByRole("heading", { name: "Approval rules" })).toBeVisible();

  // 1) The seeded CSE override starts at 12h; change it, prove persistence,
  //    then restore the seed value so other journeys see the same rules.
  const cseOverride = page
    .getByRole("row")
    .filter({ hasText: "CSE" })
    .filter({ hasText: "Personal" });
  await expect(cseOverride).toContainText("12 h");
  await cseOverride.getByRole("link", { name: "Edit" }).click();
  await expect(
    page.getByRole("heading", { name: "Personal · Computer Science & Engineering (CSE)" }),
  ).toBeVisible();

  const validity = page.getByLabel("Pass validity (hours)");
  await validity.fill("9");
  await expect(validity).toHaveValue("9");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Rule updated." })).toBeVisible();
  // The action re-renders the detail page; a hard reload proves the value is
  // stored, not just held in the form's local state.
  await page.reload();
  await expect(validity).toHaveValue("9");

  await page.goto("/admin/rules");
  const editedOverride = page
    .getByRole("row")
    .filter({ hasText: "CSE" })
    .filter({ hasText: "Personal" });
  await expect(editedOverride).toContainText("9 h");
  await editedOverride.getByRole("link", { name: "Edit" }).click();
  // Wait for the edit route to commit before typing: a value typed into the
  // previous document is lost when the streamed form replaces it.
  await expect(
    page.getByRole("heading", { name: "Personal · Computer Science & Engineering (CSE)" }),
  ).toBeVisible();
  await expect(validity).toHaveValue("9");

  await validity.fill("12");
  await expect(validity).toHaveValue("12");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Rule updated." })).toBeVisible();
  await page.reload();
  await expect(validity).toHaveValue("12");
  await page.goto("/admin/rules");
  await expect(
    page.getByRole("row").filter({ hasText: "CSE" }).filter({ hasText: "Personal" }),
  ).toContainText("12 h");

  // 2) A global default has no delete control — every reason keeps a fallback.
  await page
    .getByRole("row")
    .filter({ hasText: "Personal" })
    .filter({ hasText: "HOD only" })
    .getByRole("link", { name: "Edit" })
    .click();
  await expect(page.getByRole("heading", { name: "Personal · Global default" })).toBeVisible();
  await expect(page.getByText("Global defaults cannot be deleted")).toBeVisible();
  await expect(page.getByRole("button", { name: /Delete/ })).toHaveCount(0);

  // 3) The audit log is filterable by action prefix and shows this mutation.
  await page.goto("/admin/audit");
  await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();
  await page.getByLabel("Action prefix").fill("admin.rule");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/action=admin\.rule/);
  const newestEntry = page.locator("tbody tr").first();
  await expect(newestEntry).toContainText("admin.rule_updated");
  await expect(newestEntry).toContainText("Admin Demo");

  // 4) A reversed date range is rejected with an explanation, not silently.
  await page.goto("/admin/audit");
  await page.getByLabel("From (IST)").fill(dateFromToday(30));
  await page.getByLabel("To (IST)").fill(dateFromToday(-30));
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "The start date is after the end date — the date filter was ignored." }),
  ).toBeVisible();

  // 5) Analytics and the retention console render their real cards.
  await page.goto("/admin/analytics");
  await expect(page.getByRole("heading", { name: "Analytics" })).toBeVisible();
  await expect(page.getByText("Total requests")).toBeVisible();
  await expect(page.getByText("By request type")).toBeVisible();
  await expect(page.getByText("By department")).toBeVisible();

  await page.goto("/admin/documents");
  await expect(page.getByRole("heading", { name: "Medical documents" })).toBeVisible();
  await expect(page.getByText(/Documents are kept for 365 days/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Nothing to purge|Purge \d+ documents?/ }),
  ).toBeVisible();
});

test("the user list pages, filters by department, and offers bulk assignment only for students (S-15)", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await signIn(page, ACCOUNTS.admin.email);

  // 1) Paging is always stated, even when there is only one page, so nobody has
  //    to guess whether the list is complete.
  await page.goto("/admin/users");
  await expect(page.getByRole("navigation", { name: "User pagination" })).toContainText(
    /Page 1 of \d+/,
  );

  // 2) The unassigned-department filter is real URL state: with the 800+
  //    accounts that predate required departments, this is how the backlog is
  //    found rather than paged through by hand.
  await page.goto("/admin/users?dept=none&role=student");
  await expect(page.getByLabel("Filter by department")).toHaveValue("none");
  await expect(page.getByRole("link", { name: "Student", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByText("All users", { exact: true })).toBeVisible();

  // 3) Bulk assignment is students-only, so the card follows the Student tab.
  await expect(page.getByText("Assign a department in bulk", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Security", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/users\?role=security&dept=none$/);
  await expect(page.getByText("Assign a department in bulk", { exact: true })).toHaveCount(0);
});

test("the admin console is closed to other roles, including deep admin URLs", async ({ page }) => {
  test.setTimeout(240_000);

  // Anonymous: the middleware keeps the requested path for the post-login bounce.
  await page.goto("/admin/analytics");
  await expect(page).toHaveURL(/\/login\?next=%2Fadmin%2Fanalytics$/);

  // Faculty: back to the approver queue, with no console copy rendered.
  await signIn(page, ACCOUNTS.faculty.email);
  await page.goto("/admin/audit");
  await expect(page).toHaveURL(/\/approver\/requests$/);
  expect(await page.content()).not.toContain("Provision student and staff accounts");

  // Security: back to the gate console.
  await signOut(page);
  await signIn(page, ACCOUNTS.security.email);
  await page.goto("/admin/documents");
  await expect(page).toHaveURL(/\/verify$/);

  // Admin: /admin is the setup checklist (S-14) and lists every console section.
  await signOut(page);
  await signIn(page, ACCOUNTS.admin.email);
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Setup" })).toBeVisible();
  // exact: true — "Manage departments" also contains the word "Departments".
  await expect(page.getByRole("link", { name: "Departments", exact: true })).toBeVisible();
});
