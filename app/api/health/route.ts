import { NextResponse } from "next/server";

import type { HealthResponseBody } from "@/lib/api/contracts";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** Never cache a liveness answer. */
export const dynamic = "force-dynamic";

const HEALTHY: HealthResponseBody = { status: "ok" };
const UNHEALTHY: HealthResponseBody = { status: "unavailable" };

/**
 * Readiness probe (C-4): proves the app can reach Postgres. It deliberately
 * reports nothing but "ok" — no counts, versions or identifiers.
 */
export async function GET() {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("fn_health");

  // `fn_health` is typed as opaque jsonb; an unexpected payload must read as
  // "down" rather than being trusted, hence the runtime narrowing.
  const payload: unknown = data;
  const healthy =
    typeof payload === "object" &&
    payload !== null &&
    !Array.isArray(payload) &&
    (payload as { ok?: unknown }).ok === true;

  if (error || !healthy) {
    if (error) {
      console.error("health probe failed:", error.message, error.code);
    }
    return NextResponse.json(UNHEALTHY, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  return NextResponse.json(HEALTHY, { headers: { "Cache-Control": "no-store" } });
}
