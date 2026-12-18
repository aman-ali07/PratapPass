import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { LoadError } from "@/components/ui/load-error";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { buildSetupChecklist, type SetupCounts } from "@/lib/admin/setup";
import { requireAdmin } from "@/lib/auth/require-admin";

export const metadata: Metadata = { title: "Setup — PratapPass" };

export default async function AdminSetupPage() {
  const { supabase } = await requireAdmin("/admin");

  const activeCount = (role: "faculty" | "hod" | "security" | "warden") =>
    supabase
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .eq("role", role)
      .eq("is_active", true);

  const [departments, faculty, hods, security, wardens, rules] = await Promise.all([
    supabase.from("departments").select("id", { count: "exact", head: true }),
    activeCount("faculty"),
    activeCount("hod"),
    activeCount("security"),
    activeCount("warden"),
    supabase.rpc("fn_admin_list_rules"),
  ]);

  const failures = [departments, faculty, hods, security, wardens, rules]
    .map((result) => result.error)
    .filter((error): error is NonNullable<typeof error> => error !== null);
  for (const error of failures) {
    console.error("admin setup count failed:", error.message, error.code);
  }

  const counts: SetupCounts | null =
    failures.length > 0
      ? null
      : {
          departments: departments.count ?? 0,
          activeFaculty: faculty.count ?? 0,
          activeHods: hods.count ?? 0,
          activeSecurity: security.count ?? 0,
          activeWardens: wardens.count ?? 0,
        };
  const checklist = counts ? buildSetupChecklist(counts, rules.data ?? []) : null;

  return (
    <>
      <header>
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          Admin console
        </p>
        <h1 className="mt-1 text-2xl font-semibold">Setup</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Four settings make PratapPass work for students. Work down the list — each item is
          read from the live data, so it tells you what is actually missing rather than what
          someone once configured.
        </p>
      </header>

      {checklist === null ? (
        <div className="mt-6">
          <LoadError title="Setup status could not be loaded." />
        </div>
      ) : (
        <ol className="mt-6 grid gap-3">
          {checklist.map((item, index) => (
            <li key={item.id}>
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-3">
                      <span
                        aria-hidden="true"
                        className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground"
                      >
                        {index + 1}
                      </span>
                      <div>
                        <CardTitle className="text-base">{item.title}</CardTitle>
                        <CardDescription className="mt-1">{item.detail}</CardDescription>
                      </div>
                    </div>
                    <Badge variant={item.blocked ? "destructive" : item.done ? "default" : "outline"}>
                      {item.blocked ? "Action needed" : item.done ? "Ready" : "Optional"}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent>
                  <Button
                    render={<Link href={item.href} />}
                    variant="outline"
                    size="sm"
                    className="w-fit"
                  >
                    {item.action}
                  </Button>
                </CardContent>
              </Card>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
