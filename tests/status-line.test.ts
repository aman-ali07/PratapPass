import { describe, expect, it } from "vitest";

import { applicationStatusLine } from "@/lib/application/status-line";

const step = (step_order: number, approver_role: string, status = "pending") => ({
  step_order,
  approver_role,
  status,
});

describe("applicationStatusLine (UX S-04)", () => {
  it("names the current step of a two-step day-scholar chain", () => {
    expect(
      applicationStatusLine({
        status: "submitted",
        steps: [step(1, "faculty"), step(2, "hod")],
      }),
    ).toBe("Waiting on Faculty (step 1 of 2).");
  });

  it("moves to the second step once the first is approved", () => {
    expect(
      applicationStatusLine({
        status: "under_review",
        steps: [step(1, "faculty", "approved"), step(2, "hod")],
      }),
    ).toBe("Waiting on HOD (step 2 of 2).");
  });

  it("keeps the expedited emergency chain to one HOD step", () => {
    expect(
      applicationStatusLine({ status: "submitted", steps: [step(1, "hod")] }),
    ).toBe("Waiting on HOD (step 1 of 1).");
  });

  it("names both approvers for a hosteller warden step", () => {
    expect(
      applicationStatusLine({ status: "submitted", steps: [step(1, "warden")] }),
    ).toBe("Waiting on Warden or HOD (step 1 of 1).");
  });

  it("tells the student when the ball is in their court", () => {
    expect(
      applicationStatusLine({
        status: "additional_info_required",
        steps: [step(1, "faculty", "info_requested")],
      }),
    ).toBe("Waiting on you — a reviewer asked for more information.");
  });

  it("says the pass is ready once approved", () => {
    expect(
      applicationStatusLine({
        status: "approved",
        steps: [step(1, "faculty", "approved"), step(2, "hod", "approved")],
      }),
    ).toBe("Approved — your pass is ready.");
  });

  it("distinguishes a closed trip from a rejection", () => {
    expect(
      applicationStatusLine({
        status: "completed",
        steps: [step(1, "hod", "approved")],
      }),
    ).toBe("Completed — this trip is closed.");
    expect(
      applicationStatusLine({
        status: "rejected",
        steps: [step(1, "faculty", "rejected"), step(2, "hod", "cancelled")],
      }),
    ).toBe("Closed — not approved.");
  });

  it("says the student ended a request they withdrew", () => {
    expect(
      applicationStatusLine({
        status: "withdrawn",
        steps: [step(1, "faculty", "cancelled"), step(2, "hod", "cancelled")],
      }),
    ).toBe("Withdrawn — you ended this request.");
  });

  it("does not invent a pending step that is not there", () => {
    expect(
      applicationStatusLine({
        status: "under_review",
        steps: [step(1, "faculty", "approved")],
      }),
    ).toBe("Being processed — no action is needed from you.");
  });
});
