import { expect, test, type Page } from "@playwright/test";

/**
 * Authorization at the HTTP boundary, with a real session.
 *
 * `tests/authorization-matrix.test.ts` proves the database is the authority;
 * `tests/api-contract.spec.ts` proves anonymous routing. This spec closes the
 * remaining seam: a signed-in browser asking for another user's record, another
 * role's endpoint, or the admin console directly by URL. `page.request` reuses
 * the browser's cookie jar, so every call below carries a genuine Supabase
 * session — nothing is mocked and no role hint is sent by the client.
 *
 * Page routes are exercised with `page.goto` (a real navigation, which is what
 * a user or attacker actually performs); `page.request` is used only for the
 * route handlers under `/api`.
 */

/**
 * This spec drives more distinct routes than the per-role flow specs, so on a
 * cold dev server it pays several Turbopack compiles (60-90s each observed on
 * this filesystem). Raise the budget rather than let a compile look like an
 * authorization failure; a warm server finishes well inside the defaults.
 */
test.describe.configure({ timeout: 600_000 });
test.use({ navigationTimeout: 180_000, actionTimeout: 60_000 });

const DEMO_PASSWORD = "DemoPassw0rd!";
const STUDENT_A = { email: "aarav.demo@pratappass.test", home: "/student" };
const STUDENT_B = { email: "isha.demo@pratappass.test", home: "/student" };
const FACULTY = { email: "faculty.demo@pratappass.test", home: "/approver/requests" };
const SECURITY = { email: "security.demo@pratappass.test", home: "/verify" };
const ADMIN = { email: "admin.demo@pratappass.test", home: "/admin" };

// Seeded CSE rows owned by student A. Student B is in ECE, so every one of
// these is a legitimate cross-tenant read attempt, not a missing record.
const CSE_APPLICATION = "00000000-0000-0000-0000-000000002001";
const CSE_DOCUMENT = "881479c4-978c-49b4-870b-0250d56a817d";
const CSE_PASS = "00000000-0000-0000-0000-000000002103";
const CSE_PASS_CODE = "MPGI-100F0A";
// Student B's ECE application: a foreign-department row for the CSE faculty
// member below, so reading it is a cross-tenant attempt, not a missing record.
const ECE_APPLICATION = "00000000-0000-0000-0000-000000002002";

/** Console body text that only the admin page renders — proves no data leak. */
const ADMIN_ONLY_COPY = "Provision student and staff accounts";

/**
 * Authorized reads of the seeded document stop at the storage boundary: the
 * seed ships metadata without the uploaded object, so signing returns 500
 * while the response is still distinct from the 404 an unauthorized caller
 * gets. Asserting the distinction (not the byte fetch) keeps the negative
 * cases meaningful without mocking storage.
 */
const DOCUMENT_AUTHORIZED = [307, 500];

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page).not.toHaveURL(/\/login/);
}

async function signOut(page: Page) {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
}

test("an anonymous caller is refused by every protected route handler and the console", async ({
  page,
}) => {
  const api = page.request;

  expect((await api.get(`/api/documents/${CSE_DOCUMENT}`)).status()).toBe(401);
  expect((await api.get(`/api/passes/${CSE_PASS}/qr`)).status()).toBe(401);

  const gate = await api.post("/api/gate/record", {
    data: { token: CSE_PASS_CODE, event: "exit" },
  });
  expect(gate.status()).toBe(401);

  // The middleware bounce is the page-level equivalent: a direct URL does not
  // render the console shell.
  const response = await page.goto("/admin/users");
  expect(response?.status()).toBeLessThan(400);
  await expect(page).toHaveURL(/\/login/);
});

test("student A reaches their own record but not the gate or admin surfaces", async ({
  page,
}) => {
  await signIn(page, STUDENT_A.email);
  const api = page.request;

  // Positive control: the same handler that refuses everyone else serves the
  // owner. This keeps the negative assertions below from passing vacuously.
  expect((await api.get(`/api/passes/${CSE_PASS}/qr`)).status()).toBe(200);

  const ownDocument = await api.get(`/api/documents/${CSE_DOCUMENT}`, {
    maxRedirects: 0,
  });
  expect(DOCUMENT_AUTHORIZED).toContain(ownDocument.status());
  // Only the 307 hands out a URL, so only the 307 must be uncacheable.
  if (ownDocument.status() === 307) {
    expect(ownDocument.headers()["cache-control"]).toContain("no-store");
  }

  const gate = await api.post("/api/gate/record", {
    data: { token: CSE_PASS_CODE, event: "exit" },
  });
  expect(gate.status()).toBe(403);

  // A direct URL to the admin console bounces to the caller's own portal.
  await page.goto("/admin/users");
  await expect(page).toHaveURL(/\/student/);
  expect(await page.content()).not.toContain(ADMIN_ONLY_COPY);
});

