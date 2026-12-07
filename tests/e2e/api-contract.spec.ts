import { expect, test } from "@playwright/test";

/**
 * Process-level HTTP contract coverage (closes API_CONTRACT.md §7.1).
 *
 * `tests/api-handlers.test.ts` calls the exported handlers directly, so it
 * proves the envelope but never exercises Next's routing, method guards,
 * header plumbing, or the dev server's JSON parser. This suite drives the real
 * app over HTTP and therefore asserts the things a consumer actually sees.
 *
 * It is deliberately anonymous: every case below is reachable without a
 * session, so the suite needs no seeded credentials and cannot be weakened by
 * a change to the sign-in flow.
 */

const VALID_LOOKING_TOKEN = "a".repeat(64);
const UNKNOWN_UUID = "00000000-0000-4000-8000-000000000000";

const ERROR_CODES = [
  "invalid_json",
  "invalid_request",
  "unauthenticated",
  "forbidden",
  "not_found",
  "rate_limited",
  "internal_error",
  "unauthorized",
  "email_not_configured",
] as const;

function expectErrorEnvelope(
  body: unknown,
  code: (typeof ERROR_CODES)[number],
): void {
  // A typo in an expectation must fail here, not silently assert an
  // undocumented code the app could never emit.
  expect(ERROR_CODES).toContain(code);
  expect(body).toMatchObject({ error: { code } });
  const envelope = body as { error: { message?: unknown } };
  expect(typeof envelope.error.message).toBe("string");
  expect(envelope.error.message).not.toHaveLength(0);
}

test.describe("/api/health", () => {
  test("answers 200 with the documented body and no-store", async ({ request }) => {
    const response = await request.get("/api/health");

    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("application/json");
    expect(response.headers()["cache-control"]).toBe("no-store");
    // The probe reports nothing operational — no counts, versions or ids.
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("rejects unsupported methods with 405", async ({ request }) => {
    const response = await request.post("/api/health");

    // Next answers 405 for a route that only exports GET. The body shape is
    // framework-generated, so the contract here is the status alone.
    expect(response.status()).toBe(405);
  });
});

test.describe("anonymous route ordering", () => {
  // A non-UUID is answered 404 before any session lookup; this is only
  // observable over real routing, because the handler test calls the function
  // directly and cannot distinguish it from a 401.
  test("answers an unknown document id with 404, not 401", async ({ request }) => {
    const response = await request.get("/api/documents/not-a-uuid");

    expect(response.status()).toBe(404);
    expectErrorEnvelope(await response.json(), "not_found");
  });

  test("answers a well-formed document id with 401 (session gate reached)", async ({
    request,
  }) => {
    const response = await request.get(`/api/documents/${UNKNOWN_UUID}`);

    expect(response.status()).toBe(401);
    expectErrorEnvelope(await response.json(), "unauthenticated");
  });

  test("answers an unknown pass id on the QR route with 404", async ({ request }) => {
    const response = await request.get("/api/passes/not-a-uuid/qr");

    expect(response.status()).toBe(404);
    expectErrorEnvelope(await response.json(), "not_found");
  });
});

test.describe("POST /api/gate/verify", () => {
  test("refuses malformed JSON with invalid_json", async ({ request }) => {
    const response = await request.post("/api/gate/verify", {
      headers: { "content-type": "application/json" },
      // A Buffer is sent verbatim; a string would be JSON-encoded into a valid
      // JSON string and take the schema path instead.
      data: Buffer.from("{", "utf8"),
    });

    expect(response.status()).toBe(400);
    expectErrorEnvelope(await response.json(), "invalid_json");
  });

  test("refuses a wrong field type with invalid_request", async ({ request }) => {
    const response = await request.post("/api/gate/verify", {
      data: { token: 12345 },
    });

    expect(response.status()).toBe(400);
    expectErrorEnvelope(await response.json(), "invalid_request");
  });

  test("refuses unknown fields (strict body)", async ({ request }) => {
    const response = await request.post("/api/gate/verify", {
      data: { token: VALID_LOOKING_TOKEN, pass_code: "MPGI-100F0A" },
    });

    expect(response.status()).toBe(400);
    expectErrorEnvelope(await response.json(), "invalid_request");
  });

  test("refuses an oversized probe instead of parsing it", async ({ request }) => {
    const response = await request.post("/api/gate/verify", {
      data: { token: "a".repeat(5_000) },
    });

    expect(response.status()).toBe(400);
    expectErrorEnvelope(await response.json(), "invalid_request");
  });

  test("classifies an unknown token as invalid_token without leaking pass detail", async ({
    request,
  }) => {
    const response = await request.post("/api/gate/verify", {
      data: { token: VALID_LOOKING_TOKEN },
    });

    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe("no-store");
    expect(await response.json()).toEqual({ result: "invalid_token", pass: null });

    // D-018: the anonymous surface must never expose the 24-bit human code.
    const text = JSON.stringify(await response.json());
    expect(text).not.toContain("pass_code");
  });
});

test.describe("cron routes", () => {
  for (const path of ["/api/cron/email-outbox", "/api/cron/purge-documents"]) {
    test(`${path} refuses a missing secret`, async ({ request }) => {
      const response = await request.get(path);

      expect(response.status()).toBe(401);
      expectErrorEnvelope(await response.json(), "unauthorized");
    });

    test(`${path} refuses a wrong secret`, async ({ request }) => {
      const response = await request.get(path, {
        headers: { authorization: "Bearer definitely-not-the-secret" },
      });

      expect(response.status()).toBe(401);
      expectErrorEnvelope(await response.json(), "unauthorized");
    });
  }
});
