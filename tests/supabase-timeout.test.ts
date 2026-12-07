import { afterEach, describe, expect, it, vi } from "vitest";

import { createFetchWithTimeout } from "@/lib/supabase/fetch";

const realFetch = globalThis.fetch;

/** A fetch stub that only settles when its signal aborts. */
function hangingFetch() {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (!init?.signal) throw new Error(`expected a request signal for ${String(input)}`);
    const { signal } = init;
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  });
}

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe("createFetchWithTimeout", () => {
  it("aborts a hung upstream request with the timeout reason", async () => {
    globalThis.fetch = hangingFetch() as unknown as typeof fetch;
    const bounded = createFetchWithTimeout(50);

    await expect(bounded("https://example.test/rest/v1/gate_passes")).rejects.toMatchObject({
      name: "TimeoutError",
    });
  });

  it("propagates a caller abort before the timeout fires", async () => {
    globalThis.fetch = hangingFetch() as unknown as typeof fetch;
    const bounded = createFetchWithTimeout(60_000);
    const controller = new AbortController();

    const pending = bounded("https://example.test/rest/v1/profiles", {
      signal: controller.signal,
    });
    controller.abort(new Error("caller cancelled"));

    await expect(pending).rejects.toThrow("caller cancelled");
  });

  it("does not depend on the static AbortSignal.any (absent from Next's edge polyfill)", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
    Object.defineProperty(AbortSignal, "any", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      globalThis.fetch = hangingFetch() as unknown as typeof fetch;
      const bounded = createFetchWithTimeout(60_000);
      const controller = new AbortController();

      const pending = bounded("https://example.test/rest/v1/gate_passes", {
        signal: controller.signal,
      });
      controller.abort(new Error("caller cancelled"));

      await expect(pending).rejects.toThrow("caller cancelled");
    } finally {
      if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor);
    }
  });

  it("forwards the request and returns the upstream response unchanged", async () => {
    const upstream = new Response("ok", { status: 200 });
    const calls: RequestInit[] = [];
    const fetchMock = vi.fn(async (...args: [RequestInfo | URL, RequestInit?]) => {
      calls.push(args[1] ?? {});
      return upstream;
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const bounded = createFetchWithTimeout(5_000);
    const controller = new AbortController();

    const response = await bounded("https://example.test", {
      method: "POST",
      body: "payload",
      signal: controller.signal,
    });

    expect(response).toBe(upstream);
    const init = calls[0];
    expect(init.method).toBe("POST");
    expect(init.body).toBe("payload");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    // The caller's signal is composed, not replaced: either source can abort.
    expect(init.signal).not.toBe(controller.signal);
  });
});
