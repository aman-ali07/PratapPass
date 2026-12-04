import { NextResponse } from "next/server";

import { jsonError } from "@/lib/api/json-error";
import { verifyGatePass } from "@/lib/gate/verify";
import {
  RATE_LIMITED_MESSAGE,
  RATE_LIMITS,
  callerFingerprint,
  isRateLimited,
} from "@/lib/rate-limit";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { gateVerifyRequestSchema } from "@/lib/validation/gate";

/** The response carries holder PII — never cache it anywhere. */
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Public classification endpoint (API.md §3): the raw token IS the credential,
 * so no session is required. Anonymous callers may present only the 256-bit
 * token — `fn_gate_verify` refuses pass codes for them (24-bit identifiers
 * must not be enumerable, D-018). Read-only: no log row is written here.
 */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "invalid_json", "Request body must be JSON.");
  }

  const parsed = gateVerifyRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "invalid_request", "Provide a pass token (1–128 characters).");
  }

  const supabase = await createSupabaseServerClient();

  // Anonymous, credential-bearing endpoint: throttle by source before any DB
  // work (C-2). The 256-bit token makes guessing impractical; this bounds the
  // compute/DB path and noisy scanners.
  if (
    await isRateLimited(
      `gate:verify:${callerFingerprint(request.headers)}`,
      RATE_LIMITS.gateVerify,
    )
  ) {
    return jsonError(429, "rate_limited", RATE_LIMITED_MESSAGE, {
      "Retry-After": "60",
      ...NO_STORE,
    });
  }

  try {
    const verification = await verifyGatePass(supabase, parsed.data.token);
    return NextResponse.json(
      {
        result: verification.result,
        pass:
          verification.result === "invalid_token"
            ? null
            : {
                holder_name: verification.pass.holderName,
                department: verification.pass.department,
                departure_window: {
                  valid_from: verification.pass.validFrom,
                  expires_at: verification.pass.expiresAt,
                },
                exit_state: verification.pass.exitState,
              },
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    console.error(
      "gate verify failed:",
      error instanceof Error ? error.message : error,
    );
    return jsonError(500, "internal_error", "Verification is temporarily unavailable.");
  }
}
