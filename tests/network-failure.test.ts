import "./helpers";

import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Scenario 7 of the state-machine QA (QA_REPORT §34.5): a fault lands *between*
 * the browser's request and the database's answer. Nothing here simulates a
 * crashed server — the mocks reject exactly where a network/PostgREST error
 * would surface, and the assertions are about what the user is then shown:
 *
 * - a failed recording redirects with `error=record_failed`, never `recorded=`;
 * - a failed profile read is treated as "not authorized", not as success;
 * - a failed classification renders "Verification unavailable", not a verdict.
 *
 * The point is that no rejected backend state is ever presented as a state the
 * user can act on.
 */
const h = vi.hoisted(() => {
  const redirects: string[] = [];
  const revalidated: string[] = [];
  return {
    redirects,
    revalidated,
    mocks: {
      getUser: vi.fn(),
      serverFrom: vi.fn(),
      recordGateEvent: vi.fn(),
      verifyGatePass: vi.fn(),
    },
    serverClient: {
      auth: { getUser: () => h.mocks.getUser() },
      from: (_name: string) => h.mocks.serverFrom(_name),
    },
  };
});

vi.mock("server-only", () => ({}));

/** `redirect` aborts the action via a thrown control-flow error, as Next does. */
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    h.redirects.push(url);
    throw new Error("NEXT_REDIRECT");
  },
}));

vi.mock("next/cache", () => ({
  revalidatePath: (path: string) => {
    h.revalidated.push(path);
  },
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => h.serverClient,
}));

vi.mock("@/lib/gate/record", () => ({ recordGateEvent: h.mocks.recordGateEvent }));
vi.mock("@/lib/gate/verify", () => ({ verifyGatePass: h.mocks.verifyGatePass }));

const { recordGateEventAction } = await import("@/app/verify/actions");
const { default: VerifyPage } = await import("@/app/verify/page");

const TOKEN = "a".repeat(64);

function form(event: string, token = TOKEN): FormData {
  const data = new FormData();
  data.set("token", token);
  data.set("event", event);
  return data;
}

/** A PostgREST-shaped stub whose final read resolves to `result`. */
function chain(result: { data?: unknown; error?: { message: string; code?: string } | null }) {
  const api: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "limit", "update", "insert", "delete"]) {
    api[method] = () => api;
  }
  api.maybeSingle = async () => ({ data: result.data ?? null, error: result.error ?? null });
  api.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: result.data ?? null, error: result.error ?? null }).then(resolve);
  return api;
}

/** Collect every string child in a React element tree (no rendering needed). */
function textOf(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  if (node && typeof node === "object" && "props" in node) {
    const props = (node as { props?: { children?: unknown } }).props;
    return textOf(props?.children);
  }
  return "";
}

const STAFF_ID = randomUUID();

beforeEach(() => {
  h.redirects.length = 0;
  h.revalidated.length = 0;
  h.mocks.getUser.mockResolvedValue({ data: { user: { id: STAFF_ID } } });
  h.mocks.serverFrom.mockImplementation((name: string) =>
    name === "profiles"
      ? chain({ data: { role: "security", is_active: true } })
      : chain({ error: { message: `unexpected table ${name}`, code: "XX000" } }),
  );
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("gate recording under a network / database failure", () => {
  it("redirects with record_failed and never claims a recorded event", async () => {
    h.mocks.recordGateEvent.mockRejectedValue(new Error("fetch failed: ECONNRESET"));

    await expect(recordGateEventAction(form("exit"))).rejects.toThrow("NEXT_REDIRECT");

    expect(h.redirects).toEqual([`/verify?token=${TOKEN}&error=record_failed`]);
    expect(h.redirects.some((url) => url.includes("recorded="))).toBe(false);
    // The success-only cache invalidation must not run for a failed write.
    expect(h.revalidated).toEqual([]);
  });

  it("treats a failed profile read as unauthorized rather than proceeding", async () => {
    h.mocks.serverFrom.mockReturnValue(
      chain({ data: null, error: { message: "upstream timeout", code: "57014" } }),
    );

    await expect(recordGateEventAction(form("exit"))).rejects.toThrow("NEXT_REDIRECT");

    expect(h.redirects).toEqual([`/verify?token=${TOKEN}&error=forbidden`]);
    expect(h.mocks.recordGateEvent).not.toHaveBeenCalled();
  });

  it("still records and redirects with the classification when the backend answers", async () => {
    h.mocks.recordGateEvent.mockResolvedValue({
      result: "valid",
      pass: { passCode: "MPGI-ABC123" },
    });

    await expect(recordGateEventAction(form("exit"))).rejects.toThrow("NEXT_REDIRECT");

    expect(h.redirects).toEqual([`/verify?token=${TOKEN}&recorded=exit:valid`]);
    expect(h.revalidated).toContain("/student/passes");
  });
});

describe("verification page under a backend failure", () => {
  it("renders 'Verification unavailable' instead of a verdict", async () => {
    h.mocks.getUser.mockResolvedValue({ data: { user: null } });
    h.mocks.verifyGatePass.mockRejectedValue(new Error("fn_gate_verify failed: connection reset"));

    const element = await VerifyPage({
      searchParams: Promise.resolve({ token: TOKEN }),
    });
    const text = textOf(element);

    expect(text).toContain("Verification unavailable");
    expect(text).toContain("temporarily unavailable");
    // No fabricated state: the page must not show a pass as valid or offer actions.
    expect(text).not.toContain("Valid pass");
    expect(text).not.toContain("Record exit");
    expect(text).not.toContain("Pass expired");
  });

  it("does not call the backend for a malformed probe", async () => {
    h.mocks.getUser.mockResolvedValue({ data: { user: null } });

    const element = await VerifyPage({
      searchParams: Promise.resolve({ token: "x".repeat(200) }),
    });

    expect(h.mocks.verifyGatePass).not.toHaveBeenCalled();
    expect(textOf(element)).toContain("Check the pass reference");
  });
});
