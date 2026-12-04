import { z } from "zod";

/**
 * Environment contract (SECURITY.md §7): `NEXT_PUBLIC_*` are safe to expose;
 * `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY` and `CRON_SECRET` are consumed
 * only inside server-only modules. Fails fast at module load with a clear
 * message instead of surfacing as a runtime 500 deep in a flow.
 */
const envSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url({ error: "NEXT_PUBLIC_SUPABASE_URL must be a valid URL." }),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z
    .string()
    .min(20, { error: "NEXT_PUBLIC_SUPABASE_ANON_KEY missing or too short." }),
  SUPABASE_SERVICE_ROLE_KEY: z
    .string()
    .min(20, { error: "SUPABASE_SERVICE_ROLE_KEY missing or too short." })
    .optional(),
  NEXT_PUBLIC_SITE_URL: z
    .url({ error: "NEXT_PUBLIC_SITE_URL must be a valid URL (no trailing slash)." })
    .default("http://localhost:3000"),
  // KI-003: outbound email is optional at boot so local development and CI can
  // run without credentials. The sender refuses to send when the key is absent
  // rather than silently dropping messages.
  RESEND_API_KEY: z.string().min(10).optional(),
  EMAIL_FROM: z.string().min(3).optional(),
  // Shared secret for the Vercel cron routes (email outbox, document purge).
  CRON_SECRET: z.string().min(16).optional(),
});

export const env = envSchema.parse({
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  EMAIL_FROM: process.env.EMAIL_FROM,
  CRON_SECRET: process.env.CRON_SECRET,
});

// R-05: a localhost site URL in production silently breaks every QR link (the
// printed pass points at the developer's machine). `next build` also runs with
// NODE_ENV=production, so the build phase is exempt and the check fires at
// server start instead. CI sets NEXT_PUBLIC_SITE_URL explicitly.
if (
  process.env.NODE_ENV === "production" &&
  process.env.NEXT_PHASE !== "phase-production-build" &&
  /localhost|127\.0\.0\.1/.test(env.NEXT_PUBLIC_SITE_URL)
) {
  throw new Error(
    "NEXT_PUBLIC_SITE_URL must be the deployed origin in production — QR pass links would otherwise point at localhost.",
  );
}