test("student B cannot read student A's document, application, or pass by id", async ({
  page,
}) => {
  await signIn(page, STUDENT_B.email);
  const api = page.request;

  // Changing only the record id must not widen the caller's scope.
  expect(
    (await api.get(`/api/documents/${CSE_DOCUMENT}`)).status(),
  ).toBe(404);
  expect((await api.get(`/api/passes/${CSE_PASS}/qr`)).status()).toBe(404);

  // The same ids through the page routes render the not-found page rather than
  // a "forbidden" screen. In dev the status is already committed as 200 by the
  // time the server component throws (Next streams the shell first), so the
  // rendered not-found UI is the observable guarantee here; production sends
  // the 404 status.
  await page.goto(`/student/requests/${CSE_APPLICATION}`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await page.goto(`/student/passes/${CSE_PASS}`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();

  await page.goto("/admin/users");
  await expect(page).toHaveURL(/\/student/);

  // Even the raw handler response carries no admin content.
  const raw = await api.get("/admin/users");
  expect(await raw.text()).not.toContain(ADMIN_ONLY_COPY);
});

test("faculty keeps the approver portal, never the console, and reads no foreign case", async ({
  page,
}) => {
  await signIn(page, FACULTY.email);

  const gate = await page.request.post("/api/gate/record", {
    data: { token: CSE_PASS_CODE, event: "exit" },
  });
  expect(gate.status()).toBe(403);

  await page.goto("/admin/users");
  await expect(page).toHaveURL(/\/approver\/requests/);

  // T-25 lets faculty and HOD file their own requests, so `/student` now renders
  // their own (empty) applicant dashboard instead of bouncing them away. What
  // must not happen is another department's case appearing under it.
  await page.goto("/student");
  await expect(page.getByRole("heading", { name: "My dashboard" })).toBeVisible();
  expect(await page.content()).not.toContain(ADMIN_ONLY_COPY);

  // Staff eligibility is a real grant (`private.eligibility_of` → eligible), so
  // the form renders rather than the residency refusal panel, and the list pages
  // open on the caller's own rows.
  await page.goto("/student/apply");
  await expect(page.getByRole("heading", { name: "New gate-pass application" })).toBeVisible();
  await expect(
    page.getByText("Gate passes are not available for your account."),
  ).toHaveCount(0);
  await page.goto("/student/passes");
  await expect(page.getByRole("heading", { name: "My passes" })).toBeVisible();

  // The boundary is RLS row scope, not the `/student` prefix: a foreign-
  // department case is absent (404), while a CSE case a faculty member may read
  // as an approver still renders here. Pinning both halves keeps the surface
  // caveat in ROLE_PERMISSION_MATRIX §10.6 honest instead of silent.
  await page.goto(`/student/requests/${ECE_APPLICATION}`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await page.goto(`/student/requests/${CSE_APPLICATION}`);
  await expect(page.getByRole("heading", { name: "Medical gate pass" })).toBeVisible();
});

test("security has no case-file or console access; admin keeps both", async ({
  page,
}) => {
  await signIn(page, SECURITY.email);

  // Security may record gate events but may not browse the underlying file.
  expect(
    (await page.request.get(`/api/documents/${CSE_DOCUMENT}`)).status(),
  ).toBe(404);

  await page.goto("/admin/users");
  await expect(page).toHaveURL(/\/verify/);

  // Authorized path: an unknown code is classified, not refused.
  const gate = await page.request.post("/api/gate/record", {
    data: { token: "MPGI-000000", event: "exit" },
  });
  expect(gate.status()).toBe(200);
  expect((await gate.json()).result).toBe("invalid_token");

  await signOut(page);
  await signIn(page, ADMIN.email);

  const consoleAsAdmin = await page.goto("/admin/users");
  expect(consoleAsAdmin?.status()).toBe(200);
  await expect(page).toHaveURL(/\/admin\/users/);
  expect(await page.content()).toContain(ADMIN_ONLY_COPY);

  const documentAsAdmin = await page.request.get(
    `/api/documents/${CSE_DOCUMENT}`,
    { maxRedirects: 0 },
  );
  expect(DOCUMENT_AUTHORIZED).toContain(documentAsAdmin.status());
});
