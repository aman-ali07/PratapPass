// S-02 evidence: hosteller requests reach the warden (or the HOD) instead of
// the department chain, and RLS keeps a warden inside hosteller work.
// Run: node --env-file=.env.local scripts/dev/warden-check.mjs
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
const iso = (hours) => new Date(Date.now() + hours * 3600_000).toISOString();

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

// 1. The seed ships a warden, but an already-running local DB predates it.
const WARDEN_EMAIL = "warden.demo@pratappass.test";
{
  const { data: existing } = await admin
    .from("profiles")
    .select("id, role")
    .eq("full_name", "Warden Demo")
    .maybeSingle();
  if (!existing) {
    const { error } = await admin.auth.admin.createUser({
      email: WARDEN_EMAIL,
      password: "DemoPassw0rd!",
      email_confirm: true,
      user_metadata: { full_name: "Warden Demo" },
    });
    if (error) fail("provision warden", error.message);
  }
  const { error: promoteError } = await admin
    .from("profiles")
    .update({ role: "warden", designation: "Hostel Warden", department_id: null })
    .eq("full_name", "Warden Demo");
  if (promoteError) fail("promote warden", promoteError.message);
}

const hosteller = await as("hosteller.demo@pratappass.test");
const warden = await as(WARDEN_EMAIL);
const hod = await as("hod.demo@pratappass.test");
const faculty = await as("faculty.demo@pratappass.test");
const dayScholar = await as("aarav.demo@pratappass.test");

async function submit(client, explanation, docs = []) {
  const id = crypto.randomUUID();
  const { error } = await client.rpc("fn_submit_application", {
    p_reason: "personal",
    p_departure_at: iso(4),
    p_expected_return_at: iso(8),
    p_explanation: explanation,
    p_docs: docs,
    p_application_id: id,
  });
  if (error) fail("submit", error.message);
  return id;
}

async function stepsOf(applicationId) {
  const { data, error } = await admin
    .from("approval_steps")
    .select("step_order, approver_role, status")
    .eq("application_id", applicationId)
    .order("step_order");
  if (error) fail("read steps", error.message);
  return data;
}

// 2. A hosteller submits: one warden step, no faculty/HOD chain.
const hostelApp = await submit(hosteller, "S-02 warden chain — hosteller request");
const hostellerSteps = await stepsOf(hostelApp);
check(
  "hosteller chain is exactly one warden step",
  hostellerSteps.length === 1 && hostellerSteps[0].approver_role === "warden",
  JSON.stringify(hostellerSteps),
);

// 3. The warden sees the application and the applicant through RLS.
{
  const { data: visible, error } = await warden
    .from("gate_pass_applications")
    .select("id, student:profiles(full_name, roll_number)")
    .eq("id", hostelApp)
    .maybeSingle();
  check("warden sees the hosteller application", !error && visible?.id === hostelApp, error?.message);
  const { data: profile } = await warden
    .from("profiles")
    .select("full_name")
    .eq("id", "00000000-0000-0000-0000-000000000007")
    .maybeSingle();
  check("warden sees the hosteller's name", profile?.full_name === "Ravi Hosteller");
}

// 4. A day-scholar application stays outside the warden's scope.
const dayApp = await submit(dayScholar, "S-02 warden chain — day scholar stays in department");
{
  const daySteps = await stepsOf(dayApp);
  check(
    "day scholar keeps the department chain",
    daySteps.every((step) => step.approver_role !== "warden") && daySteps.length > 0,
    JSON.stringify(daySteps),
  );
  const { data: hidden } = await warden
    .from("gate_pass_applications")
    .select("id")
    .eq("id", dayApp)
    .maybeSingle();
  check("warden cannot see the day-scholar application", hidden === null);
}

// 5. Faculty may not decide a warden step; HODs may.
{
  const { error } = await faculty.rpc("fn_decide_application", {
    p_application_id: hostelApp,
    p_action: "approve",
  });
  check(
    "faculty is refused on a warden step",
    Boolean(error?.message.includes("warden or the HOD")),
    error?.message,
  );
}

// 6. A second hosteller request is decided by the HOD (either approval is enough).
const hodApp = await submit(hosteller, "S-02 warden chain — HOD decides this one");
{
  const { error } = await hod.rpc("fn_decide_application", {
    p_application_id: hodApp,
    p_action: "approve",
  });
  check("HOD can decide a warden step", !error, error?.message);
  const { data: app } = await admin
    .from("gate_pass_applications")
    .select("status")
    .eq("id", hodApp)
    .single();
  check("HOD approval completes the request", app?.status === "approved", app?.status);
}

// 7. The warden's own approval completes the first request and issues the pass.
{
  const { error } = await warden.rpc("fn_decide_application", {
    p_application_id: hostelApp,
    p_action: "approve",
    p_remarks: "Approved — back before curfew.",
  });
  check("warden can decide the warden step", !error, error?.message);
  const { data: app } = await admin
    .from("gate_pass_applications")
    .select("status")
    .eq("id", hostelApp)
    .single();
  check("warden approval completes the request", app?.status === "approved", app?.status);
  const { data: pass } = await admin
    .from("gate_passes")
    .select("id, pass_code, revoked_at")
    .eq("application_id", hostelApp)
    .maybeSingle();
  check(
    "a gate pass was issued",
    Boolean(pass?.id) && pass?.revoked_at === null,
    pass ? JSON.stringify(pass) : "no pass row",
  );
}

// 8. A medical hosteller request: the warden can read the document metadata.
{
  const docPath = `${crypto.randomUUID()}/report.pdf`;
  const appId = crypto.randomUUID();
  const pdf = new TextEncoder().encode("%PDF-1.4\n%%EOF\n");
  {
    const { error } = await admin.storage
      .from("medical-documents")
      .upload(docPath, pdf, { contentType: "application/pdf", upsert: false });
    if (error) fail("upload document", error.message);
  }
  const { error } = await hosteller.rpc("fn_submit_application", {
    p_reason: "medical",
    p_departure_at: iso(6),
    p_expected_return_at: iso(12),
    p_explanation: "S-02 warden chain — medical document visibility",
    p_docs: [
      {
        storage_path: docPath,
        content_type: "application/pdf",
        label: "Warden visibility doc",
        byte_size: pdf.length,
      },
    ],
    p_application_id: appId,
  });
  if (error) fail("submit medical", error.message);
  const { data: docs, error: docError } = await warden
    .from("medical_documents")
    .select("id, label, application_id")
    .eq("application_id", appId);
  check(
    "warden sees the hosteller's document metadata",
    !docError && docs?.length === 1,
    docError?.message,
  );
  const { data: dayDocs } = await warden
    .from("medical_documents")
    .select("id")
    .eq("application_id", "00000000-0000-0000-0000-000000002001");
  check("warden cannot see a day-scholar's document", (dayDocs ?? []).length === 0);
}

// 9. An emergency hosteller request keeps the expedited HOD step.
{
  const appId = crypto.randomUUID();
  const { error } = await hosteller.rpc("fn_submit_application", {
    p_reason: "emergency",
    p_departure_at: iso(1),
    p_expected_return_at: iso(3),
    p_explanation: "S-02 warden chain — emergency stays with the HOD",
    p_application_id: appId,
  });
  if (error) fail("submit emergency", error.message);
  const steps = await stepsOf(appId);
  check(
    "emergency hosteller chain is the HOD step",
    steps.length === 1 && steps[0].approver_role === "hod",
    JSON.stringify(steps),
  );
}
