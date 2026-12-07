"use client";

import Link from "next/link";
import { useActionState } from "react";

import { signUpStudent } from "@/app/(auth)/actions";
import { initialAuthState } from "@/lib/auth/form-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const FIELD_LABELS = {
  fullName: "Full name",
  rollNumber: "Roll number",
  residency: "Residency",
  email: "Email",
  password: "Password",
} as const;

export function RegisterForm() {
  const [state, formAction, pending] = useActionState(signUpStudent, initialAuthState);

  const fieldError = (field: keyof typeof FIELD_LABELS) => state.fieldErrors[field];

  if (state.status === "needs-email-confirmation") {
    return (
      <div className="grid gap-3 text-center" role="status">
        <p className="text-sm text-foreground">{state.message}</p>
        <p className="text-sm text-muted-foreground">
          Once confirmed, you can{" "}
          <Link href="/login" className="text-primary underline underline-offset-4 hover:text-primary/80">
            sign in
          </Link>{" "}
          with your email and password.
        </p>
      </div>
    );
  }

  return (
    <form action={formAction} noValidate className="grid gap-4">
      {state.status === "error" && state.message && (
        <p
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {state.message}
        </p>
      )}

      <div className="grid gap-1.5">
        <Label htmlFor="fullName">{FIELD_LABELS.fullName}</Label>
        <Input
          id="fullName"
          name="fullName"
          autoComplete="name"
          required
          minLength={2}
          maxLength={80}
          defaultValue={state.submitted?.["fullName"] ?? ""}
          aria-invalid={Boolean(fieldError("fullName"))}
          aria-describedby={fieldError("fullName") ? "fullName-error" : undefined}
        />
        {fieldError("fullName") && (
          <p id="fullName-error" role="alert" className="text-xs text-destructive">
            {fieldError("fullName")}
          </p>
        )}
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="rollNumber">{FIELD_LABELS.rollNumber}</Label>
        <Input
          id="rollNumber"
          name="rollNumber"
          autoComplete="off"
          required
          minLength={3}
          maxLength={20}
          defaultValue={state.submitted?.["rollNumber"] ?? ""}
          aria-describedby={
            fieldError("rollNumber") ? "rollNumber-hint rollNumber-error" : "rollNumber-hint"
          }
          aria-invalid={Boolean(fieldError("rollNumber"))}
        />
        <p id="rollNumber-hint" className="text-xs text-muted-foreground">
          Your institutional roll number (used to link the application to your department).
        </p>
        {fieldError("rollNumber") && (
          <p id="rollNumber-error" role="alert" className="text-xs text-destructive">
            {fieldError("rollNumber")}
          </p>
        )}
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="residency">{FIELD_LABELS.residency}</Label>
        <select
          id="residency"
          name="residency"
          required
          defaultValue=""
          aria-describedby="residency-hint"
          aria-invalid={Boolean(fieldError("residency"))}
          className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30"
        >
          <option value="" disabled>
            Select your residency
          </option>
          <option value="day_scholar">Day scholar — I live off campus</option>
          <option value="hosteller">Hosteller — I live in the hostel</option>
        </select>
        <p id="residency-hint" className="text-xs text-muted-foreground">
          Only day scholars can request a gate pass; hostellers arrange outings with their
          warden.
        </p>
        {fieldError("residency") && (
          <p className="text-xs text-destructive">{fieldError("residency")}</p>
        )}
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="email">{FIELD_LABELS.email}</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          defaultValue={state.submitted?.["email"] ?? ""}
          aria-invalid={Boolean(fieldError("email"))}
          aria-describedby={fieldError("email") ? "email-error" : undefined}
        />
        {fieldError("email") && (
          <p id="email-error" role="alert" className="text-xs text-destructive">
            {fieldError("email")}
          </p>
        )}
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor="password">{FIELD_LABELS.password}</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={72}
          aria-invalid={Boolean(fieldError("password"))}
          aria-describedby={fieldError("password") ? "password-error" : undefined}
        />
        {fieldError("password") && (
          <p id="password-error" role="alert" className="text-xs text-destructive">
            {fieldError("password")}
          </p>
        )}
      </div>

      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Creating account…" : "Create student account"}
      </Button>

      <p className="text-center text-sm text-muted-foreground">
        Already registered?{" "}
        <Link href="/login" className="text-primary underline underline-offset-4 hover:text-primary/80">
          Sign in
        </Link>
      </p>
    </form>
  );
}
