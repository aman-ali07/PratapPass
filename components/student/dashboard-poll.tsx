"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";

/**
 * Near-real-time status for the student dashboard: server components re-read
 * RLS-filtered data on `router.refresh()`. A 15 s poll keeps two identities
 * (student vs approver) consistent without opening a Realtime socket in the
 * MVP; the interval is a UI concern and safe to raise later.
 *
 * WCAG 2.2.2 requires a way to stop content that updates on its own, so the
 * poll is user-pausable rather than unconditional, and the current cadence is
 * exposed as a live status for assistive technology.
 */
export function DashboardPoll({ intervalMs = 15000 }: { intervalMs?: number }) {
  const router = useRouter();
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(timer);
  }, [router, intervalMs, paused]);

  const seconds = Math.round(intervalMs / 1000);

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setPaused((value) => !value)}
      >
        {paused ? "Resume auto-refresh" : "Pause auto-refresh"}
      </Button>
      <p role="status" className="text-xs text-muted-foreground">
        {paused
          ? "Automatic updates are paused."
          : `Status updates automatically every ${seconds} seconds.`}
      </p>
    </div>
  );
}
