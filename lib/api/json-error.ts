import { NextResponse } from "next/server";

import type { ApiErrorCode } from "@/lib/api/contracts";

/**
 * Standard route-handler error envelope (API.md §5). The code union lives in
 * `lib/api/contracts.ts`, so a handler cannot invent a code the documented
 * contract does not list.
 */
export function jsonError(
  status: number,
  code: ApiErrorCode,
  message: string,
  headers?: Record<string, string>,
) {
  return NextResponse.json({ error: { code, message } }, { status, headers });
}
