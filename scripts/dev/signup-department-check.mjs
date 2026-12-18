// S-01 evidence: signup carries the chosen department into profiles via the
// anonymous public path, and tampered/absent metadata fails closed to NULL.
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const admin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const { data: departments, error: de } = await anon.rpc("fn_public_departments");
console.log(
  "anon fn_public_departments:",
  de ? `ERROR ${de.message}` : departments.map((d) => `${d.code}:${d.name}`).join(" | "),
);

const cases = [
  ["valid", "00000000-0000-0000-0000-000000000101"],
  ["bogus", "00000000-0000-0000-0000-0000000009ff"],
  ["absent", undefined],
];

for (const [tag, departmentId] of cases) {
  const stamp = `${Date.now()}`.slice(-6);
  const email = `ux040.${tag}.${stamp}@pratappass.test`;
  const metadata = { full_name: `UX 040 ${tag}`, roll_number: `UX040${tag.toUpperCase()}${stamp}` };
  if (departmentId) metadata.department_id = departmentId;

  const { data, error } = await anon.auth.signUp({
    email,
    password: "LongEnough1!",
    options: { data: metadata },
  });
  if (error) {
    console.log(tag, "signup ERROR:", error.message);
    continue;
  }

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("roll_number, residency, department_id")
    .eq("id", data.user.id)
    .single();

  console.log(
    tag,
    "->",
    profileError ? `ERROR ${profileError.message}` : JSON.stringify(profile),
  );

  await admin.auth.admin.deleteUser(data.user.id);
}
