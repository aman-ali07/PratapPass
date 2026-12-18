/**
 * Instant formatting for institutional copy. PratapPass serves MPGI Kanpur, so
 * timestamps render explicitly in IST on the SERVER — client-side formatting
 * with a browser timezone would both skew the copy and risk hydration
 * mismatches; a fixed zone keeps every surface deterministic.
 */
const IST_TIME_ZONE = "Asia/Kolkata";

const instantFormatter = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: IST_TIME_ZONE,
});

const dateFormatter = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeZone: IST_TIME_ZONE,
});

export function formatInstant(iso: string): string {
  return instantFormatter.format(new Date(iso));
}

export function formatDate(iso: string): string {
  return dateFormatter.format(new Date(iso));
}

/**
 * Sortable/`<input type="date">`-comparable IST calendar key (`YYYY-MM-DD`).
 * Comparing keys instead of instants keeps "submitted on or after 3 Dec"
 * meaning the IST day the reviewer actually saw, without timezone arithmetic.
 */
const dateKeyFormatter = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: IST_TIME_ZONE,
});

export function formatDateKey(iso: string): string {
  return dateKeyFormatter.format(new Date(iso));
}

/**
 * Durations for gate copy: a guard in a queue needs "2 h 15 m", not a second
 * timestamp to subtract in their head. Rounded to the nearest minute — the
 * display must never be read as a decision input.
 */
export function formatDuration(ms: number): string {
  const totalMinutes = Math.max(0, Math.round(ms / 60_000));
  if (totalMinutes < 1) return "less than a minute";
  if (totalMinutes < 60) return `${totalMinutes} minute${totalMinutes === 1 ? "" : "s"}`;
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
  return minutes > 0 ? `${hours} h ${minutes} m` : `${hours} h`;
}

export type WindowPhase = "upcoming" | "open" | "closed";

/**
 * Where a pass's validity window sits relative to `nowIso`. Pure so the gate
 * surface can re-render it on a timer without ever re-deciding the verdict —
 * the database classification stays authoritative (S-12).
 */
export function describeWindow(
  nowIso: string,
  fromIso: string,
  toIso: string,
): { phase: WindowPhase; text: string } {
  const now = Date.parse(nowIso);
  const from = Date.parse(fromIso);
  const to = Date.parse(toIso);
  if (Number.isNaN(now) || Number.isNaN(from) || Number.isNaN(to)) {
    return { phase: "open", text: "Window unavailable" };
  }
  if (now < from) {
    return { phase: "upcoming", text: `Starts in ${formatDuration(from - now)}` };
  }
  if (now >= to) {
    return { phase: "closed", text: `Expired ${formatDuration(now - to)} ago` };
  }
  return { phase: "open", text: `${formatDuration(to - now)} left` };
}

/**
 * Human byte sizes for document listings (4 MiB cap — D-016; sub-KB sizes show
 * one granularity up so "832 bytes" copy stays meaningful).
 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
