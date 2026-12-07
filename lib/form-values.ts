/**
 * Submitted values for re-displaying a form after a failed action.
 *
 * React resets a `<form>` whenever a function passed to its `action` completes,
 * which wipes every uncontrolled field. The documented remedy (react.dev,
 * `useActionState` → "Displaying validation errors and preserving form values")
 * is to return the submitted values and read them back as each field's
 * `defaultValue`.
 *
 * Only string entries are kept: the browser cannot restore a file selection
 * after a reset, and echoing a password would put a secret back into the page
 * and into the client's React state. Both are deliberately dropped.
 */
const NON_RESTORABLE = new Set(["password", "confirmPassword"]);

export type SubmittedFormValues = Record<string, string>;

export function submittedValues(formData: FormData): SubmittedFormValues {
  const values: SubmittedFormValues = {};
  for (const [name, value] of formData.entries()) {
    if (typeof value !== "string") continue;
    if (NON_RESTORABLE.has(name)) continue;
    values[name] = value;
  }
  return values;
}
