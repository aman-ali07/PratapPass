/**
 * Emergency requests are the only expedited chain (one HOD step, no faculty
 * review) and they exist because the trip is time-critical. A pure
 * newest-first queue buries them under routine personal requests, so the
 * reviewer sees the urgent one first. Pure and tested: the ordering is a
 * product rule, not a rendering detail.
 */
export type QueueOrderable = {
  priority: boolean;
  submittedAt: string;
};

export function orderReviewQueue<T extends QueueOrderable>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority ? -1 : 1;
    }
    return Date.parse(b.submittedAt) - Date.parse(a.submittedAt);
  });
}

/** Emergency is the only reason that takes the expedited chain. */
export function isPriorityReason(reason: string): boolean {
  return reason === "emergency";
}
