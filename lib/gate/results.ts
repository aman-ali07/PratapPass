/**
 * Gate classification vocabulary — mirrors the `verification_result` enum
 * (0003, extended by 0035). `staff_rejected` is produced only by
 * `fn_gate_record`; the read-only verify function never returns it, but the
 * shared union keeps the recording banner type-safe.
 *
 * `not_yet_valid` (SM-03) is the early-window classification: the pass is
 * genuine and not revoked, but `now() < valid_from`, so exit is denied without
 * claiming the pass expired.
 */
export const PASS_RESULTS = [
  "valid",
  "expired",
  "revoked",
  "already_exited",
  "already_returned",
  "staff_rejected",
  "not_yet_valid",
] as const;

/**
 * What `fn_gate_verify` can actually return. `staff_rejected` is an
 * event-specific refusal produced only by `fn_gate_record`; the read-only
 * classification never emits it (migration 0011). Keeping the narrower list
 * here makes a widened DB result a loud failure instead of a badge with no
 * copy, and `tests/api-contract.test.ts` pins it against `pg_enum`.
 */
export const VERIFY_RESULTS = [
  "valid",
  "expired",
  "revoked",
  "already_exited",
  "already_returned",
  "not_yet_valid",
] as const;

export const GATE_RESULTS = [...PASS_RESULTS, "invalid_token"] as const;

export type PassGateResult = (typeof PASS_RESULTS)[number];
export type VerifyGateResult = (typeof VERIFY_RESULTS)[number];
export type GateResult = (typeof GATE_RESULTS)[number];

export function isGateResult(value: string): value is GateResult {
  return (GATE_RESULTS as readonly string[]).includes(value);
}
