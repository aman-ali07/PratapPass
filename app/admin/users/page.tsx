import type { Metadata } from "next";
import Link from "next/link";

import { BulkDepartmentForm } from "@/components/admin/bulk-department-form";
import { UserCreateForm } from "@/components/admin/user-create-form";
import { LoadError } from "@/components/ui/load-error";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { USER_ROLE_OPTIONS, userRoleLabel } from "@/lib/admin/users";
import { requireAdmin } from "@/lib/auth/require-admin";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  BULK_ASSIGN_LIMIT,
  USER_PAGE_SIZE,
  userSearchSchema,
  type UserSearchFilter,
} from "@/lib/validation/admin";

export const metadata: Metadata = { title: "Users — PratapPass" };

const ROLE_FILTERS = [
  { value: "", label: "All" },
  ...USER_ROLE_OPTIONS.map((option) => ({ value: option.value, label: option.label })),
];

const SELECT_CLASS =
  "h-9 max-sm:min-h-11 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/70 md:text-sm dark:bg-input/30";

/** Keeps q/role/dept across page links; page 1 is the bare URL. */
function pageHref(page: number, filters: Pick<UserSearchFilter, "q" | "role" | "dept">): string {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.role) params.set("role", filters.role);
  if (filters.dept) params.set("dept", filters.dept);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/admin/users?${query}` : "/admin/users";
}

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; role?: string; dept?: string; page?: string }>;
}) {
  const { supabase } = await requireAdmin("/admin/users");
  const params = await searchParams;
  const { q, role: roleParam, dept, page } = userSearchSchema.parse(params);
  const role = roleParam === "" ? null : roleParam;
  // "none" and a department id are different filters, so they travel separately.
  const departmentId = dept && dept !== "none" ? dept : undefined;
  const unassignedOnly = dept === "none";

  const [usersResult, departmentsResult] = await Promise.all([
    supabase.rpc("fn_admin_list_users", {
      p_search: q || undefined,
      p_role: role ?? undefined,
      p_department_id: departmentId,
      p_unassigned_department: unassignedOnly,
      p_limit: USER_PAGE_SIZE,
      p_offset: (page - 1) * USER_PAGE_SIZE,
    }),
    supabase.from("departments").select("id, name, code").order("name"),
  ]);

  if (usersResult.error) {
    console.error("admin users fetch failed:", usersResult.error.message, usersResult.error.code);
  }
  if (departmentsResult.error) {
    console.error(
      "admin departments fetch failed:",
      departmentsResult.error.message,
      departmentsResult.error.code,
    );
  }

  const users = usersResult.data ?? [];
  const departments = departmentsResult.data ?? [];
  const total = users[0]?.total_count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / USER_PAGE_SIZE));
  const filtered = Boolean(q || role || dept);
  const shownFrom = (page - 1) * USER_PAGE_SIZE + 1;
  const shownTo = shownFrom + Math.max(users.length - 1, 0);
  const departmentName = departmentId
    ? (departments.find((department) => department.id === departmentId)?.name ??
      "the selected department")
    : null;

  // S-15: the batch the confirmation copy names, e.g. "12 students with no department".
  const bulkScope = [
    q ? `matching “${q}”` : null,
    unassignedOnly
      ? "with no department"
      : departmentName
        ? `in ${departmentName}`
        : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" and ");
  const scopeLabel = `${total} student${total === 1 ? "" : "s"} ${
    bulkScope || "in the whole roll"
  }`;

  return (
    <>
      <header>
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Admin console
        </p>
        <h1 className="mt-1 text-2xl font-semibold">Users</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Provision student and staff accounts, change roles and departments, and reset
          passwords. Every change is audited; accounts are never deleted because approvals and
          audit history reference them.
        </p>
      </header>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">Add a user</CardTitle>
          <CardDescription>
            The account is created with a generated one-time password. Share it with the user
            out-of-band — it is not emailed and cannot be retrieved later.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {departmentsResult.error ? (
            <LoadError
              title="Departments could not be loaded, so account creation is unavailable."
            />
          ) : departments.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No departments are configured yet.{" "}
              <Link href="/admin/departments" className="font-medium underline underline-offset-4">
                Add a department
              </Link>{" "}
              before creating students, faculty, or HODs.
            </p>
          ) : (
            <UserCreateForm departments={departments} />
          )}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">All users</CardTitle>
          <CardDescription>
            {usersResult.error
              ? "Users could not be loaded."
              : total === 0
                ? "No accounts match these filters."
                : `Showing ${shownFrom}–${shownTo} of ${total} account${
                    total === 1 ? "" : "s"
                  }.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <form method="get" className="flex flex-col gap-2 sm:flex-row sm:items-center">
            {role && <input type="hidden" name="role" value={role} />}
            <Input
              name="q"
              defaultValue={q}
              placeholder="Search name, roll number, or email"
              aria-label="Search users"
              className="sm:max-w-sm"
            />
            <select
              name="dept"
              defaultValue={dept}
              aria-label="Filter by department"
              className={cn(SELECT_CLASS, "sm:max-w-56")}
            >
              <option value="">All departments</option>
              <option value="none">No department (unassigned)</option>
              {departments.map((department) => (
                <option key={department.id} value={department.id}>
                  {department.name}
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <Button type="submit" variant="secondary" size="sm">
                Search
              </Button>
              {filtered && (
                <Button render={<Link href="/admin/users" />} variant="ghost" size="sm">
                  Clear
                </Button>
              )}
            </div>
          </form>

          <div className="flex flex-wrap gap-1 rounded-lg bg-muted/40 p-1">
            {ROLE_FILTERS.map((filter) => {
              const active = (role ?? "") === filter.value;
              const next = new URLSearchParams();
              if (q) next.set("q", q);
              if (filter.value) next.set("role", filter.value);
              if (dept) next.set("dept", dept);
              const query = next.toString();
              return (
                <Link
                  key={filter.value || "all"}
                  href={query ? `/admin/users?${query}` : "/admin/users"}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "inline-flex items-center rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground max-sm:min-h-11 max-sm:min-w-11 justify-center transition-colors hover:bg-background hover:text-foreground",
                    active && "bg-background text-foreground shadow-sm ring-1 ring-foreground/10",
                  )}
                >
                  {filter.label}
                </Link>
              );
            })}
          </div>

          {usersResult.error ? (
            <LoadError title="Users could not be loaded." />
          ) : users.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {page > 1 && total > 0 ? (
                <>
                  There are no accounts on this page.{" "}
                  <Link
                    href={pageHref(1, { q, role: roleParam, dept })}
                    className="font-medium underline underline-offset-4"
                  >
                    Back to the first page
                  </Link>
                  .
                </>
              ) : (
                "No users match this search."
              )}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>User</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Roll</TableHead>
                  <TableHead>Department</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.map((user) => (
                  <TableRow key={user.id}>
                    <TableCell data-label="User">
                      <div className="font-medium">{user.full_name}</div>
                      <div className="text-xs text-muted-foreground">{user.email}</div>
                      {!user.is_active && (
                        <div className="text-xs font-medium text-destructive">Deactivated</div>
                      )}
                    </TableCell>
                    <TableCell data-label="Role">
                      {userRoleLabel(user.role)}
                      {user.role === "faculty" && !user.is_verified && (
                        <div className="text-xs font-medium text-amber-700 dark:text-amber-300">
                          Awaiting verification
                        </div>
                      )}
                    </TableCell>
                    <TableCell data-label="Roll">{user.roll_number || "—"}</TableCell>
                    <TableCell data-label="Department">{user.department_code || "—"}</TableCell>
                    <TableCell data-label="Created" className="text-muted-foreground">
                      {formatDate(user.created_at)}
                    </TableCell>
                    <TableCell data-label="Actions" className="text-right">
                      <Button
                        render={<Link href={`/admin/users/${user.id}`} />}
                        variant="outline"
                        size="sm"
                      >
                        Edit
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}

          {!usersResult.error && total > 0 && (
            <nav
              aria-label="User pagination"
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <p className="text-sm text-muted-foreground">
                {`Page ${page} of ${totalPages}`}
              </p>
              <div className="flex gap-2">
                {page > 1 && (
                  <Button
                    render={<Link href={pageHref(page - 1, { q, role: roleParam, dept })} />}
                    variant="secondary"
                    size="sm"
                  >
                    Previous
                  </Button>
                )}
                {page < totalPages && (
                  <Button
                    render={<Link href={pageHref(page + 1, { q, role: roleParam, dept })} />}
                    variant="secondary"
                    size="sm"
                  >
                    Next
                  </Button>
                )}
              </div>
            </nav>
          )}
        </CardContent>
      </Card>

      {role === "student" && (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle className="text-base">Assign a department in bulk</CardTitle>
            <CardDescription>
              For the accounts that predate required departments. Applies to the students
              matching the filters above — inactive accounts are included, and anyone who
              already has a department is skipped. Each change is written to the audit log.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {departmentsResult.error ? (
              <LoadError title="Departments could not be loaded, so bulk assignment is unavailable." />
            ) : departments.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Add a department first — there is nothing to assign to.
              </p>
            ) : usersResult.error ? (
              <p role="alert" className="text-sm text-destructive">
                The matching students could not be counted — bulk assignment is unavailable.
              </p>
            ) : total === 0 ? (
              <p className="text-sm text-muted-foreground">
                No students match the current filters — adjust the search or department filter.
              </p>
            ) : total > BULK_ASSIGN_LIMIT ? (
              <p className="text-sm text-muted-foreground">
                {`${total} students match — more than the ${BULK_ASSIGN_LIMIT} allowed in one batch. Narrow the search (for example, filter to “No department”) and assign them in batches.`}
              </p>
            ) : (
              <BulkDepartmentForm
                departments={departments}
                q={q}
                dept={dept}
                scopeLabel={scopeLabel}
              />
            )}
          </CardContent>
        </Card>
      )}
    </>
  );
}
