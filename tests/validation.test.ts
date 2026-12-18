import { describe, expect, it } from "vitest";

import { canRequestGatePass } from "@/lib/auth/applicant";
import { canDecideStep, isReviewerRole } from "@/lib/auth/roles";
import { sniffDocumentMime } from "@/lib/documents/magic";
import { fieldErrorsFrom } from "@/lib/validation/field-errors";
import {
  passwordResetRequestSchema,
  passwordUpdateSchema,
  signInSchema,
  signUpSchema,
} from "@/lib/validation/auth";
import {
  auditFilterSchema,
  bulkAssignDepartmentSchema,
  createRuleSchema,
  createUserSchema,
  departmentSchema,
  setUserActiveSchema,
  updateRuleSchema,
  updateUserSchema,
  userSearchSchema,
} from "@/lib/validation/admin";
import { decisionSchema } from "@/lib/validation/decision";
import {
  DOCUMENT_MAX_BYTES,
  applicationSchema,
  documentFileSchema,
  infoAnswerSchema,
  reasonSchema,
} from "@/lib/validation/application";
import {
  gateEventSchema,
  gateProbeSchema,
  gateRecordRequestSchema,
  gateVerifyRequestSchema,
} from "@/lib/validation/gate";

function fileOf(size: number, type = "application/pdf"): File {
  return new File([new Uint8Array(size)], "document.pdf", { type });
}

describe("sniffDocumentMime", () => {
  it("recognises PDF, JPEG and PNG magic bytes", () => {
    expect(sniffDocumentMime(new TextEncoder().encode("%PDF-1.7"))).toBe("application/pdf");
    expect(sniffDocumentMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(
      sniffDocumentMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toBe("image/png");
  });

  it("rejects non-document and truncated headers", () => {
    expect(sniffDocumentMime(new TextEncoder().encode("hello world"))).toBeNull();
    expect(sniffDocumentMime(new TextEncoder().encode("%PD"))).toBeNull();
    expect(sniffDocumentMime(new Uint8Array([0xff, 0xd8]))).toBeNull();
    expect(
      sniffDocumentMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a])),
    ).toBeNull();
    // GIF is an image, but not one the product accepts.
    expect(sniffDocumentMime(new TextEncoder().encode("GIF89a"))).toBeNull();
  });
});

describe("documentFileSchema", () => {
  it("accepts a PDF at the 4 MiB cap", () => {
    expect(documentFileSchema.safeParse(fileOf(DOCUMENT_MAX_BYTES)).success).toBe(true);
  });

  it("rejects a file one byte over the cap", () => {
    const result = documentFileSchema.safeParse(fileOf(DOCUMENT_MAX_BYTES + 1));
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Document must be at most 4 MB.");
  });

  it("rejects a declared MIME type outside the allowlist", () => {
    const result = documentFileSchema.safeParse(fileOf(10, "text/plain"));
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(
      "Only PDF, JPG or PNG documents are accepted.",
    );
  });

  it("rejects a missing file", () => {
    const result = documentFileSchema.safeParse(undefined);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Attach a document file.");
  });
});

