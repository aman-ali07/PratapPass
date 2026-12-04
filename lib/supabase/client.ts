import { createBrowserClient } from "@supabase/ssr";

import { env } from "@/lib/env";
import type { Database } from "@/lib/supabase/database.types";

/**
 * Browser client: read-only DB hygiene — the anon key + RLS are the boundary.
 *
 * NOTE: this client CANNOT see the signed-in session. `authCookieOptions`
 * marks the session cookies HttpOnly (SECURITY.md §10), so `document.cookie`
 * no longer carries them and this client resolves as `anon`. Anything that
 * needs the user's identity must go through a server component, action or
 * route handler (`createSupabaseServerClient`). Do not add auth calls here.
 */
export function createSupabaseBrowserClient() {
  return createBrowserClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  );
}
