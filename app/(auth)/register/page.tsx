import type { Metadata } from "next";

import { RegisterForm } from "@/components/auth/register-form";
import { AppFooter } from "@/components/layout/app-footer";
import { AppHeader } from "@/components/layout/app-header";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Create an account — PratapPass" };

export default async function RegisterPage() {
  // Anonymous read through a SECURITY DEFINER RPC (`fn_public_departments`,
  // 0040): the department table itself stays closed to visitors.
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("fn_public_departments");

  if (error) {
    console.error("register: department list failed:", error.message, error.code);
  }

  const departments = (data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    code: row.code,
  }));

  return (
    <div className="flex min-h-svh flex-col bg-secondary/40">
      <AppHeader />

      <main id="main-content" className="mx-auto grid w-full max-w-md flex-1 place-items-center px-4 py-10">
        <Card className="w-full">
          <CardHeader>
            <CardTitle as="h1" className="text-xl">Create an account</CardTitle>
            <CardDescription>
              Students register with a roll number; faculty register with a staff email and can
              request a gate pass right away. Approval rights for a faculty account begin only
              after the administration verifies it. HOD, warden, security and admin accounts are
              provisioned by the administration.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <RegisterForm departments={departments} />
          </CardContent>
        </Card>
      </main>

      <AppFooter />
    </div>
  );
}
