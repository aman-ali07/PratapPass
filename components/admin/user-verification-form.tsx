"use client";

import { useActionState } from "react";

import { setUserVerifiedAction } from "@/app/admin/users/actions";
import { AdminFormMessage } from "@/components/admin/form-message";
import { Button } from "@/components/ui/button";
import { initialAdminActionState } from "@/lib/admin/form-state";

/**
 * 0057. A self-registered faculty member can request a gate pass from the
 * moment they sign up, but deciding other people's requests waits for this
 * switch. The hidden field carries the OPPOSITE of the current state, so the
 * button always names what will happen next.
 */
export function UserVerificationForm({
  userId,
  verified,
}: {
  userId: string;
  verified: boolean;
}) {
  const [state, formAction, pending] = useActionState(
    setUserVerifiedAction,
    initialAdminActionState,
  );

  return (
    <form action={formAction} className="grid gap-3">
      <input type="hidden" name="userId" value={userId} />
      <input type="hidden" name="verified" value={verified ? "false" : "true"} />
      <AdminFormMessage state={state} />
      <Button
        type="submit"
        variant={verified ? "outline" : "default"}
        disabled={pending}
        className="w-full sm:w-fit"
      >
        {pending
          ? verified
            ? "Unverifying…"
            : "Verifying…"
          : verified
            ? "Remove decision rights"
            : "Verify faculty account"}
      </Button>
    </form>
  );
}
