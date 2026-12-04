import { NextResponse } from "next/server";

import { sanitizeRedirectPath } from "@/lib/auth/redirect";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Auth email callback (T-21). Supabase recovery links land here in one of two
 * shapes:
 *
 *   ?token_hash=...&type=recovery   the cross-device form (email template uses
 *                                   `{{ .TokenHash }}`; verified with verifyOtp)
 *   ?code=...                       the PKCE form (needs the verifier cookie
 *                                   stored when the reset was requested)
 *
 * Both become a short-lived session, then the user is sent to `next` (the
 * reset form) or their portal. Nothing from the query string is trusted as a
 * redirect target without sanitizing.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type");
  const next = sanitizeRedirectPath(url.searchParams.get("next")) ?? "/";

  const failure = new URL("/forgot-password?error=link", url.origin);
  const supabase = await createSupabaseServerClient();

  if (tokenHash) {
    // Only recovery links are honoured; an unexpected type must not mint a
    // session for an email-change or signup token.
    if (type !== "recovery") {
      return NextResponse.redirect(failure);
    }
    const { error } = await supabase.auth.verifyOtp({ type: "recovery", token_hash: tokenHash });
    if (error) {
      console.error("recovery token verification failed:", error.message);
      return NextResponse.redirect(failure);
    }
    return NextResponse.redirect(new URL(next, url.origin));
  }

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      console.error("recovery code exchange failed:", error.message);
      return NextResponse.redirect(failure);
    }
    return NextResponse.redirect(new URL(next, url.origin));
  }

  // No credential in the link (truncated by a mail client, or a bare visit).
  return NextResponse.redirect(failure);
}
