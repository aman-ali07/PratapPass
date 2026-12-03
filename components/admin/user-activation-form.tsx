"use client";

import { useActionState } from "react";

import { setUserActiveAction } from "@/app/admin/users/actions";
import { AdminFormMessage } from "@/components/admin/form-message";
import { Button } from "@/components/ui/button";
import { initialAdminActionState } from "@/lib/admin/form-state";

/**
 * KI-015: departure is a deactivation, never a delete — approvals and audit
 * rows reference the account. The server action bans the sign-in AND flips
 * `profiles.is_active`; the hidden field carries the OPPOSITE of the current
 * state so the button label always describes what will happen.
 */
export function UserActivationForm({
  userId,
  active,
}: {
  userId: string;
  active: boolean;
}) {
  const [state, formAction, pending] = useActionState(
    setUserActiveAction,
    initialAdminActionState,
  );

  return (
    <form action={formAction} className="grid gap-3">
      <input type="hidden" name="userId" value={userId} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
      <AdminFormMessage state={state} />
      <Button
        type="submit"
        variant={active ? "destructive" : "default"}
        disabled={pending}
        className="w-full sm:w-fit"
      >
        {pending
          ? active
            ? "Deactivating…"
            : "Activating…"
          : active
            ? "Deactivate account"
            : "Activate account"}
      </Button>
    </form>
  );
}
