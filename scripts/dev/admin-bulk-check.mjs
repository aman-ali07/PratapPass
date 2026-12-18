// S-15 evidence: the admin user list pages without losing accounts, and a bulk
// department assignment is all-or-nothing, idempotent and audited per row.
// Run: node --env-file=.env.local scripts/dev/admin-bulk-check.mjs
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const admin = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const fail = (label, detail) => {
  console.error(`FAIL ${label}:`, detail ?? "");
  process.exit(1);
};
const check = (label, ok, detail) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
};

async function as(email) {
  const client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({
    email,
    password: "DemoPassw0rd!",
  });
  if (error) fail(`sign in ${email}`, error.message);
  return client;
}

const DEAN = "00000000-0000-0000-0000-000000000004"; // Dr. Demo HOD (non-admin)
const AARAV = "00000000-0000-0000-0000-000000000001";
const ISHA = "00000000-0000-0000-0000-000000000002";
const CSE = "00000000-0000-0000-0000-000000000101";
const ECE = "00000000-0000-0000-0000-000000000102";

async function setDepartment(userId, departmentId) {
  const { error } = await admin
    .from("profiles")
    .update({ department_id: departmentId })
    .eq("id", userId);
  if (error) fail(`set department ${userId}`, error.message);
}

// Arrange the legacy backlog this feature exists for: two students with no
// department. Restored to their seed departments at the end.
await setDepartment(AARAV, null);
await setDepartment(ISHA, null);

const adminClient = await as("admin.demo@pratappass.test");
const hod = await as("hod.demo@pratappass.test");

// 1. The unassigned filter finds exactly the backlog. Staff accounts legitimately
//    have no department (security, admin, warden), so the filter is scoped to
//    students here — which is how the bulk card uses it.
{
  const { data, error } = await adminClient.rpc("fn_admin_list_users", {
    p_role: "student",
    p_unassigned_department: true,
    p_limit: 100,
    p_offset: 0,
  });
  const rows = data ?? [];
  check("unassigned filter lists only department-less students", !error && rows.length === 2, error?.message ?? `${rows.length} rows`);
  check(
    "unassigned filter reports the true total",
    rows[0]?.total_count === 2,
    `total_count=${rows[0]?.total_count}`,
  );
}

// 2. Paging walks every row exactly once (the old hard-coded limit 100 hid the rest).
{
  const pageOne = await adminClient.rpc("fn_admin_list_users", { p_limit: 2, p_offset: 0 });
  const pageTwo = await adminClient.rpc("fn_admin_list_users", { p_limit: 2, p_offset: 2 });
  const first = pageOne.data ?? [];
  const second = pageTwo.data ?? [];
  const ids = new Set([...first, ...second].map((row) => row.id));
  check(
    "two pages of two return four distinct accounts",
    first.length === 2 && second.length === 2 && ids.size === 4,
    `page1=${first.length} page2=${second.length} distinct=${ids.size}`,
  );
  check(
    "total_count is the full filtered count, not the page size",
    first[0]?.total_count === second[0]?.total_count && first[0]?.total_count > 2,
    `total_count=${first[0]?.total_count}`,
  );
}

// 3. Only administrators may write.
{
  const { error } = await hod.rpc("fn_admin_bulk_assign_department", {
    p_user_ids: [AARAV],
    p_department_id: CSE,
  });
  check(
    "a non-admin is refused",
    Boolean(error?.message.includes("Only administrators")),
    error?.message,
  );
}

// 4. A valid batch assigns and reports the number of changed rows.
{
  const { data, error } = await adminClient.rpc("fn_admin_bulk_assign_department", {
    p_user_ids: [AARAV],
    p_department_id: CSE,
  });
  check("one student is assigned", !error && data === 1, error?.message ?? `changed=${data}`);
  const { data: row } = await admin
    .from("profiles")
    .select("department_id")
    .eq("id", AARAV)
    .single();
  check("the department stuck", row?.department_id === CSE, row?.department_id);
}

// 5. Re-running the same batch is a no-op, which makes a retry safe.
{
  const { data, error } = await adminClient.rpc("fn_admin_bulk_assign_department", {
    p_user_ids: [AARAV],
    p_department_id: CSE,
  });
  check("re-running changes nothing", !error && data === 0, error?.message ?? `changed=${data}`);
}

// 6. Each changed row got its own audit entry naming the bulk source.
{
  const { data, error } = await admin
    .from("audit_logs")
    .select("entity_id, metadata")
    .eq("action", "admin.department_assigned")
    .eq("entity_id", AARAV)
    .order("created_at", { ascending: false })
    .limit(1);
  check(
    "the change is audited as a bulk assignment",
    !error && data?.length === 1 && data[0].metadata?.source === "bulk" && data[0].metadata?.department_id === CSE,
    error?.message ?? JSON.stringify(data?.[0]?.metadata),
  );
}

// 7. A mixed selection aborts the whole batch; nothing is partially applied.
{
  const { error } = await adminClient.rpc("fn_admin_bulk_assign_department", {
    p_user_ids: [ISHA, DEAN],
    p_department_id: CSE,
  });
  check(
    "a staff account in the batch is refused",
    Boolean(error?.message.includes("students only")),
    error?.message,
  );
  const { data: isha } = await admin
    .from("profiles")
    .select("department_id")
    .eq("id", ISHA)
    .single();
  check("the student in the refused batch is untouched", isha?.department_id === null, String(isha?.department_id));
}

// 8. A stale id aborts rather than silently skipping that student.
{
  const ghost = crypto.randomUUID();
  const { error } = await adminClient.rpc("fn_admin_bulk_assign_department", {
    p_user_ids: [ISHA, ghost],
    p_department_id: CSE,
  });
  check(
    "a stale id aborts the batch",
    Boolean(error?.message.includes("no longer exist")),
    error?.message,
  );
  const { data: isha } = await admin
    .from("profiles")
    .select("department_id")
    .eq("id", ISHA)
    .single();
  check("no partial write happened", isha?.department_id === null, String(isha?.department_id));
}

// 9. An empty selection and a missing department are refused with readable copy.
{
  const empty = await adminClient.rpc("fn_admin_bulk_assign_department", {
    p_user_ids: [],
    p_department_id: CSE,
  });
  check(
    "an empty batch is refused",
    Boolean(empty.error?.message.includes("at least one student")),
    empty.error?.message,
  );
  const badDept = await adminClient.rpc("fn_admin_bulk_assign_department", {
    p_user_ids: [ISHA],
    p_department_id: crypto.randomUUID(),
  });
  check(
    "an unknown department is refused",
    Boolean(badDept.error?.message.includes("Department not found")),
    badDept.error?.message,
  );
}

// 10. The second backlog row can then be assigned; the backlog is empty.
{
  const { data, error } = await adminClient.rpc("fn_admin_bulk_assign_department", {
    p_user_ids: [ISHA],
    p_department_id: CSE,
  });
  check("the second student is assigned", !error && data === 1, error?.message ?? `changed=${data}`);
  const { data: rows } = await adminClient.rpc("fn_admin_list_users", {
    p_role: "student",
    p_unassigned_department: true,
    p_limit: 100,
  });
  check("the unassigned student backlog is now empty", (rows ?? []).length === 0, `${(rows ?? []).length} rows`);
}

// Restore the seed state so later suites see the accounts they expect.
await setDepartment(AARAV, CSE);
await setDepartment(ISHA, ECE);
