"use client";

import { useId } from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { AdminActionState } from "@/lib/admin/form-state";
import { USER_ROLE_OPTIONS, type DepartmentOption } from "@/lib/admin/users";
import type { AdminUserRole } from "@/lib/validation/admin";

/**
 * Shared profile fields for create/edit. The role and department selects are
 * controlled (so dependent fields can appear) and mirror their value into a
 * hidden input for the native form submission.
 */
export function UserFields({
  state,
  departments,
  fullName,
  role,
  departmentId,
  rollNumber,
  designation,
  residency,
  onRoleChange,
  onDepartmentChange,
}: {
  state: AdminActionState;
  departments: DepartmentOption[];
  fullName?: string;
  role: AdminUserRole;
  departmentId: string;
  rollNumber?: string | null;
  designation?: string | null;
  residency?: "day_scholar" | "hosteller" | null;
  onRoleChange: (role: AdminUserRole) => void;
  onDepartmentChange: (departmentId: string) => void;
}) {
  const id = useId();
  const requiresDepartment = role === "student" || role === "faculty" || role === "hod";

  // Base UI renders the raw value in the trigger unless `items` maps values to
  // labels; one array feeds both the trigger and the popup so copy cannot drift.
  const departmentItems = [
    { value: "none", label: "No department" },
    ...departments.map((department) => ({
      value: department.id,
      label: `${department.name} (${department.code})`,
    })),
  ];

  const fieldError = (field: string) => {
    const messages = state.fieldErrors[field];
    return messages?.length ? messages.join(" ") : null;
  };

  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-fullName`}>Full name</Label>
        <Input
          id={`${id}-fullName`}
          name="fullName"
          defaultValue={state.submitted?.["fullName"] ?? fullName}
          required
          maxLength={80}
          autoComplete="off"
          placeholder="Dr. Asha Verma"
          aria-invalid={Boolean(fieldError("fullName"))}
          aria-describedby={fieldError("fullName") ? `${id}-fullName-error` : undefined}
        />
        {fieldError("fullName") && (
          <p id={`${id}-fullName-error`} role="alert" className="text-sm text-destructive">
            {fieldError("fullName")}
          </p>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-role`}>Role</Label>
          <input type="hidden" name="role" value={role} />
          <Select
            value={role}
            items={USER_ROLE_OPTIONS}
            onValueChange={(value) => onRoleChange(String(value) as AdminUserRole)}
          >
            <SelectTrigger
              id={`${id}-role`}
              className="w-full"
              aria-invalid={Boolean(fieldError("role"))}
              aria-describedby={fieldError("role") ? `${id}-role-error` : undefined}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {USER_ROLE_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {fieldError("role") && (
            <p id={`${id}-role-error`} role="alert" className="text-sm text-destructive">
              {fieldError("role")}
            </p>
          )}
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-department`}>Department</Label>
          <input type="hidden" name="departmentId" value={departmentId} />
          <Select
            value={departmentId || "none"}
            items={departmentItems}
            onValueChange={(value) =>
              onDepartmentChange(String(value) === "none" ? "" : String(value))
            }
          >
            <SelectTrigger
              id={`${id}-department`}
              className="w-full"
              aria-invalid={Boolean(fieldError("departmentId"))}
              aria-describedby={
                fieldError("departmentId") ? `${id}-department-error` : undefined
              }
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {departmentItems.map((option) => (
                <SelectItem
                  key={option.value}
                  value={option.value}
                  disabled={option.value === "none" && requiresDepartment}
                >
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {requiresDepartment ? "Required for this role." : "Optional for this role."}
          </p>
          {fieldError("departmentId") && (
            <p id={`${id}-department-error`} role="alert" className="text-sm text-destructive">
              {fieldError("departmentId")}
            </p>
          )}
        </div>
      </div>

      {role === "student" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-roll`}>Roll number</Label>
            <Input
              id={`${id}-roll`}
              name="rollNumber"
              defaultValue={state.submitted?.["rollNumber"] ?? rollNumber ?? ""}
              required
              maxLength={20}
              autoComplete="off"
              className="uppercase"
              placeholder="24MPGI0001"
              aria-invalid={Boolean(fieldError("rollNumber"))}
              aria-describedby={
                fieldError("rollNumber")
                  ? `${id}-roll-hint ${id}-roll-error`
                  : `${id}-roll-hint`
              }
            />
            <p id={`${id}-roll-hint`} className="text-xs text-muted-foreground">
              3-20 letters or digits; stored uppercase.
            </p>
            {fieldError("rollNumber") && (
              <p id={`${id}-roll-error`} role="alert" className="text-sm text-destructive">
                {fieldError("rollNumber")}
              </p>
            )}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-residency`}>Residency</Label>
            <select
              id={`${id}-residency`}
              name="residency"
              defaultValue={residency ?? ""}
              aria-describedby={`${id}-residency-hint`}
              className="h-8 max-sm:min-h-11 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30"
            >
              <option value="">Not recorded</option>
              <option value="day_scholar">Day scholar</option>
              <option value="hosteller">Hosteller</option>
            </select>
            <p id={`${id}-residency-hint`} className="text-xs text-muted-foreground">
              Hostellers are reviewed by the warden; day scholars follow the
              department chain.
            </p>
            {fieldError("residency") && (
              <p role="alert" className="text-sm text-destructive">
                {fieldError("residency")}
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-designation`}>Designation</Label>
          <Input
            id={`${id}-designation`}
            name="designation"
            defaultValue={state.submitted?.["designation"] ?? designation ?? ""}
            maxLength={80}
            autoComplete="off"
            placeholder="Assistant Professor"
            aria-invalid={Boolean(fieldError("designation"))}
            aria-describedby={fieldError("designation") ? `${id}-designation-error` : undefined}
          />
          {fieldError("designation") && (
            <p id={`${id}-designation-error`} role="alert" className="text-sm text-destructive">
              {fieldError("designation")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
