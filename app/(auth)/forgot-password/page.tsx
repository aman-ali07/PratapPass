import type { Metadata } from "next";

import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { AppFooter } from "@/components/layout/app-footer";
import { AppHeader } from "@/components/layout/app-header";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export const metadata: Metadata = { title: "Reset password — PratapPass" };

/** `?error=link` is set by /auth/callback when the email link is unusable. */
export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;

  return (
    <div className="flex min-h-svh flex-col bg-secondary/40">
      <AppHeader />

      <main
        id="main-content"
        className="mx-auto grid w-full max-w-md flex-1 place-items-center px-4 py-10"
      >
        <Card className="w-full">
          <CardHeader>
            <CardTitle as="h1" className="text-xl">Reset your password</CardTitle>
            <CardDescription>
              Enter the email address you registered with and we will send a
              single-use reset link.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {error === "link" && (
              <p
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                That reset link is invalid or has expired. Request a new one
                below.
              </p>
            )}
            <ForgotPasswordForm />
          </CardContent>
        </Card>
      </main>

      <AppFooter />
    </div>
  );
}