describe("applicationSchema", () => {
  const valid = {
    reason: "personal" as const,
    departureAt: "2026-10-25T04:30:00.000Z",
    expectedReturnAt: "2026-10-25T10:30:00.000Z",
    explanation: "  Family function at home.  ",
  };

  it("accepts a valid future window and trims the explanation", () => {
    const result = applicationSchema.safeParse(valid);
    expect(result.success).toBe(true);
    expect(result.data?.explanation).toBe("Family function at home.");
  });

  it("rejects a return that is not after departure", () => {
    const result = applicationSchema.safeParse({
      ...valid,
      expectedReturnAt: valid.departureAt,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["expectedReturnAt"]);
    expect(result.error?.issues[0]?.message).toBe("Expected return must be after departure.");
  });

  it("rejects a too-short explanation", () => {
    const result = applicationSchema.safeParse({ ...valid, explanation: "  x  " });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(
      "Describe the reason briefly (3+ characters).",
    );
  });

  it("rejects an unknown request reason", () => {
    const result = applicationSchema.safeParse({ ...valid, reason: "other" });
    expect(result.success).toBe(false);
  });

  it("rejects a non-ISO timestamp", () => {
    const result = applicationSchema.safeParse({ ...valid, departureAt: "tomorrow" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Enter a valid date and time.");
  });

  it("accepts only the three student-facing reasons", () => {
    expect(reasonSchema.options).toEqual(["medical", "personal", "emergency"]);
  });
});

describe("infoAnswerSchema", () => {
  it("accepts a version-0 uuid (the repo's fixture ids) and trims the answer", () => {
    const result = infoAnswerSchema.safeParse({
      applicationId: IDS_APP,
      text: "  Here is the certificate.  ",
    });
    expect(result.success).toBe(true);
    expect(result.data?.text).toBe("Here is the certificate.");
  });

  it("rejects a malformed application id and an empty answer", () => {
    expect(
      infoAnswerSchema.safeParse({ applicationId: "not-a-uuid", text: "answer" }).success,
    ).toBe(false);
    expect(
      infoAnswerSchema.safeParse({ applicationId: IDS_APP, text: "   " }).success,
    ).toBe(false);
  });

  it("rejects an answer over 2000 characters", () => {
    const result = infoAnswerSchema.safeParse({
      applicationId: IDS_APP,
      text: "x".repeat(2001),
    });
    expect(result.success).toBe(false);
  });
});

const IDS_APP = "00000000-0000-0000-0000-000000002001";

describe("gate validation", () => {
  it("trims a probe and rejects empty/overlong values", () => {
    expect(gateProbeSchema.parse("  MPGI-100F0A  ")).toBe("MPGI-100F0A");
    expect(gateProbeSchema.safeParse("   ").success).toBe(false);
    expect(gateProbeSchema.safeParse("x".repeat(129)).success).toBe(false);
  });

  it("accepts exactly the three gate events", () => {
    expect(gateEventSchema.options).toEqual(["exit", "return", "rejection"]);
    expect(gateEventSchema.safeParse("entry").success).toBe(false);
  });

  it("rejects unknown fields at the JSON boundary", () => {
    expect(
      gateVerifyRequestSchema.safeParse({ token: "MPGI-100F0A", extra: true }).success,
    ).toBe(false);
    expect(
      gateRecordRequestSchema.safeParse({
        token: "MPGI-100F0A",
        event: "exit",
        reason: "medical",
      }).success,
    ).toBe(false);
    expect(
      gateRecordRequestSchema.safeParse({ token: "MPGI-100F0A", event: "exit" }).success,
    ).toBe(true);
  });
});

describe("signUpSchema residency", () => {
  const base = {
    fullName: "  Asha   Verma ",
    rollNumber: "24mpgi0001",
    departmentId: "00000000-0000-0000-0000-000000000101",
    email: "Asha@Example.test ",
    password: "LongEnough1",
  };

  it("accepts both residency values and normalizes the shared fields", () => {
    const day = signUpSchema.parse({ ...base, residency: "day_scholar" });
    expect(day.residency).toBe("day_scholar");
    expect(day.rollNumber).toBe("24MPGI0001");
    expect(day.email).toBe("asha@example.test");
    expect(day.fullName).toBe("Asha Verma");

    expect(signUpSchema.safeParse({ ...base, residency: "hosteller" }).success).toBe(true);
  });

  it("requires the student to choose a residency", () => {
    for (const residency of [undefined, "", "warden"]) {
      const result = signUpSchema.safeParse({ ...base, residency });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(["residency"]);
    }
  });
});

describe("signUpSchema department", () => {
  const base = {
    fullName: "Asha Verma",
    rollNumber: "24MPGI0001",
    residency: "day_scholar" as const,
    email: "asha@example.test",
    password: "LongEnough1",
  };

  it("requires a department chosen from the list", () => {
    for (const departmentId of [undefined, "", "   ", "not-a-uuid"]) {
      const result = signUpSchema.safeParse({ ...base, departmentId });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(["departmentId"]);
    }
  });

  it("accepts and trims a department id", () => {
    expect(
      signUpSchema.parse({ ...base, departmentId: " 00000000-0000-0000-0000-000000000101 " })
        .departmentId,
    ).toBe("00000000-0000-0000-0000-000000000101");
  });
});

describe("adversarial boundaries", () => {
  const application = {
    reason: "personal" as const,
    departureAt: "2026-10-25T04:30:00.000Z",
    expectedReturnAt: "2026-10-25T10:30:00.000Z",
    explanation: "Family function at home.",
  };

  it("accepts 2000 explanation characters and rejects 2001", () => {
    expect(applicationSchema.safeParse({ ...application, explanation: "x".repeat(2000) }).success).toBe(
      true,
    );
    const result = applicationSchema.safeParse({ ...application, explanation: "x".repeat(2001) });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Explanation must fit in 2000 characters.");
  });

  it("treats whitespace-only input as empty for every free-text field", () => {
    expect(applicationSchema.safeParse({ ...application, explanation: " \n\t " }).success).toBe(false);
    expect(infoAnswerSchema.safeParse({ applicationId: IDS_APP, text: " \n\t " }).success).toBe(false);
  });

  it("stores HTML, emoji and Unicode as data rather than rejecting them", () => {
    const text = "<script>alert('x')</script> 😀 Ünïcode '; drop table x;--";
    const result = applicationSchema.safeParse({ ...application, explanation: `  ${text}  ` });
    expect(result.success).toBe(true);
    expect(result.data?.explanation).toBe(text);
    const answer = infoAnswerSchema.safeParse({ applicationId: IDS_APP, text: `😀 ${"é".repeat(10)}` });
    expect(answer.data?.text).toBe(`😀 ${"é".repeat(10)}`);
  });

  it("rejects non-string and missing request fields", () => {
    for (const reason of [null, 42, ["personal"], { reason: "personal" }, undefined]) {
      expect(applicationSchema.safeParse({ ...application, reason }).success).toBe(false);
    }
    for (const departureAt of [null, 1761366600000, ["2026-10-25"], "2026-10-25", "  "]) {
      expect(applicationSchema.safeParse({ ...application, departureAt }).success).toBe(false);
    }
    // The return is optional at the schema level: a day scholar never types
    // one, and only the server action knows the caller's residency (0050).
    // Presence for everyone else is enforced there and in the database.
    expect(applicationSchema.safeParse({ ...application, expectedReturnAt: undefined }).success).toBe(
      true,
    );
    expect(applicationSchema.safeParse({ ...application, expectedReturnAt: "" }).success).toBe(
      true,
    );
  });

  it("accepts exactly 2000 answer characters and rejects malformed application ids", () => {
    expect(
      infoAnswerSchema.safeParse({ applicationId: IDS_APP, text: "y".repeat(2000) }).success,
    ).toBe(true);
    for (const applicationId of [
      "",
      "123",
      "00000000-0000-0000-0000-00000000000g",
      "{00000000-0000-0000-0000-000000000001}",
      null,
      undefined,
    ]) {
      expect(infoAnswerSchema.safeParse({ applicationId, text: "answer" }).success).toBe(false);
    }
    expect(
      infoAnswerSchema.safeParse({
        applicationId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
        text: "answer",
      }).success,
    ).toBe(true);
  });

  it("rejects malformed emails and normalizes a pasted valid one", () => {
    const signUp = {
      fullName: "Asha Verma",
      rollNumber: "24MPGI0001",
      departmentId: "00000000-0000-0000-0000-000000000101",
      residency: "day_scholar" as const,
      email: "",
      password: "LongEnough1",
    };
    for (const email of [
      "",
      "   ",
      "not-an-email",
      "a@@b.com",
      "a b@example.com",
      "@example.com",
      "a@",
    ]) {
      expect(signUpSchema.safeParse({ ...signUp, email }).success).toBe(false);
    }
    expect(signUpSchema.parse({ ...signUp, email: " Asha@Example.test " }).email).toBe(
      "asha@example.test",
    );
  });

  it("enforces the roll-number, name and password length boundaries", () => {
    const base = {
      fullName: "Asha Verma",
      rollNumber: "24MPGI0001",
      departmentId: "00000000-0000-0000-0000-000000000101",
      residency: "day_scholar" as const,
      email: "asha@example.test",
      password: "LongEnough1",
    };
    expect(signUpSchema.parse({ ...base, rollNumber: "abc" }).rollNumber).toBe("ABC");
    expect(signUpSchema.safeParse({ ...base, rollNumber: "ab" }).success).toBe(false);
    expect(signUpSchema.safeParse({ ...base, rollNumber: "a".repeat(20) }).success).toBe(true);
    expect(signUpSchema.safeParse({ ...base, rollNumber: "a".repeat(21) }).success).toBe(false);
    expect(signUpSchema.safeParse({ ...base, rollNumber: "24-MPGI" }).success).toBe(false);

    expect(signUpSchema.safeParse({ ...base, fullName: "A" }).success).toBe(false);
    expect(signUpSchema.parse({ ...base, fullName: " A   B " }).fullName).toBe("A B");
    expect(signUpSchema.safeParse({ ...base, fullName: "a".repeat(80) }).success).toBe(true);
    expect(signUpSchema.safeParse({ ...base, fullName: "a".repeat(81) }).success).toBe(false);

    expect(signUpSchema.safeParse({ ...base, password: "x".repeat(7) }).success).toBe(false);
    expect(signUpSchema.safeParse({ ...base, password: "x".repeat(8) }).success).toBe(true);
    expect(signUpSchema.safeParse({ ...base, password: "x".repeat(72) }).success).toBe(true);
    expect(signUpSchema.safeParse({ ...base, password: "x".repeat(73) }).success).toBe(false);
  });

  it("refuses a blank sign-in password", () => {
    const result = signInSchema.safeParse({ email: "asha@example.test", password: "" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Enter your password.");
  });
});

describe("canRequestGatePass", () => {
  it("allows every student with a recorded residency and teaching staff", () => {
    expect(canRequestGatePass("student", "day_scholar")).toBe(true);
    // 0042: a hosteller applies too — the warden (or HOD) decides instead.
    expect(canRequestGatePass("student", "hosteller")).toBe(true);
    expect(canRequestGatePass("faculty", null)).toBe(true);
    expect(canRequestGatePass("hod", null)).toBe(true);
  });

  it("refuses undeclared students and non-applicant staff", () => {
    expect(canRequestGatePass("student", null)).toBe(false);
    expect(canRequestGatePass("security", null)).toBe(false);
    expect(canRequestGatePass("admin", null)).toBe(false);
    expect(canRequestGatePass(null, null)).toBe(false);
  });
});

describe("reviewer policy for the warden step (0042)", () => {
  it("admits wardens to the reviewer surface and keeps applicants out", () => {
    expect(isReviewerRole("warden")).toBe(true);
    expect(isReviewerRole("faculty")).toBe(true);
    expect(isReviewerRole("hod")).toBe(true);
    expect(isReviewerRole("student")).toBe(false);
    expect(isReviewerRole("security")).toBe(false);
    expect(isReviewerRole("admin")).toBe(false);
  });

  it("lets a warden OR the HOD decide a warden step, and nobody else", () => {
    expect(canDecideStep("warden", "warden")).toBe(true);
    expect(canDecideStep("hod", "warden")).toBe(true);
    expect(canDecideStep("faculty", "warden")).toBe(false);
    expect(canDecideStep("admin", "warden")).toBe(false);
    expect(canDecideStep("student", "warden")).toBe(false);
  });

  it("keeps the department chain role-exact", () => {
    expect(canDecideStep("faculty", "faculty")).toBe(true);
    expect(canDecideStep("hod", "hod")).toBe(true);
    expect(canDecideStep("warden", "faculty")).toBe(false);
    expect(canDecideStep("faculty", "hod")).toBe(false);
  });
});

const EMAIL_MESSAGE = "Enter a valid email address.";
const DEPT_ID = "00000000-0000-0000-0000-000000000001";

describe("email boundary (shared by every auth and admin form)", () => {
  const signUp = {
    fullName: "Asha Verma",
    rollNumber: "24MPGI0001",
    departmentId: DEPT_ID,
    residency: "day_scholar" as const,
    password: "LongEnough1",
  };

  it("returns the same field-level copy for every malformed shape", () => {
    for (const email of [
      "",
      "   ",
      "not-an-email",
      "a@@b.com",
      "a b@example.com",
      "@example.com",
      "a@",
      "a@b",
      "a..b@example.com",
      '"a b"@example.com',
      "😀@example.com",
      "ásá@example.com",
      "<script>alert(1)</script>@example.com",
      "a@example.com\u0000",
      "a@example.com\r\nBcc: evil@example.com",
    ]) {
      const result = signUpSchema.safeParse({ ...signUp, email });
      expect(result.success, email).toBe(false);
      expect(result.error?.issues[0]?.path, email).toEqual(["email"]);
      expect(result.error?.issues[0]?.message, email).toBe(EMAIL_MESSAGE);
    }
  });

  it("accepts exactly 255 characters and rejects 256 (the provider's ceiling)", () => {
    // GoTrue answers a 256-character address with `validation_failed`; before
    // the cap this passed Zod and surfaced as a field-less generic error.
    const at255 = `${"a".repeat(243)}@example.com`;
    const at256 = `${"a".repeat(244)}@example.com`;
    expect(at255).toHaveLength(255);
    expect(at256).toHaveLength(256);

    expect(signUpSchema.safeParse({ ...signUp, email: at255 }).success).toBe(true);
    const tooLong = signUpSchema.safeParse({ ...signUp, email: at256 });
    expect(tooLong.success).toBe(false);
    expect(tooLong.error?.issues[0]).toMatchObject({ path: ["email"], message: EMAIL_MESSAGE });
    // This is the exact map the form renders under the input.
    expect(fieldErrorsFrom(tooLong.error!)).toEqual({ email: [EMAIL_MESSAGE] });
    // Padding is stripped before counting, so a padded 255 still fits.
    expect(signUpSchema.safeParse({ ...signUp, email: `  ${at255}  ` }).success).toBe(true);
  });

  it("normalizes case and padding but keeps valid punctuation", () => {
    expect(signUpSchema.parse({ ...signUp, email: " Asha@Example.TEST " }).email).toBe(
      "asha@example.test",
    );
    expect(signUpSchema.parse({ ...signUp, email: "a_b+c@example.test" }).email).toBe(
      "a_b+c@example.test",
    );
  });

  it("surfaces the same message on sign-in, reset and admin create", () => {
    const signIn = signInSchema.safeParse({ email: "nope", password: "LongEnough1" });
    expect(signIn.error?.issues[0]).toMatchObject({ path: ["email"], message: EMAIL_MESSAGE });

    const reset = passwordResetRequestSchema.safeParse({ email: "<script>x</script>@example.com" });
    expect(reset.error?.issues[0]).toMatchObject({ path: ["email"], message: EMAIL_MESSAGE });

    const admin = createUserSchema.safeParse({
      fullName: "Asha Verma",
      role: "student",
      departmentId: DEPT_ID,
      rollNumber: "24MPGI0001",
      designation: "",
      residency: "day_scholar",
      email: `${"a".repeat(244)}@example.com`,
    });
    expect(admin.error?.issues[0]).toMatchObject({ path: ["email"], message: EMAIL_MESSAGE });
  });
});

describe("auth form boundaries", () => {
  it("names the missing field on sign-in and reset", () => {
    expect(signInSchema.safeParse({ email: "", password: "x" }).error?.issues[0]).toMatchObject({
      path: ["email"],
      message: EMAIL_MESSAGE,
    });
    expect(
      signInSchema.safeParse({ email: "a@example.test", password: "" }).error?.issues[0],
    ).toMatchObject({ path: ["password"], message: "Enter your password." });
    expect(passwordResetRequestSchema.safeParse({ email: "   " }).error?.issues[0]).toMatchObject({
      path: ["email"],
      message: EMAIL_MESSAGE,
    });
  });

  it("treats password spaces as characters, not padding", () => {
    // Passwords are never trimmed: a space is a legal character, and trimming
    // would silently change the credential the user typed.
    expect(
      passwordUpdateSchema.safeParse({
        password: "        ",
        confirmPassword: "        ",
      }).success,
    ).toBe(true);
  });

  it("enforces the reset password contract and mismatch", () => {
    const short = passwordUpdateSchema.safeParse({
      password: "x".repeat(7),
      confirmPassword: "x".repeat(7),
    });
    expect(short.error?.issues[0]).toMatchObject({
      path: ["password"],
      message: "Password must be at least 8 characters.",
    });

    const long = passwordUpdateSchema.safeParse({
      password: "x".repeat(73),
      confirmPassword: "x".repeat(73),
    });
    expect(long.error?.issues[0]).toMatchObject({
      path: ["password"],
      message: "Password must be at most 72 characters.",
    });

    const mismatched = passwordUpdateSchema.safeParse({
      password: "LongEnough1",
      confirmPassword: "LongEnough2",
    });
    expect(mismatched.error?.issues[0]).toMatchObject({
      path: ["confirmPassword"],
      message: "Passwords do not match.",
    });

    const missing = passwordUpdateSchema.safeParse({
      password: "LongEnough1",
      confirmPassword: "",
    });
    expect(missing.error?.issues[0]).toMatchObject({
      path: ["confirmPassword"],
      message: "Repeat the new password.",
    });
  });
});

describe("decisionSchema (approver form)", () => {
  const applicationId = "00000000-0000-0000-0000-000000002001";

  it("caps remarks at 1000 and trims the stored value", () => {
    expect(
      decisionSchema.safeParse({ applicationId, action: "reject", remarks: "x".repeat(1000) })
        .success,
    ).toBe(true);
    const over = decisionSchema.safeParse({
      applicationId,
      action: "reject",
      remarks: "x".repeat(1001),
    });
    expect(over.error?.issues[0]).toMatchObject({
      path: ["remarks"],
      message: "Remarks must fit in 1000 characters.",
    });
    expect(
      decisionSchema.parse({ applicationId, action: "reject", remarks: "  Ledger due.  " }).remarks,
    ).toBe("Ledger due.");
  });

  it("requires a real reason to reject or request information", () => {
    for (const remarks of ["   ", "", undefined]) {
      const result = decisionSchema.safeParse({ applicationId, action: "reject", remarks });
      expect(result.success, String(remarks)).toBe(false);
      expect(result.error?.issues[0]?.message).toBe(
        "Remarks are required when rejecting, escalating or requesting information.",
      );
    }
    expect(decisionSchema.safeParse({ applicationId, action: "approve" }).success).toBe(true);
  });

  it("rejects a malformed reference and an unknown action with product copy", () => {
    expect(
      decisionSchema.safeParse({ applicationId: "not-a-uuid", action: "approve" }).error
        ?.issues[0]?.message,
    ).toBe("Malformed application reference.");
    expect(
      decisionSchema.safeParse({ applicationId, action: "APPROVE" }).error?.issues[0],
    ).toMatchObject({ path: ["action"], message: "Choose an approval action." });
  });
});

describe("admin user schemas", () => {
  const student = {
    fullName: "Asha Verma",
    role: "student" as const,
    departmentId: DEPT_ID,
    rollNumber: "24MPGI0001",
    designation: "",
    residency: "day_scholar" as const,
    email: "asha@example.test",
  };

  it("names the role-specific missing field", () => {
    expect(
      createUserSchema.safeParse({ ...student, rollNumber: "" }).error?.issues[0],
    ).toMatchObject({ path: ["rollNumber"], message: "Students need a roll number." });
    expect(
      createUserSchema.safeParse({ ...student, departmentId: "" }).error?.issues[0],
    ).toMatchObject({ path: ["departmentId"], message: "Students need a department assignment." });
    expect(
      createUserSchema.safeParse({ ...student, role: "faculty", departmentId: "", rollNumber: "" })
        .error?.issues[0],
    ).toMatchObject({ path: ["departmentId"], message: "Faculty and HOD accounts need a department." });
    expect(
      createUserSchema.safeParse({ ...student, role: "" }).error?.issues[0],
    ).toMatchObject({ path: ["role"], message: "Choose a role." });
  });

  it("keeps the shared name and reference messages", () => {
    expect(createUserSchema.safeParse({ ...student, fullName: "A" }).error?.issues[0]?.message).toBe(
      "Enter your full name (at least 2 characters).",
    );
    expect(
      createUserSchema.safeParse({ ...student, fullName: "a".repeat(81) }).error?.issues[0]
        ?.message,
    ).toBe("Name must fit in 80 characters.");
    expect(
      createUserSchema.safeParse({ ...student, departmentId: "not-a-uuid" }).error?.issues[0]
        ?.message,
    ).toBe("Choose a valid department.");
    expect(
      updateUserSchema.safeParse({ ...student, userId: "x" }).error?.issues[0]?.message,
    ).toBe("Malformed user reference.");
  });

  it("drops fields that do not belong to the chosen role", () => {
    const staff = createUserSchema.parse({
      ...student,
      role: "faculty",
      rollNumber: "",
      designation: "Professor",
      residency: "hosteller",
    });
    expect(staff.rollNumber).toBeNull();
    expect(staff.designation).toBe("Professor");
    expect(staff.residency).toBeNull();

    const pupil = createUserSchema.parse({ ...student, designation: "Head Boy" });
    expect(pupil.designation).toBeNull();
    expect(pupil.residency).toBe("day_scholar");
  });

  it("only accepts an explicit boolean toggle and a real user id", () => {
    expect(setUserActiveSchema.parse({ userId: DEPT_ID, active: "true" }).active).toBe(true);
    expect(setUserActiveSchema.parse({ userId: DEPT_ID, active: "false" }).active).toBe(false);
    expect(setUserActiveSchema.safeParse({ userId: DEPT_ID, active: "TRUE" }).success).toBe(false);
    expect(
      setUserActiveSchema.safeParse({ userId: "x", active: "true" }).error?.issues[0]?.message,
    ).toBe("Malformed user reference.");
  });

  it("degrades a malformed user search instead of erroring the page", () => {
    expect(userSearchSchema.parse({ q: "x".repeat(101), role: "dean" })).toEqual({
      q: "",
      role: "",
      dept: "",
      page: 1,
    });
    expect(userSearchSchema.parse({ q: "  Asha  ", role: "student" })).toEqual({
      q: "Asha",
      role: "student",
      dept: "",
      page: 1,
    });
  });

  it("reads the S-15 department filter and page without trusting the URL", () => {
    expect(userSearchSchema.parse({ dept: "none", page: "3" })).toEqual({
      q: "",
      role: "",
      dept: "none",
      page: 3,
    });
    expect(userSearchSchema.parse({ dept: DEPT_ID })).toMatchObject({ dept: DEPT_ID, page: 1 });
    // Out-of-range and malformed values degrade instead of erroring.
    expect(userSearchSchema.parse({ page: "0" }).page).toBe(1);
    expect(userSearchSchema.parse({ page: "9999" }).page).toBe(1);
    expect(userSearchSchema.parse({ page: "abc" }).page).toBe(1);
    expect(userSearchSchema.parse({ dept: "not-a-uuid" }).dept).toBe("");
  });

  it("requires a department and explicit confirmation for a bulk assignment", () => {
    expect(
      bulkAssignDepartmentSchema.parse({
        departmentId: DEPT_ID,
        q: "",
        dept: "none",
        confirm: "yes",
      }),
    ).toEqual({ departmentId: DEPT_ID, q: "", dept: "none", confirm: "yes" });
    expect(bulkAssignDepartmentSchema.safeParse({ departmentId: "x" }).success).toBe(false);
    // An unticked checkbox submits nothing; the action refuses it before any write.
    expect(
      bulkAssignDepartmentSchema.parse({ departmentId: DEPT_ID }).confirm,
    ).toBeUndefined();
  });
});

describe("admin department, rule and audit schemas", () => {
  function rule(overrides: Record<string, unknown> = {}) {
    return {
      reason: "personal",
      chain: "faculty",
      requiresMedicalDocument: "",
      passValidityHours: "6",
      departmentId: DEPT_ID,
      ...overrides,
    };
  }

  it("bounds the department name and canonicalizes the code", () => {
    for (const name of ["", "a"]) {
      expect(
        departmentSchema.safeParse({ name, code: "CSE" }).error?.issues[0]?.message,
      ).toBe("Department name must be at least 2 characters.");
    }
    expect(
      departmentSchema.safeParse({ name: "a".repeat(81), code: "CSE" }).error?.issues[0]?.message,
    ).toBe("Department name must fit in 80 characters.");
    expect(departmentSchema.parse({ name: "Computer Science", code: " cse " }).code).toBe("CSE");
    for (const code of ["", "c", "abcdefghijklm", "c_s", "😀😀", "C S"]) {
      expect(
        departmentSchema.safeParse({ name: "Computer Science", code }).error?.issues[0]?.message,
      ).toBe("Code must be 2-12 characters: A-Z, 0-9 or hyphen.");
    }
  });

  it("validates pass validity as whole hours inside 1-720", () => {
    for (const hours of ["", "0", "-1"]) {
      expect(
        createRuleSchema.safeParse(rule({ passValidityHours: hours })).error?.issues[0]?.message,
      ).toBe("Pass validity must be at least 1 hour.");
    }
    for (const hours of ["abc", "Infinity", "1.5"]) {
      expect(
        createRuleSchema.safeParse(rule({ passValidityHours: hours })).error?.issues[0]?.message,
      ).toBe("Enter a whole number of hours.");
    }
    expect(
      createRuleSchema.safeParse(rule({ passValidityHours: "721" })).error?.issues[0]?.message,
    ).toBe("Pass validity cannot exceed 720 hours.");
    expect(createRuleSchema.parse(rule({ passValidityHours: "720" })).passValidityHours).toBe(720);
    expect(createRuleSchema.parse(rule({ passValidityHours: " 12 " })).passValidityHours).toBe(12);
  });

  it("forces emergency requests onto the HOD chain and rejects bad references", () => {
    expect(
      createRuleSchema.safeParse(rule({ reason: "emergency", chain: "faculty" })).error?.issues[0],
    ).toMatchObject({
      path: ["chain"],
      message: "Emergency requests always route directly to the HOD.",
    });
    expect(createRuleSchema.safeParse(rule({ reason: "emergency", chain: "hod" })).success).toBe(
      true,
    );
    expect(createRuleSchema.safeParse(rule({ reason: "" })).error?.issues[0]?.message).toBe(
      "Choose a gate reason.",
    );
    expect(createRuleSchema.safeParse(rule({ chain: "" })).error?.issues[0]?.message).toBe(
      "Choose an approval chain.",
    );
    expect(
      createRuleSchema.safeParse(rule({ departmentId: "not-a-uuid" })).error?.issues[0]?.message,
    ).toBe("Malformed department reference.");
    expect(
      updateRuleSchema.safeParse({ ...rule(), ruleId: "x" }).error?.issues[0]?.message,
    ).toBe("Malformed rule reference.");
  });

  it("degrades malformed audit filters instead of erroring a read-only page", () => {
    const base = { actor: "", action: "", from: "", to: "", page: "1" };
    expect(auditFilterSchema.parse({ ...base, from: "2026-02-31" }).from).toBe("");
    expect(auditFilterSchema.parse({ ...base, from: "2026-02-28" }).from).toBe("2026-02-28");
    expect(auditFilterSchema.parse({ ...base, page: "0" }).page).toBe(1);
    expect(auditFilterSchema.parse({ ...base, page: "1001" }).page).toBe(1);
    expect(auditFilterSchema.parse({ ...base, actor: "nope" }).actor).toBe("");
    expect(auditFilterSchema.parse({ ...base, page: "7" }).page).toBe(7);
  });
});

describe("application form copy and date boundaries", () => {
  const application = {
    reason: "personal" as const,
    departureAt: "2026-10-25T04:30:00.000Z",
    expectedReturnAt: "2026-10-25T10:30:00.000Z",
    explanation: "Family function at home.",
  };

  it("names the reason field when the hidden value is tampered with", () => {
    for (const reason of ["", "vacation", "PERSONAL"]) {
      const result = applicationSchema.safeParse({ ...application, reason });
      expect(result.success, reason).toBe(false);
      expect(result.error?.issues[0]).toMatchObject({
        path: ["reason"],
        message: "Choose a reason.",
      });
    }
    expect(fieldErrorsFrom(applicationSchema.safeParse({ ...application, reason: "" }).error!)).toEqual(
      { reason: ["Choose a reason."] },
    );
  });

  it("reports exactly one issue for a date that is not a real calendar instant", () => {
    // 31 February, month 13, day 0, hour 25 and a missing timezone are all
    // shape failures. The refinement must not pile a second, misleading
    // "Expected return must be after departure." onto the same submit.
    for (const departureAt of [
      "2026-02-31T10:00:00.000Z",
      "2026-04-31T10:00:00.000Z",
      "2026-13-01T10:00:00.000Z",
      "2026-00-10T10:00:00.000Z",
      "2026-01-01T25:00:00.000Z",
      "2026-01-01T10:60:00.000Z",
      "2026-01-01T10:00:60.000Z",
      "2026-10-25T04:30:00",
      "1699999999",
    ]) {
      const result = applicationSchema.safeParse({ ...application, departureAt });
      expect(result.success, departureAt).toBe(false);
      expect(result.error?.issues, departureAt).toHaveLength(1);
      expect(result.error?.issues[0]).toMatchObject({
        path: ["departureAt"],
        message: "Enter a valid date and time.",
      });
    }

    const returnAt = applicationSchema.safeParse({
      ...application,
      expectedReturnAt: "2026-02-31T10:00:00.000Z",
    });
    expect(returnAt.error?.issues).toHaveLength(1);
    expect(returnAt.error?.issues[0]).toMatchObject({
      path: ["expectedReturnAt"],
      message: "Enter a valid date and time.",
    });
  });

  it("keeps the ordering rule for real instants, including equality", () => {
    for (const expectedReturnAt of [
      application.departureAt,
      "2026-10-25T04:29:59.999Z",
    ]) {
      const result = applicationSchema.safeParse({ ...application, expectedReturnAt });
      expect(result.error?.issues).toHaveLength(1);
      expect(result.error?.issues[0]).toMatchObject({
        path: ["expectedReturnAt"],
        message: "Expected return must be after departure.",
      });
    }
    expect(
      applicationSchema.safeParse({ ...application, expectedReturnAt: "2026-10-25T04:30:00.001Z" })
        .success,
    ).toBe(true);
    // A real leap day is a valid instant.
    expect(
      applicationSchema.safeParse({
        ...application,
        departureAt: "2024-02-29T10:00:00.000Z",
        expectedReturnAt: "2024-02-29T11:00:00.000Z",
      }).success,
    ).toBe(true);
  });

  it("bounds the explanation at its documented edges", () => {
    expect(applicationSchema.parse({ ...application, explanation: "  abc  " }).explanation).toBe(
      "abc",
    );
    expect(
      applicationSchema.safeParse({ ...application, explanation: "x".repeat(3) }).success,
    ).toBe(true);
    expect(
      applicationSchema.safeParse({ ...application, explanation: "x".repeat(2001) }).error
        ?.issues[0]?.message,
    ).toBe("Explanation must fit in 2000 characters.");
  });
});

describe("sign-up field boundaries", () => {
  const base = {
    fullName: "Asha Verma",
    rollNumber: "24MPGI0001",
    departmentId: DEPT_ID,
    residency: "day_scholar" as const,
    email: "asha@example.test",
    password: "LongEnough1",
  };

  it("bounds the roll number at 3 and 20 characters and canonicalizes case", () => {
    for (const rollNumber of ["", "  ", "ab", "A B C"]) {
      expect(
        signUpSchema.safeParse({ ...base, rollNumber }).error?.issues[0]?.message,
        rollNumber,
      ).toBe("Roll number must be 3–20 letters or digits (institutional format pending).");
    }
    expect(
      signUpSchema.safeParse({ ...base, rollNumber: "a".repeat(21) }).error?.issues[0]?.message,
    ).toBe("Roll number must be 3–20 letters or digits (institutional format pending).");
    expect(signUpSchema.parse({ ...base, rollNumber: " ab123 " }).rollNumber).toBe("AB123");
    expect(signUpSchema.parse({ ...base, rollNumber: "A".repeat(20) }).rollNumber).toBe(
      "A".repeat(20),
    );
  });

  it("reports the residency choice in product copy", () => {
    for (const residency of ["", "warden", null]) {
      const result = signUpSchema.safeParse({ ...base, residency });
      expect(result.error?.issues[0]).toMatchObject({
        path: ["residency"],
        message: "Choose whether you are a day scholar or a hosteller.",
      });
    }
  });

  it("collapses padding and inner whitespace in the name, at 2/80 characters", () => {
    expect(signUpSchema.parse({ ...base, fullName: "  Asha   Verma  " }).fullName).toBe(
      "Asha Verma",
    );
    expect(
      signUpSchema.safeParse({ ...base, fullName: "A" }).error?.issues[0]?.message,
    ).toBe("Enter your full name (at least 2 characters).");
    expect(
      signUpSchema.safeParse({ ...base, fullName: "a".repeat(81) }).error?.issues[0]?.message,
    ).toBe("Name must fit in 80 characters.");
    expect(signUpSchema.safeParse({ ...base, fullName: "a".repeat(80) }).success).toBe(true);
  });

  it("keeps the password contract at sign-up", () => {
    for (const password of ["", "x".repeat(7)]) {
      expect(signUpSchema.safeParse({ ...base, password }).error?.issues[0]?.message).toBe(
        "Password must be at least 8 characters.",
      );
    }
    expect(
      signUpSchema.safeParse({ ...base, password: "x".repeat(73) }).error?.issues[0]?.message,
    ).toBe("Password must be at most 72 characters.");
    expect(signUpSchema.safeParse({ ...base, password: "x".repeat(72) }).success).toBe(true);
  });
});
