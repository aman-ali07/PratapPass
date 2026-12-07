import type { Metadata } from "next";
import Link from "next/link";

import { ResetPasswordForm } from "@/components/auth/reset-password-form";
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

export const metadata: Metadata = { title: "Set a new password — PratapPass" };

/**
 * The reset form only renders when the recovery session from /auth/callback is
 * present. Without one, the link was already used or has expired — telling the
 * user that beats letting them fill a form that cannot succeed.
 */
export default async function ResetPasswordPage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  return (
    <div className="flex min-h-svh flex-col bg-secondary/40">
      <AppHeader />

      <main
        id="main-content"
        className="mx-auto grid w-full max-w-md flex-1 place-items-center px-4 py-10"
      >
        <Card className="w-full">
          <CardHeader>
            <CardTitle as="h1" className="text-xl">
              {user ? "Set a new password" : "Link expired"}
            </CardTitle>
            <CardDescription>
              {user
                ? "Choose a password you have not used before. Other signed-in devices are signed out once it changes."
                : "This reset link is invalid, expired or already used."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {user ? (
              <ResetPasswordForm />
            ) : (
              <p className="text-sm">
                <Link
                  href="/forgot-password"
                  className="text-primary underline underline-offset-4 hover:text-primary/80"
                >
                  Request a new reset link
                </Link>{" "}
                and open it promptly.
              </p>
            )}
          </CardContent>
        </Card>
      </main>

      <AppFooter />
    </div>
  );
}
