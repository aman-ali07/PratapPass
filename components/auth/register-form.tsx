"use client";

import Link from "next/link";
import { useActionState, useState } from "react";

import { signUp } from "@/app/(auth)/actions";
import { initialAuthState } from "@/lib/auth/form-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const FIELD_LABELS = {
  fullName: "Full name",
  rollNumber: "Roll number",
  departmentId: "Department",
  residency: "Residency",
  email: "Email",
  password: "Password",
} as const;

const ROLES = [
  {
    value: "student",
    label: "Student",
    hint: "Register with your roll number and residency.",
  },
  {
    value: "faculty",
    label: "Faculty",
    hint: "Request your own gate pass; approval starts after verification.",
  },
] as const;

type DepartmentOption = { id: string; name: string; code: string };

export function RegisterForm({ departments }: { departments: DepartmentOption[] }) {
  const [state, formAction, pending] = useActionState(signUp, initialAuthState);
  // Faculty signup withholds the student-only fields; the server validates the
  // matching schema, and the DB trigger whitelists the role again (0057).
  const [role, setRole] = useState<"student" | "faculty">("student");

  const fieldError = (field: keyof typeof FIELD_LABELS) => state.fieldErrors[field];
  const noDepartments = departments.length === 0;
  const isStudent = role === "student";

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

      <fieldset className="grid gap-2">
        <legend className="text-sm font-medium">I am registering as</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {ROLES.map((option) => (
            <label
              key={option.value}
              className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${
                role === option.value
                  ? "border-primary bg-primary/5"
                  : "border-input hover:bg-accent/40"
              }`}
            >
              <input
                type="radio"
                name="role"
                value={option.value}
                checked={role === option.value}
                onChange={() => setRole(option.value)}
                className="mt-0.5 accent-primary"
              />
              <span className="grid gap-0.5">
                <span className="font-medium">{option.label}</span>
                <span className="text-xs text-muted-foreground">{option.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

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

      {/* A faculty signup records no roll number and no residency: the staff
          roster, not the form, owns those facts (0057). */}
      {isStudent && (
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
      )}

      <div className="grid gap-1.5">
        <Label htmlFor="departmentId">{FIELD_LABELS.departmentId}</Label>
        <select
          id="departmentId"
          name="departmentId"
          required
          defaultValue={state.submitted?.["departmentId"] ?? ""}
          disabled={noDepartments}
          aria-describedby={
            noDepartments
              ? "departmentId-unavailable"
              : fieldError("departmentId")
                ? "departmentId-hint departmentId-error"
                : "departmentId-hint"
          }
          aria-invalid={Boolean(fieldError("departmentId"))}
          className="h-8 max-sm:min-h-11 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 md:text-sm dark:bg-input/30"
        >
          <option value="" disabled>
            Select your department
          </option>
          {departments.map((department) => (
            <option key={department.id} value={department.id}>
              {department.name} ({department.code})
            </option>
          ))}
        </select>
        {noDepartments ? (
          <p id="departmentId-unavailable" role="alert" className="text-xs text-destructive">
            No departments are configured yet. Ask the administration to add your department
            before registering.
          </p>
        ) : (
          <p id="departmentId-hint" className="text-xs text-muted-foreground">
            Your department decides who reviews your gate-pass requests.
          </p>
        )}
        {fieldError("departmentId") && (
          <p id="departmentId-error" role="alert" className="text-xs text-destructive">
            {fieldError("departmentId")}
          </p>
        )}
      </div>

      {isStudent && (
        <div className="grid gap-1.5">
          <Label htmlFor="residency">{FIELD_LABELS.residency}</Label>
          <select
            id="residency"
            name="residency"
            required
            defaultValue=""
            aria-describedby="residency-hint"
            aria-invalid={Boolean(fieldError("residency"))}
            className="h-8 max-sm:min-h-11 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30"
          >
            <option value="" disabled>
              Select your residency
            </option>
            <option value="day_scholar">Day scholar — I live off campus</option>
            <option value="hosteller">Hosteller — I live in the hostel</option>
          </select>
          <p id="residency-hint" className="text-xs text-muted-foreground">
            Everyone can request a gate pass. Hostel requests are reviewed by the warden or
            your HOD.
          </p>
          {fieldError("residency") && (
            <p className="text-xs text-destructive">{fieldError("residency")}</p>
          )}
        </div>
      )}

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

      <Button type="submit" disabled={pending || noDepartments} className="w-full">
        {pending ? "Creating account…" : `Create ${isStudent ? "student" : "faculty"} account`}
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
