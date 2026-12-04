import type { CookieOptionsWithName } from "@supabase/ssr";

import { env } from "@/lib/env";

/**
 * Attributes applied to every Supabase auth cookie write (middleware and the
 * server client). They live in one place so the two writers cannot drift.
 *
 * `httpOnly` is safe here because this app has no browser-side Supabase client
 * in the auth path: middleware refreshes the session and server components /
 * actions read it, both server-side. It also removes the session token from
 * `document.cookie`, so an XSS payload cannot exfiltrate it.
 *
 * `secure` follows the configured site origin rather than NODE_ENV: a Secure
 * cookie is silently dropped over plain HTTP, which would break `next start`
 * against a local Supabase stack and look like a failed login.
 */
export const authCookieOptions: CookieOptionsWithName = {
  path: "/",
  sameSite: "lax",
  httpOnly: true,
  secure: env.NEXT_PUBLIC_SITE_URL.startsWith("https://"),
};
