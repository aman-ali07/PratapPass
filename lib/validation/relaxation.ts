import { z } from "zod";

/**
 * Attendance-relaxation submission (0056). The absence window may be in the
 * past — a student reports classes they already missed — so no future check
 * lives here; `fn_submit_relaxation_request` is the authority for the window,
 * the coordinator's role and the document, and this schema mirrors it so both
 * sides reject with the same words.
 */
const isoTimestamp = z
  .string({ error: "Enter a date and time." })
  .trim()
  .pipe(z.iso.datetime({ error: "Enter a valid date and time." }));

export const relaxationSchema = z
  .object({
    absenceStartAt: isoTimestamp,
    absenceEndAt: isoTimestamp,
    coordinatorId: z.guid({ error: "Choose the faculty coordinator who should review this." }),
    explanation: z
      .string()
      .trim()
      .min(3, { error: "Describe the absence briefly (3+ characters)." })
      .max(2000, { error: "Explanation must fit in 2000 characters." }),
  })
  .refine((a) => Date.parse(a.absenceEndAt) > Date.parse(a.absenceStartAt), {
    error: "The absence end must be after its start.",
    path: ["absenceEndAt"],
  });

export type RelaxationInput = z.infer<typeof relaxationSchema>;
