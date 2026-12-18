"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

import { cn } from "@/lib/utils";

/**
 * Persistent applicant navigation (UX S-03). Without it a student could reach a
 * page whose only affordance was "Sign out" — every screen now answers "where
 * am I, and where can I go".
 *
 * P-05: the two request processes get their own entries. "Gate passes" and
 * "Attendance relaxation" are the type-filtered histories; each carries a
 * scoped "New …" button, and issued QR passes stay under "Passes". A student
 * therefore never has to discover the second process from a tab inside one
 * form.
 *
 * "Review queue" is shown only to faculty/HOD, who both file their own passes
 * and review their department's. A warden never files, so the warden gets no
 * applicant nav (see `app/approver` chrome instead).
 */
type NavItem = {
  href: string;
  label: string;
  /** Dashboard-style exact match; otherwise prefix match. */
  exact?: boolean;
  /** Both request lists share `/student/requests`, so the type picks the tab. */
  type?: "gate_pass" | "attendance_relaxation";
};

const ITEMS: readonly NavItem[] = [
  { href: "/student", label: "Dashboard", exact: true },
  { href: "/student/requests?type=gate_pass", label: "Gate passes", type: "gate_pass" },
  {
    href: "/student/requests?type=attendance_relaxation",
    label: "Attendance relaxation",
    type: "attendance_relaxation",
  },
  { href: "/student/passes", label: "Passes" },
  { href: "/student/notifications", label: "Notifications" },
];

export function ApplicantNav({
  showReviewQueue,
  unreadCount = 0,
}: {
  showReviewQueue: boolean;
  /** S-07: the unread signal has to survive leaving the dashboard. */
  unreadCount?: number;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const currentType = searchParams.get("type");

  const items: readonly NavItem[] = showReviewQueue
    ? [...ITEMS, { href: "/approver/requests", label: "Review queue" }]
    : ITEMS;

  function isActive(item: NavItem): boolean {
    if (item.exact) return pathname === item.href;
    // The two request lists are one pathname; only the matching type is current.
    if (item.type) return pathname === "/student/requests" && currentType === item.type;
    return pathname === item.href || pathname.startsWith(`${item.href}/`);
  }

  return (
    <nav aria-label="Applicant sections" className="no-print border-b bg-muted/30">
      <div className="mx-auto flex w-full max-w-5xl flex-wrap gap-1 px-4 py-2 sm:flex-nowrap">
        {items.map((item) => {
          const active = isActive(item);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex min-h-11 items-center whitespace-nowrap rounded-md px-2 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground sm:px-3",
                active && "bg-background text-foreground shadow-sm ring-1 ring-foreground/10",
              )}
            >
              {item.label}
              {unreadCount > 0 && item.href === "/student/notifications" && (
                <span
                  aria-label={`${unreadCount} unread`}
                  className="ml-1.5 rounded-full bg-primary px-1.5 py-0.5 text-[11px] leading-none font-semibold text-primary-foreground"
                >
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              )}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
