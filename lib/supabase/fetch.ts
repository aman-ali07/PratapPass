/**
 * Wall-clock ceiling for Supabase/PostgREST requests (KI-024).
 *
 * Serverless invocations are already bounded by the platform, but a hung
 * upstream socket would hold the invocation until that ceiling and then fail
 * with an opaque platform error. Aborting at the request layer turns it into a
 * normal PostgREST error the caller already handles.
 *
 * A caller-supplied signal (supabase-js aborts on session changes) is composed
 * with the timeout so either source can cancel the request.
 */
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Next's Edge runtime (middleware) ships an `AbortSignal` polyfill with `abort`
 * and `timeout` but no static `any`, so `AbortSignal.any` must not be used here
 * — it would throw at request time in production even though Node has it.
 * Forwarding through an `AbortController` is equivalent and portable.
 */
function composeSignals(callerSignal: AbortSignal, timeoutSignal: AbortSignal): AbortSignal {
  const controller = new AbortController();
  const forward = (source: AbortSignal) => () => controller.abort(source.reason);
  for (const source of [callerSignal, timeoutSignal]) {
    if (source.aborted) {
      controller.abort(source.reason);
      return controller.signal;
    }
    source.addEventListener("abort", forward(source), { once: true });
  }
  return controller.signal;
}

export function createFetchWithTimeout(timeoutMs = DEFAULT_TIMEOUT_MS): typeof fetch {
  return (input, init) => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const callerSignal = init?.signal;
    const signal = callerSignal ? composeSignals(callerSignal, timeoutSignal) : timeoutSignal;
    return fetch(input, { ...init, signal });
  };
}

/** Shared instance wired into every Supabase client factory. */
export const supabaseFetch = createFetchWithTimeout();
