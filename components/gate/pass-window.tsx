"use client";

import { useEffect, useState } from "react";

import { describeWindow } from "@/lib/format";
import type { VerifyGateResult } from "@/lib/gate/results";

/**
 * UX S-12: the gate verdict is the database's call; this line only answers
 * "how much time is left?" for the human reading it. Every 30 s the text is
 * recomputed on the device clock, which is display-only — a clock-skewed
 * tablet therefore gets a sentence that disagrees with the verdict, and the
 * fallback below says so instead of quietly contradicting the badge.
 */
const EXPECTED_PHASE: Partial<Record<VerifyGateResult, "upcoming" | "open" | "closed">> = {
  valid: "open",
  not_yet_valid: "upcoming",
  expired: "closed",
};

export function PassWindow({
  serverResult,
  fromIso,
  toIso,
  serverNow,
}: {
  serverResult: VerifyGateResult;
  fromIso: string;
  toIso: string;
  /** Render-time instant from the server, so hydration matches exactly. */
  serverNow: string;
}) {
  const [nowIso, setNowIso] = useState(serverNow);

  useEffect(() => {
    const tick = () => setNowIso(new Date().toISOString());
    tick();
    const timer = setInterval(tick, 30_000);
    return () => clearInterval(timer);
  }, []);

  const expected = EXPECTED_PHASE[serverResult];
  if (!expected) return null;

  const { phase, text } = describeWindow(nowIso, fromIso, toIso);
  const contradicts = phase !== expected;

  return (
    <p className="text-sm font-medium" aria-live="off">
      {contradicts ? (
        <span className="text-muted-foreground">
          This device&apos;s clock disagrees with the pass window — check the device time before
          deciding.
        </span>
      ) : serverResult === "valid" ? (
        <span className="text-primary">Valid — {text}</span>
      ) : serverResult === "expired" ? (
        <span className="text-destructive">Expired — {text.replace(/^Expired /, "")}</span>
      ) : (
        <span className="text-destructive">Not yet valid — {text.toLowerCase()}</span>
      )}
    </p>
  );
}
