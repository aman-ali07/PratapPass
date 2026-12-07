import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { API_ENDPOINTS } from "@/lib/api/contracts";

/**
 * `vercel.json` is the deployment contract for the two cron routes: it decides
 * which paths are invoked, how often, and with which HTTP method. Until this
 * file existed it was the one part of the API surface with no automated check —
 * a renamed route or a schedule typo would only surface after a deploy.
 *
 * The scheduler itself is Vercel's, so this test validates what can be validated
 * locally: the paths resolve to real cron handlers, the methods match, the
 * expressions parse inside cron field ranges, and the frequency stays inside
 * the plan the repo deploys to (Hobby: at most once per day, T-22).
 */

interface VercelCron {
  path: string;
  schedule: string;
}

const VERCEL = JSON.parse(
  readFileSync(resolve(process.cwd(), "vercel.json"), "utf8"),
) as { crons?: VercelCron[] };

const CRONS = VERCEL.crons ?? [];
const CRON_ENDPOINTS = Object.values(API_ENDPOINTS).filter(
  (endpoint) => endpoint.auth === "cron-secret",
);

const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day-of-month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day-of-week", min: 0, max: 7 },
] as const;

/**
 * Expand one cron field into the numeric values it matches. Supports the five
 * forms cron uses in practice (`*`, `n`, `a-b`, `* /n`, `a-b/n`) plus lists.
 * Anything else throws, so an expression this test cannot reason about fails
 * loudly instead of being waved through.
 */
function expandField(field: string, spec: (typeof FIELDS)[number]): number[] {
  const values = new Set<number>();

  for (const part of field.split(",")) {
    const [rangePart, stepPart, ...rest] = part.split("/");
    if (rest.length > 0) {
      throw new Error(`Malformed ${spec.name} field "${field}"`);
    }
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) {
      throw new Error(`Malformed step in ${spec.name} field "${field}"`);
    }

    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = spec.min;
      end = spec.max;
    } else if (rangePart.includes("-")) {
      const [from, to, ...extra] = rangePart.split("-");
      if (extra.length > 0) {
        throw new Error(`Malformed range in ${spec.name} field "${field}"`);
      }
      start = Number(from);
      end = Number(to);
    } else {
      start = Number(rangePart);
      // `n/step` means "every step from n" — cron allows it; a bare `n` is one value.
      end = stepPart === undefined ? start : spec.max;
    }

    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < spec.min ||
      end > spec.max ||
      start > end
    ) {
      throw new Error(`Out-of-range ${spec.name} field "${field}"`);
    }
    for (let value = start; value <= end; value += step) {
      values.add(value);
    }
  }

  return [...values];
}

function fields(schedule: string): string[] {
  const parts = schedule.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(`Expected 5 cron fields, got ${parts.length} in "${schedule}"`);
  }
  return parts;
}

describe("vercel cron schedule contract", () => {
  it("declares at least one cron and every path is an /api route", () => {
    expect(CRONS.length).toBeGreaterThan(0);
    for (const cron of CRONS) {
      expect(cron.path.startsWith("/api/")).toBe(true);
    }
  });

  it("every scheduled path is a registered cron endpoint with a GET handler", () => {
    for (const cron of CRONS) {
      const endpoint = CRON_ENDPOINTS.find((entry) => entry.path === cron.path);
      expect(endpoint, `${cron.path} is not a cron entry in API_ENDPOINTS`).toBeDefined();
      expect(endpoint?.methods).toContain("GET");

      const routeFile = `app${cron.path}/route.ts`;
      const source = readFileSync(resolve(process.cwd(), routeFile), "utf8");
      expect(source, `${routeFile} must export GET`).toMatch(
        /export\s+(async\s+function\s+GET\b|const\s+GET\s*=)/,
      );
    }
  });

  it("every registered cron endpoint is scheduled exactly once", () => {
    // The reverse direction: a cron handler nobody schedules is dead code, and
    // two schedules for one path would double-run it at different times.
    for (const endpoint of CRON_ENDPOINTS) {
      const matches = CRONS.filter((cron) => cron.path === endpoint.path);
      expect(matches, `${endpoint.path} must appear once in vercel.json`).toHaveLength(1);
    }
    expect(new Set(CRONS.map((cron) => cron.path)).size).toBe(CRONS.length);
  });

  it("every schedule parses inside standard cron field ranges", () => {
    for (const cron of CRONS) {
      const parts = fields(cron.schedule);
      parts.forEach((part, index) => {
        expect(() => expandField(part, FIELDS[index])).not.toThrow();
      });
    }
  });

  it("every schedule fits the Hobby plan: at most one run per day", () => {
    // T-22 deploys on Hobby, where cron jobs may fire at most once a day. A
    // `*`/step/list in minute or hour (or a step in day-of-month) would exceed
    // that and the schedule would be rejected at deploy time. If the project
    // ever moves to Pro, update this expectation deliberately.
    for (const cron of CRONS) {
      const [minute, hour, dayOfMonth] = fields(cron.schedule);
      const single = (value: string) => /^\d{1,2}$/.test(value);
      expect(single(minute), `${cron.path} minute must be a single value`).toBe(true);
      expect(single(hour), `${cron.path} hour must be a single value`).toBe(true);
      expect(
        dayOfMonth === "*" || single(dayOfMonth),
        `${cron.path} day-of-month must be "*" or a single value`,
      ).toBe(true);
    }
  });
});
