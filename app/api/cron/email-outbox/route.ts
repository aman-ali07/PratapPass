import { NextResponse } from "next/server";

import { isAuthorizedCron } from "@/lib/cron/auth";
import { sendEmail } from "@/lib/email/resend";
import { env } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const BATCH_SIZE = 20;
const MAX_ATTEMPTS = 5;

/**
 * Drains `email_outbox` through Resend (KI-003). Vercel cron invokes it every
 * five minutes; the shared secret prevents anonymous use of the service-role
 * client behind it. Failures stay pending until MAX_ATTEMPTS, then stop.
 */
async function drainOutbox(request: Request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json(
      { error: { code: "unauthorized", message: "Cron secret required." } },
      { status: 401 },
    );
  }
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) {
    return NextResponse.json(
      { error: { code: "email_not_configured", message: "Resend is not configured." } },
      { status: 503 },
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: pending, error } = await admin
    .from("email_outbox")
    .select("id, recipient_email, subject, body, attempts")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(BATCH_SIZE);

  if (error) {
    console.error("email outbox read failed:", error.message, error.code);
    return NextResponse.json(
      { error: { code: "internal_error", message: "Could not read the outbox." } },
      { status: 500 },
    );
  }

  let sent = 0;
  let failed = 0;
  for (const row of pending ?? []) {
    // Claim before sending. Vercel may overlap two invocations (retry, manual
    // trigger), and the batch read above is not a reservation: without an
    // atomic claim both workers would deliver the same email. The conditional
    // update on `attempts` is the compare-and-swap — only one caller matches.
    const attempts = row.attempts + 1;
    const { data: claimed, error: claimError } = await admin
      .from("email_outbox")
      .update({ attempts })
      .eq("id", row.id)
      .eq("status", "pending")
      .eq("attempts", row.attempts)
      .select("id")
      .maybeSingle();

    if (claimError) {
      console.error("email outbox claim failed:", claimError.message, claimError.code);
      continue;
    }
    if (!claimed) continue;

    const result = await sendEmail({
      to: row.recipient_email,
      subject: row.subject,
      text: row.body,
    });

    if (result.ok) {
      const { error: updateError } = await admin
        .from("email_outbox")
        .update({ status: "sent", sent_at: new Date().toISOString(), last_error: null })
        .eq("id", row.id);
      if (updateError) {
        console.error("email outbox mark-sent failed:", updateError.message, updateError.code);
      }
      sent += 1;
      continue;
    }

    const terminal = attempts >= MAX_ATTEMPTS;
    const { error: updateError } = await admin
      .from("email_outbox")
      .update({
        status: terminal ? "failed" : "pending",
        last_error: result.error.slice(0, 500),
      })
      .eq("id", row.id);
    if (updateError) {
      console.error("email outbox mark-failed failed:", updateError.message, updateError.code);
    }
    failed += 1;
  }

  // Opportunistic housekeeping: expired rate-limit windows are dead weight.
  const { error: pruneError } = await admin.rpc("fn_rate_limit_prune", {
    p_older_than_seconds: 86_400,
  });
  if (pruneError) {
    console.error("rate-limit prune failed:", pruneError.message, pruneError.code);
  }

  return NextResponse.json({
    processed: pending?.length ?? 0,
    sent,
    failed,
  });
}

export const GET = drainOutbox;
export const POST = drainOutbox;
