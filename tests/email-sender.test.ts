import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * KI-035: the outbox marks a row `sent` only after Resend accepted it. If that
 * update fails (crash, transient 5xx), the next pump run re-sends the same row.
 * Passing the outbox row id as `Idempotency-Key` makes the provider return the
 * original result instead of delivering twice — for 24h, which is far longer
 * than the retry gap.
 *
 * These tests pin the header contract; they do not call Resend.
 */
const h = vi.hoisted(() => ({
  env: {
    RESEND_API_KEY: "re_test_key_1234567890" as string | undefined,
    EMAIL_FROM: "no-reply@mpgi.test" as string | undefined,
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: h.env }));

const { sendEmail } = await import("@/lib/email/resend");

function stubFetch(handler: (url: string, init: RequestInit | undefined) => Promise<Response>) {
  const spy = vi.fn(handler as unknown as typeof fetch);
  vi.stubGlobal("fetch", spy);
  return spy;
}

afterEach(() => {
  vi.unstubAllGlobals();
  h.env.RESEND_API_KEY = "re_test_key_1234567890";
  h.env.EMAIL_FROM = "no-reply@mpgi.test";
});

describe("sendEmail idempotency (KI-035)", () => {
  it("forwards the caller's key as the Resend Idempotency-Key header", async () => {
    const fetchSpy = stubFetch(async () => new Response("{}", { status: 200 }));

    const result = await sendEmail({
      to: "student@mpgi.test",
      subject: "Decision",
      text: "Approved",
      idempotencyKey: "0b8f4b3c-1b8e-4a1e-9a4c-4c1f2f2d9b11",
    });

    expect(result).toEqual({ ok: true });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    const headers = init?.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe("0b8f4b3c-1b8e-4a1e-9a4c-4c1f2f2d9b11");
  });

  it("omits the header when no key is supplied", async () => {
    const fetchSpy = stubFetch(async () => new Response("{}", { status: 200 }));

    await sendEmail({ to: "student@mpgi.test", subject: "Decision", text: "Approved" });

    const [, init] = fetchSpy.mock.calls[0];
    expect(init?.headers).not.toHaveProperty("Idempotency-Key");
  });

  it("returns a typed failure instead of throwing on a provider error", async () => {
    stubFetch(async () => new Response("rate limited", { status: 429 }));

    const result = await sendEmail({
      to: "student@mpgi.test",
      subject: "Decision",
      text: "Approved",
      idempotencyKey: "row-id",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("429");
  });

  it("refuses to call the provider without configuration", async () => {
    h.env.RESEND_API_KEY = undefined;
    const fetchSpy = stubFetch(async () => new Response("{}", { status: 200 }));

    const result = await sendEmail({ to: "student@mpgi.test", subject: "s", text: "t" });

    expect(result).toEqual({ ok: false, error: "RESEND_API_KEY is not configured" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
