import type { SubmittedFormValues } from "@/lib/form-values";

// Shape of the application-submission server-action result; mirrors the auth
// form state so both forms behave identically. Outside the "use server" module
// because Next forbids non-function exports there.
export type ApplicationActionState = {
  status: "idle" | "error";
  message: string;
  fieldErrors: Record<string, string[]>;
  /** Values the user typed, returned on failure so the form can restore them. */
  submitted?: SubmittedFormValues;
};

export const initialApplicationState: ApplicationActionState = {
  status: "idle",
  message: "",
  fieldErrors: {},
};

// UX S-17(c): a one-tap clarity answer is not an error/success workflow, so it
// gets its own tiny state instead of stretching ApplicationActionState.
export type FeedbackState = {
  status: "idle" | "success" | "error";
  message: string;
};

export const initialFeedbackState: FeedbackState = { status: "idle", message: "" };
