import { describe, expect, it } from "vitest";

import { isPriorityReason, orderReviewQueue } from "@/lib/application/queue-order";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 9, 10, minute)).toISOString();

describe("orderReviewQueue", () => {
  it("puts emergency requests ahead of older and newer routine ones", () => {
    const queue = orderReviewQueue([
      { id: "routine-old", priority: false, submittedAt: at(1) },
      { id: "emergency", priority: true, submittedAt: at(5) },
      { id: "routine-new", priority: false, submittedAt: at(9) },
    ]);

    expect(queue.map((item) => item.id)).toEqual([
      "emergency",
      "routine-new",
      "routine-old",
    ]);
  });

  it("keeps newest-first among requests of the same priority", () => {
    const queue = orderReviewQueue([
      { id: "first", priority: true, submittedAt: at(1) },
      { id: "second", priority: true, submittedAt: at(7) },
      { id: "third", priority: false, submittedAt: at(3) },
    ]);

    expect(queue.map((item) => item.id)).toEqual(["second", "first", "third"]);
  });

  it("does not mutate the caller's list", () => {
    const input = [
      { id: "a", priority: false, submittedAt: at(1) },
      { id: "b", priority: true, submittedAt: at(2) },
    ];

    orderReviewQueue(input);

    expect(input.map((item) => item.id)).toEqual(["a", "b"]);
  });
});

describe("isPriorityReason", () => {
  it("treats only emergency as priority", () => {
    expect(isPriorityReason("emergency")).toBe(true);
    expect(isPriorityReason("medical")).toBe(false);
    expect(isPriorityReason("personal")).toBe(false);
    expect(isPriorityReason("other")).toBe(false);
  });
});
