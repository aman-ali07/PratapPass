import { NextResponse } from "next/server";

/** Standard route-handler error envelope (API.md §5). */
export function jsonError(
  status: number,
  code: string,
  message: string,
  headers?: Record<string, string>,
) {
  return NextResponse.json({ error: { code, message } }, { status, headers });
}
