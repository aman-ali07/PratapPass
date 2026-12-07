import "server-only";

import { env } from "@/lib/env";

export type EmailResult = { ok: true } | { ok: false; error: string };

/**
 * Thin Resend sender (KI-003). Uses the HTTP API directly — no SDK dependency
 * for one POST. Plain text only: notification bodies are already user-facing
 * copy and rendering HTML would add an injection surface for no benefit.
 *
 * The caller decides what to do with a failure; this function never throws so
 * a provider outage cannot break the workflow that queued the message.
 */
export async function sendEmail(input: {
  to: string;
  subject: string;
  text: string;
  /**
   * KI-035: the outbox row id, forwarded as Resend's `Idempotency-Key`. The
   * claim CAS stops two overlapping pump runs, but it cannot protect the gap
   * between "provider accepted the mail" and "row marked sent" — a crash there
   * would resend on the next run. The provider deduplicates the retry for 24h.
   */
  idempotencyKey?: string;
}): Promise<EmailResult> {
  if (!env.RESEND_API_KEY) {
    return { ok: false, error: "RESEND_API_KEY is not configured" };
  }
  if (!env.EMAIL_FROM) {
    return { ok: false, error: "EMAIL_FROM is not configured" };
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.RESEND_API_KEY}`,
    "Content-Type": "application/json",
  };
  if (input.idempotencyKey) headers["Idempotency-Key"] = input.idempotencyKey;

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers,
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [input.to],
        subject: input.subject,
        text: input.text,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      // Provider errors can echo the recipient; keep the stored error short and
      // never log the address.
      return {
        ok: false,
        error: `Resend HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`,
      };
    }
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Unknown email transport error",
    };
  }
}
